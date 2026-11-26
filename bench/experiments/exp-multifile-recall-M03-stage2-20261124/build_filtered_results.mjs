#!/usr/bin/env node
/**
 * 把 group-only 的 34 条 review_output 按候选去重规则过滤，生成可重新 judge 的结果目录。
 *
 * 规则来自 filter-sweep：
 *   - window2sev：同文件 ±2 行内保留一条，优先高 severity、再高 confidence；
 *   - line：同文件同一行保留一条，优先高 confidence、再高 severity。
 *
 * 只改 `review_output` 与 `findings_count`；audit_path 等保持不变。
 */
import fs from "node:fs";
import path from "node:path";

const RUN_DIR =
  "D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile34/reviewpi/exp-multifile-recall-M03-stage2-20261124";
const BASE_OUT =
  "D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile34/reviewpi";
const severityRank = (s) => ({ P0: 4, P1: 3, P2: 2, P3: 1 })[s] ?? 0;

const ARMS = [
  { name: "exp-multifile-recall-M03-stage2-filt-window2sev-20261124", mode: "window2sev" },
  { name: "exp-multifile-recall-M03-stage2-filt-line-20261124", mode: "line" },
];

function keepIndexes(items, mode) {
  const ordered = [...items].sort((a, b) => {
    if (mode === "window2sev") {
      return (
        severityRank(b.severity) - severityRank(a.severity) ||
        b.confidence - a.confidence ||
        a.index - b.index
      );
    }
    return (
      b.confidence - a.confidence ||
      severityRank(b.severity) - severityRank(a.severity) ||
      a.index - b.index
    );
  });
  const kept = [];
  const keys = new Set();
  for (const item of ordered) {
    let duplicate = false;
    if (mode === "line") {
      const key = `${item.path}\u0000${item.line}`;
      duplicate = keys.has(key);
      if (!duplicate) keys.add(key);
    } else if (mode === "window2sev") {
      duplicate = kept.some(
        (other) => other.path === item.path && Math.abs(other.line - item.line) <= 2,
      );
    } else {
      throw new Error(`unknown mode ${mode}`);
    }
    if (!duplicate) kept.push(item);
  }
  return new Set(kept.map((item) => item.index));
}

const manifest = [];
for (const arm of ARMS) {
  const outDir = path.join(BASE_OUT, arm.name);
  fs.mkdirSync(outDir, { recursive: true });
  let totalBefore = 0;
  let totalAfter = 0;
  let instances = 0;
  for (const name of fs.readdirSync(RUN_DIR)) {
    if (!name.endsWith(".json") || name.startsWith("metrics_")) continue;
    const result = JSON.parse(fs.readFileSync(path.join(RUN_DIR, name), "utf8"));
    if (!result.audit_path) continue;
    const audit = JSON.parse(fs.readFileSync(result.audit_path, "utf8"));
    const output = result.review_output ?? [];
    const findings = audit.findings ?? [];
    if (output.length !== findings.length) {
      throw new Error(`alignment mismatch ${name}`);
    }
    const items = output.map((item, index) => ({
      index,
      path: item.file,
      line: item.line,
      severity: item.severity,
      confidence: Number(item.confidence ?? 0),
    }));
    const kept = keepIndexes(items, arm.mode);
    const filtered = output.filter((_, index) => kept.has(index));
    const next = { ...result, review_output: filtered, findings_count: filtered.length };
    fs.writeFileSync(path.join(outDir, name), JSON.stringify(next, null, 2) + "\n", "utf8");
    totalBefore += output.length;
    totalAfter += filtered.length;
    instances += 1;
  }
  manifest.push({ arm: arm.mode, runId: arm.name, dir: outDir, instances, totalBefore, totalAfter });
  console.log(`${arm.mode}: ${instances} instances, findings ${totalBefore} -> ${totalAfter}`);
}

fs.writeFileSync(
  path.join(BASE_OUT, "exp-multifile-recall-M03-stage2-filtered-manifest.json"),
  JSON.stringify({ generatedAt: new Date().toISOString(), manifest }, null, 2) + "\n",
  "utf8",
);
