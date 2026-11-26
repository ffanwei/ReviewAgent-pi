#!/usr/bin/env node
/** 零模型：当前默认 91 条上逐 category / severity / confidence 过滤的增量效果。 */
import fs from "node:fs";
import path from "node:path";

const DIR =
  "D:/Project/bench/aacr-bench/evaluation/results/iterF91/reviewpi/m01-default-c5-20261123";
const MET = path.join(DIR, "metrics_claude_20261123_222812.json");
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const norm = (p) => (p || "").replaceAll("\\", "/");
const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : "—");

const metrics = readJson(MET);
const rows = (metrics.eval_res ?? []).map((row) => {
  const result = readJson(path.join(DIR, `${row.instance_id}.json`));
  const audit = readJson(result.audit_path);
  const byKey = new Map();
  for (const finding of audit.findings ?? []) {
    byKey.set(`${norm(finding.file)}\u0000${String(finding.line)}`, finding);
  }
  const generated = (row.generated_comments ?? []).map((item) => {
    const finding = byKey.get(`${norm(item.path)}\u0000${String(item.from_line)}`);
    return {
      ...item,
      category: finding?.category ?? "unknown",
      severity: finding?.severity ?? "unknown",
      confidence: finding?.confidence ?? 0,
    };
  });
  return { generated, gt: (row.comments ?? []).filter((c) => c.note).length };
});

function sim(filter) {
  let gen = 0;
  let mat = 0;
  let gt = 0;
  let cov = 0;
  for (const row of rows) {
    const kept = row.generated.filter(filter);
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

const base = sim(() => true);
const lines = [];
lines.push("# 当前默认 91 条：单维 candidate 过滤增量（零模型）");
lines.push("");
lines.push("| 维度 | 值 | 该值 findings | 其中命中 | 删掉后 B | ΔB vs baseline | 删掉后 P/R |");
lines.push("|---|---|---:|---:|---:|---:|---|");
for (const dimension of ["category", "severity", "confidenceBucket"]) {
  const values = new Set();
  for (const row of rows) {
    for (const item of row.generated) {
      const value =
        dimension === "confidenceBucket"
          ? item.confidence >= 0.5
            ? ">=0.5"
            : "<0.5"
          : item[dimension];
      values.add(value);
    }
  }
  for (const value of [...values].sort()) {
    const inValue = rows.flatMap((row) =>
      row.generated.filter((item) => {
        const actual =
          dimension === "confidenceBucket"
            ? item.confidence >= 0.5
              ? ">=0.5"
              : "<0.5"
            : item[dimension];
        return actual === value;
      }),
    );
    const result = sim((item) => {
      const actual =
        dimension === "confidenceBucket"
          ? item.confidence >= 0.5
            ? ">=0.5"
            : "<0.5"
          : item[dimension];
      return actual !== value;
    });
    lines.push(
      `| ${dimension} | ${value} | ${inValue.length} | ${inValue.filter((x) => x.hit_new_gt).length} | **${pct(result.b, 1)}** | ${((result.b - base.b) * 100).toFixed(1)}pp | ${pct(result.mat, result.gen)} / ${pct(result.cov, result.gt)} |`,
    );
  }
}
lines.push("");
lines.push(`baseline：${base.gen} findings / 命中 ${base.mat} / 覆盖 ${base.cov} GT / B ${pct(base.b, 1)}`);
const file = path.join(
  "D:/Project/ReviewAgent-pi/bench/experiments/exp-multifile-recall-M04-stage2-20261126",
  "univariate-filter-sim.md",
);
fs.writeFileSync(file, lines.join("\n") + "\n", "utf8");
console.log(lines.join("\n"));
