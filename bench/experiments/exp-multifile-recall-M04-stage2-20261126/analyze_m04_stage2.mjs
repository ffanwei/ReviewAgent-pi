#!/usr/bin/env node
/**
 * M-04 Stage 2 smoke：同 hunk 多根因枚举 vs off / Stage 4。
 *
 * 关注点不是只看 B，而是：
 * - 同 hunk 多 finding 的比例是否上升；
 * - candidate hunk 的 GT 覆盖是否上升；
 * - findings/hunk、±2 行重复与 candidate hunk 无 GT 比例是否恶化；
 * - token/耗时是否可接受。
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = "D:/Project/ReviewAgent-pi";
const RUN_DIR =
  "D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile10-smoke/reviewpi/exp-multifile-recall-M04-stage2-20261126";
const OFF_DIR =
  "D:/Project/bench/aacr-bench/evaluation/results/iterF91/reviewpi/m01-default-c5-20261123";
const OFF_METRICS = path.join(OFF_DIR, "metrics_claude_20261123_222812.json");
const STAGE4_DIR =
  "D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile10-smoke/reviewpi/exp-multifile-recall-M03-stage4-semantic-perfile-20261125";
const STAGE4_METRICS = path.join(STAGE4_DIR, "metrics_claude_20261125_125722_round_1.json");
const MANIFEST = path.join(
  ROOT,
  "bench/experiments/exp-multifile-recall-M03-stage1-20261124/smoke-manifest.json",
);
const OUT_DIR = path.join(ROOT, "bench/experiments/exp-multifile-recall-M04-stage2-20261126");

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : "—");
const norm = (p) => (p || "").replace(/\\/g, "/").replace(/^\.\//, "");

function latestMetrics() {
  const files = fs
    .readdirSync(RUN_DIR)
    .filter((name) => /^metrics_claude_.*\.json$/.test(name) && !name.includes("average"))
    .map((name) => path.join(RUN_DIR, name))
    .sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs);
  if (files.length === 0) throw new Error(`no metrics under ${RUN_DIR}`);
  return files[files.length - 1];
}

function countsOf(row) {
  return {
    gt: (row.comments ?? []).filter((c) => c.note).length,
    covered: (row.comments ?? []).filter((c) => c.note && c.file_semantic_match).length,
    generated: (row.generated_comments ?? []).length,
    matched: (row.generated_comments ?? []).filter((c) => c.hit_new_gt).length,
  };
}

function withRates(value) {
  const p = value.generated ? value.matched / value.generated : 0;
  const r = value.gt ? value.covered / value.gt : 0;
  return { ...value, precision: p, recall: r, balanced: p + r ? (2 * p * r) / (p + r) : 0 };
}

function aggregate(rows) {
  const acc = { samples: rows.length, gt: 0, covered: 0, generated: 0, matched: 0 };
  for (const row of rows) {
    acc.gt += row.gt;
    acc.covered += row.covered;
    acc.generated += row.generated;
    acc.matched += row.matched;
  }
  return withRates(acc);
}

function rangeOf(hunk, side) {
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

function hunkAt(files, file, from, to, side) {
  const entry = files.find((candidate) => norm(candidate.file) === norm(file));
  if (!entry) return null;
  let best = null;
  let bestOverlap = 0;
  for (const hunk of entry.hunks ?? []) {
    const range = rangeOf(hunk, side);
    if (!range) continue;
    const overlap = Math.max(0, Math.min(range[1], to) - Math.max(range[0], from));
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      best = hunk;
    }
  }
  if (best !== null) return best;
  let nearest = null;
  let nearestDistance = Infinity;
  for (const hunk of entry.hunks ?? []) {
    const range = rangeOf(hunk, side);
    if (!range) continue;
    const distance = from < range[0] ? range[0] - from : from > range[1] ? from - range[1] : 0;
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearest = hunk;
    }
  }
  return nearest;
}

function commentRange(comment) {
  const from = Number(comment.from_line ?? comment.start_line ?? comment.line ?? 0);
  const to = Math.max(from, Number(comment.to_line ?? comment.end_line ?? from));
  return [from, to];
}

function findingLine(finding) {
  return Number(finding.line ?? finding.from_line ?? finding.start_line ?? 0);
}

function duplicatePairs(findings) {
  let pairs = 0;
  const byFile = new Map();
  for (const finding of findings) {
    const file = norm(finding.file);
    const line = findingLine(finding);
    if (!file || !Number.isFinite(line) || line <= 0) continue;
    const list = byFile.get(file) ?? [];
    list.push(line);
    byFile.set(file, list);
  }
  for (const lines of byFile.values()) {
    lines.sort((a, b) => a - b);
    for (let i = 1; i < lines.length; i += 1) {
      if (lines[i] - lines[i - 1] <= 2) pairs += 1;
    }
  }
  return pairs;
}

function armStats(metricsPath, resultsDir, ids) {
  const metrics = readJson(metricsPath);
  const rows = new Map((metrics.eval_res ?? []).map((row) => [row.instance_id, row]));
  const per = new Map();
  const totals = {
    samples: 0,
    files: 0,
    hunks: 0,
    candidate: 0,
    notReached: 0,
    findings: 0,
    candidateHunks: 0,
    candidateHunksWithGt: 0,
    candidateHunksZeroGt: 0,
    candidateGt: 0,
    candidateCovered: 0,
    sameHunkMulti: 0,
    findingsInMultiHunk: 0,
    maxFindingsPerHunk: 0,
    duplicates: 0,
    noncached: 0,
    cacheRead: 0,
    duration: 0,
    gtByStatus: { candidate: { gt: 0, covered: 0 }, "not-reached": { gt: 0, covered: 0 }, "no-issue": { gt: 0, covered: 0 } },
  };
  for (const id of ids) {
    const row = rows.get(id);
    if (row === undefined) throw new Error(`missing metrics row ${id} in ${metricsPath}`);
    const result = readJson(path.join(resultsDir, `${id}.json`));
    const audit = readJson(result.audit_path);
    const coverage = audit.coverage ?? {};
    const counts = coverage.counts ?? {};
    const files = coverage.files ?? [];
    const findings = audit.findings ?? [];
    const usage = result.token_usage ?? {};
    const noncached = (Number(usage.input_tokens) || 0) + (Number(usage.output_tokens) || 0);
    const cacheRead = Number(usage.cache_read_input_tokens) || 0;

    const hunkFindings = new Map();
    for (const finding of findings) {
      const hunk = hunkAt(files, finding.file, findingLine(finding), findingLine(finding), "right");
      if (!hunk) continue;
      const key = `${norm(finding.file)}#${String(hunk.index)}`;
      const list = hunkFindings.get(key) ?? [];
      list.push(finding);
      hunkFindings.set(key, list);
    }
    let sameHunkMulti = 0;
    let findingsInMultiHunk = 0;
    let maxFindingsPerHunk = 0;
    for (const list of hunkFindings.values()) {
      maxFindingsPerHunk = Math.max(maxFindingsPerHunk, list.length);
      if (list.length >= 2) {
        sameHunkMulti += 1;
        findingsInMultiHunk += list.length;
      }
    }

    const gtHunks = new Set();
    for (const comment of row.comments ?? []) {
      if (!comment.note) continue;
      const [from, to] = commentRange(comment);
      const hunk = hunkAt(files, comment.path, from, to, comment.side === "left" ? "left" : "right");
      const status = hunk?.status ?? "unknown";
      const bucket = totals.gtByStatus[status] ?? (totals.gtByStatus[status] = { gt: 0, covered: 0 });
      bucket.gt += 1;
      if (comment.file_semantic_match) bucket.covered += 1;
      if (hunk) gtHunks.add(`${norm(comment.path)}#${String(hunk.index)}`);
    }

    let candidateHunks = 0;
    let candidateHunksWithGt = 0;
    let candidateGt = 0;
    let candidateCovered = 0;
    for (const fileEntry of files) {
      for (const hunk of fileEntry.hunks ?? []) {
        if (hunk.status !== "candidate") continue;
        candidateHunks += 1;
        const key = `${norm(fileEntry.file)}#${String(hunk.index)}`;
        if (gtHunks.has(key)) candidateHunksWithGt += 1;
        for (const comment of row.comments ?? []) {
          if (!comment.note) continue;
          if (norm(comment.path) !== norm(fileEntry.file)) continue;
          const [from, to] = commentRange(comment);
          const mapped = hunkAt(files, comment.path, from, to, comment.side === "left" ? "left" : "right");
          if (mapped !== hunk) continue;
          candidateGt += 1;
          if (comment.file_semantic_match) candidateCovered += 1;
        }
      }
    }

    const quality = withRates(countsOf(row));
    per.set(id, {
      quality,
      files: files.length,
      hunks: counts.hunks ?? 0,
      candidate: counts.candidate ?? 0,
      notReached: counts.notReached ?? 0,
      findings: findings.length,
      candidateHunks,
      candidateHunksWithGt,
      candidateHunksZeroGt: candidateHunks - candidateHunksWithGt,
      candidateGt,
      candidateCovered,
      sameHunkMulti,
      findingsInMultiHunk,
      maxFindingsPerHunk,
      duplicates: duplicatePairs(findings),
      noncached,
      cacheRead,
      duration: result.duration_seconds ?? 0,
    });

    totals.samples += 1;
    totals.files += files.length;
    totals.hunks += counts.hunks ?? 0;
    totals.candidate += counts.candidate ?? 0;
    totals.notReached += counts.notReached ?? 0;
    totals.findings += findings.length;
    totals.candidateHunks += candidateHunks;
    totals.candidateHunksWithGt += candidateHunksWithGt;
    totals.candidateHunksZeroGt += candidateHunks - candidateHunksWithGt;
    totals.candidateGt += candidateGt;
    totals.candidateCovered += candidateCovered;
    totals.sameHunkMulti += sameHunkMulti;
    totals.findingsInMultiHunk += findingsInMultiHunk;
    totals.maxFindingsPerHunk = Math.max(totals.maxFindingsPerHunk, maxFindingsPerHunk);
    totals.duplicates += duplicatePairs(findings);
    totals.noncached += noncached;
    totals.cacheRead += cacheRead;
    totals.duration += result.duration_seconds ?? 0;
  }
  return { per, totals };
}

const manifest = readJson(MANIFEST);
const ids = manifest.subset.instances.map((row) => row.instance_id);
const bucketById = new Map(manifest.subset.instances.map((row) => [row.instance_id, row.bucket]));

const multiroot = armStats(latestMetrics(), RUN_DIR, ids);
const off = armStats(OFF_METRICS, OFF_DIR, ids);
const stage4 = armStats(STAGE4_METRICS, STAGE4_DIR, ids);
const armAgg = (arm) => aggregate(ids.map((id) => arm.per.get(id).quality));
const multirootAgg = armAgg(multiroot);
const offAgg = armAgg(off);
const stage4Agg = armAgg(stage4);

const bucketNames = ["21+", "11-20", "6-10"];
const bucketRows = bucketNames.map((bucket) => {
  const subset = ids.filter((id) => bucketById.get(id) === bucket);
  const q = (arm) => aggregate(subset.map((id) => arm.per.get(id).quality));
  const sum = (arm, key) => subset.reduce((n, id) => n + arm.per.get(id)[key], 0);
  return {
    bucket,
    samples: subset.length,
    multiroot: q(multiroot),
    off: q(off),
    stage4: q(stage4),
    findings: sum(multiroot, "findings"),
    candidateHunks: sum(multiroot, "candidateHunks"),
    sameHunkMulti: sum(multiroot, "sameHunkMulti"),
  };
});

const lines = [];
lines.push("# M-04 Stage 2 smoke：同 hunk 多根因枚举");
lines.push("");
lines.push(`- 样本：${ids.length} 条；run：${RUN_DIR}`);
lines.push("- 配置：当前默认（group off、repair off）+ `limits.coverage.multiRootCauseEnumeration=true`");
lines.push("- 对照：off = M-01 同 10 条；Stage 4 = semantic + perFileEnumeration（参考，不是同基线）");
lines.push("");
lines.push("## 质量（单轮）");
lines.push("");
lines.push("| 运行 | P | R | B | 覆盖 GT | 生成 | 命中 |");
lines.push("|---|---:|---:|---:|---:|---:|---:|");
for (const [name, agg] of [
  ["M-04 multi-root", multirootAgg],
  ["off（当前默认）", offAgg],
  ["Stage 4（参考）", stage4Agg],
]) {
  lines.push(
    `| ${name} | ${pct(agg.matched, agg.generated)} | ${pct(agg.covered, agg.gt)} | **${pct(agg.balanced, 1)}** | ${agg.covered} | ${agg.generated} | ${agg.matched} |`,
  );
}
lines.push("");
lines.push(
  `- ΔB vs off：${((multirootAgg.balanced - offAgg.balanced) * 100).toFixed(1)}pp；ΔR vs off：${((multirootAgg.recall - offAgg.recall) * 100).toFixed(1)}pp；ΔP vs off：${((multirootAgg.precision - offAgg.precision) * 100).toFixed(1)}pp`,
);
lines.push("");
lines.push("## 分档");
lines.push("");
lines.push("| 档位 | 样本 | M-04 P/R/B | off P/R/B | ΔB vs off | findings | candidate hunk | 同 hunk≥2 finding |");
lines.push("|---|---:|---|---|---:|---:|---:|---:|");
for (const entry of bucketRows) {
  const f = (agg) => `${pct(agg.matched, agg.generated)} / ${pct(agg.covered, agg.gt)} / ${pct(agg.balanced, 1)}`;
  lines.push(
    `| ${entry.bucket} | ${entry.samples} | ${f(entry.multiroot)} | ${f(entry.off)} | ${((entry.multiroot.balanced - entry.off.balanced) * 100).toFixed(1)}pp | ${entry.findings} | ${entry.candidateHunks} | ${entry.sameHunkMulti} |`,
  );
}
lines.push("");
lines.push("## 机制");
lines.push("");
lines.push("| 指标 | M-04 multi-root | off | 变化 |");
lines.push("|---|---:|---:|---:|");
const t = multiroot.totals;
const o = off.totals;
const metricRows = [
  ["findings", t.findings, o.findings, `${((t.findings / Math.max(o.findings, 1) - 1) * 100).toFixed(1)}%`],
  ["findings / candidate hunk", (t.findings / Math.max(t.candidateHunks, 1)).toFixed(2), (o.findings / Math.max(o.candidateHunks, 1)).toFixed(2), "—"],
  ["candidate hunk", t.candidateHunks, o.candidateHunks, `${t.candidateHunks - o.candidateHunks}`],
  ["candidate hunk 含 GT", t.candidateHunksWithGt, o.candidateHunksWithGt, `${t.candidateHunksWithGt - o.candidateHunksWithGt}`],
  ["candidate hunk 无 GT", t.candidateHunksZeroGt, o.candidateHunksZeroGt, `${t.candidateHunksZeroGt - o.candidateHunksZeroGt}`],
  ["candidate hunk GT 覆盖", `${t.candidateCovered}/${t.candidateGt}（${pct(t.candidateCovered, t.candidateGt)}）`, `${o.candidateCovered}/${o.candidateGt}（${pct(o.candidateCovered, o.candidateGt)}）`, "—"],
  ["同 hunk ≥2 finding 的 hunk", t.sameHunkMulti, o.sameHunkMulti, `${t.sameHunkMulti - o.sameHunkMulti}`],
  ["同 hunk ≥2 finding 内 findings", t.findingsInMultiHunk, o.findingsInMultiHunk, `${t.findingsInMultiHunk - o.findingsInMultiHunk}`],
  ["单 hunk 最大 findings", t.maxFindingsPerHunk, o.maxFindingsPerHunk, `${t.maxFindingsPerHunk - o.maxFindingsPerHunk}`],
  ["±2 行重复对", t.duplicates, o.duplicates, `${t.duplicates - o.duplicates}`],
  ["非缓存 token", t.noncached.toLocaleString("en-US"), o.noncached.toLocaleString("en-US"), `${((t.noncached / Math.max(o.noncached, 1) - 1) * 100).toFixed(1)}%`],
  ["缓存读", t.cacheRead.toLocaleString("en-US"), o.cacheRead.toLocaleString("en-US"), `${((t.cacheRead / Math.max(o.cacheRead, 1) - 1) * 100).toFixed(1)}%`],
  ["耗时求和", `${Math.round(t.duration).toLocaleString("en-US")}s`, `${Math.round(o.duration).toLocaleString("en-US")}s`, `${((t.duration / Math.max(o.duration, 1) - 1) * 100).toFixed(1)}%`],
];
for (const row of metricRows) lines.push(`| ${row[0]} | ${row[1]} | ${row[2]} | ${row[3]} |`);
lines.push("");
lines.push("## GT 所在 hunk 状态");
lines.push("");
lines.push("| hunk 状态 | M-04 GT | M-04 覆盖 | off GT | off 覆盖 |");
lines.push("|---|---:|---:|---:|---:|");
for (const status of ["candidate", "no-issue", "not-reached", "unknown"]) {
  const a = t.gtByStatus[status] ?? { gt: 0, covered: 0 };
  const b = o.gtByStatus[status] ?? { gt: 0, covered: 0 };
  if (a.gt === 0 && b.gt === 0) continue;
  lines.push(`| ${status} | ${a.gt} | ${pct(a.covered, a.gt)} | ${b.gt} | ${pct(b.covered, b.gt)} |`);
}
lines.push("");
lines.push("## 逐样本");
lines.push("");
lines.push("| 实例 | 档位 | M-04 P/R/B | off P/R/B | ΔB | findings | cand hunk | 同 hunk≥2 | ±2 重复 |");
lines.push("|---|---|---|---|---:|---:|---:|---:|---:|");
for (const id of [...ids].sort((a, b) => {
  const da = multiroot.per.get(a).quality.balanced - off.per.get(a).quality.balanced;
  const db = multiroot.per.get(b).quality.balanced - off.per.get(b).quality.balanced;
  return da - db;
})) {
  const m = multiroot.per.get(id);
  const f = (q) => `${pct(q.matched, q.generated)} / ${pct(q.covered, q.gt)} / ${pct(q.balanced, 1)}`;
  lines.push(
    `| ${id} | ${bucketById.get(id)} | ${f(m.quality)} | ${f(off.per.get(id).quality)} | ${((m.quality.balanced - off.per.get(id).quality.balanced) * 100).toFixed(1)}pp | ${m.findings} | ${m.candidateHunks} | ${m.sameHunkMulti} | ${m.duplicates} |`,
  );
}

fs.mkdirSync(OUT_DIR, { recursive: true });
const report = {
  generatedAt: new Date().toISOString(),
  metrics: latestMetrics(),
  ids,
  multiroot: { aggregate: multirootAgg, totals: multiroot.totals },
  off: { aggregate: offAgg, totals: off.totals },
  stage4: { aggregate: stage4Agg, totals: stage4.totals },
  buckets: bucketRows,
  per: Object.fromEntries(
    ids.map((id) => [
      id,
      {
        bucket: bucketById.get(id),
        multiroot: multiroot.per.get(id),
        off: off.per.get(id),
        stage4: stage4.per.get(id),
      },
    ]),
  ),
};
fs.writeFileSync(path.join(OUT_DIR, "m04-stage2-report.json"), JSON.stringify(report, null, 2), "utf8");
fs.writeFileSync(path.join(OUT_DIR, "m04-stage2-report.md"), lines.join("\n") + "\n", "utf8");
process.stdout.write(lines.join("\n") + "\n");
