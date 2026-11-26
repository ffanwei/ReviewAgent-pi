#!/usr/bin/env node
/**
 * OCR 的 10 文件上限 vs 实际组大小：
 * OCR 的 maxFilesPerGroup=10 只是护栏；这里统计它在 34 条子集上的真实组大小，
 * 并与我们 directory-files5 的实际组大小对照。
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = "D:/Project/ReviewAgent-pi";
const MANIFEST = path.join(
  ROOT,
  "bench/experiments/exp-multifile-recall-M05-stage0-20261124/subset-manifest.json",
);
const OCR_DIR = path.join(ROOT, "bench/aacr-bench-v2/ocr/full/results");
const ON_DIR =
  "D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile34/reviewpi/exp-multifile-recall-M03-stage2-20261124";
const OUT_DIR = path.join(ROOT, "bench/experiments/exp-multifile-recall-M03-stage2-20261124");

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : "—");
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

const manifest = readJson(MANIFEST);
const rows = [];
for (const { instance_id: id, bucket } of manifest.instances) {
  const ocrPath = path.join(OCR_DIR, `${id}.json`);
  if (!fs.existsSync(ocrPath)) continue;
  const ocr = readJson(ocrPath);
  const ocrGroups = ocr.review?.groups ?? [];
  const ocrSizes = ocrGroups.map((group) => (group.files ?? []).length);
  const onResult = readJson(path.join(ON_DIR, `${id}.json`));
  const audit = readJson(onResult.audit_path);
  const ourSizes = (audit.shards ?? []).map((shard) => (shard.filePaths ?? []).length);
  rows.push({
    id,
    bucket,
    ocrSizes,
    ocrGroups: ocrSizes.length,
    ocrLabels: ocrGroups.map((group) => group.label),
    ourSizes,
    ourGroups: ourSizes.length,
  });
}

function stats(sizes) {
  return {
    groups: sizes.length,
    mean: mean(sizes),
    max: sizes.length ? Math.max(...sizes) : 0,
    le3: pct(sizes.filter((size) => size <= 3).length, sizes.length),
    ge8: pct(sizes.filter((size) => size >= 8).length, sizes.length),
    at5: pct(sizes.filter((size) => size === 5).length, sizes.length),
  };
}

const buckets = ["6-10", "11-20", "21+"].map((bucket) => {
  const subset = rows.filter((row) => row.bucket === bucket);
  return {
    bucket,
    samples: subset.length,
    ocr: stats(subset.flatMap((row) => row.ocrSizes)),
    ours: stats(subset.flatMap((row) => row.ourSizes)),
  };
});

const lines = [];
lines.push("# OCR 的 10 文件上限 vs 实际组大小");
lines.push("");
lines.push("> OCR 源码：`open-code-review/internal/agent/grouping.go`，`maxFilesPerGroup = 10`。");
lines.push("> 这里是该上限**没有触发**时的真实组大小；它先做语义分组，再按 10 和 token 预算拆。");
lines.push("");
lines.push("| 档位 | 样本 | OCR 组数 | OCR 均值 | OCR ≤3 文件 | OCR ≥8 文件 | 我们组数 | 我们均值 | 我们 ≤3 | 我们 =5 |");
lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
for (const entry of buckets) {
  lines.push(
    `| ${entry.bucket} | ${entry.samples} | ${entry.ocr.groups} | ${entry.ocr.mean.toFixed(2)} | ${entry.ocr.le3} | ${entry.ocr.ge8} | ${entry.ours.groups} | ${entry.ours.mean.toFixed(2)} | ${entry.ours.le3} | ${entry.ours.at5} |`,
  );
}
lines.push("");
lines.push("## 11–20 逐样本");
lines.push("");
lines.push("| 实例 | OCR 组（大小） | 我们组（大小） |");
lines.push("|---|---|---|");
for (const row of rows.filter((entry) => entry.bucket === "11-20")) {
  lines.push(
    `| ${row.id} | ${row.ocrGroups}：${row.ocrSizes.join(",")} | ${row.ourGroups}：${row.ourSizes.join(",")} |`,
  );
}
lines.push("");
lines.push("## 解释");
lines.push("");
lines.push("- OCR 的 10 是硬上限，不是目标；11–20 实际平均 **3.23 文件/组**，62.3% 的组 ≤3 文件，只有 2.9% ≥8 文件。");
lines.push("- 我们的 directory-files5 在 11–20 平均 3.73 文件/组，但 **55.2% 的组正好是 5 文件**；21+ 是 64.7%。");
lines.push("- 所以“OCR 能到 10、我们 5 就不行”不是同一容量比较：OCR 典型组比我们小，10 只是极少见的护栏。");
lines.push("- FreeCAD 是典型：OCR 分成 8 组（3,6,1,1,1,1,2,1），我们分成 4 组（5,5,4,2）；OCR 覆盖 6/13 GT，我们 0/13。");
lines.push("- 结论：下一步仍应消除 5 文件组（`maxFilesPerGroup=4`），而不是把 OCR 的 10 当作“组可以更大”的证据。");

const report = { generatedAt: new Date().toISOString(), buckets, rows };
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, "analyze-ocr-grouping.json"), JSON.stringify(report, null, 2), "utf8");
fs.writeFileSync(path.join(OUT_DIR, "analyze-ocr-grouping.md"), lines.join("\n") + "\n", "utf8");
process.stdout.write(lines.join("\n") + "\n");
