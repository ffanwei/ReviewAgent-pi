#!/usr/bin/env node
/**
 * M-08 Stage 1 smoke：Phase 5 同会话 + 工具 + candidate/no-issue。
 *
 * 关注：
 * - 目标 hunk 的 GT 覆盖与检出率；
 * - no-issue 回执数量、被拒绝数量、埋掉的 GT（安全门）；
 * - P/R/B 与 off 的差异；
 * - token、工具调用、耗时增量。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = "D:/Project/ReviewAgent-pi";
const RUN_ID = "exp-multifile-recall-M08-stage1-20261127";
const RUN_DIR = `D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile10-smoke/reviewpi/${RUN_ID}`;
const OFF_DIR = "D:/Project/bench/aacr-bench/evaluation/results/iterF91/reviewpi/m01-default-c5-20261123";
const OFF_METRICS = path.join(OFF_DIR, "metrics_claude_20261123_222812.json");
const MANIFEST = path.join(
  ROOT,
  "bench/experiments/exp-multifile-recall-M03-stage1-20261124/smoke-manifest.json",
);
const REPO_ROOT = "D:/Project/bench/aacr-bench/evaluation/repo";
const OUT_DIR = path.join(ROOT, "bench/experiments/exp-multifile-recall-M08-stage1-20261127");

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const norm = (p) => (p || "").replaceAll("\\", "/").replace(/^\.\//, "").toLowerCase();
const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : "—");
const pp = (n) => `${n >= 0 ? "+" : ""}${n.toFixed(1)}pp`;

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

function parseDiff(diff) {
  const files = [];
  let file = null;
  for (const line of diff.split(/\r?\n/)) {
    const fileMatch = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
    if (fileMatch) {
      file = { path: fileMatch[2], hunks: [] };
      files.push(file);
      continue;
    }
    const hunkMatch = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(line);
    if (hunkMatch && file) {
      file.hunks.push({
        oldStart: Number(hunkMatch[1]),
        oldCount: hunkMatch[2] === undefined ? 1 : Number(hunkMatch[2]),
        newStart: Number(hunkMatch[3]),
        newCount: hunkMatch[4] === undefined ? 1 : Number(hunkMatch[4]),
      });
    }
  }
  return files;
}

function diffFor(result) {
  const repoPath = path.join(REPO_ROOT, result.repo.replace("/", "__"));
  const diff = execFileSync(
    "git",
    ["-c", "core.longpaths=true", "diff", "--unified=3", result.base_commit, result.head_commit],
    { cwd: repoPath, encoding: "utf8", maxBuffer: 128 * 1024 * 1024 },
  );
  return parseDiff(diff);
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

const keyOf = (file, hunkIndex) => `${norm(file)}#${String(hunkIndex)}`;

function recheckDetails(result, audit, row) {
  const coverage = audit.coverage ?? {};
  const files = coverage.files ?? [];
  const recheck = audit.notReachedRecheck ?? {};
  const targets = recheck.targets ?? [];
  const noIssueTargets = recheck.noIssueTargets ?? [];
  const targetKeys = new Set(targets.map((target) => keyOf(target.file, target.hunkIndex)));
  const noIssueKeys = new Set(
    noIssueTargets.map((target) => keyOf(target.file, target.hunkIndex)),
  );

  // 复核前 not-reached = 最终仍 not-reached + 所有目标 hunk（目标原本都是 not-reached）。
  const preKeys = new Set();
  for (const fileEntry of files) {
    for (const hunk of fileEntry.hunks ?? []) {
      const key = keyOf(fileEntry.file, hunk.index);
      if (hunk.status === "not-reached" || targetKeys.has(key)) preKeys.add(key);
    }
  }

  let preGt = 0;
  let targetGt = 0;
  let targetCovered = 0;
  let targetPositive = 0;
  let noIssueGt = 0;
  let buriedGt = 0;
  const gtByTarget = new Map();
  const gtByNoIssue = new Map();
  for (const comment of row.comments ?? []) {
    if (!comment.note) continue;
    const [from, to] = commentRange(comment);
    const hunk = hunkAt(files, comment.path, from, to, comment.side === "left" ? "left" : "right");
    if (!hunk) continue;
    const key = keyOf(comment.path, hunk.index);
    if (preKeys.has(key)) preGt += 1;
    if (targetKeys.has(key)) {
      targetGt += 1;
      if (comment.file_semantic_match) targetCovered += 1;
      gtByTarget.set(key, (gtByTarget.get(key) ?? 0) + 1);
    }
    if (noIssueKeys.has(key)) {
      noIssueGt += 1;
      if (!comment.file_semantic_match) buriedGt += 1;
      gtByNoIssue.set(key, (gtByNoIssue.get(key) ?? 0) + 1);
    }
  }
  for (const key of targetKeys) {
    if ((gtByTarget.get(key) ?? 0) > 0) targetPositive += 1;
  }

  return {
    rounds: Number(recheck.rounds) || 0,
    targeted: Number(recheck.targetedHunks) || 0,
    candidates: Number(recheck.candidates) || 0,
    added: Number(recheck.addedCandidates) || 0,
    noIssueClaims: Number(recheck.noIssueClaims) || 0,
    noIssueRejected: Number(recheck.noIssueRejected) || 0,
    noIssueTargets: noIssueTargets.length,
    noIssueHunksWithGt: gtByNoIssue.size,
    noIssueGt,
    buriedGt,
    targetHunks: targets.length,
    targetPositive,
    targetGt,
    targetCovered,
    preGt,
    recall: preGt ? targetCovered / preGt : 0,
    precision: targets.length ? targetPositive / targets.length : 0,
    detection: targetGt ? targetCovered / targetGt : 0,
  };
}

function armStats(metricsPath, resultsDir, ids, withRecheck) {
  const metrics = readJson(metricsPath);
  const rows = new Map((metrics.eval_res ?? []).map((row) => [row.instance_id, row]));
  const per = new Map();
  const totals = {
    samples: 0,
    findings: 0,
    duplicates: 0,
    noncached: 0,
    cacheRead: 0,
    duration: 0,
    toolCalls: 0,
    recheck: {
      rounds: 0,
      targeted: 0,
      candidates: 0,
      added: 0,
      noIssueClaims: 0,
      noIssueRejected: 0,
      noIssueTargets: 0,
      noIssueHunksWithGt: 0,
      noIssueGt: 0,
      buriedGt: 0,
      targetHunks: 0,
      targetPositive: 0,
      targetGt: 0,
      targetCovered: 0,
      preGt: 0,
    },
  };
  for (const id of ids) {
    const row = rows.get(id);
    if (row === undefined) throw new Error(`missing metrics row ${id} in ${metricsPath}`);
    const result = readJson(path.join(resultsDir, `${id}.json`));
    const audit = readJson(result.audit_path);
    const findings = audit.findings ?? [];
    const usage = result.token_usage ?? {};
    const noncached = (Number(usage.input_tokens) || 0) + (Number(usage.output_tokens) || 0);
    const cacheRead = Number(usage.cache_read_input_tokens) || 0;
    let detail;
    if (withRecheck) {
      detail = recheckDetails(result, audit, row);
      for (const key of Object.keys(totals.recheck)) {
        totals.recheck[key] += detail[key] ?? 0;
      }
    }
    const toolCalls = (audit.toolCallLog ?? []).length;
    per.set(id, {
      quality: withRates(countsOf(row)),
      findings: findings.length,
      duplicates: duplicatePairs(findings),
      noncached,
      cacheRead,
      duration: result.duration_seconds ?? 0,
      toolCalls,
      ...(detail !== undefined ? { detail } : {}),
    });
    totals.samples += 1;
    totals.findings += findings.length;
    totals.duplicates += duplicatePairs(findings);
    totals.noncached += noncached;
    totals.cacheRead += cacheRead;
    totals.duration += result.duration_seconds ?? 0;
    totals.toolCalls += toolCalls;
  }
  return { per, totals };
}

const manifest = readJson(MANIFEST);
const ids = manifest.subset.instances.map((row) => row.instance_id);
const bucketById = new Map(manifest.subset.instances.map((row) => [row.instance_id, row.bucket]));

const run = armStats(latestMetrics(), RUN_DIR, ids, true);
const off = armStats(OFF_METRICS, OFF_DIR, ids, false);
const runAgg = aggregate(ids.map((id) => run.per.get(id).quality));
const offAgg = aggregate(ids.map((id) => off.per.get(id).quality));
const r = run.totals.recheck;
const targetCoverage = r.preGt ? r.targetGt / r.preGt : 0;
const detection = r.targetGt ? r.targetCovered / r.targetGt : 0;
const noIssueDensity = r.noIssueTargets ? r.noIssueHunksWithGt / r.noIssueTargets : 0;
const buriedShare = r.preGt ? r.buriedGt / r.preGt : 0;
const noncachedRatio = off.totals.noncached ? run.totals.noncached / off.totals.noncached : 0;
const durationRatio = off.totals.duration ? run.totals.duration / off.totals.duration : 0;
const deltaP = runAgg.precision - offAgg.precision;
const deltaB = runAgg.balanced - offAgg.balanced;
const mechanismExercised = r.noIssueClaims >= 1 && r.noIssueClaims >= 0.1 * r.targetHunks;

const gates = [
  { name: "目标 GT 覆盖 ≥45%", value: pct(r.targetGt, r.preGt), pass: targetCoverage >= 0.45 },
  {
    name: "no-issue 埋 GT / 复核前 not-reached GT ≤10%",
    value: pct(r.buriedGt, r.preGt),
    pass: buriedShare <= 0.1,
  },
  {
    name: "含 GT 的 no-issue hunk 占比 ≤10%",
    value: pct(r.noIssueHunksWithGt, r.noIssueTargets),
    pass: noIssueDensity <= 0.1,
  },
  { name: "ΔP ≥ −2pp", value: pp(deltaP * 100), pass: deltaP >= -0.02 },
  { name: "ΔB ≥ 0", value: pp(deltaB * 100), pass: deltaB >= 0 },
  { name: "非缓存 token ≤ +35%", value: `${((noncachedRatio - 1) * 100).toFixed(1)}%`, pass: noncachedRatio <= 1.35 },
  { name: "墙钟 ≤ +60%", value: `${((durationRatio - 1) * 100).toFixed(1)}%`, pass: durationRatio <= 1.6 },
  {
    name: "no-issue 回执 ≥1 且 ≥10% 目标",
    value: `${r.noIssueClaims} / ${r.targetHunks}`,
    pass: mechanismExercised,
  },
];
const overall = gates.every((gate) => gate.pass);

const bucketNames = ["21+", "11-20", "6-10"];
const bucketRows = bucketNames.map((bucket) => {
  const subset = ids.filter((id) => bucketById.get(id) === bucket);
  const q = (arm) => aggregate(subset.map((id) => arm.per.get(id).quality));
  const sum = (arm, key) => subset.reduce((n, id) => n + arm.per.get(id)[key], 0);
  return { bucket, samples: subset.length, run: q(run), off: q(off), findings: sum(run, "findings") };
});

const lines = [];
lines.push("# M-08 Stage 1 smoke：Phase 5 内联 not-reached 补漏（candidate + no-issue）");
lines.push("");
lines.push(`- 样本：${ids.length} 条；run：\`${RUN_DIR}\``);
lines.push("- 配置：当前默认 + `limits.coverage.notReachedRecheck.enabled=true`（top50%、maxHunks 40、`allowNoIssue=true`）");
lines.push("- 形态：Phase 5 主候选解析后、Phase 6 前，同会话追加一次定向补漏；允许工具；candidate + 带 evidence 的 no-issue。");
lines.push("- 对照：off = M-01 同 10 条。");
lines.push("");
lines.push("## 质量（单轮）");
lines.push("");
lines.push("| 运行 | P | R | B | 覆盖 GT | 生成 | 命中 |");
lines.push("|---|---:|---:|---:|---:|---:|---:|");
for (const [name, agg] of [
  ["M-08 inline repair", runAgg],
  ["off（当前默认）", offAgg],
]) {
  lines.push(
    `| ${name} | ${pct(agg.matched, agg.generated)} | ${pct(agg.covered, agg.gt)} | **${pct(2 * agg.matched * agg.covered, agg.generated * agg.covered + agg.matched * agg.gt)}** | ${agg.covered}/${agg.gt} | ${agg.generated} | ${agg.matched} |`,
  );
}
lines.push("");
lines.push(`- ΔB **${pp(deltaB * 100)}**，ΔR ${pp((runAgg.recall - offAgg.recall) * 100)}，ΔP ${pp(deltaP * 100)}。`);
lines.push("");
lines.push("## 复核机制");
lines.push("");
lines.push("| 指标 | 值 |");
lines.push("|---|---:|");
lines.push(`| 复核轮次 | ${r.rounds} |`);
lines.push(`| 目标 hunk | ${r.targetHunks} |`);
lines.push(`| 目标含 GT | ${r.targetPositive} |`);
lines.push(`| 目标 precision | ${pct(r.targetPositive, r.targetHunks)} |`);
lines.push(`| 复核前 not-reached GT | ${r.preGt} |`);
lines.push(`| 目标内 GT | ${r.targetGt} |`);
lines.push(`| 目标 GT 覆盖（目标 GT / 复核前 not-reached GT） | ${pct(r.targetGt, r.preGt)} |`);
lines.push(`| 目标 GT 最终命中 | ${r.targetCovered} |`);
lines.push(`| 目标 GT 检出率 | ${pct(r.targetCovered, r.targetGt)} |`);
lines.push(`| 复核原始候选 | ${r.candidates} |`);
lines.push(`| 合并新增候选 | ${r.added} |`);
lines.push(`| no-issue 接受 | ${r.noIssueClaims} |`);
lines.push(`| no-issue 拒绝（无 evidence / 非目标 / 非法） | ${r.noIssueRejected} |`);
lines.push(`| no-issue 目标 hunk | ${r.noIssueTargets} |`);
lines.push(`| 含 GT 的 no-issue hunk | ${r.noIssueHunksWithGt} |`);
lines.push(`| no-issue 内 GT 总数 | ${r.noIssueGt} |`);
lines.push(`| no-issue 埋掉的 GT（未被其他 finding 覆盖） | ${r.buriedGt} |`);
lines.push("");
lines.push("## 成本");
lines.push("");
lines.push("| 指标 | M-08 | off | 变化 |");
lines.push("|---|---:|---:|---:|");
lines.push(`| findings | ${run.totals.findings} | ${off.totals.findings} | ${run.totals.findings - off.totals.findings >= 0 ? "+" : ""}${run.totals.findings - off.totals.findings} |`);
lines.push(`| ±2 行重复 | ${run.totals.duplicates} | ${off.totals.duplicates} | ${run.totals.duplicates - off.totals.duplicates >= 0 ? "+" : ""}${run.totals.duplicates - off.totals.duplicates} |`);
lines.push(`| 工具调用 | ${run.totals.toolCalls} | ${off.totals.toolCalls} | ${run.totals.toolCalls - off.totals.toolCalls >= 0 ? "+" : ""}${run.totals.toolCalls - off.totals.toolCalls} |`);
lines.push(`| 非缓存 token | ${run.totals.noncached.toLocaleString("en-US")} | ${off.totals.noncached.toLocaleString("en-US")} | ${run.totals.noncached - off.totals.noncached >= 0 ? "+" : ""}${(run.totals.noncached - off.totals.noncached).toLocaleString("en-US")}（${((noncachedRatio - 1) * 100).toFixed(1)}%） |`);
lines.push(`| 总 token | ${(run.totals.noncached + run.totals.cacheRead).toLocaleString("en-US")} | ${(off.totals.noncached + off.totals.cacheRead).toLocaleString("en-US")} | ${(run.totals.noncached + run.totals.cacheRead - off.totals.noncached - off.totals.cacheRead).toLocaleString("en-US")} |`);
lines.push(`| 耗时求和 | ${run.totals.duration.toFixed(0)}s | ${off.totals.duration.toFixed(0)}s | ${(run.totals.duration - off.totals.duration).toFixed(0)}s（${((durationRatio - 1) * 100).toFixed(1)}%） |`);
lines.push("");
lines.push("## 分档");
lines.push("");
lines.push("| 档位 | 样本 | M-08 P/R/B | off P/R/B | ΔB | findings |");
lines.push("|---|---:|---|---|---:|---:|");
for (const row of bucketRows) {
  lines.push(
    `| ${row.bucket} | ${row.samples} | ${pct(row.run.matched, row.run.generated)} / ${pct(row.run.covered, row.run.gt)} / ${(row.run.balanced * 100).toFixed(1)}% | ${pct(row.off.matched, row.off.generated)} / ${pct(row.off.covered, row.off.gt)} / ${(row.off.balanced * 100).toFixed(1)}% | ${pp((row.run.balanced - row.off.balanced) * 100)} | ${row.findings} |`,
  );
}
lines.push("");
lines.push("## 逐样本");
lines.push("");
lines.push("| 实例 | 档 | P/R/B | findings | 目标 hunk | no-issue | 埋 GT | 新增候选 |");
lines.push("|---|---|---|---:|---:|---:|---:|---:|");
for (const id of ids) {
  const q = run.per.get(id).quality;
  const detail = run.per.get(id).detail;
  lines.push(
    `| ${id} | ${bucketById.get(id)} | ${pct(q.matched, q.generated)} / ${pct(q.covered, q.gt)} / ${(q.balanced * 100).toFixed(1)}% | ${run.per.get(id).findings} | ${detail.targetHunks} | ${detail.noIssueClaims} | ${detail.buriedGt} | ${detail.added} |`,
  );
}
lines.push("");
lines.push("## 预注册门禁");
lines.push("");
lines.push("| 门禁 | 实测 | 结果 |");
lines.push("|---|---|---|");
for (const gate of gates) {
  lines.push(`| ${gate.name} | ${gate.value} | ${gate.pass ? "PASS" : "FAIL"} |`);
}
lines.push("");
lines.push(`**总判定：${overall ? "PASS（可进 34 条）" : "No-Go（不跑 34）"}**`);
lines.push("");
if (!mechanismExercised) {
  lines.push("> 注意：no-issue 回执未达到 10% 目标 hunk，机制未充分触发；本 run 不能作为“no-issue 可不可靠”的效果结论。");  lines.push("");
}

fs.mkdirSync(OUT_DIR, { recursive: true });
const report = {
  generatedAt: new Date().toISOString(),
  metrics: latestMetrics(),
  runDir: RUN_DIR,
  ids,
  run: { quality: runAgg, totals: run.totals, per: Object.fromEntries(run.per) },
  off: { quality: offAgg, totals: off.totals },
  buckets: bucketRows,
  gates,
  overall,
};
fs.writeFileSync(path.join(OUT_DIR, "m08-stage1-report.json"), JSON.stringify(report, null, 2), "utf8");
fs.writeFileSync(path.join(OUT_DIR, "m08-stage1-report.md"), lines.join("\n") + "\n", "utf8");
process.stdout.write(lines.join("\n") + "\n");
