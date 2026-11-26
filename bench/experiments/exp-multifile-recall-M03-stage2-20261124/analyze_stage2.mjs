#!/usr/bin/env node
/**
 * M-03 Stage 2：34 条固定子集，group-only vs M-01 off。
 *
 * - 两边都用 3 轮 judge（off 复用 M-01 review 结果、独立 3 轮重评）；
 * - 指标按实例跨轮平均后累加；ΔB 用成对 bootstrap；
 * - 机制取 group-only 的审计：组数、candidate/not-reached、tools/文件、token、墙钟。
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = "D:/Project/ReviewAgent-pi";
const BASE = "D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile34/reviewpi";
const ON_DIR = path.join(BASE, "exp-multifile-recall-M03-stage2-20261124");
const OFF_DIR = path.join(BASE, "exp-multifile-recall-M03-stage2-off-20261124");
const SUBSET = path.join(ROOT, "bench/aacr-bench-v2/configs/iterF91-multifile34.jsonl");
const MANIFEST = path.join(
  ROOT,
  "bench/experiments/exp-multifile-recall-M05-stage0-20261124/subset-manifest.json",
);
const OUT_DIR = path.join(ROOT, "bench/experiments/exp-multifile-recall-M03-stage2-20261124");
const OCR_34 = { noncached: 17_917_129, total: 133_376_201, duration: 11_681 };

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : "—");
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const ratio = (a, b) => (b ? `${(a / b).toFixed(2)}x` : "—");

function loadMetrics(dir) {
  const files = fs.readdirSync(dir).filter((name) => name.endsWith(".json"));
  const rounds = files
    .filter((name) => /^metrics_claude_.*_round_\d+\.json$/.test(name))
    .map((name) => path.join(dir, name))
    .sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs)
    .map(readJson)
    // 断点续跑时旧 round 文件会留在目录里；只取最近一轮 3 次评测。
    .slice(-3);
  if (rounds.length > 0) {
    const averagePath = path.join(dir, "metrics_claude_average.json");
    const summary = fs.existsSync(averagePath) ? readJson(averagePath) : rounds[rounds.length - 1];
    return { rounds, summary };
  }
  const latest = files
    .filter((name) => /^metrics_claude_.*\.json$/.test(name) && !name.includes("average"))
    .map((name) => path.join(dir, name))
    .sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs);
  if (latest.length === 0) throw new Error(`no metrics under ${dir}`);
  const one = readJson(latest[latest.length - 1]);
  return { rounds: [one], summary: one };
}

function countsOf(row) {
  return {
    gt: (row.comments || []).filter((c) => c.note).length,
    covered: (row.comments || []).filter((c) => c.note && c.file_semantic_match).length,
    generated: (row.generated_comments || []).length,
    matched: (row.generated_comments || []).filter((c) => c.hit_new_gt).length,
  };
}

function averageRows(metrics, ids) {
  const byRound = metrics.rounds.map((round) => new Map((round.eval_res || []).map((row) => [row.instance_id, countsOf(row)])));
  const out = new Map();
  for (const id of ids) {
    const values = byRound.map((map) => map.get(id)).filter((value) => value !== undefined);
    if (values.length === 0) throw new Error(`missing eval_res ${id}`);
    out.set(id, {
      gt: mean(values.map((v) => v.gt)),
      covered: mean(values.map((v) => v.covered)),
      generated: mean(values.map((v) => v.generated)),
      matched: mean(values.map((v) => v.matched)),
      rounds: values.length,
    });
  }
  return out;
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

function bootstrapDelta(onRows, offRows, ids, iterations = 5000) {
  let seed = 0x9e3779b9;
  const rand = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return ((seed >>> 0) % 1_000_000) / 1_000_000;
  };
  const score = (acc) => {
    const p = acc.generated ? acc.matched / acc.generated : 0;
    const r = acc.gt ? acc.covered / acc.gt : 0;
    return p + r ? (2 * p * r) / (p + r) : 0;
  };
  const deltas = [];
  for (let iter = 0; iter < iterations; iter += 1) {
    const onAcc = { gt: 0, covered: 0, generated: 0, matched: 0 };
    const offAcc = { gt: 0, covered: 0, generated: 0, matched: 0 };
    for (let i = 0; i < ids.length; i += 1) {
      const id = ids[Math.floor(rand() * ids.length)];
      const on = onRows.get(id);
      const off = offRows.get(id);
      onAcc.gt += on.gt; onAcc.covered += on.covered; onAcc.generated += on.generated; onAcc.matched += on.matched;
      offAcc.gt += off.gt; offAcc.covered += off.covered; offAcc.generated += off.generated; offAcc.matched += off.matched;
    }
    deltas.push(score(onAcc) - score(offAcc));
  }
  deltas.sort((a, b) => a - b);
  const q = (p) => {
    const index = (deltas.length - 1) * p;
    const lo = Math.floor(index);
    const hi = Math.ceil(index);
    return lo === hi ? deltas[lo] : deltas[lo] + (deltas[hi] - deltas[lo]) * (index - lo);
  };
  return { iterations, ci95: [q(0.025), q(0.975)], mean: mean(deltas) };
}

const subset = fs.readFileSync(SUBSET, "utf8").trim().split(/\r?\n/).map((line) => JSON.parse(line));
const ids = subset.map((line) => line.instance_id);
const manifest = readJson(MANIFEST);
const bucketById = new Map(manifest.instances.map((row) => [row.instance_id, row.bucket]));

const onMetrics = loadMetrics(ON_DIR);
const offMetrics = loadMetrics(OFF_DIR);
const onRows = averageRows(onMetrics, ids);
const offRows = averageRows(offMetrics, ids);

const rows = [];
let onNoncached = 0;
let onCache = 0;
let onDuration = 0;
let offNoncached = 0;
let offCache = 0;
let offDuration = 0;
let onToolCalls = 0;
let onFiles = 0;
let onHunks = 0;
let onCandidate = 0;
let onNoIssue = 0;
let onNotReached = 0;
for (const id of ids) {
  const result = readJson(path.join(ON_DIR, `${id}.json`));
  const audit = readJson(result.audit_path);
  const coverage = audit.coverage || {};
  const counts = coverage.counts || {};
  const usage = result.token_usage || {};
  const input = Number(usage.input_tokens ?? usage.inputTokens ?? 0);
  const output = Number(usage.output_tokens ?? usage.outputTokens ?? 0);
  const cacheRead = Number(usage.cache_read_input_tokens ?? 0);
  const files = (coverage.files || []).length;
  const hunks = counts.hunks ?? 0;
  onNoncached += input + output;
  onCache += cacheRead;
  onDuration += result.duration_seconds ?? 0;
  onToolCalls += audit.toolCalls ?? 0;
  onFiles += files;
  onHunks += hunks;
  onCandidate += counts.candidate ?? 0;
  onNoIssue += counts.noIssue ?? 0;
  onNotReached += counts.notReached ?? 0;

  const offResult = readJson(path.join(OFF_DIR, `${id}.json`));
  const offUsage = offResult.token_usage || {};
  offNoncached += Number(offUsage.input_tokens ?? 0) + Number(offUsage.output_tokens ?? 0);
  offCache += Number(offUsage.cache_read_input_tokens ?? 0);
  offDuration += offResult.duration_seconds ?? 0;

  rows.push({
    id,
    bucket: bucketById.get(id),
    groups: Array.isArray(audit.shards) ? audit.shards.length : 1,
    files,
    hunks,
    candidate: counts.candidate ?? 0,
    noIssue: counts.noIssue ?? 0,
    notReached: counts.notReached ?? 0,
    toolCalls: audit.toolCalls ?? 0,
    findings: (audit.findings || []).length,
    noncached: input + output,
    duration: result.duration_seconds ?? 0,
    on: onRows.get(id),
    off: offRows.get(id),
  });
}

const onAgg = aggregate([...onRows.values()]);
const offAgg = aggregate([...offRows.values()]);
const delta = bootstrapDelta(onRows, offRows, ids);
const byBucket = ["6-10", "11-20", "21+"].map((bucket) => {
  const bucketRows = rows.filter((row) => row.bucket === bucket);
  return {
    bucket,
    samples: bucketRows.length,
    on: aggregate(bucketRows.map((row) => row.on)),
    off: aggregate(bucketRows.map((row) => row.off)),
  };
});

const totals = {
  groups: rows.reduce((n, row) => n + row.groups, 0),
  groupsPerSample: mean(rows.map((row) => row.groups)),
  files: onFiles,
  hunks: onHunks,
  candidate: onCandidate,
  noIssue: onNoIssue,
  notReached: onNotReached,
  receiptRate: onHunks ? (onCandidate + onNoIssue) / onHunks : 0,
  toolsPerFile: onFiles ? onToolCalls / onFiles : 0,
  findings: rows.reduce((n, row) => n + row.findings, 0),
  noncached: onNoncached,
  cacheRead: onCache,
  totalToken: onNoncached + onCache,
  duration: onDuration,
};
const offTotals = {
  noncached: offNoncached,
  cacheRead: offCache,
  totalToken: offNoncached + offCache,
  duration: offDuration,
};

const report = {
  generatedAt: new Date().toISOString(),
  inputs: { onDir: ON_DIR, offDir: OFF_DIR, subset: SUBSET, onRounds: onMetrics.rounds.length, offRounds: offMetrics.rounds.length },
  on: onAgg,
  off: offAgg,
  delta,
  byBucket,
  totals,
  offTotals,
  ocr34: OCR_34,
  rows,
};

const lines = [];
lines.push("# M-03 Stage 2：34 条 group-only vs off");
lines.push("");
lines.push(`- 新：${ON_DIR}`);
lines.push(`- 旧：${OFF_DIR}`);
lines.push(`- judge 轮数：on ${onMetrics.rounds.length} / off ${offMetrics.rounds.length}`);
lines.push("");
lines.push("## 质量");
lines.push("");
lines.push("| 运行 | P | R | B | 覆盖 GT | 生成 | 命中 |");
lines.push("|---|---:|---:|---:|---:|---:|---:|");
lines.push(
  `| group-only | ${pct(onAgg.matched, onAgg.generated)} | ${pct(onAgg.covered, onAgg.gt)} | **${pct(onAgg.balanced, 1)}** | ${onAgg.covered.toFixed(1)} | ${onAgg.generated.toFixed(1)} | ${onAgg.matched.toFixed(1)} |`,
);
lines.push(
  `| M-01 off | ${pct(offAgg.matched, offAgg.generated)} | ${pct(offAgg.covered, offAgg.gt)} | **${pct(offAgg.balanced, 1)}** | ${offAgg.covered.toFixed(1)} | ${offAgg.generated.toFixed(1)} | ${offAgg.matched.toFixed(1)} |`,
);
lines.push("");
lines.push(
  `- ΔB = **${((onAgg.balanced - offAgg.balanced) * 100).toFixed(1)}pp**；成对 bootstrap 95% CI ${(delta.ci95[0] * 100).toFixed(1)} ~ ${(delta.ci95[1] * 100).toFixed(1)}pp（${delta.iterations} 次）`,
);
lines.push(`- ΔR = ${((onAgg.recall - offAgg.recall) * 100).toFixed(1)}pp；ΔP = ${((onAgg.precision - offAgg.precision) * 100).toFixed(1)}pp`);
lines.push("");
lines.push("## 分档");
lines.push("");
lines.push("| 档位 | 样本 | 新 P/R/B | 旧 P/R/B | ΔB |");
lines.push("|---|---:|---|---|---:|");
for (const entry of byBucket) {
  const fmt = (a) => `${pct(a.matched, a.generated)} / ${pct(a.covered, a.gt)} / ${pct(a.balanced, 1)}`;
  lines.push(
    `| ${entry.bucket} | ${entry.samples} | ${fmt(entry.on)} | ${fmt(entry.off)} | ${((entry.on.balanced - entry.off.balanced) * 100).toFixed(1)}pp |`,
  );
}
lines.push("");
lines.push("## 机制与成本");
lines.push("");
lines.push("| 指标 | group-only | M-01 off | 倍数/备注 |");
lines.push("|---|---:|---:|---|");
lines.push(`| 组数 / 均值每组样本 | ${totals.groups} / ${totals.groupsPerSample.toFixed(2)} | 34 / 1.00 | — |`);
lines.push(`| candidate hunk | ${pct(totals.candidate, totals.hunks)} | — | no-issue 预期 0（repair off） |`);
lines.push(`| not-reached hunk | ${pct(totals.notReached, totals.hunks)} | — | — |`);
lines.push(`| 回执覆盖（candidate） | ${pct(totals.candidate, totals.hunks)} | — | 不含 no-issue |`);
lines.push(`| tools / 文件 | ${totals.toolsPerFile.toFixed(2)} | — | — |`);
lines.push(`| findings / GT | ${totals.findings} / ${onAgg.gt.toFixed(0)} | — | — |`);
lines.push(`| 非缓存 token | ${totals.noncached.toLocaleString("en-US")} | ${offTotals.noncached.toLocaleString("en-US")} | ${ratio(totals.noncached, offTotals.noncached)} |`);
lines.push(`| 总 token（含缓存） | ${totals.totalToken.toLocaleString("en-US")} | ${offTotals.totalToken.toLocaleString("en-US")} | ${ratio(totals.totalToken, offTotals.totalToken)} |`);
lines.push(`| 耗时求和 | ${Math.round(totals.duration).toLocaleString("en-US")}s | ${Math.round(offTotals.duration).toLocaleString("en-US")}s | ${ratio(totals.duration, offTotals.duration)} |`);
lines.push("");
lines.push("## 与 OCR（34 条子集）");
lines.push("");
lines.push("| 运行 | 非缓存 token | 含缓存总 token | 耗时求和 |");
lines.push("|---|---:|---:|---:|");
lines.push(`| group-only | ${totals.noncached.toLocaleString("en-US")} | ${totals.totalToken.toLocaleString("en-US")} | ${Math.round(totals.duration).toLocaleString("en-US")}s |`);
lines.push(`| OCR | ${OCR_34.noncached.toLocaleString("en-US")} | ${OCR_34.total.toLocaleString("en-US")} | ${OCR_34.duration.toLocaleString("en-US")}s |`);
lines.push(
  `| 比例 | ${ratio(totals.noncached, OCR_34.noncached)} | ${ratio(totals.totalToken, OCR_34.total)} | ${ratio(totals.duration, OCR_34.duration)} |`,
);
lines.push("");
lines.push("## 逐样本");
lines.push("");
lines.push("| 实例 | 档位 | 组数 | 新 P/R/B | 旧 P/R/B | ΔB | token | 秒 |");
lines.push("|---|---|---:|---|---|---:|---:|---:|");
for (const row of rows.sort((a, b) => b.groups - a.groups)) {
  const p = (x) => pct(x.matched, x.generated);
  const r = (x) => pct(x.covered, x.gt);
  const b = (x) => pct(x.balanced, 1);
  lines.push(
    `| ${row.id} | ${row.bucket} | ${row.groups} | ${p(row.on)} / ${r(row.on)} / ${b(row.on)} | ${p(row.off)} / ${r(row.off)} / ${b(row.off)} | ${((row.on.balanced - row.off.balanced) * 100).toFixed(1)}pp | ${row.noncached.toLocaleString("en-US")} | ${Math.round(row.duration)} |`,
  );
}

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, "stage2-report.json"), JSON.stringify(report, null, 2), "utf8");
fs.writeFileSync(path.join(OUT_DIR, "stage2-report.md"), lines.join("\n") + "\n", "utf8");
process.stdout.write(lines.join("\n") + "\n");
