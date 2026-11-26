#!/usr/bin/env node
/**
 * 零模型：当前默认 91 条的 candidate 精度归因。
 *
 * 把 judge 的 generated_comments 与审计 findings 对齐，分类未命中 GT 的 finding：
 * - 是否与同文件 ±2 行内的另一条 finding 重复；
 * - 所在 hunk 是否有 GT / 是否已有命中；
 * - category / severity / confidence / evidence；
 * - 是否与同文件同行的已命中 finding 重叠。
 *
 * 目的：决定 candidate 精度该治“重复”“无 GT hunk”“低置信/无证据”还是“定位/范围”。
 */
import fs from "node:fs";
import path from "node:path";

const DIR =
  "D:/Project/bench/aacr-bench/evaluation/results/iterF91/reviewpi/m01-default-c5-20261123";
const METRICS = path.join(DIR, "metrics_claude_20261123_222812.json");
const OUT = path.join(
  "D:/Project/ReviewAgent-pi/bench/experiments/exp-multifile-recall-M04-stage2-20261126",
  "candidate-precision-m01.json",
);

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const norm = (p) => (p || "").replaceAll("\\", "/").replace(/^\.\//, "");
const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : "—");

function rangeOf(hunk, side) {
  const range = side === "left" ? hunk.old : hunk.new;
  const fallback = side === "left" ? hunk.new : hunk.old;
  const chosen = range ?? fallback;
  if (!chosen) return null;
  const start = Number(chosen.start);
  const count = Number(chosen.count);
  return Number.isFinite(start) && Number.isFinite(count)
    ? [start, start + Math.max(count, 1) - 1]
    : null;
}

function hunkAt(files, file, from, to, side) {
  const entry = files.find((candidate) => norm(candidate.file) === norm(file));
  if (!entry) return null;
  let best = null;
  let bestOverlap = 0;
  for (const hunk of entry.hunks ?? []) {
    const range = rangeOf(hunk, side);
    if (!range) continue;
    const overlap = Math.max(0, Math.min(range[1], to) - Math.max(range[0], from));
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      best = hunk;
    }
  }
  if (best !== null) return best;
  let nearest = null;
  let nearestDistance = Infinity;
  for (const hunk of entry.hunks ?? []) {
    const range = rangeOf(hunk, side);
    if (!range) continue;
    const distance = from < range[0] ? range[0] - from : from > range[1] ? from - range[1] : 0;
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearest = hunk;
    }
  }
  return nearest;
}

const totals = {
  findings: 0,
  matched: 0,
  unmatched: 0,
  dupUnmatched: 0,
  dupMatched: 0,
  unmatchedHunkHasGt: 0,
  unmatchedHunkNoGt: 0,
  unmatchedHunkHasMatch: 0,
  unmatchedHunkNoMatch: 0,
  unmatchedOutsideHunk: 0,
  unmatchedLowConf: 0,
  unmatchedNoEvidence: 0,
  unmatchedSameLineAsMatched: 0,
  unmatchedInNoGtHunkAndDup: 0,
};
const byCategory = {};
const bySeverity = {};
const byConfidence = {};
const byHunkClass = {};
const titleSamples = [];
const perInstance = [];

const metrics = readJson(METRICS);
for (const row of metrics.eval_res ?? []) {
  const result = readJson(path.join(DIR, `${row.instance_id}.json`));
  const audit = readJson(result.audit_path);
  const files = audit.coverage?.files ?? [];
  const findings = audit.findings ?? [];
  const generated = row.generated_comments ?? [];

  const gtHunks = new Set();
  for (const comment of row.comments ?? []) {
    if (!comment.note) continue;
    const from = Number(comment.from_line ?? comment.line ?? 0);
    const to = Math.max(from, Number(comment.to_line ?? from));
    const hunk = hunkAt(files, comment.path, from, to, comment.side === "left" ? "left" : "right");
    if (hunk) gtHunks.add(`${norm(comment.path)}#${String(hunk.index)}`);
  }
  const matchedHunks = new Set();
  for (const item of generated) {
    if (!item.hit_new_gt) continue;
    const from = Number(item.from_line ?? 0);
    const hunk = hunkAt(files, item.path, from, Number(item.to_line ?? from), "right");
    if (hunk) matchedHunks.add(`${norm(item.path)}#${String(hunk.index)}`);
  }

  const byFile = new Map();
  for (const item of generated) {
    const key = norm(item.path);
    const list = byFile.get(key) ?? [];
    list.push(item);
    byFile.set(key, list);
  }
  const duplicateUnmatched = new Set();
  for (const list of byFile.values()) {
    for (let i = 0; i < list.length; i += 1) {
      for (let j = i + 1; j < list.length; j += 1) {
        const a = Number(list[i].from_line ?? 0);
        const b = Number(list[j].from_line ?? 0);
        if (Math.abs(a - b) > 2) continue;
        if (!list[i].hit_new_gt) duplicateUnmatched.add(list[i]);
        if (!list[j].hit_new_gt) duplicateUnmatched.add(list[j]);
      }
    }
  }

  let instanceMatched = 0;
  for (const item of generated) {
    const from = Number(item.from_line ?? 0);
    const to = Number(item.to_line ?? from);
    const hunk = hunkAt(files, item.path, from, to, "right");
    const hunkKey = hunk ? `${norm(item.path)}#${String(hunk.index)}` : null;
    const finding =
      findings.find(
        (entry) => norm(entry.file) === norm(item.path) && Number(entry.line) === from,
      ) ??
      findings.find(
        (entry) => norm(entry.file) === norm(item.path) && entry.title === item.note?.slice(0, entry.title.length),
      );
    totals.findings += 1;
    if (item.hit_new_gt) {
      totals.matched += 1;
      instanceMatched += 1;
      if (duplicateUnmatched.has(item)) totals.dupMatched += 1;
      continue;
    }
    totals.unmatched += 1;
    if (duplicateUnmatched.has(item)) totals.dupUnmatched += 1;
    const hasGt = hunkKey !== null && gtHunks.has(hunkKey);
    const hasMatch = hunkKey !== null && matchedHunks.has(hunkKey);
    if (hasGt) totals.unmatchedHunkHasGt += 1;
    else totals.unmatchedHunkNoGt += 1;
    if (hasMatch) totals.unmatchedHunkHasMatch += 1;
    else totals.unmatchedHunkNoMatch += 1;
    if (hunkKey === null) totals.unmatchedOutsideHunk += 1;
    if (!hasGt && duplicateUnmatched.has(item)) totals.unmatchedInNoGtHunkAndDup += 1;
    if ((finding?.confidence ?? 1) < 0.5) totals.unmatchedLowConf += 1;
    if ((finding?.evidence ?? []).length === 0) totals.unmatchedNoEvidence += 1;

    const sameLineMatched = generated.some(
      (other) =>
        other !== item &&
        other.hit_new_gt &&
        norm(other.path) === norm(item.path) &&
        Number(other.from_line) === from,
    );
    if (sameLineMatched) totals.unmatchedSameLineAsMatched += 1;

    const category = finding?.category ?? "unknown";
    const severity = finding?.severity ?? "unknown";
    const confidence = finding?.confidence ?? 0;
    const confKey =
      confidence >= 0.8 ? ">=0.8" : confidence >= 0.5 ? "0.5-0.8" : confidence >= 0.3 ? "0.3-0.5" : "<0.3";
    const hunkClass =
      hunkKey === null
        ? "outside-hunk"
        : hasGt
          ? hasMatch
            ? "gt-hunk-with-match"
            : "gt-hunk-no-match"
          : "no-gt-hunk";
    byCategory[category] = (byCategory[category] ?? 0) + 1;
    bySeverity[severity] = (bySeverity[severity] ?? 0) + 1;
    byConfidence[confKey] = (byConfidence[confKey] ?? 0) + 1;
    byHunkClass[hunkClass] = (byHunkClass[hunkClass] ?? 0) + 1;
    if (titleSamples.length < 60) {
      titleSamples.push({
        instance: row.instance_id,
        category,
        severity,
        confidence,
        hunkClass,
        duplicate: duplicateUnmatched.has(item),
        title: (finding?.title ?? item.note ?? "").slice(0, 120),
      });
    }
  }
  perInstance.push({
    id: row.instance_id,
    findings: generated.length,
    matched: instanceMatched,
    unmatched: generated.length - instanceMatched,
  });
}

const report = {
  generatedAt: new Date().toISOString(),
  metrics: METRICS,
  totals,
  rates: {
    precision: totals.matched / totals.findings,
    unmatchedShare: totals.unmatched / totals.findings,
    duplicateShareOfUnmatched: totals.dupUnmatched / totals.unmatched,
    noGtHunkShareOfUnmatched: totals.unmatchedHunkNoGt / totals.unmatched,
  },
  byCategory,
  bySeverity,
  byConfidence,
  byHunkClass,
  titleSamples,
  perInstance,
};
fs.writeFileSync(OUT, JSON.stringify(report, null, 2), "utf8");
console.log(
  JSON.stringify(
    { totals, rates: report.rates, byCategory, bySeverity, byConfidence, byHunkClass },
    null,
    2,
  ),
);
console.log("titles", titleSamples.slice(0, 15));
