import type { FetchFunction } from "@earendil-works/pi-ai";

import type { LlmUsage } from "../contracts/llm.js";
import { parseUnifiedDiff } from "../diff/parse.js";
import { completeOneShot } from "../provider/one-shot-llm.js";
import type { RetryPolicy } from "../shared/llm-retry.js";
import { extractModelJson } from "../shared/model-json.js";

/**
 * OCR 式语义分组（M-03 Stage 4）：只给文件元信息，让模型把语义相关的文件
 * 放进同一组。失败 / 解析不合法时由调用方回落 directory 分组。
 *
 * 纪律：
 * - 不把 diff 正文发给分组调用（只给路径、增删行、hunk 数），控制成本；
 * - 只产出“路径 → 组标签”，不改变任何 finding 语义；
 * - 未分配文件使用唯一 `(unassigned-<i>)` 标签，避免被硬塞进同一组；
 * - 文件数 / 字符 / 组数上限仍由 `planGroups` 统一执行。
 */

export interface SemanticGroupingLlm {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly modelId: string;
  readonly timeoutMs: number;
  readonly retry?: RetryPolicy;
  readonly fetch?: FetchFunction;
  readonly maxTokens?: number;
}

export interface SemanticGroupingResult {
  /** 路径 → 组标签；fallback 时为空 Map */
  readonly assignment: ReadonlyMap<string, string>;
  readonly labels: readonly string[];
  readonly source: "semantic" | "fallback";
  readonly usage?: LlmUsage;
  readonly error?: string;
}

interface FileMeta {
  readonly index: number;
  readonly path: string;
  readonly added: number;
  readonly removed: number;
  readonly hunks: number;
}

const SYSTEM_PROMPT = [
  "你是代码评审的分组器。",
  "给定一组变更文件的元信息，把语义相关、应放在同一检视上下文里的文件分到同一组。",
  "优先依据：同一功能/调用链、同一配置或数据契约、同一模块的配套修改、实现与测试/文档的对应关系。",
  "不要只按目录机械分组；不要把无关的大杂烩放进同一组。",
  "只输出一个 JSON 对象，不附带其他文本：",
  '{"groups":[{"label":"简短组名","files":[0,2,3]},{"label":"另一组","files":[1,4]}]}',
  "约束：",
  "- files 是文件列表里的下标（不是路径）；",
  "- 每个下标恰好出现一次；",
  "- 每组文件数不超过上限；",
  "- 无法判断的文件单独成组；",
  "- label 用简短中文或英文描述语义主题。",
].join("\n");

function buildFileMetas(diff: string): readonly FileMeta[] {
  return parseUnifiedDiff(diff).files
    .filter((file) => file.path.length > 0 && !file.binary)
    .map((file, index) => ({
      index,
      path: file.path,
      added: file.added,
      removed: file.removed,
      hunks: file.hunks.length,
    }));
}

function buildUserPrompt(metas: readonly FileMeta[], maxFilesPerGroup: number): string {
  const lines = metas.map(
    (meta) =>
      `[${String(meta.index)}] ${meta.path} (+${String(meta.added)}/-${String(meta.removed)}, ${String(meta.hunks)} hunks)`,
  );
  return [
    `文件数：${String(metas.length)}；每组最多 ${String(maxFilesPerGroup)} 个文件。`,
    "文件列表：",
    ...lines,
  ].join("\n");
}

function parseAssignment(
  text: string,
  metas: readonly FileMeta[],
): { assignment: Map<string, string>; labels: string[] } | undefined {
  const extraction = extractModelJson(text, { preferKey: "groups" });
  if (extraction.failure !== undefined && extraction.failure !== "missing-key") {
    return undefined;
  }
  const parsed = extraction.value;
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return undefined;
  }
  const groups = (parsed as { groups?: unknown }).groups;
  if (!Array.isArray(groups)) {
    return undefined;
  }
  const assignment = new Map<string, string>();
  const labels: string[] = [];
  for (const raw of groups) {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) continue;
    const record = raw as { label?: unknown; files?: unknown };
    if (!Array.isArray(record.files)) continue;
    const baseLabel =
      typeof record.label === "string" && record.label.trim().length > 0
        ? record.label.trim()
        : `group-${String(labels.length + 1)}`;
    let label = baseLabel;
    let suffix = 2;
    while (labels.includes(label)) {
      label = `${baseLabel}#${String(suffix)}`;
      suffix += 1;
    }
    let used = false;
    for (const value of record.files) {
      if (!Number.isInteger(value)) continue;
      const meta = metas[value as number];
      if (meta === undefined || assignment.has(meta.path)) continue;
      assignment.set(meta.path, label);
      used = true;
    }
    if (used) labels.push(label);
  }
  if (assignment.size === 0) {
    return undefined;
  }
  // 未分配文件：各自独立成组，避免无关文件被硬塞进同一组。
  for (const meta of metas) {
    if (!assignment.has(meta.path)) {
      const label = `(unassigned-${String(meta.index)})`;
      assignment.set(meta.path, label);
      labels.push(label);
    }
  }
  return { assignment, labels };
}

/** 纯解析入口（测试 / 离线回放）：不调用模型。 */
export function parseSemanticGroupingReply(
  diff: string,
  text: string,
): { assignment: Map<string, string>; labels: string[] } | undefined {
  return parseAssignment(text, buildFileMetas(diff));
}

/**
 * 请求一次语义分组。任何失败都返回 fallback，不抛错；调用方据此使用
 * directory 分组并记录原因。
 */
export async function requestSemanticGrouping(
  diff: string,
  maxFilesPerGroup: number,
  llm: SemanticGroupingLlm,
): Promise<SemanticGroupingResult> {
  const metas = buildFileMetas(diff);
  if (metas.length < 2) {
    return { assignment: new Map(), labels: [], source: "fallback", error: "too-few-files" };
  }
  const result = await completeOneShot({
    baseUrl: llm.baseUrl,
    apiKey: llm.apiKey,
    modelId: llm.modelId,
    system: SYSTEM_PROMPT,
    user: buildUserPrompt(metas, maxFilesPerGroup),
    timeoutMs: llm.timeoutMs,
    ...(llm.retry !== undefined ? { retry: llm.retry } : {}),
    ...(llm.fetch !== undefined ? { fetch: llm.fetch } : {}),
    ...(llm.maxTokens !== undefined ? { maxTokens: llm.maxTokens } : {}),
    responseFormat: "json_object",
    purpose: "semantic-grouping",
  });
  if (!result.ok) {
    return {
      assignment: new Map(),
      labels: [],
      source: "fallback",
      error: `request-failed: ${result.reason}`,
    };
  }
  const parsed = parseAssignment(result.text, metas);
  if (parsed === undefined) {
    return {
      assignment: new Map(),
      labels: [],
      source: "fallback",
      error: "invalid-grouping-json",
    };
  }
  return {
    assignment: parsed.assignment,
    labels: parsed.labels,
    source: "semantic",
    ...(result.usage !== undefined ? { usage: result.usage } : {}),
  };
}
