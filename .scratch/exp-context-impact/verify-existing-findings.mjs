// Offline re-verification of existing 108 findings (A'/C).
// Reuses the shipped verifier prompt/parser from dist/gate/independent-verifier.js.
// Usage: node verify-existing-findings.mjs [--config path] [--concurrency 8] [--limit N] [--mode default|recall]

import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "../../packages/review-pi/dist/shared/config.js";
import { verifyFinding } from "../../packages/review-pi/dist/gate/independent-verifier.js";

const args = process.argv.slice(2);
const getArg = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : dflt;
};

const configPath = getArg("config", "C:/Users/Li/.PiAgent/benchmark-c14-base.json");
const concurrency = Number(getArg("concurrency", "8"));
const limit = Number(getArg("limit", "0"));
const promptMode = getArg("mode", "default");
const modelOverride = getArg("model", "");
const armFilter = getArg("arm", "");

const { config, warnings } = loadConfig({ configPath });
for (const w of warnings) console.error(`config warning: ${w}`);
if (config.reviewer.apiKey === null) {
  console.error("missing reviewer.apiKey");
  process.exit(1);
}

const llm = {
  baseUrl: config.reviewer.baseUrl,
  apiKey: config.reviewer.apiKey,
  modelId: modelOverride || config.model.default,
  timeoutMs: 90_000,
};

const manifestName = getArg("manifest", "manifest.jsonl");
const manifestPath = path.resolve(
  `D:/Project/ReviewAgent-pi/.scratch/exp-context-impact/verifier/${manifestName}`,
);
const outName = getArg("out", promptMode === "default" && !modelOverride ? "verdicts.jsonl" : `verdicts-${modelOverride || "default"}-${promptMode}.jsonl`);
const outPath = path.resolve(
  `D:/Project/ReviewAgent-pi/.scratch/exp-context-impact/verifier/${outName}`,
);

let rows = fs
  .readFileSync(manifestPath, "utf8")
  .split("\n")
  .filter((l) => l.trim())
  .map((l) => JSON.parse(l));
if (armFilter) rows = rows.filter((r) => r.arm === armFilter);
if (limit > 0) rows = rows.slice(0, limit);

const seen = new Set();
if (fs.existsSync(outPath)) {
  for (const line of fs.readFileSync(outPath, "utf8").split("\n")) {
    if (!line.trim()) continue;
    const r = JSON.parse(line);
    seen.add(`${r.arm}|${r.instance}|${r.idx}`);
  }
}
rows = rows.filter((r) => !seen.has(`${r.arm}|${r.instance}|${r.idx}`));
console.error(`model=${llm.modelId} findings=${rows.length} concurrency=${concurrency}`);

const out = fs.createWriteStream(outPath, { flags: "a" });
let done = 0;
let errors = 0;

async function one(r) {
  const finding = {
    id: `${r.arm}-${r.instance}-${r.idx}`,
    severity: ["P0", "P1", "P2", "P3"].includes(r.severity) ? r.severity : "P2",
    category: r.category ?? "",
    file: r.file ?? "",
    line: r.line ?? 1,
    title: String(r.summary ?? "").split("\n")[0].slice(0, 120),
    description: [r.summary, r.failure_scenario].filter(Boolean).join("\n\n"),
    evidence: [],
    rule: r.rule ?? "",
    confidence: typeof r.confidence === "number" ? r.confidence : 0.5,
  };
  const res = await verifyFinding(
    { finding, excerpt: r.excerpt, promptMode },
    llm,
  );
  if (res.requestFailed) errors += 1;
  return {
    arm: r.arm,
    instance: r.instance,
    idx: r.idx,
    status: res.status,
    reason: (res.reason ?? "").slice(0, 300),
    requestFailed: res.requestFailed,
    n_gt: r.n_gt,
    hit_labels: r.hit_labels,
    matched_gt: r.matched_gt,
    file: r.file,
    line: r.line,
    severity: finding.severity,
  };
}

async function worker(queue) {
  while (queue.length > 0) {
    const r = queue.shift();
    try {
      const rec = await one(r);
      out.write(JSON.stringify(rec) + "\n");
    } catch (err) {
      errors += 1;
      out.write(
        JSON.stringify({
          arm: r.arm,
          instance: r.instance,
          idx: r.idx,
          status: "uncertain",
          reason: `runner error: ${String(err).slice(0, 200)}`,
          requestFailed: true,
          n_gt: r.n_gt,
          hit_labels: r.hit_labels,
          matched_gt: r.matched_gt,
        }) + "\n",
      );
    }
    done += 1;
    if (done % 25 === 0) console.error(`progress ${done}/${rows.length} errors=${errors}`);
  }
}

const queue = [...rows];
await Promise.all(Array.from({ length: concurrency }, () => worker(queue)));
out.end();
console.error(`done ${done}/${rows.length} errors=${errors}`);
