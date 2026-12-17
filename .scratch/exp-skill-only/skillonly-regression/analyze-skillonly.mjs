import fs from "node:fs";
import path from "node:path";

// skill-only 回归分析（Q15 验收断言）：
// - 每片审计：requests 只含 Phase 6（通用 Phase 1–5 请求 = 0）、phaseLog 只有
//   Evidence Verification、audit.skillOnly 在场、audit.lite 缺席（lite=on 被压制）、
//   skillPassLog 带 submission / coverageMissing；
// - findings 来源：reviews_all.json 只带 ruleSkillName（无裸 source 混入）；
// - 与 full5 / lite5 基线对比（findings 数、期望行命中沿用 lite-probe 口径）。

const runRoot = process.argv[2];
if (!runRoot) {
  console.error("usage: node analyze-skillonly.mjs <runRoot>");
  process.exit(2);
}
const taskDir = path.join(runRoot, "tasks", "skillonly-large-mr");

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else if (ent.name.endsWith(".json") && /^\d{8}_\d{6}_\d{3}\.json$/.test(ent.name)) out.push(p);
  }
  return out;
}

const audits = walk(path.join(taskDir, "audit"));
const failures = [];
const check = (label, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  ${detail}` : ""}`);
  if (!ok) failures.push(label);
};

console.log("runRoot:", runRoot);
console.log("audit files:", audits.length);
// 断言只看片内审计（audit/shards/**）：聚合审计（任务级）按既有 lite 口径
// 不带模式键（lite5 真跑同样没有 lite 键），只做信息性展示。
const shardAudits = audits.filter((f) => f.includes(path.join("audit", "shards")));
const aggregateAudits = audits.filter((f) => !f.includes(path.join("audit", "shards")));

let totalFindings = 0;
let totalRequests = 0;
let totalSkillRequests = 0;
const allFindings = [];
for (const f of aggregateAudits) {
  const a = JSON.parse(fs.readFileSync(f, "utf8"));
  console.log("\n===（聚合，信息性）", path.relative(taskDir, f));
  console.log("shards:", (a.shards ?? []).length, "findings:", (a.findings ?? []).length,
    "skillPassLog:", (a.skillPassLog ?? []).length);
  allFindings.push(...(a.findings ?? []));
}
for (const f of shardAudits) {
  const rel = path.relative(taskDir, f);
  let a;
  try {
    a = JSON.parse(fs.readFileSync(f, "utf8"));
  } catch (e) {
    check(`audit parse ${rel}`, false, e.message);
    continue;
  }
  console.log("\n===", rel);
  const phases = (a.phaseLog ?? []).map((p) => `${p.round}:${p.phase}(req=${p.requestCount}${p.note ? "; " + p.note : ""})`);
  console.log("phaseLog:", phases.join(" | ") || "(empty)");
  console.log("requests:", (a.requests ?? []).length);
  console.log("skillOnly:", JSON.stringify(a.skillOnly));
  console.log("lite:", JSON.stringify(a.lite));
  const spl = a.skillPassLog ?? [];
  console.log("skillPassLog:", JSON.stringify(spl));
  console.log("findings:", (a.findings ?? []).length);
  totalRequests += (a.requests ?? []).length;
  for (const rec of spl) totalSkillRequests += rec.requestCount;
  totalFindings += (a.findings ?? []).length;
  allFindings.push(...(a.findings ?? []));

  // —— Q15 断言 ——
  check(`${rel}: phaseLog 只有 Evidence Verification`,
    (a.phaseLog ?? []).every((p) => p.phase === "Evidence Verification"));
  check(`${rel}: 审计 requests 数 ≤ Phase 6 请求数`,
    (a.requests ?? []).length === (a.phaseLog ?? []).reduce((s, p) => s + p.requestCount, 0),
    `requests=${(a.requests ?? []).length}`);
  check(`${rel}: audit.skillOnly 在场`, a.skillOnly !== undefined && a.skillOnly.enabled === true);
  check(`${rel}: audit.lite 缺席（lite=on 被压制）`, a.lite === undefined);
  const verdictFallback = a.skillOnly?.verifyFallback === true;
  console.log("verifyFallback:", verdictFallback);
  for (const rec of spl) {
    check(`${rel}: skill ${rec.skill} 会话跑了（requestCount > 0）`, rec.requestCount > 0, `requests=${rec.requestCount}`);
    if (rec.submission !== undefined) {
      console.log(`submission=${rec.submission}`);
    }
    if (rec.coverageMissing !== undefined) {
      console.log(`coverageMissing=${rec.coverageMissing.join(",")}`);
    }
  }
}

// 任务级 findings 真源
const reviewsPath = path.join(taskDir, "runs", "reviews_all.json");
const reviews = fs.existsSync(reviewsPath) ? JSON.parse(fs.readFileSync(reviewsPath, "utf8")) : null;
check("reviews_all.json 在场", reviews !== null);
if (reviews !== null) {
  const findings = reviews.findings ?? [];
  console.log("\nreviews_all findings:", findings.length);
  const withRule = findings.filter((x) => x.ruleSkillName !== undefined).length;
  const withFlow = findings.filter((x) => x.skillName !== undefined).length;
  const flowOnly = findings.filter((x) => x.skillName !== undefined && x.ruleSkillName === undefined).length;
  check("全部 findings 带 ruleSkillName（来源只含 rule）", withRule === findings.length,
    `ruleSkillName=${withRule}/${findings.length}`);
  console.log("flow-lane findings:", withFlow, "flow-only:", flowOnly);
  const bySource = new Set();
  for (const f of findings) bySource.add(f.skillName ? "flow" : f.ruleSkillName ? "rule" : "NONE");
  console.log("source kinds:", [...bySource].join(","));
  check("没有无归属 finding（NONE）", !bySource.has("NONE"));
  for (const f of findings) {
    console.log(`  ${f.id} ${f.severity} ${f.file}:${f.line} ${f.title} [${f.ruleSkillName ?? f.skillName}]`);
  }
}

console.log("\n== 汇总 ==");
console.log("审计 requests（主会话，应全部属于 Phase 6）:", totalRequests);
console.log("skill 会话请求数（skillPassLog 合计）:", totalSkillRequests);
console.log("findings 总数:", totalFindings);
check("Skill 请求 > 0", totalSkillRequests > 0, `skill requests=${totalSkillRequests}`);
// 通用 Phase 1–5 请求 = 0：片内 phaseLog 只含 Evidence Verification 且计数与
// requests 数相等（多请求 = Phase 6 工具轮 / 解析重试，属该相位内合法请求）。
check(
  "通用 Phase 1–5 请求 = 0（主会话请求全部属于 Evidence Verification）",
  shardAudits.every((f) => {
    const a = JSON.parse(fs.readFileSync(f, "utf8"));
    const phases = a.phaseLog ?? [];
    return (
      phases.length > 0 &&
      phases.every((p) => p.phase === "Evidence Verification") &&
      phases.reduce((s, p) => s + p.requestCount, 0) === (a.requests ?? []).length
    );
  }),
  `main requests=${totalRequests}`,
);

if (failures.length > 0) {
  console.error("\nFAILED CHECKS:", failures.length);
  process.exitCode = 1;
} else {
  console.log("\nALL CHECKS PASSED");
}
