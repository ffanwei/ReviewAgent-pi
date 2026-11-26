#!/usr/bin/env node
/**
 * M-06 Stage 0：not-reached 可分离性诊断（M-01 91 条）（零模型）。
 *
 * 只取 Stage 4 34 条 coverage 账本里 status=not-reached 的 hunk；标签是该 hunk
 * 是否含 GT。特征只用第一遍结束后可获得的信息：hunk 大小/增删行/文本、文件
 * 路径/类型/位置、同文件是否已有 candidate、通用风险关键词。
 *
 * 评估：单特征 AUC、top-K GT recall/precision、简单 logistic 的
 * leave-one-instance-out top-K。top 30% 覆盖 >50% not-reached GT 才进 Stage 1。
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = "D:/Project/ReviewAgent-pi";
const RUN_DIR =
  "D:/Project/bench/aacr-bench/evaluation/results/iterF91/reviewpi/m01-default-c5-20261123";
const METRICS = path.join(RUN_DIR, "metrics_claude_20261123_222812.json");
const REPO_ROOT = "D:/Project/bench/aacr-bench/evaluation/repo";
const OUT_DIR = path.join(ROOT, "bench/experiments/exp-multifile-recall-M06-stage0-20261126");

const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));
const norm = (p) => (p || "").replaceAll("\\", "/").replace(/^\.\//, "");
const pct = (n, d) => (d ? `${((n / d) * 100).toFixed(1)}%` : "—");

function parseDiff(diff) {
  const files = [];
  let file = null;
  let hunk = null;
  for (const line of diff.split(/\r?\n/)) {
    const fileMatch = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
    if (fileMatch) {
      file = { path: fileMatch[2], hunks: [] };
      files.push(file);
      hunk = null;
      continue;
    }
    const hunkMatch = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(line);
    if (hunkMatch && file) {
      hunk = {
        oldStart: Number(hunkMatch[1]),
        oldCount: hunkMatch[2] === undefined ? 1 : Number(hunkMatch[2]),
        newStart: Number(hunkMatch[3]),
        newCount: hunkMatch[4] === undefined ? 1 : Number(hunkMatch[4]),
        header: hunkMatch[5] ?? "",
        text: "",
        added: 0,
        deleted: 0,
        context: 0,
      };
      file.hunks.push(hunk);
      continue;
    }
    if (hunk) {
      hunk.text += `${line}\n`;
      if (line.startsWith("+") && !line.startsWith("+++")) hunk.added += 1;
      else if (line.startsWith("-") && !line.startsWith("---")) hunk.deleted += 1;
      else if (line.startsWith(" ")) hunk.context += 1;
    }
  }
  return files;
}

function diffFor(result) {
  const repoPath = path.join(REPO_ROOT, result.repo.replace("/", "__"));
  const diff = execFileSync(
    "git",
    ["-c", "core.longpaths=true", "diff", "--unified=3", result.base_commit, result.head_commit],
    { cwd: repoPath, encoding: "utf8", maxBuffer: 128 * 1024 * 1024 },
  );
  return parseDiff(diff);
}

function rangeOf(hunk, side) {
  const range = side === "left" ? hunk.old : hunk.new;
  const fallback = side === "left" ? hunk.new : hunk.old;
  const chosen = range ?? fallback;
  if (!chosen) return null;
  const start = Number(chosen.start);
  const count = Number(chosen.count);
  return Number.isFinite(start) && Number.isFinite(count)
    ? [start, start + Math.max(count, 1) - 1]
    : null;
}

function hunkAt(files, file, from, to, side) {
  const entry = files.find((candidate) => norm(candidate.file) === norm(file));
  if (!entry) return null;
  let best = null;
  let bestOverlap = 0;
  for (const hunk of entry.hunks ?? []) {
    const range = rangeOf(hunk, side);
    if (!range) continue;
    const overlap = Math.max(0, Math.min(range[1], to) - Math.max(range[0], from));
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      best = hunk;
    }
  }
  if (best !== null) return best;
  let nearest = null;
  let nearestDistance = Infinity;
  for (const hunk of entry.hunks ?? []) {
    const range = rangeOf(hunk, side);
    if (!range) continue;
    const distance = from < range[0] ? range[0] - from : from > range[1] ? from - range[1] : 0;
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearest = hunk;
    }
  }
  return nearest;
}

function commentRange(comment) {
  const from = Number(comment.from_line ?? comment.start_line ?? comment.line ?? 0);
  const to = Math.max(from, Number(comment.to_line ?? comment.end_line ?? from));
  return [from, to];
}

function keyword(text, re) {
  return re.test(text) ? 1 : 0;
}

const FEATURES = [
  "logChanged",
  "logTextChars",
  "logFileHunks",
  "fileIndexFrac",
  "hunkIndexFrac",
  "candidateInFile",
  "isTest",
  "isDoc",
  "isConfig",
  "security",
  "error",
  "nullish",
  "resource",
  "concurrency",
  "boundary",
  "serialization",
];

function featuresOf(hunk, fileEntry, fileIndex, fileCount, hunkIndex, hunkCount) {
  const text = `${hunk?.header ?? ""}\n${hunk?.text ?? ""}`;
  const filePath = norm(fileEntry.file).toLowerCase();
  const changed = (hunk?.added ?? 0) + (hunk?.deleted ?? 0);
  const fileChanged = (fileEntry.hunks ?? []).reduce(
    (sum, entry) => sum + (entry.new?.count ?? 0) + (entry.old?.count ?? 0),
    0,
  );
  return {
    logChanged: Math.log1p(changed),
    logTextChars: Math.log1p(text.length),
    logFileHunks: Math.log1p(fileEntry.hunks?.length ?? 0),
    fileIndexFrac: fileCount > 1 ? fileIndex / (fileCount - 1) : 0,
    hunkIndexFrac: hunkCount > 1 ? hunkIndex / (hunkCount - 1) : 0,
    candidateInFile: (fileEntry.hunks ?? []).some((entry) => entry.status === "candidate") ? 1 : 0,
    isTest: /(^|\/)(__tests__|tests?|specs?)\/|\.(test|spec)\.[^/]+$/.test(filePath) ? 1 : 0,
    isDoc: /\.(md|mdx|rst|txt)$/.test(filePath) || /(^|\/)docs?\//.test(filePath) ? 1 : 0,
    isConfig: /(^|\/)(config|configs|conf)\/|\.(json|ya?ml|toml|ini|properties)$/.test(filePath) ? 1 : 0,
    security: keyword(text, /auth|token|password|secret|permission|sanitize|escape|sql|exec|eval|deserialize|csrf|xss|socket|http/i),
    error: keyword(text, /catch|except|error|panic|throw|fail|return null|return nil|err\b/i),
    nullish: keyword(text, /null|nil\b|optional|undefined|none\b/i),
    resource: keyword(text, /close|release|free\b|unlock|dispose|defer|cleanup/i),
    concurrency: keyword(text, /lock|mutex|async|await|thread|goroutine|atomic|concurrent/i),
    boundary: keyword(text, /len\(|length|size\b|index|offset|range\b|slice|count\b|limit/i),
    serialization: keyword(text, /json|proto|serializ|deserializ|parse|encode|decode/i),
  };
}

const metrics = readJson(METRICS);
const ids = (metrics.eval_res ?? []).map((row) => row.instance_id);
const bucketSource = readJson(
  path.join(ROOT, "bench/experiments/2026-11-23-m01/all-91-buckets.json"),
).fileCount;
const bucketById = new Map(
  Object.entries(bucketSource).map(([id, files]) => [
    id,
    files <= 5 ? "1-5" : files <= 10 ? "6-10" : files <= 20 ? "11-20" : "21+",
  ]),
);
const rows = new Map((metrics.eval_res ?? []).map((row) => [row.instance_id, row]));

const samples = [];
for (const id of ids) {
  const result = readJson(path.join(RUN_DIR, `${id}.json`));
  const audit = readJson(result.audit_path);
  const coverageFiles = audit.coverage?.files ?? [];
  const diffFiles = diffFor(result);
  const diffByPath = new Map(diffFiles.map((file) => [norm(file.path), file]));
  const gtCounts = new Map();

  for (const comment of rows.get(id)?.comments ?? []) {
    if (!comment.note) continue;
    const [from, to] = commentRange(comment);
    const hunk = hunkAt(coverageFiles, comment.path, from, to, comment.side === "left" ? "left" : "right");
    if (!hunk) continue;
    const key = `${norm(comment.path)}#${String(hunk.index)}`;
    gtCounts.set(key, (gtCounts.get(key) ?? 0) + 1);
  }

  coverageFiles.forEach((fileEntry, fileIndex) => {
    const diffFile = diffByPath.get(norm(fileEntry.file));
    fileEntry.hunks?.forEach((hunk, hunkIndex) => {
      if (hunk.status !== "not-reached") return;
      const key = `${norm(fileEntry.file)}#${String(hunk.index)}`;
      const diffHunk =
        diffFile?.hunks.find(
          (candidate) =>
            candidate.newStart === (hunk.new?.start ?? -1) &&
            candidate.newCount === (hunk.new?.count ?? -1),
        ) ??
        diffFile?.hunks.find(
          (candidate) =>
            candidate.oldStart === (hunk.old?.start ?? -1) &&
            candidate.oldCount === (hunk.old?.count ?? -1),
        ) ??
        diffFile?.hunks[hunkIndex] ??
        null;
      samples.push({
        id,
        bucket: bucketById.get(id),
        file: norm(fileEntry.file),
        hunk: hunk.index,
        gt: gtCounts.get(key) ?? 0,
        hasGt: (gtCounts.get(key) ?? 0) > 0 ? 1 : 0,
        features: featuresOf(
          diffHunk,
          fileEntry,
          fileIndex,
          coverageFiles.length,
          hunkIndex,
          fileEntry.hunks?.length ?? 0,
        ),
      });
    });
  });
}

function auc(pairs) {
  const positives = pairs.filter((pair) => pair.label === 1);
  const negatives = pairs.filter((pair) => pair.label === 0);
  if (positives.length === 0 || negatives.length === 0) return 0.5;
  let score = 0;
  for (const positive of positives) {
    for (const negative of negatives) {
      if (positive.value > negative.value) score += 1;
      else if (positive.value === negative.value) score += 0.5;
    }
  }
  return score / (positives.length * negatives.length);
}

function topK(samples, scoreOf, fraction) {
  const ordered = [...samples].sort((a, b) => scoreOf(b) - scoreOf(a));
  const k = Math.max(1, Math.ceil(samples.length * fraction));
  const selected = ordered.slice(0, k);
  const totalGt = samples.reduce((sum, sample) => sum + sample.gt, 0);
  const selectedGt = selected.reduce((sum, sample) => sum + sample.gt, 0);
  const positiveHunks = samples.filter((sample) => sample.hasGt).length;
  const selectedPositive = selected.filter((sample) => sample.hasGt).length;
  return {
    k,
    recall: totalGt ? selectedGt / totalGt : 0,
    precision: k ? selectedPositive / k : 0,
    positiveRecall: positiveHunks ? selectedPositive / positiveHunks : 0,
    selectedGt,
    totalGt,
  };
}

function topKPerInstance(samples, scoreOf, fraction) {
  const groups = new Map();
  for (const sample of samples) {
    const list = groups.get(sample.id) ?? [];
    list.push(sample);
    groups.set(sample.id, list);
  }
  let selected = 0;
  let selectedGt = 0;
  let totalGt = 0;
  let selectedPositive = 0;
  let totalPositive = 0;
  for (const list of groups.values()) {
    const ordered = [...list].sort((a, b) => scoreOf(b) - scoreOf(a));
    const k = Math.max(1, Math.ceil(list.length * fraction));
    const picked = ordered.slice(0, k);
    selected += picked.length;
    selectedGt += picked.reduce((sum, sample) => sum + sample.gt, 0);
    selectedPositive += picked.filter((sample) => sample.hasGt).length;
    totalGt += list.reduce((sum, sample) => sum + sample.gt, 0);
    totalPositive += list.filter((sample) => sample.hasGt).length;
  }
  return {
    selected,
    recall: totalGt ? selectedGt / totalGt : 0,
    precision: selected ? selectedPositive / selected : 0,
    positiveRecall: totalPositive ? selectedPositive / totalPositive : 0,
    selectedGt,
    totalGt,
  };
}

function topKPerInstanceByBucket(samples, scoreOf, fraction) {
  const groups = new Map();
  for (const sample of samples) {
    const list = groups.get(sample.id) ?? [];
    list.push(sample);
    groups.set(sample.id, list);
  }
  const buckets = new Map();
  for (const list of groups.values()) {
    const ordered = [...list].sort((a, b) => scoreOf(b) - scoreOf(a));
    const k = Math.max(1, Math.ceil(list.length * fraction));
    const picked = new Set(ordered.slice(0, k));
    for (const sample of list) {
      const entry = buckets.get(sample.bucket) ?? {
        hunks: 0,
        positiveHunks: 0,
        gt: 0,
        selected: 0,
        selectedGt: 0,
        selectedPositive: 0,
      };
      entry.hunks += 1;
      entry.positiveHunks += sample.hasGt;
      entry.gt += sample.gt;
      if (picked.has(sample)) {
        entry.selected += 1;
        entry.selectedGt += sample.gt;
        entry.selectedPositive += sample.hasGt;
      }
      buckets.set(sample.bucket, entry);
    }
  }
  return buckets;
}

function standardize(samples, features) {
  const means = {};
  const stds = {};
  for (const feature of features) {
    const values = samples.map((sample) => sample.features[feature]);
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    const variance = values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length;
    means[feature] = mean;
    stds[feature] = Math.sqrt(variance) || 1;
  }
  return { means, stds };
}

function vector(sample, features, stats) {
  return features.map((feature) => (sample.features[feature] - stats.means[feature]) / stats.stds[feature]);
}

function sigmoid(x) {
  return 1 / (1 + Math.exp(-x));
}

function trainLogistic(samples, features, iterations = 600, lr = 0.15, l2 = 0.01) {
  const stats = standardize(samples, features);
  const weights = new Array(features.length).fill(0);
  let bias = 0;
  for (let iter = 0; iter < iterations; iter += 1) {
    const grad = new Array(features.length).fill(0);
    let gradBias = 0;
    for (const sample of samples) {
      const x = vector(sample, features, stats);
      const pred = sigmoid(x.reduce((sum, value, index) => sum + value * weights[index], bias));
      const error = pred - sample.hasGt;
      for (let index = 0; index < x.length; index += 1) grad[index] += error * x[index];
      gradBias += error;
    }
    for (let index = 0; index < weights.length; index += 1) {
      weights[index] -= lr * (grad[index] / samples.length + l2 * weights[index]);
    }
    bias -= lr * (gradBias / samples.length);
  }
  return (sample) => {
    const x = vector(sample, features, stats);
    return x.reduce((sum, value, index) => sum + value * weights[index], bias);
  };
}

const lines = [];
lines.push("# M-06 Stage 0：not-reached 可分离性诊断（M-01 91 条）");
lines.push("");
lines.push(`- 数据：M-01 91 条 / 588 GT；run \`${RUN_DIR}\``);
lines.push(`- not-reached hunk：${samples.length} 个；含 GT：${samples.filter((sample) => sample.hasGt).length} 个；GT 总数：${samples.reduce((sum, sample) => sum + sample.gt, 0)}`);
lines.push("- 特征只用第一遍结束后可获得的信息；GT 只作标签。");
lines.push("");
lines.push("## 单特征 AUC / top-K");
lines.push("");
lines.push("| 特征 | AUC | top10% GT recall | top20% | top30% | top30% precision |");
lines.push("|---|---:|---:|---:|---:|---:|");
const featureResults = [];
for (const feature of FEATURES) {
  const pairs = samples.map((sample) => ({ label: sample.hasGt, value: sample.features[feature] }));
  const value = auc(pairs);
  const direction = value >= 0.5 ? 1 : -1;
  const score = (sample) => direction * sample.features[feature];
  const t10 = topK(samples, score, 0.1);
  const t20 = topK(samples, score, 0.2);
  const t30 = topK(samples, score, 0.3);
  featureResults.push({ feature, auc: value, direction, t10, t20, t30 });
  lines.push(
    `| ${feature} | ${value.toFixed(3)} | ${pct(t10.recall, 1)} | ${pct(t20.recall, 1)} | ${pct(t30.recall, 1)} | ${pct(t30.precision, 1)} |`,
  );
}
lines.push("");
lines.push("## 组合分（leave-one-instance-out）");
lines.push("");
lines.push("| 形态 | AUC | top10% GT recall | top20% | top30% | top30% precision |");
lines.push("|---|---:|---:|---:|---:|---:|");
const looPred = new Map();
for (const id of ids) {
  const train = samples.filter((sample) => sample.id !== id);
  const test = samples.filter((sample) => sample.id === id);
  if (test.length === 0 || train.length === 0) continue;
  const model = trainLogistic(train, FEATURES);
  for (const sample of test) looPred.set(sample, model(sample));
}
const looAuc = auc(samples.map((sample) => ({ label: sample.hasGt, value: looPred.get(sample) ?? 0 })));
const loo10 = topK(samples, (sample) => looPred.get(sample) ?? 0, 0.1);
const loo20 = topK(samples, (sample) => looPred.get(sample) ?? 0, 0.2);
const loo30 = topK(samples, (sample) => looPred.get(sample) ?? 0, 0.3);
lines.push(
  `| logistic LOO | ${looAuc.toFixed(3)} | ${pct(loo10.recall, 1)} | ${pct(loo20.recall, 1)} | ${pct(loo30.recall, 1)} | ${pct(loo30.precision, 1)} |`,
);
lines.push("");
lines.push("## 按实例 top-K（实际部署形态）");
lines.push("");
lines.push("| 形态 | top10% GT recall | top20% | top30% | top30% precision |");
lines.push("|---|---:|---:|---:|---:|");
const looP10 = topKPerInstance(samples, (sample) => looPred.get(sample) ?? 0, 0.1);
const looP20 = topKPerInstance(samples, (sample) => looPred.get(sample) ?? 0, 0.2);
const looP30 = topKPerInstance(samples, (sample) => looPred.get(sample) ?? 0, 0.3);
lines.push(
  `| logistic LOO / 每实例 | ${pct(looP10.recall, 1)} | ${pct(looP20.recall, 1)} | ${pct(looP30.recall, 1)} | ${pct(looP30.precision, 1)} |`,
);
for (const feature of ["logChanged", "logFileHunks", "security"]) {
  const direction = featureResults.find((entry) => entry.feature === feature)?.direction ?? 1;
  const score = (sample) => direction * sample.features[feature];
  const t = topKPerInstance(samples, score, 0.3);
  lines.push(`| ${feature} / 每实例 | — | — | ${pct(t.recall, 1)} | ${pct(t.precision, 1)} |`);
}
lines.push("");
lines.push("## 按实例 top30% 的分档（logistic LOO）");
lines.push("");
lines.push("| 档位 | not-reached hunk | 含 GT hunk | GT | 选中 hunk | 选中 GT | GT recall | precision |");
lines.push("|---|---:|---:|---:|---:|---:|---:|---:|");
const bucketBreakdown = topKPerInstanceByBucket(
  samples,
  (sample) => looPred.get(sample) ?? 0,
  0.3,
);
for (const bucket of ["1-5", "6-10", "11-20", "21+"]) {
  const entry = bucketBreakdown.get(bucket);
  if (!entry) continue;
  lines.push(
    `| ${bucket} | ${entry.hunks} | ${entry.positiveHunks} | ${entry.gt} | ${entry.selected} | ${entry.selectedGt} | ${pct(entry.selectedGt, entry.gt)} | ${pct(entry.selectedPositive, entry.selected)} |`,
  );
}
lines.push("");
lines.push("## 随机基线");
lines.push("");
lines.push(`- top10%：GT recall ${pct(0.1, 1)}；top20%：${pct(0.2, 1)}；top30%：${pct(0.3, 1)}（随机选中比例）。`);
lines.push("");
lines.push("## 判定");
lines.push("");
const pass = looP30.recall > 0.5;
lines.push(
  pass
    ? "- **通过**：每实例 LOO top30% 覆盖 >50% not-reached GT，值得做 Stage 1 top-K 二次检视。"
    : "- **不通过**：每实例 LOO top30% 未覆盖 50% not-reached GT；排序没有足够信号，不做 Stage 1。",
);
lines.push("");
lines.push("## 特征说明");
lines.push("");
lines.push("- `logChanged`：hunk 增删行数；`logTextChars`：hunk 文本长度；`logFileHunks`：同文件 hunk 数。");
lines.push("- `fileIndexFrac` / `hunkIndexFrac`：在 diff/文件中的相对位置。");
lines.push("- `candidateInFile`：同文件是否已有 candidate。");
lines.push("- `isTest` / `isDoc` / `isConfig`：路径类型。");
lines.push("- 其余为通用风险关键词命中（安全/错误/空值/资源/并发/边界/序列化），不使用 GT 类别。");

fs.mkdirSync(OUT_DIR, { recursive: true });
const report = {
  generatedAt: new Date().toISOString(),
  metrics: METRICS,
  runDir: RUN_DIR,
  totals: {
    notReachedHunks: samples.length,
    positiveHunks: samples.filter((sample) => sample.hasGt).length,
    gtTotal: samples.reduce((sum, sample) => sum + sample.gt, 0),
  },
  featureResults,
  loo: { auc: looAuc, t10: loo10, t20: loo20, t30: loo30, perInstance: { t10: looP10, t20: looP20, t30: looP30 } },
  bucketBreakdown: Object.fromEntries(bucketBreakdown),
  pass,
  samples,
};
fs.writeFileSync(path.join(OUT_DIR, "not-reached-diagnostic-m01.json"), JSON.stringify(report, null, 2), "utf8");
fs.writeFileSync(path.join(OUT_DIR, "not-reached-diagnostic-m01.md"), lines.join("\n") + "\n", "utf8");
process.stdout.write(lines.join("\n") + "\n");
