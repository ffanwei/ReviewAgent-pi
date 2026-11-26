#!/usr/bin/env node
/**
 * 11–20 回退的组级归因：
 * 1) GT 密度、GT 落在 candidate / not-reached hunk 的覆盖差
 * 2) 每个 group 的产出（findings、命中意见、覆盖 GT、重复）与组大小
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = "D:/Project/ReviewAgent-pi";
const BASE = "D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile34/reviewpi";
const ON_DIR = path.join(BASE, "exp-multifile-recall-M03-stage2-20261124");
const OFF_DIR = path.join(BASE, "exp-multifile-recall-M03-stage2-off-20261124");
const MANIFEST = path.join(
  ROOT,
  "bench/experiments/exp-multifile-recall-M05-stage0-20261124/subset-manifest.json",
);
const OUT_DIR = path.join(ROOT, "bench/experiments/exp-multifile-recall-M03-stage2-20261124");
const ROUND_FILE = path.join(ON_DIR, "metrics_claude_20261124_152659_round_1.json");

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : "—");

const round = readJson(ROUND_FILE);
const metricsById = new Map(round.eval_res.map((row) => [row.instance_id, row]));
const manifest = readJson(MANIFEST);
const bucketById = new Map(manifest.instances.map((row) => [row.instance_id, row.bucket]));

function hunkStatusAt(audit, file, line) {
  for (const entry of audit.coverage?.files ?? []) {
    if (entry.file !== file) continue;
    for (const hunk of entry.hunks ?? []) {
      for (const side of ["new", "old"]) {
        const start = hunk[side]?.start;
        const count = hunk[side]?.count;
        if (typeof start === "number" && typeof count === "number" && count > 0) {
          if (line >= start && line <= start + count - 1) return hunk.status ?? "unknown";
        }
      }
    }
  }
  return "out-of-hunk";
}

function duplicateCount(findings) {
  const seen = [];
  let near = 0;
  for (const finding of findings) {
    const line = Number(finding.line ?? 0);
    if (seen.some((other) => other.path === finding.file && Math.abs(other.line - line) <= 2)) {
      near += 1;
    }
    seen.push({ path: finding.file, line });
  }
  return near;
}

function loadInstance(id) {
  const result = readJson(path.join(ON_DIR, `${id}.json`));
  const audit = readJson(result.audit_path);
  const metrics = metricsById.get(id);
  const gt = metrics.comments ?? [];
  const generated = metrics.generated_comments ?? [];
  const findings = audit.findings ?? [];
  const shards = audit.shards ?? [];
  const groups = shards.length
    ? shards.map((shard) => ({
        index: shard.index,
        files: shard.filePaths ?? [],
        truncated: Boolean(shard.truncated),
        complete: shard.complete !== false,
      }))
    : [{ index: 1, files: (audit.coverage?.files ?? []).map((entry) => entry.file), truncated: false, complete: true }];
  const pathToGroup = new Map();
  for (const group of groups) for (const file of group.files) pathToGroup.set(file, group.index);
  return { id, audit, gt, generated, findings, groups, pathToGroup };
}

const gtByStatus = new Map(); // `${bucket}:${source}:${status}` -> {gt, covered}
function addGt(bucket, source, status, covered) {
  const key = `${bucket}\u0000${source}\u0000${status}`;
  const acc = gtByStatus.get(key) ?? { gt: 0, covered: 0 };
  acc.gt += 1;
  acc.covered += covered ? 1 : 0;
  gtByStatus.set(key, acc);
}

const groupRows = [];
const instanceRows = [];
const hunksByBucket = new Map();
for (const { instance_id: id } of manifest.instances) {
  const bucket = bucketById.get(id);
  const on = loadInstance(id);
  hunksByBucket.set(bucket, (hunksByBucket.get(bucket) ?? 0) + (on.audit.coverage?.counts?.hunks ?? 0));
  const offResult = readJson(path.join(OFF_DIR, `${id}.json`));
  const offAudit = readJson(offResult.audit_path);
  const offMetrics = JSON.parse(
    fs.readFileSync(
      path.join(OFF_DIR, "metrics_claude_20261124_141827_round_1.json"),
      "utf8",
    ),
  ).eval_res.find((row) => row.instance_id === id);

  // GT hunk status / coverage
  for (const [source, audit, comments] of [
    ["on", on.audit, on.gt],
    ["off", offAudit, offMetrics.comments ?? []],
  ]) {
    for (const comment of comments) {
      const status = hunkStatusAt(audit, comment.path, comment.from_line);
      addGt(bucket, source, status, Boolean(comment.file_semantic_match));
    }
  }

  // 组级产出
  const generatedByGroup = new Map();
  const coveredByGroup = new Map();
  for (const group of on.groups) {
    generatedByGroup.set(group.index, { generated: 0, matchedComments: 0 });
    coveredByGroup.set(group.index, new Set());
  }
  for (const gen of on.generated) {
    const groupIndex = on.pathToGroup.get(gen.path) ?? -1;
    if (!generatedByGroup.has(groupIndex)) generatedByGroup.set(groupIndex, { generated: 0, matchedComments: 0 });
    const acc = generatedByGroup.get(groupIndex);
    acc.generated += 1;
    if ((gen.matched_gt_indices ?? []).length > 0) acc.matchedComments += 1;
    if (!coveredByGroup.has(groupIndex)) coveredByGroup.set(groupIndex, new Set());
    for (const index of gen.matched_gt_indices ?? []) {
      const gtGroup = on.pathToGroup.get(on.gt[index]?.path) ?? -1;
      if (gtGroup === groupIndex) coveredByGroup.get(groupIndex).add(index);
    }
  }
  const gtByGroup = new Map();
  for (let index = 0; index < on.gt.length; index += 1) {
    const comment = on.gt[index];
    const groupIndex = on.pathToGroup.get(comment.path) ?? -1;
    if (!gtByGroup.has(groupIndex)) gtByGroup.set(groupIndex, { gt: 0, covered: 0 });
    const acc = gtByGroup.get(groupIndex);
    acc.gt += 1;
    if (comment.file_semantic_match) acc.covered += 1;
  }
  for (const group of on.groups) {
    const gen = generatedByGroup.get(group.index) ?? { generated: 0, matchedComments: 0 };
    const covered = coveredByGroup.get(group.index) ?? new Set();
    const gt = gtByGroup.get(group.index) ?? { gt: 0, covered: 0 };
    const groupFindings = on.findings.filter((finding) => on.pathToGroup.get(finding.file) === group.index);
    groupRows.push({
      id,
      bucket,
      size: group.files.length,
      generated: gen.generated,
      matchedComments: gen.matchedComments,
      coveredGt: covered.size,
      gt: gt.gt,
      gtCovered: gt.covered,
      findings: groupFindings.length,
      near: duplicateCount(groupFindings),
      truncated: group.truncated,
    });
  }
  instanceRows.push({
    id,
    bucket,
    onGroups: on.groups.length,
    onFiles: on.groups.reduce((n, group) => n + group.files.length, 0),
    onFindings: on.findings.length,
    offFindings: (offAudit.findings ?? []).length,
  });
}

function aggregateGroups(rows) {
  return {
    groups: rows.length,
    generated: rows.reduce((n, row) => n + row.generated, 0),
    matchedComments: rows.reduce((n, row) => n + row.matchedComments, 0),
    coveredGt: rows.reduce((n, row) => n + row.coveredGt, 0),
    gt: rows.reduce((n, row) => n + row.gt, 0),
    gtCovered: rows.reduce((n, row) => n + row.gtCovered, 0),
    findings: rows.reduce((n, row) => n + row.findings, 0),
    near: rows.reduce((n, row) => n + row.near, 0),
    empty: rows.filter((row) => row.generated === 0).length,
    zeroMatched: rows.filter((row) => row.matchedComments === 0).length,
    zeroGt: rows.filter((row) => row.gtCovered === 0).length,
  };
}

const buckets = ["6-10", "11-20", "21+"].map((bucket) => {
  const rows = groupRows.filter((row) => row.bucket === bucket);
  const sizes = ["1", "2", "3-4", "5"].map((label) => {
    const [lo, hi] = label.includes("-")
      ? label.split("-").map(Number)
      : [Number(label), Number(label)];
    return { label, ...aggregateGroups(rows.filter((row) => row.size >= lo && row.size <= hi)) };
  });
  return { bucket, total: aggregateGroups(rows), sizes };
});

function statusTable(bucket, source) {
  const out = {};
  for (const status of ["candidate", "not-reached", "out-of-hunk", "unknown", "no-issue"]) {
    out[status] = gtByStatus.get(`${bucket}\u0000${source}\u0000${status}`) ?? { gt: 0, covered: 0 };
  }
  return out;
}

const lines = [];
lines.push("# 11–20 档回退：组级与覆盖归因");
lines.push("");
lines.push("> 数据：group-only round1 标签 + 审计分组；off 用同批 M-01 审计与 3 轮中的 round1。");
lines.push("");
lines.push("## GT 落在什么状态的 hunk（覆盖率）");
lines.push("");
lines.push("| 档位 | 来源 | candidate | not-reached | out-of-hunk | GT/文件 | GT/hunk |");
lines.push("|---|---|---:|---:|---:|---:|---:|");
for (const bucket of ["6-10", "11-20", "21+"]) {
  for (const source of ["on", "off"]) {
    const table = statusTable(bucket, source);
    const gt = Object.values(table).reduce((n, value) => n + value.gt, 0);
    const files = instanceRows
      .filter((row) => row.bucket === bucket)
      .reduce((n, row) => n + row.onFiles, 0);
    const hunks = hunksByBucket.get(bucket) ?? 0;
    const fmt = (entry) =>
      entry.gt ? `${entry.covered}/${entry.gt}（${pct(entry.covered, entry.gt)}）` : "0/0";
    lines.push(
      `| ${bucket} | ${source} | ${fmt(table.candidate)} | ${fmt(table["not-reached"])} | ${fmt(table["out-of-hunk"])} | ${(gt / files).toFixed(2)} | ${hunks ? (gt / hunks).toFixed(2) : "—"} |`,
    );
  }
}
lines.push("");
lines.push("## 组产出");
lines.push("");
lines.push("| 档位 | 组数 | 生成 | 命中意见 | 覆盖 GT | 组均命中意见 | 零命中组 | 零覆盖组 | findings | ±2 行重复 |");
lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
for (const entry of buckets) {
  const t = entry.total;
  lines.push(
    `| ${entry.bucket} | ${t.groups} | ${t.generated} | ${t.matchedComments} | ${t.coveredGt} | ${(t.matchedComments / t.groups).toFixed(2)} | ${pct(t.zeroMatched, t.groups)} | ${pct(t.zeroGt, t.groups)} | ${t.findings} | ${t.near} |`,
  );
}
lines.push("");
lines.push("## 按组大小（11–20）");
lines.push("");
lines.push("| 组大小 | 组数 | 生成 | 命中意见 | 覆盖 GT | 命中/生成 | 零命中组 | findings | 重复 |");
lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|");
for (const entry of buckets.find((row) => row.bucket === "11-20").sizes) {
  lines.push(
    `| ${entry.label} | ${entry.groups} | ${entry.generated} | ${entry.matchedComments} | ${entry.coveredGt} | ${pct(entry.matchedComments, entry.generated)} | ${pct(entry.zeroMatched, entry.groups)} | ${entry.findings} | ${entry.near} |`,
  );
}
lines.push("");
lines.push("## 按组大小（6–10）");
lines.push("");
lines.push("| 组大小 | 组数 | 生成 | 命中意见 | 覆盖 GT | 命中/生成 | 零命中组 | findings | 重复 |");
lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|");
for (const entry of buckets.find((row) => row.bucket === "6-10").sizes) {
  lines.push(
    `| ${entry.label} | ${entry.groups} | ${entry.generated} | ${entry.matchedComments} | ${entry.coveredGt} | ${pct(entry.matchedComments, entry.generated)} | ${pct(entry.zeroMatched, entry.groups)} | ${entry.findings} | ${entry.near} |`,
  );
}

const report = {
  generatedAt: new Date().toISOString(),
  buckets,
  gtByStatus: [...gtByStatus.entries()].map(([key, value]) => {
    const [bucket, source, status] = key.split("\u0000");
    return { bucket, source, status, ...value };
  }),
  groupRows,
  instanceRows,
};
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, "analyze-11-20-groups.json"), JSON.stringify(report, null, 2), "utf8");
fs.writeFileSync(path.join(OUT_DIR, "analyze-11-20-groups.md"), lines.join("\n") + "\n", "utf8");
process.stdout.write(lines.join("\n") + "\n");
