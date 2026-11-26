#!/usr/bin/env node
/**
 * M-02 Stage 0：零模型分组计划分布。
 *
 * 对 91 条实际送审 diff 运行多个分组变体，比较：
 * - 与当前 shard 的组数差异；
 * - 每组文件数/字符数上限；
 * - 组数超过 maxGroups=12 的样本；
 * - otherFilesSummary 带来的输入字符开销；
 * - 截取数（当前 diff 都 < maxGroupChars，预期 0）。
 *
 * 不调用模型。
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { planGroups } from "../../../packages/review-pi/dist/run/group-planner.js";
import { planShards } from "../../../packages/review-pi/dist/run/shard-planner.js";

const ROOT = "D:/Project/ReviewAgent-pi";
const RUN_DIR =
  "D:/Project/bench/aacr-bench/evaluation/results/iterF91/reviewpi/m01-default-c5-20261123";
const DATASET = path.join(ROOT, "bench/aacr-bench-v2/configs/iterF91.jsonl");
const SUBSET = path.join(ROOT, "bench/aacr-bench-v2/configs/iterF91-multifile34.jsonl");
const OUT_DIR = path.join(ROOT, "bench/experiments/exp-multifile-recall-M02-20261124");

const BUCKETS = [
  { key: "1", min: 1, max: 1 },
  { key: "2-3", min: 2, max: 3 },
  { key: "4-5", min: 4, max: 5 },
  { key: "6-10", min: 6, max: 10 },
  { key: "11-20", min: 11, max: 20 },
  { key: "21+", min: 21, max: Infinity },
];

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const readJsonLines = (file) =>
  fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const median = (xs) => {
  if (!xs.length) return 0;
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : "—");
const bucketOf = (files) => BUCKETS.find((b) => files >= b.min && files <= b.max)?.key ?? "?";
const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");

const dataset = readJsonLines(DATASET);
const subsetIds = new Set(readJsonLines(SUBSET).map((row) => row.instance_id));
const diffDir = path.join(RUN_DIR, ".reviewpi", "diff");

const instances = [];
for (const line of dataset) {
  const id = line.instance_id;
  const diffPath = path.join(diffDir, `${id}.diff`);
  if (!fs.existsSync(diffPath)) throw new Error(`missing diff: ${diffPath}`);
  const diff = fs.readFileSync(diffPath, "utf8");
  const resultPath = path.join(RUN_DIR, `${id}.json`);
  const result = readJson(resultPath);
  const audit = readJson(result.audit_path);
  const files = (audit.coverage?.files || []).length;
  instances.push({ id, diff, files, bucket: bucketOf(files), subset: subsetIds.has(id) });
}

const VARIANTS = [];
for (const keyMode of ["diff-order", "directory", "language"]) {
  for (const maxFilesPerGroup of [3, 5, 8, 10, 20, 100]) {
    VARIANTS.push({
      name: `${keyMode}-files${maxFilesPerGroup}`,
      keyMode,
      maxFilesPerGroup,
      maxGroupChars: 120_000,
    });
  }
}
for (const maxGroupChars of [40_000, 60_000, 80_000]) {
  VARIANTS.push({
    name: `directory-files10-chars${maxGroupChars}`,
    keyMode: "directory",
    maxFilesPerGroup: 10,
    maxGroupChars,
  });
}

function aggregate(rows) {
  rows = rows.filter((row) => row.error === undefined);
  const groups = rows.map((row) => row.groups);
  const maxFiles = rows.map((row) => row.maxFiles);
  const maxChars = rows.map((row) => row.maxChars);
  const inputChars = rows.reduce((n, row) => n + row.inputChars, 0);
  const originalChars = rows.reduce((n, row) => n + row.originalChars, 0);
  return {
    samples: rows.length,
    totalGroups: groups.reduce((a, b) => a + b, 0),
    meanGroups: mean(groups),
    medianGroups: median(groups),
    maxGroups: Math.max(0, ...groups),
    multiGroupSamples: rows.filter((row) => row.groups > 1).length,
    overMaxGroupsSamples: rows.filter((row) => row.groups > 12).length,
    maxFilesPerGroup: Math.max(0, ...maxFiles),
    maxCharsPerGroup: Math.max(0, ...maxChars),
    groupsOver5Files: rows.reduce((n, row) => n + row.groupsOver5Files, 0),
    truncations: rows.reduce((n, row) => n + row.truncations, 0),
    originalChars,
    inputChars,
    overheadRatio: originalChars ? inputChars / originalChars : 0,
    errors: rows.filter((row) => row.error !== undefined).length,
  };
}

const rows = [];
for (const inst of instances) {
  const currentShards = planShards(inst.diff, {
    maxShardChars: 120_000,
    maxShards: 12,
    contextSummaryChars: 8_000,
  }).shards.length;
  const row = {
    id: inst.id,
    files: inst.files,
    bucket: inst.bucket,
    subset: inst.subset,
    originalChars: inst.diff.length,
    currentShards,
    variants: {},
  };
  for (const variant of VARIANTS) {
    try {
      const plan = planGroups(inst.diff, {
        maxGroupChars: variant.maxGroupChars,
        maxFilesPerGroup: variant.maxFilesPerGroup,
        maxGroups: 1_000,
        contextSummaryChars: 8_000,
        keyMode: variant.keyMode,
      });
      const maxFiles = Math.max(0, ...plan.groups.map((group) => group.files.length));
      const maxChars = Math.max(0, ...plan.groups.map((group) => group.chars));
      const summaryChars = plan.groups.reduce((n, group) => n + group.otherFilesSummary.length, 0);
      const inputChars =
        plan.groups.reduce((n, group) => n + group.diff.length, 0) +
        plan.groups.reduce((n, group) => n + group.otherFilesSummary.length + 2, 0);
      row.variants[variant.name] = {
        groups: plan.groups.length,
        maxFiles,
        maxChars,
        groupsOver5Files: plan.groups.filter((group) => group.files.length > 5).length,
        truncations: plan.groups.reduce((n, group) => n + group.truncated.length, 0),
        summaryChars,
        inputChars,
      };
    } catch (error) {
      row.variants[variant.name] = { error: String(error) };
    }
  }
  rows.push(row);
}

const summary = {
  generatedAt: new Date().toISOString(),
  inputs: {
    runDir: RUN_DIR,
    dataset: DATASET,
    datasetSha256: sha256(fs.readFileSync(DATASET, "utf8")),
    subset: SUBSET,
    instances: instances.length,
    subsetInstances: instances.filter((inst) => inst.subset).length,
  },  current: {
    all: aggregate(rows.map((row) => ({ ...row, groups: row.currentShards, maxFiles: 0, maxChars: 0, groupsOver5Files: 0, truncations: 0, inputChars: row.originalChars }))),
    subset: aggregate(rows.filter((row) => row.subset).map((row) => ({ ...row, groups: row.currentShards, maxFiles: 0, maxChars: 0, groupsOver5Files: 0, truncations: 0, inputChars: row.originalChars }))),
  },
  variants: VARIANTS.map((variant) => {
    const allRows = rows.map((row) => ({ ...row, ...row.variants[variant.name] }));
    const subsetRows = rows.filter((row) => row.subset).map((row) => ({ ...row, ...row.variants[variant.name] }));
    const byBucket = BUCKETS.map((bucket) => {
      const bucketRows = allRows.filter((row) => row.bucket === bucket.key && row.error === undefined);
      return {
        bucket: bucket.key,
        samples: bucketRows.length,
        meanGroups: mean(bucketRows.map((row) => row.groups)),
        maxGroups: Math.max(0, ...bucketRows.map((row) => row.groups)),
      };
    });
    return {
      ...variant,
      all: aggregate(allRows),
      subset: aggregate(subsetRows),
      byBucket,
    };
  }),
  rows,
};

const CHOSEN = {
  keyMode: "directory",
  maxFilesPerGroup: 5,
  maxGroupChars: 120_000,
  maxGroups: 16,
  contextSummaryChars: 8_000,
};

const chosenPlans = [];
for (const inst of instances) {
  try {
    const plan = planGroups(inst.diff, CHOSEN);
    chosenPlans.push({
      instance_id: inst.id,
      files: inst.files,
      bucket: inst.bucket,
      subset: inst.subset,
      oldShards: planShards(inst.diff, {
        maxShardChars: 120_000,
        maxShards: 12,
        contextSummaryChars: 8_000,
      }).shards.length,
      groups: plan.groups.map((group) => ({
        index: group.index,
        key: group.key,
        files: group.files,
        chars: group.chars,
        blockIndexes: group.blockIndexes,
        truncated: group.truncated.length,
        summaryChars: group.otherFilesSummary.length,
      })),
    });
  } catch (error) {
    chosenPlans.push({ instance_id: inst.id, files: inst.files, bucket: inst.bucket, subset: inst.subset, error: String(error) });
  }
}
const chosenCounts = chosenPlans.filter((plan) => plan.error === undefined).map((plan) => plan.groups.length);
summary.chosen = {
  limits: CHOSEN,
  totalGroups: chosenCounts.reduce((a, b) => a + b, 0),
  meanGroups: mean(chosenCounts),
  medianGroups: median(chosenCounts),
  maxGroups: Math.max(0, ...chosenCounts),
  multiGroupSamples: chosenCounts.filter((count) => count > 1).length,
  overMaxGroupsSamples: chosenCounts.filter((count) => count > CHOSEN.maxGroups).length,
  errors: chosenPlans.filter((plan) => plan.error !== undefined).length,
};
const chosenSubsetCounts = chosenPlans
  .filter((plan) => plan.subset && plan.error === undefined)
  .map((plan) => plan.groups.length);
summary.chosen.subset = {
  totalGroups: chosenSubsetCounts.reduce((a, b) => a + b, 0),
  meanGroups: mean(chosenSubsetCounts),
  medianGroups: median(chosenSubsetCounts),
  maxGroups: Math.max(0, ...chosenSubsetCounts),
};

fs.mkdirSync(OUT_DIR, { recursive: true });
const { rows: _variantRows, ...summaryForFile } = summary;
fs.writeFileSync(path.join(OUT_DIR, "grouping-plan.json"), JSON.stringify(summaryForFile, null, 2), "utf8");
fs.writeFileSync(
  path.join(OUT_DIR, "group-plan-audit.json"),
  JSON.stringify(
    {
      generatedAt: summary.generatedAt,
      limits: CHOSEN,
      stats: summary.chosen,
      instances: chosenPlans,
    },
    null,
    2,
  ),
  "utf8",
);

const lines = [];
lines.push("# M-02 Stage 0：零模型分组计划分布");
lines.push("");
lines.push(`- 数据：${instances.length} 条实际送审 diff（其中固定子集 ${instances.filter((i) => i.subset).length} 条）`);
lines.push(`- 输入：${RUN_DIR}`);
lines.push(`- 当前 shard：${summary.current.all.totalGroups} 组 / ${summary.current.all.samples} 条，多组样本 ${summary.current.all.multiGroupSamples} 条`);
lines.push("");
lines.push("## 91 条：分组变体");
lines.push("");
lines.push("| 变体 | 总组数 | 均值/样本 | 中位数 | 最大/样本 | 多组样本 | >12 组样本 | 最大文件/组 | 最大字符/组 | >5 文件组 | 截取 | 输入开销 |");
lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
lines.push(
  `| 当前 shard | ${summary.current.all.totalGroups} | ${summary.current.all.meanGroups.toFixed(2)} | ${summary.current.all.medianGroups} | ${summary.current.all.maxGroups} | ${summary.current.all.multiGroupSamples} | ${summary.current.all.overMaxGroupsSamples} | — | — | — | — | 1.00x |`,
);
for (const variant of summary.variants) {
  const a = variant.all;
  lines.push(
    `| ${variant.name} | ${a.totalGroups} | ${a.meanGroups.toFixed(2)} | ${a.medianGroups} | ${a.maxGroups} | ${a.multiGroupSamples} | ${a.overMaxGroupsSamples} | ${a.maxFilesPerGroup} | ${a.maxCharsPerGroup} | ${a.groupsOver5Files} | ${a.truncations} | ${a.overheadRatio.toFixed(2)}x |`,
  );
}
lines.push("");
lines.push("## 34 条固定子集：分组变体");
lines.push("");
lines.push("| 变体 | 总组数 | 均值/样本 | 中位数 | 最大/样本 | 多组样本 | >12 组样本 | 最大文件/组 | 最大字符/组 | >5 文件组 | 截取 | 输入开销 |");
lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
lines.push(
  `| 当前 shard | ${summary.current.subset.totalGroups} | ${summary.current.subset.meanGroups.toFixed(2)} | ${summary.current.subset.medianGroups} | ${summary.current.subset.maxGroups} | ${summary.current.subset.multiGroupSamples} | ${summary.current.subset.overMaxGroupsSamples} | — | — | — | — | 1.00x |`,
);
for (const variant of summary.variants) {
  const a = variant.subset;
  lines.push(
    `| ${variant.name} | ${a.totalGroups} | ${a.meanGroups.toFixed(2)} | ${a.medianGroups} | ${a.maxGroups} | ${a.multiGroupSamples} | ${a.overMaxGroupsSamples} | ${a.maxFilesPerGroup} | ${a.maxCharsPerGroup} | ${a.groupsOver5Files} | ${a.truncations} | ${a.overheadRatio.toFixed(2)}x |`,
  );
}
lines.push("");
lines.push("## 分档平均组数（91 条，选中变体）");
lines.push("");
const selected = summary.variants.filter((variant) =>
  ["diff-order-files5", "directory-files5", "language-files5", "directory-files10", "directory-files10-chars60000"].includes(
    variant.name,
  ),
);
lines.push(`| 变体 | ${BUCKETS.map((bucket) => bucket.key).join(" | ")} |`);
lines.push(`|---|${BUCKETS.map(() => "---:").join("|")}|`);
for (const variant of selected) {
  lines.push(
    `| ${variant.name} | ${variant.byBucket.map((bucket) => `${bucket.meanGroups.toFixed(2)}（${bucket.samples}）`).join(" | ")} |`,
  );
}
lines.push("");
lines.push("## 推荐默认：directory-files5");
lines.push("");
lines.push("```json");
lines.push(JSON.stringify(CHOSEN, null, 2));
lines.push("```");
lines.push("");
lines.push(
  `- 91 条：${summary.chosen.totalGroups} 组，均值 ${summary.chosen.meanGroups.toFixed(2)} / 样本，中位数 ${summary.chosen.medianGroups}，最大 ${summary.chosen.maxGroups}；多组样本 ${summary.chosen.multiGroupSamples}；超过 maxGroups=${CHOSEN.maxGroups} 的样本 ${summary.chosen.overMaxGroupsSamples}`,
);
lines.push(
  `- 34 条子集：${summary.chosen.subset.totalGroups} 组，均值 ${summary.chosen.subset.meanGroups.toFixed(2)} / 样本，中位数 ${summary.chosen.subset.medianGroups}，最大 ${summary.chosen.subset.maxGroups}`,
);
lines.push("- 选择理由：每组最多 5 文件，6–10 档开始拆组；21+ 平均 8.75 组，仍不超过 12；输入开销约 1.08x。");
lines.push("- `group-plan-audit.json` 保存每条样本的组号、文件、字符、blockIndexes、截取数与摘要字符，供 M-03 直接消费；不含 diff 全文。");
lines.push("");
lines.push("## 备注");
lines.push("");
lines.push("- 当前 shard 只按 120k 字符触发；实际送审 diff 最大 80,730 字符，所以全部为 1 片。");
lines.push("- 分组变体的组数主要由 maxFilesPerGroup 决定；字符上限在 40k–120k 之间影响很小。");
lines.push("- 输入开销 = 各组 diff 字符 + otherFilesSummary 字符，相对原始 diff；组越细，摘要重复越多。");
lines.push("- 截取为 0 表示当前数据没有单文件超 maxGroupChars；截取路径由单测覆盖。");

fs.writeFileSync(path.join(OUT_DIR, "grouping-plan.md"), lines.join("\n") + "\n", "utf8");
process.stdout.write(lines.join("\n") + "\n");
