#!/usr/bin/env node
/**
 * Candidate 未报归因（零模型，M-04 前置诊断）。
 *
 * 只看 coverage 账本里 status=candidate 的 hunk：这些 hunk 已经有 finding，
 * 但 judge 仍未覆盖其中的 GT。按 candidate hunk 内的 GT 数 / finding 数 /
 * 命中数拆成可行动的类别：
 *   - one-finding-multiple-gt：一个 hunk 有多条 GT，但只报了一条 finding
 *   - wrong-issue-single：一个 hunk 一条 GT、一条 finding，但完全没命中
 *   - multiple-findings-none-match：多条 finding 都没命中
 *   - partial-multiple：多条 finding 命中了一部分，仍漏
 *   - candidate-no-finding：账本 candidate 但审计里找不到对应 finding（异常）
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = "D:/Project/ReviewAgent-pi";
const DIR =
  "D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile34/reviewpi/exp-multifile-recall-M03-stage4-20261125";
const METRICS = path.join(DIR, "metrics_claude_20261125_chunkmerge_round_2.json");
const MANIFEST = path.join(
  ROOT,
  "bench/experiments/exp-multifile-recall-M05-stage0-20261124/subset-manifest.json",
);
const OUT_DIR = path.join(
  ROOT,
  "bench/experiments/exp-multifile-recall-M03-stage4-semantic-perfile-20261125",
);

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : "—");
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const norm = (p) => (p || "").replace(/\\/g, "/").replace(/^\.\//, "");

function hunkRange(hunk, side) {
  const range = side === "left" ? hunk.old : hunk.new;
  const fallback = side === "left" ? hunk.new : hunk.old;
  const chosen = range ?? fallback;
  if (!chosen) return null;
  const start = Number(chosen.start);
  const count = Number(chosen.count);
  return Number.isFinite(start) && Number.isFinite(count)
    ? [start, start + Math.max(count, 1) - 1]
    : null;
}

const overlaps = (a, b) => a[0] <= b[1] && b[0] <= a[1];

function commentRange(comment) {
  const from = Number(comment.from_line ?? comment.start_line ?? comment.line ?? 0);
  const to = Math.max(from, Number(comment.to_line ?? comment.end_line ?? from));
  return [from, to];
}

const metrics = readJson(METRICS);
const rowsById = new Map((metrics.eval_res ?? []).map((row) => [row.instance_id, row]));
const manifest = readJson(MANIFEST);
const bucketById = new Map(manifest.instances.map((row) => [row.instance_id, row.bucket]));
const ids = manifest.instances.map((row) => row.instance_id);

const totals = {
  candidateHunks: 0,
  candidateHunksWithGt: 0,
  candidateHunksWithMissedGt: 0,
  gtInCandidate: 0,
  gtCovered: 0,
  gtMissed: 0,
  findingsInCandidate: 0,
  candidateHunksZeroGt: 0,
};
const missedClass = {
  "none-match-single": 0,
  "none-match-multiple": 0,
  "partial-single": 0,
  "partial-multiple": 0,
  "candidate-no-finding": 0,
  other: 0,
};
const instances = [];

for (const id of ids) {
  const result = readJson(path.join(DIR, `${id}.json`));
  const audit = readJson(result.audit_path);
  const evalRow = rowsById.get(id);
  if (evalRow === undefined) throw new Error(`missing metrics ${id}`);
  const comments = (evalRow.comments ?? []).filter((comment) => comment.note);
  const findings = audit.findings ?? [];
  const coverageFiles = audit.coverage?.files ?? [];
  const instance = {
    id,
    bucket: bucketById.get(id),
    candidateHunks: 0,
    candidateHunksWithGt: 0,
    gt: 0,
    covered: 0,
    missed: 0,
    findings: 0,
    missedClass: {
      "none-match-single": 0,
      "none-match-multiple": 0,
      "partial-single": 0,
      "partial-multiple": 0,
      "candidate-no-finding": 0,
      other: 0,
    },
    hunks: [],
  };

  for (const fileEntry of coverageFiles) {
    const file = norm(fileEntry.file);
    for (const hunk of fileEntry.hunks ?? []) {
      if (hunk.status !== "candidate") continue;
      const range = hunkRange(hunk, "right");
      if (!range) continue;
      const gts = comments.filter((comment) => {
        if (norm(comment.path) !== file) return false;
        const side = comment.side === "left" ? "left" : "right";
        const commentHunkRange = hunkRange(hunk, side);
        return commentHunkRange !== null && overlaps(commentRange(comment), commentHunkRange);
      });
      const fds = findings.filter(
        (finding) =>
          norm(finding.file) === file &&
          Number(finding.line) >= range[0] &&
          Number(finding.line) <= range[1],
      );
      const covered = gts.filter((gt) => gt.file_semantic_match === true).length;
      const missed = gts.length - covered;

      totals.candidateHunks += 1;
      totals.findingsInCandidate += fds.length;
      instance.candidateHunks += 1;
      instance.findings += fds.length;
      if (gts.length === 0) {
        totals.candidateHunksZeroGt += 1;
      } else {
        totals.candidateHunksWithGt += 1;
        instance.candidateHunksWithGt += 1;
      }
      totals.gtInCandidate += gts.length;
      totals.gtCovered += covered;
      totals.gtMissed += missed;
      instance.gt += gts.length;
      instance.covered += covered;
      instance.missed += missed;

      if (missed > 0) {
        totals.candidateHunksWithMissedGt += 1;
        instance.hunks.push({
          id,
          bucket: instance.bucket,
          file,
          hunk: hunk.index,
          range,
          gt: gts.length,
          covered,
          missed,
          findings: fds.length,
          gtTitles: gts.filter((gt) => !gt.file_semantic_match).map((gt) => gt.note.slice(0, 120)),
        });
        let key;
        if (fds.length === 0) key = "candidate-no-finding";
        else if (covered === 0 && fds.length === 1) key = "none-match-single";
        else if (covered === 0 && fds.length >= 2) key = "none-match-multiple";
        else if (covered > 0 && fds.length === 1) key = "partial-single";
        else if (covered > 0 && fds.length >= 2) key = "partial-multiple";
        else key = "other";
        missedClass[key] = (missedClass[key] ?? 0) + missed;
        instance.missedClass[key] = (instance.missedClass[key] ?? 0) + missed;
      }
    }
  }
  instances.push(instance);
}

const byBucket = ["6-10", "11-20", "21+"].map((bucket) => {
  const subset = instances.filter((instance) => instance.bucket === bucket);
  const acc = {
    bucket,
    instances: subset.length,
    candidateHunks: 0,
    candidateHunksWithGt: 0,
    gt: 0,
    covered: 0,
    missed: 0,
    findings: 0,
    missedClass: {},
  };
  for (const instance of subset) {
    acc.candidateHunks += instance.candidateHunks;
    acc.candidateHunksWithGt += instance.candidateHunksWithGt;
    acc.gt += instance.gt;
    acc.covered += instance.covered;
    acc.missed += instance.missed;
    acc.findings += instance.findings;
    for (const [key, value] of Object.entries(instance.missedClass)) {
      acc.missedClass[key] = (acc.missedClass[key] ?? 0) + value;
    }
  }
  return acc;
});

const topHunks = instances
  .flatMap((instance) => instance.hunks)
  .sort((a, b) => b.missed - a.missed || b.gt - a.gt)
  .slice(0, 25);

const lines = [];
lines.push("# Stage 4 · candidate 未报归因");
lines.push("");
lines.push(`- 数据：${DIR}`);
lines.push(`- judge：${path.basename(METRICS)}（单轮）`);
lines.push("- 只看 status=candidate 的 hunk：这些 hunk 已有 finding，但 judge 未覆盖其中 GT。");
lines.push("");
lines.push("## 总览");
lines.push("");
lines.push(`- candidate hunk ${totals.candidateHunks} 个；含 GT 的 ${totals.candidateHunksWithGt}；含未报 GT 的 ${totals.candidateHunksWithMissedGt}`);
lines.push(`- candidate hunk 内 GT ${totals.gtInCandidate}，覆盖 ${totals.gtCovered}（${pct(totals.gtCovered, totals.gtInCandidate)}），未报 ${totals.gtMissed}`);
lines.push(`- candidate hunk 内 findings ${totals.findingsInCandidate}；平均每个 candidate hunk ${(totals.findingsInCandidate / totals.candidateHunks).toFixed(2)} 条`);
lines.push(`- 无 GT 的 candidate hunk ${totals.candidateHunksZeroGt}（${pct(totals.candidateHunksZeroGt, totals.candidateHunks)}）`);
lines.push("");
lines.push("## 未报 GT 的分类");
lines.push("");
lines.push("| 类别 | 未报 GT | 占比 | 含义 |");
lines.push("|---|---:|---:|---|");
const classMeaning = {
  "none-match-single": "一条 finding，但该 hunk 的 GT 一条都没命中",
  "none-match-multiple": "多条 finding，但该 hunk 的 GT 一条都没命中",
  "partial-single": "一条 finding 命中部分 GT，仍漏其他 GT",
  "partial-multiple": "多条 finding 命中部分 GT，仍漏其他 GT",
  "candidate-no-finding": "账本 candidate 但审计无对应 finding（异常）",
  other: "其他",
};
for (const [key, value] of Object.entries(missedClass).sort((a, b) => b[1] - a[1])) {
  lines.push(`| ${key} | ${value} | ${pct(value, totals.gtMissed)} | ${classMeaning[key] ?? ""} |`);
}
lines.push("");
lines.push("## 分档");
lines.push("");
lines.push("| 档位 | candidate hunk | 含 GT | GT | 覆盖 | 未报 | findings | 平均 findings/hunk | 单 finding 全未中 | 多 finding 全未中 | 单 finding 部分命中 | 多 finding 部分命中 |");
lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
for (const bucket of byBucket) {
  lines.push(
    `| ${bucket.bucket} | ${bucket.candidateHunks} | ${bucket.candidateHunksWithGt} | ${bucket.gt} | ${pct(bucket.covered, bucket.gt)} | ${bucket.missed} | ${bucket.findings} | ${(bucket.findings / bucket.candidateHunks).toFixed(2)} | ${bucket.missedClass["none-match-single"] ?? 0} | ${bucket.missedClass["none-match-multiple"] ?? 0} | ${bucket.missedClass["partial-single"] ?? 0} | ${bucket.missedClass["partial-multiple"] ?? 0} |`,
  );
}
lines.push("");
lines.push("## 判读");
lines.push("");
lines.push(`- candidate hunk 的 GT 覆盖只有 ${pct(totals.gtCovered, totals.gtInCandidate)}；${(totals.findingsInCandidate / totals.candidateHunks).toFixed(2)} 条 findings/hunk，而 GT 是 ${(totals.gtInCandidate / totals.candidateHunksWithGt).toFixed(2)} 条/含 GT 的 hunk。`);
lines.push(`- **${pct((missedClass["partial-single"] + missedClass["partial-multiple"]), totals.gtMissed)} 的未报 GT 属于“命中了一部分，仍漏其他”**：同一 hunk 有多个 GT，模型报了 1–2 条就停。`);
lines.push(`- **${pct((missedClass["none-match-single"] + missedClass["none-match-multiple"]), totals.gtMissed)} 的未报 GT 是“finding 与该 hunk 的 GT 完全不对应”**：抽查多为模型报了同 hunk 的另一个问题；不是多报一条就能解决。`);
lines.push(`- **${pct(totals.candidateHunksZeroGt, totals.candidateHunks)} 的 candidate hunk 没有 GT**：候选产出有相当一部分落在 GT 之外，precision 仍是独立杠杆。`);
lines.push("- 因此下一步不是再做 no-issue/回执，而是二选一或并行：");
lines.push("  1. **同一 hunk 多根因枚举**：明确要求列出该 hunk 内所有独立缺陷，不合并、不只报最显眼的一条；目标覆盖 partial 的 57%。");
lines.push("  2. **candidate 选择/范围**：针对 none-match 与无 GT 的 candidate hunk，检查是否应提高候选门槛或收窄报告范围；目标提 precision，而不是继续扩 recall。");
lines.push("");
lines.push("## 未报最多的 hunk");
lines.push("");
lines.push("| 实例 | 档位 | 文件#hunk | GT | 覆盖 | 未报 | findings | 未报 GT 标题（截断） |");
lines.push("|---|---|---|---:|---:|---:|---:|---|");
for (const hunk of topHunks) {
  lines.push(
    `| ${hunk.id} | ${hunk.bucket} | ${hunk.file}#${hunk.hunk} | ${hunk.gt} | ${hunk.covered} | ${hunk.missed} | ${hunk.findings} | ${hunk.gtTitles[0]?.replace(/\|/g, "\\|") ?? ""} |`,
  );
}
lines.push("");

fs.mkdirSync(OUT_DIR, { recursive: true });
const report = {
  generatedAt: new Date().toISOString(),
  metrics: METRICS,
  totals,
  missedClass,
  byBucket,
  instances,
  topHunks,
};
fs.writeFileSync(path.join(OUT_DIR, "candidate-miss-report.json"), JSON.stringify(report, null, 2), "utf8");
fs.writeFileSync(path.join(OUT_DIR, "candidate-miss-report.md"), lines.join("\n") + "\n", "utf8");
process.stdout.write(lines.join("\n") + "\n");
