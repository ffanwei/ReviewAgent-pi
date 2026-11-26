#!/usr/bin/env node
/**
 * 11–20 档回退分析：
 * - 逐实例 on/off 质量与机制（组数、组大小、候选率、重复率、tools/文件、token）
 * - 按档位汇总，定位 11–20 与 6–10 / 21+ 的差异
 * - 组级归因：每组 findings / 命中 / 覆盖 GT / precision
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

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : "—");
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

function loadRounds(dir, take) {
  return fs
    .readdirSync(dir)
    .filter((name) => /_round_\d+\.json$/.test(name))
    .map((name) => path.join(dir, name))
    .sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs)
    .slice(-take)
    .map(readJson);
}

const onRounds = loadRounds(ON_DIR, 2);
const offRounds = loadRounds(OFF_DIR, 3);

function avgCounts(rounds, id) {
  const maps = rounds.map((round) => new Map(round.eval_res.map((row) => [row.instance_id, row])));
  let gt = 0;
  let cov = 0;
  let gen = 0;
  let mat = 0;
  let present = 0;
  for (const map of maps) {
    const row = map.get(id);
    if (!row) continue;
    present += 1;
    gt += (row.comments ?? []).length;
    cov += (row.comments ?? []).filter((c) => c.file_semantic_match).length;
    gen += (row.generated_comments ?? []).length;
    mat += (row.generated_comments ?? []).filter((c) => c.hit_new_gt).length;
  }
  gt /= present; cov /= present; gen /= present; mat /= present;
  const p = gen ? mat / gen : 0;
  const r = gt ? cov / gt : 0;
  return { gt, cov, gen, mat, p, r, b: p + r ? (2 * p * r) / (p + r) : 0 };
}

function duplicates(findings) {
  const seen = [];
  let sameLine = 0;
  let near = 0;
  for (const finding of findings) {
    const line = Number(finding.line ?? 0);
    const lineDup = seen.some((other) => other.path === finding.file && other.line === line);
    const nearDup = seen.some(
      (other) => other.path === finding.file && Math.abs(other.line - line) <= 2,
    );
    if (lineDup) sameLine += 1;
    if (nearDup) near += 1;
    seen.push({ path: finding.file, line });
  }
  return { sameLine, near };
}

function mechanism(instanceId) {
  const result = readJson(path.join(ON_DIR, `${instanceId}.json`));
  const audit = readJson(result.audit_path);
  const coverage = audit.coverage ?? {};
  const counts = coverage.counts ?? {};
  const findings = audit.findings ?? [];
  const shards = audit.shards ?? [];
  const groupSizes = shards.map((shard) => (shard.filePaths ?? []).length);
  const topDirs = new Map();
  for (const shard of shards) {
    const dirs = new Set(
      (shard.filePaths ?? []).map((file) => file.split("/").slice(0, 2).join("/")),
    );
    topDirs.set(shard.index, dirs.size);
  }
  const usage = result.token_usage ?? {};
  return {
    groups: shards.length || 1,
    files: (coverage.files ?? []).length,
    hunks: counts.hunks ?? 0,
    candidate: counts.candidate ?? 0,
    notReached: counts.notReached ?? 0,
    tools: audit.toolCalls ?? 0,
    findings: findings.length,
    ...duplicates(findings),
    groupSizes,
    maxGroupFiles: groupSizes.length ? Math.max(...groupSizes) : 0,
    singleFileGroups: groupSizes.filter((size) => size === 1).length,
    groupsMultiDir: [...topDirs.values()].filter((size) => size > 1).length,
    noncached: (Number(usage.input_tokens) || 0) + (Number(usage.output_tokens) || 0),
    cache: Number(usage.cache_read_input_tokens) || 0,
    duration: result.duration_seconds ?? 0,
  };
}

const manifest = readJson(MANIFEST);
const bucketById = new Map(manifest.instances.map((row) => [row.instance_id, row.bucket]));
const rows = manifest.instances.map(({ instance_id: id, bucket }) => {
  const on = avgCounts(onRounds, id);
  const off = avgCounts(offRounds, id);
  const mech = mechanism(id);
  const offResult = readJson(path.join(OFF_DIR, `${id}.json`));
  const offAudit = readJson(offResult.audit_path);
  const offFindings = offAudit.findings ?? [];
  const offDup = duplicates(offFindings);
  const offUsage = offResult.token_usage ?? {};
  return {
    id,
    bucket,
    on,
    off,
    deltaB: on.b - off.b,
    mech,
    offMech: {
      groups: 1,
      files: (offAudit.coverage?.files ?? []).length,
      hunks: offAudit.coverage?.counts?.hunks ?? 0,
      candidate: offAudit.coverage?.counts?.candidate ?? 0,
      notReached: offAudit.coverage?.counts?.notReached ?? 0,
      tools: offAudit.toolCalls ?? 0,
      findings: offFindings.length,
      ...offDup,
      noncached: (Number(offUsage.input_tokens) || 0) + (Number(offUsage.output_tokens) || 0),
    },
  };
});

function aggregate(rows, pick, extra) {
  const acc = { gt: 0, cov: 0, gen: 0, mat: 0 };
  for (const row of rows) {
    const value = pick(row);
    acc.gt += value.gt;
    acc.cov += value.cov;
    acc.gen += value.gen;
    acc.mat += value.mat;
  }
  const p = acc.gen ? acc.mat / acc.gen : 0;
  const r = acc.gt ? acc.cov / acc.gt : 0;
  return {
    samples: rows.length,
    ...acc,
    p,
    r,
    b: p + r ? (2 * p * r) / (p + r) : 0,
    ...(extra ? extra(rows) : {}),
  };
}

function mechAgg(rows, key) {
  const list = rows.map((row) => row[key]);
  return {
    groups: list.reduce((n, x) => n + x.groups, 0),
    files: list.reduce((n, x) => n + x.files, 0),
    hunks: list.reduce((n, x) => n + x.hunks, 0),
    candidate: list.reduce((n, x) => n + x.candidate, 0),
    notReached: list.reduce((n, x) => n + x.notReached, 0),
    tools: list.reduce((n, x) => n + x.tools, 0),
    findings: list.reduce((n, x) => n + x.findings, 0),
    sameLine: list.reduce((n, x) => n + x.sameLine, 0),
    near: list.reduce((n, x) => n + x.near, 0),
    noncached: list.reduce((n, x) => n + x.noncached, 0),
    singleFileGroups: list.reduce((n, x) => n + (x.singleFileGroups ?? 0), 0),
    groupsMultiDir: list.reduce((n, x) => n + (x.groupsMultiDir ?? 0), 0),
    maxGroupFiles: list.length ? Math.max(...list.map((x) => x.maxGroupFiles ?? 0)) : 0,
  };
}

const buckets = ["6-10", "11-20", "21+"].map((bucket) => {
  const subset = rows.filter((row) => row.bucket === bucket);
  return {
    bucket,
    on: aggregate(subset, (row) => row.on, (subset) => mechAgg(subset, "mech")),
    off: aggregate(subset, (row) => row.off, (subset) => mechAgg(subset, "offMech")),
  };
});

const rows1120 = rows.filter((row) => row.bucket === "11-20").sort((a, b) => a.deltaB - b.deltaB);

const lines = [];
lines.push("# 11–20 档回退分析");
lines.push("");
lines.push("> 数据：Stage 2 group-only（2 轮平均）vs off（3 轮平均）；机制取 on 审计与 M-01 off 审计。");
lines.push("");
lines.push("## 档位总览");
lines.push("");
lines.push("| 档位 | 样本 | on P/R/B | off P/R/B | ΔB | on 组/文件 | on 重复 | off 重复 | on token | off token |");
lines.push("|---|---:|---|---|---:|---|---|---:|---:|---:|");
for (const entry of buckets) {
  const dup = `${entry.on.near} / ${entry.off.near}`;
  lines.push(
    `| ${entry.bucket} | ${entry.on.samples} | ${pct(entry.on.mat, entry.on.gen)} / ${pct(entry.on.cov, entry.on.gt)} / **${pct(entry.on.b, 1)}** | ${pct(entry.off.mat, entry.off.gen)} / ${pct(entry.off.cov, entry.off.gt)} / ${pct(entry.off.b, 1)} | ${((entry.on.b - entry.off.b) * 100).toFixed(1)}pp | ${entry.on.groups} / ${entry.on.files} | ${dup} | ${entry.on.noncached.toLocaleString("en-US")} | ${entry.off.noncached.toLocaleString("en-US")} |`,
  );
}
lines.push("");
lines.push("## 11–20 逐实例（按 ΔB 升序）");
lines.push("");
lines.push("| 实例 | on P/R/B | off P/R/B | ΔB | 组 | 文件 | 最大组 | 单文件组 | 候选率 | not-reached | findings on/off | 重复 on/off | tools/文件 | token 倍数 |");
lines.push("|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|---|---:|---:|");
for (const row of rows1120) {
  const on = row.on;
  const off = row.off;
  const m = row.mech;
  const om = row.offMech;
  lines.push(
    `| ${row.id} | ${pct(on.mat, on.gen)} / ${pct(on.cov, on.gt)} / ${pct(on.b, 1)} | ${pct(off.mat, off.gen)} / ${pct(off.cov, off.gt)} / ${pct(off.b, 1)} | ${(row.deltaB * 100).toFixed(1)}pp | ${m.groups} | ${m.files} | ${m.maxGroupFiles} | ${m.singleFileGroups} | ${pct(m.candidate, m.hunks)} | ${pct(m.notReached, m.hunks)} | ${m.findings} / ${om.findings} | ${m.near} / ${om.near} | ${m.files ? (m.tools / m.files).toFixed(2) : "—"} | ${(m.noncached / om.noncached).toFixed(1)}x |`,
  );
}
lines.push("");
lines.push("## 11–20 机制汇总");
lines.push("");
const b1120 = buckets.find((entry) => entry.bucket === "11-20");
lines.push("| 指标 | on | off | 倍数/差值 |");
lines.push("|---|---:|---:|---:|");
lines.push(`| 组数 | ${b1120.on.groups} | ${b1120.off.groups} | — |`);
lines.push(`| 文件 / hunk | ${b1120.on.files} / ${b1120.on.hunks} | ${b1120.off.files} / ${b1120.off.hunks} | — |`);
lines.push(`| candidate hunk | ${pct(b1120.on.candidate, b1120.on.hunks)} | ${pct(b1120.off.candidate, b1120.off.hunks)} | — |`);
lines.push(`| not-reached hunk | ${pct(b1120.on.notReached, b1120.on.hunks)} | ${pct(b1120.off.notReached, b1120.off.hunks)} | — |`);
lines.push(`| tools / 文件 | ${(b1120.on.tools / b1120.on.files).toFixed(2)} | ${(b1120.off.tools / b1120.off.files).toFixed(2)} | ${((b1120.on.tools / b1120.on.files) / (b1120.off.tools / b1120.off.files)).toFixed(2)}x |`);
lines.push(`| findings | ${b1120.on.findings} | ${b1120.off.findings} | ${(b1120.on.findings / b1120.off.findings).toFixed(2)}x |`);
lines.push(`| ±2 行重复 | ${b1120.on.near} | ${b1120.off.near} | — |`);
lines.push(`| 非缓存 token | ${b1120.on.noncached.toLocaleString("en-US")} | ${b1120.off.noncached.toLocaleString("en-US")} | ${(b1120.on.noncached / b1120.off.noncached).toFixed(2)}x |`);

const report = { generatedAt: new Date().toISOString(), buckets, rows: rows1120 };
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, "analyze-11-20.json"), JSON.stringify(report, null, 2), "utf8");
fs.writeFileSync(path.join(OUT_DIR, "analyze-11-20.md"), lines.join("\n") + "\n", "utf8");
process.stdout.write(lines.join("\n") + "\n");
