#!/usr/bin/env node
/**
 * Stage 1：per-group repair 的实际贡献。
 *
 * 聚合层审计会把 findings 重编号成 F###，补漏 finding 的 CR### 只在各片审计里；
 * 因此遍历 tasks/<id>/audit/shards/**。按 file + line(±2) 对齐 eval_res 的
 * generated_comments，看 CR finding 是否命中 GT。
 */
import fs from "node:fs";
import path from "node:path";

const RUN_DIR =
  "D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile10-smoke/reviewpi/exp-multifile-recall-M03-stage1-20261124";
const SMOKE =
  "D:/Project/ReviewAgent-pi/bench/aacr-bench-v2/configs/iterF91-multifile10-smoke.jsonl";
const OUT_DIR =
  "D:/Project/ReviewAgent-pi/bench/experiments/exp-multifile-recall-M03-stage1-20261124";

const bs = String.fromCharCode(92);
const norm = (p) => (p || "").split(bs).join("/").replace(/^\.\//, "");
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

function latestMetrics(dir) {
  const files = fs
    .readdirSync(dir)
    .filter((name) => /^metrics_claude_.*\.json$/.test(name) && !name.includes("average"))
    .map((name) => path.join(dir, name))
    .sort((a, b) => fs.statSync(a).mtimeMs - fs.statSync(b).mtimeMs);
  return files[files.length - 1];
}
function walk(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.name.endsWith(".json")) out.push(full);
  }
  return out;
}

const ids = fs
  .readFileSync(SMOKE, "utf8")
  .trim()
  .split(/\r?\n/)
  .map((line) => JSON.parse(line).instance_id);
const metrics = readJson(latestMetrics(RUN_DIR));

let cr = 0;
let hit = 0;
let miss = 0;
let none = 0;
let repairInput = 0;
let repairOutput = 0;
let repairRequests = 0;
const rows = [];
for (const res of metrics.eval_res || []) {
  const id = res.instance_id;
  const result = readJson(path.join(RUN_DIR, `${id}.json`));
  const audit = readJson(result.audit_path);
  const repair = audit.coverageRepair;
  if (repair) {
    repairRequests += repair.requests ?? 0;
    repairInput += repair.usage?.inputTokens ?? 0;
    repairOutput += repair.usage?.outputTokens ?? 0;
  }
  const shardAudits = walk(path.join(RUN_DIR, ".reviewpi/tasks", id, "audit/shards"));
  const crFindings = [];
  for (const file of shardAudits) {
    const shard = readJson(file);
    for (const finding of shard.findings || []) {
      if (/^CR/.test(finding.id)) crFindings.push(finding);
    }
  }
  if (crFindings.length === 0) continue;
  const gens = (res.generated_comments || []).map((g) => ({
    file: norm(g.path),
    from: g.from_line ?? 0,
    to: g.to_line ?? g.from_line ?? 0,
    hit: g.hit_new_gt === true,
  }));
  let h = 0;
  let m = 0;
  let n = 0;
  for (const finding of crFindings) {
    cr += 1;
    const gen = gens.find(
      (g) =>
        g.file === norm(finding.file) &&
        Number(finding.line) >= g.from - 2 &&
        Number(finding.line) <= g.to + 2,
    );
    if (!gen) {
      none += 1;
      n += 1;
    } else if (gen.hit) {
      hit += 1;
      h += 1;
    } else {
      miss += 1;
      m += 1;
    }
  }
  rows.push({ instance_id: id, cr: crFindings.length, hit: h, miss: m, none: n });
}

const report = {
  generatedAt: new Date().toISOString(),
  inputs: { runDir: RUN_DIR, metrics: latestMetrics(RUN_DIR) },
  repair: {
    requests: repairRequests,
    nonCachedTokens: repairInput + repairOutput,
    inputTokens: repairInput,
    outputTokens: repairOutput,
  },
  crFindings: { total: cr, hitGt: hit, missGt: miss, noGeneratedComment: none, hitRate: cr ? hit / cr : 0 },
  instances: rows,
};
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, "repair-contribution.json"), JSON.stringify(report, null, 2), "utf8");
console.log(JSON.stringify(report, null, 2));
