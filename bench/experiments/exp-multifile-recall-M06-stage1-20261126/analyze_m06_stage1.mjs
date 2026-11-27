#!/usr/bin/env node
/**
 * M-06 Stage 1 smoke：not-reached top-K 二遍。
 *
 * 关注点：
 * - 选中 hunk 的 GT 覆盖是否接近 Stage 0 诊断的 ~55–58%；
 * - 新增 NR findings 的命中率与 precision；
 * - 质量 P/R/B 相对 off 的回退是否在门禁内；
 * - notReachedTopK 的请求数与 one-shot token 是否可接受。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = "D:/Project/ReviewAgent-pi";
const RUN_ID = "exp-multifile-recall-M06-stage1-20261126";
const RUN_DIR = `D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile10-smoke/reviewpi/${RUN_ID}`;
const OFF_DIR = "D:/Project/bench/aacr-bench/evaluation/results/iterF91/reviewpi/m01-default-c5-20261123";
const OFF_METRICS = path.join(OFF_DIR, "metrics_claude_20261123_222812.json");
const MANIFEST = path.join(
  ROOT,
  "bench/experiments/exp-multifile-recall-M03-stage1-20261124/smoke-manifest.json",
);
const REPO_ROOT = "D:/Project/bench/aacr-bench/evaluation/repo";
const OUT_DIR = path.join(ROOT, "bench/experiments/exp-multifile-recall-M06-stage1-20261126");

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const norm = (p) => (p || "").replaceAll("\\", "/").replace(/^\.\//, "");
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
  let hunk = null;
  for (const line of diff.split(/\r?\n/)) {
    const fileMatch = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
    if (fileMatch) {
      file = { path: fileMatch[2], hunks: [] };
      files.push(file);
      hunk = null;
      continue;
    }
    const hunkMatch = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(line);
    if (hunkMatch && file) {
      hunk = {
        oldStart: Number(hunkMatch[1]),
        oldCount: hunkMatch[2] === undefined ? 1 : Number(hunkMatch[2]),
        newStart: Number(hunkMatch[3]),
        newCount: hunkMatch[4] === undefined ? 1 : Number(hunkMatch[4]),
        text: "",
        changed: 0,
      };
      file.hunks.push(hunk);
      continue;
    }
    if (hunk) {
      hunk.text += `${line}\n`;
      if (line.startsWith("+") && !line.startsWith("+++")) hunk.changed += 1;
      else if (line.startsWith("-") && !line.startsWith("---")) hunk.changed += 1;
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

function topKDetails(result, audit, row) {
  const coverage = audit.coverage ?? {};
  const files = coverage.files ?? [];
  const diffFiles = diffFor(result);
  const diffByPath = new Map(diffFiles.map((file) => [norm(file.path), file]));
  const hunksByKey = new Map();
  for (const fileEntry of files) {
    const diffFile = diffByPath.get(norm(fileEntry.file));
    for (const hunk of fileEntry.hunks ?? []) {
      const diffHunk =
        diffFile?.hunks.find(
          (candidate) =>
            candidate.newStart === (hunk.new?.start ?? -1) &&
            candidate.newCount === (hunk.new?.count ?? -1),
        ) ??
        diffFile?.hunks.find(
          (candidate) =>
            candidate.oldStart === (hunk.old?.start ?? -1) &&
            candidate.oldCount === (hunk.old?.count ?? -1),
        ) ??
        null;
      hunksByKey.set(`${norm(fileEntry.file)}#${String(hunk.index)}`, {
        file: fileEntry.file,
        hunk,
        changed: diffHunk?.changed ?? 0,
        textLen: diffHunk?.text.length ?? 0,
      });
    }
  }

  // topK 之前的 not-reached 集合：最终仍 not-reached 的，或 source 含 repair
  // 的（本实验 repair 关闭，repair 只能来自 topK）。
  const pre = [...hunksByKey.values()].filter(
    (entry) =>
      entry.hunk.status === "not-reached" ||
      (entry.hunk.sources ?? []).includes("repair"),
  );
  pre.sort((a, b) => {
    if (a.changed !== b.changed) return b.changed - a.changed;
    if (a.textLen !== b.textLen) return b.textLen - a.textLen;
    const fileOrder = norm(a.file).localeCompare(norm(b.file));
    if (fileOrder !== 0) return fileOrder;
    return a.hunk.index - b.hunk.index;
  });
  const selectedCount = Math.min(
    audit?.notReachedTopK?.selectedHunks ?? 0,
    pre.length,
  );
  const selected = pre.slice(0, selectedCount);
  const selectedKeys = new Set(selected.map((entry) => `${norm(entry.file)}#${String(entry.hunk.index)}`));

  let preGt = 0;
  let preCovered = 0;
  let selectedGt = 0;
  let selectedCovered = 0;
  let selectedPositive = 0;
  let selectedGtHunks = 0;
  const gtBySelected = new Map();
  for (const comment of row.comments ?? []) {
    if (!comment.note) continue;
    const [from, to] = commentRange(comment);
    const hunk = hunkAt(files, comment.path, from, to, comment.side === "left" ? "left" : "right");
    if (!hunk) continue;
    const key = `${norm(comment.path)}#${String(hunk.index)}`;
    const entry = hunksByKey.get(key);
    if (!entry) continue;
    const isPre =
      entry.hunk.status === "not-reached" ||
      (entry.hunk.sources ?? []).includes("repair");
    if (!isPre) continue;
    preGt += 1;
    if (comment.file_semantic_match) preCovered += 1;
    if (!selectedKeys.has(key)) continue;
    selectedGt += 1;
    if (comment.file_semantic_match) selectedCovered += 1;
    const list = gtBySelected.get(key) ?? 0;
    gtBySelected.set(key, list + 1);
  }
  for (const key of selectedKeys) {
    if ((gtBySelected.get(key) ?? 0) > 0) {
      selectedPositive += 1;
      selectedGtHunks += 1;
    }
  }

  const findings = audit?.findings ?? [];
  const topKFindings = findings.filter((finding) => /^NR\d+$/.test(String(finding.id ?? "")));
  const generated = row.generated_comments ?? [];
  let topKMatched = 0;
  for (const finding of topKFindings) {
    const line = findingLine(finding);
    const hit = generated.find(
      (comment) =>
        norm(comment.path) === norm(finding.file) &&
        Number(comment.from_line ?? 0) === line &&
        comment.hit_new_gt,
    );
    if (hit) topKMatched += 1;
  }

  return {
    audit,
    preNotReached: pre.length,
    selected: selected.length,
    selectedGtHunks,
    selectedPositive,
    precision: selected.length ? selectedPositive / selected.length : 0,
    preGt,
    preCovered,
    selectedGt,
    selectedCovered,
    recall: preGt ? selectedCovered / preGt : 0,
    topKFindings: topKFindings.length,
    topKMatched,
  };
}

function armStats(metricsPath, resultsDir, ids, withTopK) {
  const metrics = readJson(metricsPath);
  const rows = new Map((metrics.eval_res ?? []).map((row) => [row.instance_id, row]));
  const per = new Map();
  const totals = {
    samples: 0,
    hunks: 0,
    candidate: 0,
    notReached: 0,
    findings: 0,
    duplicates: 0,
    noncached: 0,
    cacheRead: 0,
    duration: 0,
    topK: {
      notReachedHunks: 0,
      selectedHunks: 0,
      requests: 0,
      failedRequests: 0,
      candidates: 0,
      acceptedFindings: 0,
      rejectedCandidates: 0,
      skippedByBudget: 0,
      verifierRequests: 0,
      verifierAccepted: 0,
      verifierRejected: 0,
      usage: 0,
    },
    cover: {
      preNotReached: 0,
      selected: 0,
      selectedPositive: 0,
      preGt: 0,
      selectedGt: 0,
      selectedCovered: 0,
      topKFindings: 0,
      topKMatched: 0,
    },
  };
  for (const id of ids) {
    const row = rows.get(id);
    if (row === undefined) throw new Error(`missing metrics row ${id} in ${metricsPath}`);
    const result = readJson(path.join(resultsDir, `${id}.json`));
    const audit = readJson(result.audit_path);
    const coverage = audit.coverage ?? {};
    const counts = coverage.counts ?? {};
    const findings = audit.findings ?? [];
    const usage = result.token_usage ?? {};
    const noncached = (Number(usage.input_tokens) || 0) + (Number(usage.output_tokens) || 0);
    const cacheRead = Number(usage.cache_read_input_tokens) || 0;

    let detail;
    if (withTopK) {
      detail = topKDetails(result, audit, row);
      const t = audit.notReachedTopK ?? {};
      const v = t.verification ?? {};
      const u = t.usage ?? {};
      totals.topK.notReachedHunks += Number(t.notReachedHunks) || 0;
      totals.topK.selectedHunks += Number(t.selectedHunks) || 0;
      totals.topK.requests += Number(t.requests) || 0;
      totals.topK.failedRequests += Number(t.failedRequests) || 0;
      totals.topK.candidates += Number(t.candidates) || 0;
      totals.topK.acceptedFindings += Number(t.acceptedFindings) || 0;
      totals.topK.rejectedCandidates += Number(t.rejectedCandidates) || 0;
      totals.topK.skippedByBudget += Number(t.skippedByBudget) || 0;
      totals.topK.verifierRequests += Number(v.requests) || 0;
      totals.topK.verifierAccepted += Number(v.accepted) || 0;
      totals.topK.verifierRejected += Number(v.rejected) || 0;
      totals.topK.usage += (Number(u.inputTokens) || 0) + (Number(u.outputTokens) || 0);
      totals.cover.preNotReached += detail.preNotReached;
      totals.cover.selected += detail.selected;
      totals.cover.selectedPositive += detail.selectedPositive;
      totals.cover.preGt += detail.preGt;
      totals.cover.selectedGt += detail.selectedGt;
      totals.cover.selectedCovered += detail.selectedCovered;
      totals.cover.topKFindings += detail.topKFindings;
      totals.cover.topKMatched += detail.topKMatched;
    }

    per.set(id, {
      quality: withRates(countsOf(row)),
      hunks: counts.hunks ?? 0,
      candidate: counts.candidate ?? 0,
      notReached: counts.notReached ?? 0,
      findings: findings.length,
      duplicates: duplicatePairs(findings),
      noncached,
      cacheRead,
      duration: result.duration_seconds ?? 0,
      ...(detail !== undefined ? { detail } : {}),
    });

    totals.samples += 1;
    totals.hunks += counts.hunks ?? 0;
    totals.candidate += counts.candidate ?? 0;
    totals.notReached += counts.notReached ?? 0;
    totals.findings += findings.length;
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

const run = armStats(latestMetrics(), RUN_DIR, ids, true);
const off = armStats(OFF_METRICS, OFF_DIR, ids, false);
const runAgg = aggregate(ids.map((id) => run.per.get(id).quality));
const offAgg = aggregate(ids.map((id) => off.per.get(id).quality));

const bucketNames = ["21+", "11-20", "6-10"];
const bucketRows = bucketNames.map((bucket) => {
  const subset = ids.filter((id) => bucketById.get(id) === bucket);
  const q = (arm) => aggregate(subset.map((id) => arm.per.get(id).quality));
  const sum = (arm, key) => subset.reduce((n, id) => n + arm.per.get(id)[key], 0);
  return {
    bucket,
    samples: subset.length,
    run: q(run),
    off: q(off),
    findings: sum(run, "findings"),
    notReached: sum(run, "notReached"),
  };
});

const cover = run.totals.cover;
const topK = run.totals.topK;
const lines = [];
lines.push("# M-06 Stage 1 smoke：not-reached top-K 二遍");
lines.push("");
lines.push(`- 样本：${ids.length} 条；run：\`${RUN_DIR}\``);
lines.push("- 配置：当前默认（group off、repair off、findingScope off）+ `limits.coverage.notReachedTopK.enabled=true`（top30%、maxHunks 40、maxRequests 8）");
lines.push("- 对照：off = M-01 同 10 条。");
lines.push("");
lines.push("## 质量（单轮）");
lines.push("");
lines.push("| 运行 | P | R | B | 覆盖 GT | 生成 | 命中 |");
lines.push("|---|---:|---:|---:|---:|---:|---:|");
for (const [name, agg] of [
  ["M-06 top-K", runAgg],
  ["off（当前默认）", offAgg],
]) {
  lines.push(
    `| ${name} | ${pct(agg.matched, agg.generated)} | ${pct(agg.covered, agg.gt)} | **${pct(2 * agg.matched * agg.covered, agg.generated * agg.covered + agg.matched * agg.gt)}** | ${agg.covered}/${agg.gt} | ${agg.generated} | ${agg.matched} |`,
  );
}
lines.push("");
lines.push(
  `- ΔB **${pp((runAgg.balanced - offAgg.balanced) * 100)}**，ΔR ${pp((runAgg.recall - offAgg.recall) * 100)}，ΔP ${pp((runAgg.precision - offAgg.precision) * 100)}。`,
);
lines.push("");
lines.push("## top-K 覆盖（按最终账本重建选中集合）");
lines.push("");
lines.push("| 指标 | 值 |");
lines.push("|---|---:|");
lines.push(`| topK 前 not-reached hunk | ${cover.preNotReached} |`);
lines.push(`| 选中 hunk | ${cover.selected} |`);
lines.push(`| 选中 hunk 含 GT | ${cover.selectedPositive} |`);
lines.push(`| 选中 hunk precision | ${pct(cover.selectedPositive, cover.selected)} |`);
lines.push(`| not-reached GT | ${cover.preGt} |`);
lines.push(`| 选中 hunk 内 GT | ${cover.selectedGt} |`);
lines.push(`| 选中 hunk GT 覆盖（选中 GT / not-reached GT） | ${pct(cover.selectedGt, cover.preGt)} |`);
lines.push(`| 选中且最终命中 GT | ${cover.selectedCovered} |`);
lines.push(`| 选中 GT 的检出率（命中 / 选中 GT） | ${pct(cover.selectedCovered, cover.selectedGt)} |`);
lines.push(`| NR findings | ${cover.topKFindings} |`);
lines.push(`| NR findings 命中 GT | ${cover.topKMatched} |`);
lines.push("");
lines.push("## 请求与成本");
lines.push("");
lines.push("| 指标 | 值 |");
lines.push("|---|---:|");
lines.push(`| 生成请求 | ${topK.requests} |`);
lines.push(`| 失败请求 | ${topK.failedRequests} |`);
lines.push(`| 回执候选 | ${topK.candidates} |`);
lines.push(`| 候选门接受 | ${topK.acceptedFindings} |`);
lines.push(`| 候选门拒绝 + 非法 | ${topK.rejectedCandidates} |`);
lines.push(`| 预算跳过 hunk | ${topK.skippedByBudget} |`);
lines.push(`| 验证请求 | ${topK.verifierRequests} |`);
lines.push(`| 验证接受 / 拒绝 | ${topK.verifierAccepted} / ${topK.verifierRejected} |`);
lines.push(`| topK 非缓存 token | ${topK.usage.toLocaleString("en-US")} |`);
lines.push(`| 全部非缓存 token | ${run.totals.noncached.toLocaleString("en-US")}（off ${off.totals.noncached.toLocaleString("en-US")}） |`);
lines.push(`| 耗时求和 | ${run.totals.duration.toFixed(0)}s（off ${off.totals.duration.toFixed(0)}s） |`);
lines.push("");
lines.push("## 分档");
lines.push("");
lines.push("| 档位 | 样本 | M-06 P/R/B | off P/R/B | ΔB | findings | not-reached |");
lines.push("|---|---:|---|---|---:|---:|---:|");
for (const row of bucketRows) {
  lines.push(
    `| ${row.bucket} | ${row.samples} | ${pct(row.run.matched, row.run.generated)} / ${pct(row.run.covered, row.run.gt)} / ${(row.run.balanced * 100).toFixed(1)}% | ${pct(row.off.matched, row.off.generated)} / ${pct(row.off.covered, row.off.gt)} / ${(row.off.balanced * 100).toFixed(1)}% | ${pp((row.run.balanced - row.off.balanced) * 100)} | ${row.findings} | ${row.notReached} |`,
  );
}
lines.push("");
lines.push("## 逐样本");
lines.push("");
lines.push("| 实例 | 档 | P/R/B | findings | 选中 hunk | 选中 GT | NR findings |");
lines.push("|---|---|---|---:|---:|---:|---:|");
for (const id of ids) {
  const q = run.per.get(id).quality;
  const detail = run.per.get(id).detail;
  lines.push(
    `| ${id} | ${bucketById.get(id)} | ${pct(q.matched, q.generated)} / ${pct(q.covered, q.gt)} / ${(q.balanced * 100).toFixed(1)}% | ${run.per.get(id).findings} | ${detail.selected} | ${detail.selectedGt} | ${detail.topKFindings} |`,
  );
}
lines.push("");
lines.push("## 判读门禁");
lines.push("");
lines.push("- Stage 0 诊断：top30% 每实例 GT recall 约 55–58%、precision 约 25%。");
lines.push("- smoke 通过条件（本轮约定）：选中 hunk 内 GT 覆盖 ≥45%；P 回退 ≤2pp；B 不低于 off。");
lines.push(
  `- 实测：选中 hunk GT 覆盖 ${pct(cover.selectedGt, cover.preGt)}（命中 ${pct(cover.selectedCovered, cover.selectedGt)}）；ΔP ${pp((runAgg.precision - offAgg.precision) * 100)}；ΔB ${pp((runAgg.balanced - offAgg.balanced) * 100)}。`,
);

fs.mkdirSync(OUT_DIR, { recursive: true });
const report = {
  generatedAt: new Date().toISOString(),
  metrics: latestMetrics(),
  runDir: RUN_DIR,
  ids,
  run: {
    quality: runAgg,
    totals: run.totals,
    per: Object.fromEntries(run.per),
  },
  off: {
    quality: offAgg,
    totals: off.totals,
  },
  buckets: bucketRows,
};
fs.writeFileSync(path.join(OUT_DIR, "m06-stage1-report.json"), JSON.stringify(report, null, 2), "utf8");
fs.writeFileSync(path.join(OUT_DIR, "m06-stage1-report.md"), lines.join("\n") + "\n", "utf8");
process.stdout.write(lines.join("\n") + "\n");
