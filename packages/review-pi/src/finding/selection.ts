import type { Finding } from "../contracts/finding.js";
import {
  FACT_REASON_CODES,
  type FindingSelectionAudit,
  type FindingSelectionResult,
  type VerificationDepth,
  type VerificationMetadata,
  type VerificationReasonCode,
} from "../contracts/verification.js";
import type { FindingSelectionLimits, VerificationLimits } from "../shared/config-limits.js";
import { findingMergeKey, normalizeFindingKeyPart } from "./finding-key.js";

const SEVERITY_ORDER: Readonly<Record<string, number>> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function numberInUnit(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1
    ? value
    : undefined;
}

const EVIDENCE_PATH_RE = /(?:^|[\s(（:：,，])((?:[\w.@+-]+\/)*[\w.@+-]+\.[A-Za-z0-9]+)(?::|\s|$)/;

function evidenceDirectlyCitesHunk(candidate: Record<string, unknown>): boolean {
  const file = normalizeFindingKeyPart(stringOf(candidate.file)).replace(/\\/g, "/");
  const line = typeof candidate.line === "number" ? candidate.line : undefined;
  const evidence = candidate.evidence;
  if (!Array.isArray(evidence) || file === "" || line === undefined) {
    return false;
  }
  const base = file.split("/").pop() ?? file;
  let directlyCited = false;
  for (const item of evidence) {
    if (typeof item !== "string") {
      continue;
    }
    const text = item.replace(/\\/g, "/").toLowerCase();
    const pathMatch = EVIDENCE_PATH_RE.exec(text);
    const pathHit = pathMatch?.[1]?.replace(/^\.\//, "").toLowerCase();
    if (
      pathHit !== undefined &&
      pathHit !== file.toLowerCase() &&
      !file.toLowerCase().endsWith(`/${pathHit}`) &&
      pathHit !== base.toLowerCase()
    ) {
      // 跨文件证据引用：不能走 light（ADR-0157 Q9）。
      return false;
    }
    const fileHit = text.includes(file) || text.includes(base);
    const lineHit = new RegExp(`(?:^|[^0-9])${String(line)}(?:[^0-9]|$)`).test(text);
    if (fileHit && lineHit) {
      directlyCited = true;
    }
  }
  return directlyCited;
}

/** L0 计算 verificationDepth（ADR-0157 Q9）：riskClass=High 一律 deep。 */
export function computeVerificationDepth(
  candidate: unknown,
  limits: VerificationLimits,
  riskClass?: string,
): VerificationDepth {
  const record = recordOf(candidate);
  if (record === undefined) {
    return "deep";
  }
  if (riskClass?.toLowerCase() === "high") {
    return "deep";
  }
  const severity = stringOf(record.severity);
  const category = stringOf(record.category);
  const confidence = typeof record.confidence === "number" ? record.confidence : 0;
  const rule = stringOf(record.rule).toUpperCase();
  const highRiskCategory = limits.highRiskCategories.includes(category);
  const highRiskRule = limits.highRiskRulePrefixes.some(
    (prefix) => prefix.length > 0 && rule.startsWith(prefix.toUpperCase()),
  );
  const lowRiskSeverity = severity === "P2" || severity === "P3";
  if (
    lowRiskSeverity &&
    !highRiskCategory &&
    !highRiskRule &&
    confidence >= limits.deepConfidenceBelow &&
    evidenceDirectlyCitesHunk(record)
  ) {
    return "light";
  }
  return "deep";
}

/** 从 diff 中提取候选文件对应的文件块（原始 diff 文本）。 */
export function extractDiffHunksForFiles(diff: string, files: readonly string[]): string {
  const wanted = new Set(files.map((file) => normalizeFindingKeyPart(file).replace(/\\/g, "/")));
  if (diff.trim() === "" || wanted.size === 0) {
    return "";
  }
  const lines = diff.split(/\r?\n/);
  const blocks: string[] = [];
  let current: string[] = [];
  let currentPath: string | undefined;
  const flush = (): void => {
    if (current.length === 0) {
      return;
    }
    if (currentPath !== undefined && wanted.has(currentPath)) {
      blocks.push(current.join("\n"));
    }
    current = [];
    currentPath = undefined;
  };
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      flush();
      current.push(line);
      const match = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
      if (match !== null) {
        currentPath = normalizeFindingKeyPart(match[2] ?? match[1] ?? "").replace(/\\/g, "/");
      }
      continue;
    }
    if (current.length > 0) {
      if (line.startsWith("+++ b/")) {
        currentPath = normalizeFindingKeyPart(line.slice(6)).replace(/\\/g, "/");
      }
      current.push(line);
    }
  }
  flush();
  return blocks.join("\n");
}

export interface VerificationPackInput {
  readonly candidates: readonly unknown[];
  readonly diff: string;
  readonly round?: number;
  readonly prSummary?: string;
  readonly riskClass?: string;
  readonly riskReason?: string;
  readonly phase4Facts?: string;
  readonly reviewPriority: string;
  readonly limits: VerificationLimits;
}

export interface VerificationPackResult {
  readonly packJson: string;
  readonly depthsById: ReadonlyMap<string, VerificationDepth>;
  readonly contextTruncated: boolean;
}

/** 构建 VerificationPack（ADR-0157 Q8/Q14）：候选（不含 tips）+ 摘要/风险/Phase4 事实 + 候选文件 diff hunks。 */
export function buildVerificationPack(input: VerificationPackInput): VerificationPackResult {
  const depthsById = new Map<string, VerificationDepth>();
  const files = new Set<string>();
  const candidates: Record<string, unknown>[] = [];
  input.candidates.forEach((candidate, index) => {
    const record = recordOf(candidate) ?? {};
    const id =
      stringOf(record.id) ||
      (input.round !== undefined
        ? `round-${String(input.round)}-candidate-${String(index)}`
        : `candidate-${String(index + 1)}`);
    const depth = computeVerificationDepth(record, input.limits, input.riskClass);
    depthsById.set(id, depth);
    const file = stringOf(record.file);
    if (file !== "") {
      files.add(file);
    }
    candidates.push({
      id,
      file,
      line: record.line,
      title: record.title,
      description: record.description,
      evidence: record.evidence,
      severity: record.severity,
      confidence: record.confidence,
      rule: record.rule,
      verificationDepth: depth,
      ...(typeof record.category === "string" ? { category: record.category } : {}),
    });
  });

  const fullDiffHunks = extractDiffHunksForFiles(input.diff, [...files]);
  const base = {
    reviewPriority: input.reviewPriority,
    ...(input.prSummary !== undefined && input.prSummary.trim() !== ""
      ? { prSummary: input.prSummary.trim().slice(0, 1_500) }
      : {}),
    ...(input.riskClass !== undefined && input.riskClass.trim() !== ""
      ? { riskClass: input.riskClass.trim() }
      : {}),
    ...(input.riskReason !== undefined && input.riskReason.trim() !== ""
      ? { riskReason: input.riskReason.trim().slice(0, 800) }
      : {}),
    ...(input.phase4Facts !== undefined && input.phase4Facts.trim() !== ""
      ? { phase4Facts: input.phase4Facts.trim() }
      : {}),
    contextTruncated: false,
    candidates,
  };
  const maxChars = Math.max(2_000, input.limits.contextPackMaxChars);
  let contextTruncated = false;
  let diffHunks = fullDiffHunks;
  let phase4Facts = input.phase4Facts?.trim() ?? "";
  if (diffHunks.length > 0) {
    // 先截断 diff 文本，保留候选锚定前段；仍超限再截断 Phase 4 事实。
    const withoutDiff = JSON.stringify({ ...base, phase4Facts, diffHunks: "" }).length;
    const budgetForDiff = Math.max(0, maxChars - withoutDiff - 256);
    if (diffHunks.length > budgetForDiff) {
      diffHunks = `${diffHunks.slice(0, budgetForDiff)}\n…[diff truncated]`;
      contextTruncated = true;
    }
  }
  let payload = { ...base, phase4Facts, diffHunks, contextTruncated };
  let packJson = JSON.stringify(payload);
  if (packJson.length > maxChars) {
    const beforeFacts = JSON.stringify({ ...payload, phase4Facts: "" }).length;
    const factsBudget = Math.max(0, maxChars - beforeFacts - 256);
    if (phase4Facts.length > factsBudget) {
      phase4Facts = `${phase4Facts.slice(0, factsBudget)}\n…[facts truncated]`;
      contextTruncated = true;
    }
    payload = { ...payload, phase4Facts, contextTruncated: true };
    packJson = JSON.stringify(payload);
  }
  if (packJson.length > maxChars) {
    // 极端超长候选兜底：只保留紧凑候选字段。
    const compact = candidates.map((candidate) => ({
      id: candidate.id,
      file: candidate.file,
      line: candidate.line,
      title: String(candidate.title ?? "").slice(0, 300),
      description: String(candidate.description ?? "").slice(0, 800),
      evidence: Array.isArray(candidate.evidence)
        ? candidate.evidence.slice(0, 4).map((item) => String(item).slice(0, 500))
        : [],
      severity: candidate.severity,
      confidence: candidate.confidence,
      rule: candidate.rule,
      verificationDepth: candidate.verificationDepth,
    }));
    packJson = JSON.stringify({
      ...base,
      candidates: compact,
      phase4Facts: phase4Facts.slice(0, 1_000),
      diffHunks: diffHunks.slice(0, 4_000),
      contextTruncated: true,
    });
    contextTruncated = true;
  }
  return { packJson, depthsById, contextTruncated };
}

export function metadataFromVerdict(
  verdict: {
    readonly pass: boolean;
    readonly reason: string;
    readonly reasonCode?: VerificationReasonCode;
    readonly counterEvidence?: readonly string[];
    readonly salience?: number;
    readonly duplicateOf?: string;
  },
  verificationDepth: VerificationDepth,
): VerificationMetadata {
  const reasonCode =
    verdict.reasonCode !== undefined && verdict.reasonCode !== null
      ? verdict.reasonCode
      : "none";
  const salience = numberInUnit(verdict.salience);
  return {
    verified: true,
    pass: verdict.pass,
    reason: verdict.reason,
    reasonCode,
    counterEvidence: Array.isArray(verdict.counterEvidence)
      ? verdict.counterEvidence.filter((item): item is string => typeof item === "string")
      : [],
    ...(salience !== undefined ? { salience } : {}),
    ...(typeof verdict.duplicateOf === "string" && verdict.duplicateOf.length > 0
      ? { duplicateOf: verdict.duplicateOf }
      : {}),
    verificationDepth,
  };
}

export function isFactReasonCode(reasonCode: VerificationReasonCode): boolean {
  return (FACT_REASON_CODES as readonly string[]).includes(reasonCode);
}

function severityWeight(severity: string, table: Readonly<Record<string, number>>): number {
  const value = table[severity];
  return typeof value === "number" ? value : 0;
}

function categoryBonus(category: string, table: Readonly<Record<string, number>>): number {
  const value = table[category];
  return typeof value === "number" ? value : 0;
}

/** 单条元数据在给定档位下是否构成硬丢（事实/来源失败或旧格式无码 pass=false）。 */
function isHardDropMetadata(
  metadata: VerificationMetadata | undefined,
  reviewPriority: string,
): boolean {
  if (metadata === undefined || metadata.pass !== false) {
    return false;
  }
  if (metadata.reasonCode === "none") {
    return true;
  }
  if (!isFactReasonCode(metadata.reasonCode)) {
    return false;
  }
  if (reviewPriority === "recall" && metadata.reasonCode === "not_introduced") {
    return false;
  }
  return true;
}

/** 同键多条元数据的保守合并（ADR-0157 Q11）：硬丢优先、salience 取高、deep 优先、反证并集。 */
export function mergeVerificationMetadata(
  entries: readonly VerificationMetadata[],
  reviewPriority: string,
): VerificationMetadata | undefined {
  if (entries.length === 0) {
    return undefined;
  }
  const hardDrop = entries.find((entry) => isHardDropMetadata(entry, reviewPriority));
  const reasonEntry =
    hardDrop ??
    entries.find((entry) => entry.reasonCode !== "none") ??
    entries[0]!;
  const primary = reasonEntry;
  let salience: number | undefined;
  let duplicateOf: string | undefined;
  const counterEvidence: string[] = [];
  const seen = new Set<string>();
  let deep = false;
  for (const entry of entries) {
    if (entry.salience !== undefined && (salience === undefined || entry.salience > salience)) {
      salience = entry.salience;
    }
    if (duplicateOf === undefined && entry.duplicateOf !== undefined) {
      duplicateOf = entry.duplicateOf;
    }
    if (entry.verificationDepth === "deep") {
      deep = true;
    }
    for (const item of entry.counterEvidence) {
      if (!seen.has(item)) {
        seen.add(item);
        counterEvidence.push(item);
      }
    }
  }
  return {
    verified: true,
    pass: hardDrop !== undefined ? false : true,
    reason: primary.reason,
    reasonCode: primary.reasonCode,
    counterEvidence,
    ...(salience !== undefined ? { salience } : {}),
    ...(duplicateOf !== undefined ? { duplicateOf } : {}),
    verificationDepth: deep ? "deep" : "light",
  };
}

/** 跨片合并元数据映射（分片聚合用）：同键按保守规则合并。 */
export function mergeVerificationMetadataMaps(
  maps: readonly ReadonlyMap<string, VerificationMetadata>[],
  reviewPriority: string,
): Map<string, VerificationMetadata> {
  const grouped = new Map<string, VerificationMetadata[]>();
  for (const map of maps) {
    for (const [key, metadata] of map) {
      const bucket = grouped.get(key);
      if (bucket === undefined) {
        grouped.set(key, [metadata]);
      } else {
        bucket.push(metadata);
      }
    }
  }
  const merged = new Map<string, VerificationMetadata>();
  for (const [key, entries] of grouped) {
    const combined = mergeVerificationMetadata(entries, reviewPriority);
    if (combined !== undefined) {
      merged.set(key, combined);
    }
  }
  return merged;
}

/** 分片合并后、reviews_all 前的确定性全局选择（ADR-0157 Q3/Q6/Q10/Q11）。 */
export function applyFindingSelection(input: {
  readonly findings: readonly Finding[];
  readonly metadataByMergeKey: ReadonlyMap<string, VerificationMetadata>;
  readonly limits: FindingSelectionLimits;
  readonly reviewPriority: string;
  /**
   * 置信度下限（`limits.confidence.min`，ADR-0157 修订 2026-12-26）：选择层生效时，
   * 置信度门由本层执行——`finding.confidence < minConfidence` 丢弃并逐条审计
   * （`min_confidence:<confidence>`），enforce 下同步移出 `reviews_all`。
   * 缺席 / 0 = 不过滤。
   */
  readonly minConfidence?: number;
}): FindingSelectionResult {
  const { limits, findings, metadataByMergeKey } = input;
  const scoring = limits.scoring;
  const weights = scoring.weights;
  const scored: {
    readonly finding: Finding;
    readonly metadata: VerificationMetadata | undefined;
    readonly salience: number;
    readonly reasonCode: VerificationReasonCode;
    readonly score: number;
  }[] = [];
  const dropped: { readonly finding: Finding; readonly reason: string; readonly score: number }[] = [];
  const dropReasonSet = new Set<string>(limits.dropReasonCodes);

  for (const finding of findings) {
    const key = findingMergeKey(finding);
    const metadata = metadataByMergeKey.get(key);
    const effectiveSalience = metadata?.salience ?? finding.confidence;
    const reasonCode = metadata?.reasonCode ?? "none";
    const score =
      weights.salience * effectiveSalience +
      weights.confidence * finding.confidence +
      weights.severity * severityWeight(finding.severity, scoring.severity) +
      weights.coreCategory * categoryBonus(finding.category, scoring.coreCategoryBonus) +
      weights.ruleValue * scoring.ruleValueDefault -
      (reasonCode === "duplicate_root_cause" ? scoring.duplicatePenalty : 0);
    if (isHardDropMetadata(metadata, input.reviewPriority)) {
      dropped.push({ finding, reason: `pass_false:${reasonCode}`, score });
      continue;
    }
    if (dropReasonSet.has(reasonCode)) {
      dropped.push({ finding, reason: `reason:${reasonCode}`, score });
      continue;
    }
    // 置信度门：排在 salience 阈值之前，被丢弃的条目不参与排序 / 去重 / maxPerPr。
    if (input.minConfidence !== undefined && finding.confidence < input.minConfidence) {
      dropped.push({
        finding,
        reason: `min_confidence:${finding.confidence.toFixed(3)}`,
        score,
      });
      continue;
    }
    const reasonMinSalience = limits.minSalienceByReasonCode[reasonCode] ?? 0;
    const effectiveMinSalience = Math.max(limits.minSalience, reasonMinSalience);
    if (effectiveSalience < effectiveMinSalience) {
      dropped.push({
        finding,
        reason: reasonMinSalience > limits.minSalience
          ? `min_salience_by_reason:${reasonCode}:${effectiveSalience.toFixed(3)}`
          : `min_salience:${effectiveSalience.toFixed(3)}`,
        score,
      });
      continue;
    }
    scored.push({ finding, metadata, salience: effectiveSalience, reasonCode, score });
  }

  scored.sort((left, right) => {
    const byScore = right.score - left.score;
    if (Math.abs(byScore) > 1e-9) {
      return byScore;
    }
    const bySeverity =
      (SEVERITY_ORDER[left.finding.severity] ?? 9) - (SEVERITY_ORDER[right.finding.severity] ?? 9);
    if (bySeverity !== 0) {
      return bySeverity;
    }
    const byConfidence = right.finding.confidence - left.finding.confidence;
    if (byConfidence !== 0) {
      return byConfidence;
    }
    const byFile = left.finding.file.localeCompare(right.finding.file);
    if (byFile !== 0) {
      return byFile;
    }
    if (left.finding.line !== right.finding.line) {
      return left.finding.line - right.finding.line;
    }
    return left.finding.id.localeCompare(right.finding.id);
  });

  // 精确 findingMergeKey 去重（不做模糊/跨文件根因合并）：保留最高分，其余记 duplicate_key。
  const unique: typeof scored = [];
  const seenKeys = new Set<string>();
  for (const item of scored) {
    const key = findingMergeKey(item.finding);
    if (seenKeys.has(key)) {
      dropped.push({ finding: item.finding, reason: "duplicate_key", score: item.score });
      continue;
    }
    seenKeys.add(key);
    unique.push(item);
  }

  const max = limits.maxPerPr;
  const kept = max === null ? unique : unique.slice(0, Math.max(0, max));
  if (max !== null) {
    for (const item of unique.slice(Math.max(0, max))) {
      dropped.push({ finding: item.finding, reason: "max_per_pr", score: item.score });
    }
  }
  const selected = kept.map((item) => item.finding);
  const unverifiedItems = kept
    .filter((item) => item.metadata === undefined)
    .map((item) => ({
      id: item.finding.id,
      file: item.finding.file,
      line: item.finding.line,
      title: item.finding.title,
    }));
  const audit: FindingSelectionAudit = {
    mode: limits.mode,
    reviewPriority: input.reviewPriority,
    total: findings.length,
    selected: selected.length,
    dropped: dropped.length,
    keptUnverified: unverifiedItems.length,
    unverifiedItems,
    droppedItems: dropped.map((item) => ({
      id: item.finding.id,
      file: item.finding.file,
      line: item.finding.line,
      title: item.finding.title,
      reason: item.reason,
      score: Number(item.score.toFixed(4)),
    })),
  };
  return { selected, dropped, audit };
}

/** 从内部数组构建 mergeKey → metadata 映射（辅助 review-pass/run）。 */
export function metadataByMergeKey(
  findings: readonly Finding[],
  metadata: readonly (VerificationMetadata | undefined)[],
): ReadonlyMap<string, VerificationMetadata> {
  const map = new Map<string, VerificationMetadata>();
  findings.forEach((finding, index) => {
    const entry = metadata[index];
    if (entry !== undefined) {
      map.set(findingMergeKey(finding), entry);
    }
  });
  return map;
}
