// M-06 Stage 1：not-reached top-K 第二遍覆盖。
//
// 动机：大 diff 的漏检 GT 多数落在账本 `not-reached` hunk；诊断显示按 hunk
// 增删行数排序的 top 30% 能覆盖约 61% 的 not-reached GT。本模块在第一遍检视
// 结束、候选已回填账本之后，只对排序最高的 not-reached hunk 再发一次
// candidate-only 的定向请求。
//
// 纪律：
// - 只处理 `not-reached(no-signal)`；truncated / budget 等已有现场原因不重发；
// - 只接受 candidate，**不接受 no-issue**，不回写 no-issue 账本；
// - 候选行号必须落在本次发出的 hunk 新侧区间内；
// - 新增候选仍走原候选门（schema / evidence / scope / 去重）；
// - 请求数 / hunk 数 / 字符数都有硬上限，超出的不计为已覆盖。

import type { FetchFunction } from "@earendil-works/pi-ai";

import type { CoverageHunkRef, CoverageLedger } from "../contracts/coverage.js";
import type { Finding } from "../contracts/finding.js";
import type { LlmUsage } from "../contracts/llm.js";
import type { NotReachedTopKAudit } from "../contracts/run.js";
import type { VerificationVerdict } from "../shared/parse.js";
import { addRootCauseKey, findingContentKey } from "../finding/finding-key.js";
import { applyCandidateGate } from "../gate/candidate-gate.js";
import { normalizeCandidates } from "../gate/candidate-normalize.js";
import type { DiffScope } from "../gate/diff-scope.js";
import { completeOneShot, extractJsonObject } from "../provider/one-shot-llm.js";
import { addUsage, ZERO_USAGE } from "../provider/usage-map.js";
import type { RetryPolicy } from "../shared/llm-retry.js";
import type { NotReachedTopKLimits } from "../shared/config-limits.js";
import { backfillCandidates } from "./coverage-ledger.js";
import { extractDiffHunks, type CoverageRepairHunk, type CoverageRepairUnit } from "./coverage-repair.js";
import {
  verifyRepairCandidates,
  type PendingRepairCandidate,
} from "./coverage-repair-verify.js";

export interface NotReachedTopKLlm {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly modelId: string;
  readonly timeoutMs: number;
  readonly retry?: RetryPolicy;
  readonly fetch?: FetchFunction;
  readonly maxTokens?: number;
}

export interface NotReachedTopKInput {
  readonly diff: string;
  readonly ledger: CoverageLedger;
  /** 主检视已产出的 findings（用于提示词“勿重复”与候选门去重） */
  readonly findings: readonly Finding[];
  readonly limits: NotReachedTopKLimits;
  readonly llm: NotReachedTopKLlm;
  /** 与主检视同一套 findingScope；缺省 = 不过滤 */
  readonly scope?: DiffScope;
}

export interface NotReachedTopKResult {
  readonly ledger: CoverageLedger;
  readonly findings: readonly Finding[];
  readonly audit: NotReachedTopKAudit;
  readonly usage: LlmUsage;
}

/** 一个按分数选中的 not-reached hunk */
export interface SelectedNotReachedHunk {
  readonly hunk: CoverageRepairHunk;
  readonly changedLines: number;
}

/** 一次请求携带的 top-K hunk（同一文件） */
export interface NotReachedTopKUnit {
  readonly file: string;
  readonly hunks: readonly CoverageRepairHunk[];
  readonly chars: number;
  /** 单元内最高分，用于预算不够时优先发高分单元 */
  readonly score: number;
}

export interface NotReachedTopKPlan {
  readonly units: readonly NotReachedTopKUnit[];
  /** 进入排序的 not-reached(no-signal) hunk 数 */
  readonly notReachedHunks: number;
  /** topFraction + maxHunks 选中的 hunk 数 */
  readonly selectedHunks: number;
  /** 选中但因 maxRequests 未发出的 hunk */
  readonly skipped: readonly CoverageHunkRef[];
}

export interface ParsedNotReachedTopK {
  readonly candidates: readonly unknown[];
  /** 与 `candidates` 等长：每条候选落在本次单元的哪个 hunk */
  readonly candidateHunks: readonly number[];
  readonly invalid: number;
}

const TOPK_MAX_TOKENS = 8_192;
const EXISTING_FINDINGS_LIMIT = 20;

const TOPK_SYSTEM_PROMPT = [
  "你负责对代码检视后仍未覆盖的 diff hunk 做第二遍定向补漏。",
  "这些 hunk 在第一遍检视中没有形成候选；请只根据给出的 hunk 正文重新判断。",
  "不读仓库、不调用工具、不推测未给出的文件。",
  "只在发现可验证的真实缺陷时输出 candidate；没有发现问题就输出空数组，不要为了覆盖而编造。",
  "不输出 no-issue，也不要输出解释性文字；只输出一个 JSON 对象：",
  '{"candidates":[{"id":"NR001","severity":"P1","category":"可靠性","file":"…","line":123,"title":"…","description":"…","evidence":["…"],"rule":"…","confidence":0.8,"tips":{"review":"…","suggestion":"…","subcategory":"…"}}]}',
  "候选字段规则：",
  "- id：本次请求内唯一，建议 NR001 开始；",
  "- severity：P0 / P1 / P2 / P3 之一；",
  "- category：可维护 / 安全 / 可靠性 / 可测试性 / 性能 / 可移植 / 可读性 之一；",
  "- file：必须等于本次请求的文件路径；",
  "- line：必须落在本次给出的某个 hunk 新侧行区间内；",
  "- title / description / evidence / rule：非空；evidence 必须引用 hunk 里的真实代码或行号；",
  "- confidence：0–1；tips 三个中文非空字符串。",
  "优先检查：空值 / 边界 / 错误处理 / 资源释放 / 并发 / 权限 / 输入校验 / 类型转换 / 兼容性 / 数据一致性。",
  "硬性约束：绝不编造文件、行号、代码摘录或符号；只输出 JSON。",
].join("\n");

/**
 * 按 hunk 增删行数（added + deleted）降序选出 top-K not-reached hunk，
 * 再按文件装箱成请求单元。
 *
 * 分数只来自 diff 本身，不使用任何 GT / 外部标签。同分时优先 hunk 文本更长、
 * 其次文件路径与 hunk 序号，保证确定性。
 */
export function planNotReachedTopK(input: {
  readonly diff: string;
  readonly ledger: CoverageLedger;
  readonly limits: NotReachedTopKLimits;
}): NotReachedTopKPlan {
  const hunksByFile = extractDiffHunks(input.diff);
  const candidates: SelectedNotReachedHunk[] = [];
  let notReachedHunks = 0;

  for (const file of input.ledger.files) {
    const hunks = hunksByFile.get(normalizePath(file.file));
    const byIndex = new Map((hunks ?? []).map((hunk) => [hunk.index, hunk]));
    for (const hunk of file.hunks) {
      if (hunk.status !== "not-reached") {
        continue;
      }
      if (hunk.cause !== undefined && hunk.cause !== "no-signal") {
        continue;
      }
      notReachedHunks += 1;
      const text = byIndex.get(hunk.index);
      if (text === undefined) {
        continue;
      }
      candidates.push({ hunk: text, changedLines: changedLinesOf(text.text) });
    }
  }

  if (candidates.length === 0) {
    return { units: [], notReachedHunks, selectedHunks: 0, skipped: [] };
  }

  candidates.sort(compareSelected);
  const target = Math.max(1, Math.ceil(notReachedHunks * input.limits.topFraction));
  const selected = candidates.slice(0, Math.min(target, input.limits.maxHunks));

  const byFile = new Map<string, SelectedNotReachedHunk[]>();
  for (const entry of selected) {
    const key = normalizePath(entry.hunk.file);
    const list = byFile.get(key) ?? [];
    list.push(entry);
    byFile.set(key, list);
  }

  const units: NotReachedTopKUnit[] = [];
  for (const entries of byFile.values()) {
    entries.sort(compareSelected);
    let current: CoverageRepairHunk[] = [];
    let currentChars = 0;
    let currentScore = 0;
    const flush = (): void => {
      if (current.length === 0) {
        return;
      }
      units.push({
        file: entries[0]?.hunk.file ?? current[0]?.file ?? "",
        hunks: current,
        chars: currentChars,
        score: currentScore,
      });
      current = [];
      currentChars = 0;
      currentScore = 0;
    };
    for (const entry of entries) {
      const nextCount = current.length + 1;
      const nextChars = currentChars + entry.hunk.text.length + 1;
      if (
        current.length > 0 &&
        (nextCount > input.limits.maxHunksPerRequest || nextChars > input.limits.maxChars)
      ) {
        flush();
      }
      current.push(entry.hunk);
      currentChars += entry.hunk.text.length + 1;
      currentScore = Math.max(currentScore, entry.changedLines);
      if (current.length >= input.limits.maxHunksPerRequest) {
        flush();
      }
    }
    flush();
  }

  units.sort((left, right) => {
    if (left.score !== right.score) {
      return right.score - left.score;
    }
    return left.file.localeCompare(right.file);
  });
  const capped = units.slice(0, input.limits.maxRequests);
  const skipped: CoverageHunkRef[] = [];
  for (const unit of units.slice(input.limits.maxRequests)) {
    skipped.push(...unit.hunks.map((hunk) => ({ file: unit.file, hunkIndex: hunk.index })));
  }
  return { units: capped, notReachedHunks, selectedHunks: selected.length, skipped };
}

/**
 * 解析 top-K 回执：只接受 `{"candidates":[...]}`。
 * 结构非法 / 文件不匹配 / 行号不在本次 hunk 内一律计入 `invalid`。
 */
export function parseNotReachedTopKReply(
  text: string,
  unit: NotReachedTopKUnit,
): ParsedNotReachedTopK {
  const parsed = extractJsonObject(text, { preferKey: "candidates" });
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { candidates: [], candidateHunks: [], invalid: 1 };
  }
  const raw = (parsed as { candidates?: unknown }).candidates;
  if (!Array.isArray(raw)) {
    return { candidates: [], candidateHunks: [], invalid: 1 };
  }

  const candidates: unknown[] = [];
  const candidateHunks: number[] = [];
  let invalid = 0;
  for (const candidate of raw) {
    const target = candidateTargetHunk(candidate, unit);
    if (target === undefined) {
      invalid += 1;
      continue;
    }
    candidates.push(candidate);
    candidateHunks.push(target.index);
  }
  return { candidates, candidateHunks, invalid };
}

/** 执行 not-reached top-K 第二遍；未启用时原样返回。 */
export async function runNotReachedTopK(
  input: NotReachedTopKInput,
): Promise<NotReachedTopKResult> {
  if (!input.limits.enabled) {
    return {
      ledger: input.ledger,
      findings: [],
      audit: emptyNotReachedTopKAudit(false, input.limits.topFraction),
      usage: ZERO_USAGE,
    };
  }

  const plan = planNotReachedTopK({
    diff: input.diff,
    ledger: input.ledger,
    limits: input.limits,
  });
  const rawCandidates: unknown[] = [];
  const candidateUnits: NotReachedTopKUnit[] = [];
  let usage: LlmUsage = ZERO_USAGE;
  let requests = 0;
  let failedRequests = 0;
  let invalid = 0;

  for (const unit of plan.units) {
    requests += 1;
    const completion = await completeOneShot({
      baseUrl: input.llm.baseUrl,
      apiKey: input.llm.apiKey,
      modelId: input.llm.modelId,
      system: TOPK_SYSTEM_PROMPT,
      user: buildNotReachedTopKUserMessage(unit, input.findings),
      timeoutMs: input.llm.timeoutMs,
      ...(input.llm.retry !== undefined ? { retry: input.llm.retry } : {}),
      maxTokens: input.llm.maxTokens ?? TOPK_MAX_TOKENS,
      responseFormat: "json_object",
      purpose: "not-reached-topk",
      ...(input.llm.fetch !== undefined ? { fetch: input.llm.fetch } : {}),
    });
    if (!completion.ok) {
      failedRequests += 1;
      continue;
    }
    if (completion.usage !== undefined) {
      usage = addUsage(usage, completion.usage);
    }
    const parsed = parseNotReachedTopKReply(completion.text, unit);
    invalid += parsed.invalid;
    parsed.candidates.forEach((candidate) => {
      rawCandidates.push(candidate);
      candidateUnits.push(unit);
    });
  }

  const normalized = normalizeCandidates({
    candidates: rawCandidates,
    round: 0,
    idPrefix: "not-reached-topk-candidate-",
  });
  // 与主检视 id 空间隔离：模型可能复用 F001，统一重编号为 NR001…
  const candidates = normalized.candidates.map((candidate, index) =>
    isRecord(candidate)
      ? { ...candidate, id: `NR${String(index + 1).padStart(3, "0")}` }
      : candidate,
  );
  const emittedIds = new Set(input.findings.map((finding) => finding.id));
  const emittedContentKeys = new Set(input.findings.map((finding) => findingContentKey(finding)));
  const emittedRootKeys = new Set<string>();
  for (const finding of input.findings) {
    addRootCauseKey(emittedRootKeys, finding);
  }
  // 与 coverage-repair v3 同一纪律：补漏候选不伪造 pass 裁决，交给独立证伪门。
  const pending: PendingRepairCandidate[] = [];
  const verifyUnits = new Map<NotReachedTopKUnit, CoverageRepairUnit>();
  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index];
    const unit = candidateUnits[index];
    if (isRecord(candidate) && unit !== undefined) {
      let verifyUnit = verifyUnits.get(unit);
      if (verifyUnit === undefined) {
        verifyUnit = { file: unit.file, wholeFile: false, hunks: unit.hunks, chars: unit.chars };
        verifyUnits.set(unit, verifyUnit);
      }
      pending.push({ unit: verifyUnit, candidate });
    }
  }
  const verification =
    pending.length > 0
      ? await verifyRepairCandidates({
          candidates: pending,
          llm: input.llm,
          ...(input.llm.maxTokens !== undefined ? { maxTokens: input.llm.maxTokens } : {}),
        })
      : undefined;
  if (verification !== undefined) {
    usage = addUsage(usage, verification.usage);
  }
  const verdicts: ReadonlyMap<string, VerificationVerdict> =
    verification?.verdicts ?? new Map<string, VerificationVerdict>();
  const gate = applyCandidateGate({
    candidates,
    verdicts,
    emittedIds,
    emittedContentKeys,
    emittedRootKeys,
    round: 0,
    ...(input.scope !== undefined ? { scope: input.scope } : {}),
  });
  const findings = gate.findings;
  const ledger = backfillCandidates(input.ledger, findings, "repair");

  return {
    ledger,
    findings,
    usage,
    audit: {
      enabled: true,
      notReachedHunks: plan.notReachedHunks,
      selectedHunks: plan.selectedHunks,
      topFraction: input.limits.topFraction,
      requests,
      failedRequests,
      candidates: rawCandidates.length,
      acceptedFindings: findings.length,
      rejectedCandidates: rawCandidates.length - findings.length + invalid,
      skippedByBudget: plan.skipped.length,
      usage,
      ...(verification !== undefined
        ? {
            verification: {
              requests: verification.requests,
              failedRequests: verification.failedRequests,
              accepted: verification.accepted,
              rejected: verification.rejected,
              unverified: verification.unverified,
              usage: verification.usage,
            },
          }
        : {}),
    },
  };
}

/** 分片聚合：top-K 审计按片求和；任一片启用即 `enabled=true` */
export function mergeNotReachedTopKAudits(
  audits: readonly NotReachedTopKAudit[],
): NotReachedTopKAudit {
  if (audits.length === 0) {
    return emptyNotReachedTopKAudit(false, 0);
  }
  let usage: LlmUsage = ZERO_USAGE;
  let enabled = false;
  let notReachedHunks = 0;
  let selectedHunks = 0;
  let requests = 0;
  let failedRequests = 0;
  let candidates = 0;
  let acceptedFindings = 0;
  let rejectedCandidates = 0;
  let skippedByBudget = 0;
  let topFraction = 0;
  let verifierUsage: LlmUsage = ZERO_USAGE;
  let verifierRequests = 0;
  let verifierFailedRequests = 0;
  let verifierAccepted = 0;
  let verifierRejected = 0;
  let verifierUnverified = 0;
  let hasVerification = false;
  for (const audit of audits) {
    enabled = enabled || audit.enabled;
    notReachedHunks += audit.notReachedHunks;
    selectedHunks += audit.selectedHunks;
    requests += audit.requests;
    failedRequests += audit.failedRequests;
    candidates += audit.candidates;
    acceptedFindings += audit.acceptedFindings;
    rejectedCandidates += audit.rejectedCandidates;
    skippedByBudget += audit.skippedByBudget;
    topFraction = Math.max(topFraction, audit.topFraction);
    usage = addUsage(usage, audit.usage);
    if (audit.verification !== undefined) {
      hasVerification = true;
      verifierRequests += audit.verification.requests;
      verifierFailedRequests += audit.verification.failedRequests;
      verifierAccepted += audit.verification.accepted;
      verifierRejected += audit.verification.rejected;
      verifierUnverified += audit.verification.unverified;
      verifierUsage = addUsage(verifierUsage, audit.verification.usage);
    }
  }
  return {
    enabled,
    notReachedHunks,
    selectedHunks,
    topFraction,
    requests,
    failedRequests,
    candidates,
    acceptedFindings,
    rejectedCandidates,
    skippedByBudget,
    usage,
    ...(hasVerification
      ? {
          verification: {
            requests: verifierRequests,
            failedRequests: verifierFailedRequests,
            accepted: verifierAccepted,
            rejected: verifierRejected,
            unverified: verifierUnverified,
            usage: verifierUsage,
          },
        }
      : {}),
  };
}

function emptyNotReachedTopKAudit(enabled: boolean, topFraction: number): NotReachedTopKAudit {
  return {
    enabled,
    notReachedHunks: 0,
    selectedHunks: 0,
    topFraction,
    requests: 0,
    failedRequests: 0,
    candidates: 0,
    acceptedFindings: 0,
    rejectedCandidates: 0,
    skippedByBudget: 0,
    usage: ZERO_USAGE,
  };
}

function buildNotReachedTopKUserMessage(
  unit: NotReachedTopKUnit,
  findings: readonly Finding[],
): string {
  const existing = findings
    .filter((finding) => normalizePath(finding.file) === normalizePath(unit.file))
    .slice(0, EXISTING_FINDINGS_LIMIT)
    .map((finding) => ({
      id: finding.id,
      line: finding.line,
      severity: finding.severity,
      title: finding.title,
    }));
  return [
    `文件：${unit.file}`,
    "范围：第一遍未覆盖的 hunk（只审下面列出的 hunk）",
    `已有意见（勿重复）：${JSON.stringify(existing)}`,
    "",
    ...unit.hunks.map((hunk) =>
      [`### Hunk ${String(hunk.index)}（新侧 ${rangeLabel(hunk.new)}）`, hunk.text].join("\n"),
    ),
    "",
    "请只输出 candidates；没有真实缺陷就输出空数组。",
  ].join("\n");
}

function candidateTargetHunk(
  candidate: unknown,
  unit: NotReachedTopKUnit,
): CoverageRepairHunk | undefined {
  if (!isRecord(candidate)) {
    return undefined;
  }
  if (typeof candidate.file !== "string" || normalizePath(candidate.file) !== normalizePath(unit.file)) {
    return undefined;
  }
  if (typeof candidate.line !== "number" || !Number.isInteger(candidate.line)) {
    return undefined;
  }
  return unit.hunks.find((hunk) => lineInRange(candidate.line as number, hunk.new));
}

function changedLinesOf(text: string): number {
  let count = 0;
  for (const line of text.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) {
      count += 1;
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      count += 1;
    }
  }
  return count;
}

function compareSelected(left: SelectedNotReachedHunk, right: SelectedNotReachedHunk): number {
  if (left.changedLines !== right.changedLines) {
    return right.changedLines - left.changedLines;
  }
  const lengthDiff = right.hunk.text.length - left.hunk.text.length;
  if (lengthDiff !== 0) {
    return lengthDiff;
  }
  const fileOrder = left.hunk.file.localeCompare(right.hunk.file);
  if (fileOrder !== 0) {
    return fileOrder;
  }
  return left.hunk.index - right.hunk.index;
}

function rangeLabel(range: { readonly start: number; readonly count: number }): string {
  return range.count > 0 ? `${String(range.start)}-${String(range.start + range.count - 1)}` : "0";
}

function lineInRange(line: number, range: { readonly start: number; readonly count: number }): boolean {
  return range.count > 0 && line >= range.start && line < range.start + range.count;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizePath(value: string): string {
  return value.replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
}
