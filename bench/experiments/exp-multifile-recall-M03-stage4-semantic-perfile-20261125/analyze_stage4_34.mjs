#!/usr/bin/env node
/**
 * M-03 Stage 4：34 条 fixed subset，semantic + perfile vs files5 / off。
 *
 * - Stage 4：分块 judge 合并后的 round（可多轮）；
 * - files5：Stage 2 的 2 轮 judge；
 * - off：Stage 2 off 的最近 3 轮 judge；
 * - 质量按实例跨轮平均后累加；ΔB 用成对 bootstrap；
 * - 机制取 Stage 4 审计：组数/组大小、candidate、tools、findings、token、墙钟；
 * - 额外做 ±2 行 severity 优先去重的零模型重放。
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = "D:/Project/ReviewAgent-pi";
const BASE = "D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile34/reviewpi";
const STAGE4_DIR = path.join(BASE, "exp-multifile-recall-M03-stage4-20261125");
const FILES5_DIR = path.join(BASE, "exp-multifile-recall-M03-stage2-20261124");
const OFF_DIR = path.join(BASE, "exp-multifile-recall-M03-stage2-off-20261124");
const SUBSET = path.join(ROOT, "bench/aacr-bench-v2/configs/iterF91-multifile34.jsonl");
const MANIFEST = path.join(
  ROOT,
  "bench/experiments/exp-multifile-recall-M05-stage0-20261124/subset-manifest.json",
);
const OUT_DIR = path.join(
  ROOT,
  "bench/experiments/exp-multifile-recall-M03-stage4-semantic-perfile-20261125",
);
const STAGE2_REPORT = path.join(
  ROOT,
  "bench/experiments/exp-multifile-recall-M03-stage2-20261124/stage2-report.json",
);

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : "—");
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const ratio = (a, b) => (b ? `${(a / b).toFixed(2)}x` : "—");
const severityRank = (s) => ({ P0: 4, P1: 3, P2: 2, P3: 1 })[s] ?? 0;

function loadRounds(dir, pattern) {
  const files = fs
    .readdirSync(dir)
    .filter((name) => pattern.test(name))
    .map((name) => path.join(dir, name))
    .sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs);
  if (files.length === 0) throw new Error(`no metrics under ${dir}`);
  return files.map(readJson);
}

function loadStage4Rounds() {
  return loadRounds(STAGE4_DIR, /^metrics_claude_.*_chunkmerge_round_\d+\.json$/);
}

function countsOf(row) {
  return {
    gt: (row.comments ?? []).filter((c) => c.note).length,
    covered: (row.comments ?? []).filter((c) => c.note && c.file_semantic_match).length,
    generated: (row.generated_comments ?? []).length,
    matched: (row.generated_comments ?? []).filter((c) => c.hit_new_gt).length,
  };
}

function averageRows(rounds, ids) {
  const byRound = rounds.map(
    (round) => new Map((round.eval_res ?? []).map((row) => [row.instance_id, countsOf(row)])),
  );
  const out = new Map();
  for (const id of ids) {
    const values = byRound.map((map) => map.get(id)).filter((value) => value !== undefined);
    if (values.length === 0) throw new Error(`missing eval_res ${id}`);
    const counts = {
      gt: mean(values.map((v) => v.gt)),
      covered: mean(values.map((v) => v.covered)),
      generated: mean(values.map((v) => v.generated)),
      matched: mean(values.map((v) => v.matched)),
      rounds: values.length,
    };
    const precision = counts.generated ? counts.matched / counts.generated : 0;
    const recall = counts.gt ? counts.covered / counts.gt : 0;
    out.set(id, {
      ...counts,
      precision,
      recall,
      balanced: precision + recall ? (2 * precision * recall) / (precision + recall) : 0,
    });
  }
  return out;
}

function aggregate(rows) {
  const acc = { samples: rows.length, gt: 0, covered: 0, generated: 0, matched: 0 };
  for (const row of rows) {
    acc.gt += row.gt;
    acc.covered += row.covered;
    acc.generated += row.generated;
    acc.matched += row.matched;
  }
  const precision = acc.generated ? acc.matched / acc.generated : 0;
  const recall = acc.gt ? acc.covered / acc.gt : 0;
  const balanced = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  return { ...acc, precision, recall, balanced };
}

function bootstrapDelta(aRows, bRows, ids, iterations = 5000) {
  let seed = 0x9e3779b9;
  const rand = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return ((seed >>> 0) % 1_000_000) / 1_000_000;
  };
  const score = (acc) => {
    const p = acc.generated ? acc.matched / acc.generated : 0;
    const r = acc.gt ? acc.covered / acc.gt : 0;
    return p + r ? (2 * p * r) / (p + r) : 0;
  };
  const deltas = [];
  for (let iter = 0; iter < iterations; iter += 1) {
    const aAcc = { gt: 0, covered: 0, generated: 0, matched: 0 };
    const bAcc = { gt: 0, covered: 0, generated: 0, matched: 0 };
    for (let i = 0; i < ids.length; i += 1) {
      const id = ids[Math.floor(rand() * ids.length)];
      const a = aRows.get(id);
      const b = bRows.get(id);
      aAcc.gt += a.gt; aAcc.covered += a.covered; aAcc.generated += a.generated; aAcc.matched += a.matched;
      bAcc.gt += b.gt; bAcc.covered += b.covered; bAcc.generated += b.generated; bAcc.matched += b.matched;
    }
    deltas.push(score(aAcc) - score(bAcc));
  }
  deltas.sort((x, y) => x - y);
  const q = (p) => {
    const index = (deltas.length - 1) * p;
    const lo = Math.floor(index);
    const hi = Math.ceil(index);
    return lo === hi ? deltas[lo] : deltas[lo] + (deltas[hi] - deltas[lo]) * (index - lo);
  };
  return { iterations, ci95: [q(0.025), q(0.975)], mean: mean(deltas) };
}

function dedupeWindow2Severity(items) {
  const ordered = [...items].sort(
    (a, b) =>
      severityRank(b.severity) - severityRank(a.severity) ||
      b.confidence - a.confidence ||
      a.index - b.index,
  );
  const kept = [];
  for (const item of ordered) {
    const duplicate = kept.some(
      (other) => other.path === item.path && Math.abs(other.line - item.line) <= 2,
    );
    if (!duplicate) kept.push(item);
  }
  return new Set(kept.map((item) => item.index));
}

/** judge 的每条 generated comment 相互独立；按原顺序重放过滤后的子集。 */
function replay(ids, stage4Round, filterMode) {
  const acc = { gt: 0, covered: 0, generated: 0, matched: 0, before: 0, after: 0 };
  const rows = new Map();
  for (const id of ids) {
    const row = stage4Round.eval_res.find((entry) => entry.instance_id === id);
    if (row === undefined) throw new Error(`missing stage4 eval_res ${id}`);
    const result = readJson(path.join(STAGE4_DIR, `${id}.json`));
    const output = result.review_output ?? [];
    const generated = row.generated_comments ?? [];
    if (output.length !== generated.length) {
      throw new Error(`alignment mismatch ${id}: output ${output.length} vs judge ${generated.length}`);
    }
    const items = output.map((item, index) => ({
      index,
      path: item.file,
      line: item.line,
      severity: item.severity,
      confidence: Number(item.confidence ?? 0),
    }));
    const kept = filterMode === "none" ? new Set(items.map((item) => item.index)) : dedupeWindow2Severity(items);
    const covered = new Set();
    let generatedCount = 0;
    let matched = 0;
    for (const index of [...kept].sort((a, b) => a - b)) {
      const gen = generated[index];
      generatedCount += 1;
      let isNew = false;
      for (const gt of gen.matched_gt_indices ?? []) {
        if (!covered.has(gt)) {
          isNew = true;
          covered.add(gt);
        }
      }
      if (isNew) matched += 1;
    }
    const gt = (row.comments ?? []).filter((comment) => comment.note).length;
    acc.gt += gt;
    acc.covered += covered.size;
    acc.generated += generatedCount;
    acc.matched += matched;
    acc.before += items.length;
    acc.after += kept.size;
    rows.set(id, {
      gt,
      covered: covered.size,
      generated: generatedCount,
      matched,
      before: items.length,
      after: kept.size,
    });
  }
  const p = acc.generated ? acc.matched / acc.generated : 0;
  const r = acc.gt ? acc.covered / acc.gt : 0;
  return {
    ...acc,
    precision: p,
    recall: r,
    balanced: p + r ? (2 * p * r) / (p + r) : 0,
    rows,
  };
}

const subset = fs.readFileSync(SUBSET, "utf8").trim().split(/\r?\n/).map((line) => JSON.parse(line));
const ids = subset.map((line) => line.instance_id);
const manifest = readJson(MANIFEST);
const bucketById = new Map(manifest.instances.map((row) => [row.instance_id, row.bucket]));

const stage4Rounds = loadStage4Rounds();
const files5Rounds = loadRounds(FILES5_DIR, /^metrics_claude_.*_round_\d+\.json$/).slice(-2);
const offRounds = loadRounds(OFF_DIR, /^metrics_claude_.*_round_\d+\.json$/).slice(-3);
const stage4Rows = averageRows(stage4Rounds, ids);
const files5Rows = averageRows(files5Rounds, ids);
const offRows = averageRows(offRounds, ids);

const stage4Agg = aggregate([...stage4Rows.values()]);
const files5Agg = aggregate([...files5Rows.values()]);
const offAgg = aggregate([...offRows.values()]);
const deltaOff = bootstrapDelta(stage4Rows, offRows, ids);
const deltaFiles5 = bootstrapDelta(stage4Rows, files5Rows, ids);

const rows = [];
let filesN = 0;
let hunks = 0;
let candidate = 0;
let noIssue = 0;
let notReached = 0;
let toolCalls = 0;
let findings = 0;
let near = 0;
let noncached = 0;
let cacheRead = 0;
let duration = 0;
const sizes = [];
for (const id of ids) {
  const result = readJson(path.join(STAGE4_DIR, `${id}.json`));
  const audit = readJson(result.audit_path);
  const coverage = audit.coverage ?? {};
  const counts = coverage.counts ?? {};
  const usage = result.token_usage ?? {};
  const input = Number(usage.input_tokens ?? usage.inputTokens ?? 0);
  const output = Number(usage.output_tokens ?? usage.outputTokens ?? 0);
  const cache = Number(usage.cache_read_input_tokens ?? 0);
  const groupList = audit.shards ?? [];
  const groupSizes = groupList.map((entry) => (entry.filePaths ?? []).length);
  const fileCount = (coverage.files ?? []).length;
  const auditFindings = audit.findings ?? [];
  const seen = [];
  let nearCount = 0;
  for (const finding of auditFindings) {
    const line = Number(finding.line ?? 0);
    if (seen.some((other) => other.path === finding.file && Math.abs(other.line - line) <= 2)) nearCount += 1;
    seen.push({ path: finding.file, line });
  }
  sizes.push(...groupSizes);
  filesN += fileCount;
  hunks += counts.hunks ?? 0;
  candidate += counts.candidate ?? 0;
  noIssue += counts.noIssue ?? 0;
  notReached += counts.notReached ?? 0;
  toolCalls += audit.toolCalls ?? 0;
  findings += auditFindings.length;
  near += nearCount;
  noncached += input + output;
  cacheRead += cache;
  duration += result.duration_seconds ?? 0;
  rows.push({
    id,
    bucket: bucketById.get(id),
    groups: groupList.length || 1,
    sizes: groupSizes,
    files: fileCount,
    hunks: counts.hunks ?? 0,
    candidate: counts.candidate ?? 0,
    notReached: counts.notReached ?? 0,
    tools: audit.toolCalls ?? 0,
    findings: auditFindings.length,
    near: nearCount,
    noncached: input + output,
    duration: result.duration_seconds ?? 0,
    stage4: stage4Rows.get(id),
    files5: files5Rows.get(id),
    off: offRows.get(id),
  });
}

const byBucket = ["6-10", "11-20", "21+"].map((bucket) => {
  const bucketRows = rows.filter((row) => row.bucket === bucket);
  return {
    bucket,
    samples: bucketRows.length,
    stage4: aggregate(bucketRows.map((row) => row.stage4)),
    files5: aggregate(bucketRows.map((row) => row.files5)),
    off: aggregate(bucketRows.map((row) => row.off)),
    candidate: bucketRows.reduce((n, row) => n + row.candidate, 0),
    hunks: bucketRows.reduce((n, row) => n + row.hunks, 0),
    groups: bucketRows.reduce((n, row) => n + row.groups, 0),
    groupSizes: bucketRows.flatMap((row) => row.sizes),
  };
});

const replays = stage4Rounds.map((round, index) => ({
  round: index + 1,
  none: replay(ids, round, "none"),
  dedupeWindow2Severity: replay(ids, round, "window2sev"),
}));
const stage2 = fs.existsSync(STAGE2_REPORT) ? readJson(STAGE2_REPORT) : undefined;

const totals = {
  groups: rows.reduce((n, row) => n + row.groups, 0),
  groupsPerSample: mean(rows.map((row) => row.groups)),
  sizeCounts: Object.fromEntries(
    Array.from({ length: 10 }, (_, index) => index + 1).map((size) => [
      size,
      sizes.filter((value) => value === size).length,
    ]),
  ),
  files: filesN,
  hunks,
  candidate,
  noIssue,
  notReached,
  toolsPerFile: filesN ? toolCalls / filesN : 0,
  findings,
  near,
  noncached,
  cacheRead,
  totalToken: noncached + cacheRead,
  duration,
};
const files5Totals = stage2?.totals ?? {};

const report = {
  generatedAt: new Date().toISOString(),
  inputs: {
    stage4Dir: STAGE4_DIR,
    files5Dir: FILES5_DIR,
    offDir: OFF_DIR,
    stage4Rounds: stage4Rounds.length,
    files5Rounds: files5Rounds.length,
    offRounds: offRounds.length,
  },
  stage4: stage4Agg,
  files5: files5Agg,
  off: offAgg,
  deltaOff,
  deltaFiles5,
  byBucket,
  totals,
  files5Totals,
  replays,
  rows,
};

const lines = [];
lines.push("# M-03 Stage 4：34 条 semantic + perfile vs files5 / off");
lines.push("");
lines.push(`- Stage 4：${STAGE4_DIR}`);
lines.push(`- files5：${FILES5_DIR}`);
lines.push(`- off：${OFF_DIR}`);
lines.push(`- judge 轮数：Stage 4 ${stage4Rounds.length} / files5 ${files5Rounds.length} / off ${offRounds.length}`);
lines.push("- 配置差异：`typescript-go` 语义分组需要 19 组，超过 `maxGroups=16`，该条用 `maxGroups=24` 的配置副本重跑；其余 33 条仍为 16。");
lines.push("");
lines.push("## 质量");
lines.push("");
lines.push("| 运行 | P | R | B | 覆盖 GT | 生成 | 命中 |");
lines.push("|---|---:|---:|---:|---:|---:|---:|");
const fmtAgg = (agg) =>
  `| ${pct(agg.matched, agg.generated)} | ${pct(agg.covered, agg.gt)} | **${pct(agg.balanced, 1)}** | ${agg.covered.toFixed(1)} | ${agg.generated.toFixed(1)} | ${agg.matched.toFixed(1)} |`;
lines.push(`| **Stage 4：semantic + perfile** ${fmtAgg(stage4Agg)}`);
lines.push(`| files5（Stage 2） ${fmtAgg(files5Agg)}`);
lines.push(`| off（Stage 2） ${fmtAgg(offAgg)}`);
lines.push("");
lines.push(`- ΔB vs off：**${((stage4Agg.balanced - offAgg.balanced) * 100).toFixed(1)}pp**；bootstrap 95% CI ${(deltaOff.ci95[0] * 100).toFixed(1)} ~ ${(deltaOff.ci95[1] * 100).toFixed(1)}pp`);
lines.push(`- ΔB vs files5：**${((stage4Agg.balanced - files5Agg.balanced) * 100).toFixed(1)}pp**；bootstrap 95% CI ${(deltaFiles5.ci95[0] * 100).toFixed(1)} ~ ${(deltaFiles5.ci95[1] * 100).toFixed(1)}pp`);
lines.push(`- ΔR vs off ${((stage4Agg.recall - offAgg.recall) * 100).toFixed(1)}pp；ΔP vs off ${((stage4Agg.precision - offAgg.precision) * 100).toFixed(1)}pp`);
lines.push("");
lines.push("## 分档");
lines.push("");
lines.push("| 档位 | 样本 | Stage 4 P/R/B | files5 P/R/B | off P/R/B | ΔB vs off | ΔB vs files5 | candidate | 5 文件组 |");
lines.push("|---|---:|---|---|---|---:|---:|---:|---:|");
for (const entry of byBucket) {
  const fmt = (a) => `${pct(a.matched, a.generated)} / ${pct(a.covered, a.gt)} / ${pct(a.balanced, 1)}`;
  const five = entry.groupSizes.filter((size) => size === 5).length;
  lines.push(
    `| ${entry.bucket} | ${entry.samples} | ${fmt(entry.stage4)} | ${fmt(entry.files5)} | ${fmt(entry.off)} | ${((entry.stage4.balanced - entry.off.balanced) * 100).toFixed(1)}pp | ${((entry.stage4.balanced - entry.files5.balanced) * 100).toFixed(1)}pp | ${pct(entry.candidate, entry.hunks)} | ${five}/${entry.groups} |`,
  );
}
lines.push("");
lines.push("## 机制与成本");
lines.push("");
lines.push("| 指标 | Stage 4 | files5 | 倍数/差值 |");
lines.push("|---|---:|---:|---|");
lines.push(`| 组数 / 均值 | ${totals.groups} / ${totals.groupsPerSample.toFixed(2)} | ${files5Totals.groups ?? "—"} / ${files5Totals.groupsPerSample?.toFixed(2) ?? "—"} | — |`);
lines.push(`| 组大小分布 | ${Object.entries(totals.sizeCounts).filter(([, value]) => value > 0).map(([size, value]) => `${size}文件:${value}`).join(" / ")} | 5文件:70 | 5 文件组 55.2%→${pct(totals.sizeCounts[5], totals.groups)} |`);
lines.push(`| candidate hunk | ${pct(totals.candidate, totals.hunks)} | ${pct(files5Totals.candidate, files5Totals.hunks)} | ${((totals.candidate / totals.hunks - files5Totals.candidate / files5Totals.hunks) * 100).toFixed(1)}pp |`);
lines.push(`| not-reached hunk | ${pct(totals.notReached, totals.hunks)} | ${pct(files5Totals.notReached, files5Totals.hunks)} | — |`);
lines.push(`| tools / 文件 | ${totals.toolsPerFile.toFixed(2)} | ${files5Totals.toolsPerFile?.toFixed(2) ?? "—"} | — |`);
lines.push(`| findings | ${totals.findings} | ${files5Totals.findings ?? "—"} | ${ratio(totals.findings, files5Totals.findings)} |`);
lines.push(`| ±2 行重复 | ${totals.near} | — | — |`);
lines.push(`| 非缓存 token | ${totals.noncached.toLocaleString("en-US")} | ${Number(files5Totals.noncached ?? 0).toLocaleString("en-US")} | ${ratio(totals.noncached, files5Totals.noncached)} |`);
lines.push(`| 缓存读 | ${totals.cacheRead.toLocaleString("en-US")} | ${Number(files5Totals.cacheRead ?? 0).toLocaleString("en-US")} | ${ratio(totals.cacheRead, files5Totals.cacheRead)} |`);
lines.push(`| 总 token | ${totals.totalToken.toLocaleString("en-US")} | ${Number(files5Totals.totalToken ?? 0).toLocaleString("en-US")} | ${ratio(totals.totalToken, files5Totals.totalToken)} |`);
lines.push(`| 耗时求和 | ${Math.round(totals.duration).toLocaleString("en-US")}s | ${Math.round(files5Totals.duration ?? 0).toLocaleString("en-US")}s | ${ratio(totals.duration, files5Totals.duration)} |`);
lines.push("");
lines.push("## ±2 行去重重放（Stage 4 各轮）");
lines.push("");
lines.push("| 轮次 | 形态 | P | R | B | 意见数 | ΔB |");
lines.push("|---|---|---:|---:|---:|---:|---:|");
for (const entry of replays) {
  lines.push(`| round ${entry.round} | 未过滤 | ${pct(entry.none.matched, entry.none.generated)} | ${pct(entry.none.covered, entry.none.gt)} | **${pct(entry.none.balanced, 1)}** | ${entry.none.generated} | — |`);
  lines.push(`| round ${entry.round} | ±2 行 severity 优先 | ${pct(entry.dedupeWindow2Severity.matched, entry.dedupeWindow2Severity.generated)} | ${pct(entry.dedupeWindow2Severity.covered, entry.dedupeWindow2Severity.gt)} | **${pct(entry.dedupeWindow2Severity.balanced, 1)}** | ${entry.dedupeWindow2Severity.generated} | ${((entry.dedupeWindow2Severity.balanced - entry.none.balanced) * 100).toFixed(1)}pp |`);
}
for (const entry of replays) {
  lines.push(`- round ${entry.round}：去重前 ${entry.dedupeWindow2Severity.before} → 去重后 ${entry.dedupeWindow2Severity.after} 条意见。`);
}
lines.push("");
lines.push("## 逐样本");
lines.push("");
lines.push("| 实例 | 档位 | 组数（大小） | Stage 4 P/R/B | files5 P/R/B | off P/R/B | ΔB vs off |");
lines.push("|---|---|---|---|---|---|---:|");
for (const row of rows.sort((a, b) => (a.stage4.balanced - a.off.balanced) - (b.stage4.balanced - b.off.balanced))) {
  const f = (x) => `${pct(x.matched, x.generated)} / ${pct(x.covered, x.gt)} / ${pct(x.balanced, 1)}`;
  lines.push(
    `| ${row.id} | ${row.bucket} | ${row.groups}（${row.sizes.join(",")}） | ${f(row.stage4)} | ${f(row.files5)} | ${f(row.off)} | ${((row.stage4.balanced - row.off.balanced) * 100).toFixed(1)}pp |`,
  );
}

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, "stage4-report.json"), JSON.stringify(report, null, 2), "utf8");
fs.writeFileSync(path.join(OUT_DIR, "stage4-report.md"), lines.join("\n") + "\n", "utf8");
process.stdout.write(lines.join("\n") + "\n");
