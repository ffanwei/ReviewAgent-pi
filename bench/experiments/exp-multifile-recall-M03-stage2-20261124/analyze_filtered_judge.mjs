#!/usr/bin/env node
/**
 * 读取两个过滤 arm 的真实 judge 结果，与离线扫描预测、off 基线对比。
 * 每个 arm 用 1 轮 judge（过滤后重评确认，不替代 3 轮正式口径）。
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = "D:/Project/ReviewAgent-pi";
const BASE = "D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile34/reviewpi";
const OUT_DIR = path.join(ROOT, "bench/experiments/exp-multifile-recall-M03-stage2-20261124");
const MANIFEST = path.join(
  ROOT,
  "bench/experiments/exp-multifile-recall-M05-stage0-20261124/subset-manifest.json",
);
const OFF = { precision: 0.461, recall: 0.215, balanced: 0.293 };
const ARMS = [
  {
    dir: "exp-multifile-recall-M03-stage2-filt-window2sev-20261124",
    name: "dedupe:window2+sevScore",
  },
  { dir: "exp-multifile-recall-M03-stage2-filt-line-20261124", name: "dedupe:line" },
];

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const pct = (n) => `${(n * 100).toFixed(1)}%`;

function latestMetrics(dir) {
  const files = fs
    .readdirSync(dir)
    .filter((name) => /^metrics_claude_.*\.json$/.test(name))
    .filter((name) => !name.includes("average") && !name.includes("_round_"))
    .map((name) => path.join(dir, name))
    .sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs);
  if (files.length === 0) throw new Error(`no metrics in ${dir}`);
  return readJson(files[files.length - 1]);
}

function totalsOf(metrics) {
  const acc = { gt: 0, covered: 0, generated: 0, matched: 0 };
  for (const row of metrics.eval_res ?? []) {
    acc.gt += (row.comments ?? []).length;
    acc.covered += (row.comments ?? []).filter((c) => c.file_semantic_match).length;
    acc.generated += (row.generated_comments ?? []).length;
    acc.matched += (row.generated_comments ?? []).filter((c) => c.hit_new_gt).length;
  }
  const precision = acc.generated ? acc.matched / acc.generated : 0;
  const recall = acc.gt ? acc.covered / acc.gt : 0;
  const balanced = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  return { ...acc, precision, recall, balanced };
}

function byBucket(metrics, bucketById) {
  const groups = new Map();
  for (const row of metrics.eval_res ?? []) {
    const bucket = bucketById.get(row.instance_id) ?? "?";
    if (!groups.has(bucket)) groups.set(bucket, { gt: 0, covered: 0, generated: 0, matched: 0 });
    const acc = groups.get(bucket);
    acc.gt += (row.comments ?? []).length;
    acc.covered += (row.comments ?? []).filter((c) => c.file_semantic_match).length;
    acc.generated += (row.generated_comments ?? []).length;
    acc.matched += (row.generated_comments ?? []).filter((c) => c.hit_new_gt).length;
  }
  return [...groups.entries()]
    .map(([bucket, acc]) => {
      const precision = acc.generated ? acc.matched / acc.generated : 0;
      const recall = acc.gt ? acc.covered / acc.gt : 0;
      const balanced = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
      return { bucket, ...acc, precision, recall, balanced };
    })
    .sort((a, b) => ["6-10", "11-20", "21+"].indexOf(a.bucket) - ["6-10", "11-20", "21+"].indexOf(b.bucket));
}

const OFF_DIR = path.join(BASE, "exp-multifile-recall-M03-stage2-off-20261124");

function offBuckets(bucketById) {
  const files = fs
    .readdirSync(OFF_DIR)
    .filter((name) => /_round_\d+\.json$/.test(name))
    .map((name) => path.join(OFF_DIR, name))
    .sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs)
    .slice(-3)
    .map(readJson);
  const byRound = files.map((round) => new Map(round.eval_res.map((row) => [row.instance_id, row])));
  const acc = new Map();
  for (const [id, bucket] of bucketById) {
    if (!acc.has(bucket)) acc.set(bucket, { gt: 0, covered: 0, generated: 0, matched: 0 });
    const target = acc.get(bucket);
    for (const map of byRound) {
      const row = map.get(id);
      if (!row) continue;
      target.gt += (row.comments ?? []).length / byRound.length;
      target.covered += (row.comments ?? []).filter((c) => c.file_semantic_match).length / byRound.length;
      target.generated += (row.generated_comments ?? []).length / byRound.length;
      target.matched += (row.generated_comments ?? []).filter((c) => c.hit_new_gt).length / byRound.length;
    }
  }
  const out = new Map();
  for (const [bucket, target] of acc) {
    const precision = target.generated ? target.matched / target.generated : 0;
    const recall = target.gt ? target.covered / target.gt : 0;
    out.set(bucket, {
      ...target,
      precision,
      recall,
      balanced: precision + recall ? (2 * precision * recall) / (precision + recall) : 0,
    });
  }
  return out;
}

const bucketById = new Map(
  readJson(MANIFEST).instances.map((row) => [row.instance_id, row.bucket]),
);
const offByBucket = offBuckets(bucketById);
const sweep = readJson(path.join(OUT_DIR, "filter-sweep.json"));
const results = [];
for (const arm of ARMS) {
  const dir = path.join(BASE, arm.dir);
  const metrics = latestMetrics(dir);
  const totals = totalsOf(metrics);
  const predicted = sweep.arms.find((entry) => entry.name === arm.name);
  results.push({
    ...arm,
    dir,
    generated: totals.generated,
    matched: totals.matched,
    covered: totals.covered,
    gt: totals.gt,
    precision: totals.precision,
    recall: totals.recall,
    balanced: totals.balanced,
    predictedRound1: predicted?.round1 ?? null,
    predictedRound2: predicted?.round2 ?? null,
    buckets: byBucket(metrics, bucketById),
  });
}

const lines = [];
lines.push("# M-03 Stage 2 · 过滤后真实 judge 确认");
lines.push("");
lines.push("> 每个 arm 只跑 1 轮 judge，用来确认离线扫描的方向；正式口径仍需 3 轮。");
lines.push("");
lines.push(`- off 3 轮平均：P ${pct(OFF.precision)} / R ${pct(OFF.recall)} / B ${pct(OFF.balanced)}`);
lines.push("");
lines.push("| arm | 生成 | 命中 | 覆盖 GT | P | R | B | ΔB vs off | 扫描 R1 B | 扫描 R2 B |");
lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
for (const item of results) {
  lines.push(
    `| ${item.name} | ${item.generated} | ${item.matched} | ${item.covered} | ${pct(item.precision)} | ${pct(item.recall)} | **${pct(item.balanced)}** | ${item.balanced >= OFF.balanced ? "+" : ""}${((item.balanced - OFF.balanced) * 100).toFixed(1)}pp | ${item.predictedRound1 ? pct(item.predictedRound1.balanced) : "—"} | ${item.predictedRound2 ? pct(item.predictedRound2.balanced) : "—"} |`,
  );
}
lines.push("");
for (const item of results) {
  lines.push(`## ${item.name} 分档`);
  lines.push("");
  lines.push("| 档位 | 样本 P/R/B | 生成 | 命中 | 覆盖 GT | off B | ΔB vs off |");
  lines.push("|---|---|---:|---:|---:|---:|---:|");
  for (const bucket of item.buckets) {
    const off = offByBucket.get(bucket.bucket);
    lines.push(
      `| ${bucket.bucket} | ${pct(bucket.precision)} / ${pct(bucket.recall)} / ${pct(bucket.balanced)} | ${bucket.generated} | ${bucket.matched} | ${bucket.covered} | ${off ? pct(off.balanced) : "—"} | ${off ? `${bucket.balanced >= off.balanced ? "+" : ""}${((bucket.balanced - off.balanced) * 100).toFixed(1)}pp` : "—"} |`,
    );
  }
  lines.push("");
}
lines.push("## 判读");
lines.push("");
lines.push("- 扫描预测基于同一份 judge 标签，单轮内精确；真实重评只验证过滤后 judge 行为没有漂移。");
lines.push("- 过滤不改变 review 阶段成本；只减少 judge 调用与输出意见数。");
lines.push("- 如果真实 B 与扫描差 >1.5pp，优先怀疑 judge 采样漂移或对齐错误。");

const report = { generatedAt: new Date().toISOString(), off: OFF, results };
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, "filtered-judge.json"), JSON.stringify(report, null, 2), "utf8");
fs.writeFileSync(path.join(OUT_DIR, "filtered-judge.md"), lines.join("\n") + "\n", "utf8");
process.stdout.write(lines.join("\n") + "\n");
