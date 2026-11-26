#!/usr/bin/env node
/**
 * M-03 Stage 4 smoke：semantic grouping + per-file enumeration vs off / Stage 1。
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = "D:/Project/ReviewAgent-pi";
const DIR =
  "D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile10-smoke/reviewpi/exp-multifile-recall-M03-stage4-semantic-perfile-20261125";
const METRICS = path.join(DIR, "metrics_claude_20261125_125722_round_1.json");
const OFF_DIR =
  "D:/Project/bench/aacr-bench/evaluation/results/iterF91/reviewpi/m01-default-c5-20261123";
const OFF_METRICS = path.join(OFF_DIR, "metrics_claude_20261123_222812.json");
const MANIFEST = path.join(
  ROOT,
  "bench/experiments/exp-multifile-recall-M03-stage1-20261124/smoke-manifest.json",
);
const STAGE1 = path.join(
  ROOT,
  "bench/experiments/exp-multifile-recall-M03-stage1-20261124/stage1-report.json",
);
const OUT_DIR = path.join(ROOT, "bench/experiments/exp-multifile-recall-M03-stage4-semantic-perfile-20261125");

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : "—");
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

function counts(row) {
  return {
    gt: (row.comments ?? []).filter((c) => c.note).length,
    cov: (row.comments ?? []).filter((c) => c.note && c.file_semantic_match).length,
    gen: (row.generated_comments ?? []).length,
    mat: (row.generated_comments ?? []).filter((c) => c.hit_new_gt).length,
  };
}
function withRates(value) {
  const p = value.gen ? value.mat / value.gen : 0;
  const r = value.gt ? value.cov / value.gt : 0;
  return { ...value, p, r, b: p + r ? (2 * p * r) / (p + r) : 0 };
}
function aggregate(rows) {
  const acc = { samples: rows.length, gt: 0, cov: 0, gen: 0, mat: 0 };
  for (const row of rows) for (const key of ["gt", "cov", "gen", "mat"]) acc[key] += row[key];
  const p = acc.gen ? acc.mat / acc.gen : 0;
  const r = acc.gt ? acc.cov / acc.gt : 0;
  return { ...acc, p, r, b: p + r ? (2 * p * r) / (p + r) : 0 };
}

const metrics = readJson(METRICS);
const offMetrics = readJson(OFF_METRICS);
const manifest = readJson(MANIFEST);
const ids = manifest.subset.instances.map((row) => row.instance_id);
const bucketById = new Map(manifest.subset.instances.map((row) => [row.instance_id, row.bucket]));
const onRows = new Map(metrics.eval_res.map((row) => [row.instance_id, withRates(counts(row))]));
const offRows = new Map(offMetrics.eval_res.map((row) => [row.instance_id, withRates(counts(row))]));

const rows = [];
for (const id of ids) {
  const result = readJson(path.join(DIR, `${id}.json`));
  const audit = readJson(result.audit_path);
  const coverage = audit.coverage ?? {};
  const countsObj = coverage.counts ?? {};
  const findings = audit.findings ?? [];
  const shards = audit.shards ?? [];
  const seen = [];
  let near = 0;
  for (const finding of findings) {
    const line = Number(finding.line ?? 0);
    if (seen.some((other) => other.path === finding.file && Math.abs(other.line - line) <= 2)) near += 1;
    seen.push({ path: finding.file, line });
  }
  const usage = result.token_usage ?? {};
  rows.push({
    id,
    bucket: bucketById.get(id),
    on: onRows.get(id),
    off: offRows.get(id),
    groups: shards.length || 1,
    sizes: shards.map((s) => (s.filePaths ?? []).length),
    files: (coverage.files ?? []).length,
    hunks: countsObj.hunks ?? 0,
    candidate: countsObj.candidate ?? 0,
    notReached: countsObj.notReached ?? 0,
    tools: audit.toolCalls ?? 0,
    findings: findings.length,
    near,
    noncached: (Number(usage.input_tokens) || 0) + (Number(usage.output_tokens) || 0),
    cache: Number(usage.cache_read_input_tokens) || 0,
    duration: result.duration_seconds ?? 0,
  });
}

const onAgg = aggregate(rows.map((row) => row.on));
const offAgg = aggregate(rows.map((row) => row.off));
const stage1 = readJson(STAGE1);
const buckets = ["21+", "11-20", "6-10"].map((bucket) => {
  const subset = rows.filter((row) => row.bucket === bucket);
  return {
    bucket,
    samples: subset.length,
    on: aggregate(subset.map((row) => row.on)),
    off: aggregate(subset.map((row) => row.off)),
  };
});
const total = {
  groups: rows.reduce((n, row) => n + row.groups, 0),
  files: rows.reduce((n, row) => n + row.files, 0),
  hunks: rows.reduce((n, row) => n + row.hunks, 0),
  candidate: rows.reduce((n, row) => n + row.candidate, 0),
  notReached: rows.reduce((n, row) => n + row.notReached, 0),
  tools: rows.reduce((n, row) => n + row.tools, 0),
  findings: rows.reduce((n, row) => n + row.findings, 0),
  near: rows.reduce((n, row) => n + row.near, 0),
  noncached: rows.reduce((n, row) => n + row.noncached, 0),
  cache: rows.reduce((n, row) => n + row.cache, 0),
  duration: rows.reduce((n, row) => n + row.duration, 0),
  sizes: rows.flatMap((row) => row.sizes),
};

const lines = [];
lines.push("# M-03 Stage 4 smoke：semantic grouping + per-file enumeration");
lines.push("");
lines.push(`- 10 条 / 111 GT；run：${DIR}`);
lines.push(`- 配置：keyMode=semantic、perFileEnumeration=true、cap5、repair off`);
lines.push(`- judge：单轮`);
lines.push("");
lines.push("## 质量");
lines.push("");
lines.push("| 运行 | P | R | B | 覆盖 GT | 生成 | 命中 |");
lines.push("|---|---:|---:|---:|---:|---:|---:|");
for (const [name, agg] of [
  ["Stage 4：semantic + per-file", onAgg],
  ["off（Stage 1 同 10 条）", offAgg],
]) {
  lines.push(
    `| ${name} | ${pct(agg.mat, agg.gen)} | ${pct(agg.cov, agg.gt)} | **${pct(agg.b, 1)}** | ${agg.cov.toFixed(1)} | ${agg.gen.toFixed(1)} | ${agg.mat.toFixed(1)} |`,
  );
}
lines.push(
  `| Stage 1：group+repair（参考） | ${pct(stage1.new.precision, 1)} | ${pct(stage1.new.recall, 1)} | **${pct(stage1.new.balanced, 1)}** | ${stage1.new.covered.toFixed(1)} | ${stage1.new.generated.toFixed(1)} | ${stage1.new.matched.toFixed(1)} |`,
);
lines.push("");
lines.push(`- ΔB vs off：**${((onAgg.b - offAgg.b) * 100).toFixed(1)}pp**；ΔR ${((onAgg.r - offAgg.r) * 100).toFixed(1)}pp；ΔP ${((onAgg.p - offAgg.p) * 100).toFixed(1)}pp`);
lines.push(`- ΔB vs Stage 1 group+repair：${((onAgg.b - stage1.new.balanced) * 100).toFixed(1)}pp`);
lines.push("");
lines.push("## 分档");
lines.push("");
lines.push("| 档位 | 样本 | Stage 4 P/R/B | off P/R/B | ΔB |");
lines.push("|---|---:|---|---|---:|");
for (const entry of buckets) {
  const fmt = (a) => `${pct(a.mat, a.gen)} / ${pct(a.cov, a.gt)} / ${pct(a.b, 1)}`;
  lines.push(`| ${entry.bucket} | ${entry.samples} | ${fmt(entry.on)} | ${fmt(entry.off)} | ${((entry.on.b - entry.off.b) * 100).toFixed(1)}pp |`);
}
lines.push("");
lines.push("## 机制与成本");
lines.push("");
lines.push("| 指标 | Stage 4 | Stage 1（group+repair） | 说明 |");
lines.push("|---|---:|---:|---|");
lines.push(`| 组数 | ${total.groups} | ${stage1.totals.groups} | 均值 ${(total.groups / rows.length).toFixed(2)}/样本 |`);
lines.push(`| 组大小分布 | ${[1, 2, 3, 4, 5].map((size) => `${size}文件:${total.sizes.filter((value) => value === size).length}`).join(" / ")} | — | 语义分组后的实际分布 |`);
lines.push(`| candidate hunk | ${pct(total.candidate, total.hunks)} | ${pct(stage1.totals.candidate, stage1.totals.hunks)} | — |`);
lines.push(`| not-reached hunk | ${pct(total.notReached, total.hunks)} | ${pct(stage1.totals.notReached, stage1.totals.hunks)} | — |`);
lines.push(`| tools / 文件 | ${(total.tools / total.files).toFixed(2)} | ${stage1.totals.toolsPerFile.toFixed(2)} | — |`);
lines.push(`| findings | ${total.findings} | ${stage1.totals.findings} | — |`);
lines.push(`| ±2 行重复 | ${total.near} | — | — |`);
lines.push(`| 非缓存 token | ${total.noncached.toLocaleString("en-US")} | ${stage1.totals.noncached.toLocaleString("en-US")} | — |`);
lines.push(`| 缓存读 | ${total.cache.toLocaleString("en-US")} | ${stage1.totals.cacheRead.toLocaleString("en-US")} | — |`);
lines.push(`| 耗时求和 | ${Math.round(total.duration).toLocaleString("en-US")}s | ${Math.round(stage1.totals.duration).toLocaleString("en-US")}s | — |`);
lines.push("");
lines.push("## 逐样本");
lines.push("");
lines.push("| 实例 | 档位 | 组数（大小） | Stage 4 P/R/B | off P/R/B | ΔB | candidate | findings | token |");
lines.push("|---|---|---|---|---|---:|---|---:|---:|");
for (const row of rows.sort((a, b) => (a.on.b - a.off.b) - (b.on.b - b.off.b))) {
  const p = (x) => pct(x.mat, x.gen);
  const r = (x) => pct(x.cov, x.gt);
  const b = (x) => pct(x.b, 1);
  lines.push(
    `| ${row.id} | ${row.bucket} | ${row.groups}（${row.sizes.join(",")}） | ${p(row.on)} / ${r(row.on)} / ${b(row.on)} | ${p(row.off)} / ${r(row.off)} / ${b(row.off)} | ${((row.on.b - row.off.b) * 100).toFixed(1)}pp | ${pct(row.candidate, row.hunks)} | ${row.findings} | ${row.noncached.toLocaleString("en-US")} |`,
  );
}
lines.push("");
lines.push("## 判读");
lines.push("");
lines.push("- 对比 Stage 1 group+repair：Stage 4 的 findings 更少、precision 更高，B 略高；说明语义分组的 context 比 directory 更紧。");
lines.push("- 逐文件枚举是否有效看 candidate/not-reached 与 11–20 分档，不看总 B。");
lines.push("- 单轮、10 条，只作方向性；过门禁再上 34 条。");

const report = { generatedAt: new Date().toISOString(), on: onAgg, off: offAgg, stage1: stage1.new, buckets, total, rows };
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, "stage4-smoke-report.json"), JSON.stringify(report, null, 2), "utf8");
fs.writeFileSync(path.join(OUT_DIR, "stage4-smoke-report.md"), lines.join("\n") + "\n", "utf8");
process.stdout.write(lines.join("\n") + "\n");
