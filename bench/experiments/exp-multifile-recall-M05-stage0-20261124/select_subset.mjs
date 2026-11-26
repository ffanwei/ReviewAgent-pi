#!/usr/bin/env node
/**
 * M-05 Stage 0：冻结多文件评测子集。
 *
 * 规则（只看预处理变量，不看 GT 类别/历史表现）：
 *   coverage 账本里的文件数 >= 6（账本从 diff 确定性派生，先于模型请求）。
 *
 * 输入：完整 iterF91 数据集 + M-01 off run 的审计账本。
 * 输出：子集 JSONL、选择 manifest、子集基线指标。
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const ROOT = "D:/Project/ReviewAgent-pi";
const DATASET = path.join(ROOT, "bench/aacr-bench-v2/configs/iterF91.jsonl");
const RESULTS_DIR =
  "D:/Project/bench/aacr-bench/evaluation/results/iterF91/reviewpi/m01-default-c5-20261123";
const METRICS = path.join(RESULTS_DIR, "metrics_claude_20261123_222812.json");
const OUT_DIR = path.join(ROOT, "bench/experiments/exp-multifile-recall-M05-stage0-20261124");
const OUT_JSONL = path.join(ROOT, "bench/aacr-bench-v2/configs/iterF91-multifile34.jsonl");

const BUCKETS = [
  { key: "6-10", min: 6, max: 10 },
  { key: "11-20", min: 11, max: 20 },
  { key: "21+", min: 21, max: Infinity },
];

const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const readJsonLines = (file) =>
  fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));

function bucketOf(files) {
  return BUCKETS.find((b) => files >= b.min && files <= b.max)?.key ?? null;
}

function aggregate(rows) {
  const acc = { samples: 0, gt: 0, covered: 0, generated: 0, matched: 0 };
  for (const row of rows) {
    acc.samples += 1;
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

const datasetText = fs.readFileSync(DATASET, "utf8");
const dataset = readJsonLines(DATASET);
const metrics = readJson(METRICS);
const metricById = new Map((metrics.eval_res || []).map((row) => [row.instance_id, row]));

const selected = [];
const allRows = [];
for (const line of dataset) {
  const resultPath = path.join(RESULTS_DIR, `${line.instance_id}.json`);
  if (!fs.existsSync(resultPath)) throw new Error(`missing result: ${resultPath}`);
  const result = readJson(resultPath);
  if (!result.audit_path || !fs.existsSync(result.audit_path)) {
    throw new Error(`missing audit: ${line.instance_id}`);
  }
  const audit = readJson(result.audit_path);
  const files = (audit.coverage?.files || []).length;
  const hunks = (audit.coverage?.files || []).reduce((n, f) => n + (f.hunks?.length || 0), 0);
  const metric = metricById.get(line.instance_id);
  if (!metric) throw new Error(`missing eval_res: ${line.instance_id}`);
  const gt = (metric.comments || []).filter((c) => c.note).length;
  const covered = (metric.comments || []).filter((c) => c.note && c.file_semantic_match).length;
  const generated = (metric.generated_comments || []).length;
  const matched = (metric.generated_comments || []).filter((c) => c.hit_new_gt).length;
  const row = {
    instance_id: line.instance_id,
    files,
    hunks,
    bucket: bucketOf(files),
    gt,
    covered,
    generated,
    matched,
  };
  allRows.push(row);
  if (files >= 6) selected.push({ line, row });
}

if (selected.length !== 34) {
  throw new Error(`expected 34 selected instances, got ${selected.length}`);
}

const counts = Object.fromEntries(BUCKETS.map((b) => [b.key, 0]));
for (const { row } of selected) {
  if (!row.bucket) throw new Error(`selected instance without bucket: ${row.instance_id}`);
  counts[row.bucket] += 1;
}
if (counts["6-10"] !== 13 || counts["11-20"] !== 17 || counts["21+"] !== 4) {
  throw new Error(`unexpected bucket counts: ${JSON.stringify(counts)}`);
}

const subsetText = selected.map(({ line }) => JSON.stringify(line)).join("\n") + "\n";
const selectedIds = selected.map(({ row }) => row.instance_id);
const subsetAggregate = aggregate(selected.map(({ row }) => row));
const buckets = BUCKETS.map((b) => ({
  key: b.key,
  ...aggregate(selected.filter(({ row }) => row.bucket === b.key).map(({ row }) => row)),
}));

const manifest = {
  generatedAt: new Date().toISOString(),
  naming: "exp-multifile-recall-M05-stage0-20261124",
  rule: {
    description: "coverage 账本文件数 >= 6（预处理变量，不看 GT 类别/历史表现）",
    source: "M-01 off run 的 audit.coverage.files；账本在模型请求前由 diff 确定性派生",
    buckets: BUCKETS.map((b) => b.key),
  },
  source: {
    dataset: DATASET,
    datasetSha256: sha256(datasetText),
    metrics: METRICS,
    resultsDir: RESULTS_DIR,
  },
  counts: {
    dataset: dataset.length,
    selected: selected.length,
    gt: subsetAggregate.gt,
    byBucket: counts,
  },
  subset: {
    path: OUT_JSONL,
    sha256: sha256(subsetText),
  },
  baseline: subsetAggregate,
  baselineByBucket: buckets,
  instances: allRows
    .filter((row) => selectedIds.includes(row.instance_id))
    .sort((a, b) => a.bucket.localeCompare(b.bucket) || a.instance_id.localeCompare(b.instance_id)),
};

fs.mkdirSync(path.dirname(OUT_JSONL), { recursive: true });
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(OUT_JSONL, subsetText, "utf8");
fs.writeFileSync(path.join(OUT_DIR, "subset-manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
fs.writeFileSync(path.join(OUT_DIR, "subset-baseline.json"), JSON.stringify({
  naming: manifest.naming,
  source: manifest.source,
  baseline: subsetAggregate,
  baselineByBucket: buckets,
}, null, 2), "utf8");

console.log(JSON.stringify({
  subset: OUT_JSONL,
  selected: selected.length,
  byBucket: counts,
  gt: subsetAggregate.gt,
  baseline: {
    precision: subsetAggregate.precision,
    recall: subsetAggregate.recall,
    balanced: subsetAggregate.balanced,
  },
  sha256: sha256(subsetText),
}, null, 2));
