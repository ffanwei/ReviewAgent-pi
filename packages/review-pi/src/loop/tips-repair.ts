import type { FetchFunction } from "@earendil-works/pi-ai";

import type { Finding, FindingTips } from "../contracts/finding.js";
import type { TipsFormatAudit } from "../contracts/run.js";
import type { RetryPolicy } from "../shared/llm-retry.js";
import { extractJsonObject } from "../provider/one-shot-llm.js";
import { invokeStructured, type StructuredParse } from "../provider/structured-reply.js";
import type { UsageScope } from "../observability/usage-ledger.js";
import { countItemKeys } from "../shared/parse.js";
import {
  repairTipsSections,
  TIPS_SECTION_CONTRACT,
  type TipsSectionProblem,
} from "./tips-sections.js";

/**
 * tips 四段式格式的**一次有界短修复**。
 *
 * 只在确定性修复后仍缺小节时调用；整个 run 至多一次（由 loop 侧控制）。
 * 边界纪律：
 * - 只重排 / 补齐 `tips.review`、`tips.suggestion` 的 Markdown 小节；
 * - 不改结论、不改 severity / file / line / evidence / rule，不读取仓库；
 * - 不编造事实：示例缺失时允许写「不适用：<原因>」，但不得虚构代码或证据；
 * - 修复结果必须再通过确定性校验，未通过则丢弃（调用方保留原文）。
 */

export interface TipsFormatRepairCandidate {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly evidence: readonly string[];
  readonly review: string;
  readonly suggestion: string;
}

export interface TipsFormatRepairRequest {
  readonly round: number;
  readonly candidates: readonly TipsFormatRepairCandidate[];
}

export interface TipsFormatRepairResult {
  readonly id: string;
  readonly review: string;
  readonly suggestion: string;
}

export type TipsFormatRepairFn = (
  request: TipsFormatRepairRequest,
) => Promise<readonly TipsFormatRepairResult[]>;

/** 修复调用所需的接入点与策略（由 run 层从配置解析后传入） */
export interface TipsFormatRepairLlm {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly modelId: string;
  readonly timeoutMs: number;
  readonly retry?: RetryPolicy;
  readonly fetch?: FetchFunction;
  /** 用量账本作用域（由 run 层按 pass 注入；缺省不写账） */
  readonly usageScope?: UsageScope;
  readonly wireExtras?: Readonly<Record<string, unknown>>;
  /** 外部取消信号（ADR-0149） */
  readonly signal?: AbortSignal;
  /** 路由会话键（ST-01）：透传到 one-shot 的 X-Session-Id 头 */
  readonly sessionId?: string;
}

const REPAIR_MAX_TOKENS = 4_096;

const REPAIR_SYSTEM_PROMPT = [
  "你负责修复代码检视意见的 Markdown 小节结构，不改检视结论。",
  "只重排或补齐 tips.review / tips.suggestion 的标题与段落；不得增删事实、不得改写证据、不得编造代码。",
  TIPS_SECTION_CONTRACT,
  "输出契约：只回一个 JSON 对象，不附带任何其他文本：",
  '{"tips":[{"id":"…","review":"#### [问题描述]\\n\\n…\\n\\n#### [影响评估]\\n\\n…","suggestion":"#### [重构思路]\\n\\n…\\n\\n#### [修改示例]\\n\\n…"}]}',
  "每条输入候选恰好返回一条，id 原样保留，顺序不变。",
  "示例内容可以是代码块、配置、命令、文档或文本片段；确无示例时写「不适用：<原因>」。",
  "代码围栏必须成对闭合，标题后空一行；围栏内的内容不要当作小节标题。",
  "保留原文已有的信息；原文缺少某个小节时，用同一条候选的 title / description / evidence 中最接近的内容补齐，绝不虚构。",
].join("\n");

export function createTipsFormatRepair(llm: TipsFormatRepairLlm): TipsFormatRepairFn {
  return async (request) => {
    if (request.candidates.length === 0) {
      return [];
    }
    const outcome = await invokeStructured({
      llm,
      purpose: "tips-format-repair",
      system: REPAIR_SYSTEM_PROMPT,
      user: buildRepairUserMessage(request),
      responseFormat: "json_object",
      maxTokens: REPAIR_MAX_TOKENS,
      call: {
        parse: parseTipsRepairReply,
        maxRepairAttempts: 1,
      },
    });
    if (!outcome.ok) {
      return [];
    }
    // 模型回包仍可能夹带旧标签或漏标题：再过一遍确定性修复；
    // 仍缺小节的结果直接丢弃，让调用方保留原文。
    return outcome.value.flatMap((item) => {
      const repaired = repairTipsSections(item.review, item.suggestion);
      if (repaired.problems.length > 0) {
        return [];
      }
      return [{ id: item.id, review: repaired.review, suggestion: repaired.suggestion }];
    });
  };
}

/** 回执契约：tips 数组 + 重复键检测；任一项不满足即整批放弃 */
function parseTipsRepairReply(
  text: string,
): StructuredParse<readonly TipsFormatRepairResult[]> {
  const parsed = extractJsonObject(text, { preferKey: "tips" });
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, failure: { kind: "not-json", note: "意见格式修复回执不是 JSON 对象" } };
  }
  const tips = (parsed as { tips?: unknown }).tips;
  if (!Array.isArray(tips)) {
    return { ok: false, failure: { kind: "missing-key", note: "意见格式修复回执没有 tips 数组" } };
  }
  if (countItemKeys(text, "tips", "id") > tips.length) {
    return { ok: false, failure: { kind: "duplicate-key", note: "意见格式修复回执含重复键" } };
  }
  const results: TipsFormatRepairResult[] = [];
  const seenIds = new Set<string>();
  for (const item of tips) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      return { ok: false, failure: { kind: "schema", note: "意见格式修复回执含非对象条目" } };
    }
    const record = item as Record<string, unknown>;
    if (
      typeof record.id !== "string" ||
      record.id.trim() === "" ||
      typeof record.review !== "string" ||
      typeof record.suggestion !== "string"
    ) {
      return { ok: false, failure: { kind: "schema", note: "意见格式修复回执字段缺失" } };
    }
    const id = record.id.trim();
    if (seenIds.has(id)) {
      return { ok: false, failure: { kind: "duplicate-key", note: "意见格式修复回执含重复 id" } };
    }
    seenIds.add(id);
    results.push({
      id,
      review: record.review,
      suggestion: record.suggestion,
    });
  }
  return { ok: true, value: results };
}

function buildRepairUserMessage(request: TipsFormatRepairRequest): string {
  const payload = request.candidates.map((candidate) => ({
    id: candidate.id,
    title: candidate.title,
    description: candidate.description,
    evidence: candidate.evidence,
    tips: {
      review: candidate.review,
      suggestion: candidate.suggestion,
    },
  }));
  return [
    `第 ${String(request.round)} 轮需要修复格式的检视意见：`,
    JSON.stringify(payload, null, 2),
    "",
    "请只返回 JSON：{\"tips\":[{\"id\":\"…\",\"review\":\"…\",\"suggestion\":\"…\"}]}",
  ].join("\n");
}

/** 供审计使用的缺失小节描述（不含正文） */
export function describeTipsProblems(problems: readonly TipsSectionProblem[]): string {
  return problems
    .map((problem) => `${problem.field}.${problem.section}`)
    .join(", ");
}

/** 一次修复调用最多带入的候选数（与候选 schema 修复同量级） */
export const MAX_TIPS_REPAIR_CANDIDATES = 8;

export interface ApplyTipsFormatRepairInput {
  readonly findings: readonly Finding[];
  readonly round: number;
  /** 缺省 = 只做确定性修复，不调用模型（测试 / 直调零漂移） */
  readonly repair?: TipsFormatRepairFn;
}

export interface ApplyTipsFormatRepairOutcome {
  readonly findings: readonly Finding[];
  /** 只在确有动作时在场 */
  readonly audit?: TipsFormatAudit;
  /** 本次是否真的发起了模型修复（调用方据此做 run 级封顶） */
  readonly usedOneShot: boolean;
}

/**
 * 对一批已产出 findings 做四段式修复：
 * 1. 确定性修复能修好的直接采用；
 * 2. 仍缺小节且注入了 `repair` 时，发起一次批量短修复；
 * 3. 模型修复仍不合格 / 未调用时，保留原文并计入 `unresolved`。
 *
 * 不丢弃任何 finding；不修改 tips 之外的字段。
 */
export async function applyTipsFormatRepair(
  input: ApplyTipsFormatRepairInput,
): Promise<ApplyTipsFormatRepairOutcome> {
  if (input.findings.length === 0) {
    return { findings: input.findings, usedOneShot: false };
  }
  const next: Finding[] = [...input.findings];
  const unresolved: { index: number; finding: Finding; allowModel: boolean }[] = [];
  let checked = 0;
  let deterministic = 0;

  input.findings.forEach((finding, index) => {
    const tips = finding.tips;
    if (tips === undefined) {
      return;
    }
    checked += 1;
    const repaired = repairTipsSections(tips.review, tips.suggestion);
    if (repaired.problems.length === 0) {
      if (repaired.changed) {
        deterministic += 1;
        next[index] = withTips(finding, {
          review: repaired.review,
          suggestion: repaired.suggestion,
          subcategory: tips.subcategory,
        });
      }
      return;
    }
    // 归一化兜底会把缺失的 tips.review 填成 description、suggestion 留空。
    // 这种「模型根本没产出 tips」的候选没有可修复的原文，短修复也无从改写，
    // 直接保留并计入 unresolved，避免为退化候选额外发模型请求。
    const synthesized = tips.suggestion.trim() === "" && tips.review.trim() === finding.description.trim();
    unresolved.push({ index, finding, allowModel: !synthesized });
  });

  let oneShot = 0;
  let usedOneShot = false;
  const modelCandidates = unresolved.filter((entry) => entry.allowModel);
  if (input.repair !== undefined && modelCandidates.length > 0) {
    const selected = modelCandidates.slice(0, MAX_TIPS_REPAIR_CANDIDATES);
    usedOneShot = true;
    let results: readonly TipsFormatRepairResult[] = [];
    try {
      results = await input.repair({
        round: input.round,
        candidates: selected.map(({ finding }) => ({
          id: finding.id,
          title: finding.title,
          description: finding.description,
          evidence: finding.evidence,
          review: finding.tips?.review ?? "",
          suggestion: finding.tips?.suggestion ?? "",
        })),
      });
    } catch {
      results = [];
    }
    const byId = new Map(results.map((result) => [result.id, result]));
    for (const entry of selected) {
      const result = byId.get(entry.finding.id);
      if (result === undefined || entry.finding.tips === undefined) {
        continue;
      }
      const repaired = repairTipsSections(result.review, result.suggestion);
      if (repaired.problems.length > 0) {
        continue;
      }
      oneShot += 1;
      next[entry.index] = withTips(entry.finding, {
        review: repaired.review,
        suggestion: repaired.suggestion,
        subcategory: entry.finding.tips.subcategory,
      });
    }
  }

  // 重新统计仍未修复的条目（模型修复成功的已从 unresolved 移除）
  const remaining: string[] = [];
  for (const entry of unresolved) {
    const current = next[entry.index];
    if (current === undefined) {
      continue;
    }
    const tips = current.tips;
    if (tips === undefined) {
      continue;
    }
    if (repairTipsSections(tips.review, tips.suggestion).problems.length > 0) {
      remaining.push(current.id);
    }
  }

  const audit =
    deterministic > 0 || oneShot > 0 || remaining.length > 0
      ? {
          checked,
          deterministic,
          oneShot,
          unresolved: remaining.length,
          ...(remaining.length > 0 ? { unresolvedCandidates: remaining.slice(0, 50) } : {}),
        }
      : undefined;
  return {
    findings: next,
    ...(audit !== undefined ? { audit } : {}),
    usedOneShot,
  };
}

function withTips(finding: Finding, tips: FindingTips): Finding {
  return { ...finding, tips };
}
