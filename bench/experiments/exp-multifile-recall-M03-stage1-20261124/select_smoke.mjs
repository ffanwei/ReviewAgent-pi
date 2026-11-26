#!/usr/bin/env node
/**
 * M-03/M-04 Stage 1 smoke 子集：从固定的 34 条多文件子集里确定性取 10 条。
 *
 * 规则：21+ 全取（4 条）；11–20 按 instance_id 排序取前 3；6–10 同法取前 3。
 * 只看预处理文件数分档，不看 GT 类别/历史表现。
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const ROOT = "D:/Project/ReviewAgent-pi";
const SUBSET = path.join(ROOT, "bench/aacr-bench-v2/configs/iterF91-multifile34.jsonl");
const FULL = path.join(ROOT, "bench/aacr-bench-v2/configs/iterF91.jsonl");
const OUT_JSONL = path.join(ROOT, "bench/aacr-bench-v2/configs/iterF91-multifile10-smoke.jsonl");
const OUT_DIR = path.join(ROOT, "bench/experiments/exp-multifile-recall-M03-stage1-20261124");
const METRICS =
  "D:/Project/bench/aacr-bench/evaluation/results/iterF91/reviewpi/m01-default-c5-20261123/metrics_claude_20261123_222812.json";

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const readJsonLines = (file) =>
  fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");

const manifest34 = readJson(
  path.join(ROOT, "bench/experiments/exp-multifile-recall-M05-stage0-20261124/subset-manifest.json"),
);
const byId = new Map(manifest34.instances.map((row) => [row.instance_id, row]));
const subsetLines = readJsonLines(SUBSET);
const lineById = new Map(subsetLines.map((line) => [line.instance_id, line]));

const pick = (bucket, count) =>
  [...byId.values()]
    .filter((row) => row.bucket === bucket)
    .sort((a, b) => a.instance_id.localeCompare(b.instance_id))
    .slice(0, count);

const selected = [...pick("21+", 4), ...pick("11-20", 3), ...pick("6-10", 3)];
if (selected.length !== 10) throw new Error(`expected 10, got ${selected.length}`);

const text = selected.map((row) => JSON.stringify(lineById.get(row.instance_id))).join("\n") + "\n";
const metrics = readJson(METRICS);
const metricById = new Map(metrics.eval_res.map((row) => [row.instance_id, row]));
const acc = { samples: selected.length, gt: 0, covered: 0, generated: 0, matched: 0 };
for (const row of selected) {
  const metric = metricById.get(row.instance_id);
  acc.gt += (metric.comments || []).filter((c) => c.note).length;
  acc.covered += (metric.comments || []).filter((c) => c.note && c.file_semantic_match).length;
  acc.generated += (metric.generated_comments || []).length;
  acc.matched += (metric.generated_comments || []).filter((c) => c.hit_new_gt).length;
}
const precision = acc.generated ? acc.matched / acc.generated : 0;
const recall = acc.gt ? acc.covered / acc.gt : 0;
const balanced = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(OUT_JSONL, text, "utf8");
const manifest = {
  generatedAt: new Date().toISOString(),
  naming: "exp-multifile-recall-M03-stage1-20261124",
  rule: "21+ 全取；11–20 / 6–10 各按 instance_id 排序取前 3；只按预处理文件数分档",
  source: { subset: SUBSET, full: FULL, subsetSha256: sha256(fs.readFileSync(SUBSET, "utf8")) },
  subset: { path: OUT_JSONL, sha256: sha256(text), instances: selected },
  baseline: { ...acc, precision, recall, balanced },
};
fs.writeFileSync(path.join(OUT_DIR, "smoke-manifest.json"), JSON.stringify(manifest, null, 2), "utf8");
console.log(JSON.stringify({ subset: OUT_JSONL, instances: selected.map((row) => `${row.instance_id} (${row.bucket}, files=${row.files})`), baseline: manifest.baseline }, null, 2));
