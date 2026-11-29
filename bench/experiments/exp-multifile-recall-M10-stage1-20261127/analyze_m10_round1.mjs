#!/usr/bin/env node
/**
 * M-10 Stage 1（judge 第 1 轮先行报告）
 *
 * 对比：
 * - M-10：6–10 路由分组 + repair
 * - M-01：单轮 judge 基线
 *
 * 说明：本报告只用 judge round 1；M-01 基线仍为历史单轮。3 轮报告稍后覆盖。
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = "D:/Project/ReviewAgent-pi";
const RUN_ID = "exp-multifile-recall-M10-stage1-20261127";
const RUN_DIR = `D:/Project/bench/aacr-bench/evaluation/results/iterF91/reviewpi/${RUN_ID}`;
const M01_DIR = "D:/Project/bench/aacr-bench/evaluation/results/iterF91/reviewpi/m01-default-c5-20261123";
const M01_METRICS = path.join(M01_DIR, "metrics_claude_20261128_114107_round_1.json");
const BUCKETS = path.join(ROOT, "bench/experiments/2026-11-23-m01/all-91-buckets.json");
const OUT_DIR = path.join(ROOT, "bench/experiments/exp-multifile-recall-M10-stage1-20261127");

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : "—");
const pp = (n) => `${n >= 0 ? "+" : ""}${n.toFixed(1)}pp`;

function round1Metrics() {
  const files = fs
    .readdirSync(RUN_DIR)
    .filter((name) => /^metrics_claude_.*_round_1\.json$/.test(name))
    .map((name) => path.join(RUN_DIR, name))
    .sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs);
  if (files.length === 0) throw new Error(`no round_1 metrics under ${RUN_DIR}`);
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

function withRates(value) {
  const p = value.generated ? value.matched / value.generated : 0;
  const r = value.gt ? value.covered / value.gt : 0;
  return { ...value, precision: p, recall: r, balanced: p + r ? (2 * p * r) / (p + r) : 0 };
}

function aggregate(rows) {
  const acc = { samples: rows.length, gt: 0, covered: 0, generated: 0, matched: 0 };
  for (const row of rows) {
    acc.gt += row.gt;
    acc.covered += row.covered;
    acc.generated += row.generated;
    acc.matched += row.matched;
  }
  return withRates(acc);
}

function bucketOf(fileCount) {
  if (fileCount <= 5) return "1-5";
  if (fileCount <= 10) return "6-10";
  if (fileCount <= 20) return "11-20";
  return "21+";
}

const metricsPath = round1Metrics();
const metrics = readJson(metricsPath);
const m01 = readJson(M01_METRICS);
const bucketData = readJson(BUCKETS).fileCount;

const runRows = new Map((metrics.eval_res ?? []).map((row) => [row.instance_id, row]));
const m01Rows = new Map((m01.eval_res ?? []).map((row) => [row.instance_id, row]));
const ids = [...m01Rows.keys()];

const per = new Map();
const totals = {
  findings: 0,
  noncached: 0,
  cacheRead: 0,
  duration: 0,
  toolCalls: 0,
  repair: {
    requests: 0,
    hunksSent: 0,
    hunksCovered: 0,
    noIssue: 0,
    candidates: 0,
    accepted: 0,
    rejected: 0,
    skipped: 0,
    noncached: 0,
  },
};

for (const id of ids) {
  const row = runRows.get(id);
  if (row === undefined) throw new Error(`missing M-10 metrics row ${id}`);
  const result = readJson(path.join(RUN_DIR, `${id}.json`));
  const audit = readJson(result.audit_path);
  const usage = result.token_usage ?? {};
  const noncached = (Number(usage.input_tokens) || 0) + (Number(usage.output_tokens) || 0);
  const cacheRead = Number(usage.cache_read_input_tokens) || 0;
  const shards = Array.isArray(audit.shards) ? audit.shards : [];
  const grouped = shards.length > 1;
  const repair = audit.coverageRepair ?? null;
  const repairUsage = repair?.usage ?? {};
  if (repair?.enabled === true) {
    totals.repair.requests += Number(repair.requests) || 0;
    totals.repair.hunksSent += Number(repair.hunksSent) || 0;
    totals.repair.hunksCovered += Number(repair.hunksCovered) || 0;
    totals.repair.noIssue += Number(repair.noIssue) || 0;
    totals.repair.candidates += Number(repair.candidates) || 0;
    totals.repair.accepted += Number(repair.acceptedFindings) || 0;
    totals.repair.rejected += Number(repair.rejectedCandidates) || 0;
    totals.repair.skipped += Number(repair.skippedByBudget) || 0;
    totals.repair.noncached +=
      (Number(repairUsage.inputTokens) || 0) + (Number(repairUsage.outputTokens) || 0);
  }
  const toolCalls = (audit.toolCallLog ?? []).length;
  per.set(id, {
    bucket: bucketOf(bucketData[id] ?? 0),
    files: bucketData[id] ?? 0,
    quality: countsOf(row),
    baselineQuality: countsOf(m01Rows.get(id)),
    grouped,
    groups: grouped ? shards.length : 1,
    findings: (audit.findings ?? []).length,
    noncached,
    cacheRead,
    duration: result.duration_seconds ?? 0,
    toolCalls,
    repair,
  });
  totals.findings += (audit.findings ?? []).length;
  totals.noncached += noncached;
  totals.cacheRead += cacheRead;
  totals.duration += result.duration_seconds ?? 0;
  totals.toolCalls += toolCalls;
}

const runAgg = aggregate(ids.map((id) => per.get(id).quality));
const offAgg = aggregate(ids.map((id) => per.get(id).baselineQuality));
const deltaP = runAgg.precision - offAgg.precision;
const deltaR = runAgg.recall - offAgg.recall;
const deltaB = runAgg.balanced - offAgg.balanced;

const bucketNames = ["1-5", "6-10", "11-20", "21+"];
const bucketRows = bucketNames.map((bucket) => {
  const subset = ids.filter((id) => per.get(id).bucket === bucket);
  const q = (key) => aggregate(subset.map((id) => per.get(id)[key]));
  const grouped = subset.filter((id) => per.get(id).grouped).length;
  const avgGroups =
    subset.length > 0
      ? subset.reduce((sum, id) => sum + per.get(id).groups, 0) / subset.length
      : 0;
  return { bucket, samples: subset.length, grouped, avgGroups, run: q("quality"), off: q("baselineQuality") };
});

const routingIssues = [];
for (const row of bucketRows) {
  if (row.bucket === "6-10" && row.grouped !== row.samples) {
    routingIssues.push(`6–10 只有 ${row.grouped}/${row.samples} 条分组`);
  }
  if (row.bucket !== "6-10" && row.grouped > 0) {
    routingIssues.push(`${row.bucket} 有 ${row.grouped} 条被分组`);
  }
}

const gates = [
  { name: "B ≥ 29.5", value: pct(runAgg.balanced * 100, 100), pass: runAgg.balanced >= 0.295 },
  { name: "P ≥ 36", value: pct(runAgg.precision * 100, 100), pass: runAgg.precision >= 0.36 },
  { name: "6–10 档 B ≥ 35", value: pct(bucketRows.find((b) => b.bucket === "6-10").run.balanced * 100, 100), pass: bucketRows.find((b) => b.bucket === "6-10").run.balanced >= 0.35 },
  {
    name: "1–5 档 B 在 baseline ±1pp",
    value: pp((bucketRows.find((b) => b.bucket === "1-5").run.balanced - bucketRows.find((b) => b.bucket === "1-5").off.balanced) * 100),
    pass: Math.abs(bucketRows.find((b) => b.bucket === "1-5").run.balanced - bucketRows.find((b) => b.bucket === "1-5").off.balanced) <= 0.01,
  },
  {
    name: "11–20 档 B 在 baseline ±1pp",
    value: pp((bucketRows.find((b) => b.bucket === "11-20").run.balanced - bucketRows.find((b) => b.bucket === "11-20").off.balanced) * 100),
    pass: Math.abs(bucketRows.find((b) => b.bucket === "11-20").run.balanced - bucketRows.find((b) => b.bucket === "11-20").off.balanced) <= 0.01,
  },
];
const overall = gates.every((gate) => gate.pass);

const lines = [];
lines.push("# M-10 Stage 1 先行报告（judge 第 1 轮）");
lines.push("");
lines.push(`- 源 run：\`${RUN_ID}\``);
lines.push(`- metrics：\`${metricsPath}\``);
lines.push("- 口径：M-10 judge round 1；M-01 为同日重评 round 1（同一 judge 模型 / 并发）。两臂均为单轮。");
lines.push("- 配置：1–5 / 11–20 / 21+ baseline；6–10 semantic group + perFileEnumeration；repair on。");
lines.push("");
lines.push("## 总表");
lines.push("");
lines.push("| 运行 | P | R | B | 覆盖 GT | 生成 | 命中 | findings |");
lines.push("|---|---:|---:|---:|---:|---:|---:|---:|");
lines.push(`| **M-10** | ${pct(runAgg.matched, runAgg.generated)} | ${pct(runAgg.covered, runAgg.gt)} | **${pct(2 * runAgg.matched * runAgg.covered, runAgg.generated * runAgg.covered + runAgg.matched * runAgg.gt)}** | ${runAgg.covered}/${runAgg.gt} | ${runAgg.generated} | ${runAgg.matched} | ${totals.findings} |`);
lines.push(`| M-01（同日 round 1） | ${pct(offAgg.matched, offAgg.generated)} | ${pct(offAgg.covered, offAgg.gt)} | **${pct(2 * offAgg.matched * offAgg.covered, offAgg.generated * offAgg.covered + offAgg.matched * offAgg.gt)}** | ${offAgg.covered}/${offAgg.gt} | ${offAgg.generated} | ${offAgg.matched} | — |`);
lines.push("");
lines.push(`- ΔP ${pp(deltaP * 100)}、ΔR ${pp(deltaR * 100)}、ΔB **${pp(deltaB * 100)}**。`);
lines.push("");
lines.push("## 分档");
lines.push("");
lines.push("| 档位 | 样本 | 分组 | 平均组数 | M-10 P/R/B | M-01 P/R/B | ΔB |");
lines.push("|---|---:|---:|---:|---|---|---:|");
for (const row of bucketRows) {
  lines.push(`| ${row.bucket} | ${row.samples} | ${row.grouped} | ${row.avgGroups.toFixed(2)} | ${pct(row.run.matched, row.run.generated)} / ${pct(row.run.covered, row.run.gt)} / ${(row.run.balanced * 100).toFixed(1)}% | ${pct(row.off.matched, row.off.generated)} / ${pct(row.off.covered, row.off.gt)} / ${(row.off.balanced * 100).toFixed(1)}% | ${pp((row.run.balanced - row.off.balanced) * 100)} |`);
}
lines.push("");
lines.push("## 路由检查");
lines.push("");
if (routingIssues.length === 0) {
  lines.push("- 6–10 全部命中分组；1–5 / 11–20 / 21+ 全部未分组。");
} else {
  for (const issue of routingIssues) lines.push(`- ⚠️ ${issue}`);
}
lines.push("");
lines.push("## 成本");
lines.push("");
lines.push("| 指标 | M-10 |");
lines.push("|---|---:|");
lines.push(`| 非缓存 token | ${totals.noncached.toLocaleString("en-US")} |`);
lines.push(`| 总 token | ${(totals.noncached + totals.cacheRead).toLocaleString("en-US")} |`);
lines.push(`| 耗时求和 | ${totals.duration.toFixed(0)}s |`);
lines.push(`| 工具调用 | ${totals.toolCalls.toLocaleString("en-US")} |`);
lines.push(`| repair 请求 | ${totals.repair.requests} |`);
lines.push(`| repair 接受 findings | ${totals.repair.accepted} |`);
lines.push(`| repair no-issue | ${totals.repair.noIssue} |`);
lines.push(`| repair 非缓存 token | ${totals.repair.noncached.toLocaleString("en-US")} |`);
lines.push("");
lines.push("## 预注册门禁（先行）");
lines.push("");
lines.push("| 门禁 | 实测 | 结果 |");
lines.push("|---|---|---|");
for (const gate of gates) lines.push(`| ${gate.name} | ${gate.value} | ${gate.pass ? "PASS" : "FAIL"} |`);
lines.push("");
lines.push(`**先行判定：${overall ? "PASS（待 3 轮确认）" : "No-Go（待 3 轮确认）"}**`);
lines.push("");
lines.push("> 本报告只含 judge 第 1 轮；M-01 为同日 round 1 重评。3 轮平均因 harness 的 asyncio.Semaphore 跨事件循环 bug 暂未完成。");

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(
  path.join(OUT_DIR, "m10-round1-report.json"),
  JSON.stringify({ generatedAt: new Date().toISOString(), metricsPath, runAgg, offAgg, deltaP, deltaR, deltaB, totals, bucketRows, routingIssues, gates, overall, per: Object.fromEntries([...per].map(([id, value]) => [id, { ...value, repair: value.repair?.enabled === true }])) }, null, 2),
  "utf8",
);
fs.writeFileSync(path.join(OUT_DIR, "m10-round1-report.md"), lines.join("\n") + "\n", "utf8");
process.stdout.write(lines.join("\n") + "\n");
