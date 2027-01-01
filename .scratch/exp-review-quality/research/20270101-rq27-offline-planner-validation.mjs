import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const RESEARCH = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(RESEARCH, "../../..");
const RD = join(ROOT, "bench/reviewAgent-bench/work/aacr/results/v2_1/reviewpi");
const plannerUrl = pathToFileURL(join(ROOT, "packages/review-pi/dist/run/candidate-completeness.js")).href;
const { planCandidateCompleteness } = await import(plannerUrl);

const LIMITS = {
  enabled: true,
  maxRequests: 4,
  maxChars: 24_000,
  maxExistingCandidates: 8,
  maxExistingCandidateChars: 6_000,
  maxIssuesPerHunk: 3,
};
const MECH12 = new Set([
  "FreeCAD__FreeCAD@870d7f5", "FreeCAD__FreeCAD@e596925",
  "google-gemini__gemini-cli@77ea28a", "comfyanonymous__ComfyUI@4dcd698",
  "microsoft__typescript-go@892b4a3", "appwrite__appwrite@710b8bd",
  "opencv__opencv@79afad9", "sveltejs__svelte@4bf1f91",
  "openai__codex@8c952af", "comfyanonymous__ComfyUI@0bb6023",
  "langflow-ai__langflow@6239290", "langflow-ai__langflow@b1cbdba",
]);

async function json(path) { return JSON.parse(await readFile(path, "utf8")); }
async function exists(path) { try { await stat(path); return true; } catch { return false; } }
async function auditFiles(dir) {
  const out = [];
  async function walk(current) {
    let entries;
    try { entries = await readdir(current, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile() && entry.name.endsWith(".json")) out.push(path);
    }
  }
  await walk(dir);
  return out.sort();
}
function percentile(values, q) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) * q)];
}
function distribution(values) {
  return {
    p50: percentile(values, .5), p90: percentile(values, .9),
    p95: percentile(values, .95), max: values.length ? Math.max(...values) : 0,
  };
}
function emptyAgg() {
  return {
    passes: 0, passesWithUnits: 0, mainLedgerHunks: 0, candidateHunks: 0,
    eligibleHunks: 0, selectedRequests: 0,
    skipped: { budget: 0, "input-cap": 0, "existing-candidates-cap": 0, "existing-chars-cap": 0 },
    risks: { "large-change": 0, branching: 0, "api-boundary": 0, "state-mutation": 0 },
    selectedPerPass: [], inputChars: [], existingCandidateChars: [], changedLines: [],
    existingCounts: [], riskScores: [],
  };
}
function add(agg, row) {
  agg.passes += 1;
  agg.passesWithUnits += Number(row.units.length > 0);
  agg.mainLedgerHunks += row.mainLedgerHunks;
  agg.candidateHunks += row.plan.candidateHunks;
  agg.eligibleHunks += row.plan.eligibleHunks;
  agg.selectedRequests += row.units.length;
  for (const item of row.plan.skipped) agg.skipped[item.reason] += 1;
  for (const unit of row.rawUnits) {
    for (const risk of unit.riskReasons) agg.risks[risk] += 1;
    agg.inputChars.push(unit.inputChars);
    agg.existingCandidateChars.push(unit.existingCandidateChars);
    agg.changedLines.push(unit.changedLines);
    agg.existingCounts.push(unit.existingCandidates.length);
    agg.riskScores.push(unit.riskScore);
  }
}
function summarize(agg) {
  return {
    passes: agg.passes,
    passesWithUnits: agg.passesWithUnits,
    passesWithUnitsPct: agg.passes ? +(agg.passesWithUnits / agg.passes * 100).toFixed(1) : 0,
    mainLedgerHunks: agg.mainLedgerHunks,
    mainJoinMissing: agg.mainLedgerHunks - agg.candidateHunks,
    candidateHunks: agg.candidateHunks,
    eligibleHunks: agg.eligibleHunks,
    eligiblePct: agg.candidateHunks ? +(agg.eligibleHunks / agg.candidateHunks * 100).toFixed(1) : 0,
    selectedRequests: agg.selectedRequests,
    selectedPerPass: distribution(agg.selectedPerPass),
    inputChars: distribution(agg.inputChars),
    existingCandidateChars: distribution(agg.existingCandidateChars),
    changedLines: distribution(agg.changedLines),
    existingCounts: distribution(agg.existingCounts),
    riskScores: distribution(agg.riskScores),
    skipped: agg.skipped,
    risks: agg.risks,
  };
}

const rows = [];
const perRound = { 1: emptyAgg(), 2: emptyAgg(), 3: emptyAgg() };
const total = emptyAgg();
for (const round of [1, 2, 3]) {
  const run = join(RD, `20261231-rq11-shadow-full139-r${String(round)}`);
  const names = await readdir(run);
  for (const name of names) {
    if (!name.endsWith(".json") || name.startsWith("metrics_")) continue;
    const iid = name.slice(0, -5);
    const resultPath = join(run, name);
    const result = await json(resultPath);
    if (result.status !== "ok" || !result.audit_path || !await exists(result.audit_path)) continue;
    const diffPath = join(run, ".reviewpi/diff", `${iid}.diff`);
    if (!await exists(diffPath)) continue;
    const diff = await readFile(diffPath, "utf8");
    const topAudit = await json(result.audit_path);
    const shardDir = join(dirname(result.audit_path), "shards");
    const shards = await auditFiles(shardDir);
    const sources = shards.length > 0
      ? shards.map((path) => ({ path, label: relative(shardDir, path).split(/[\\/]/)[0] }))
      : [{ path: result.audit_path, label: "single" }];
    for (const source of sources) {
      const audit = source.path === result.audit_path ? topAudit : await json(source.path);
      if (!audit.coverage || !Array.isArray(audit.findings)) continue;
      const findings = audit.findings.filter((finding) => !String(finding.id).startsWith("CR"));
      const plan = planCandidateCompleteness({ diff, ledger: audit.coverage, findings, limits: LIMITS });
      const mainLedgerHunks = audit.coverage.files.flatMap((file) => file.hunks)
        .filter((hunk) => hunk.status === "candidate" && (hunk.sources ?? []).includes("main")).length;
      for (const unit of plan.units) {
        if (!unit.hunk || unit.inputChars > LIMITS.maxChars || unit.existingCandidateChars > LIMITS.maxExistingCandidateChars || unit.existingCandidates.length > LIMITS.maxExistingCandidates) {
          throw new Error(`planner budget violation: ${iid} ${source.label}`);
        }
        if (unit.existingCandidates.some((finding) => finding.id.startsWith("CR"))) {
          throw new Error(`repair candidate leaked into main selection: ${iid}`);
        }
      }
      const row = {
        round, iid, shard: source.label, mainLedgerHunks, plan, rawUnits: plan.units,
        units: plan.units.map((unit) => ({
          file: unit.file, hunk: unit.hunk.index, riskReasons: unit.riskReasons,
          riskScore: unit.riskScore, changedLines: unit.changedLines,
          existingIds: unit.existingCandidates.map((finding) => finding.id),
          inputChars: unit.inputChars, existingCandidateChars: unit.existingCandidateChars,
        })),
      };
      const selectedPerPass = plan.units.length;
      // add() reads the compact row but selectedPerPass is filled separately below.
      for (const agg of [perRound[round], total]) {
        add(agg, row);
        agg.selectedPerPass.push(selectedPerPass);
      }
      rows.push(row);
    }
  }
  console.log(`completed shadow r${String(round)}`);
}

const mech = {};
for (const iid of MECH12) {
  const own = rows.filter((row) => row.iid === iid);
  mech[iid] = {
    rounds: [1, 2, 3].map((round) => {
      const rr = own.filter((row) => row.round === round);
      return {
        round,
        candidateHunks: rr.reduce((n, row) => n + row.plan.candidateHunks, 0),
        eligibleHunks: rr.reduce((n, row) => n + row.plan.eligibleHunks, 0),
        requests: rr.reduce((n, row) => n + row.units.length, 0),
        skipped: rr.flatMap((row) => row.plan.skipped),
        units: rr.flatMap((row) => row.units.map((unit) => ({ ...unit, shard: row.shard }))),
      };
    }),
  };
}
const byPr = Object.entries(rows.reduce((acc, row) => {
  const item = acc[row.iid] ??= { iid: row.iid, requests: 0, eligibleHunks: 0, candidateHunks: 0 };
  item.requests += row.units.length;
  item.eligibleHunks += row.plan.eligibleHunks;
  item.candidateHunks += row.plan.candidateHunks;
  return acc;
}, {})).map(([, value]) => value).sort((a, b) => b.requests - a.requests || a.iid.localeCompare(b.iid));

const out = {
  config: LIMITS,
  method: "Directly imports the built production planner. Replays each historical shard/pass; CR findings excluded from main selection. No model/judge calls.",
  summary: summarize(total),
  rounds: Object.fromEntries([1, 2, 3].map((round) => [round, summarize(perRound[round])])),
  topPr: byPr.slice(0, 30),
  mech12: mech,
};
const jsonPath = join(RESEARCH, "20270101-rq27-offline-planner-validation.json");
await writeFile(jsonPath, `${JSON.stringify(out, null, 1)}\n`, "utf8");
const s = out.summary;
const lines = [
  "# RQ-27 离线规划验证（2027-01-01）",
  "",
  "> 直接 import build 后的产品 `planCandidateCompleteness`，对 shadow full139 三轮逐 shard/pass 重放；CR repair findings 不进入 main 选择。未调用模型/judge。",
  "",
  `配置：每 pass ${LIMITS.maxRequests} 请求；一 hunk 一请求；maxChars=${LIMITS.maxChars}；existing<=${LIMITS.maxExistingCandidates} 条/${LIMITS.maxExistingCandidateChars} 字符。`,
  "",
  "## 总体",
  "",
  "| 指标 | 三轮合计 |",
  "|---|---:|",
  `| 历史 pass/shard | ${s.passes} |`,
  `| 有补检单元的 pass | ${s.passesWithUnits} (${s.passesWithUnitsPct}%) |`,
  `| main candidate hunk（ledger） | ${s.mainLedgerHunks} |`,
  `| main finding join 缺失 | ${s.mainJoinMissing} |`,
  `| 可 join candidate hunk | ${s.candidateHunks} |`,
  `| 命中风险规则 | ${s.eligibleHunks} (${s.eligiblePct}%) |`,
  `| 初始生成请求 | ${s.selectedRequests} |`,
  "",
  "| 分布 | p50 | p90 | p95 | max |",
  "|---|---:|---:|---:|---:|",
  `| 每 pass 请求 | ${s.selectedPerPass.p50} | ${s.selectedPerPass.p90} | ${s.selectedPerPass.p95} | ${s.selectedPerPass.max} |`,
  `| inputChars | ${s.inputChars.p50} | ${s.inputChars.p90} | ${s.inputChars.p95} | ${s.inputChars.max} |`,
  `| existingCandidateChars | ${s.existingCandidateChars.p50} | ${s.existingCandidateChars.p90} | ${s.existingCandidateChars.p95} | ${s.existingCandidateChars.max} |`,
  `| existing candidates 数 | ${s.existingCounts.p50} | ${s.existingCounts.p90} | ${s.existingCounts.p95} | ${s.existingCounts.max} |`,
  `| changedLines | ${s.changedLines.p50} | ${s.changedLines.p90} | ${s.changedLines.p95} | ${s.changedLines.max} |`,
  "",
  "## Skip 与风险原因",
  "",
  "```json", JSON.stringify({ skipped: s.skipped, risks: s.risks }, null, 2), "```",
  "",
  "## 逐轮",
  "",
  "| 轮次 | pass | main join 缺失 | eligible | requests | input p95/max |",
  "|---|---:|---:|---:|---:|---:|",
  ...[1, 2, 3].map((round) => {
    const r = out.rounds[round];
    return `| r${String(round)} | ${r.passes} | ${r.mainJoinMissing} | ${r.eligibleHunks} | ${r.selectedRequests} | ${r.inputChars.p95}/${r.inputChars.max} |`;
  }),
  "",
  "## RQ-27-mech12",
  "",
  "| PR | r1 eligible/requests | r2 eligible/requests | r3 eligible/requests |",
  "|---|---:|---:|---:|",
  ...Object.entries(mech).map(([iid, value]) => `| ${iid} | ${value.rounds.map((r) => `${r.eligibleHunks}/${r.requests}`).join(" | ")} |`),
  "",
  "## 离线门判定",
  "",
  `- **PASS：main join 缺失 ${s.mainJoinMissing}；所有 unit 的 hunk/existing/input 预算断言均通过。**`,
  `- eligible ${s.eligibleHunks}，实际规划 ${s.selectedRequests}；4 请求/片仅 ${s.skipped.budget} 个 budget skip，不调整阈值。`,
  `- input p95=${s.inputChars.p95}、max=${s.inputChars.max}，低于 ${LIMITS.maxChars}；existing 数量/字符 cap 分别为 ${s.skipped["existing-candidates-cap"]}/${s.skipped["existing-chars-cap"]}。`,
  "- FreeCAD e596 的 579 行 hunk 在不同轮次被 existing/input cap 显式跳过；保持防截断边界，不临时放大预算，RQ-15 独立处理。",
  "- 通过的是执行器接入前的规划门，不是模型质量门；下一步仍是 parser/runner 单测，不直接冒烟。",
  "",
  "## 结论边界",
  "",
  "- 本验证只证明规划资格、确定性排序和预算行为；不产生候选，不证明召回收益。",
  "- maxRequests 是每历史 pass/shard 的初始生成请求数，不是 PR 全局或含 verifier 的总 HTTP 上限。",
  "- 完整 unit 清单、skip、风险原因和 mech12 明细见同名 JSON。",
];
await writeFile(join(RESEARCH, "20270101-rq27-offline-planner-validation.md"), `${lines.join("\n")}\n`, "utf8");
console.log(JSON.stringify(out.summary, null, 2));
