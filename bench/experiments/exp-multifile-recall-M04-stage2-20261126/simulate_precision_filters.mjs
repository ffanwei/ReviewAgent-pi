#!/usr/bin/env node
/**
 * 零模型：在当前默认 91 条上模拟 candidate 精度过滤，不调用模型。
 *
 * 过滤只作用于已有 generated_comments；covered GT 用 matched_gt_indices 的并集重算，
 * 避免“删掉一条命中多条 GT 的 finding”被误算成 recall 不变。
 */
import fs from "node:fs";
import path from "node:path";

const DIR =
  "D:/Project/bench/aacr-bench/evaluation/results/iterF91/reviewpi/m01-default-c5-20261123";
const METRICS = path.join(DIR, "metrics_claude_20261123_222812.json");
const OUT = path.join(
  "D:/Project/ReviewAgent-pi/bench/experiments/exp-multifile-recall-M04-stage2-20261126",
  "precision-filter-sim.json",
);

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const norm = (p) => (p || "").replaceAll("\\", "/").replace(/^\.\//, "");
const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : "—");
const TEST_PATH = /(^|\/)(__tests__|tests?|specs?)\/|\.(test|spec)\.[^/]+$/i;
const NON_DEFECT_CATEGORIES = new Set([
  "可测试性",
  "可维护",
  "可维护性",
  "可读性",
  "性能",
  "可移植",
  "可移植性",
]);

function findingKey(item) {
  return `${norm(item.path)}\u0000${String(item.from_line ?? 0)}`;
}

function buildRows() {
  const metrics = readJson(METRICS);
  return (metrics.eval_res ?? []).map((row) => {
    const result = readJson(path.join(DIR, `${row.instance_id}.json`));
    const audit = readJson(result.audit_path);
    const findings = audit.findings ?? [];
    const byKey = new Map();
    for (const finding of findings) {
      byKey.set(`${norm(finding.file)}\u0000${String(finding.line ?? 0)}`, finding);
    }
    const generated = (row.generated_comments ?? []).map((item, index) => {
      const finding = byKey.get(findingKey(item));
      return {
        ...item,
        index,
        category: finding?.category ?? "unknown",
        severity: finding?.severity ?? "unknown",
        confidence: finding?.confidence ?? 0,
        evidenceCount: (finding?.evidence ?? []).length,
      };
    });
    return { id: row.instance_id, generated, gt: (row.comments ?? []).filter((c) => c.note).length };
  });
}

function simulate(rows, keep) {
  let findings = 0;
  let matched = 0;
  let gt = 0;
  let covered = 0;
  for (const row of rows) {
    const kept = row.generated.filter(keep);
    findings += kept.length;
    matched += kept.filter((item) => item.hit_new_gt).length;
    gt += row.gt;
    const coveredIndices = new Set();
    for (const item of kept) {
      for (const idx of item.matched_gt_indices ?? []) {
        if (Number.isInteger(idx)) coveredIndices.add(idx);
      }
    }
    covered += coveredIndices.size;
  }
  const p = findings ? matched / findings : 0;
  const r = gt ? covered / gt : 0;
  const b = p + r ? (2 * p * r) / (p + r) : 0;
  return { findings, matched, gt, covered, p, r, b };
}

function dedupe(rows) {
  return rows.map((row) => {
    const kept = [];
    for (const item of row.generated) {
      const duplicate = kept.find(
        (other) =>
          norm(other.path) === norm(item.path) &&
          Math.abs(Number(other.from_line ?? 0) - Number(item.from_line ?? 0)) <= 2,
      );
      if (!duplicate) {
        kept.push(item);
        continue;
      }
      // 保留 severity 更高、再 confidence 更高、再先出现者
      const rank = (value) => ({ P0: 0, P1: 1, P2: 2, P3: 3 }[value] ?? 9);
      const better =
        rank(item.severity) < rank(duplicate.severity) ||
        (rank(item.severity) === rank(duplicate.severity) && item.confidence > duplicate.confidence);
      if (better) kept[kept.indexOf(duplicate)] = item;
    }
    return { ...row, generated: kept };
  });
}

const rows = buildRows();
const variants = {
  baseline: (item) => true,
  dedupe: null,
  "confidence>=0.5": (item) => item.confidence >= 0.5,
  "exclude P3": (item) => item.severity !== "P3",
  "exclude 可测试性": (item) => item.category !== "可测试性",
  "exclude test paths + 可测试性": (item) =>
    !TEST_PATH.test(norm(item.path)) && item.category !== "可测试性",
  "defect categories only": (item) => !NON_DEFECT_CATEGORIES.has(item.category),
  "exclude test paths": (item) => !TEST_PATH.test(norm(item.path)),
  "dedupe + confidence>=0.5": null,
  "dedupe + defect categories": null,
  "dedupe + confidence + categories": null,
};

const results = {};
for (const [name, keep] of Object.entries(variants)) {
  let base = rows;
  if (name.includes("dedupe")) base = dedupe(rows);
  let predicate = keep;
  if (predicate === null) {
    predicate = (item) => true;
    if (name.includes("confidence>=0.5")) {
      const prev = predicate;
      predicate = (item) => prev(item) && item.confidence >= 0.5;
    }
    if (name.includes("defect categories")) {
      const prev = predicate;
      predicate = (item) => prev(item) && !NON_DEFECT_CATEGORIES.has(item.category);
    }
  }
  results[name] = simulate(base, predicate);
}

const lines = [];
lines.push("# 当前默认 91 条：candidate 精度过滤模拟（零模型）");
lines.push("");
lines.push("| 形态 | findings | 命中 | 覆盖 GT | P | R | B | ΔB vs baseline |");
lines.push("|---|---:|---:|---:|---:|---:|---:|---:|");
const base = results.baseline;
for (const [name, value] of Object.entries(results)) {
  lines.push(
    `| ${name} | ${value.findings} | ${value.matched} | ${value.covered}/${value.gt} | ${pct(value.matched, value.findings)} | ${pct(value.covered, value.gt)} | **${pct(value.b, 1)}** | ${((value.b - base.b) * 100).toFixed(1)}pp |`,
  );
}
lines.push("");
lines.push("说明：过滤只重算 findings 与 covered GT；covered GT 取 `matched_gt_indices` 并集。");
fs.writeFileSync(OUT, JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2), "utf8");
fs.writeFileSync(OUT.replace(/\.json$/, ".md"), lines.join("\n") + "\n", "utf8");
console.log(lines.join("\n"));
