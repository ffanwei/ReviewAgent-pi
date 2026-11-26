#!/usr/bin/env node
/**
 * Stage 4 的 11–20 归因：把漏检 GT 映射到 coverage 账本 + get_file 读取记录。
 *
 * 与 M-01 的 analyze_multifile_cause.mjs 的区别：
 * - grouped 运行的顶层 `toolCallLog` 为空，改从各 shard 的 session JSON 读取工具调用；
 * - 兼容 `review_get_file` / `review.get_file` 两种工具名；
 * - 只输出 11–20 需要的分类：未读文件 / 读了但行未覆盖 / 读了但 hunk not-reached /
 *   hunk candidate 但没报 / 已覆盖。
 *
 * 用法：
 *   node analyze_11_20_cause.mjs \
 *     --results-dir <stage4 run dir> \
 *     --metrics <chunkmerge_round_2.json> \
 *     --out <experiment>/cause-11-20-stage4.json
 */
import fs from "node:fs";
import path from "node:path";

const BUCKETS = [
  { key: "6-10", min: 6, max: 10 },
  { key: "11-20", min: 11, max: 20 },
  { key: "21+", min: 21, max: Infinity },
];

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const norm = (p) => (p || "").replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : "—");
const bucketOf = (files) => BUCKETS.find((bucket) => files >= bucket.min && files <= bucket.max);

function parseArgs(argv) {
  const out = {};
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("--")) throw new Error(`unexpected argument: ${arg}`);
    const key = arg.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    out[key] = argv[i + 1];
    i += 1;
  }
  for (const key of ["resultsDir", "metrics", "out"]) {
    if (!out[key]) throw new Error(`missing --${key}`);
  }
  return out;
}

function hunkRange(hunk, side) {
  const range = side === "left" ? hunk.old : hunk.new;
  if (!range) return null;
  const start = Number(range.start);
  const count = Number(range.count);
  return Number.isFinite(start) && Number.isFinite(count)
    ? [start, start + Math.max(count, 1) - 1]
    : null;
}

const overlaps = (a, b) => a[0] <= b[1] && b[0] <= a[1];

function classifyGt(comment, fileEntry) {
  const side = comment.side === "left" ? "left" : "right";
  const from = Number(comment.from_line ?? comment.start_line ?? comment.line ?? 0);
  const to = Math.max(from, Number(comment.to_line ?? comment.end_line ?? from));
  if (!fileEntry) return { status: "file-not-in-diff", match: "none" };
  const candidates = [];
  for (const hunk of fileEntry.hunks || []) {
    const range = hunkRange(hunk, side) || hunkRange(hunk, side === "left" ? "right" : "left");
    if (range && overlaps([from, to || from], range)) candidates.push({ hunk, range });
  }
  if (candidates.length > 0) {
    const overlap = (range) => Math.max(0, Math.min(range[1], to) - Math.max(range[0], from));
    candidates.sort((a, b) => overlap(b.range) - overlap(a.range));
    return { status: candidates[0].hunk.status || "unknown", match: "exact" };
  }
  let nearest = null;
  for (const hunk of fileEntry.hunks || []) {
    const range = hunkRange(hunk, side) || hunkRange(hunk, side === "left" ? "right" : "left");
    if (!range) continue;
    const distance = from < range[0] ? range[0] - from : from > range[1] ? from - range[1] : 0;
    if (!nearest || distance < nearest.distance) nearest = { hunk, distance };
  }
  return nearest
    ? { status: nearest.hunk.status || "unknown", match: "nearest" }
    : { status: "unknown", match: "file" };
}

function walkSessions(root) {
  const found = new Map();
  if (!fs.existsSync(root)) return found;
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop();
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.name.startsWith("session-") && entry.name.endsWith(".json")) {
        const runId = entry.name.slice("session-".length, -".json".length);
        if (runId.endsWith("-lifecycle")) continue;
        const previous = found.get(runId);
        // 同一 runId 可能同时有原生 session 和 opencode 兼容副本；优先原生。
        if (previous === undefined || (previous.includes("opencode") && !full.includes("opencode"))) {
          found.set(runId, full);
        }
      }
    }
  }
  return found;
}

function callsOf(audit, taskRuns) {
  if (Array.isArray(audit.toolCallLog) && audit.toolCallLog.length > 0) {
    return audit.toolCallLog.map((call) => {
      let args = {};
      try {
        args = JSON.parse(call.argumentsJson || "{}");
      } catch {
        // ignore malformed entries
      }
      return { name: call.name, args };
    });
  }
  const sessions = walkSessions(taskRuns);
  const calls = [];
  for (const shard of audit.shards || []) {
    const file = sessions.get(String(shard.runId));
    if (!file) continue;
    const session = readJson(file);
    for (const message of session.messages || []) {
      if (message.role !== "assistant") continue;
      for (const part of message.content || []) {
        if (part.type === "toolCall") calls.push({ name: part.name, args: part.arguments || {} });
      }
    }
  }
  return calls;
}

function loadInstance(row, resultsDir) {
  const result = readJson(path.join(resultsDir, `${row.instance_id}.json`));
  const auditPath = result.audit_path;
  if (!auditPath || !fs.existsSync(auditPath)) throw new Error(`missing audit for ${row.instance_id}`);
  const audit = readJson(auditPath);
  const taskRuns = path.join(resultsDir, ".reviewpi", "tasks", row.instance_id, "runs");
  const calls = callsOf(audit, taskRuns);
  const reads = new Set();
  const touches = new Set();
  const readRanges = new Map();
  let getFileCalls = 0;
  for (const call of calls) {
    const name = String(call.name || "").replace(/\./g, "_");
    const args = call.args || {};
    const p = norm(args.path || args.file || "");
    if (name.endsWith("get_file") && p) {
      getFileCalls += 1;
      reads.add(p);
      touches.add(p);
      const start = Number.isFinite(Number(args.startLine)) ? Number(args.startLine) : 0;
      const end = Number.isFinite(Number(args.endLine))
        ? Number(args.endLine)
        : Number.POSITIVE_INFINITY;
      if (!readRanges.has(p)) readRanges.set(p, []);
      readRanges.get(p).push([Math.min(start, end), Math.max(start, end)]);
    } else if (p) {
      touches.add(p);
    }
  }
  const lineRead = (file, from, to) => {
    const ranges = readRanges.get(file);
    if (!ranges || ranges.length === 0) return false;
    return ranges.some(([start, end]) => overlaps([from, to], [start, end]));
  };

  const files = (audit.coverage?.files || []).map((entry) => ({
    file: norm(entry.file),
    hunks: entry.hunks || [],
  }));
  const byFile = new Map(files.map((entry) => [entry.file, entry]));
  const gtRows = (row.comments || [])
    .filter((comment) => Boolean(comment.note))
    .map((comment) => {
      const file = norm(comment.path);
      const cls = classifyGt(comment, byFile.get(file));
      const from = Number(comment.from_line ?? comment.start_line ?? comment.line ?? 0);
      const to = Math.max(from, Number(comment.to_line ?? comment.end_line ?? from));
      return {
        file,
        covered: comment.file_semantic_match === true,
        status: cls.status,
        match: cls.match,
        read: reads.has(file),
        lineRead: lineRead(file, from, to),
      };
    });

  return {
    instanceId: row.instance_id,
    files: files.length,
    hunks: files.reduce((n, entry) => n + entry.hunks.length, 0),
    candidateHunks: files.reduce(
      (n, entry) => n + entry.hunks.filter((hunk) => hunk.status === "candidate").length,
      0,
    ),
    notReachedHunks: files.reduce(
      (n, entry) => n + entry.hunks.filter((hunk) => hunk.status === "not-reached").length,
      0,
    ),
    readFiles: files.filter((entry) => reads.has(entry.file)).length,
    getFileCalls,
    gtRows,
  };
}

function summarize(instances) {
  const acc = {
    instances: 0,
    files: 0,
    hunks: 0,
    candidateHunks: 0,
    notReachedHunks: 0,
    readFiles: 0,
    getFileCalls: 0,
    gt: 0,
    covered: 0,
    missed: 0,
    byStatus: {},
    missedSplit: {
      "file-not-read": 0,
      "line-not-read": 0,
      "read-not-reached": 0,
      "candidate-missed": 0,
      "no-issue-missed": 0,
      unknown: 0,
    },
  };
  for (const instance of instances) {
    acc.instances += 1;
    acc.files += instance.files;
    acc.hunks += instance.hunks;
    acc.candidateHunks += instance.candidateHunks;
    acc.notReachedHunks += instance.notReachedHunks;
    acc.readFiles += instance.readFiles;
    acc.getFileCalls += instance.getFileCalls;
    for (const gt of instance.gtRows) {
      acc.gt += 1;
      const entry = (acc.byStatus[gt.status] ??= { gt: 0, covered: 0 });
      entry.gt += 1;
      if (gt.covered) {
        entry.covered += 1;
        acc.covered += 1;
        continue;
      }
      acc.missed += 1;
      if (!gt.read) acc.missedSplit["file-not-read"] += 1;
      else if (!gt.lineRead) acc.missedSplit["line-not-read"] += 1;
      else if (gt.status === "not-reached") acc.missedSplit["read-not-reached"] += 1;
      else if (gt.status === "candidate") acc.missedSplit["candidate-missed"] += 1;
      else if (gt.status === "no-issue") acc.missedSplit["no-issue-missed"] += 1;
      else acc.missedSplit.unknown += 1;
    }
  }
  return acc;
}

function main() {
  const args = parseArgs(process.argv);
  const metrics = readJson(args.metrics);
  const instances = (metrics.eval_res || []).map((row) => loadInstance(row, args.resultsDir));
  const overall = summarize(instances);
  const byBucket = BUCKETS.map((bucket) => {
    const subset = instances.filter((instance) => bucketOf(instance.files)?.key === bucket.key);
    return { key: bucket.key, ...summarize(subset) };
  });
  const focus = byBucket.find((bucket) => bucket.key === "11-20");
  const focusRows = instances
    .filter((instance) => bucketOf(instance.files)?.key === "11-20")
    .map((instance) => {
      const summary = summarize([instance]);
      return { instanceId: instance.instanceId, ...summary };
    })
    .sort((a, b) => a.missedSplit["candidate-missed"] - b.missedSplit["candidate-missed"]);

  const report = {
    generatedAt: new Date().toISOString(),
    inputs: { resultsDir: path.resolve(args.resultsDir), metrics: path.resolve(args.metrics) },
    overall,
    byBucket,
    focus11to20: focusRows,
  };
  fs.mkdirSync(path.dirname(args.out), { recursive: true });
  fs.writeFileSync(args.out, JSON.stringify(report, null, 2) + "\n", "utf8");

  const lines = [];
  lines.push("# Stage 4 · 11–20 归因（coverage + 读取记录）");
  lines.push("");
  lines.push(`- 实例：${instances.length}；metrics：${path.basename(args.metrics)}`);
  lines.push("");
  lines.push("## 总览");
  lines.push("");
  lines.push(
    `- GT ${overall.gt}，覆盖 ${overall.covered}（${pct(overall.covered, overall.gt)}），漏 ${overall.missed}`,
  );
  lines.push(
    `- hunk：candidate ${pct(overall.candidateHunks, overall.hunks)} / not-reached ${pct(overall.notReachedHunks, overall.hunks)}；读文件 ${pct(overall.readFiles, overall.files)}；get_file ${overall.getFileCalls} 次`,
  );
  lines.push("");
  lines.push("| 档位 | 实例 | GT | 覆盖 | 漏 | 未读文件 | 行未读 | 读了但 not-reached | candidate 未报 |");
  lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|");
  for (const bucket of byBucket) {
    lines.push(
      `| ${bucket.key} | ${bucket.instances} | ${bucket.gt} | ${pct(bucket.covered, bucket.gt)} | ${bucket.missed} | ${bucket.missedSplit["file-not-read"]} | ${bucket.missedSplit["line-not-read"]} | ${bucket.missedSplit["read-not-reached"]} | ${bucket.missedSplit["candidate-missed"]} |`,
    );
  }
  lines.push("");
  lines.push("## 11–20：漏检 GT 的归属");
  lines.push("");
  if (focus) {
    lines.push(
      `- 漏检 ${focus.missed} 条：未读文件 ${focus.missedSplit["file-not-read"]}（${pct(focus.missedSplit["file-not-read"], focus.missed)}）；读了但行未覆盖 ${focus.missedSplit["line-not-read"]}（${pct(focus.missedSplit["line-not-read"], focus.missed)}）；读了但 hunk not-reached ${focus.missedSplit["read-not-reached"]}（${pct(focus.missedSplit["read-not-reached"], focus.missed)}）；hunk candidate 但没报 ${focus.missedSplit["candidate-missed"]}（${pct(focus.missedSplit["candidate-missed"], focus.missed)}）。`,
    );
    const cand = focus.byStatus.candidate ?? { gt: 0, covered: 0 };
    const nr = focus.byStatus["not-reached"] ?? { gt: 0, covered: 0 };
    lines.push(
      `- candidate hunk GT recall ${pct(cand.covered, cand.gt)}（${cand.covered}/${cand.gt}）；not-reached hunk GT recall ${pct(nr.covered, nr.gt)}（${nr.covered}/${nr.gt}）。`,
    );
  }
  lines.push("");
  lines.push("## 11–20 逐实例");
  lines.push("");
  lines.push("| 实例 | 文件 | GT | 覆盖 | 漏 | 未读文件 | 行未读 | 读了但 not-reached | candidate 未报 |");
  lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|");
  for (const row of focusRows) {
    lines.push(
      `| ${row.instanceId} | ${row.files} | ${row.gt} | ${pct(row.covered, row.gt)} | ${row.missed} | ${row.missedSplit["file-not-read"]} | ${row.missedSplit["line-not-read"]} | ${row.missedSplit["read-not-reached"]} | ${row.missedSplit["candidate-missed"]} |`,
    );
  }
  fs.writeFileSync(args.out.replace(/\.json$/, ".md"), lines.join("\n") + "\n", "utf8");
  process.stdout.write(lines.join("\n") + "\n");
}

main();
