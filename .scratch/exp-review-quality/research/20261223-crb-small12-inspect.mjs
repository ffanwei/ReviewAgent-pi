import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const benchRoot = process.env.REVIEW_BENCH_ROOT ?? path.resolve(scriptDir, "../../../bench/reviewAgent-bench");
const armRoot = path.join(benchRoot, "work/arms/tier-precision-phase6-refute-small12");
const runsRoot = path.join(armRoot, "runs");

function readAudit(tid) {
  const adir = path.join(runsRoot, tid, "audit");
  const file = fs.readdirSync(adir).find((f) => f.endsWith(".json"));
  return JSON.parse(fs.readFileSync(path.join(adir, file), "utf8"));
}

const rows = [];
for (const tid of fs.readdirSync(runsRoot).sort()) {
  const aud = readAudit(tid);
  const verdicts = aud.verification?.verdicts ?? [];
  const byCode = {};
  for (const v of verdicts) byCode[v.reasonCode] = (byCode[v.reasonCode] ?? 0) + 1;
  const falseVerdicts = verdicts.filter((v) => !v.pass);
  const coerced = verdicts.filter((v) => v.coerced);
  const synthetic = verdicts.filter((v) => v.synthetic);
  const salience = verdicts.map((v) => v.salience).filter((x) => typeof x === "number");
  rows.push({
    tid,
    findings: aud.findings.length,
    candidates: verdicts.length,
    auditCandidates: aud.verification?.candidates,
    falsePass: falseVerdicts.length,
    coerced: coerced.length,
    synthetic: synthetic.length,
    byCode,
    salienceMin: salience.length ? Math.min(...salience).toFixed(2) : "-",
    salienceMean: salience.length ? (salience.reduce((a, b) => a + b, 0) / salience.length).toFixed(2) : "-",
    verification: aud.verification
      ? {
          light: aud.verification.light,
          deep: aud.verification.deep,
          toolCalls: aud.verification.toolCalls,
          toolBudget: aud.verification.toolBudget,
          contextTruncated: aud.verification.contextTruncated,
          budgetExhausted: aud.verification.budgetExhausted,
        }
      : null,
    selection: aud.findingSelection
      ? { total: aud.findingSelection.total, selected: aud.findingSelection.selected, dropped: aud.findingSelection.dropped }
      : null,
    falseVerdicts,
    verdicts,
  });
}

for (const r of rows) {
  console.log(
    r.tid.replace("crb_", ""),
    `findings=${r.findings}`,
    `verdicts=${r.candidates}/${r.auditCandidates}`,
    `passFalse=${r.falsePass}`,
    `coerced=${r.coerced}`,
    `synthetic=${r.synthetic}`,
    `salience=${r.salienceMean}(${r.salienceMin})`,
    `verif=${JSON.stringify(r.verification)}`,
    `sel=${JSON.stringify(r.selection)}`,
    `codes=${JSON.stringify(r.byCode)}`,
  );
  for (const v of r.falseVerdicts) {
    console.log(
      "   DROP",
      `${v.id} ${v.file}:${v.line} ${v.severity}/${v.category}/${v.rule} conf=${v.confidence ?? "-"} sal=${v.salience ?? "-"} ` +
        `code=${v.reasonCode} depth=${v.verificationDepth} reason=${v.reason} counter=${JSON.stringify(v.counterEvidence)}`,
    );
  }
}
