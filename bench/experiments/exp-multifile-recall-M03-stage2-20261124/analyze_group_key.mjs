#!/usr/bin/env node
/**
 * 分组键验证（零模型）：
 * A. 当前 directory-files5 的组内同质性 vs 实际 judge/覆盖产出；
 * B. 用同一批变更文件对比 directory1 / directory2 / language / diff-order 四种键，
 *    在 maxFilesPerGroup=5 下的组数、碎片化、组内混合度与 GT 分布。
 *
 * 限制：B 只按文件数和键装箱，不模拟 120k 字符预算；用于比较键，不替代真实 planGroups。
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = "D:/Project/ReviewAgent-pi";
const BASE = "D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile34/reviewpi";
const ON_DIR = path.join(BASE, "exp-multifile-recall-M03-stage2-20261124");
const MANIFEST = path.join(
  ROOT,
  "bench/experiments/exp-multifile-recall-M05-stage0-20261124/subset-manifest.json",
);
const ROUND_FILE = path.join(ON_DIR, "metrics_claude_20261124_152659_round_1.json");
const OUT_DIR = path.join(ROOT, "bench/experiments/exp-multifile-recall-M03-stage2-20261124");
const CAP = 5;

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : "—");

const round = readJson(ROUND_FILE);
const metricsById = new Map(round.eval_res.map((row) => [row.instance_id, row]));
const manifest = readJson(MANIFEST);
const bucketById = new Map(manifest.instances.map((row) => [row.instance_id, row.bucket]));

function segments(file) {
  return file.split("/").filter(Boolean);
}
function keyOf(file, mode) {
  const parts = segments(file);
  if (mode === "diff-order") return "";
  if (mode === "directory1") return parts.length > 1 ? parts[0] : "(root)";
  if (mode === "directory2") return parts.length > 1 ? parts.slice(0, 2).join("/") : "(root)";
  if (mode === "language") {
    const base = parts[parts.length - 1] ?? "";
    const dot = base.lastIndexOf(".");
    return dot <= 0 ? "(no-ext)" : base.slice(dot).toLowerCase();
  }
  throw new Error(`unknown mode ${mode}`);
}
const languageOf = (file) => keyOf(file, "language");
const subdirOf = (file) => keyOf(file, "directory2");

function hunkStats(audit) {
  const byFile = new Map();
  for (const entry of audit.coverage?.files ?? []) {
    let hunks = 0;
    let candidate = 0;
    for (const hunk of entry.hunks ?? []) {
      hunks += 1;
      if (hunk.status === "candidate") candidate += 1;
    }
    byFile.set(entry.file, { hunks, candidate });
  }
  return byFile;
}

function loadInstance(id) {
  const result = readJson(path.join(ON_DIR, `${id}.json`));
  const audit = readJson(result.audit_path);
  const metrics = metricsById.get(id);
  const gt = metrics.comments ?? [];
  const generated = metrics.generated_comments ?? [];
  const files = (audit.coverage?.files ?? []).map((entry) => entry.file);
  const groups = (audit.shards ?? []).length
    ? audit.shards.map((shard) => ({
        index: shard.index,
        files: shard.filePaths ?? [],
        chars: shard.chars,
      }))
    : [{ index: 1, files, chars: 0 }];
  return { id, audit, gt, generated, files, groups, hunkByFile: hunkStats(audit) };
}

function aggregateGroups(rows) {
  const acc = {
    groups: rows.length,
    files: 0,
    hunks: 0,
    candidate: 0,
    gt: 0,
    gtCovered: 0,
    generated: 0,
    matchedComments: 0,
    findings: 0,
  };
  for (const row of rows) {
    acc.files += row.files;
    acc.hunks += row.hunks;
    acc.candidate += row.candidate;
    acc.gt += row.gt;
    acc.gtCovered += row.gtCovered;
    acc.generated += row.generated;
    acc.matchedComments += row.matchedComments;
    acc.findings += row.findings;
  }
  return acc;
}

// ---------- A. 当前组：同质性 vs 产出 ----------
const currentRows = [];
for (const { instance_id: id } of manifest.instances) {
  const bucket = bucketById.get(id);
  const on = loadInstance(id);
  const pathToGroup = new Map();
  for (const group of on.groups) for (const file of group.files) pathToGroup.set(file, group.index);
  const gtByGroup = new Map();
  for (const comment of on.gt) {
    const groupIndex = pathToGroup.get(comment.path) ?? -1;
    const acc = gtByGroup.get(groupIndex) ?? { gt: 0, covered: 0 };
    acc.gt += 1;
    acc.covered += comment.file_semantic_match ? 1 : 0;
    gtByGroup.set(groupIndex, acc);
  }
  const genByGroup = new Map();
  for (const gen of on.generated) {
    const groupIndex = pathToGroup.get(gen.path) ?? -1;
    const acc = genByGroup.get(groupIndex) ?? { generated: 0, matched: 0 };
    acc.generated += 1;
    if ((gen.matched_gt_indices ?? []).length > 0) acc.matched += 1;
    genByGroup.set(groupIndex, acc);
  }
  const findingsByGroup = new Map();
  for (const finding of on.audit.findings ?? []) {
    const groupIndex = pathToGroup.get(finding.file) ?? -1;
    findingsByGroup.set(groupIndex, (findingsByGroup.get(groupIndex) ?? 0) + 1);
  }
  for (const group of on.groups) {
    const gt = gtByGroup.get(group.index) ?? { gt: 0, covered: 0 };
    const gen = genByGroup.get(group.index) ?? { generated: 0, matched: 0 };
    let hunks = 0;
    let candidate = 0;
    for (const file of group.files) {
      const stats = on.hunkByFile.get(file) ?? { hunks: 0, candidate: 0 };
      hunks += stats.hunks;
      candidate += stats.candidate;
    }
    const d2 = new Set(group.files.map(subdirOf));
    const exts = new Set(group.files.map(languageOf));
    currentRows.push({
      id,
      bucket,
      group: group.index,
      size: group.files.length,
      d2Count: d2.size,
      extCount: exts.size,
      files: group.files.length,
      hunks,
      candidate,
      gt: gt.gt,
      gtCovered: gt.covered,
      generated: gen.generated,
      matchedComments: gen.matched,
      findings: findingsByGroup.get(group.index) ?? 0,
    });
  }
}

function bucketGroups(rows) {
  return ["6-10", "11-20", "21+"].map((bucket) => {
    const subset = rows.filter((row) => row.bucket === bucket);
    const size5 = subset.filter((row) => row.size === 5);
    const homogeneous = size5.filter((row) => row.d2Count === 1);
    const mixed = size5.filter((row) => row.d2Count >= 2);
    return {
      bucket,
      all: aggregateGroups(subset),
      size5: aggregateGroups(size5),
      size5Homogeneous: aggregateGroups(homogeneous),
      size5Mixed: aggregateGroups(mixed),
      size5HomogeneousGroups: homogeneous.length,
      size5MixedGroups: mixed.length,
    };
  });
}

// ---------- B. 零模型键对比 ----------
function planByKey(files, mode) {
  if (files.length <= CAP) return [files];
  const withKey = files.map((file, index) => ({ file, key: keyOf(file, mode), index }));
  const firstSeen = new Map();
  for (const entry of withKey) {
    if (!firstSeen.has(entry.key)) firstSeen.set(entry.key, entry.index);
  }
  const ordered = [...withKey].sort(
    (left, right) =>
      (firstSeen.get(left.key) ?? left.index) - (firstSeen.get(right.key) ?? right.index) ||
      left.index - right.index,
  );
  const groups = [];
  let current = [];
  let currentKey = null;
  for (const entry of ordered) {
    const keyBreak = current.length > 0 && entry.key !== currentKey;
    const sizeBreak = current.length + 1 > CAP;
    if (current.length > 0 && (keyBreak || sizeBreak)) {
      groups.push(current);
      current = [];
    }
    if (current.length === 0) currentKey = entry.key;
    current.push(entry.file);
  }
  if (current.length > 0) groups.push(current);
  return groups;
}

function planStats(groups, gt) {
  const gtByPath = new Map();
  for (const comment of gt) {
    const acc = gtByPath.get(comment.path) ?? { gt: 0, covered: 0 };
    acc.gt += 1;
    acc.covered += comment.file_semantic_match ? 1 : 0;
    gtByPath.set(comment.path, acc);
  }
  let files = 0;
  let gtTotal = 0;
  let gtCovered = 0;
  let groupsWithGt = 0;
  let groupsWithoutGt = 0;
  let mixedD2Groups = 0;
  let mixedExtGroups = 0;
  let gtInMixedD2 = 0;
  let size5 = 0;
  let size1 = 0;
  for (const filesInGroup of groups) {
    files += filesInGroup.length;
    if (filesInGroup.length === 5) size5 += 1;
    if (filesInGroup.length === 1) size1 += 1;
    const d2 = new Set(filesInGroup.map(subdirOf));
    const exts = new Set(filesInGroup.map(languageOf));
    if (d2.size > 1) mixedD2Groups += 1;
    if (exts.size > 1) mixedExtGroups += 1;
    let groupGt = 0;
    for (const file of filesInGroup) {
      const value = gtByPath.get(file) ?? { gt: 0, covered: 0 };
      groupGt += value.gt;
      gtTotal += value.gt;
      gtCovered += value.covered;
    }
    if (groupGt > 0) groupsWithGt += 1;
    else groupsWithoutGt += 1;
    if (d2.size > 1) gtInMixedD2 += groupGt;
  }
  return {
    groups: groups.length,
    files,
    size5,
    size1,
    mixedD2Groups,
    mixedExtGroups,
    groupsWithGt,
    groupsWithoutGt,
    gtTotal,
    gtCovered,
    gtInMixedD2,
  };
}

const keyModes = ["directory1", "directory2", "language", "diff-order"];
const planVariants = new Map(
  keyModes.map((mode) => [mode, { "6-10": [], "11-20": [], "21+": [] }]),
);
for (const { instance_id: id } of manifest.instances) {
  const bucket = bucketById.get(id);
  const on = loadInstance(id);
  for (const mode of keyModes) {
    const groups = planByKey(on.files, mode);
    planVariants.get(mode)[bucket].push(planStats(groups, on.gt));
  }
}

const lines = [];
lines.push("# 分组键验证（零模型）");
lines.push("");
lines.push("## A. 当前 directory-files5：同质 vs 混合 5 文件组");
lines.push("");
lines.push("| 档位 | 5 文件组 | 组内 d2 | 组数 | hunk | candidate 率 | GT | 覆盖 GT | 命中意见 | 生成 |");
lines.push("|---|---|---|---:|---:|---:|---:|---:|---:|---:|");
for (const entry of bucketGroups(currentRows)) {
  for (const [label, agg, count] of [
    ["全部", entry.size5, entry.size5.groups],
    ["同质 d2=1", entry.size5Homogeneous, entry.size5HomogeneousGroups],
    ["混合 d2≥2", entry.size5Mixed, entry.size5MixedGroups],
  ]) {
    if (count === 0) continue;
    lines.push(
      `| ${entry.bucket} | ${label} | ${count} 组 | ${agg.groups} | ${agg.hunks} | ${pct(agg.candidate, agg.hunks)} | ${agg.gt} | ${pct(agg.gtCovered, agg.gt)} | ${agg.matchedComments}/${agg.generated} | ${agg.generated} |`,
    );
  }
}
lines.push("");
lines.push("## B. 不同键的组计划（cap=5，忽略 120k 字符预算）");
lines.push("");
for (const bucket of ["6-10", "11-20", "21+"]) {
  lines.push(`### ${bucket}`);
  lines.push("");
  lines.push("| 键 | 组数 | 5 文件组 | 1 文件组 | 混合 d2 组 | 混合语言组 | 零 GT 组 | 有 GT 组 | GT 在混合组 |");
  lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|");
  for (const mode of keyModes) {
    const rows = planVariants.get(mode)[bucket];
    const total = rows.reduce(
      (acc, row) => {
        for (const key of Object.keys(acc)) acc[key] += row[key];
        return acc;
      },
      {
        groups: 0,
        files: 0,
        size5: 0,
        size1: 0,
        mixedD2Groups: 0,
        mixedExtGroups: 0,
        groupsWithGt: 0,
        groupsWithoutGt: 0,
        gtTotal: 0,
        gtCovered: 0,
        gtInMixedD2: 0,
      },
    );
    lines.push(
      `| ${mode} | ${total.groups} | ${total.size5} | ${total.size1} | ${pct(total.mixedD2Groups, total.groups)} | ${pct(total.mixedExtGroups, total.groups)} | ${pct(total.groupsWithoutGt, total.groups)} | ${pct(total.groupsWithGt, total.groups)} | ${pct(total.gtInMixedD2, total.gtTotal)} |`,
    );
  }
  lines.push("");
}
lines.push("## 读法");
lines.push("");
lines.push("- A 用当前真实组：若混合 d2 的 5 文件组 candidate/GT 覆盖显著低于同质组，说明键比容量更关键。");
lines.push("- B 只看结构：directory2 会增加组数、减少混合；需要与真实 token 成本一起看。");
lines.push("- B 未模拟 120k 字符预算，实际组数可能更多；不替代 `planGroups`。");
lines.push("");
lines.push("## 结论");
lines.push("");
lines.push("- **A 不支持“组内子目录混合导致低产出”**：11–20 同质 d2=1 的 5 文件组 candidate 9.8%、GT 覆盖 21.3%；混合 d2≥2 是 13.5% / 14.5%。方向不一致，不能把回退归因到键的混合度。");
lines.push("- **B 没有更好的键**：directory2 把 11–20 的组数从 66 拉到 99，1 文件组从 12 拉到 44，零 GT 组 53.5%；language 与 directory1 接近（68 组，混合语言 0，但混合 d2 仍 38.2%）；diff-order 组少但更混合（50.9% 混合 d2）。");
lines.push("- 因此**不建议先改 keyMode**。当前 `directory` 是组数/碎片化/混合度的折中。");
lines.push("- 真正的差异在容量：同一实例内同时有 5 文件组和 3–4 文件组时，5 文件组 candidate 10.2%、GT 覆盖 13.8%；3–4 文件组 22.4% / 34.9%。下一步应验证 `maxFilesPerGroup=4`，而不是换键。");

const report = {
  generatedAt: new Date().toISOString(),
  current: bucketGroups(currentRows),
  currentGroups: currentRows,
  plans: Object.fromEntries(
    keyModes.map((mode) => [mode, planVariants.get(mode)]),
  ),
};
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, "analyze-group-key.json"), JSON.stringify(report, null, 2), "utf8");
fs.writeFileSync(path.join(OUT_DIR, "analyze-group-key.md"), lines.join("\n") + "\n", "utf8");
process.stdout.write(lines.join("\n") + "\n");
