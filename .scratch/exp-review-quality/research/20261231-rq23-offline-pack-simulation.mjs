// RQ-23 offline simulation: rebuild historical VerificationPacks with the new
// candidate-hunk priority packing and compare contextTruncated rates.
// No model / judge rerun; uses saved audit requests + task diff files.
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { buildVerificationPack } from "../../../packages/review-pi/dist/finding/selection.js";
import { DEFAULT_LIMITS } from "../../../packages/review-pi/dist/shared/config-limits.js";

const root = process.cwd();
const base = path.join(root, "bench/reviewAgent-bench/work/aacr/results/v2_1/reviewpi");
const rounds = [
  "20261230-p-gateway-v41-full139-nofilter-r1",
  "20261230-p-gateway-v41-full139-nofilter-r2",
  "20261230-p-gateway-v41-full139-nofilter-r3",
];

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else if (name.endsWith(".json") && full.includes(`${path.sep}audit${path.sep}`)) out.push(full);
  }
  return out;
}

function extractPacks(audit) {
  const packs = new Map();
  for (const request of audit.requests ?? []) {
    for (const message of request.messages ?? []) {
      const content = message?.content;
      if (typeof content !== "string" || !content.includes("VerificationPack:")) continue;
      const idx = content.indexOf("VerificationPack:");
      const text = content.slice(idx + "VerificationPack:".length).trim();
      try {
        const pack = JSON.parse(text);
        if (Array.isArray(pack.candidates)) packs.set(createHash("sha1").update(text).digest("hex"), pack);
      } catch {
        // ignore partial/unparseable historical captures
      }
    }
  }
  return [...packs.values()];
}

const results = {};
for (const round of rounds) {
  const roundDir = path.join(base, round, ".reviewpi");
  const auditFiles = walk(path.join(roundDir, "audit")).concat(walk(path.join(roundDir, "tasks")));
  const uniqueAudit = [...new Set(auditFiles)];
  const seen = new Set();
  const stats = { packs: 0, oldTruncated: 0, oldNotTruncated: 0, newTruncated: {}, oldPackChars: [], newPackChars: {} };
  for (const cap of [32000, 48000, 64000]) {
    stats.newTruncated[cap] = 0;
    stats.newPackChars[cap] = [];
  }
  for (const auditPath of uniqueAudit) {
    let audit;
    try { audit = JSON.parse(readFileSync(auditPath, "utf8")); } catch { continue; }
    const packs = extractPacks(audit);
    if (packs.length === 0) continue;
    const caseId = audit.caseId ?? "";
    const taskDir = auditPath.split(`${path.sep}audit${path.sep}`)[0];
    const taskRoot = taskDir.includes(`${path.sep}tasks${path.sep}`) ? taskDir : path.dirname(taskDir);
    // taskRoot points at .reviewpi/tasks/<id>; walk up to .reviewpi
    const reviewpi = path.resolve(taskRoot, "../..");
    const diffPath = path.join(reviewpi, "diff", `${caseId}.diff`);
    const diff = existsSync(diffPath) ? readFileSync(diffPath, "utf8") : "";
    for (const pack of packs) {
      const key = createHash("sha1").update(JSON.stringify(pack)).digest("hex");
      if (seen.has(key)) continue;
      seen.add(key);
      stats.packs += 1;
      if (pack.contextTruncated) stats.oldTruncated += 1; else stats.oldNotTruncated += 1;
      stats.oldPackChars.push(JSON.stringify(pack).length);
      for (const cap of [32000, 48000, 64000]) {
        const rebuilt = buildVerificationPack({
          candidates: pack.candidates,
          diff,
          round: undefined,
          prSummary: pack.prSummary,
          riskClass: pack.riskClass,
          riskReason: pack.riskReason,
          phase4Facts: pack.phase4Facts,
          reviewPriority: pack.reviewPriority ?? "precision",
          limits: { ...DEFAULT_LIMITS.verification, contextPackMaxChars: cap },
        });
        if (rebuilt.contextTruncated) stats.newTruncated[cap] += 1;
        stats.newPackChars[cap].push(rebuilt.packJson.length);
      }
    }
  }
  const mean = (xs) => (xs.length === 0 ? 0 : Math.round(xs.reduce((a, b) => a + b, 0) / xs.length));
  results[round] = {
    packs: stats.packs,
    oldTruncated: stats.oldTruncated,
    oldNotTruncated: stats.oldNotTruncated,
    newTruncated: stats.newTruncated,
    oldPackCharsMean: mean(stats.oldPackChars),
    newPackCharsMean: Object.fromEntries(Object.entries(stats.newPackChars).map(([k, v]) => [k, mean(v)])),
  };
}
const outPath = path.join(root, ".scratch/exp-review-quality/research/20261231-rq23-offline-pack-simulation.json");
writeFileSync(outPath, `${JSON.stringify(results, null, 2)}\n`, "utf8");
console.log(JSON.stringify(results, null, 2));
