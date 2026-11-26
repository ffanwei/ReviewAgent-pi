#!/usr/bin/env node
/**
 * 零模型：当前默认 91 条上模拟“finding 必须锚定在新增行附近”。
 *
 * 用各实例的 base..head `git diff --unified=0` 取新增行集合；只重算 P/R/B，
 * 不调用模型。用于判断 candidate 精度是否应通过“收窄到 changed lines”实现。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const DIR =
  "D:/Project/bench/aacr-bench/evaluation/results/iterF91/reviewpi/m01-default-c5-20261123";
const MET = path.join(DIR, "metrics_claude_20261123_222812.json");
const REPO_ROOT = "D:/Project/bench/aacr-bench/evaluation/repo";
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const norm = (p) => (p || "").replaceAll("\\", "/").replace(/^\.\//, "");
const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : "—");

function addedLines(repoPath, base, head) {
  const out = execFileSync(
    "git",
    ["-c", "core.longpaths=true", "diff", "--unified=0", base, head],
    { cwd: repoPath, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  const map = new Map();
  let file = null;
  for (const line of out.split(/\r?\n/)) {
    const diff = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
    if (diff) {
      file = diff[2];
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!hunk || !file) continue;
    const start = Number(hunk[1]);
    const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
    if (count <= 0) continue;
    const list = map.get(file) ?? [];
    list.push([start, start + count - 1]);
    map.set(file, list);
  }
  return map;
}

function distanceToRanges(ranges, line) {
  if (!ranges || ranges.length === 0) return Infinity;
  let best = Infinity;
  for (const [start, end] of ranges) {
    const d = line < start ? start - line : line > end ? line - end : 0;
    if (d < best) best = d;
  }
  return best;
}

const metrics = readJson(MET);
const rows = [];
for (const row of metrics.eval_res ?? []) {
  const result = readJson(path.join(DIR, `${row.instance_id}.json`));
  const repoPath = path.join(REPO_ROOT, result.repo.replace("/", "__"));
  const lines = addedLines(repoPath, result.base_commit, result.head_commit);
  const generated = (row.generated_comments ?? []).map((item) => {
    const ranges = lines.get(norm(item.path)) ?? [];
    const line = Number(item.from_line ?? 0);
    return { ...item, distance: distanceToRanges(ranges, line) };
  });
  rows.push({ generated, gt: (row.comments ?? []).filter((c) => c.note).length });
}

function sim(keep) {
  let gen = 0;
  let mat = 0;
  let gt = 0;
  let cov = 0;
  for (const row of rows) {
    const kept = row.generated.filter(keep);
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

const all = rows.flatMap((row) => row.generated);
const dist = {};
for (const item of all) {
  const key =
    item.distance === 0
      ? "0（新增行）"
      : item.distance <= 2
        ? "1–2"
        : item.distance <= 5
          ? "3–5"
          : item.distance <= 10
            ? "6–10"
            : item.distance <= 20
              ? "11–20"
              : ">20 / 不在 diff";
  dist[key] ??= { findings: 0, matched: 0 };
  dist[key].findings += 1;
  if (item.hit_new_gt) dist[key].matched += 1;
}

const variants = {
  baseline: () => sim(() => true),
  "新增行 only": () => sim((x) => x.distance === 0),
  "新增行 ±2": () => sim((x) => x.distance <= 2),
  "新增行 ±5": () => sim((x) => x.distance <= 5),
  "新增行 ±10": () => sim((x) => x.distance <= 10),
};
const base = variants.baseline();

const lines = [];
lines.push("# 当前默认 91 条：finding 到新增行距离与 scope 模拟（零模型）");
lines.push("");
lines.push("| 距离 | findings | 命中 | 命中率 |");
lines.push("|---|---:|---:|---:|");
for (const [name, value] of Object.entries(dist)) {
  lines.push(`| ${name} | ${value.findings} | ${value.matched} | ${pct(value.matched, value.findings)} |`);
}
lines.push("");
lines.push("| 形态 | findings | 命中 | 覆盖 GT | P | R | B | ΔB |");
lines.push("|---|---:|---:|---:|---:|---:|---:|---:|");
for (const [name, run] of Object.entries(variants)) {
  const v = run();
  lines.push(
    `| ${name} | ${v.gen} | ${v.mat} | ${v.cov}/${v.gt} | ${pct(v.mat, v.gen)} | ${pct(v.cov, v.gt)} | **${pct(v.b, 1)}** | ${((v.b - base.b) * 100).toFixed(1)}pp |`,
  );
}
const file = path.join(
  "D:/Project/ReviewAgent-pi/bench/experiments/exp-multifile-recall-M04-stage2-20261126",
  "added-line-scope-sim.md",
);
fs.writeFileSync(file, lines.join("\n") + "\n", "utf8");
fs.writeFileSync(file.replace(/\.md$/, ".json"), JSON.stringify({ dist, variants }, null, 2), "utf8");
console.log(lines.join("\n"));
