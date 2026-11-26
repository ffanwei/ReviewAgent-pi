#!/usr/bin/env node
/**
 * 为 Stage 4 分块 judge 准备数据：
 * - 复用 Stage 3 的 9 个 34 条分块数据集；
 * - 每个块建独立 work 目录，只放该块 4 条 review 结果 JSON，
 *   这样 9 个 judge 进程可并行且不会争抢同一个 metrics 文件名。
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = "D:/Project/ReviewAgent-pi";
const STAGE3 = path.join(
  ROOT,
  "bench/experiments/exp-multifile-recall-M03-stage3-files4-20261124/judge-chunks",
);
const OUT = path.join(
  ROOT,
  "bench/experiments/exp-multifile-recall-M03-stage4-semantic-perfile-20261125/judge-chunks",
);
const RESULTS =
  "D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile34/reviewpi/exp-multifile-recall-M03-stage4-20261125";

const source = JSON.parse(fs.readFileSync(path.join(STAGE3, "manifest.json"), "utf8"));
fs.mkdirSync(path.join(OUT, "datasets"), { recursive: true });
fs.mkdirSync(path.join(OUT, "metrics"), { recursive: true });
fs.mkdirSync(path.join(OUT, "work"), { recursive: true });

const chunks = [];
for (const chunk of source.chunks) {
  const dataset = path.join(OUT, "datasets", `chunk-${chunk.chunk}.jsonl`);
  fs.copyFileSync(path.join(STAGE3, "datasets", `chunk-${chunk.chunk}.jsonl`), dataset);
  const work = path.join(OUT, "work", `chunk-${chunk.chunk}`, "results");
  fs.mkdirSync(work, { recursive: true });
  for (const id of chunk.ids) {
    const from = path.join(RESULTS, `${id}.json`);
    if (!fs.existsSync(from)) throw new Error(`missing review result: ${from}`);
    fs.copyFileSync(from, path.join(work, `${id}.json`));
  }
  chunks.push({ ...chunk, dataset, work });
}

fs.writeFileSync(
  path.join(OUT, "manifest.json"),
  JSON.stringify({ generatedAt: new Date().toISOString(), chunks }, null, 2) + "\n",
  "utf8",
);
console.log(`prepared ${chunks.length} chunks under ${OUT}`);
