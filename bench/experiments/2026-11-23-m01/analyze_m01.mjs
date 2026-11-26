#!/usr/bin/env node
/**
 * M-01 汇总：当前默认 91 条基线 vs v3 / OCR，按文件数 6 档。
 *
 * 口径（与 .scratch/exp-multifile-recall/map.md「现状证据」一致）：
 * - 样本：iterF91 的 91 条交集 / 588 GT。
 * - 指标：文件级语义 P/R/B（GT 侧 comments[].file_semantic_match，生成侧
 *   generated_comments[].hit_new_gt），先跨实例累加计数再算 P/R/B。
 * - 分档：每个 instance 的文件数**固定取 v3 覆盖账本**（audit.coverage.files 长度），
 *   三个 arm 共用同一分桶，避免分桶漂移污染 ΔB。
 * - 机制：tools/文件、findings/GT、token、shard 分布取各 arm 自己的账本。
 *
 * 用法：
 *   node bench/experiments/2026-11-23-m01/analyze_m01.mjs \
 *     --new-results <run dir> --new-metrics <metrics_claude_*.json> \
 *     --v3-results D:/Project/ReviewAgent-pi/bench/experiments/2026-11-21-f02/baseline-f91-v3/results \
 *     --v3-metrics  D:/Project/ReviewAgent-pi/bench/experiments/2026-11-21-f02/baseline-f91-v3/metrics.json \
 *     --ocr-metrics D:/Project/ReviewAgent-pi/bench/aacr-bench-v2/ocr/full/metrics_ocr_20261116_161311.json \
 *     --dataset D:/Project/ReviewAgent-pi/bench/aacr-bench-v2/configs/iterF91.jsonl \
 *     --out bench/experiments/2026-11-23-m01/report.json
 */
import fs from "node:fs";
import path from "node:path";

const BUCKETS = [
  { key: "1", label: "1", min: 1, max: 1 },
  { key: "2-3", label: "2–3", min: 2, max: 3 },
  { key: "4-5", label: "4–5", min: 4, max: 5 },
  { key: "6-10", label: "6–10", min: 6, max: 10 },
  { key: "11-20", label: "11–20", min: 11, max: 20 },
  { key: "21+", label: "21+", min: 21, max: Infinity },
];

function parseArgs(argv) {
  const out = { iterations: 5000 };
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) throw new Error(`unexpected argument: ${arg}`);
    const key = arg.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    const value = argv[i + 1];
    if (value === undefined) throw new Error(`missing value for ${arg}`);
    out[key] = value;
    i += 1;
  }
  for (const required of ["newResults", "v3Results", "v3Metrics", "ocrMetrics", "dataset"]) {
    if (!out[required]) throw new Error(`missing --${required.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`);
  }
  out.iterations = Number(out.iterations) || 5000;
  return out;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function fileExists(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function resolveMetrics(resultsDir) {
  const files = fs
    .readdirSync(resultsDir)
    .filter((name) => /^metrics_claude_.*\.json$/.test(name) && !name.includes("average"))
    .map((name) => path.join(resultsDir, name));
  if (files.length === 0) throw new Error(`no metrics_claude_*.json under ${resultsDir}`);
  files.sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs);
  return files[files.length - 1];
}

function findAuditPath(resultsDir, instanceId) {
  const resultFile = path.join(resultsDir, `${instanceId}.json`);
  if (!fileExists(resultFile)) return null;
  const result = readJson(resultFile);
  const fromResult = result.audit_path || null;
  if (fromResult && fileExists(fromResult)) return fromResult;
  // 分片 run 的外层 audit 也可能在结果里；兜底扫 tasks/<id>/audit/*.json，取最新。
  const auditDir = path.join(resultsDir, ".reviewpi", "tasks", instanceId, "audit");
  if (!fs.existsSync(auditDir)) return null;
  const audits = fs
    .readdirSync(auditDir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => path.join(auditDir, name));
  if (audits.length === 0) return null;
  audits.sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs);
  return audits[audits.length - 1];
}

function armFromMetrics(metricsPath, resultsDir) {
  const metrics = readJson(metricsPath);
  const rows = new Map();
  for (const res of metrics.eval_res || []) {
    const comments = (res.comments || []).filter((c) => Boolean(c.note));
    const generated = res.generated_comments || [];
    const row = {
      instanceId: res.instance_id,
      gt: comments.length,
      covered: comments.filter((c) => c.file_semantic_match === true).length,
      generated: generated.length,
      matched: generated.filter((c) => c.hit_new_gt === true).length,
      files: null,
      toolCalls: null,
      rounds: null,
      shardCount: null,
      truncated: null,
      coverageStatuses: null,
      durationSeconds: null,
      tokens: null,
    };
    const auditPath = findAuditPath(resultsDir, res.instance_id);
    if (auditPath) {
      const audit = readJson(auditPath);
      const files = audit.coverage?.files;
      row.files = Array.isArray(files) ? files.length : null;
      row.toolCalls = Number.isFinite(audit.toolCalls) ? audit.toolCalls : null;
      row.rounds = Number.isFinite(audit.rounds) ? audit.rounds : null;
      row.shardCount = Array.isArray(audit.shards) ? audit.shards.length : null;
      row.truncated = audit.truncated === true;
      const counts = audit.coverage?.counts;
      if (counts && typeof counts === "object") row.coverageStatuses = counts;
    }
    const resultFile = path.join(resultsDir, `${res.instance_id}.json`);
    if (fileExists(resultFile)) {
      const result = readJson(resultFile);
      row.durationSeconds = Number.isFinite(result.duration_seconds) ? result.duration_seconds : null;
      const usage = result.token_usage || {};
      const nonCached =
        Number(usage.inputTokens ?? usage.input_tokens ?? usage.input ?? 0) +
        Number(usage.outputTokens ?? usage.output_tokens ?? usage.output ?? 0);
      row.tokens = Number.isFinite(nonCached) ? nonCached : null;
    }
    rows.set(res.instance_id, row);
  }
  return { metricsPath, summary: metrics.summary || {}, rows };
}

function bucketOf(files) {
  if (!Number.isFinite(files)) return null;
  return BUCKETS.find((b) => files >= b.min && files <= b.max) || null;
}

function aggregate(rows, ids) {
  const acc = { samples: 0, gt: 0, covered: 0, generated: 0, matched: 0 };
  for (const id of ids) {
    const row = rows.get(id);
    if (!row) continue;
    acc.samples += 1;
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

function pct(value) {
  return `${(value * 100).toFixed(1)}%`;
}

function deltaPct(value) {
  return `${value >= 0 ? "+" : ""}${(value * 100).toFixed(1)}pp`;
}

function quantile(sorted, p) {
  if (sorted.length === 0) return 0;
  const index = (sorted.length - 1) * p;
  const lo = Math.floor(index);
  const hi = Math.ceil(index);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (index - lo);
}

function bootstrapDelta(rowsA, rowsB, ids, iterations) {
  // 成对 bootstrap：同一次有放回抽样同时作用于两个 arm，估计 ΔB。
  const deltas = [];
  const n = ids.length;
  const accum = () => ({ gt: 0, covered: 0, generated: 0, matched: 0 });
  let seed = 0x9e3779b9;
  const rand = () => {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    return ((seed >>> 0) % 1_000_000) / 1_000_000;
  };
  for (let iter = 0; iter < iterations; iter += 1) {
    const a = accum();
    const b = accum();
    for (let i = 0; i < n; i += 1) {
      const id = ids[Math.floor(rand() * n)];
      const ra = rowsA.get(id);
      const rb = rowsB.get(id);
      if (!ra || !rb) continue;
      a.gt += ra.gt; a.covered += ra.covered; a.generated += ra.generated; a.matched += ra.matched;
      b.gt += rb.gt; b.covered += rb.covered; b.generated += rb.generated; b.matched += rb.matched;
    }
    const score = (x) => {
      const p = x.generated ? x.matched / x.generated : 0;
      const r = x.gt ? x.covered / x.gt : 0;
      return p + r ? (2 * p * r) / (p + r) : 0;
    };
    deltas.push(score(a) - score(b));
  }
  deltas.sort((x, y) => x - y);
  return {
    iterations,
    mean: deltas.reduce((x, y) => x + y, 0) / deltas.length,
    ci95: [quantile(deltas, 0.025), quantile(deltas, 0.975)],
  };
}

function mechanism(arm, ids) {
  let toolCalls = 0;
  let files = 0;
  let duration = 0;
  let tokens = 0;
  let generated = 0;
  let gt = 0;
  let samples = 0;
  const withFiles = [];
  const rounds = {};
  const shards = { "no-shard": 0, "2": 0, "3-4": 0, "5+": 0 };
  for (const id of ids) {
    const row = arm.rows.get(id);
    if (!row) continue;
    samples += 1;
    toolCalls += row.toolCalls || 0;
    files += row.files || 0;
    duration += row.durationSeconds || 0;
    tokens += row.tokens || 0;
    generated += row.generated;
    gt += row.gt;
    if (Number.isFinite(row.files) && row.files > 0 && Number.isFinite(row.toolCalls)) {
      withFiles.push(row.toolCalls / row.files);
    }
    const roundKey = String(row.rounds ?? "?");
    rounds[roundKey] = (rounds[roundKey] || 0) + 1;
    if (row.shardCount === null) shards["no-shard"] += 1;
    else if (row.shardCount <= 2) shards["2"] += 1;
    else if (row.shardCount <= 4) shards["3-4"] += 1;
    else shards["5+"] += 1;
  }
  const mean = (values) => (values.length ? values.reduce((x, y) => x + y, 0) / values.length : 0);
  return {
    samples,
    totalToolCalls: toolCalls,
    totalFiles: files,
    toolsPerFile: mean(withFiles),
    toolsPerFileMax: withFiles.length ? Math.max(...withFiles) : 0,
    totalDurationSeconds: duration,
    avgDurationSeconds: samples ? duration / samples : 0,
    nonCachedTokens: tokens,
    findingsPerGt: gt ? generated / gt : 0,
    rounds,
    shards,
  };
}

function tableRow(label, agg) {
  return `| ${label} | ${agg.samples} / ${agg.gt} | ${pct(agg.precision)} / ${pct(agg.recall)} / **${pct(agg.balanced)}** | ${agg.covered} | ${agg.generated} | ${agg.matched} |`;
}

function main() {
  const args = parseArgs(process.argv);
  const datasetIds = readJsonLines(args.dataset).map((row) => row.instance_id);
  const idSet = new Set(datasetIds);

  const v3 = armFromMetrics(args.v3Metrics, args.v3Results);
  const newMetrics = args.newMetrics || resolveMetrics(args.newResults);
  const current = armFromMetrics(newMetrics, args.newResults);
  const ocrRaw = armFromMetrics(args.ocrMetrics, args.newResults); // OCR 无本仓 result/audit，只用 eval_res
  const ocr = { metricsPath: args.ocrMetrics, summary: ocrRaw.summary, rows: new Map() };
  for (const id of datasetIds) {
    const row = ocrRaw.rows.get(id);
    if (row) ocr.rows.set(id, row);
  }

  const ids = datasetIds.filter((id) => current.rows.has(id) && v3.rows.has(id) && ocr.rows.has(id));
  const missing = {
    current: datasetIds.filter((id) => !current.rows.has(id)),
    v3: datasetIds.filter((id) => !v3.rows.has(id)),
    ocr: datasetIds.filter((id) => !ocr.rows.has(id)),
  };

  const bucketIds = new Map(BUCKETS.map((b) => [b.key, []]));
  const bucketDrift = [];
  for (const id of ids) {
    const v3Row = v3.rows.get(id);
    const bucket = bucketOf(v3Row.files);
    if (!bucket) {
      bucketDrift.push({ instanceId: id, reason: "v3-files-missing" });
      continue;
    }
    bucketIds.get(bucket.key).push(id);
    const currentRow = current.rows.get(id);
    if (Number.isFinite(currentRow.files) && currentRow.files !== v3Row.files) {
      bucketDrift.push({ instanceId: id, v3Files: v3Row.files, currentFiles: currentRow.files });
    }
  }

  const overall = {
    current: aggregate(current.rows, ids),
    v3: aggregate(v3.rows, ids),
    ocr: aggregate(ocr.rows, ids),
  };

  const buckets = BUCKETS.map((b) => {
    const bucketSamples = bucketIds.get(b.key);
    return {
      key: b.key,
      label: b.label,
      current: aggregate(current.rows, bucketSamples),
      v3: aggregate(v3.rows, bucketSamples),
      ocr: aggregate(ocr.rows, bucketSamples),
    };
  });

  const bootstrap = {
    vsV3: bootstrapDelta(current.rows, v3.rows, ids, args.iterations),
    vsOcr: bootstrapDelta(current.rows, ocr.rows, ids, args.iterations),
  };

  const mechanisms = {
    current: mechanism(current, ids),
    v3: mechanism(v3, ids),
    ocr: { samples: ocr.rows.size, note: "OCR 无本仓 audit；tools/文件、shard 不可得" },
  };

  const report = {
    generatedAt: new Date().toISOString(),
    dataset: path.resolve(args.dataset),
    ids: ids.length,
    inputs: {
      currentMetrics: path.resolve(newMetrics),
      currentResults: path.resolve(args.newResults),
      v3Metrics: path.resolve(args.v3Metrics),
      v3Results: path.resolve(args.v3Results),
      ocrMetrics: path.resolve(args.ocrMetrics),
    },
    missing,
    overall,
    buckets,
    bootstrap,
    mechanisms,
    bucketDrift,
  };

  const lines = [];
  lines.push("# M-01 当前默认 91 条基线汇总");
  lines.push("");
  lines.push(`- 生成时间：${report.generatedAt}`);
  lines.push(`- 交集：${ids.length} / ${datasetIds.length} 条`);
  lines.push(`- 当前 metrics：\`${report.inputs.currentMetrics}\``);
  lines.push("");
  lines.push("## 全量");
  lines.push("");
  lines.push("| 运行 | 样本 / GT | P / R / B | 覆盖 GT | 生成意见 | 命中生成 |");
  lines.push("|---|---|---|---:|---:|---:|");
  lines.push(tableRow("当前默认", overall.current));
  lines.push(tableRow("v3 baseline", overall.v3));
  lines.push(tableRow("OCR", overall.ocr));
  lines.push("");
  lines.push(`- ΔB（当前 − v3）：${deltaPct(overall.current.balanced - overall.v3.balanced)}；成对 bootstrap 95% CI ${deltaPct(bootstrap.vsV3.ci95[0])} ~ ${deltaPct(bootstrap.vsV3.ci95[1])}（${bootstrap.vsV3.iterations} 次）`);
  lines.push(`- ΔB（当前 − OCR）：${deltaPct(overall.current.balanced - overall.ocr.balanced)}；成对 bootstrap 95% CI ${deltaPct(bootstrap.vsOcr.ci95[0])} ~ ${deltaPct(bootstrap.vsOcr.ci95[1])}（${bootstrap.vsOcr.iterations} 次）`);
  lines.push("");
  lines.push("## 按文件数（分桶固定取 v3 覆盖账本）");
  lines.push("");
  lines.push("| 文件数 | 样本 / GT | 当前 P/R/B | v3 P/R/B | OCR P/R/B | ΔB 当前−v3 | ΔB 当前−OCR |");
  lines.push("|---|---|---|---|---|---:|---:|");
  for (const b of buckets) {
    lines.push(
      `| ${b.label} | ${b.current.samples} / ${b.current.gt} | ${pct(b.current.precision)} / ${pct(b.current.recall)} / **${pct(b.current.balanced)}** | ` +
        `${pct(b.v3.precision)} / ${pct(b.v3.recall)} / ${pct(b.v3.balanced)} | ` +
        `${pct(b.ocr.precision)} / ${pct(b.ocr.recall)} / ${pct(b.ocr.balanced)} | ` +
        `${deltaPct(b.current.balanced - b.v3.balanced)} | ${deltaPct(b.current.balanced - b.ocr.balanced)} |`,
    );
  }
  lines.push("");
  lines.push("## 机制");
  lines.push("");
  lines.push("| 运行 | tools/文件（均值） | findings/GT | 非缓存 token | 总耗时 | rounds | shard 分布 |");
  lines.push("|---|---:|---:|---:|---:|---|---|");
  const mCur = mechanisms.current;
  lines.push(
    `| 当前默认 | ${mCur.toolsPerFile.toFixed(2)} | ${mCur.findingsPerGt.toFixed(2)} | ${mCur.nonCachedTokens.toLocaleString("en-US")} | ${Math.round(mCur.totalDurationSeconds).toLocaleString("en-US")}s | ${JSON.stringify(mCur.rounds)} | ${JSON.stringify(mCur.shards)} |`,
  );
  const mV3 = mechanisms.v3;
  lines.push(
    `| v3 baseline | ${mV3.toolsPerFile.toFixed(2)} | ${mV3.findingsPerGt.toFixed(2)} | ${mV3.nonCachedTokens.toLocaleString("en-US")} | ${Math.round(mV3.totalDurationSeconds).toLocaleString("en-US")}s | ${JSON.stringify(mV3.rounds)} | ${JSON.stringify(mV3.shards)} |`,
  );
  lines.push("| OCR | — | — | — | — | — | — |");
  lines.push("");
  if (missing.current.length || missing.v3.length || missing.ocr.length) {
    lines.push("## 缺失");
    lines.push("");
    for (const [key, list] of Object.entries(missing)) {
      if (list.length) lines.push(`- ${key}: ${list.length} 条（${list.join(", ")}）`);
    }
    lines.push("");
  }
  if (bucketDrift.length) {
    lines.push("## 分桶漂移");
    lines.push("");
    lines.push(`当前 arm 的覆盖文件数与 v3 不一致 ${bucketDrift.length} 条；分档表仍用 v3 文件数。`);
    lines.push("");
    for (const row of bucketDrift.slice(0, 20)) {
      lines.push(`- \`${row.instanceId}\`: ${row.reason || `v3=${row.v3Files} current=${row.currentFiles}`}`);
    }
    if (bucketDrift.length > 20) lines.push(`- … 其余 ${bucketDrift.length - 20} 条见 report.json`);
    lines.push("");
  }

  const outPath = args.out || "bench/experiments/2026-11-23-m01/report.json";
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2), "utf8");
  fs.writeFileSync(outPath.replace(/\.json$/, ".md"), lines.join("\n"), "utf8");
  process.stdout.write(lines.join("\n") + "\n");
  process.stderr.write(`\nwrote ${outPath} and ${outPath.replace(/\.json$/, ".md")}\n`);
}

function readJsonLines(file) {
  return fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
}

main();
