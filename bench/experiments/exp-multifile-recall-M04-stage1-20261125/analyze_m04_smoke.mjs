#!/usr/bin/env node
/**
 * M-04 Stage 1 smoke：逐 hunk 回执 vs Stage 4 / off。
 * 重点看回执覆盖率、no-issue 数量与 no-issue 假阴性，而不是只看 B。
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = "D:/Project/ReviewAgent-pi";
const M04_DIR =
  "D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile10-smoke/reviewpi/exp-multifile-recall-M04-stage1-20261125";
const STAGE4_DIR =
  "D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile10-smoke/reviewpi/exp-multifile-recall-M03-stage4-semantic-perfile-20261125";
const STAGE4_METRICS = path.join(STAGE4_DIR, "metrics_claude_20261125_125722_round_1.json");
const OFF_METRICS =
  "D:/Project/bench/aacr-bench/evaluation/results/iterF91/reviewpi/m01-default-c5-20261123/metrics_claude_20261123_222812.json";
const MANIFEST = path.join(
  ROOT,
  "bench/experiments/exp-multifile-recall-M03-stage1-20261124/smoke-manifest.json",
);
const OUT_DIR = path.join(
  ROOT,
  "bench/experiments/exp-multifile-recall-M04-stage1-20261125",
);

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : "—");
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

function latestMetrics() {
  const files = fs
    .readdirSync(M04_DIR)
    .filter((name) => /^metrics_claude_.*\.json$/.test(name) && !name.includes("average"))
    .map((name) => path.join(M04_DIR, name))
    .sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs);
  if (files.length === 0) throw new Error(`no M-04 metrics under ${M04_DIR}`);
  return files[files.length - 1];
}

function countsOf(row) {
  return {
    gt: (row.comments ?? []).filter((c) => c.note).length,
    covered: (row.comments ?? []).filter((c) => c.note && c.file_semantic_match).length,
    generated: (row.generated_comments ?? []).length,
    matched: (row.generated_comments ?? []).filter((c) => c.hit_new_gt).length,
  };
}

function aggregate(rows) {
  const acc = { samples: rows.length, gt: 0, covered: 0, generated: 0, matched: 0 };
  for (const row of rows) {
    acc.gt += row.gt;
    acc.covered += row.covered;
    acc.generated += row.generated;
    acc.matched += row.matched;
  }
  const p = acc.generated ? acc.matched / acc.generated : 0;
  const r = acc.gt ? acc.covered / acc.gt : 0;
  return { ...acc, precision: p, recall: r, balanced: p + r ? (2 * p * r) / (p + r) : 0 };
}

function hunkRange(hunk, side) {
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

function hunkStatusAt(files, file, from, to, side) {
  const entry = files.find((candidate) => candidate.file === file);
  if (!entry) return "file-not-in-diff";
  let best = null;
  let bestOverlap = 0;
  for (const hunk of entry.hunks ?? []) {
    const range = hunkRange(hunk, side);
    if (!range) continue;
    const overlap = Math.max(0, Math.min(range[1], to) - Math.max(range[0], from));
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      best = hunk.status ?? "unknown";
    }
  }
  if (best !== null) return best;
  // 行号对不上（base..head GT vs merge-base hunk）时退到同文件最近 hunk。
  let nearest = null;
  let nearestDistance = Infinity;
  for (const hunk of entry.hunks ?? []) {
    const range = hunkRange(hunk, side);
    if (!range) continue;
    const distance = from < range[0] ? range[0] - from : from > range[1] ? from - range[1] : 0;
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearest = hunk.status ?? "unknown";
    }
  }
  return nearest ?? "unknown";
}

function withRates(value) {
  const p = value.generated ? value.matched / value.generated : 0;
  const r = value.gt ? value.covered / value.gt : 0;
  return { ...value, precision: p, recall: r, balanced: p + r ? (2 * p * r) / (p + r) : 0 };
}

const manifest = readJson(MANIFEST);
const ids = manifest.subset.instances.map((row) => row.instance_id);
const bucketById = new Map(manifest.subset.instances.map((row) => [row.instance_id, row.bucket]));

const m04Metrics = readJson(latestMetrics());
const stage4Metrics = readJson(STAGE4_METRICS);
const offMetrics = readJson(OFF_METRICS);
const m04Rows = new Map(m04Metrics.eval_res.map((row) => [row.instance_id, countsOf(row)]));
const stage4Rows = new Map(stage4Metrics.eval_res.map((row) => [row.instance_id, countsOf(row)]));
const offRows = new Map(offMetrics.eval_res.map((row) => [row.instance_id, countsOf(row)]));

let files = 0;
let hunks = 0;
let candidate = 0;
let noIssue = 0;
let notReached = 0;
let groups = 0;
let findings = 0;
let noncached = 0;
let cacheRead = 0;
let duration = 0;
const missedByStatus = {};
const gtByStatus = { candidate: { gt: 0, covered: 0 }, "no-issue": { gt: 0, covered: 0 }, "not-reached": { gt: 0, covered: 0 } };
const rows = [];

for (const id of ids) {
  const result = readJson(path.join(M04_DIR, `${id}.json`));
  const audit = readJson(result.audit_path);
  const coverage = audit.coverage ?? {};
  const counts = coverage.counts ?? {};
  const usage = result.token_usage ?? {};
  const input = Number(usage.input_tokens ?? 0);
  const output = Number(usage.output_tokens ?? 0);
  const cache = Number(usage.cache_read_input_tokens ?? 0);
  const fileEntries = coverage.files ?? [];
  files += fileEntries.length;
  hunks += counts.hunks ?? 0;
  candidate += counts.candidate ?? 0;
  noIssue += counts.noIssue ?? 0;
  notReached += counts.notReached ?? 0;
  groups += (audit.shards ?? []).length || 1;
  findings += (audit.findings ?? []).length;
  noncached += input + output;
  cacheRead += cache;
  duration += result.duration_seconds ?? 0;

  const metricRow = m04Metrics.eval_res.find((entry) => entry.instance_id === id);
  for (const comment of metricRow?.comments ?? []) {
    if (!comment.note) continue;
    const from = Number(comment.from_line ?? comment.line ?? 0);
    const to = Math.max(from, Number(comment.to_line ?? from));
    const status = hunkStatusAt(fileEntries, comment.path, from, to, comment.side);
    const bucket = gtByStatus[status] ?? (gtByStatus[status] = { gt: 0, covered: 0 });
    bucket.gt += 1;
    if (comment.file_semantic_match) bucket.covered += 1;
    else missedByStatus[status] = (missedByStatus[status] ?? 0) + 1;
  }

  rows.push({
    id,
    bucket: bucketById.get(id),
    groups: (audit.shards ?? []).length || 1,
    hunks: counts.hunks ?? 0,
    candidate: counts.candidate ?? 0,
    noIssue: counts.noIssue ?? 0,
    notReached: counts.notReached ?? 0,
    findings: (audit.findings ?? []).length,
    noncached: input + output,
    duration: result.duration_seconds ?? 0,
    m04: withRates(m04Rows.get(id)),
    stage4: withRates(stage4Rows.get(id)),
    off: withRates(offRows.get(id)),
  });
}

const m04Agg = aggregate(rows.map((row) => row.m04));
const stage4Agg = aggregate(rows.map((row) => row.stage4));
const offAgg = aggregate(rows.map((row) => row.off));
const buckets = ["21+", "11-20", "6-10"].map((bucket) => {
  const subset = rows.filter((row) => row.bucket === bucket);
  return {
    bucket,
    samples: subset.length,
    m04: aggregate(subset.map((row) => row.m04)),
    stage4: aggregate(subset.map((row) => row.stage4)),
    off: aggregate(subset.map((row) => row.off)),
    hunks: subset.reduce((n, row) => n + row.hunks, 0),
    candidate: subset.reduce((n, row) => n + row.candidate, 0),
    noIssue: subset.reduce((n, row) => n + row.noIssue, 0),
    notReached: subset.reduce((n, row) => n + row.notReached, 0),
  };
});

const lines = [];
lines.push("# M-04 Stage 1 smoke：逐 hunk 回执");
lines.push("");
lines.push(`- 样本：${ids.length} 条；run：${M04_DIR}`);
lines.push(`- 配置：semantic + perFileEnumeration + coverage.hunkEnumeration；repair off；maxGroups 24`);
lines.push("");
lines.push("## 质量（单轮）");
lines.push("");
lines.push("| 运行 | P | R | B | 覆盖 GT | 生成 | 命中 |");
lines.push("|---|---:|---:|---:|---:|---:|---:|");
for (const [name, agg] of [
  ["M-04 hunk receipt", m04Agg],
  ["Stage 4 semantic+perfile", stage4Agg],
  ["off", offAgg],
]) {
  lines.push(
    `| ${name} | ${pct(agg.matched, agg.generated)} | ${pct(agg.covered, agg.gt)} | **${pct(agg.balanced, 1)}** | ${agg.covered} | ${agg.generated} | ${agg.matched} |`,
  );
}
lines.push("");
lines.push(`- ΔB vs Stage 4：${((m04Agg.balanced - stage4Agg.balanced) * 100).toFixed(1)}pp；ΔB vs off：${((m04Agg.balanced - offAgg.balanced) * 100).toFixed(1)}pp`);
lines.push("");
lines.push("## 分档");
lines.push("");
lines.push("| 档位 | 样本 | M-04 P/R/B | Stage 4 P/R/B | off P/R/B | ΔB vs Stage 4 |");
lines.push("|---|---:|---|---|---|---:|");
for (const entry of buckets) {
  const f = (agg) => `${pct(agg.matched, agg.generated)} / ${pct(agg.covered, agg.gt)} / ${pct(agg.balanced, 1)}`;
  lines.push(
    `| ${entry.bucket} | ${entry.samples} | ${f(entry.m04)} | ${f(entry.stage4)} | ${f(entry.off)} | ${((entry.m04.balanced - entry.stage4.balanced) * 100).toFixed(1)}pp |`,
  );
}
lines.push("");
lines.push("## 回执与账本");
lines.push("");
lines.push("| 指标 | 值 |");
lines.push("|---|---:|");
lines.push(`| hunk 总数 | ${hunks} |`);
lines.push(`| candidate hunk | ${candidate}（${pct(candidate, hunks)}） |`);
lines.push(`| no-issue hunk | ${noIssue}（${pct(noIssue, hunks)}） |`);
lines.push(`| not-reached hunk | ${notReached}（${pct(notReached, hunks)}） |`);
lines.push(`| 回执覆盖率（candidate + no-issue） | **${pct(candidate + noIssue, hunks)}** |`);
lines.push(`| 组数 | ${groups} |`);
lines.push(`| findings | ${findings} |`);
lines.push(`| 非缓存 token | ${noncached.toLocaleString("en-US")} |`);
lines.push(`| 缓存读 | ${cacheRead.toLocaleString("en-US")} |`);
lines.push(`| 耗时求和 | ${Math.round(duration).toLocaleString("en-US")}s |`);
lines.push("");
lines.push("## no-issue 风险");
lines.push("");
lines.push("| hunk 状态 | GT | 覆盖 | GT recall | 漏检 GT |");
lines.push("|---|---:|---:|---:|---:|");
for (const status of ["candidate", "no-issue", "not-reached"]) {
  const entry = gtByStatus[status] ?? { gt: 0, covered: 0 };
  lines.push(`| ${status} | ${entry.gt} | ${entry.covered} | ${pct(entry.covered, entry.gt)} | ${entry.gt - entry.covered} |`);
}
lines.push("");
lines.push(`- 漏检 GT 按状态：${Object.entries(missedByStatus).map(([status, count]) => `${status} ${count}`).join(" / ")}`);
lines.push("");
lines.push("## 逐样本");
lines.push("");
lines.push("| 实例 | 档位 | 组数 | hunk/cand/noIssue/nr | M-04 P/R/B | Stage 4 P/R/B | off P/R/B |");
lines.push("|---|---|---:|---|---|---|---|");
for (const row of rows.sort((a, b) => (a.m04.balanced - a.stage4.balanced) - (b.m04.balanced - b.stage4.balanced))) {
  const f = (agg) => `${pct(agg.matched, agg.generated)} / ${pct(agg.covered, agg.gt)} / ${pct(agg.balanced, 1)}`;
  lines.push(
    `| ${row.id} | ${row.bucket} | ${row.groups} | ${row.hunks}/${row.candidate}/${row.noIssue}/${row.notReached} | ${f(row.m04)} | ${f(row.stage4)} | ${f(row.off)} |`,
  );
}

fs.mkdirSync(OUT_DIR, { recursive: true });
const report = {
  generatedAt: new Date().toISOString(),
  metrics: latestMetrics(),
  m04: m04Agg,
  stage4: stage4Agg,
  off: offAgg,
  buckets,
  totals: { files, hunks, candidate, noIssue, notReached, groups, findings, noncached, cacheRead, duration },
  gtByStatus,
  missedByStatus,
  rows,
};
fs.writeFileSync(path.join(OUT_DIR, "m04-smoke-report.json"), JSON.stringify(report, null, 2), "utf8");
fs.writeFileSync(path.join(OUT_DIR, "m04-smoke-report.md"), lines.join("\n") + "\n", "utf8");
process.stdout.write(lines.join("\n") + "\n");
