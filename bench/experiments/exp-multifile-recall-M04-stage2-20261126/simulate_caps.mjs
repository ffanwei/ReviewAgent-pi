#!/usr/bin/env node
/** 零模型：当前默认 91 条上模拟 per-instance / per-file / per-hunk finding 上限。 */
import fs from "node:fs";
import path from "node:path";

const DIR =
  "D:/Project/bench/aacr-bench/evaluation/results/iterF91/reviewpi/m01-default-c5-20261123";
const MET = path.join(DIR, "metrics_claude_20261123_222812.json");
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const norm = (p) => (p || "").replaceAll("\\", "/");
const SEV = { P0: 0, P1: 1, P2: 2, P3: 3 };
const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : "—");

function sim(rows, capFn) {
  let gen = 0;
  let mat = 0;
  let gt = 0;
  let cov = 0;
  for (const row of rows) {
    const kept = capFn(row);
    gen += kept.length;
    mat += kept.filter((x) => x.hit_new_gt).length;
    gt += row.gt;
    const covered = new Set();
    for (const x of kept) {
      for (const i of x.matched_gt_indices ?? []) if (Number.isInteger(i)) covered.add(i);
    }
    cov += covered.size;
  }
  const p = gen ? mat / gen : 0;
  const r = gt ? cov / gt : 0;
  const b = p + r ? (2 * p * r) / (p + r) : 0;
  return { gen, mat, gt, cov, p, r, b };
}

const metrics = readJson(MET);
const rows = (metrics.eval_res ?? []).map((row) => {
  const result = readJson(path.join(DIR, `${row.instance_id}.json`));
  const audit = readJson(result.audit_path);
  const byKey = new Map();
  for (const finding of audit.findings ?? []) {
    byKey.set(`${norm(finding.file)}\u0000${String(finding.line)}`, finding);
  }
  const generated = (row.generated_comments ?? []).map((item, index) => {
    const finding = byKey.get(`${norm(item.path)}\u0000${String(item.from_line)}`);
    return {
      ...item,
      index,
      severity: finding?.severity ?? "P3",
      confidence: finding?.confidence ?? 0,
    };
  });
  return { generated, gt: (row.comments ?? []).filter((c) => c.note).length };
});

function topN(list, n) {
  return [...list]
    .sort(
      (a, b) =>
        (SEV[a.severity] ?? 9) - (SEV[b.severity] ?? 9) ||
        b.confidence - a.confidence ||
        a.index - b.index,
    )
    .slice(0, n);
}

function capGroup(row, keyFn, n) {
  const groups = new Map();
  for (const item of row.generated) {
    const key = keyFn(item);
    const list = groups.get(key) ?? [];
    list.push(item);
    groups.set(key, list);
  }
  return [...groups.values()].flatMap((list) => topN(list, n));
}

const variants = {
  baseline: () => sim(rows, (r) => r.generated),
};
for (const n of [1, 2, 3, 4, 5]) {
  variants[`instance cap ${n}`] = () => sim(rows, (r) => topN(r.generated, n));
}
for (const n of [1, 2, 3, 4]) {
  variants[`file cap ${n}`] = () =>
    sim(rows, (r) => capGroup(r, (x) => norm(x.path), n));
}
for (const n of [1, 2, 3]) {
  variants[`file+line10 cap ${n}`] = () =>
    sim(rows, (r) => capGroup(r, (x) => `${norm(x.path)}#${Math.floor(Number(x.from_line ?? 0) / 10)}`, n));
}

const out = {};
for (const [name, run] of Object.entries(variants)) out[name] = run();
const lines = [];
lines.push("# 当前默认 91 条：finding 上限模拟（零模型）");
lines.push("");
lines.push("| 形态 | findings | 命中 | 覆盖 GT | P | R | B | ΔB |");
lines.push("|---|---:|---:|---:|---:|---:|---:|---:|");
const base = out.baseline;
for (const [name, v] of Object.entries(out)) {
  lines.push(
    `| ${name} | ${v.gen} | ${v.mat} | ${v.cov}/${v.gt} | ${pct(v.mat, v.gen)} | ${pct(v.cov, v.gt)} | **${pct(v.b, 1)}** | ${((v.b - base.b) * 100).toFixed(1)}pp |`,
  );
}
const file = path.join(
  "D:/Project/ReviewAgent-pi/bench/experiments/exp-multifile-recall-M04-stage2-20261126",
  "cap-sim.md",
);
fs.writeFileSync(file, lines.join("\n") + "\n", "utf8");
fs.writeFileSync(file.replace(/\.md$/, ".json"), JSON.stringify({ out }, null, 2), "utf8");
console.log(lines.join("\n"));
