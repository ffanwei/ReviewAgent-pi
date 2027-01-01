// RQ-27：已有 main candidate 的高风险 hunk 的兄弟缺陷补检。
// 纯规划器 + 多 issue parser + 默认关闭的 review-pass 执行旁路与分片聚合。

import type { CoverageLedger } from "../contracts/coverage.js";
import type { Finding } from "../contracts/finding.js";
import type { LlmUsage } from "../contracts/llm.js";
import type {
  CandidateCompletenessAudit,
  CandidateCompletenessCandidateAudit,
  CandidateCompletenessHunkAudit,
  GenericReviewSuppressionRecord,
} from "../contracts/run.js";
import type { CandidateCompletenessLimits, GenericReviewLimits, ThinkingLimits } from "../shared/config-limits.js";
import { DEFAULT_LIMITS } from "../shared/config-limits.js";
import { countItemKeys } from "../shared/parse.js";
import { extractJsonObject } from "../provider/one-shot-llm.js";
import { invokeStructured, type StructuredParse } from "../provider/structured-reply.js";
import { thinkingExtrasFor } from "../provider/thinking-extras.js";
import { addUsage, ZERO_USAGE } from "../provider/usage-map.js";
import { applyCandidateGate } from "../gate/candidate-gate.js";
import { normalizeCandidates } from "../gate/candidate-normalize.js";
import type { DiffScope } from "../gate/diff-scope.js";
import { addRootCauseKey, findingContentKey } from "../finding/finding-key.js";
import { applyTipsFormatRepair, createTipsFormatRepair } from "../loop/tips-repair.js";
import { mergeTipsFormatAudits } from "../loop/tips-sections.js";
import { PLAIN_TIPS_CLAUSE } from "../loop/tips-style.js";
import { TIPS_SECTION_CONTRACT } from "../loop/tips-sections.js";
import { filterGenericSuggestions } from "../shared/generic-review-policy.js";
import { backfillCandidates } from "./coverage-ledger.js";
import {
  extractDiffHunks,
  type CoverageRepairHunk,
  type CoverageRepairLlm,
  type CoverageRepairUnit,
} from "./coverage-repair.js";
import { verifyRepairCandidates, type PendingRepairCandidate } from "./coverage-repair-verify.js";

export type CandidateCompletenessRiskReason =
  | "large-change"
  | "branching"
  | "api-boundary"
  | "state-mutation";

export type CandidateCompletenessSkipReason =
  | "budget"
  | "input-cap"
  | "existing-candidates-cap"
  | "existing-chars-cap";

export interface CandidateCompletenessExisting {
  readonly id: string;
  readonly line: number;
  readonly severity: string;
  readonly category: string;
  readonly rule: string;
  readonly title: string;
  readonly description: string;
  readonly evidence: readonly string[];
}

export interface CandidateCompletenessUnit {
  readonly file: string;
  readonly hunk: CoverageRepairHunk;
  readonly existingCandidates: readonly CandidateCompletenessExisting[];
  readonly riskReasons: readonly CandidateCompletenessRiskReason[];
  readonly riskScore: number;
  readonly changedLines: number;
  readonly existingCandidateChars: number;
  readonly maxIssuesPerHunk: number;
  readonly inputChars: number;
  readonly userPrompt: string;
}

export interface CandidateCompletenessSkipped {
  readonly file: string;
  readonly hunkIndex: number;
  readonly reason: CandidateCompletenessSkipReason;
  readonly riskReasons: readonly CandidateCompletenessRiskReason[];
  readonly riskScore: number;
  readonly changedLines: number;
}

export interface CandidateCompletenessPlan {
  readonly units: readonly CandidateCompletenessUnit[];
  readonly skipped: readonly CandidateCompletenessSkipped[];
  /** 能 join 到冻结 main findings 的 candidate hunk 数，不限风险规则。 */
  readonly candidateHunks: number;
  /** 命中任一固定风险规则的 main candidate hunk 数。 */
  readonly eligibleHunks: number;
}

const BRANCHING = /\b(?:if|else|for|while|switch|case|catch|match|loop)\b|&&|\|\|/;
const API_BOUNDARY = /\b(?:fetch|axios|rpc|grpc|route|controller|endpoint)\b|https?:\/\//i;
const STATE_MUTATION = /\b(?:commit|rollback|save|update|insert|delete|write|publish|subscribe|lock|unlock|dispatch|setState|set_state|transaction)\b/i;

function normalizePath(path: string): string {
  return path.replaceAll("\\", "/").replace(/^\.\//, "").toLowerCase();
}

function projectFinding(finding: Finding): CandidateCompletenessExisting {
  return {
    id: finding.id,
    line: finding.line,
    severity: finding.severity,
    category: finding.category,
    rule: finding.rule,
    title: finding.title,
    description: finding.description,
    evidence: finding.evidence,
  };
}

export function buildCandidateCompletenessUserMessage(input: {
  readonly file: string;
  readonly hunk: CoverageRepairHunk;
  readonly existingCandidates: readonly CandidateCompletenessExisting[];
  readonly maxIssuesPerHunk: number;
}): string {
  return [
    "请补检这个已有检视意见的 diff hunk，只找已有意见未覆盖的独立缺陷。",
    `文件：${input.file}`,
    `Hunk：${String(input.hunk.index)}`,
    "已有 candidates（必须逐项比较，不得改写或重复）：",
    JSON.stringify(input.existingCandidates),
    "Hunk 正文：",
    input.hunk.text,
    `最多返回 ${String(input.maxIssuesPerHunk)} 个独立缺陷；没有则明确 no-additional-issue。`,
  ].join("\n");
}

export interface CandidateCompletenessParsedIssue {
  readonly candidate: Record<string, unknown>;
  readonly rootCauseDifference: string;
  readonly comparedTo: readonly string[];
}

export type CandidateCompletenessParsedReply =
  | {
      readonly kind: "additional-independent-issues";
      readonly issues: readonly CandidateCompletenessParsedIssue[];
      readonly invalid: number;
    }
  | { readonly kind: "no-additional-issue"; readonly reason: string; readonly comparedTo: readonly string[]; readonly invalid: 0 }
  | { readonly kind: "needs-context"; readonly need: string; readonly comparedTo: readonly string[]; readonly invalid: 0 };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function schemaFailure(note: string): StructuredParse<never> {
  return { ok: false, failure: { kind: "schema", note } };
}

function validComparedTo(value: unknown, unit: CandidateCompletenessUnit): value is readonly string[] {
  if (!Array.isArray(value) || value.some((id) => typeof id !== "string")) {
    return false;
  }
  const expected = unit.existingCandidates.map((candidate) => candidate.id);
  return value.length === expected.length &&
    new Set(value).size === value.length &&
    expected.every((id) => value.includes(id));
}

function validRawCandidate(value: unknown, unit: CandidateCompletenessUnit): value is Record<string, unknown> {
  if (!isRecord(value) || typeof value.id !== "string" || value.id.trim() === "") {
    return false;
  }
  return typeof value.file === "string" &&
    normalizePath(value.file) === normalizePath(unit.file) &&
    typeof value.line === "number" && Number.isInteger(value.line) &&
    unit.hunk.new.count > 0 && value.line >= unit.hunk.new.start &&
    value.line < unit.hunk.new.start + unit.hunk.new.count;
}

export function parseCandidateCompletenessReply(
  text: string,
  unit: CandidateCompletenessUnit,
): StructuredParse<CandidateCompletenessParsedReply> {
  const parsed = extractJsonObject(text);
  if (!isRecord(parsed) || parsed.hunk !== unit.hunk.index || typeof parsed.kind !== "string") {
    return schemaFailure("candidate completeness 回执对象或 hunk 非法");
  }
  if (parsed.kind === "no-additional-issue" || parsed.kind === "needs-context") {
    if (!validComparedTo(parsed.comparedTo, unit)) {
      return schemaFailure("comparedTo 必须完整覆盖 existing candidates");
    }
    const field = parsed.kind === "no-additional-issue" ? "reason" : "need";
    const value = parsed[field];
    if (typeof value !== "string" || value.trim() === "") {
      return schemaFailure(`${field} 不能为空`);
    }
    if (parsed.kind === "no-additional-issue") {
      return { ok: true, value: { kind: parsed.kind, reason: value.trim(), comparedTo: parsed.comparedTo, invalid: 0 } };
    }
    return { ok: true, value: { kind: parsed.kind, need: value.trim(), comparedTo: parsed.comparedTo, invalid: 0 } };
  }
  if (parsed.kind !== "additional-independent-issues" || !Array.isArray(parsed.issues)) {
    return schemaFailure("未知 candidate completeness 回执 kind");
  }
  const rawIssues = parsed.issues;
  if (rawIssues.length < 1 || rawIssues.length > unit.maxIssuesPerHunk) {
    return schemaFailure("issues 数量非法");
  }
  if (countItemKeys(text, "issues", "id") > rawIssues.length) {
    return schemaFailure("issues.candidate.id 存在重复键折叠");
  }
  const issues: CandidateCompletenessParsedIssue[] = [];
  const seenIds = new Set<string>();
  let invalid = 0;
  for (const raw of rawIssues) {
    if (!isRecord(raw) || typeof raw.rootCauseDifference !== "string" || raw.rootCauseDifference.trim() === "" ||
      !validComparedTo(raw.comparedTo, unit) || !validRawCandidate(raw.candidate, unit)) {
      invalid += 1;
      continue;
    }
    const id = (raw.candidate.id as string).trim().toLowerCase();
    if (seenIds.has(id)) {
      return schemaFailure("issues.candidate.id 必须唯一");
    }
    seenIds.add(id);
    issues.push({
      candidate: raw.candidate,
      rootCauseDifference: raw.rootCauseDifference.trim(),
      comparedTo: raw.comparedTo,
    });
  }
  if (issues.length === 0) {
    return schemaFailure("没有合法 independent issues");
  }
  return { ok: true, value: { kind: "additional-independent-issues", issues, invalid } };
}

function analyzeHunk(hunk: CoverageRepairHunk): {
  readonly riskReasons: readonly CandidateCompletenessRiskReason[];
  readonly riskScore: number;
  readonly changedLines: number;
} {
  let changedLines = 0;
  const added: string[] = [];
  for (const line of hunk.text.split("\n")) {
    if (line.startsWith("+") && !line.startsWith("+++")) {
      changedLines += 1;
      added.push(line.slice(1));
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      changedLines += 1;
    }
  }
  const riskReasons: CandidateCompletenessRiskReason[] = [];
  let riskScore = 0;
  if (changedLines >= 20) {
    riskReasons.push("large-change");
    riskScore += 1;
  }
  if (added.some((line) => BRANCHING.test(line))) {
    riskReasons.push("branching");
    riskScore += 2;
  }
  if (added.some((line) => API_BOUNDARY.test(line))) {
    riskReasons.push("api-boundary");
    riskScore += 4;
  }
  if (added.some((line) => STATE_MUTATION.test(line))) {
    riskReasons.push("state-mutation");
    riskScore += 4;
  }
  return { riskReasons, riskScore, changedLines };
}

export function planCandidateCompleteness(input: {
  readonly diff: string;
  readonly ledger: CoverageLedger;
  /** 冻结的 main findings；repair/CC findings 不得传入该选择输入。 */
  readonly findings: readonly Finding[];
  readonly limits: CandidateCompletenessLimits;
}): CandidateCompletenessPlan {
  if (!input.limits.enabled) {
    return { units: [], skipped: [], candidateHunks: 0, eligibleHunks: 0 };
  }
  const hunksByFile = extractDiffHunks(input.diff);
  const findingsById = new Map(input.findings.map((finding) => [finding.id, finding]));
  const candidates: {
    readonly file: string;
    readonly hunk: CoverageRepairHunk;
    readonly existingCandidates: readonly CandidateCompletenessExisting[];
    readonly riskReasons: readonly CandidateCompletenessRiskReason[];
    readonly riskScore: number;
    readonly changedLines: number;
    readonly existingCandidateChars: number;
  }[] = [];
  let candidateHunks = 0;

  for (const file of input.ledger.files) {
    const texts = hunksByFile.get(normalizePath(file.file));
    if (texts === undefined) {
      continue;
    }
    const byIndex = new Map(texts.map((hunk) => [hunk.index, hunk]));
    for (const coverage of file.hunks) {
      if (coverage.status !== "candidate" || !(coverage.sources ?? []).includes("main")) {
        continue;
      }
      const hunk = byIndex.get(coverage.index);
      if (hunk === undefined) {
        continue;
      }
      const existing = (coverage.findingIds ?? [])
        .map((id) => findingsById.get(id))
        .filter((finding): finding is Finding =>
          finding !== undefined &&
          normalizePath(finding.file) === normalizePath(file.file) &&
          finding.line >= hunk.new.start &&
          finding.line < hunk.new.start + hunk.new.count,
        )
        .sort((left, right) => left.line - right.line || left.id.localeCompare(right.id))
        .map(projectFinding);
      if (existing.length === 0) {
        continue;
      }
      candidateHunks += 1;
      const analysis = analyzeHunk(hunk);
      if (analysis.riskReasons.length === 0) {
        continue;
      }
      candidates.push({
        file: file.file,
        hunk,
        existingCandidates: existing,
        ...analysis,
        existingCandidateChars: JSON.stringify(existing).length,
      });
    }
  }

  candidates.sort((left, right) =>
    right.riskScore - left.riskScore ||
    right.changedLines - left.changedLines ||
    left.file.localeCompare(right.file) ||
    left.hunk.index - right.hunk.index,
  );
  const units: CandidateCompletenessUnit[] = [];
  const skipped: CandidateCompletenessSkipped[] = [];
  for (const candidate of candidates) {
    const base = {
      file: candidate.file,
      hunkIndex: candidate.hunk.index,
      riskReasons: candidate.riskReasons,
      riskScore: candidate.riskScore,
      changedLines: candidate.changedLines,
    };
    if (candidate.existingCandidates.length > input.limits.maxExistingCandidates) {
      skipped.push({ ...base, reason: "existing-candidates-cap" });
      continue;
    }
    if (candidate.existingCandidateChars > input.limits.maxExistingCandidateChars) {
      skipped.push({ ...base, reason: "existing-chars-cap" });
      continue;
    }
    const userPrompt = buildCandidateCompletenessUserMessage({
      file: candidate.file,
      hunk: candidate.hunk,
      existingCandidates: candidate.existingCandidates,
      maxIssuesPerHunk: input.limits.maxIssuesPerHunk,
    });
    if (userPrompt.length > input.limits.maxChars) {
      skipped.push({ ...base, reason: "input-cap" });
      continue;
    }
    if (units.length >= input.limits.maxRequests) {
      skipped.push({ ...base, reason: "budget" });
      continue;
    }
    units.push({
      file: candidate.file,
      hunk: candidate.hunk,
      existingCandidates: candidate.existingCandidates,
      riskReasons: candidate.riskReasons,
      riskScore: candidate.riskScore,
      changedLines: candidate.changedLines,
      existingCandidateChars: candidate.existingCandidateChars,
      maxIssuesPerHunk: input.limits.maxIssuesPerHunk,
      inputChars: userPrompt.length,
      userPrompt,
    });
  }
  return { units, skipped, candidateHunks, eligibleHunks: candidates.length };
}

const COMPLETENESS_SYSTEM_PROMPT = [
  "你负责对已有代码检视意见的 hunk 做兄弟缺陷补检。",
  "只根据给出的 hunk 与已有 candidates 判断，不读仓库、不调用工具。",
  "必须逐项比较全部已有 candidates，只报告根因或失败路径独立的新缺陷，不得改写或重复。",
  "只输出一个 JSON 对象，支持三种 kind：additional-independent-issues / no-additional-issue / needs-context。",
  "additional-independent-issues 的 issues 每项必须含 candidate、非空 rootCauseDifference、完整 comparedTo。",
  "no-additional-issue 需要非空 reason；needs-context 需要非空 need；二者也必须带完整 comparedTo。",
  "candidate 字段与主检视 schema 相同，file 必须等于输入文件，line 必须位于输入 hunk 新侧区间。",
  "candidate.id 在 issues 内唯一；severity=P0/P1/P2/P3；category=可维护/安全/可靠性/可测试性/性能/可移植/可读性。",
  "title/description/evidence/rule/tips.subcategory 非空；evidence 必须引用 hunk 真实代码或行号；confidence 为 0–1。",
  `tips.review 与 tips.suggestion：${PLAIN_TIPS_CLAUSE}。${TIPS_SECTION_CONTRACT}`,
  "示例：{\"kind\":\"additional-independent-issues\",\"hunk\":1,\"issues\":[{\"rootCauseDifference\":\"不同于已有 F001 的根因\",\"comparedTo\":[\"F001\"],\"candidate\":{\"id\":\"CC-TMP1\",\"severity\":\"P1\",\"category\":\"可靠性\",\"file\":\"src/a.ts\",\"line\":2,\"title\":\"…\",\"description\":\"…\",\"evidence\":[\"…\"],\"rule\":\"…\",\"confidence\":0.8,\"tips\":{\"review\":\"…\",\"suggestion\":\"…\",\"subcategory\":\"…\"}}}]}",
  "无新增时输出 {\"kind\":\"no-additional-issue\",\"hunk\":1,\"reason\":\"…\",\"comparedTo\":[\"F001\"]}；缺上下文时输出 {\"kind\":\"needs-context\",\"hunk\":1,\"need\":\"…\",\"comparedTo\":[\"F001\"]}。",
].join("\n");

export interface CandidateCompletenessRunInput {
  readonly diff: string;
  readonly ledger: CoverageLedger;
  /** 冻结 main findings：资格与 existing prompt 唯一来源。 */
  readonly mainFindings: readonly Finding[];
  /** 最终确定性防撞集合，通常为 main + repair；不参与首轮选择/prompt。 */
  readonly dedupFindings?: readonly Finding[];
  readonly limits: CandidateCompletenessLimits;
  readonly llm: CoverageRepairLlm;
  readonly thinking?: ThinkingLimits;
  readonly scope?: DiffScope;
  readonly genericReview?: GenericReviewLimits;
  /** 分片号 1-based；用于稳定 CC-S02-001 id，单遍缺省为 CC001。 */
  readonly shard?: number;
}

export interface CandidateCompletenessRunResult {
  readonly ledger: CoverageLedger;
  /** gate accepted，不等于后续 selection 后的 official findings。 */
  readonly findings: readonly Finding[];
  readonly presentationFindings: readonly Finding[];
  readonly suppressedFindingKeys: readonly string[];
  readonly audit: CandidateCompletenessAudit;
  readonly usage: LlmUsage;
  readonly genericReview?: GenericReviewSuppressionRecord;
}

interface CompletenessCandidateContext {
  readonly id: string;
  readonly candidate: Record<string, unknown>;
  readonly issue: CandidateCompletenessParsedIssue;
  readonly unit: CandidateCompletenessUnit;
  readonly repairUnit: CoverageRepairUnit;
}

interface CompletenessHunkDraft {
  readonly file: string;
  readonly hunkIndex: number;
  readonly riskReasons: readonly string[];
  readonly riskScore: number;
  readonly changedLines: number;
  readonly existingCandidateIds: readonly string[];
  readonly inputChars: number;
  outcome: CandidateCompletenessHunkAudit["outcome"];
  readonly rawCandidateIds: string[];
  readonly acceptedFindingIds: string[];
}

function emptyCompletenessAudit(enabled: boolean): CandidateCompletenessAudit {
  return {
    enabled,
    candidateHunks: 0,
    eligibleHunks: 0,
    hunksSent: 0,
    requests: 0,
    failedRequests: 0,
    invalidReceipts: 0,
    skippedByBudget: 0,
    skippedByInputCap: 0,
    skippedByExistingBudget: 0,
    noAdditionalIssueHunks: 0,
    needsContextHunks: 0,
    candidates: 0,
    duplicateCandidates: 0,
    rejectedCandidates: 0,
    acceptedFindings: 0,
    usage: ZERO_USAGE,
    candidatesAudit: [],
    hunks: [],
  };
}

export function mergeCandidateCompletenessAudits(
  audits: readonly CandidateCompletenessAudit[],
): CandidateCompletenessAudit | undefined {
  const enabled = audits.filter((audit) => audit.enabled);
  if (enabled.length === 0) return undefined;
  const sum = (pick: (audit: CandidateCompletenessAudit) => number): number =>
    enabled.reduce((total, audit) => total + pick(audit), 0);
  const usage = enabled.reduce<LlmUsage>((total, audit) => addUsage(total, audit.usage), ZERO_USAGE);
  const verificationAudits = enabled.flatMap((audit) => audit.verification !== undefined ? [audit.verification] : []);
  const verification = verificationAudits.length > 0
    ? {
        requests: verificationAudits.reduce((n, audit) => n + audit.requests, 0),
        failedRequests: verificationAudits.reduce((n, audit) => n + audit.failedRequests, 0),
        accepted: verificationAudits.reduce((n, audit) => n + audit.accepted, 0),
        rejected: verificationAudits.reduce((n, audit) => n + audit.rejected, 0),
        unverified: verificationAudits.reduce((n, audit) => n + audit.unverified, 0),
        usage: verificationAudits.reduce<LlmUsage>((total, audit) => addUsage(total, audit.usage), ZERO_USAGE),
      }
    : undefined;
  const tipsFormat = enabled.reduce<ReturnType<typeof mergeTipsFormatAudits>>(
    (total, audit) => mergeTipsFormatAudits(total, audit.tipsFormat),
    undefined,
  );
  return {
    enabled: true,
    candidateHunks: sum((audit) => audit.candidateHunks),
    eligibleHunks: sum((audit) => audit.eligibleHunks),
    hunksSent: sum((audit) => audit.hunksSent),
    requests: sum((audit) => audit.requests),
    failedRequests: sum((audit) => audit.failedRequests),
    invalidReceipts: sum((audit) => audit.invalidReceipts),
    skippedByBudget: sum((audit) => audit.skippedByBudget),
    skippedByInputCap: sum((audit) => audit.skippedByInputCap),
    skippedByExistingBudget: sum((audit) => audit.skippedByExistingBudget),
    noAdditionalIssueHunks: sum((audit) => audit.noAdditionalIssueHunks),
    needsContextHunks: sum((audit) => audit.needsContextHunks),
    candidates: sum((audit) => audit.candidates),
    duplicateCandidates: sum((audit) => audit.duplicateCandidates),
    rejectedCandidates: sum((audit) => audit.rejectedCandidates),
    acceptedFindings: sum((audit) => audit.acceptedFindings),
    usage,
    ...(verification !== undefined ? { verification } : {}),
    ...(tipsFormat !== undefined ? { tipsFormat } : {}),
    candidatesAudit: enabled.flatMap((audit) => audit.candidatesAudit).sort((left, right) =>
      left.file.localeCompare(right.file) || left.hunkIndex - right.hunkIndex || left.id.localeCompare(right.id),
    ),
    hunks: enabled.flatMap((audit) => audit.hunks).sort((left, right) =>
      left.file.localeCompare(right.file) || left.hunkIndex - right.hunkIndex,
    ),
  };
}

function emittedState(findings: readonly Finding[]) {
  const emittedIds = new Set(findings.map((finding) => finding.id));
  const emittedContentKeys = new Set(findings.map((finding) => findingContentKey(finding)));
  const emittedRootKeys = new Set<string>();
  for (const finding of findings) addRootCauseKey(emittedRootKeys, finding);
  return { emittedIds, emittedContentKeys, emittedRootKeys };
}

function repairUnitOf(unit: CandidateCompletenessUnit): CoverageRepairUnit {
  return {
    file: unit.file,
    wholeFile: false,
    hunks: [unit.hunk],
    chars: unit.hunk.text.length + unit.file.length,
  };
}

export async function runCandidateCompleteness(
  input: CandidateCompletenessRunInput,
): Promise<CandidateCompletenessRunResult> {
  if (!input.limits.enabled) {
    return {
      ledger: input.ledger,
      findings: [],
      presentationFindings: [],
      suppressedFindingKeys: [],
      audit: emptyCompletenessAudit(false),
      usage: ZERO_USAGE,
    };
  }
  const plan = planCandidateCompleteness({
    diff: input.diff,
    ledger: input.ledger,
    findings: input.mainFindings,
    limits: input.limits,
  });
  const thinking = thinkingExtrasFor(
    "coverage-repair",
    input.llm.modelId,
    input.thinking ?? DEFAULT_LIMITS.thinking,
  );
  const llm = thinking === undefined ? input.llm : { ...input.llm, wireExtras: thinking };
  let usage: LlmUsage = ZERO_USAGE;
  let requests = 0;
  let failedRequests = 0;
  let invalidReceipts = 0;
  let noAdditionalIssueHunks = 0;
  let needsContextHunks = 0;
  const raw: { readonly issue: CandidateCompletenessParsedIssue; readonly unit: CandidateCompletenessUnit }[] = [];
  const hunkDrafts = new Map<CandidateCompletenessUnit, CompletenessHunkDraft>();

  for (const unit of plan.units) {
    const draft: CompletenessHunkDraft = {
      file: unit.file,
      hunkIndex: unit.hunk.index,
      riskReasons: unit.riskReasons,
      riskScore: unit.riskScore,
      changedLines: unit.changedLines,
      existingCandidateIds: unit.existingCandidates.map((candidate) => candidate.id),
      inputChars: unit.inputChars,
      outcome: "request-failed",
      rawCandidateIds: [],
      acceptedFindingIds: [],
    };
    hunkDrafts.set(unit, draft);
    const outcome = await invokeStructured({
      llm,
      purpose: "coverage-repair",
      system: COMPLETENESS_SYSTEM_PROMPT,
      user: unit.userPrompt,
      responseFormat: "json_object",
      maxTokens: input.llm.maxTokens ?? 4_096,
      retryOnTruncation: false,
      call: { parse: (text) => parseCandidateCompletenessReply(text, unit), maxRepairAttempts: 0 },
    });
    requests += outcome.attempts;
    if (outcome.usage !== undefined) usage = addUsage(usage, outcome.usage);
    if (!outcome.ok) {
      failedRequests += 1;
      if (outcome.failure.kind !== "transport") invalidReceipts += 1;
      continue;
    }
    if (outcome.value.kind === "no-additional-issue") {
      noAdditionalIssueHunks += 1;
      draft.outcome = "no-additional-issue";
      continue;
    }
    if (outcome.value.kind === "needs-context") {
      needsContextHunks += 1;
      draft.outcome = "needs-context";
      continue;
    }
    invalidReceipts += outcome.value.invalid;
    draft.outcome = "all-rejected";
    for (const issue of outcome.value.issues) raw.push({ issue, unit });
  }

  const normalized = normalizeCandidates({
    candidates: raw.map((entry) => entry.issue.candidate),
    round: 0,
    idPrefix: "candidate-completeness-candidate-",
  });
  const shardPrefix = input.shard === undefined ? "CC" : `CC-S${String(input.shard).padStart(2, "0")}-`;
  const repairUnits = new Map<CandidateCompletenessUnit, CoverageRepairUnit>();
  const contexts: CompletenessCandidateContext[] = [];
  normalized.candidates.forEach((candidate, index) => {
    const entry = raw[index];
    if (!isRecord(candidate) || entry === undefined) return;
    const id = `${shardPrefix}${String(index + 1).padStart(3, "0")}`;
    const assigned = { ...candidate, id };
    let repairUnit = repairUnits.get(entry.unit);
    if (repairUnit === undefined) {
      repairUnit = repairUnitOf(entry.unit);
      repairUnits.set(entry.unit, repairUnit);
    }
    contexts.push({ id, candidate: assigned, issue: entry.issue, unit: entry.unit, repairUnit });
    hunkDrafts.get(entry.unit)?.rawCandidateIds.push(id);
  });
  const byId = new Map(contexts.map((context) => [context.id, context]));
  const dedupFindings = input.dedupFindings ?? input.mainFindings;
  const syntheticVerdicts = new Map(contexts.map((context) => [context.id, { pass: true, reason: "deterministic pre-gate" }]));
  const preGate = applyCandidateGate({
    candidates: contexts.map((context) => context.candidate),
    verdicts: syntheticVerdicts,
    ...emittedState(dedupFindings),
    round: 0,
    ...(input.scope !== undefined ? { scope: input.scope } : {}),
  });
  const preRejections = new Map(preGate.rejections.map((rejection) => [rejection.candidateId, rejection]));
  const pending: PendingRepairCandidate[] = [];
  const pendingContexts = new Map<string, CompletenessCandidateContext>();
  preGate.findings.forEach((finding, index) => {
    const id = preGate.acceptedCandidateIds[index];
    if (id === undefined) return;
    const context = byId.get(id);
    if (context === undefined) return;
    pending.push({ unit: context.repairUnit, candidate: { ...finding } });
    pendingContexts.set(id, context);
  });
  const verification = pending.length > 0
    ? await verifyRepairCandidates({
        candidates: pending,
        llm,
        ...(input.llm.maxTokens !== undefined ? { maxTokens: input.llm.maxTokens } : {}),
      })
    : undefined;
  if (verification !== undefined) usage = addUsage(usage, verification.usage);
  const finalGate = applyCandidateGate({
    candidates: pending.map((entry) => entry.candidate),
    verdicts: verification?.verdicts ?? new Map(),
    ...emittedState(dedupFindings),
    round: 0,
    ...(input.scope !== undefined ? { scope: input.scope } : {}),
  });
  const finalRejections = new Map(finalGate.rejections.map((rejection) => [rejection.candidateId, rejection]));
  const acceptedIds = new Set(finalGate.acceptedCandidateIds);
  const candidatesAudit: CandidateCompletenessCandidateAudit[] = contexts.map((context) => {
    const pre = preRejections.get(context.id);
    const final = finalRejections.get(context.id);
    const verdict = verification?.verdicts.get(context.id) ?? verification?.verdicts.get(context.id.toLowerCase());
    const disposition = pre?.stage === "DUPLICATE_ID"
      ? "duplicate"
      : pre !== undefined
        ? "gate-rejected"
        : final?.stage === "VERIFICATION_FAILED"
          ? "verification-rejected"
          : final !== undefined
            ? "gate-rejected"
            : "accepted";
    const reason = pre?.reason ?? final?.reason;
    return {
      id: context.id,
      file: context.unit.file,
      hunkIndex: context.unit.hunk.index,
      rootCauseDifference: context.issue.rootCauseDifference,
      comparedTo: context.issue.comparedTo,
      candidate: context.candidate,
      disposition,
      ...(reason !== undefined ? { reason } : {}),
      ...(verdict !== undefined ? { verdictPass: verdict.pass, verdictReason: verdict.reason } : {}),
    };
  });
  for (const id of acceptedIds) {
    const context = pendingContexts.get(id);
    if (context !== undefined) hunkDrafts.get(context.unit)?.acceptedFindingIds.push(id);
  }
  for (const context of contexts) {
    const draft = hunkDrafts.get(context.unit);
    if (draft === undefined || draft.acceptedFindingIds.length > 0) continue;
    const own = contexts.filter((candidate) => candidate.unit === context.unit);
    draft.outcome = own.every((candidate) => preRejections.get(candidate.id)?.stage === "DUPLICATE_ID")
      ? "all-duplicates"
      : "all-rejected";
  }
  for (const draft of hunkDrafts.values()) {
    if (draft.acceptedFindingIds.length > 0) draft.outcome = "accepted";
  }
  const tipsFormat = await applyTipsFormatRepair({
    findings: finalGate.findings,
    round: 0,
    repair: createTipsFormatRepair(llm),
  });
  const findings = tipsFormat.findings;
  const filtered = filterGenericSuggestions(findings, input.genericReview);
  const ledger = backfillCandidates(input.ledger, findings, "candidate-completeness");
  const duplicateCandidates = candidatesAudit.filter((candidate) => candidate.disposition === "duplicate").length;
  const audit: CandidateCompletenessAudit = {
    enabled: true,
    candidateHunks: plan.candidateHunks,
    eligibleHunks: plan.eligibleHunks,
    hunksSent: plan.units.length,
    requests,
    failedRequests,
    invalidReceipts,
    skippedByBudget: plan.skipped.filter((item) => item.reason === "budget").length,
    skippedByInputCap: plan.skipped.filter((item) => item.reason === "input-cap").length,
    skippedByExistingBudget: plan.skipped.filter((item) => item.reason === "existing-candidates-cap" || item.reason === "existing-chars-cap").length,
    noAdditionalIssueHunks,
    needsContextHunks,
    candidates: contexts.length,
    duplicateCandidates,
    rejectedCandidates: contexts.length - findings.length,
    acceptedFindings: findings.length,
    usage,
    ...(verification !== undefined ? { verification: {
      requests: verification.requests,
      failedRequests: verification.failedRequests,
      accepted: verification.accepted,
      rejected: verification.rejected,
      unverified: verification.unverified,
      usage: verification.usage,
    } } : {}),
    ...(tipsFormat.audit !== undefined ? { tipsFormat: tipsFormat.audit } : {}),
    candidatesAudit,
    hunks: [...hunkDrafts.values()].map((draft) => ({
      file: draft.file,
      hunkIndex: draft.hunkIndex,
      riskReasons: draft.riskReasons,
      riskScore: draft.riskScore,
      changedLines: draft.changedLines,
      existingCandidateIds: draft.existingCandidateIds,
      inputChars: draft.inputChars,
      outcome: draft.outcome,
      rawCandidateIds: draft.rawCandidateIds,
      acceptedFindingIds: draft.acceptedFindingIds,
    })),
  };
  return {
    ledger,
    findings,
    presentationFindings: filtered.kept,
    suppressedFindingKeys: filtered.suppressed.map((finding) => findingContentKey(finding)),
    audit,
    usage,
    ...(filtered.suppression !== undefined ? { genericReview: filtered.suppression } : {}),
  };
}
