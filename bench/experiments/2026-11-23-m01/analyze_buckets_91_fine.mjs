#!/usr/bin/env node
/**
 * 用同一份 91 条历史数据，按 1–5 / 6–10 / 11–15 / 16–20 / 21+ 文件档重算
 * current（M-01 当前默认）、v3（repair on）、OCR 的 P/R/B、误报率与 token。
 *
 * 文件数统一取 v3 审计的 coverage.files 数量（M-01 报告口径）。
 * 边界取不重叠整数档：1–5 / 6–10 / 11–15 / 16–20 / 21+。
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = "D:/Project/ReviewAgent-pi";
const M01 = path.join(ROOT, "bench/experiments/2026-11-23-m01");
const CURRENT_DIR =
  "D:/Project/bench/aacr-bench/evaluation/results/iterF91/reviewpi/m01-default-c5-20261123";
const CURRENT_METRICS = path.join(CURRENT_DIR, "metrics_claude_20261123_222812.json");
const V3_DIR = path.join(ROOT, "bench/experiments/2026-11-21-f02/baseline-f91-v3");
const V3_METRICS = path.join(V3_DIR, "metrics.json");
const V3_RESULTS = path.join(V3_DIR, "results");
const OCR_DIR = path.join(ROOT, "bench/aacr-bench-v2/ocr/full");
const OCR_METRICS = path.join(OCR_DIR, "metrics_ocr_20261116_161311.json");
const OCR_RESULTS = path.join(OCR_DIR, "results");
const OUT_DIR = M01;

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : "—");
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

function bucketOf(files) {
  if (files <= 5) return "1-5";
  if (files <= 10) return "6-10";
  if (files <= 15) return "11-15";
  if (files <= 20) return "16-20";
  return "21+";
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
  return { ...acc, precision, recall, balanced, falsePositiveRate: 1 - precision };
}

function tokenOfCurrent(result) {
  const usage = result.token_usage ?? {};
  const input = Number(usage.input_tokens) || 0;
  const output = Number(usage.output_tokens) || 0;
  const cache = Number(usage.cache_read_input_tokens) || 0;
  return { noncached: input + output, total: input + output + cache, duration: result.duration_seconds ?? 0 };
}

function tokenOfOcr(result) {
  const summary = result.review?.summary ?? {};
  const input = Number(summary.input_tokens) || 0;
  const output = Number(summary.output_tokens) || 0;
  const cache = Number(summary.cache_read_tokens) || 0;
  return { noncached: input + output, total: input + output + cache, duration: result.duration_seconds ?? 0 };
}

const current = readJson(CURRENT_METRICS);
const v3 = readJson(V3_METRICS);
const ocr = readJson(OCR_METRICS);
const currentRows = new Map((current.eval_res ?? []).map((row) => [row.instance_id, row]));
const v3Rows = new Map((v3.eval_res ?? []).map((row) => [row.instance_id, row]));
const ocrRows = new Map((ocr.eval_res ?? []).map((row) => [row.instance_id, row]));

const ids = [...currentRows.keys()];
const fileCount = new Map();
for (const id of ids) {
  const result = readJson(path.join(V3_RESULTS, `${id}.json`));
  const audit = readJson(result.audit_path);
  fileCount.set(id, (audit.coverage?.files ?? []).length);
}

const arms = {
  current: { label: "当前默认（M-01）", quality: new Map(), tokens: new Map() },
  v3: { label: "v3（repair on）", quality: new Map(), tokens: new Map() },
  ocr: { label: "OCR", quality: new Map(), tokens: new Map() },
};
for (const id of ids) {
  const currentResult = readJson(path.join(CURRENT_DIR, `${id}.json`));
  const v3Result = readJson(path.join(V3_RESULTS, `${id}.json`));
  const ocrResult = readJson(path.join(OCR_RESULTS, `${id}.json`));
  arms.current.quality.set(id, countsOf(currentRows.get(id)));
  arms.v3.quality.set(id, countsOf(v3Rows.get(id)));
  arms.ocr.quality.set(id, countsOf(ocrRows.get(id)));
  arms.current.tokens.set(id, tokenOfCurrent(currentResult));
  arms.v3.tokens.set(id, tokenOfCurrent(v3Result));
  arms.ocr.tokens.set(id, tokenOfOcr(ocrResult));
}

const buckets = ["1-5", "6-10", "11-15", "16-20", "21+"].map((bucket) => {
  const bucketIds = ids.filter((id) => bucketOf(fileCount.get(id)) === bucket);
  const entry = { bucket, samples: bucketIds.length, files: bucketIds.reduce((n, id) => n + fileCount.get(id), 0), arms: {} };
  for (const [key, arm] of Object.entries(arms)) {
    const quality = aggregate(bucketIds.map((id) => arm.quality.get(id)));
    const tokens = bucketIds.reduce(
      (acc, id) => {
        const t = arm.tokens.get(id);
        acc.noncached += t.noncached;
        acc.total += t.total;
        acc.duration += t.duration;
        return acc;
      },
      { noncached: 0, total: 0, duration: 0 },
    );
    entry.arms[key] = { ...quality, ...tokens };
  }
  return entry;
});

const lines = [];
lines.push("# 91 条历史数据：1–5 / 6–10 / 11–15 / 16–20 / 21+ 文件档");
lines.push("");
lines.push("- 同一份 91 条 iterF91 交集；文件数取 v3 审计 coverage.files。");
lines.push("- 边界：1–5 / 6–10 / 11–15 / 16–20 / 21+（不重叠整数档）。");
lines.push("- 三个 arm：当前默认（M-01，单遍 repair off）、v3（repair on）、OCR。");
lines.push("");
lines.push("## 质量");
lines.push("");
lines.push("| 文件数档 | 样本 | 文件 | arm | P | R | B | 误报率 |");
lines.push("|---|---:|---:|---|---:|---:|---:|---:|");
for (const entry of buckets) {
  for (const key of ["current", "v3", "ocr"]) {
    const arm = entry.arms[key];
    lines.push(
      `| ${entry.bucket} | ${entry.samples} | ${entry.files} | ${arms[key].label} | ${pct(arm.matched, arm.generated)} | ${pct(arm.covered, arm.gt)} | **${pct(arm.balanced, 1)}** | ${pct(1 - arm.precision, 1)} |`,
    );
  }
}
lines.push("");
lines.push("## token 与耗时");
lines.push("");
lines.push("| 文件数档 | arm | 非缓存 token | 总 token | 耗时求和 | 非缓存/样本 | 非缓存/文件 |");
lines.push("|---|---|---:|---:|---:|---:|---:|");
for (const entry of buckets) {
  for (const key of ["current", "v3", "ocr"]) {
    const arm = entry.arms[key];
    lines.push(
      `| ${entry.bucket} | ${arms[key].label} | ${arm.noncached.toLocaleString("en-US")} | ${arm.total.toLocaleString("en-US")} | ${Math.round(arm.duration).toLocaleString("en-US")}s | ${Math.round(arm.noncached / Math.max(entry.samples, 1)).toLocaleString("en-US")} | ${Math.round(arm.noncached / Math.max(entry.files, 1)).toLocaleString("en-US")} |`,
    );
  }
}
lines.push("");
lines.push("## 差额（相对当前默认）");
lines.push("");
lines.push("| 文件数档 | arm | ΔP | ΔR | ΔB | 非缓存 token 倍数 |");
lines.push("|---|---|---:|---:|---:|---:|");
for (const entry of buckets) {
  const base = entry.arms.current;
  for (const key of ["v3", "ocr"]) {
    const arm = entry.arms[key];
    lines.push(
      `| ${entry.bucket} | ${arms[key].label} | ${((arm.precision - base.precision) * 100).toFixed(1)}pp | ${((arm.recall - base.recall) * 100).toFixed(1)}pp | ${((arm.balanced - base.balanced) * 100).toFixed(1)}pp | ${(arm.noncached / base.noncached).toFixed(2)}x |`,
    );
  }
}

const report = {
  generatedAt: new Date().toISOString(),
  ids: ids.length,
  buckets,
  inputs: { current: CURRENT_METRICS, v3: V3_METRICS, ocr: OCR_METRICS },
};
fs.writeFileSync(path.join(OUT_DIR, "buckets-91-fine.json"), JSON.stringify(report, null, 2), "utf8");
fs.writeFileSync(path.join(OUT_DIR, "buckets-91-fine.md"), lines.join("\n") + "\n", "utf8");
process.stdout.write(lines.join("\n") + "\n");
