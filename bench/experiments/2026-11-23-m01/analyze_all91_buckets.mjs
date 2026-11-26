#!/usr/bin/env node
/**
 * 所有“同一 91 条 iterF91 交集”历史实验的文件数分档表。
 *
 * 已有三组：current（M-01）、v3、OCR。
 * 本次补充：
 *   - f09：2026-11-22 full（91 条整跑，compact + retrieval budget）
 *   - arm2：2026-11-16 aacr_bench_v2 旧 review-pi run（108 条全集，取 91 交集）
 *
 * 文件数统一取 v3 审计 coverage.files 的数量；边界 1–5 / 6–10 / 11–15 / 16–20 / 21+，
 * 同时输出 11–20 合并档。误报率 = 1 − P（按 findings 计）。
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = "D:/Project/ReviewAgent-pi";
const OUT_DIR = path.join(ROOT, "bench/experiments/2026-11-23-m01");
const V3_DIR = path.join(ROOT, "bench/experiments/2026-11-21-f02/baseline-f91-v3");
const V3_METRICS = path.join(V3_DIR, "metrics.json");
const V3_RESULTS = path.join(V3_DIR, "results");
const M01_DIR =
  "D:/Project/bench/aacr-bench/evaluation/results/iterF91/reviewpi/m01-default-c5-20261123";
const M01_METRICS = path.join(M01_DIR, "metrics_claude_20261123_222812.json");
const F09_DIR =
  "D:/Project/bench/aacr-bench/evaluation/results/iterF91/reviewpi/full-20261122";
const F09_METRICS = path.join(
  ROOT,
  "bench/experiments/2026-11-22-full/metrics_claude_20261122_200925_r1.json",
);
const ARM2_DIR =
  "D:/Project/bench/aacr-bench/evaluation/results/aacr_bench_v2/reviewpi/arm2";
const ARM2_METRICS = path.join(ARM2_DIR, "metrics_claude_20261116_102219.json");
const OCR_DIR = path.join(ROOT, "bench/aacr-bench-v2/ocr/full");
const OCR_METRICS = path.join(OCR_DIR, "metrics_ocr_20261116_161311.json");
const OCR_RESULTS = path.join(OCR_DIR, "results");

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : "—");
const num = (n) => Math.round(n).toLocaleString("en-US");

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

function tokenOfStandard(result) {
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

const armDefs = [
  { key: "arm2", label: "旧 arm2（2026-11-16，108∩91）", metrics: ARM2_METRICS, results: ARM2_DIR, token: tokenOfStandard, note: "旧 review-pi 广上下文 arm；全集 108 条，本表只取同一 91 条交集。B 10.9，明显劣于后续版本。" },
  { key: "v3", label: "v3（repair on）", metrics: V3_METRICS, results: V3_RESULTS, token: tokenOfStandard, note: "F-02 前基线；repair on。全量 B 29.8。" },
  { key: "m01", label: "当前默认（M-01，repair off）", metrics: M01_METRICS, results: M01_DIR, token: tokenOfStandard, note: "当前默认口径；repair off，91 条全部无分片。全量 B 28.5。" },
  { key: "f09", label: "F-09 full（compact+retrieval budget）", metrics: F09_METRICS, results: F09_DIR, token: tokenOfStandard, note: "91 条整跑；compact、检索预算 3/4/40 万、confidence 0.3、evidence warn、repair off。全量 B 23.7。" },
  { key: "ocr", label: "OCR", metrics: OCR_METRICS, results: OCR_RESULTS, token: tokenOfOcr, note: "OCR 全量 run 为 113 条，本表只取同一 91 条交集；全量 B 33.6。" },
];

const v3 = readJson(V3_METRICS);
const v3Ids = new Set((v3.eval_res ?? []).map((row) => row.instance_id));
const fileCount = new Map();
for (const file of fs.readdirSync(V3_RESULTS).filter((f) => f.endsWith(".json") && !f.startsWith("metrics"))) {
  const result = readJson(path.join(V3_RESULTS, file));
  const audit = readJson(result.audit_path);
  fileCount.set(result.instance_id, (audit.coverage?.files ?? []).length);
}
const ids = [...fileCount.keys()];

const arms = {};
for (const def of armDefs) {
  const metrics = readJson(def.metrics);
  const rows = new Map((metrics.eval_res ?? []).map((row) => [row.instance_id, row]));
  const available = ids.filter((id) => rows.has(id));
  const missing = ids.filter((id) => !rows.has(id));
  const quality = new Map();
  const tokens = new Map();
  for (const id of available) {
    quality.set(id, countsOf(rows.get(id)));
    const resultPath = path.join(def.results, `${id}.json`);
    if (fs.existsSync(resultPath)) {
      tokens.set(id, def.token(readJson(resultPath)));
    }
  }
  const all = aggregate(available.map((id) => quality.get(id)));
  arms[def.key] = { ...def, available, missing, quality, tokens, all };
}

const fineBuckets = ["1-5", "6-10", "11-15", "16-20", "21+"];
const mergedBuckets = ["1-5", "6-10", "11-20", "21+"];

function bucketAgg(armKey, bucketIds) {
  const arm = arms[armKey];
  const quality = aggregate(bucketIds.filter((id) => arm.quality.has(id)).map((id) => arm.quality.get(id)));
  const tokens = bucketIds.reduce(
    (acc, id) => {
      const t = arm.tokens.get(id);
      if (!t) return acc;
      acc.noncached += t.noncached;
      acc.total += t.total;
      acc.duration += t.duration;
      acc.tokenSamples += 1;
      return acc;
    },
    { noncached: 0, total: 0, duration: 0, tokenSamples: 0 },
  );
  return {
    ...quality,
    ...tokens,
    files: bucketIds.reduce((n, id) => n + fileCount.get(id), 0),
  };
}

const lines = [];
lines.push("# 同一 91 条 iterF91 交集：全部历史实验的文件数分档");
lines.push("");
lines.push("- 数据：`iterF91` 91 条交集 / 588 GT；文件数取 v3 审计 `coverage.files`。");
lines.push("- 质量：文件级语义 P/R/B，judge `line_k=1` 单轮；误报率 = `1 − P`，按 findings 计。");
lines.push("- 边界：1–5 / 6–10 / 11–15 / 16–20 / 21+；另给 11–20 合并档。");
lines.push("- P/R/B 为档内汇总后重算，不是逐样本平均。");
lines.push("");
lines.push("## 实验清单与覆盖");
lines.push("");
lines.push("| arm | 原始 run | 数据集 | 本表样本 | 全量 B | 说明 |");
lines.push("|---|---|---|---:|---:|---|");
const runNames = {
  arm2: "aacr_bench_v2/reviewpi/arm2（2026-11-16）",
  v3: "baseline-f91-v3（2026-11-21）",
  m01: "m01-default-c5-20261123",
  f09: "full-20261122",
  ocr: "ocr/full（2026-11-16）",
};
const totalsB = {
  arm2: 10.9,
  v3: 29.8,
  m01: 28.5,
  f09: 23.7,
  ocr: 33.6,
};
const datasetSizes = {
  arm2: "108 条全集 ∩ 91",
  v3: "91 条整跑",
  m01: "91 条整跑",
  f09: "91 条整跑",
  ocr: "113 条全集 ∩ 91",
};
for (const def of armDefs) {
  const arm = arms[def.key];
  lines.push(
    `| ${def.label} | ${runNames[def.key]} | ${datasetSizes[def.key]} | ${arm.available.length} | ${totalsB[def.key].toFixed(1)}% | ${def.note} |`,
  );
}
lines.push("");

function emitArm(armKey, buckets, title) {
  const def = armDefs.find((d) => d.key === armKey);
  const arm = arms[armKey];
  lines.push(`## ${title}`);
  lines.push("");
  lines.push("| 文件数档 | 样本 | 文件 | GT | findings | 覆盖 GT | P | R | B | 误报率 | 非缓存 token | 总 token（含缓存） | 耗时 | 非缓存/样本 | 非缓存/文件 | 秒/样本 |");
  lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
  for (const bucket of buckets) {
    const bucketIds = ids.filter((id) => {
      const files = fileCount.get(id);
      if (bucket === "11-20") return files >= 11 && files <= 20;
      return bucketOf(files) === bucket;
    });
    if (bucketIds.length === 0) continue;
    const a = bucketAgg(armKey, bucketIds);
    lines.push(
      `| ${bucket} | ${a.samples} | ${a.files} | ${a.gt} | ${a.generated} | ${a.covered} | ${pct(a.matched, a.generated)} | ${pct(a.covered, a.gt)} | **${pct(a.balanced, 1)}** | ${pct(a.falsePositiveRate, 1)} | ${num(a.noncached)} | ${(a.total / 1e6).toFixed(2)}M | ${num(a.duration)}s | ${num(a.noncached / Math.max(a.samples, 1))} | ${num(a.noncached / Math.max(a.files, 1))} | ${(a.duration / Math.max(a.samples, 1)).toFixed(1)} |`,
    );
  }
  lines.push("");
  const all = arm.all;
  lines.push(
    `合计：${all.samples} 条 / ${ids.reduce((n, id) => n + (arm.quality.has(id) ? fileCount.get(id) : 0), 0)} 文件；GT ${all.gt}，覆盖 ${all.covered}（R ${pct(all.covered, all.gt)}）；findings ${all.generated}，命中 ${all.matched}（P ${pct(all.matched, all.generated)}）；B **${pct(all.balanced, 1)}**。`,
  );
  lines.push("");
}

lines.push("## 五组横向：11–20 合并档 B");
lines.push("");
lines.push("| arm | 1–5 | 6–10 | 11–20 | 21+ | 全量 |");
lines.push("|---|---:|---:|---:|---:|---:|");
for (const def of armDefs) {
  const vals = mergedBuckets.map((bucket) => {
    const bucketIds = ids.filter((id) => {
      const files = fileCount.get(id);
      if (bucket === "11-20") return files >= 11 && files <= 20;
      return bucketOf(files) === bucket;
    });
    const a = bucketAgg(def.key, bucketIds);
    return pct(a.balanced, 1);
  });
  lines.push(`| ${def.label} | ${vals.join(" | ")} | ${pct(arms[def.key].all.balanced, 1)} |`);
}
lines.push("");

lines.push("## 五组横向：非缓存 token / 样本");
lines.push("");
lines.push("| arm | 1–5 | 6–10 | 11–20 | 21+ | 全量 91 条 |");
lines.push("|---|---:|---:|---:|---:|---:|");
for (const def of armDefs) {
  const vals = mergedBuckets.map((bucket) => {
    const bucketIds = ids.filter((id) => {
      const files = fileCount.get(id);
      if (bucket === "11-20") return files >= 11 && files <= 20;
      return bucketOf(files) === bucket;
    });
    const a = bucketAgg(def.key, bucketIds);
    return num(a.noncached / Math.max(a.samples, 1));
  });
  const totalNoncached = ids.reduce((n, id) => n + (arms[def.key].tokens.get(id)?.noncached ?? 0), 0);
  const tokenSamples = ids.filter((id) => arms[def.key].tokens.has(id)).length;
  lines.push(`| ${def.label} | ${vals.join(" | ")} | ${num(totalNoncached / Math.max(tokenSamples, 1))} |`);
}
lines.push("");

for (const def of armDefs) {
  emitArm(def.key, fineBuckets, `${def.label} · 细档（1–5 / 6–10 / 11–15 / 16–20 / 21+）`);
  emitArm(def.key, mergedBuckets, `${def.label} · 11–20 合并档`);
}

const report = {
  generatedAt: new Date().toISOString(),
  ids: ids.length,
  fileCount: Object.fromEntries(fileCount),
  arms: Object.fromEntries(
    Object.entries(arms).map(([key, arm]) => [
      key,
      {
        label: arm.label,
        metrics: arm.metrics,
        results: arm.results,
        available: arm.available.length,
        missing: arm.missing,
        all: arm.all,
        fine: Object.fromEntries(
          fineBuckets.map((bucket) => [
            bucket,
            bucketAgg(
              key,
              ids.filter((id) => bucketOf(fileCount.get(id)) === bucket),
            ),
          ]),
        ),
        merged: Object.fromEntries(
          mergedBuckets.map((bucket) => [
            bucket,
            bucketAgg(
              key,
              ids.filter((id) => {
                const files = fileCount.get(id);
                if (bucket === "11-20") return files >= 11 && files <= 20;
                return bucketOf(files) === bucket;
              }),
            ),
          ]),
        ),
      },
    ]),
  ),
};
fs.writeFileSync(path.join(OUT_DIR, "all-91-buckets.json"), JSON.stringify(report, null, 2), "utf8");
fs.writeFileSync(path.join(OUT_DIR, "all-91-buckets.md"), lines.join("\n") + "\n", "utf8");
process.stdout.write(lines.join("\n") + "\n");
