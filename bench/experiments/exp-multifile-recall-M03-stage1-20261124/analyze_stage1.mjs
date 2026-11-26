#!/usr/bin/env node
/**
 * M-03/M-04 Stage 1 smoke 汇总：分组 + per-group repair vs M-01 off（同 10 条）。
 *
 * 只看机制与成本：组数、回执覆盖（candidate+no-issue / hunk）、not-reached、
 * findings/GT、tools/文件、token、墙钟；质量只作方向性参考（单轮 judge）。
 */
import fs from "node:fs";
import path from "node:path";

const NEW_DIR =
  "D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile10-smoke/reviewpi/exp-multifile-recall-M03-stage1-20261124";
const OFF_DIR =
  "D:/Project/bench/aacr-bench/evaluation/results/iterF91/reviewpi/m01-default-c5-20261123";
const OFF_METRICS = path.join(OFF_DIR, "metrics_claude_20261123_222812.json");
const SMOKE =
  "D:/Project/ReviewAgent-pi/bench/aacr-bench-v2/configs/iterF91-multifile10-smoke.jsonl";
const OUT_DIR =
  "D:/Project/ReviewAgent-pi/bench/experiments/exp-multifile-recall-M03-stage1-20261124";

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const readJsonLines = (file) =>
  fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : "—");

function latestMetrics(dir) {
  const files = fs
    .readdirSync(dir)
    .filter((name) => /^metrics_claude_.*\.json$/.test(name) && !name.includes("average"))
    .map((name) => path.join(dir, name))
    .sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs);
  if (files.length === 0) throw new Error(`no metrics under ${dir}`);
  return files[files.length - 1];
}

function rowOf(metrics, id) {
  const row = (metrics.eval_res || []).find((entry) => entry.instance_id === id);
  if (!row) throw new Error(`missing eval_res ${id}`);
  const gt = (row.comments || []).filter((c) => c.note).length;
  const covered = (row.comments || []).filter((c) => c.note && c.file_semantic_match).length;
  const generated = (row.generated_comments || []).length;
  const matched = (row.generated_comments || []).filter((c) => c.hit_new_gt).length;
  return { gt, covered, generated, matched };
}

function aggregate(rows) {
  const acc = { samples: rows.length, gt: 0, covered: 0, generated: 0, matched: 0 };
  for (const row of rows) {
    acc.gt += row.gt;
    acc.covered += row.covered;
    acc.generated += row.generated;
    acc.matched += row.matched;
  }
  const precision = acc.generated ? acc.matched / acc.generated : 0;
  const recall = acc.gt ? acc.covered / acc.gt : 0;
  const balanced = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  return { ...acc, precision, recall, balanced };
}

const ids = readJsonLines(SMOKE).map((line) => line.instance_id);
const newMetrics = readJson(latestMetrics(NEW_DIR));
const offMetrics = readJson(OFF_METRICS);

const rows = [];
let offNoncached = 0;
let offInputTotal = 0;
let offOutputTotal = 0;
let offCacheTotal = 0;
let offDuration = 0;
let offToolCalls = 0;
let offFiles = 0;
let offHunks = 0;
let offCandidate = 0;
let offNoIssue = 0;
let offNotReached = 0;
for (const id of ids) {
  const result = readJson(path.join(NEW_DIR, `${id}.json`));
  const audit = readJson(result.audit_path);
  const coverage = audit.coverage || {};
  const counts = coverage.counts || {};
  const repair = audit.coverageRepair;
  const usage = result.token_usage || {};
  const input = Number(usage.input_tokens ?? usage.inputTokens ?? 0);
  const output = Number(usage.output_tokens ?? usage.outputTokens ?? 0);
  const cacheRead = Number(usage.cache_read_input_tokens ?? usage.cache_read_input_tokens ?? 0);
  const noncached = input + output;
  const files = (coverage.files || []).length;
  const hunks = counts.hunks ?? 0;
  const candidate = counts.candidate ?? 0;
  const noIssue = counts.noIssue ?? 0;
  const notReached = counts.notReached ?? 0;
  const newRow = rowOf(newMetrics, id);
  const offRow = rowOf(offMetrics, id);
  const offResult = readJson(path.join(OFF_DIR, `${id}.json`));
  const offAudit = readJson(offResult.audit_path);
  const offCoverage = offAudit.coverage || {};
  const offCounts = offCoverage.counts || {};
  const offUsage = offResult.token_usage || {};
  const offInput = Number(offUsage.input_tokens ?? offUsage.inputTokens ?? 0);
  const offOutput = Number(offUsage.output_tokens ?? offUsage.outputTokens ?? 0);
  const offCacheRead = Number(offUsage.cache_read_input_tokens ?? 0);
  offNoncached += offInput + offOutput;
  offInputTotal += offInput;
  offOutputTotal += offOutput;
  offCacheTotal += offCacheRead;
  offDuration += offResult.duration_seconds ?? 0;
  offToolCalls += offAudit.toolCalls ?? 0;
  offFiles += (offCoverage.files || []).length;
  offHunks += offCounts.hunks ?? 0;
  offCandidate += offCounts.candidate ?? 0;
  offNoIssue += offCounts.noIssue ?? 0;
  offNotReached += offCounts.notReached ?? 0;
  rows.push({
    id,
    groups: Array.isArray(audit.shards) ? audit.shards.length : 1,
    files,
    hunks,
    candidate,
    noIssue,
    notReached,
    receiptRate: hunks ? (candidate + noIssue) / hunks : 0,
    toolCalls: audit.toolCalls ?? 0,
    toolsPerFile: files ? (audit.toolCalls ?? 0) / files : 0,
    findings: (audit.findings || []).length,
    noncached,
    input,
    output,
    cacheRead,
    duration: result.duration_seconds ?? 0,
    repair: repair || null,
    new: newRow,
    off: offRow,
  });
}

const newAgg = aggregate(rows.map((row) => row.new));
const offAgg = aggregate(rows.map((row) => row.off));
const smokeManifest = readJson(path.join(OUT_DIR, "smoke-manifest.json"));
const bucketById = new Map(smokeManifest.subset.instances.map((row) => [row.instance_id, row.bucket]));
const byBucket = ["21+", "11-20", "6-10"].map((bucket) => {
  const subset = rows.filter((row) => bucketById.get(row.id) === bucket);
  return {
    bucket,
    samples: subset.length,
    new: aggregate(subset.map((row) => row.new)),
    off: aggregate(subset.map((row) => row.off)),
  };
});
const totals = {
  groups: rows.reduce((n, row) => n + row.groups, 0),
  files: rows.reduce((n, row) => n + row.files, 0),
  hunks: rows.reduce((n, row) => n + row.hunks, 0),
  candidate: rows.reduce((n, row) => n + row.candidate, 0),
  noIssue: rows.reduce((n, row) => n + row.noIssue, 0),
  notReached: rows.reduce((n, row) => n + row.notReached, 0),
  toolCalls: rows.reduce((n, row) => n + row.toolCalls, 0),
  findings: rows.reduce((n, row) => n + row.findings, 0),
  noncached: rows.reduce((n, row) => n + row.noncached, 0),
  input: rows.reduce((n, row) => n + row.input, 0),
  output: rows.reduce((n, row) => n + row.output, 0),
  cacheRead: rows.reduce((n, row) => n + row.cacheRead, 0),
  duration: rows.reduce((n, row) => n + row.duration, 0),
  repairRequests: rows.reduce((n, row) => n + (row.repair?.requests ?? 0), 0),
  repairHunksSent: rows.reduce((n, row) => n + (row.repair?.hunksSent ?? 0), 0),
  repairHunksCovered: rows.reduce((n, row) => n + (row.repair?.hunksCovered ?? 0), 0),
  repairNoIssue: rows.reduce((n, row) => n + (row.repair?.noIssue ?? 0), 0),
  repairCandidates: rows.reduce((n, row) => n + (row.repair?.candidates ?? 0), 0),
  repairAccepted: rows.reduce((n, row) => n + (row.repair?.acceptedFindings ?? 0), 0),
  repairRejected: rows.reduce((n, row) => n + (row.repair?.rejectedCandidates ?? 0), 0),
};
totals.receiptRate = totals.hunks ? (totals.candidate + totals.noIssue) / totals.hunks : 0;
totals.groupsPerSample = mean(rows.map((row) => row.groups));
totals.toolsPerFile = totals.files ? totals.toolCalls / totals.files : 0;

const offTotals = {
  noncached: offNoncached,
  input: offInputTotal,
  output: offOutputTotal,
  cacheRead: offCacheTotal,
  duration: offDuration,
  toolCalls: offToolCalls,
  files: offFiles,
  hunks: offHunks,
  candidate: offCandidate,
  noIssue: offNoIssue,
  notReached: offNotReached,
  toolsPerFile: offFiles ? offToolCalls / offFiles : 0,
  receiptRate: offHunks ? (offCandidate + offNoIssue) / offHunks : 0,
};

const lines = [];
lines.push("# M-03/M-04 Stage 1 smoke：分组 + per-group repair");
lines.push("");
lines.push(`- 样本：${ids.length} 条（21+ 4 / 11–20 3 / 6–10 3）`);
lines.push(`- 新 run：${NEW_DIR}`);
lines.push("- 对照：M-01 off 同 10 条（单轮 judge）");
lines.push("");
lines.push("## 质量（方向性，单轮 judge）");
lines.push("");
lines.push("| 运行 | 样本/GT | P | R | B | 覆盖 GT | 生成 | 命中 |");
lines.push("|---|---:|---:|---:|---:|---:|---:|---:|");
lines.push(
  `| 新：group+repair | ${newAgg.samples} / ${newAgg.gt} | ${pct(newAgg.matched, newAgg.generated)} | ${pct(newAgg.covered, newAgg.gt)} | **${pct(newAgg.balanced, 1)}** | ${newAgg.covered} | ${newAgg.generated} | ${newAgg.matched} |`,
);
lines.push(
  `| 旧：M-01 off | ${offAgg.samples} / ${offAgg.gt} | ${pct(offAgg.matched, offAgg.generated)} | ${pct(offAgg.covered, offAgg.gt)} | **${pct(offAgg.balanced, 1)}** | ${offAgg.covered} | ${offAgg.generated} | ${offAgg.matched} |`,
);
lines.push("");
lines.push(
  `- B：新 ${(newAgg.balanced * 100).toFixed(1)}% vs 旧 ${(offAgg.balanced * 100).toFixed(1)}%；Δ ${((newAgg.balanced - offAgg.balanced) * 100).toFixed(1)}pp`,
);
lines.push("");
lines.push("## 分档质量");
lines.push("");
lines.push("| 档位 | 样本 | 新 P/R/B | 旧 P/R/B | ΔB |");
lines.push("|---|---:|---|---|---:|");
for (const entry of byBucket) {
  const fmt = (a) =>
    `${pct(a.matched, a.generated)} / ${pct(a.covered, a.gt)} / ${pct(a.balanced, 1)}`;
  lines.push(
    `| ${entry.bucket} | ${entry.samples} | ${fmt(entry.new)} | ${fmt(entry.off)} | ${((entry.new.balanced - entry.off.balanced) * 100).toFixed(1)}pp |`,
  );
}
lines.push("");
lines.push("## 成本对比");
lines.push("");
lines.push("| 指标 | 新：group+repair | 旧：M-01 off | 倍数 |");
lines.push("|---|---:|---:|---:|");
const ratio = (a, b) => (b ? `${(a / b).toFixed(2)}x` : "—");
lines.push(
  `| 非缓存 token | ${totals.noncached.toLocaleString("en-US")} | ${offTotals.noncached.toLocaleString("en-US")} | ${ratio(totals.noncached, offTotals.noncached)} |`,
);
lines.push(
  `| 评审总耗时（逐样本求和） | ${Math.round(totals.duration).toLocaleString("en-US")}s | ${Math.round(offTotals.duration).toLocaleString("en-US")}s | ${ratio(totals.duration, offTotals.duration)} |`,
);
lines.push(
  `| findings | ${totals.findings} | ${offAgg.generated} | ${ratio(totals.findings, offAgg.generated)} |`,
);
lines.push(
  `| tools / 文件 | ${totals.toolsPerFile.toFixed(2)} | ${offTotals.toolsPerFile.toFixed(2)} | ${ratio(totals.toolsPerFile, offTotals.toolsPerFile)} |`,
);
lines.push(
  `| candidate hunk 率 | ${pct(totals.candidate, totals.hunks)} | ${pct(offTotals.candidate, offTotals.hunks)} | — |`,
);
lines.push(
  `| no-issue hunk | ${pct(totals.noIssue, totals.hunks)} | ${pct(offTotals.noIssue, offTotals.hunks)} | — |`,
);
lines.push(
  `| not-reached hunk | ${pct(totals.notReached, totals.hunks)} | ${pct(offTotals.notReached, offTotals.hunks)} | — |`,
);
lines.push(
  `| 回执覆盖 | **${pct(totals.candidate + totals.noIssue, totals.hunks)}** | ${pct(offTotals.candidate + offTotals.noIssue, offTotals.hunks)} | — |`,
);
lines.push("");
lines.push("## Token 细分");
lines.push("");
lines.push("| 口径 | 新：group+repair | 旧：M-01 off | 倍数 |");
lines.push("|---|---:|---:|---:|");
lines.push(`| 非缓存 input | ${totals.input.toLocaleString("en-US")} | ${offTotals.input.toLocaleString("en-US")} | ${ratio(totals.input, offTotals.input)} |`);
lines.push(`| 非缓存 output | ${totals.output.toLocaleString("en-US")} | ${offTotals.output.toLocaleString("en-US")} | ${ratio(totals.output, offTotals.output)} |`);
lines.push(`| 非缓存合计 | **${totals.noncached.toLocaleString("en-US")}** | **${offTotals.noncached.toLocaleString("en-US")}** | **${ratio(totals.noncached, offTotals.noncached)}** |`);
lines.push(`| 缓存读 | ${totals.cacheRead.toLocaleString("en-US")} | ${offTotals.cacheRead.toLocaleString("en-US")} | ${ratio(totals.cacheRead, offTotals.cacheRead)} |`);
lines.push(`| 总 token（含缓存读） | ${(totals.noncached + totals.cacheRead).toLocaleString("en-US")} | ${(offTotals.noncached + offTotals.cacheRead).toLocaleString("en-US")} | ${ratio(totals.noncached + totals.cacheRead, offTotals.noncached + offTotals.cacheRead)} |`);
lines.push("");
lines.push("单位成本（非缓存 token）：");
lines.push("");
lines.push("| 口径 | 新 | 旧 | 倍数 |");
lines.push("|---|---:|---:|---:|");
lines.push(`| 每组 | ${(totals.noncached / totals.groups).toFixed(0)} | — | — |`);
lines.push(`| 每文件 | ${(totals.noncached / totals.files).toFixed(0)} | ${(offTotals.noncached / offTotals.files).toFixed(0)} | ${ratio(totals.noncached / totals.files, offTotals.noncached / offTotals.files)} |`);
lines.push(`| 每 GT | ${(totals.noncached / newAgg.gt).toFixed(0)} | ${(offTotals.noncached / offAgg.gt).toFixed(0)} | ${ratio(totals.noncached / newAgg.gt, offTotals.noncached / offAgg.gt)} |`);
lines.push(`| 每覆盖 GT | ${(totals.noncached / newAgg.covered).toFixed(0)} | ${(offTotals.noncached / offAgg.covered).toFixed(0)} | ${ratio(totals.noncached / newAgg.covered, offTotals.noncached / offAgg.covered)} |`);
lines.push(`| 每 finding | ${(totals.noncached / totals.findings).toFixed(0)} | ${(offTotals.noncached / offAgg.generated).toFixed(0)} | ${ratio(totals.noncached / totals.findings, offTotals.noncached / offAgg.generated)} |`);
lines.push("");
lines.push("## 机制与成本");
lines.push("");
lines.push("| 指标 | 值 |");
lines.push("|---|---:|");
lines.push(`| 总组数 / 均值每组样本 | ${totals.groups} / ${totals.groupsPerSample.toFixed(2)} |`);
lines.push(`| 文件 / hunk | ${totals.files} / ${totals.hunks} |`);
lines.push(`| candidate hunk | ${totals.candidate}（${pct(totals.candidate, totals.hunks)}） |`);
lines.push(`| no-issue hunk | ${totals.noIssue}（${pct(totals.noIssue, totals.hunks)}） |`);
lines.push(`| not-reached hunk | ${totals.notReached}（${pct(totals.notReached, totals.hunks)}） |`);
lines.push(`| 回执覆盖（candidate+no-issue） | **${pct(totals.candidate + totals.noIssue, totals.hunks)}** |`);
lines.push(`| tools / 文件 | ${totals.toolsPerFile.toFixed(2)} |`);
lines.push(`| findings / GT | ${totals.findings} / ${newAgg.gt} = ${(totals.findings / newAgg.gt).toFixed(2)} |`);
lines.push(`| 非缓存 token | ${totals.noncached.toLocaleString("en-US")} |`);
lines.push(`| 评审总耗时 | ${Math.round(totals.duration).toLocaleString("en-US")}s |`);
lines.push("");
lines.push("## 补漏（per-group repair）");
lines.push("");
lines.push("| 指标 | 值 |");
lines.push("|---|---:|");
lines.push(`| 请求 / hunk 送出 / 覆盖 | ${totals.repairRequests} / ${totals.repairHunksSent} / ${totals.repairHunksCovered} |`);
lines.push(`| no-issue / candidate | ${totals.repairNoIssue} / ${totals.repairCandidates} |`);
lines.push(`| accepted / rejected | ${totals.repairAccepted} / ${totals.repairRejected} |`);
lines.push("");
lines.push("## 逐样本");
lines.push("");
lines.push("| 实例 | 组数 | 文件 | hunk | cand | no-issue | not-reached | 回执覆盖 | 新 P/R/B | 旧 P/R/B | token | 秒 |");
lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---|---|---:|---:|");
for (const row of rows.sort((a, b) => b.groups - a.groups)) {
  const p = (x) => pct(x.matched, x.generated);
  const r = (x) => pct(x.covered, x.gt);
  const b = (x) => {
    const precision = x.generated ? x.matched / x.generated : 0;
    const recall = x.gt ? x.covered / x.gt : 0;
    return pct(precision + recall ? (2 * precision * recall) / (precision + recall) : 0, 1);
  };
  lines.push(
    `| ${row.id} | ${row.groups} | ${row.files} | ${row.hunks} | ${row.candidate} | ${row.noIssue} | ${row.notReached} | ${pct(row.candidate + row.noIssue, row.hunks)} | ${p(row.new)} / ${r(row.new)} / ${b(row.new)} | ${p(row.off)} / ${r(row.off)} / ${b(row.off)} | ${row.noncached.toLocaleString("en-US")} | ${Math.round(row.duration)} |`,
  );
}
lines.push("");
lines.push("> 单轮 judge，只作方向性参考；Stage 2 需 3 轮 + 成对 bootstrap。");

fs.mkdirSync(OUT_DIR, { recursive: true });
const report = { generatedAt: new Date().toISOString(), ids, totals, offTotals, new: newAgg, off: offAgg, byBucket, rows };
fs.writeFileSync(path.join(OUT_DIR, "stage1-report.json"), JSON.stringify(report, null, 2), "utf8");
fs.writeFileSync(path.join(OUT_DIR, "stage1-report.md"), lines.join("\n") + "\n", "utf8");
process.stdout.write(lines.join("\n") + "\n");
