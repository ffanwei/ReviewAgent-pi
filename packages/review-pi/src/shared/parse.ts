// 阶段回复解析（测量常量面语义：容错、有界、可审计——解析失败不抛异常，
// 记入 note，loop 以空结果继续）。
//
// P0：宽松提取统一走 `shared/model-json`（整串 → 剥围栏 → 花括号配平扫描；
// 多对象优先取「含目标键的最后一个对象」）。失败保留分级原因，供审计与
// stderr 可见性使用；「不重试 / 有界推进」语义不变。

import type { ModelJsonFailureKind } from "../contracts/run.js";
import { extractModelJson } from "./model-json.js";

export type { ModelJsonFailureKind };

export interface HunkReviewClaim {
  readonly file: string;
  readonly hunk: number;
  readonly status: "candidate" | "no-issue";
  readonly reason: string;
  /**
   * M-08：no-issue 的正面证据。M-04 不要求；M-08 在 loop 里只接受非空 evidence
   * 且目标 hunk 命中的回执。
   */
  readonly evidence?: readonly string[];
}

export interface CandidatesParseResult {
  /** 原始候选对象列表（未经 Schema 校验） */
  readonly candidates: readonly unknown[];
  /** Phase 5 逐 hunk 回执（M-04 Stage 1）；缺省 / 非法条目为空数组 */
  readonly hunkReviews: readonly HunkReviewClaim[];
  readonly note?: string;
  /** 解析失败的分级原因（成功时缺席） */
  readonly failure?: ModelJsonFailureKind;
}

export interface VerificationVerdict {
  readonly pass: boolean;
  readonly reason: string;
}

export interface VerificationParseResult {
  readonly verdicts: ReadonlyMap<string, VerificationVerdict>;
  /**
   * Evidence Verification 回复的 complete 信号：**只有显式布尔 `false` 才要求再跑一轮**；
   * 字段缺失 / 非布尔值一律按 `true`（ADR-0105）。结构不可用（连 `verdicts` 数组都没有）
   * 或整段不可解析时仍按 `false` 处理，让已有的同阶段重试 / 短修复链有机会恢复
   * （有界推进）。
   */
  readonly complete: boolean;
  readonly note?: string;
  /** 解析失败的分级原因（成功时缺席） */
  readonly failure?: ModelJsonFailureKind;
}

/**
 * 尝试解析 JSON 回复；宽松提取失败返回 undefined。
 * `preferKey` 只在多对象场景生效（取含该键的最后一个对象）。
 */
export function parseJsonReply(content: string, preferKey?: string): unknown {
  return extractModelJson(content, preferKey !== undefined ? { preferKey } : {}).value;
}

/** 解析 Deep Reasoning 回复的 candidates 数组 */
export function parseCandidatesReply(content: string): CandidatesParseResult {
  const extraction = extractModelJson(content, { preferKey: "candidates" });
  if (extraction.failure !== undefined && extraction.failure !== "missing-key") {
    return {
      candidates: [],
      hunkReviews: [],
      note: candidatesNote(extraction.failure),
      failure: extraction.failure,
    };
  }
  const parsed = extraction.value;
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { candidates: [], hunkReviews: [], note: "深度推理回复不是合法 JSON", failure: "not-json" };
  }
  const candidates = (parsed as { candidates?: unknown }).candidates;
  if (!Array.isArray(candidates)) {
    return {
      candidates: [],
      hunkReviews: [],
      note: "深度推理回复没有 candidates 数组",
      failure: "missing-key",
    };
  }
  return {
    candidates,
    hunkReviews: parseHunkReviews((parsed as { hunkReviews?: unknown }).hunkReviews),
  };
}

/** 逐 hunk 回执的宽松解析：非法条目跳过，重复 (file,hunk) 只留第一条。 */
function parseHunkReviews(raw: unknown): readonly HunkReviewClaim[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const claims: HunkReviewClaim[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue;
    const record = entry as { file?: unknown; hunk?: unknown; hunkIndex?: unknown; status?: unknown; reason?: unknown; evidence?: unknown };
    const file = typeof record.file === "string" ? record.file.trim().replace(/\\/g, "/") : "";
    const hunk = Number(record.hunk ?? record.hunkIndex);
    const status = record.status;
    const reason = typeof record.reason === "string" ? record.reason.trim() : "";
    const evidence = Array.isArray(record.evidence)
      ? record.evidence
          .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
          .map((item) => item.trim())
      : [];
    if (file.length === 0 || !Number.isInteger(hunk) || hunk < 1) continue;
    if (status !== "candidate" && status !== "no-issue") continue;
    if (status === "no-issue" && reason.length === 0) continue;
    const key = `${file}\u0000${String(hunk)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    claims.push({
      file,
      hunk,
      status,
      reason,
      ...(evidence.length > 0 ? { evidence } : {}),
    });
  }
  return claims;
}

/** 解析 Evidence Verification 回复的 verdicts + complete */
export function parseVerificationReply(content: string): VerificationParseResult {
  const extraction = extractModelJson(content, { preferKey: "verdicts" });
  if (extraction.failure !== undefined && extraction.failure !== "missing-key") {
    return {
      verdicts: new Map(),
      complete: false,
      note: verificationNote(extraction.failure),
      failure: extraction.failure,
    };
  }
  const parsed = extraction.value;
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {
      verdicts: new Map(),
      complete: false,
      note: "证据核验回复不是合法 JSON",
      failure: "not-json",
    };
  }
  const record = parsed as { verdicts?: unknown; complete?: unknown };
  const verdicts = new Map<string, VerificationVerdict>();
  let note: string | undefined;
  let failure: ModelJsonFailureKind | undefined;
  if (Array.isArray(record.verdicts)) {
    for (const entry of record.verdicts) {
      const mapped = mapVerdict(entry);
      if (mapped !== undefined) {
        verdicts.set(mapped.id, mapped.verdict);
      } else {
        note = "证据核验回复含非法裁决条目";
      }
    }
  } else {
    note = "证据核验回复没有 verdicts 数组";
    failure = "missing-key";
  }
  // 结构完整（有 verdicts 数组）时：只有显式 false 才请求下一轮；缺失 / "true" /
  // null / 其它值都按完成处理（ADR-0105：模型漏字段不应放大成一次完整六阶段重跑）。
  // 结构不完整（连 verdicts 数组都没有）时保守：只有显式 true 才停，其余按续轮，
  // 保留既有的轮级恢复机会。
  const complete = failure === undefined ? record.complete !== false : record.complete === true;
  return {
    verdicts,
    complete,
    ...(note !== undefined ? { note } : {}),
    ...(failure !== undefined ? { failure } : {}),
  };
}

/** 分级原因 → 英文诊断（保留 "JSON" 字样：审计/降级原因按它 grep） */
function candidatesNote(kind: ModelJsonFailureKind): string {
  switch (kind) {
    case "empty":
      return "深度推理回复为空";
    case "truncated":
      return "深度推理回复是被截断的 JSON 对象";
    case "not-json":
      return "深度推理回复不是合法 JSON";
    case "missing-key":
      return "深度推理回复没有 candidates 数组";
  }
}

function verificationNote(kind: ModelJsonFailureKind): string {
  switch (kind) {
    case "empty":
      return "证据核验回复为空";
    case "truncated":
      return "证据核验回复是被截断的 JSON 对象";
    case "not-json":
      return "证据核验回复不是合法 JSON";
    case "missing-key":
      return "证据核验回复没有 verdicts 数组";
  }
}

function mapVerdict(entry: unknown): { id: string; verdict: VerificationVerdict } | undefined {
  if (typeof entry !== "object" || entry === null) {
    return undefined;
  }
  const record = entry as { id?: unknown; pass?: unknown; reason?: unknown };
  if (typeof record.id !== "string" || record.id.length === 0) {
    return undefined;
  }
  return {
    id: record.id,
    verdict: {
      pass: record.pass === true,
      reason: typeof record.reason === "string" ? record.reason : "",
    },
  };
}
