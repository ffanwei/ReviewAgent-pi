#!/usr/bin/env node
/**
 * 多文件变差归因：把 GT 逐条映射到 coverage 账本 + toolCallLog，区分
 *   1) 文件根本没被读（get_file 未覆盖）
 *   2) 读了但该 hunk 没有任何信号（not-reached / no-signal）
 *   3) 读了且有 no-issue 判断（判断错）
 *   4) 有 candidate 但最终没报（证据门/合并丢失）
 *
 * 用法：
 *   node bench/experiments/2026-11-23-m01/analyze_multifile_cause.mjs \
 *     --results-dir <m01 run dir> \
 *     --metrics <metrics_claude_*.json> \
 *     --out bench/experiments/2026-11-23-m01/cause.json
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
  const out = {};
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) throw new Error(`unexpected argument: ${arg}`);
    const key = arg.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    out[key] = argv[i + 1];
    i += 1;
  }
  for (const key of ["resultsDir", "metrics"]) if (!out[key]) throw new Error(`missing --${key}`);
  out.out = out.out || "bench/experiments/2026-11-23-m01/cause.json";
  return out;
}

const norm = (p) => (p || "").replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const bucketOf = (files) => BUCKETS.find((b) => files >= b.min && files <= b.max) || null;
const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : "—");
const pctNum = (n, d) => (d ? n / d : 0);

function resolveAudit(resultsDir, instanceId) {
  const resultFile = path.join(resultsDir, `${instanceId}.json`);
  if (!fs.existsSync(resultFile)) return null;
  const result = readJson(resultFile);
  if (result.audit_path && fs.existsSync(result.audit_path)) return result.audit_path;
  const dir = path.join(resultsDir, ".reviewpi", "tasks", instanceId, "audit");
  if (!fs.existsSync(dir)) return null;
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
  return files.length ? path.join(dir, files[files.length - 1]) : null;
}

function hunkRange(hunk, side) {
  const range = side === "left" ? hunk.old : hunk.new;
  if (!range) return null;
  const start = Number(range.start);
  const count = Number(range.count);
  return Number.isFinite(start) && Number.isFinite(count) ? [start, start + Math.max(count, 1) - 1] : null;
}

function overlaps(a, b) {
  return a[0] <= b[1] && b[0] <= a[1];
}

function classifyGt(comment, fileEntry) {
  const side = comment.side === "left" ? "left" : "right";
  const from = Number(comment.from_line ?? comment.start_line ?? comment.line ?? 0);
  const to = Math.max(from, Number(comment.to_line ?? comment.end_line ?? from));
  if (!fileEntry) return { status: "file-not-in-diff", hunk: null, match: "none" };
  const candidates = [];
  for (const hunk of fileEntry.hunks || []) {
    const range = hunkRange(hunk, side) || hunkRange(hunk, side === "left" ? "right" : "left");
    if (!range) continue;
    if (overlaps([from, to || from], range)) candidates.push({ hunk, range });
  }
  if (candidates.length > 0) {
    const overlap = (range) => Math.max(0, Math.min(range[1], to) - Math.max(range[0], from));
    candidates.sort((a, b) => overlap(b.range) - overlap(a.range));
    return { status: candidates[0].hunk.status || "unknown", hunk: candidates[0].hunk, match: "exact" };
  }
  // 行号对不上（base..head GT vs merge-base hunk）：退到同文件最近 hunk，并显式标注。
  let nearest = null;
  for (const hunk of fileEntry.hunks || []) {
    const range = hunkRange(hunk, side) || hunkRange(hunk, side === "left" ? "right" : "left");
    if (!range) continue;
    const distance = from < range[0] ? range[0] - from : from > range[1] ? from - range[1] : 0;
    if (!nearest || distance < nearest.distance) nearest = { hunk, distance };
  }
  if (nearest) {
    return { status: nearest.hunk.status || "unknown", hunk: nearest.hunk, match: "nearest", distance: nearest.distance };
  }
  return { status: "unknown", hunk: null, match: "file" };
}

function loadInstance(row, auditPath) {
  const audit = readJson(auditPath);
  const files = (audit.coverage?.files || []).map((f) => ({
    file: norm(f.file),
    hunks: f.hunks || [],
  }));
  const byFile = new Map(files.map((f) => [f.file, f]));
  const reads = new Set();
  const touches = new Set();
  const readRanges = new Map();
  let getFileCalls = 0;
  for (const call of audit.toolCallLog || []) {
    let args = {};
    try {
      args = JSON.parse(call.argumentsJson || "{}");
    } catch {
      // ignore malformed log entries
    }
    const p = norm(args.path || args.file || "");
    if (call.name === "review.get_file" && p) {
      getFileCalls += 1;
      reads.add(p);
      touches.add(p);
      const start = Number.isFinite(Number(args.startLine)) ? Number(args.startLine) : 0;
      const end = Number.isFinite(Number(args.endLine)) ? Number(args.endLine) : Number.POSITIVE_INFINITY;
      if (!readRanges.has(p)) readRanges.set(p, []);
      readRanges.get(p).push([Math.min(start, end), Math.max(start, end)]);
    } else if (p) {
      touches.add(p);
    }
  }
  const gtLineRead = (file, from, to) => {
    const ranges = readRanges.get(file);
    if (!ranges || ranges.length === 0) return false;
    return ranges.some(([start, end]) => overlaps([from, to], [start, end]));
  };
  const findings = (audit.findings || []).map((f) => ({ file: norm(f.file), line: f.line, severity: f.severity }));

  const gtRows = (row.comments || [])
    .filter((c) => Boolean(c.note))
    .map((c) => {
      const file = norm(c.path);
      const cls = classifyGt(c, byFile.get(file));
      const from = Number(c.from_line ?? c.start_line ?? c.line ?? 0);
      const to = Math.max(from, Number(c.to_line ?? c.end_line ?? from));
      return {
        file,
        fileRank: files.findIndex((f) => f.file === file),
        covered: c.file_semantic_match === true,
        gtStatus: cls.status,
        hunkMatch: cls.match,
        hunkDistance: cls.distance ?? null,
        read: reads.has(file),
        gtLineRead: gtLineRead(file, from, to),
        touched: touches.has(file),
      };
    });

  const generated = (row.generated_comments || []).map((c) => ({
    file: norm(c.path),
    coveredNew: c.hit_new_gt === true,
    fileRank: files.findIndex((f) => f.file === norm(c.path)),
  }));

  const fileStats = files.map((f, index) => {
    const hunks = f.hunks.length;
    const candidate = f.hunks.filter((h) => h.status === "candidate").length;
    const noIssue = f.hunks.filter((h) => h.status === "no-issue").length;
    const notReached = f.hunks.filter((h) => h.status === "not-reached").length;
    return {
      file: f.file,
      rank: index,
      rankNorm: files.length > 1 ? index / (files.length - 1) : 0,
      hunks,
      candidate,
      noIssue,
      notReached,
      read: reads.has(f.file),
      touched: touches.has(f.file),
      findings: findings.filter((x) => x.file === f.file).length,
      gt: gtRows.filter((g) => g.file === f.file),
    };
  });

  return {
    instanceId: row.instance_id,
    files: files.length,
    hunks: files.reduce((n, f) => n + f.hunks.length, 0),
    readFiles: fileStats.filter((f) => f.read).length,
    touchedFiles: touches.size,
    getFileCalls,
    toolCalls: audit.toolCalls ?? 0,
    rounds: audit.rounds ?? null,
    truncated: audit.truncated === true,
    reads,
    touches,
    gtRows,
    generated,
    findings,
    fileStats,
  };
}

function summarize(instances) {
  const acc = {
    instances: 0,
    files: 0,
    hunks: 0,
    candidateHunks: 0,
    noIssueHunks: 0,
    notReachedHunks: 0,
    findings: 0,
    readFiles: 0,
    getFileCalls: 0,
    gt: 0,
    covered: 0,
    missed: 0,
    generated: 0,
    generatedHit: 0,
    status: {},
    statusSplit: {},
    match: {},
    readSplit: { read: { gt: 0, covered: 0 }, notRead: { gt: 0, covered: 0 } },
    readHunks: { read: { hunks: 0, candidate: 0 }, notRead: { hunks: 0, candidate: 0 } },
    readStatusSplit: {},
    lineReadSplit: { read: { gt: 0, covered: 0 }, notRead: { gt: 0, covered: 0 } },
    missedRead: { read: 0, notRead: 0 },
    missedLineRead: { read: 0, notRead: 0 },
    missedStatus: {},
    candidateMissed: 0,
    noIssueMissed: 0,
    notReachedMissed: 0,
  };
  for (const inst of instances) {
    acc.instances += 1;
    acc.files += inst.files;
    acc.hunks += inst.hunks;
    acc.readFiles += inst.fileStats.filter((f) => f.read).length;
    acc.getFileCalls += inst.getFileCalls;
    acc.findings += inst.findings.length;
    acc.generated += inst.generated.length;
    acc.generatedHit += inst.generated.filter((g) => g.coveredNew).length;
    for (const f of inst.fileStats) {
      acc.candidateHunks += f.candidate;
      acc.noIssueHunks += f.noIssue;
      acc.notReachedHunks += f.notReached;
      const hunkKey = f.read ? "read" : "notRead";
      acc.readHunks[hunkKey].hunks += f.hunks;
      acc.readHunks[hunkKey].candidate += f.candidate;
    }
    for (const gt of inst.gtRows) {
      acc.gt += 1;
      if (gt.covered) acc.covered += 1;
      else acc.missed += 1;
      acc.status[gt.gtStatus] = (acc.status[gt.gtStatus] || 0) + 1;
      if (!acc.statusSplit[gt.gtStatus]) acc.statusSplit[gt.gtStatus] = { gt: 0, covered: 0 };
      acc.statusSplit[gt.gtStatus].gt += 1;
      if (gt.covered) acc.statusSplit[gt.gtStatus].covered += 1;
      acc.match[gt.hunkMatch] = (acc.match[gt.hunkMatch] || 0) + 1;
      const readKey = gt.read ? "read" : "notRead";
      acc.readSplit[readKey].gt += 1;
      if (gt.covered) acc.readSplit[readKey].covered += 1;
      if (gt.read) {
        if (!acc.readStatusSplit[gt.gtStatus]) acc.readStatusSplit[gt.gtStatus] = { gt: 0, covered: 0 };
        acc.readStatusSplit[gt.gtStatus].gt += 1;
        if (gt.covered) acc.readStatusSplit[gt.gtStatus].covered += 1;
      }
      const lineKey = gt.gtLineRead ? "read" : "notRead";
      acc.lineReadSplit[lineKey].gt += 1;
      if (gt.covered) acc.lineReadSplit[lineKey].covered += 1;
      if (gt.covered) continue;
      acc.missedStatus[gt.gtStatus] = (acc.missedStatus[gt.gtStatus] || 0) + 1;
      acc.missedRead[gt.read ? "read" : "notRead"] += 1;
      acc.missedLineRead[gt.gtLineRead ? "read" : "notRead"] += 1;
      if (gt.gtStatus === "candidate") acc.candidateMissed += 1;
      if (gt.gtStatus === "no-issue") acc.noIssueMissed += 1;
      if (gt.gtStatus === "not-reached") acc.notReachedMissed += 1;
    }
  }
  return acc;
}

function positionBins(instances) {
  const bins = Array.from({ length: 5 }, () => ({
    files: 0,
    readFiles: 0,
    hunks: 0,
    candidate: 0,
    noIssue: 0,
    notReached: 0,
    findings: 0,
    gt: 0,
    covered: 0,
  }));
  for (const inst of instances) {
    for (const f of inst.fileStats) {
      const idx = Math.min(4, Math.floor(f.rankNorm * 5));
      const bin = bins[idx];
      bin.files += 1;
      if (f.read) bin.readFiles += 1;
      bin.hunks += f.hunks;
      bin.candidate += f.candidate;
      bin.noIssue += f.noIssue;
      bin.notReached += f.notReached;
      bin.findings += f.findings;
      for (const gt of f.gt) {
        bin.gt += 1;
        if (gt.covered) bin.covered += 1;
      }
    }
  }
  return bins;
}

function halves(instances) {
  const multi = instances.filter((i) => i.files >= 4);
  const make = () => ({ files: 0, read: 0, hunks: 0, candidate: 0, notReached: 0, gt: 0, covered: 0, findings: 0 });
  const first = make();
  const second = make();
  for (const inst of multi) {
    const mid = Math.ceil(inst.files / 2);
    for (const f of inst.fileStats) {
      const target = f.rank < mid ? first : second;
      target.files += 1;
      if (f.read) target.read += 1;
      target.hunks += f.hunks;
      target.candidate += f.candidate;
      target.notReached += f.notReached;
      target.findings += f.findings;
      for (const gt of f.gt) {
        target.gt += 1;
        if (gt.covered) target.covered += 1;
      }
    }
  }
  return { instances: multi.length, first, second };
}

function main() {
  const args = parseArgs(process.argv);
  const metrics = readJson(args.metrics);
  const rows = metrics.eval_res || [];
  const missing = [];
  const instances = [];
  for (const row of rows) {
    const auditPath = resolveAudit(args.resultsDir, row.instance_id);
    if (!auditPath) {
      missing.push(row.instance_id);
      continue;
    }
    instances.push(loadInstance(row, auditPath));
  }

  const byBucket = BUCKETS.map((b) => {
    const subset = instances.filter((i) => {
      const bucket = bucketOf(i.files);
      return bucket?.key === b.key;
    });
    return { key: b.key, label: b.label, ...summarize(subset) };
  });

  const overall = summarize(instances);
  const position = positionBins(instances);
  const half = halves(instances);

  const findingsCounts = instances.map((i) => i.findings.length);
  const gtCounts = instances.map((i) => i.gtRows.length);
  const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const median = (xs) => {
    if (!xs.length) return 0;
    const sorted = [...xs].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  };
  const pearson = (xs, ys) => {
    const mx = mean(xs);
    const my = mean(ys);
    let num = 0;
    let dx = 0;
    let dy = 0;
    for (let i = 0; i < xs.length; i += 1) {
      num += (xs[i] - mx) * (ys[i] - my);
      dx += (xs[i] - mx) ** 2;
      dy += (ys[i] - my) ** 2;
    }
    return dx && dy ? num / Math.sqrt(dx * dy) : 0;
  };
  const scaling = {
    findingsMean: mean(findingsCounts),
    findingsMedian: median(findingsCounts),
    findingsMax: Math.max(0, ...findingsCounts),
    gtMean: mean(gtCounts),
    gtMedian: median(gtCounts),
    gtMax: Math.max(0, ...gtCounts),
    findingsGtCorrelation: pearson(findingsCounts, gtCounts),
  };

  const topMissed = [...instances]
    .map((inst) => {
      const missed = inst.gtRows.filter((g) => !g.covered);
      return {
        instanceId: inst.instanceId,
        files: inst.files,
        readFiles: inst.readFiles,
        getFileCalls: inst.getFileCalls,
        gt: inst.gtRows.length,
        covered: inst.gtRows.length - missed.length,
        missed: missed.length,
        missedNotRead: missed.filter((g) => !g.read).length,
        missedLineNotRead: missed.filter((g) => !g.gtLineRead).length,
        missedNotReached: missed.filter((g) => g.gtStatus === "not-reached").length,
        missedNoIssue: missed.filter((g) => g.gtStatus === "no-issue").length,
        missedCandidate: missed.filter((g) => g.gtStatus === "candidate").length,
      };
    })
    .filter((r) => r.missed > 0)
    .sort((a, b) => b.missed - a.missed || b.files - a.files)
    .slice(0, 15);

  const report = {
    generatedAt: new Date().toISOString(),
    inputs: { resultsDir: path.resolve(args.resultsDir), metrics: path.resolve(args.metrics) },
    instances: instances.length,
    missing,
    overall,
    byBucket,
    position,
    halves: half,
    scaling,
    topMissed,
  };

  const lines = [];
  lines.push("# 多文件退化归因（M-01 审计）");
  lines.push("");
  lines.push(`- 实例：${instances.length} / ${rows.length}`);
  lines.push(`- 生成：${report.generatedAt}`);
  lines.push("");
  lines.push("## 总览");
  lines.push("");
  lines.push(`- 文件：${overall.files}；hunk：${overall.hunks}；被 get_file 读过的文件：${overall.readFiles}（${pct(overall.readFiles, overall.files)}）`);
  lines.push(`- hunk 状态：candidate ${overall.candidateHunks}（${pct(overall.candidateHunks, overall.hunks)}）/ no-issue ${overall.noIssueHunks}（${pct(overall.noIssueHunks, overall.hunks)}）/ not-reached ${overall.notReachedHunks}（${pct(overall.notReachedHunks, overall.hunks)}）`);
  lines.push(`- GT：${overall.gt}，覆盖 ${overall.covered}（${pct(overall.covered, overall.gt)}），漏掉 ${overall.missed}`);
  lines.push(`- GT→hunk 映射：exact ${overall.match.exact || 0} / nearest ${overall.match.nearest || 0} / file-fallback ${overall.match.file || 0} / file-not-in-diff ${overall.match["file-not-in-diff"] || 0} / none ${overall.match.none || 0}`);
  lines.push(`- 漏掉的 GT 中：文件未被 get_file 读取 **${overall.missedRead.notRead}** 条（${pct(overall.missedRead.notRead, overall.missed)}）；GT 行范围未被任何 get_file 覆盖 **${overall.missedLineRead.notRead}** 条（${pct(overall.missedLineRead.notRead, overall.missed)}）`);
  lines.push(`- 漏掉的 GT 所在 hunk：not-reached **${overall.notReachedMissed}**（${pct(overall.notReachedMissed, overall.missed)}）；candidate **${overall.candidateMissed}**（${pct(overall.candidateMissed, overall.missed)}）；no-issue **${overall.noIssueMissed}**`);
  const candSplit = overall.statusSplit.candidate || { gt: 0, covered: 0 };
  const nrSplit = overall.statusSplit["not-reached"] || { gt: 0, covered: 0 };
  lines.push(`- GT recall 按 hunk 状态：candidate hunk ${pct(candSplit.covered, candSplit.gt)}（${candSplit.covered}/${candSplit.gt}）；not-reached hunk ${pct(nrSplit.covered, nrSplit.gt)}（${nrSplit.covered}/${nrSplit.gt}）`);
  lines.push(`- candidate hunk 率：被读文件内 ${pct(overall.readHunks.read.candidate, overall.readHunks.read.hunks)}（${overall.readHunks.read.candidate}/${overall.readHunks.read.hunks}）；未读文件内 ${pct(overall.readHunks.notRead.candidate, overall.readHunks.notRead.hunks)}（${overall.readHunks.notRead.candidate}/${overall.readHunks.notRead.hunks}）`);
  const rc = overall.readStatusSplit.candidate || { gt: 0, covered: 0 };
  const rn = overall.readStatusSplit["not-reached"] || { gt: 0, covered: 0 };
  lines.push(`- 仅看被读文件：candidate hunk GT recall ${pct(rc.covered, rc.gt)}（${rc.covered}/${rc.gt}）；not-reached hunk GT recall ${pct(rn.covered, rn.gt)}（${rn.covered}/${rn.gt}）`);
  lines.push(`- GT 命中率：文件被读过 ${pct(overall.readSplit.read.covered, overall.readSplit.read.gt)}（${overall.readSplit.read.covered}/${overall.readSplit.read.gt}）；文件未读过 ${pct(overall.readSplit.notRead.covered, overall.readSplit.notRead.gt)}（${overall.readSplit.notRead.covered}/${overall.readSplit.notRead.gt}）`);
  lines.push(`- GT 命中率：GT 行被 get_file 覆盖 ${pct(overall.lineReadSplit.read.covered, overall.lineReadSplit.read.gt)}（${overall.lineReadSplit.read.covered}/${overall.lineReadSplit.read.gt}）；未被覆盖 ${pct(overall.lineReadSplit.notRead.covered, overall.lineReadSplit.notRead.gt)}（${overall.lineReadSplit.notRead.covered}/${overall.lineReadSplit.notRead.gt}）`);
  lines.push("");
  lines.push("## 按文件数");
  lines.push("");
  lines.push("| 文件数 | 实例 | 平均文件 | 读取文件率 | candidate hunk 率 | not-reached hunk 率 | candidate GT recall | not-reached GT recall | GT recall | 漏 GT | 漏 GT 文件未读 | 漏 GT 行未读 |");
  lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
  for (const b of byBucket) {
    if (!b.instances) continue;
    const bc = b.statusSplit.candidate || { gt: 0, covered: 0 };
    const bn = b.statusSplit["not-reached"] || { gt: 0, covered: 0 };
    lines.push(
      `| ${b.label} | ${b.instances} | ${(b.files / b.instances).toFixed(1)} | ${pct(b.readFiles, b.files)} | ${pct(b.candidateHunks, b.hunks)} | ${pct(b.notReachedHunks, b.hunks)} | ${pct(bc.covered, bc.gt)} | ${pct(bn.covered, bn.gt)} | ${pct(b.covered, b.gt)} | ${b.missed} | ${b.missedRead.notRead} | ${b.missedLineRead.notRead} |`,
    );
  }
  lines.push("");
  lines.push("## 控制“是否读文件”后的 candidate 率");
  lines.push("");
  lines.push("| 文件数 | 被读文件 candidate hunk 率 | 未读文件 candidate hunk 率 | 被读文件 GT recall |");
  lines.push("|---|---:|---:|---:|");
  for (const b of byBucket) {
    if (!b.instances) continue;
    lines.push(
      `| ${b.label} | ${pct(b.readHunks.read.candidate, b.readHunks.read.hunks)}（${b.readHunks.read.candidate}/${b.readHunks.read.hunks}） | ${pct(b.readHunks.notRead.candidate, b.readHunks.notRead.hunks)}（${b.readHunks.notRead.candidate}/${b.readHunks.notRead.hunks}） | ${pct(b.readSplit.read.covered, b.readSplit.read.gt)} |`,
    );
  }
  lines.push("");
  lines.push("## 位置效应（文件在 diff 中的顺序，五分位）");
  lines.push("");
  lines.push("| 位置 | 文件数 | 读取文件率 | candidate hunk 率 | not-reached hunk 率 | GT recall | findings/文件 |");
  lines.push("|---|---:|---:|---:|---:|---:|---:|");
  const posLabels = ["0–20%", "20–40%", "40–60%", "60–80%", "80–100%"];
  position.forEach((bin, index) => {
    lines.push(
      `| ${posLabels[index]} | ${bin.files} | ${pct(bin.readFiles, bin.files)} | ${pct(bin.candidate, bin.hunks)} | ${pct(bin.notReached, bin.hunks)} | ${pct(bin.covered, bin.gt)}（${bin.gt}） | ${bin.files ? (bin.findings / bin.files).toFixed(2) : "—"} |`,
    );
  });
  lines.push("");
  lines.push(`## 前一半 vs 后一半（${half.instances} 个 ≥4 文件实例）`);
  lines.push("");
  lines.push("| 半区 | 文件数 | 读取文件率 | candidate hunk 率 | not-reached hunk 率 | GT recall | findings/文件 |");
  lines.push("|---|---:|---:|---:|---:|---:|---:|");
  for (const [label, h] of [
    ["前半", half.first],
    ["后半", half.second],
  ]) {
    lines.push(
      `| ${label} | ${h.files} | ${pct(h.read, h.files)} | ${pct(h.candidate, h.hunks)} | ${pct(h.notReached, h.hunks)} | ${pct(h.covered, h.gt)}（${h.gt}） | ${h.files ? (h.findings / h.files).toFixed(2) : "—"} |`,
    );
  }
  lines.push("");
  lines.push("## 产出规模");
  lines.push("");
  lines.push(`- findings/实例：均值 ${scaling.findingsMean.toFixed(2)}，中位数 ${scaling.findingsMedian}，最大 ${scaling.findingsMax}`);
  lines.push(`- GT/实例：均值 ${scaling.gtMean.toFixed(2)}，中位数 ${scaling.gtMedian}，最大 ${scaling.gtMax}`);
  lines.push(`- findings 数与 GT 数的相关系数：${scaling.findingsGtCorrelation.toFixed(3)}`);
  lines.push("");
  lines.push("## 漏检最多的实例");
  lines.push("");
  lines.push("| 实例 | 文件 | 读文件 | 漏 GT | 文件未读 | GT 行未读 | not-reached | no-issue | candidate 未报 |");
  lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|");
  for (const row of topMissed) {
    lines.push(
      `| ${row.instanceId} | ${row.files} | ${row.readFiles} | ${row.missed} | ${row.missedNotRead} | ${row.missedLineNotRead} | ${row.missedNotReached} | ${row.missedNoIssue} | ${row.missedCandidate} |`,
    );
  }
  lines.push("");

  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  fs.writeFileSync(args.out, JSON.stringify(report, null, 2), "utf8");
  fs.writeFileSync(args.out.replace(/\.json$/, ".md"), lines.join("\n"), "utf8");
  process.stdout.write(lines.join("\n") + "\n");
  if (missing.length) process.stderr.write(`missing audits: ${missing.length}\n`);
}

main();
