#!/usr/bin/env node
/**
 * 估算“开 coverage repair”能拿回多少：用 v3（repair on）的审计与 eval_res，
 * 看补漏产生的 CR* findings 有多少命中 GT；并与 M-01（repair off）做逐实例对比。
 *
 * 这是近似估计：v3 与 M-01 代码 commit 不同，且 v3 是 repair on + 旧代码。
 */
import fs from "node:fs";
import path from "node:path";

const norm = (p) => (p || "").replace(/\\/g, "/").replace(/^\.\//, "");

const v3Dir = process.argv[2] || "bench/experiments/2026-11-21-f02/baseline-f91-v3";
const offDir =
  process.argv[3] ||
  "D:/Project/bench/aacr-bench/evaluation/results/iterF91/reviewpi/m01-default-c5-20261123";
const offMetricsFile = process.argv[4] || path.join(offDir, "metrics_claude_20261123_222812.json");
const outPath = process.argv[5] || path.join(path.dirname(v3Dir), "..", "2026-11-23-m01", "repair-estimate.json");

const v3Metrics = JSON.parse(fs.readFileSync(path.join(v3Dir, "metrics.json"), "utf8"));
const offMetrics = JSON.parse(fs.readFileSync(offMetricsFile, "utf8"));
const offById = new Map((offMetrics.eval_res || []).map((r) => [r.instance_id, r]));

function commentMatches(findings, gens) {
  const hit = findings.filter((f) =>
    gens.some(
      (g) =>
        g.file === norm(f.file) &&
        Number(f.line) >= g.from - 2 &&
        Number(f.line) <= g.to + 2,
    ),
  );
  return hit;
}

const rows = [];
let crTotal = 0;
let crMatched = 0;
let crUnmatched = 0;
let crNoComment = 0;
let repairAcceptedReported = 0;
for (const res of v3Metrics.eval_res || []) {
  const resultFile = path.join(v3Dir, "results", `${res.instance_id}.json`);
  if (!fs.existsSync(resultFile)) continue;
  const result = JSON.parse(fs.readFileSync(resultFile, "utf8"));
  if (!result.audit_path || !fs.existsSync(result.audit_path)) continue;
  const audit = JSON.parse(fs.readFileSync(result.audit_path, "utf8"));
  const repair = audit.coverageRepair || null;
  const cr = (audit.findings || []).filter((f) => /^CR/.test(f.id));
  const gens = (res.generated_comments || []).map((g) => ({
    file: norm(g.path),
    from: Number(g.from_line ?? 0),
    to: Number(g.to_line ?? g.from_line ?? 0),
    hit: g.hit_new_gt === true,
  }));
  let hit = 0;
  let missed = 0;
  let noComment = 0;
  for (const f of cr) {
    crTotal += 1;
    const g = gens.find(
      (x) =>
        x.file === norm(f.file) &&
        Number(f.line) >= x.from - 2 &&
        Number(f.line) <= x.to + 2,
    );
    if (!g) {
      noComment += 1;
      crNoComment += 1;
    } else if (g.hit) {
      hit += 1;
      crMatched += 1;
    } else {
      missed += 1;
      crUnmatched += 1;
    }
  }
  const v3Covered = (res.comments || []).filter((c) => c.note && c.file_semantic_match).length;
  const offRes = offById.get(res.instance_id);
  const offCovered = offRes
    ? (offRes.comments || []).filter((c) => c.note && c.file_semantic_match).length
    : null;
  repairAcceptedReported += repair?.acceptedFindings ?? 0;
  rows.push({
    instanceId: res.instance_id,
    v3Covered,
    offCovered,
    deltaCovered: offCovered === null ? null : v3Covered - offCovered,
    crFindings: cr.length,
    crMatchedGt: hit,
    crUnmatchedGt: missed,
    crNoGeneratedComment: noComment,
    repairAccepted: repair?.acceptedFindings ?? 0,
    repairCandidates: repair?.candidates ?? 0,
    repairHunksSent: repair?.hunksSent ?? 0,
    repairHunksCovered: repair?.hunksCovered ?? 0,
    repairNoIssue: repair?.noIssue ?? 0,
    repairRejected: repair?.rejectedCandidates ?? 0,
    repairRequests: repair?.requests ?? 0,
  });
}

const sum = (key) => rows.reduce((a, b) => a + (b[key] || 0), 0);
const withOff = rows.filter((r) => r.deltaCovered !== null);
const acceptedRows = withOff.filter((r) => r.repairAccepted > 0);
const zeroRows = withOff.filter((r) => r.repairAccepted === 0);
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const corr = (xs, ys) => {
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

const summary = {
  instances: rows.length,
  v3CoveredTotal: sum("v3Covered"),
  offCoveredTotal: sum("offCovered"),
  deltaCoveredTotal: sum("deltaCovered"),
  repairAcceptedReported,
  repairCandidates: sum("repairCandidates"),
  repairHunksSent: sum("repairHunksSent"),
  repairHunksCovered: sum("repairHunksCovered"),
  repairNoIssue: sum("repairNoIssue"),
  repairRejected: sum("repairRejected"),
  repairRequests: sum("repairRequests"),
  crFindings: crTotal,
  crMatchedGt: crMatched,
  crUnmatchedGt: crUnmatched,
  crNoGeneratedComment: crNoComment,
  crMatchedRate: crTotal ? crMatched / crTotal : 0,
  instancesWithAccepted: acceptedRows.length,
  avgDeltaWithAccepted: mean(acceptedRows.map((r) => r.deltaCovered)),
  avgDeltaWithoutAccepted: mean(zeroRows.map((r) => r.deltaCovered)),
  corrDeltaAccepted: corr(
    withOff.map((r) => r.deltaCovered),
    withOff.map((r) => r.repairAccepted),
  ),
  corrDeltaCrMatched: corr(
    withOff.map((r) => r.deltaCovered),
    withOff.map((r) => r.crMatchedGt),
  ),
};

const lines = [];
lines.push("# 估算：开 coverage repair 能拿回多少（v3 近似）");
lines.push("");
lines.push(`- 实例：${rows.length}`);
lines.push(`- v3（repair on）覆盖 GT：${summary.v3CoveredTotal}；M-01（off）覆盖 GT：${summary.offCoveredTotal}；差：${summary.deltaCoveredTotal}`);
lines.push(`- 复核：${summary.repairRequests} 请求，送 ${summary.repairHunksSent} hunk，覆盖 ${summary.repairHunksCovered}，no-issue ${summary.repairNoIssue}，candidate ${summary.repairCandidates}，accepted ${summary.repairAcceptedReported}，rejected ${summary.repairRejected}`);
lines.push(`- 补漏产生的 CR* findings：${summary.crFindings}；其中命中 GT ${summary.crMatchedGt}（${(summary.crMatchedRate * 100).toFixed(1)}%），未命中 ${summary.crUnmatchedGt}，找不到对应生成意见 ${summary.crNoGeneratedComment}`);
lines.push(`- 有 accepted 的实例 ${summary.instancesWithAccepted} 个，平均 ΔGT ${summary.avgDeltaWithAccepted.toFixed(2)}；无 accepted 的实例，平均 ΔGT ${summary.avgDeltaWithoutAccepted.toFixed(2)}`);
lines.push(`- 相关：ΔGT ~ accepted ${summary.corrDeltaAccepted.toFixed(3)}；ΔGT ~ CR 命中 GT ${summary.corrDeltaCrMatched.toFixed(3)}`);
lines.push("");
lines.push("注意：v3 与 M-01 代码 commit 不同，且 v3 是 repair on + 旧代码；这是上限近似，不是纯 A/B。");
lines.push("");
lines.push("| 实例 | v3 覆盖 | off 覆盖 | ΔGT | CR findings | CR 命中 GT | accepted | hunks sent/covered | no-issue |");
lines.push("|---|---:|---:|---:|---:|---:|---:|---|---:|");
for (const r of rows.sort((a, b) => b.crMatchedGt - a.crMatchedGt || b.repairAccepted - a.repairAccepted).slice(0, 20)) {
  lines.push(
    `| ${r.instanceId} | ${r.v3Covered} | ${r.offCovered ?? "—"} | ${r.deltaCovered ?? "—"} | ${r.crFindings} | ${r.crMatchedGt} | ${r.repairAccepted} | ${r.repairHunksSent}/${r.repairHunksCovered} | ${r.repairNoIssue} |`,
  );
}

const report = { generatedAt: new Date().toISOString(), inputs: { v3Dir, offDir, offMetricsFile }, summary, rows };
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(report, null, 2), "utf8");
fs.writeFileSync(outPath.replace(/\.json$/, ".md"), lines.join("\n"), "utf8");
process.stdout.write(lines.join("\n") + "\n");
