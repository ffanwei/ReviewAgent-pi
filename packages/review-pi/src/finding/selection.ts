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

interface RawDiffHunk {
  readonly headerLine: string;
  readonly lines: readonly string[];
  readonly newStart: number;
  readonly newEnd: number;
}

interface RawDiffFile {
  readonly path: string;
  readonly headerLines: readonly string[];
  readonly hunks: readonly RawDiffHunk[];
}

function normalizeDiffPath(file: string): string {
  return normalizeFindingKeyPart(file).replace(/\\/g, "/");
}

/** 按候选文件切出原始 diff 块与 hunk（保留原文，不重排字节）。 */
function parseDiffFileBlocksForCandidates(
  diff: string,
  wanted: ReadonlySet<string>,
): readonly RawDiffFile[] {
  if (diff.trim() === "" || wanted.size === 0) {
    return [];
  }
  const lines = diff.split(/\r?\n/);
  const blocks: RawDiffFile[] = [];
  let blockLines: string[] = [];
  let blockPath: string | undefined;

  const flush = (): void => {
    if (blockPath !== undefined && wanted.has(blockPath) && blockLines.length > 0) {
      const headerLines: string[] = [];
      const hunks: RawDiffHunk[] = [];
      let currentHunk: string[] | undefined;
      const finishHunk = (): void => {
        if (currentHunk === undefined || currentHunk.length === 0) {
          return;
        }
        const headerLine = currentHunk[0] ?? "";
        const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(headerLine);
        const newStart = match !== null ? Number.parseInt(match[3] ?? "0", 10) : 0;
        const newCount =
          match !== null && match[4] !== undefined ? Number.parseInt(match[4], 10) : match !== null ? 1 : 0;
        hunks.push({
          headerLine,
          lines: currentHunk,
          newStart,
          newEnd: newStart + Math.max(0, newCount - 1),
        });
        currentHunk = undefined;
      };
      for (const line of blockLines) {
        if (line.startsWith("@@")) {
          finishHunk();
          currentHunk = [line];
        } else if (currentHunk !== undefined) {
          currentHunk.push(line);
        } else {
          headerLines.push(line);
        }
      }
      finishHunk();
      if (hunks.length > 0) {
        blocks.push({ path: blockPath, headerLines, hunks });
      }
    }
    blockLines = [];
    blockPath = undefined;
  };

  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      flush();
      blockLines = [line];
      const match = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
      if (match !== null) {
        blockPath = normalizeDiffPath(match[2] ?? match[1] ?? "");
      }
      continue;
    }
    if (blockLines.length > 0) {
      if (line.startsWith("+++ b/")) {
        blockPath = normalizeDiffPath(line.slice(6));
      }
      blockLines.push(line);
    }
  }
  flush();
  return blocks;
}

interface PrioritizedHunk {
  readonly fileIndex: number;
  readonly hunkIndex: number;
  readonly candidateLines: readonly number[];
}

const SEVERITY_RANK_FOR_PACK: Readonly<Record<string, number>> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
};

/**
 * 超限时优先候选锚定 hunk（ADR-0157 §2）：先按候选严重度/置信度选覆盖或最近 hunk，
 * 再补同文件其余 hunk；输出仍按原文件/hunk 顺序。
 */
function prioritizeVerificationHunks(
  blocks: readonly RawDiffFile[],
  candidates: readonly Record<string, unknown>[],
  round: number | undefined,
): { readonly ordered: readonly PrioritizedHunk[]; readonly candidateLinesByKey: ReadonlyMap<string, readonly number[]> } {
  const filesToBlocks = new Map<string, number[]>();
  blocks.forEach((block, fileIndex) => {
    const bucket = filesToBlocks.get(block.path);
    if (bucket === undefined) {
      filesToBlocks.set(block.path, [fileIndex]);
    } else {
      bucket.push(fileIndex);
    }
  });
  const ranked = candidates
    .map((record, index) => ({ record, index }))
    .sort((left, right) => {
      const severity = SEVERITY_RANK_FOR_PACK[String(left.record.severity ?? "")] ?? 9;
      const severityRight = SEVERITY_RANK_FOR_PACK[String(right.record.severity ?? "")] ?? 9;
      if (severity !== severityRight) {
        return severity - severityRight;
      }
      const confidence = typeof left.record.confidence === "number" ? left.record.confidence : 0;
      const confidenceRight =
        typeof right.record.confidence === "number" ? right.record.confidence : 0;
      if (confidence !== confidenceRight) {
        return confidenceRight - confidence;
      }
      return left.index - right.index;
    });

  const ordered: PrioritizedHunk[] = [];
  const seen = new Set<string>();
  const candidateLines = new Map<string, number[]>();
  const keyOf = (fileIndex: number, hunkIndex: number): string => `${String(fileIndex)}:${String(hunkIndex)}`;
  const add = (item: PrioritizedHunk): void => {
    const key = keyOf(item.fileIndex, item.hunkIndex);
    if (!seen.has(key)) {
      seen.add(key);
      ordered.push({ ...item, candidateLines: [] });
    }
    if (item.candidateLines.length > 0) {
      const lines = candidateLines.get(key) ?? [];
      for (const line of item.candidateLines) {
        if (!lines.includes(line)) {
          lines.push(line);
        }
      }
      candidateLines.set(key, lines);
    }
  };

  for (const { record } of ranked) {
    const file = normalizeDiffPath(stringOf(record.file));
    const blockIndexes = filesToBlocks.get(file);
    if (blockIndexes === undefined) {
      continue;
    }
    const line = typeof record.line === "number" && record.line > 0 ? record.line : undefined;
    const candidatesForFile: { fileIndex: number; hunkIndex: number; distance: number }[] = [];
    for (const fileIndex of blockIndexes) {
      const block = blocks[fileIndex];
      if (block === undefined) {
        continue;
      }
      block.hunks.forEach((hunk, hunkIndex) => {
        if (line === undefined) {
          candidatesForFile.push({ fileIndex, hunkIndex, distance: 0 });
          return;
        }
        const covering = line >= hunk.newStart && line <= hunk.newEnd;
        const distance = covering
          ? 0
          : Math.min(Math.abs(line - hunk.newStart), Math.abs(line - hunk.newEnd));
        candidatesForFile.push({ fileIndex, hunkIndex, distance });
      });
    }
    if (candidatesForFile.length === 0) {
      continue;
    }
    const covering = candidatesForFile.filter((entry) => entry.distance === 0);
    const selected =
      covering.length > 0
        ? covering
        : [candidatesForFile.reduce((best, entry) => (entry.distance < best.distance ? entry : best))];
    for (const entry of selected) {
      add({
        fileIndex: entry.fileIndex,
        hunkIndex: entry.hunkIndex,
        candidateLines: line !== undefined ? [line] : [],
      });
    }
  }

  // 候选锚定 hunk 已在前；其余同文件 hunk 按原顺序补齐（预算允许时）。
  blocks.forEach((block, fileIndex) => {
    block.hunks.forEach((_, hunkIndex) => {
      add({ fileIndex, hunkIndex, candidateLines: [] });
    });
  });

  return { ordered, candidateLinesByKey: candidateLines };
}

/** 截取 hunk 内候选行附近的窗口（保留 `@@` 头并标明截断）。 */
function truncateHunkWindow(
  hunk: RawDiffHunk,
  targetLines: readonly number[],
  maxChars: number,
): readonly string[] | null {
  const body = hunk.lines.slice(1);
  if (body.length === 0) {
    return null;
  }
  const entries: { readonly line: string; readonly newLine: number | undefined }[] = [];
  let currentLine = hunk.newStart;
  for (const line of body) {
    if (line.startsWith("+")) {
      entries.push({ line, newLine: currentLine });
      currentLine += 1;
    } else if (line.startsWith("-")) {
      entries.push({ line, newLine: undefined });
    } else if (line.startsWith("\\")) {
      entries.push({ line, newLine: undefined });
    } else {
      entries.push({ line, newLine: currentLine });
      currentLine += 1;
    }
  }
  const targets = targetLines.length > 0 ? targetLines : [hunk.newStart];
  let anchor = 0;
  let bestDistance = Number.POSITIVE_INFINITY;
  entries.forEach((entry, index) => {
    if (entry.newLine === undefined) {
      return;
    }
    const distance = Math.min(...targets.map((target) => Math.abs(target - entry.newLine!)));
    if (distance < bestDistance) {
      bestDistance = distance;
      anchor = index;
    }
  });
  const marker = "…[hunk truncated]";
  let bestFit: string[] | null = null;
  for (let radius = 0; radius < entries.length; radius += 1) {
    const start = Math.max(0, anchor - radius);
    const end = Math.min(entries.length, anchor + radius + 1);
    const lines = [hunk.headerLine, ...entries.slice(start, end).map((entry) => entry.line)];
    if (start > 0) {
      lines.splice(1, 0, marker);
    }
    if (end < entries.length) {
      lines.push(marker);
    }
    const text = lines.join("\n");
    if (text.length <= maxChars) {
      bestFit = lines;
    } else if (radius > 0) {
      break;
    }
  }
  return bestFit;
}

function renderSelectedDiff(
  blocks: readonly RawDiffFile[],
  selected: ReadonlyMap<number, ReadonlySet<number>>,
  overrides: ReadonlyMap<string, readonly string[]>,
): string {
  const chunks: string[] = [];
  blocks.forEach((block, fileIndex) => {
    const chosen = selected.get(fileIndex);
    if (chosen === undefined || chosen.size === 0) {
      return;
    }
    const lines = [...block.headerLines];
    block.hunks.forEach((hunk, hunkIndex) => {
      if (!chosen.has(hunkIndex)) {
        return;
      }
      const override = overrides.get(`${String(fileIndex)}:${String(hunkIndex)}`);
      lines.push(...(override ?? hunk.lines));
    });
    chunks.push(lines.join("\n"));
  });
  return chunks.join("\n");
}

function jsonContentLength(text: string): number {
  return JSON.stringify(text).length - 2;
}

function truncateTextToJsonBudget(text: string, budget: number): string {
  if (budget <= 0) {
    return "";
  }
  if (jsonContentLength(text) <= budget) {
    return text;
  }
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (jsonContentLength(text.slice(0, mid)) <= budget) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return text.slice(0, low);
}

function compactVerificationCandidates(
  candidates: readonly Record<string, unknown>[],
  level: 1 | 2,
): Record<string, unknown>[] {
  const titleChars = level === 1 ? 300 : 160;
  const descriptionChars = level === 1 ? 800 : 400;
  const evidenceCount = level === 1 ? 4 : 2;
  const evidenceChars = level === 1 ? 500 : 240;
  return candidates.map((candidate) => ({
    id: candidate.id,
    file: candidate.file,
    line: candidate.line,
    title: String(candidate.title ?? "").slice(0, titleChars),
    description: String(candidate.description ?? "").slice(0, descriptionChars),
    evidence: Array.isArray(candidate.evidence)
      ? candidate.evidence
          .slice(0, evidenceCount)
          .map((item) => String(item).slice(0, evidenceChars))
      : [],
    severity: candidate.severity,
    confidence: candidate.confidence,
    rule: candidate.rule,
    verificationDepth: candidate.verificationDepth,
  }));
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
  let diffHunks = fullDiffHunks;
  let phase4Facts = input.phase4Facts?.trim() ?? "";
  const fastPayload = { ...base, phase4Facts, diffHunks, contextTruncated: false };
  const fastPackJson = JSON.stringify(fastPayload);
  if (fastPackJson.length <= maxChars) {
    return { packJson: fastPackJson, depthsById, contextTruncated: false };
  }

  // RQ-23：超限时优先保留候选锚定 hunk 与关键事实，而非全局从头截断 diff。
  let workingCandidates = candidates;
  let packBase = { ...base, candidates: workingCandidates };
  const emptyPayload = { ...packBase, phase4Facts: "", diffHunks: "", contextTruncated: true };
  if (JSON.stringify(emptyPayload).length > maxChars - 200) {
    workingCandidates = compactVerificationCandidates(candidates, 1);
    packBase = { ...base, candidates: workingCandidates };
  }
  const emptyPayloadLevel1 = { ...packBase, phase4Facts: "", diffHunks: "", contextTruncated: true };
  if (JSON.stringify(emptyPayloadLevel1).length > maxChars - 200) {
    workingCandidates = compactVerificationCandidates(candidates, 2);
    packBase = { ...base, candidates: workingCandidates };
  }
  const emptyLen = JSON.stringify({
    ...packBase,
    phase4Facts: "",
    diffHunks: "",
    contextTruncated: true,
  }).length;
  const availableForContent = Math.max(0, maxChars - emptyLen);
  const factsFull = phase4Facts;
  const factsCap = Math.min(
    jsonContentLength(factsFull),
    Math.max(2000, Math.floor(availableForContent * 0.35)),
  );
  const diffBudget = Math.max(0, availableForContent - factsCap - 64);

  const wanted = new Set([...files].map(normalizeDiffPath));
  const blocks = parseDiffFileBlocksForCandidates(input.diff, wanted);
  const { ordered, candidateLinesByKey } = prioritizeVerificationHunks(
    blocks,
    workingCandidates,
    input.round,
  );
  const selectedByFile = new Map<number, Set<number>>();
  const overrides = new Map<string, readonly string[]>();
  const keyOf = (fileIndex: number, hunkIndex: number): string =>
    `${String(fileIndex)}:${String(hunkIndex)}`;
  for (const item of ordered) {
    const key = keyOf(item.fileIndex, item.hunkIndex);
    const block = blocks[item.fileIndex];
    const hunk = block?.hunks[item.hunkIndex];
    if (block === undefined || hunk === undefined) {
      continue;
    }
    let selected = selectedByFile.get(item.fileIndex);
    if (selected === undefined) {
      selected = new Set<number>();
      selectedByFile.set(item.fileIndex, selected);
    }
    selected.add(item.hunkIndex);
    if (jsonContentLength(renderSelectedDiff(blocks, selectedByFile, overrides)) <= diffBudget) {
      continue;
    }
    selected.delete(item.hunkIndex);
    if (selected.size === 0) {
      selectedByFile.delete(item.fileIndex);
    }
    const currentUsed = jsonContentLength(renderSelectedDiff(blocks, selectedByFile, overrides));
    const remaining = diffBudget - currentUsed;
    if (remaining > 160) {
      const targetLines = candidateLinesByKey.get(key) ?? [];
      const rawBudget = Math.max(80, Math.floor(remaining * 0.82));
      const windowed = truncateHunkWindow(hunk, targetLines, rawBudget);
      if (windowed !== null) {
        const checkSelected = new Map(selectedByFile);
        const bump = new Set(checkSelected.get(item.fileIndex) ?? []);
        bump.add(item.hunkIndex);
        checkSelected.set(item.fileIndex, bump);
        const checkOverrides = new Map(overrides);
        checkOverrides.set(key, windowed);
        if (jsonContentLength(renderSelectedDiff(blocks, checkSelected, checkOverrides)) <= diffBudget) {
          selectedByFile.set(item.fileIndex, bump);
          overrides.set(key, windowed);
        }
      }
    }
  }
  const renderedDiff = renderSelectedDiff(blocks, selectedByFile, overrides);
  const factsAllowed = Math.max(
    0,
    Math.min(
      jsonContentLength(factsFull),
      availableForContent - jsonContentLength(renderedDiff) - 32,
    ),
  );
  const factsFinal = truncateTextToJsonBudget(factsFull, factsAllowed);
  let finalPayload = {
    ...packBase,
    phase4Facts: factsFinal,
    diffHunks: renderedDiff,
    contextTruncated: true,
  };
  let packJson = JSON.stringify(finalPayload);
  if (packJson.length > maxChars) {
    // 极端候选压缩 / JSON 转义边界：仍按预算收缩 facts 与 diff，保证不超上限。
    let trimmedFacts = factsFinal;
    let trimmedDiff = renderedDiff;
    while (JSON.stringify(finalPayload).length > maxChars) {
      const excess = JSON.stringify(finalPayload).length - maxChars + 32;
      if (trimmedDiff.length > 0) {
        trimmedDiff = trimmedDiff.slice(0, Math.max(0, trimmedDiff.length - excess));
      } else if (trimmedFacts.length > 0) {
        trimmedFacts = trimmedFacts.slice(0, Math.max(0, trimmedFacts.length - excess));
      } else {
        break;
      }
      finalPayload = {
        ...packBase,
        phase4Facts: trimmedFacts,
        diffHunks: trimmedDiff,
        contextTruncated: true,
      };
    }
    packJson = JSON.stringify(finalPayload);
  }
  return { packJson, depthsById, contextTruncated: true };
}

export interface VerificationToolBudgetInput {
  readonly candidates: readonly unknown[];
  readonly depthsById: ReadonlyMap<string, VerificationDepth>;
  readonly limits: VerificationLimits;
  readonly riskClass?: string;
  readonly round?: number;
  readonly files: number;
  readonly changedLines: number;
}

export interface VerificationToolBudgetResult {
  readonly deepCount: number;
  readonly candidateBudget: number;
  readonly shardBudget: number;
  readonly perPrBudget: number;
  readonly effectiveBudget: number;
}

function candidateIdForPack(candidate: unknown, index: number, round: number | undefined): string {
  const record = recordOf(candidate);
  const id = record !== undefined ? stringOf(record.id) : "";
  if (id.length > 0) {
    return id;
  }
  return round !== undefined
    ? `round-${String(round)}-candidate-${String(index)}`
    : `candidate-${String(index + 1)}`;
}

/** 单候选是否高风险：riskClass=High / 高风险类别 / 高风险规则前缀 / P0–P1。 */
export function isHighRiskVerificationCandidate(
  candidate: unknown,
  limits: VerificationLimits,
  riskClass?: string,
): boolean {
  const record = recordOf(candidate);
  if (record === undefined) {
    return false;
  }
  if (riskClass?.toLowerCase() === "high") {
    return true;
  }
  const severity = stringOf(record.severity);
  if (severity === "P0" || severity === "P1") {
    return true;
  }
  const category = stringOf(record.category);
  if (limits.highRiskCategories.includes(category)) {
    return true;
  }
  const rule = stringOf(record.rule).toUpperCase();
  return limits.highRiskRulePrefixes.some(
    (prefix) => prefix.length > 0 && rule.startsWith(prefix.toUpperCase()),
  );
}

/** RQ-23：验证工具预算按候选数/风险/deep 动态分配（配置字段 toolBudgetPerCandidate* 首次生效）。 */
export function computeVerificationToolBudget(
  input: VerificationToolBudgetInput,
): VerificationToolBudgetResult {
  const limits = input.limits;
  let deepCount = 0;
  let candidateBudget = 0;
  input.candidates.forEach((candidate, index) => {
    const id = candidateIdForPack(candidate, index, input.round);
    const depth = input.depthsById.get(id) ?? "deep";
    if (depth !== "deep") {
      return;
    }
    deepCount += 1;
    candidateBudget += isHighRiskVerificationCandidate(candidate, limits, input.riskClass)
      ? limits.toolBudgetPerCandidateHighRisk
      : limits.toolBudgetPerCandidate;
  });
  const sizeBonus =
    input.files > limits.sizeMediumMaxFiles || input.changedLines > limits.sizeLargeChangedLines
      ? limits.toolBudgetSizeBonus.large
      : input.files > limits.sizeSmallMaxFiles
        ? limits.toolBudgetSizeBonus.medium
        : limits.toolBudgetSizeBonus.small;
  const shardRaw = limits.toolBudgetPerShardBase + Math.ceil(limits.toolBudgetPerShardPerDeep * deepCount);
  // 单候选累计预算可抬高 shard 基础预算，但仍受 toolBudgetMaxPerShard + sizeBonus 上限约束。
  const shardBudget =
    Math.max(
      limits.toolBudgetMinPerShard,
      Math.min(limits.toolBudgetMaxPerShard, Math.max(shardRaw, candidateBudget)),
    ) + sizeBonus;
  const perPrBudget = Math.min(
    limits.toolBudgetMaxPerPr,
    limits.toolBudgetPerPrBase + limits.toolBudgetPerPrPerDeep * deepCount,
  );
  const effectiveBudget = Math.max(0, Math.min(perPrBudget, shardBudget));
  return { deepCount, candidateBudget, shardBudget, perPrBudget, effectiveBudget };
}

/** RQ-23：预算耗尽前软收敛提示（剩余 ≤ 20% 且不超过 2 次时触发）。 */
export function shouldWarnVerificationBudget(used: number, effectiveBudget: number): boolean {
  const remaining = effectiveBudget - used;
  if (remaining <= 0) {
    return false;
  }
  const reserve = Math.min(2, Math.max(1, Math.floor(effectiveBudget * 0.2)));
  return remaining <= reserve;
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
