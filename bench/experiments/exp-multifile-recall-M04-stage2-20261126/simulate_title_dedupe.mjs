#!/usr/bin/env node
/** 零模型：当前默认 91 条上模拟 title 去重（同文件 / 全局）。 */
import fs from "node:fs";
import path from "node:path";

const DIR =
  "D:/Project/bench/aacr-bench/evaluation/results/iterF91/reviewpi/m01-default-c5-20261123";
const MET = path.join(DIR, "metrics_claude_20261123_222812.json");
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const norm = (p) => (p || "").replaceAll("\\", "/");
const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : "—");
const SEV = { P0: 0, P1: 1, P2: 2, P3: 3 };
const titleKey = (s) =>
  (s || "")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "")
    .slice(0, 80);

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
      title: finding?.title ?? item.note ?? "",
    };
  });
  return { generated, gt: (row.comments ?? []).filter((c) => c.note).length };
});

function keepBest(list) {
  return [...list].sort(
    (a, b) =>
      (SEV[a.severity] ?? 9) - (SEV[b.severity] ?? 9) ||
      b.confidence - a.confidence ||
      a.index - b.index,
  )[0];
}

function dedupe(rows, keyFn) {
  return rows.map((row) => {
    const groups = new Map();
    for (const item of row.generated) {
      const key = keyFn(item);
      const list = groups.get(key) ?? [];
      list.push(item);
      groups.set(key, list);
    }
    return { ...row, generated: [...groups.values()].map(keepBest) };
  });
}

function sim(rows) {
  let gen = 0;
  let mat = 0;
  let gt = 0;
  let cov = 0;
  for (const row of rows) {
    gen += row.generated.length;
    mat += row.generated.filter((x) => x.hit_new_gt).length;
    gt += row.gt;
    const covered = new Set();
    for (const x of row.generated) {
      for (const i of x.matched_gt_indices ?? []) if (Number.isInteger(i)) covered.add(i);
    }
    cov += covered.size;
  }
  const p = gen ? mat / gen : 0;
  const r = gt ? cov / gt : 0;
  const b = p + r ? (2 * p * r) / (p + r) : 0;
  return { gen, mat, gt, cov, p, r, b };
}

const variants = {
  baseline: sim(rows),
  "same-file same-title": sim(dedupe(rows, (x) => `${norm(x.path)}\u0000${titleKey(x.title)}`)),
  "global same-title": sim(dedupe(rows, (x) => titleKey(x.title))),
  "same-file title prefix40": sim(dedupe(rows, (x) => `${norm(x.path)}\u0000${titleKey(x.title).slice(0, 40)}`)),
  "global title prefix40": sim(dedupe(rows, (x) => titleKey(x.title).slice(0, 40))),
};
const base = variants.baseline;
const lines = [];
lines.push("# 当前默认 91 条：title 去重模拟（零模型）");
lines.push("");
lines.push("| 形态 | findings | 命中 | 覆盖 GT | P | R | B | ΔB |");
lines.push("|---|---:|---:|---:|---:|---:|---:|---:|");
for (const [name, v] of Object.entries(variants)) {
  lines.push(
    `| ${name} | ${v.gen} | ${v.mat} | ${v.cov}/${v.gt} | ${pct(v.mat, v.gen)} | ${pct(v.cov, v.gt)} | **${pct(v.b, 1)}** | ${((v.b - base.b) * 100).toFixed(1)}pp |`,
  );
}
const file = path.join(
  "D:/Project/ReviewAgent-pi/bench/experiments/exp-multifile-recall-M04-stage2-20261126",
  "title-dedupe-sim.md",
);
fs.writeFileSync(file, lines.join("\n") + "\n", "utf8");
fs.writeFileSync(file.replace(/\.md$/, ".json"), JSON.stringify({ variants }, null, 2), "utf8");
console.log(lines.join("\n"));
