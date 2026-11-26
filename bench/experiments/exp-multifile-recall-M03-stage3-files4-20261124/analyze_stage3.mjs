#!/usr/bin/env node
/**
 * Stage 3：maxFilesPerGroup=4（files4）vs files5 vs off。
 *
 * - 质量：files4 2 轮、files5 2 轮、off 3 轮，按实例跨轮平均后聚合；
 * - 机制：组数/组大小、candidate 率、not-reached、tools/文件、重复、token；
 * - 去重：对 files4 round1 标签做同文件 ±2 行（severity 优先）精确重放。
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = "D:/Project/ReviewAgent-pi";
const BASE = "D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile34/reviewpi";
const FILES4_DIR = path.join(BASE, "exp-multifile-recall-M03-stage3-files4-20261124");
const FILES5_DIR = path.join(BASE, "exp-multifile-recall-M03-stage2-20261124");
const OFF_DIR = path.join(BASE, "exp-multifile-recall-M03-stage2-off-20261124");
const MANIFEST = path.join(
  ROOT,
  "bench/experiments/exp-multifile-recall-M05-stage0-20261124/subset-manifest.json",
);
const OUT_DIR = path.join(ROOT, "bench/experiments/exp-multifile-recall-M03-stage3-files4-20261124");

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
  gt /= present;
  cov /= present;
  gen /= present;
  mat /= present;
  const p = gen ? mat / gen : 0;
  const r = gt ? cov / gt : 0;
  return { gt, cov, gen, mat, p, r, b: p + r ? (2 * p * r) / (p + r) : 0 };
}

function aggregate(rows) {
  const acc = { samples: rows.length, gt: 0, cov: 0, gen: 0, mat: 0 };
  for (const row of rows) {
    acc.gt += row.gt;
    acc.cov += row.cov;
    acc.gen += row.gen;
    acc.mat += row.mat;
  }
  const p = acc.gen ? acc.mat / acc.gen : 0;
  const r = acc.gt ? acc.cov / acc.gt : 0;
  return { ...acc, p, r, b: p + r ? (2 * p * r) / (p + r) : 0 };
}

function bootstrap(aRows, bRows, ids, iterations = 5000) {
  let seed = 0x1234567;
  const rand = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  };
  const score = (acc) => {
    const p = acc.gen ? acc.mat / acc.gen : 0;
    const r = acc.gt ? acc.cov / acc.gt : 0;
    return p + r ? (2 * p * r) / (p + r) : 0;
  };
  const deltas = [];
  for (let iter = 0; iter < iterations; iter += 1) {
    const aa = { gt: 0, cov: 0, gen: 0, mat: 0 };
    const bb = { gt: 0, cov: 0, gen: 0, mat: 0 };
    for (let k = 0; k < ids.length; k += 1) {
      const id = ids[Math.floor(rand() * ids.length)];
      const a = aRows.get(id);
      const b = bRows.get(id);
      for (const key of ["gt", "cov", "gen", "mat"]) {
        aa[key] += a[key];
        bb[key] += b[key];
      }
    }
    deltas.push(score(aa) - score(bb));
  }
  deltas.sort((a, b) => a - b);
  const q = (p) => {
    const index = (deltas.length - 1) * p;
    const lo = Math.floor(index);
    const hi = Math.ceil(index);
    return lo === hi ? deltas[lo] : deltas[lo] + (deltas[hi] - deltas[lo]) * (index - lo);
  };
  return { ci95: [q(0.025), q(0.975)], mean: mean(deltas) };
}

const manifest = readJson(MANIFEST);
const ids = manifest.instances.map((row) => row.instance_id);
const bucketById = new Map(manifest.instances.map((row) => [row.instance_id, row.bucket]));
const files4Rounds = loadRounds(FILES4_DIR, 2);
const files5Rounds = loadRounds(FILES5_DIR, 2);
const offRounds = loadRounds(OFF_DIR, 3);
const files4Rows = new Map(ids.map((id) => [id, avgCounts(files4Rounds, id)]));
const files5Rows = new Map(ids.map((id) => [id, avgCounts(files5Rounds, id)]));
const offRows = new Map(ids.map((id) => [id, avgCounts(offRounds, id)]));

function mechanism(dir) {
  const rows = [];
  let noncached = 0;
  let cache = 0;
  let duration = 0;
  let groups = 0;
  let files = 0;
  let hunks = 0;
  let candidate = 0;
  let notReached = 0;
  let tools = 0;
  let findings = 0;
  let nearDup = 0;
  const sizes = [];
  for (const id of ids) {
    const result = readJson(path.join(dir, `${id}.json`));
    const audit = readJson(result.audit_path);
    const coverage = audit.coverage ?? {};
    const counts = coverage.counts ?? {};
    const list = audit.findings ?? [];
    const shards = audit.shards ?? [];
    const usage = result.token_usage ?? {};
    noncached += (Number(usage.input_tokens) || 0) + (Number(usage.output_tokens) || 0);
    cache += Number(usage.cache_read_input_tokens) || 0;
    duration += result.duration_seconds ?? 0;
    groups += shards.length || 1;
    files += (coverage.files ?? []).length;
    hunks += counts.hunks ?? 0;
    candidate += counts.candidate ?? 0;
    notReached += counts.notReached ?? 0;
    tools += audit.toolCalls ?? 0;
    findings += list.length;
    for (const shard of shards) sizes.push((shard.filePaths ?? []).length);
    const seen = [];
    for (const finding of list) {
      const line = Number(finding.line ?? 0);
      if (seen.some((other) => other.path === finding.file && Math.abs(other.line - line) <= 2)) {
        nearDup += 1;
      }
      seen.push({ path: finding.file, line });
    }
    rows.push({
      id,
      bucket: bucketById.get(id),
      groups: shards.length || 1,
      sizes: shards.map((s) => (s.filePaths ?? []).length),
      hunks: counts.hunks ?? 0,
      candidate: counts.candidate ?? 0,
      notReached: counts.notReached ?? 0,
      findings: list.length,
    });
  }
  return {
    rows,
    noncached,
    cache,
    duration,
    groups,
    files,
    hunks,
    candidate,
    notReached,
    tools,
    findings,
    nearDup,
    sizes,
  };
}

function bucketOf(rows, bucket, get) {
  return aggregate(
    rows.filter((row) => row.bucket === bucket).map((row) => get(row.instance_id)),
  );
}

// ---------- 去重模拟 ----------
function simulateDedupe(instanceId) {
  const result = readJson(path.join(FILES4_DIR, `${instanceId}.json`));
  const audit = readJson(result.audit_path);
  const round = files4Rounds[0];
  const metrics = round.eval_res.find((row) => row.instance_id === instanceId);
  const output = result.review_output ?? [];
  const findings = audit.findings ?? [];
  const gens = metrics.generated_comments ?? [];
  if (output.length !== findings.length || output.length !== gens.length) {
    throw new Error(`alignment mismatch ${instanceId}`);
  }
  const severityRank = (s) => ({ P0: 4, P1: 3, P2: 2, P3: 1 })[s] ?? 0;
  const items = output.map((item, index) => ({
    index,
    path: item.file,
    line: item.line,
    severity: item.severity,
    confidence: Number(item.confidence ?? 0),
  }));
  const ordered = [...items].sort(
    (a, b) =>
      severityRank(b.severity) - severityRank(a.severity) ||
      b.confidence - a.confidence ||
      a.index - b.index,
  );
  const kept = [];
  for (const item of ordered) {
    if (kept.some((other) => other.path === item.path && Math.abs(other.line - item.line) <= 2)) continue;
    kept.push(item);
  }
  const keptSet = new Set(kept.map((item) => item.index));
  const covered = new Set();
  let generated = 0;
  let matched = 0;
  for (const index of [...keptSet].sort((a, b) => a - b)) {
    generated += 1;
    const hits = gens[index].matched_gt_indices ?? [];
    let isNew = false;
    for (const gt of hits) {
      if (!covered.has(gt)) {
        isNew = true;
        covered.add(gt);
      }
    }
    if (isNew) matched += 1;
  }
  return { gt: (metrics.comments ?? []).length, cov: covered.size, gen: generated, mat: matched };
}

const dedupeRows = new Map(ids.map((id) => [id, simulateDedupe(id)]));
const files4Agg = aggregate([...files4Rows.values()]);
const files5Agg = aggregate([...files5Rows.values()]);
const offAgg = aggregate([...offRows.values()]);
const dedupeAgg = aggregate([...dedupeRows.values()]);
const boot4off = bootstrap(files4Rows, offRows, ids);
const boot4to5 = bootstrap(files4Rows, files5Rows, ids);
const mech4 = mechanism(FILES4_DIR);
const mech5 = mechanism(FILES5_DIR);

const buckets = ["6-10", "11-20", "21+"];
const byBucket = buckets.map((bucket) => ({
  bucket,
  samples: manifest.instances.filter((row) => row.bucket === bucket).length,
  files4: bucketOf(manifest.instances, bucket, (id) => files4Rows.get(id)),
  files5: bucketOf(manifest.instances, bucket, (id) => files5Rows.get(id)),
  off: bucketOf(manifest.instances, bucket, (id) => offRows.get(id)),
  dedupe: bucketOf(manifest.instances, bucket, (id) => dedupeRows.get(id)),
}));

const lines = [];
lines.push("# M-03 Stage 3：maxFilesPerGroup=4");
lines.push("");
lines.push(`- files4：${FILES4_DIR}`);
lines.push(`- files5：${FILES5_DIR}`);
lines.push(`- off：${OFF_DIR}`);
lines.push(`- judge：files4 ${files4Rounds.length} 轮 / files5 ${files5Rounds.length} 轮 / off ${offRounds.length} 轮`);
lines.push("");
lines.push("## 质量");
lines.push("");
lines.push("| 运行 | P | R | B | 覆盖 GT | 生成 | 命中 |");
lines.push("|---|---:|---:|---:|---:|---:|---:|");
for (const [name, agg] of [
  ["files4", files4Agg],
  ["files5", files5Agg],
  ["off", offAgg],
  ["files4 + ±2 去重（重放）", dedupeAgg],
]) {
  lines.push(
    `| ${name} | ${pct(agg.mat, agg.gen)} | ${pct(agg.cov, agg.gt)} | **${pct(agg.b, 1)}** | ${agg.cov.toFixed(1)} | ${agg.gen.toFixed(1)} | ${agg.mat.toFixed(1)} |`,
  );
}
lines.push("");
lines.push(`- files4 vs off：ΔB ${((files4Agg.b - offAgg.b) * 100).toFixed(1)}pp，95% CI ${(boot4off.ci95[0] * 100).toFixed(1)} ~ ${(boot4off.ci95[1] * 100).toFixed(1)}pp`);
lines.push(`- files4 vs files5：ΔB ${((files4Agg.b - files5Agg.b) * 100).toFixed(1)}pp，95% CI ${(boot4to5.ci95[0] * 100).toFixed(1)} ~ ${(boot4to5.ci95[1] * 100).toFixed(1)}pp`);
lines.push("");
lines.push("## 分档");
lines.push("");
lines.push("| 档位 | 样本 | files4 P/R/B | files5 P/R/B | off P/R/B | files4 ΔB vs off | 去重后 B |");
lines.push("|---|---:|---|---|---|---:|---:|");
for (const entry of byBucket) {
  const fmt = (a) => `${pct(a.mat, a.gen)} / ${pct(a.cov, a.gt)} / ${pct(a.b, 1)}`;
  lines.push(
    `| ${entry.bucket} | ${entry.samples} | ${fmt(entry.files4)} | ${fmt(entry.files5)} | ${fmt(entry.off)} | ${((entry.files4.b - entry.off.b) * 100).toFixed(1)}pp | ${pct(entry.dedupe.b, 1)} |`,
  );
}
lines.push("");
lines.push("## 机制与成本");
lines.push("");
lines.push("| 指标 | files4 | files5 | 倍数/差值 |");
lines.push("|---|---:|---:|---:|");
lines.push(`| 组数 | ${mech4.groups} | ${mech5.groups} | ${(mech4.groups / mech5.groups).toFixed(2)}x |`);
lines.push(`| 最大组文件数 | ${Math.max(...mech4.sizes)} | ${Math.max(...mech5.sizes)} | — |`);
lines.push(`| 5 文件组 | ${mech4.sizes.filter((s) => s === 5).length} | ${mech5.sizes.filter((s) => s === 5).length} | — |`);
lines.push(`| 4 文件组 | ${mech4.sizes.filter((s) => s === 4).length} | ${mech5.sizes.filter((s) => s === 4).length} | — |`);
lines.push(`| candidate hunk | ${pct(mech4.candidate, mech4.hunks)} | ${pct(mech5.candidate, mech5.hunks)} | — |`);
lines.push(`| not-reached hunk | ${pct(mech4.notReached, mech4.hunks)} | ${pct(mech5.notReached, mech5.hunks)} | — |`);
lines.push(`| tools / 文件 | ${(mech4.tools / mech4.files).toFixed(2)} | ${(mech5.tools / mech5.files).toFixed(2)} | ${((mech4.tools / mech4.files) / (mech5.tools / mech5.files)).toFixed(2)}x |`);
lines.push(`| findings | ${mech4.findings} | ${mech5.findings} | ${(mech4.findings / mech5.findings).toFixed(2)}x |`);
lines.push(`| ±2 行重复 | ${mech4.nearDup} | ${mech5.nearDup} | — |`);
lines.push(`| 非缓存 token | ${mech4.noncached.toLocaleString("en-US")} | ${mech5.noncached.toLocaleString("en-US")} | ${(mech4.noncached / mech5.noncached).toFixed(2)}x |`);
lines.push(`| 总 token | ${(mech4.noncached + mech4.cache).toLocaleString("en-US")} | ${(mech5.noncached + mech5.cache).toLocaleString("en-US")} | ${((mech4.noncached + mech4.cache) / (mech5.noncached + mech5.cache)).toFixed(2)}x |`);
lines.push(`| 耗时求和 | ${Math.round(mech4.duration).toLocaleString("en-US")}s | ${Math.round(mech5.duration).toLocaleString("en-US")}s | ${(mech4.duration / mech5.duration).toFixed(2)}x |`);
lines.push("");
lines.push("## 分档 candidate");
lines.push("");
lines.push("| 档位 | files4 组数 | files4 candidate | files5 组数 | files5 candidate |");
lines.push("|---|---:|---:|---:|---:|");
for (const bucket of buckets) {
  const a = mech4.rows.filter((row) => row.bucket === bucket);
  const b = mech5.rows.filter((row) => row.bucket === bucket);
  const sum = (rows, key) => rows.reduce((n, row) => n + row[key], 0);
  const ah = sum(a, "hunks");
  const bh = sum(b, "hunks");
  lines.push(
    `| ${bucket} | ${sum(a, "groups")} | ${pct(sum(a, "candidate"), ah)} | ${sum(b, "groups")} | ${pct(sum(b, "candidate"), bh)} |`,
  );
}
lines.push("");
lines.push("## 判读");
lines.push("");
lines.push("- 如果 files4 的组数接近预检（约 154）、5 文件组为 0，说明配置生效。");
lines.push("- 重点看 11–20：files4 的 B 是否回到 off 附近，candidate 率是否从 11–14% 上升。");
lines.push("- 成本代价：组数/ token 的增量是否可接受；若 token 增量远大于质量增量，需要收紧。");
lines.push("- 去重是零成本后处理，仍应叠加评估。");
lines.push("");
lines.push("## 结论");
lines.push("");
lines.push("- **cap4 生效**：160 组、5 文件组 0、4 文件组 95；组数 +18%，非缓存 token +17%，耗时 +10%。");
lines.push("- **质量没有变好**：files4 B 26.2 vs files5 28.5（Δ −2.2pp，CI −5.6 ~ +1.2）；11–20 B 22.9，仍比 off 低 6.7pp。");
lines.push("- **机制没有出现预期跳变**：11–20 candidate 14.0%→16.2%，只 +2.2pp；recall 30.6→29.7，反而略降；findings +8%，重复 91→98。");
lines.push("- **结论：单纯把 5 降到 4 不解决问题**。先前“3–4 文件组更好”是组构成/样本混杂，不是容量因果；cap4 用 +17% token 换来略差的 B，不应进默认。");
lines.push("- 下一步应转向“组内每文件/每 hunk 的枚举与输出纪律”，而不是继续调组大小；或验证语义分组是否能在同等组大小下提高同质性。");
lines.push("- 限制：files4 只有 1 轮 judge；但成本/机制证据已足以否决“cap4 作为默认”。");

const report = {
  generatedAt: new Date().toISOString(),
  quality: { files4: files4Agg, files5: files5Agg, off: offAgg, dedupe: dedupeAgg },
  bootstrap: { files4VsOff: boot4off, files4VsFiles5: boot4to5 },
  byBucket,
  mechanism: { files4: mech4, files5: mech5 },
  dedupeRows: Object.fromEntries(dedupeRows),
};
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, "stage3-report.json"), JSON.stringify(report, null, 2), "utf8");
fs.writeFileSync(path.join(OUT_DIR, "stage3-report.md"), lines.join("\n") + "\n", "utf8");
process.stdout.write(lines.join("\n") + "\n");
