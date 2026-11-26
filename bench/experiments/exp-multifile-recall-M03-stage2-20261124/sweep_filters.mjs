#!/usr/bin/env node
/**
 * M-03 Stage 2 离线 precision 扫描（零模型）。
 *
 * 输入：34 条 group-only 结果 + 审计 + judge round1/round2。
 * judge 的每条 generated comment 都带 `matched_gt_indices`，且每条判定相互独立，
 * 因此对任意过滤子集可以精确重算：
 *   - precision 分子：按原顺序重放，仍有“新命中”的意见数
 *   - recall：所有保留意见命中的 GT 下标并集 / GT 总数
 *
 * 过滤维度：confidence 阈值、evidence grounded、候选去重、in-diff、severity。
 * 输出：filter-sweep.{json,md}；按 round1 B 排序，并给出 round2 复核列。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { groundFindingEvidence } from "../../../packages/review-pi/dist/gate/evidence-grounding.js";

const ROOT = "D:/Project/ReviewAgent-pi";
const RUN_DIR =
  "D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile34/reviewpi/exp-multifile-recall-M03-stage2-20261124";
const REPO_ROOT = "D:/Project/bench/aacr-bench/evaluation/repo";
const OUT_DIR = path.join(ROOT, "bench/experiments/exp-multifile-recall-M03-stage2-20261124");
const ROUND_FILES = [
  "metrics_claude_20261124_152659_round_1.json",
  "metrics_claude_20261124_160034_round_2.json",
];
const MIN_MATCH_CHARS = 30;
const OFF = { precision: 0.461, recall: 0.215, balanced: 0.293 };

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const pct = (n) => `${(n * 100).toFixed(1)}%`;
const severityRank = (s) => ({ P1: 3, P2: 2, P3: 1 })[s] ?? 0;

const headCache = new Map();
function readHeadFile(repo, commit, file) {
  const key = `${repo}\u0000${commit}\u0000${file}`;
  if (headCache.has(key)) return headCache.get(key);
  let text = null;
  try {
    text = execFileSync(
      "git",
      ["-c", "core.longpaths=true", "-C", path.join(REPO_ROOT, repo.split("/").join("__")), "show", `${commit}:${file}`],
      { encoding: "utf8", errors: "replace", timeout: 30_000, maxBuffer: 8 * 1024 * 1024 },
    );
  } catch {
    text = null;
  }
  headCache.set(key, text);
  return text;
}

function inDiffRanges(audit) {
  const ranges = new Map();
  for (const entry of audit.coverage?.files ?? []) {
    const list = ranges.get(entry.file) ?? [];
    for (const hunk of entry.hunks ?? []) {
      for (const side of ["new", "old"]) {
        const start = hunk[side]?.start;
        const count = hunk[side]?.count;
        if (typeof start === "number" && typeof count === "number" && count > 0) {
          list.push([start, start + count - 1]);
        }
      }
    }
    ranges.set(entry.file, list);
  }
  return ranges;
}
const isInDiff = (ranges, file, line) =>
  (ranges.get(file) ?? []).some(([start, end]) => line >= start && line <= end);

const bigramCache = new Map();
function bigrams(text) {
  if (bigramCache.has(text)) return bigramCache.get(text);
  const clean = String(text).toLowerCase().replace(/\s+/g, "");
  const set = new Set();
  for (let i = 0; i + 1 < clean.length; i += 1) set.add(clean.slice(i, i + 2));
  bigramCache.set(text, set);
  return set;
}
function jaccard(a, b) {
  const x = bigrams(a);
  const y = bigrams(b);
  let inter = 0;
  for (const item of x) if (y.has(item)) inter += 1;
  const union = x.size + y.size - inter;
  return union ? inter / union : 0;
}

/** 每实例的生成意见元数据，下标与 review_output / generated_comments / audit.findings 对齐。 */
function loadInstance(id, metricsRow) {
  const result = readJson(path.join(RUN_DIR, `${id}.json`));
  const audit = readJson(result.audit_path);
  const out = result.review_output ?? [];
  const findings = audit.findings ?? [];
  const gens = metricsRow.generated_comments ?? [];
  if (out.length !== findings.length || out.length !== gens.length) {
    throw new Error(`alignment length mismatch ${id}: ${out.length}/${findings.length}/${gens.length}`);
  }
  const ranges = inDiffRanges(audit);
  const meta = gens.map((gen, index) => {
    const item = out[index];
    const finding = findings[index];
    if (item.file !== gen.path || item.line !== gen.from_line || item.file !== finding.file) {
      throw new Error(`alignment mismatch ${id}#${index}`);
    }
    const headText = readHeadFile(result.repo, result.head_commit, finding.file);
    const grounded = groundFindingEvidence(finding, headText, MIN_MATCH_CHARS);
    return {
      index,
      path: gen.path,
      line: gen.from_line,
      confidence: Number(item.confidence ?? finding.confidence ?? 0),
      severity: item.severity ?? finding.severity ?? "P3",
      rule: item.rule ?? finding.rule ?? "",
      title: item.summary ?? finding.title ?? "",
      note: gen.note ?? "",
      matched: gen.matched_gt_indices ?? [],
      grounded: grounded.status,
      inDiff: isInDiff(ranges, gen.path, gen.from_line),
    };
  });
  return { id, meta, gens, gtCount: (metricsRow.comments ?? []).length };
}

function applyDedupe(meta, arm) {
  const mode = arm.dedupe;
  if (!mode || mode === "none") return new Set(meta.map((m) => m.index));
  const byConfidence = (a, b) =>
    b.confidence - a.confidence ||
    severityRank(b.severity) - severityRank(a.severity) ||
    a.index - b.index;
  const bySeverity = (a, b) =>
    severityRank(b.severity) - severityRank(a.severity) ||
    b.confidence - a.confidence ||
    a.index - b.index;
  const ordered = [...meta].sort(arm.dedupeScore === "severity" ? bySeverity : byConfidence);
  const kept = [];
  const keys = new Set();
  for (const item of ordered) {
    let duplicate = false;
    if (mode === "line") {
      const key = `${item.path}\u0000${item.line}`;
      duplicate = keys.has(key);
      if (!duplicate) keys.add(key);
    } else if (mode.startsWith("window")) {
      const match = /^window(\d+)(sev|rule)?$/.exec(mode);
      if (!match) throw new Error(`unknown dedupe mode ${mode}`);
      const window = Number(match[1]);
      const ruleOnly = match[2] === "rule";
      duplicate = kept.some(
        (other) =>
          other.path === item.path &&
          Math.abs(other.line - item.line) <= window &&
          (!ruleOnly || other.rule === item.rule),
      );
    } else if (mode === "text") {
      duplicate = kept.some(
        (other) =>
          other.path === item.path &&
          Math.abs(other.line - item.line) <= 5 &&
          jaccard(other.note, item.note) >= 0.7,
      );
    } else {
      throw new Error(`unknown dedupe mode ${mode}`);
    }
    if (!duplicate) kept.push(item);
  }
  return new Set(kept.map((m) => m.index));
}

function applyArm(instance, arm) {
  let kept = applyDedupe(instance.meta, arm);
  const ids = [];
  for (const item of instance.meta) {
    if (!kept.has(item.index)) continue;
    if (arm.minConfidence != null && item.confidence < arm.minConfidence) continue;
    if (arm.grounded && item.grounded !== "grounded") continue;
    if (arm.notUnverifiable && item.grounded === "unverifiable") continue;
    if (arm.inDiff && !item.inDiff) continue;
    if (arm.maxSeverity && severityRank(item.severity) < severityRank(arm.maxSeverity)) continue;
    ids.push(item.index);
  }
  return ids;
}

/** 按 judge 的口径重放：precision 分子只数“仍有新命中”的意见；recall 取命中 GT 并集。 */
function simulate(instance, keptIds, seed) {
  const covered = new Set();
  let generated = 0;
  let matched = 0;
  for (const index of [...keptIds].sort((a, b) => a - b)) {
    const gen = instance.gens[index];
    generated += 1;
    const hits = gen.matched_gt_indices ?? gen.matched ?? [];
    let isNew = false;
    for (const gt of hits) {
      if (!covered.has(gt)) {
        isNew = true;
        covered.add(gt);
      }
    }
    if (isNew) matched += 1;
  }
  seed.gt += instance.gtCount;
  seed.covered += covered.size;
  seed.generated += generated;
  seed.matched += matched;
  return { generated, matched, covered: covered.size };
}

function totals(rows) {
  const acc = { gt: 0, covered: 0, generated: 0, matched: 0 };
  for (const row of rows) {
    acc.gt += row.gt;
    acc.covered += row.covered;
    acc.generated += row.generated;
    acc.matched += row.matched;
  }
  const precision = acc.generated ? acc.matched / acc.generated : 0;
  const recall = acc.gt ? acc.covered / acc.gt : 0;
  const balanced = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  return { ...acc, precision, recall, balanced };
}

const rounds = ROUND_FILES.map((name) => readJson(path.join(RUN_DIR, name)));
// 审计只加载一次；round2 复用同一份 metadata，只替换 judge 标签。
const instanceCache = new Map();
function getInstances(round) {
  const byId = new Map((round.eval_res ?? []).map((row) => [row.instance_id, row]));
  const list = [];
  for (const [id, row] of byId) {
    if (!instanceCache.has(id)) instanceCache.set(id, loadInstance(id, row));
    const base = instanceCache.get(id);
    // round2 的 generated_comments 与 round1 是同一份 review_output，只是 matched 标签不同。
    list.push({ ...base, gens: row.generated_comments ?? [], gtCount: (row.comments ?? []).length });
  }
  return list;
}

const ARMS = [];
function add(name, arm) {
  ARMS.push({ name, ...arm });
}
add("baseline", {});
add("conf>=0.4", { minConfidence: 0.4 });
add("conf>=0.5", { minConfidence: 0.5 });
add("conf>=0.6", { minConfidence: 0.6 });
add("conf>=0.7", { minConfidence: 0.7 });
add("grounded", { grounded: true });
add("not-unverifiable", { notUnverifiable: true });
for (const t of [0.4, 0.5, 0.6]) add(`grounded+conf>=${t}`, { grounded: true, minConfidence: t });
for (const d of ["line", "window1", "window2", "window3", "window5", "text"]) {
  add(`dedupe:${d}`, { dedupe: d });
  for (const t of [0.5, 0.6]) add(`dedupe:${d}+conf>=${t}`, { dedupe: d, minConfidence: t });
}
for (const d of ["window2sev", "window3sev", "window2rule"]) {
  add(`dedupe:${d}`, { dedupe: d });
  for (const t of [0.5, 0.6]) add(`dedupe:${d}+conf>=${t}`, { dedupe: d, minConfidence: t });
}
add("dedupe:window2+sevScore", { dedupe: "window2", dedupeScore: "severity" });
add("dedupe:window2+sevScore+conf>=0.5", {
  dedupe: "window2",
  dedupeScore: "severity",
  minConfidence: 0.5,
});
add("in-diff", { inDiff: true });
add("in-diff+conf>=0.5", { inDiff: true, minConfidence: 0.5 });
add("in-diff+dedupe:line+conf>=0.5", { inDiff: true, dedupe: "line", minConfidence: 0.5 });
add("P1P2", { maxSeverity: "P2" });
add("grounded+dedupe:line+conf>=0.5", { grounded: true, dedupe: "line", minConfidence: 0.5 });
add("grounded+dedupe:window2+conf>=0.5", { grounded: true, dedupe: "window2", minConfidence: 0.5 });

const sweeps = ARMS.map((arm) => {
  const perRound = rounds.map((round, roundIndex) => {
    const instances = getInstances(round);
    const rows = instances.map((instance) => {
      const kept = applyArm(instance, arm);
      const sim = { gt: 0, covered: 0, generated: 0, matched: 0 };
      simulate(instance, kept, sim);
      return { ...sim, kept };
    });
    return { total: totals(rows), rows };
  });
  return { arm, round1: perRound[0].total, round2: perRound[1].total };
});

sweeps.sort((a, b) => b.round1.balanced - a.round1.balanced);

const lines = [];
lines.push("# M-03 Stage 2 · 离线 precision 扫描（零模型）");
lines.push("");
lines.push("> 用 judge round1/round2 的 `matched_gt_indices` 精确重放过滤后的 P/R/B。");
lines.push("> 不是新 judge 结果；最终候选仍需过滤后重评确认。");
lines.push("");
lines.push(`- 对照 off 3 轮平均：P ${pct(OFF.precision)} / R ${pct(OFF.recall)} / B ${pct(OFF.balanced)}`);
lines.push(`- 未过滤 group-only：round1 P 26.9 / R 30.9 / B 28.8；round2 P 26.3 / R 30.3 / B 28.2`);
lines.push("");
lines.push("## 扫描结果（按 round1 B 降序）");
lines.push("");
lines.push("| 过滤 | R1 P | R1 R | R1 B | R2 B | 生成 | 命中 | 覆盖 GT | ΔB vs off | 保留 recall≥26% |");
lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|:---:|");
for (const entry of sweeps) {
  const a = entry.round1;
  const b = entry.round2;
  const delta = a.balanced - OFF.balanced;
  lines.push(
    `| ${entry.arm.name} | ${pct(a.precision)} | ${pct(a.recall)} | **${pct(a.balanced)}** | ${pct(b.balanced)} | ${a.generated} | ${a.matched} | ${a.covered} | ${delta >= 0 ? "+" : ""}${(delta * 100).toFixed(1)}pp | ${a.recall >= 0.26 ? "✓" : "—"} |`,
  );
}
lines.push("");
lines.push("## 过滤前分布");
lines.push("");
const allMeta = [...instanceCache.values()].flatMap((instance) => instance.meta);
const countBy = (fn) => {
  const map = new Map();
  for (const item of allMeta) map.set(fn(item), (map.get(fn(item)) ?? 0) + 1);
  return [...map.entries()].sort((a, b) => b[1] - a[1]);
};
lines.push(`- 意见总数：${allMeta.length}`);
lines.push(`- grounded：${JSON.stringify(countBy((m) => m.grounded))}`);
lines.push(`- confidence 分桶：${JSON.stringify(countBy((m) => Math.floor(m.confidence * 10) / 10))}`);
lines.push(`- severity：${JSON.stringify(countBy((m) => m.severity))}`);
lines.push(`- in-diff：${JSON.stringify(countBy((m) => m.inDiff))}`);
const dupLine = allMeta.length - new Set(allMeta.map((m) => `${m.path}\u0000${m.line}`)).size;
lines.push(`- 同文件同行重复：${dupLine}`);
lines.push("");
lines.push("## 解读约束");
lines.push("");
lines.push("- 扫描只改变“保留哪些意见”，不改变每条意见的 judge 标签；同一轮内是精确的。");
lines.push("- round2 是独立 judge 采样，用来检查排序是否稳定，不用来挑参数。");
lines.push("- 过滤会降低 recall；`保留 recall≥26%` 表示仍比 off 高约 4.5pp。");
lines.push("- in-diff 依赖审计 hunk 范围，是产品可实现的证据门，不是 oracle。");

const report = {
  generatedAt: new Date().toISOString(),
  rounds: ROUND_FILES,
  off: OFF,
  distribution: {
    findings: allMeta.length,
    grounded: Object.fromEntries(countBy((m) => m.grounded)),
    confidenceBucket: Object.fromEntries(countBy((m) => Math.floor(m.confidence * 10) / 10)),
    severity: Object.fromEntries(countBy((m) => m.severity)),
    inDiff: Object.fromEntries(countBy((m) => m.inDiff)),
    duplicateLine: dupLine,
  },
  arms: sweeps.map((entry) => ({
    name: entry.arm.name,
    config: Object.fromEntries(Object.entries(entry.arm).filter(([key]) => key !== "name")),
    round1: entry.round1,
    round2: entry.round2,
    deltaB: entry.round1.balanced - OFF.balanced,
    recallFloor: entry.round1.recall >= 0.26,
  })),
};

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.writeFileSync(path.join(OUT_DIR, "filter-sweep.json"), JSON.stringify(report, null, 2), "utf8");
fs.writeFileSync(path.join(OUT_DIR, "filter-sweep.md"), lines.join("\n") + "\n", "utf8");
process.stdout.write(lines.join("\n") + "\n");
