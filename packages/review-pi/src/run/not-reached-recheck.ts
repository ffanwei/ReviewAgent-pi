// M-07：Phase 5 内联 not-reached 定向复核的目标选择。
//
// 在 Phase 5 主候选解析后、Phase 6 之前，用当前轮候选 + 已接受 findings
// 做一次乐观回填，把仍未形成候选的 hunk 按跨度排序，取 top 比例。
// 只选目标，不发请求；请求由 agent-review-loop 在同会话内发出。

import type {
  CoverageHunkRef,
  CoverageLedger,
  NotReachedRecheckTarget,
} from "../contracts/coverage.js";
import type { Finding } from "../contracts/finding.js";
import type { NotReachedRecheckAudit } from "../contracts/run.js";
import type { NotReachedRecheckLimits } from "../shared/config-limits.js";
import { backfillCandidates } from "./coverage-ledger.js";

export interface SelectNotReachedRecheckInput {
  readonly ledger: CoverageLedger;
  readonly candidates: readonly unknown[];
  readonly findings: readonly Finding[];
  readonly limits: NotReachedRecheckLimits;
}

/**
 * 选出本轮要复核的 not-reached hunk。
 *
 * 候选回填是乐观的：Phase 5 候选还没过 Phase 6 / 候选门，这里只按
 * `(file, line)` 标记“已报过”，避免对同一 hunk 重复追问。
 */
export function selectNotReachedRecheckTargets(
  input: SelectNotReachedRecheckInput,
): readonly NotReachedRecheckTarget[] {
  const refs = [
    ...input.findings.map((finding) => ({
      id: finding.id,
      file: finding.file,
      line: finding.line,
    })),
    ...candidateRefs(input.candidates),
  ];
  const ledger =
    refs.length > 0 ? backfillCandidates(input.ledger, refs, "main") : input.ledger;

  const targets: (NotReachedRecheckTarget & { readonly span: number })[] = [];
  for (const file of ledger.files) {
    for (const hunk of file.hunks) {
      if (hunk.status !== "not-reached") {
        continue;
      }
      targets.push({
        file: file.file,
        hunkIndex: hunk.index,
        old: hunk.old,
        new: hunk.new,
        span: hunk.old.count + hunk.new.count,
      });
    }
  }
  if (targets.length === 0) {
    return [];
  }

  targets.sort((left, right) => {
    if (left.span !== right.span) {
      return right.span - left.span;
    }
    if (left.new.count !== right.new.count) {
      return right.new.count - left.new.count;
    }
    const fileOrder = left.file.localeCompare(right.file);
    if (fileOrder !== 0) {
      return fileOrder;
    }
    return left.hunkIndex - right.hunkIndex;
  });

  const targetCount = Math.max(1, Math.ceil(targets.length * input.limits.topFraction));
  return targets.slice(0, Math.min(targetCount, input.limits.maxHunks)).map((target) => ({
    file: target.file,
    hunkIndex: target.hunkIndex,
    old: target.old,
    new: target.new,
  }));
}

function candidateRefs(
  candidates: readonly unknown[],
): { id: string; file: string; line: number }[] {
  const refs: { id: string; file: string; line: number }[] = [];
  candidates.forEach((candidate, index) => {
    if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) {
      return;
    }
    const record = candidate as { id?: unknown; file?: unknown; line?: unknown };
    if (typeof record.file !== "string" || record.file.trim() === "") {
      return;
    }
    if (typeof record.line !== "number" || !Number.isInteger(record.line) || record.line < 1) {
      return;
    }
    refs.push({
      id: typeof record.id === "string" && record.id.length > 0 ? record.id : `recheck-${String(index)}`,
      file: record.file,
      line: record.line,
    });
  });
  return refs;
}

/** 分片聚合：各片计数求和，targets 按 file#hunk 去重 */
export function mergeNotReachedRecheckAudits(
  audits: readonly NotReachedRecheckAudit[],
): NotReachedRecheckAudit {
  if (audits.length === 0) {
    return {
      enabled: false,
      rounds: 0,
      targetedHunks: 0,
      candidates: 0,
      addedCandidates: 0,
      targets: [],
    };
  }
  let enabled = false;
  let rounds = 0;
  let targetedHunks = 0;
  let candidates = 0;
  let addedCandidates = 0;
  const seen = new Set<string>();
  const targets: CoverageHunkRef[] = [];
  for (const audit of audits) {
    enabled = enabled || audit.enabled;
    rounds += audit.rounds;
    targetedHunks += audit.targetedHunks;
    candidates += audit.candidates;
    addedCandidates += audit.addedCandidates;
    for (const target of audit.targets) {
      const key = `${target.file.replace(/\\/g, "/").toLowerCase()}\u0000${String(target.hunkIndex)}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      targets.push(target);
    }
  }
  return { enabled, rounds, targetedHunks, candidates, addedCandidates, targets };
}
