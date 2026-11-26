#!/usr/bin/env node
/**
 * 合并 Stage 4 分块 judge 的 metrics 成一个完整 round。
 * 用法：node merge_judge_chunks.mjs --round 1
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = "D:/Project/ReviewAgent-pi";
const CHUNK_DIR = path.join(
  ROOT,
  "bench/experiments/exp-multifile-recall-M03-stage4-semantic-perfile-20261125/judge-chunks",
);
const RESULTS_DIR =
  "D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile34/reviewpi/exp-multifile-recall-M03-stage4-20261125";

const args = process.argv.slice(2);
const roundIndex = args.indexOf("--round");
const round = roundIndex >= 0 ? Number(args[roundIndex + 1]) : 1;
if (!Number.isInteger(round) || round < 1) throw new Error("--round must be a positive integer");

const manifest = JSON.parse(fs.readFileSync(path.join(CHUNK_DIR, "manifest.json"), "utf8"));
const expectedIds = new Set(manifest.chunks.flatMap((chunk) => chunk.ids));
const byId = new Map();
const totals = {
  total_duration_seconds: 0,
  total_input_tokens: 0,
  total_output_tokens: 0,
  total_tokens: 0,
};

for (const chunk of manifest.chunks) {
  const file = path.join(CHUNK_DIR, "metrics", `chunk-${chunk.chunk}-r${round}.json`);
  if (!fs.existsSync(file)) throw new Error(`missing chunk metrics: ${file}`);
  const metrics = JSON.parse(fs.readFileSync(file, "utf8"));
  const summary = metrics.summary ?? {};
  for (const key of Object.keys(totals)) totals[key] += Number(summary[key] ?? 0);
  for (const row of metrics.eval_res ?? []) {
    if (byId.has(row.instance_id)) throw new Error(`duplicate instance ${row.instance_id}`);
    byId.set(row.instance_id, row);
  }
}

const missing = [...expectedIds].filter((id) => !byId.has(id));
if (missing.length > 0) throw new Error(`missing instances: ${missing.join(", ")}`);
const evalRes = [...byId.values()].sort((a, b) => a.instance_id.localeCompare(b.instance_id));

let expectedNotes = 0;
let matchedFileSemantic = 0;
let generatedNotes = 0;
let matchedGenerated = 0;
for (const row of evalRes) {
  const comments = row.comments ?? [];
  const generated = row.generated_comments ?? [];
  expectedNotes += comments.filter((comment) => comment.note).length;
  matchedFileSemantic += comments.filter((comment) => comment.note && comment.file_semantic_match).length;
  generatedNotes += generated.length;
  matchedGenerated += generated.filter((comment) => comment.hit_new_gt).length;
}
const precision = generatedNotes ? matchedGenerated / generatedNotes : 0;
const recall = expectedNotes ? matchedFileSemantic / expectedNotes : 0;
const balanced = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
const summary = {
  total_instances: evalRes.length,
  candidate_instances: evalRes.length,
  evaluated_instances: evalRes.length,
  missing_instances: 0,
  expected_notes: expectedNotes,
  generated_notes: generatedNotes,
  total_duration_seconds: totals.total_duration_seconds,
  avg_duration_seconds: totals.total_duration_seconds / evalRes.length,
  total_input_tokens: totals.total_input_tokens,
  total_output_tokens: totals.total_output_tokens,
  total_tokens: totals.total_tokens,
  avg_input_tokens: totals.total_input_tokens / evalRes.length,
  avg_output_tokens: totals.total_output_tokens / evalRes.length,
  matched_generated_notes: matchedGenerated,
  matched_file_semantic_notes: matchedFileSemantic,
  file_semantic_match_rate: Number(precision.toFixed(3)),
  file_semantic_recall_rate: Number(recall.toFixed(3)),
  balanced_score: Number(balanced.toFixed(3)),
};

const output = path.join(RESULTS_DIR, `metrics_claude_20261125_chunkmerge_round_${round}.json`);
fs.writeFileSync(
  output,
  JSON.stringify({ summary, eval_rounds: 1, eval_res: evalRes, merged_from_chunks: manifest.chunks.length }, null, 2) + "\n",
  "utf8",
);
console.log(
  JSON.stringify(
    {
      output,
      instances: evalRes.length,
      precision: summary.file_semantic_match_rate,
      recall: summary.file_semantic_recall_rate,
      balanced: summary.balanced_score,
      generated: generatedNotes,
      covered: matchedFileSemantic,
    },
    null,
    2,
  ),
);
