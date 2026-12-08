import { expect, test } from "vitest";

import { DEFAULT_LIMITS } from "../shared/config-limits.js";
import { planReviewShards } from "./review-run.js";

function filesDiff(fileCount: number): string {
  return Array.from({ length: fileCount }, (_, file) =>
    [
      `diff --git a/src/f${String(file)}.ts b/src/f${String(file)}.ts`,
      `--- a/src/f${String(file)}.ts`,
      `+++ b/src/f${String(file)}.ts`,
      "@@ -0,0 +1,1 @@",
      `+const value${String(file)} = ${String(file)};`,
    ].join("\n"),
  ).join("\n");
}

const split = {
  ...DEFAULT_LIMITS.split,
  enabled: true,
  maxShardChars: 1_000_000,
  maxFilesPerShard: 5,
  maxFilesPerShardLite: 10,
  maxShards: 10,
  maxShardsWarn: 8,
  contextSummaryChars: 1_000,
  concurrency: 1,
};

test("lite 分片使用 maxFilesPerShardLite：12 文件从 3 片降到 2 片", () => {
  const normal = planReviewShards(filesDiff(12), split, undefined, false);
  const lite = planReviewShards(filesDiff(12), split, undefined, true);

  expect(normal?.map((shard) => shard.files.length)).toEqual([5, 5, 2]);
  expect(lite?.map((shard) => shard.files.length)).toEqual([10, 2]);
});

test("lite 片大小未超上限时回落到单遍", () => {
  expect(planReviewShards(filesDiff(10), split, undefined, true)).toBeNull();
  expect(planReviewShards(filesDiff(11), split, undefined, true)).not.toBeNull();
  expect(planReviewShards(filesDiff(6), split, undefined, false)).not.toBeNull();
});

test("maxFilesPerShardLite=0 时跟随 maxFilesPerShard", () => {
  const follow = { ...split, maxFilesPerShardLite: 0 };
  expect(planReviewShards(filesDiff(12), follow, undefined, true)?.map((shard) => shard.files.length)).toEqual([
    5, 5, 2,
  ]);
});

test("缺省 maxFilesPerShardLite=10：11 文件 lite 分 10+1（ADR-0146）", () => {
  expect(DEFAULT_LIMITS.split.maxFilesPerShardLite).toBe(10);
  expect(
    planReviewShards(filesDiff(11), DEFAULT_LIMITS.split, undefined, true)?.map(
      (shard) => shard.files.length,
    ),
  ).toEqual([10, 1]);
});
