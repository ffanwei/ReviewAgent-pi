import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, expect, test } from "vitest";

import { fakeFetch, type FakeReply } from "../provider/fake-fetch.js";
import { DEFAULT_REVIEW_RUNTIME, type ReviewRuntime } from "../shared/review-runtime.js";
import { goldenFixture } from "../testing/golden.js";
import { repoFixturePath } from "../testing/repos.js";
import { VUL4J_1_ISSUE } from "../testing/vul4j1-script.js";
import { MrDiffTooLargeError, NoReviewableFilesError } from "./mr-input.js";
import { runReview, runReviewOutcome, type ReviewRunInput } from "./review-run.js";

// 准入结果化（ADR-0083）：预期内跳过返回数据；旧 `runReview` 仍抛错（兼容适配器）。

const tempDirs: string[] = [];

function tempRunsRoot(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "review-admission-"));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const ZERO = { promptTokens: 0, completionTokens: 0, cacheReadTokens: 0 } as const;

/** 一轮零工具回复脚本：六相位各一文本回复（phase-5 空候选 / phase-6 complete） */
function sixPhaseNoToolCorpus(): FakeReply[] {
  return [
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: '{"candidates":[]}', usage: ZERO },
    { text: '{"verdicts":[],"complete":true}', usage: ZERO },
  ];
}

const FILTERED_DIFF = [
  "diff --git a/pnpm-lock.yaml b/pnpm-lock.yaml",
  "--- a/pnpm-lock.yaml",
  "+++ b/pnpm-lock.yaml",
  "@@ -1 +1 @@",
  "-lockfileVersion: 9.0",
  "+lockfileVersion: 9.1",
  "",
].join("\n");

function baseInput(overrides: Partial<ReviewRunInput> = {}): ReviewRunInput {
  return {
    caseId: "ADMISSION-1",
    repoPath: repoFixturePath("sample"),
    diff: goldenFixture("vul4j-1.diff"),
    issueDescription: VUL4J_1_ISSUE,
    apiKey: "offline-test",
    fetch: (async () => {
      throw new Error("fetch must not be called on admission");
    }) as unknown as ReviewRunInput["fetch"],
    runsRoot: tempRunsRoot(),
    rep: 1,
    ruleSkillLoader: async () => [],
    ...overrides,
  };
}

test("过滤后无可检视文件：返回 skipped 数据，不调模型", async () => {
  const outcome = await runReviewOutcome(baseInput({ diff: FILTERED_DIFF }));

  expect(outcome.kind).toBe("skipped");
  if (outcome.kind !== "skipped") {
    throw new Error("expected skipped");
  }
  expect(outcome.skip.reason).toBe("no-reviewable-files");
  expect(outcome.skip.message).toContain("过滤后没有可检视的文件");
  if (outcome.skip.reason === "no-reviewable-files") {
    expect(outcome.skip.droppedFiles).toBe(1);
    expect(outcome.skip.droppedChars).toBeGreaterThan(0);
  }
});

test("diff 超体积门：返回 skipped 数据，不调模型", async () => {
  const runtime: ReviewRuntime = {
    ...DEFAULT_REVIEW_RUNTIME,
    limits: {
      ...DEFAULT_REVIEW_RUNTIME.limits,
      coverage: { ...DEFAULT_REVIEW_RUNTIME.limits.coverage, repair: { ...DEFAULT_REVIEW_RUNTIME.limits.coverage.repair, enabled: false } },
      boundary: {
        ...DEFAULT_REVIEW_RUNTIME.limits.boundary,
        maxDiffChars: 10,
      },
    },
  };
  const outcome = await runReviewOutcome(baseInput({ runtime }));

  expect(outcome.kind).toBe("skipped");
  if (outcome.kind !== "skipped") {
    throw new Error("expected skipped");
  }
  expect(outcome.skip.reason).toBe("diff-too-large");
  if (outcome.skip.reason === "diff-too-large") {
    expect(outcome.skip.maxChars).toBe(10);
    expect(outcome.skip.diffLength).toBeGreaterThan(10);
  }
});

/** 构造 F-02 用例：多个文件块，每块都超过 maxShardChars */
function largeDiff(fileCount: number): string {
  const blocks: string[] = [];
  for (let file = 0; file < fileCount; file += 1) {
    const added = Array.from({ length: 80 }, (_, index) => `+const value${String(index)} = ${String(index)};`);
    blocks.push(
      [
        `diff --git a/src/file${String(file)}.ts b/src/file${String(file)}.ts`,
        `--- a/src/file${String(file)}.ts`,
        `+++ b/src/file${String(file)}.ts`,
        "@@ -1,1 +1,81 @@",
        "-const old = 0;",
        ...added,
      ].join("\n"),
    );
  }
  return blocks.join("\n");
}

test("F-02：split 开启时超 maxDiffChars 仍进入分片，不再整条跳过", async () => {
  const runtime: ReviewRuntime = {
    ...DEFAULT_REVIEW_RUNTIME,
    limits: {
      ...DEFAULT_REVIEW_RUNTIME.limits,
      coverage: { ...DEFAULT_REVIEW_RUNTIME.limits.coverage, repair: { ...DEFAULT_REVIEW_RUNTIME.limits.coverage.repair, enabled: false } },
      boundary: { ...DEFAULT_REVIEW_RUNTIME.limits.boundary, maxDiffChars: 10 },
      split: { ...DEFAULT_REVIEW_RUNTIME.limits.split, enabled: true, maxShardChars: 200, maxShards: 4, contextSummaryChars: 1_000, concurrency: 1 },
    },
  };
  const outcome = await runReviewOutcome(
    baseInput({
      diff: largeDiff(2),
      runtime,
      fetch: fakeFetch([...sixPhaseNoToolCorpus(), ...sixPhaseNoToolCorpus()]).fetch,
    }),
  );
  expect(outcome.kind).toBe("reviewed");
  if (outcome.kind !== "reviewed") {
    throw new Error("expected reviewed");
  }
  expect(outcome.result.record.shards?.length).toBeGreaterThanOrEqual(2);
});

test("F-02：片数超 maxShards 返回 skipped 数据，且在模型请求之前", async () => {
  const runtime: ReviewRuntime = {
    ...DEFAULT_REVIEW_RUNTIME,
    limits: {
      ...DEFAULT_REVIEW_RUNTIME.limits,
      coverage: { ...DEFAULT_REVIEW_RUNTIME.limits.coverage, repair: { ...DEFAULT_REVIEW_RUNTIME.limits.coverage.repair, enabled: false } },
      boundary: { ...DEFAULT_REVIEW_RUNTIME.limits.boundary, maxDiffChars: 10 },
      split: { ...DEFAULT_REVIEW_RUNTIME.limits.split, enabled: true, maxShardChars: 200, maxShards: 2, contextSummaryChars: 1_000, concurrency: 1 },
    },
  };
  const outcome = await runReviewOutcome(baseInput({ diff: largeDiff(3), runtime }));
  expect(outcome.kind).toBe("skipped");
  if (outcome.kind !== "skipped") {
    throw new Error("expected skipped");
  }
  expect(outcome.skip.reason).toBe("too-many-shards");
  if (outcome.skip.reason === "too-many-shards") {
    expect(outcome.skip.shards).toBe(3);
    expect(outcome.skip.maxShards).toBe(2);
  }
});

test("F-02：文件数超过 maxFilesPerShard 也触发分片（字符未超）", async () => {
  const runtime: ReviewRuntime = {
    ...DEFAULT_REVIEW_RUNTIME,
    limits: {
      ...DEFAULT_REVIEW_RUNTIME.limits,
      coverage: { ...DEFAULT_REVIEW_RUNTIME.limits.coverage, repair: { ...DEFAULT_REVIEW_RUNTIME.limits.coverage.repair, enabled: false } },
      split: {
        ...DEFAULT_REVIEW_RUNTIME.limits.split,
        enabled: true,
        maxShardChars: 1_000_000,
        maxFilesPerShard: 5,
        maxShards: 10,
        concurrency: 1,
      },
    },
  };
  const outcome = await runReviewOutcome(
    baseInput({
      diff: largeDiff(6),
      runtime,
      fetch: fakeFetch([...sixPhaseNoToolCorpus(), ...sixPhaseNoToolCorpus()]).fetch,
    }),
  );
  expect(outcome.kind).toBe("reviewed");
  if (outcome.kind !== "reviewed") {
    throw new Error("expected reviewed");
  }
  expect(outcome.result.record.shards).toHaveLength(2);
  expect(outcome.result.record.shards?.map((shard) => shard.files)).toEqual([5, 1]);
});

/** 构造 N 个文件、每文件 linesPerFile 行新增的 diff */
function filesDiff(fileCount: number, linesPerFile = 1): string {
  const blocks: string[] = [];
  for (let file = 0; file < fileCount; file += 1) {
    const added = Array.from(
      { length: linesPerFile },
      (_, index) => `+const value${String(index)} = ${String(index)};`,
    );
    blocks.push(
      [
        `diff --git a/src/f${String(file)}.ts b/src/f${String(file)}.ts`,
        `--- a/src/f${String(file)}.ts`,
        `+++ b/src/f${String(file)}.ts`,
        `@@ -0,0 +1,${String(linesPerFile)} @@`,
        ...added,
      ].join("\n"),
    );
  }
  return blocks.join("\n");
}

/** 构造纯删除 diff */
function deletedFilesDiff(fileCount: number): string {
  const blocks: string[] = [];
  for (let file = 0; file < fileCount; file += 1) {
    blocks.push(
      [
        `diff --git a/src/d${String(file)}.ts b/src/d${String(file)}.ts`,
        "deleted file mode 100644",
        `--- a/src/d${String(file)}.ts`,
        "+++ /dev/null",
        "@@ -1,1 +0,0 @@",
        "-const gone = 1;",
      ].join("\n"),
    );
  }
  return blocks.join("\n");
}

test("大 diff 跳过门：201 文件 → too-many-files，不调模型", async () => {
  const outcome = await runReviewOutcome(baseInput({ diff: filesDiff(201) }));
  expect(outcome.kind).toBe("skipped");
  if (outcome.kind !== "skipped") {
    throw new Error("expected skipped");
  }
  expect(outcome.skip.reason).toBe("too-many-files");
  if (outcome.skip.reason === "too-many-files") {
    expect(outcome.skip.maxFiles).toBe(200);
    expect(outcome.skip.metrics?.files).toBe(201);
  }
});

test("大 diff 跳过门：60010 变更行 → too-many-changed-lines，不调模型", async () => {
  const outcome = await runReviewOutcome(baseInput({ diff: filesDiff(10, 6001) }));
  expect(outcome.kind).toBe("skipped");
  if (outcome.kind !== "skipped") {
    throw new Error("expected skipped");
  }
  expect(outcome.skip.reason).toBe("too-many-changed-lines");
  if (outcome.skip.reason === "too-many-changed-lines") {
    expect(outcome.skip.maxChangedLines).toBe(60_000);
    expect(outcome.skip.metrics?.changedLines).toBe(60_010);
  }
});

test("纯删除：all-files-deleted，dispatchFiles = 0", async () => {
  const outcome = await runReviewOutcome(baseInput({ diff: deletedFilesDiff(3) }));
  expect(outcome.kind).toBe("skipped");
  if (outcome.kind !== "skipped") {
    throw new Error("expected skipped");
  }
  expect(outcome.skip.reason).toBe("all-files-deleted");
  if (outcome.skip.reason === "all-files-deleted") {
    expect(outcome.skip.metrics).toMatchObject({ files: 3, dispatchFiles: 0 });
  }
});

test("片数超硬上限：too-many-shards，不调模型", async () => {
  const runtime: ReviewRuntime = {
    ...DEFAULT_REVIEW_RUNTIME,
    limits: {
      ...DEFAULT_REVIEW_RUNTIME.limits,
      coverage: { ...DEFAULT_REVIEW_RUNTIME.limits.coverage, repair: { ...DEFAULT_REVIEW_RUNTIME.limits.coverage.repair, enabled: false } },
      split: {
        ...DEFAULT_REVIEW_RUNTIME.limits.split,
        enabled: true,
        maxShardChars: 1_000_000,
        maxFilesPerShard: 1,
        maxFilesPerShardLite: 1,
        maxShards: 30,
        maxShardsWarn: 12,
      },
    },
  };
  const outcome = await runReviewOutcome(baseInput({ diff: filesDiff(31), runtime }));
  expect(outcome.kind).toBe("skipped");
  if (outcome.kind !== "skipped") {
    throw new Error("expected skipped");
  }
  expect(outcome.skip.reason).toBe("too-many-shards");
  if (outcome.skip.reason === "too-many-shards") {
    expect(outcome.skip.shards).toBe(31);
    expect(outcome.skip.maxShards).toBe(30);
  }
});

test("旧入口 runReview：跳过仍抛原错误（兼容契约）", async () => {
  const noFiles = await runReview(baseInput({ diff: FILTERED_DIFF })).catch(
    (error: unknown) => error,
  );
  expect(noFiles).toBeInstanceOf(NoReviewableFilesError);
  expect((noFiles as NoReviewableFilesError).droppedFiles).toBe(1);

  const runtime: ReviewRuntime = {
    ...DEFAULT_REVIEW_RUNTIME,
    limits: {
      ...DEFAULT_REVIEW_RUNTIME.limits,
      coverage: { ...DEFAULT_REVIEW_RUNTIME.limits.coverage, repair: { ...DEFAULT_REVIEW_RUNTIME.limits.coverage.repair, enabled: false } },
      boundary: {
        ...DEFAULT_REVIEW_RUNTIME.limits.boundary,
        maxDiffChars: 10,
      },
    },
  };
  const tooLarge = await runReview(baseInput({ runtime })).catch((error: unknown) => error);
  expect(tooLarge).toBeInstanceOf(MrDiffTooLargeError);
  expect((tooLarge as MrDiffTooLargeError).maxChars).toBe(10);
});

test("正常路径：返回 reviewed 与 RunResult", async () => {
  const outcome = await runReviewOutcome(
    baseInput({ fetch: fakeFetch(sixPhaseNoToolCorpus()).fetch }),
  );

  expect(outcome.kind).toBe("reviewed");
  if (outcome.kind !== "reviewed") {
    throw new Error("expected reviewed");
  }
  expect(outcome.result.runId.length).toBeGreaterThan(0);
  expect(outcome.result.record.caseId).toBe("ADMISSION-1");
});

test("lite auto：21 文件 → 3 片（10/10/1），每片只跑 Phase 5/6，审计带触发原因", async () => {
  const shardFiles = [
    Array.from({ length: 10 }, (_, index) => `src/f${String(index)}.ts`),
    Array.from({ length: 10 }, (_, index) => `src/f${String(10 + index)}.ts`),
    ["src/f20.ts"],
  ];
  const replies: FakeReply[] = [];
  for (const files of shardFiles) {
    replies.push({
      text: JSON.stringify({
        candidates: [],
        explorationCoverage: files.map((file) => ({ file, status: "checked" })),
      }),
      usage: ZERO,
    });
    replies.push({ text: '{"verdicts":[],"complete":true}', usage: ZERO });
  }
  const runtime: ReviewRuntime = {
    ...DEFAULT_REVIEW_RUNTIME,
    limits: {
      ...DEFAULT_REVIEW_RUNTIME.limits,
      coverage: { ...DEFAULT_REVIEW_RUNTIME.limits.coverage, repair: { ...DEFAULT_REVIEW_RUNTIME.limits.coverage.repair, enabled: false } },
      split: {
        ...DEFAULT_REVIEW_RUNTIME.limits.split,
        enabled: true,
        maxShardChars: 1_000_000,
        maxFilesPerShard: 5,
        maxShards: 30,
        concurrency: 1,
      },
      lite: { mode: "auto", minFiles: 20, minChangedLines: 0, maxRounds: 1 },
    },
  };
  const runsRoot = tempRunsRoot();
  const outcome = await runReviewOutcome(
    baseInput({
      diff: filesDiff(21),
      runtime,
      fetch: fakeFetch(replies).fetch,
      runsRoot,
    }),
  );
  expect(outcome.kind).toBe("reviewed");
  if (outcome.kind !== "reviewed") {
    throw new Error("expected reviewed");
  }
  const shards = outcome.result.record.shards ?? [];
  expect(shards).toHaveLength(3);
  expect(shards.map((shard) => shard.files)).toEqual([10, 10, 1]);
  const firstAudit = JSON.parse(
    readFileSync(path.join(runsRoot, "audit", shards[0]?.auditFile as string), "utf8"),
  ) as {
    lite?: { enabled?: boolean; trigger?: string };
    phaseLog?: unknown[];
    explorationCoverage?: { missingFiles?: string[]; retried?: boolean };
  };
  expect(firstAudit.lite).toMatchObject({
    enabled: true,
    trigger: "dispatchFiles=21>20",
  });
  expect(firstAudit.phaseLog).toHaveLength(2);
  expect(firstAudit.explorationCoverage).toMatchObject({
    missingFiles: [],
    retried: false,
  });
});

/** R-31 时间预算：小尺度超时（相对 startedAt），让第二片落在停派线之后。 */
function timeBudgetRuntime(): ReviewRuntime {
  const runtime = {
    ...DEFAULT_REVIEW_RUNTIME,
    limits: {
      ...DEFAULT_REVIEW_RUNTIME.limits,
      coverage: { ...DEFAULT_REVIEW_RUNTIME.limits.coverage, repair: { ...DEFAULT_REVIEW_RUNTIME.limits.coverage.repair, enabled: false } },
      split: {
        ...DEFAULT_REVIEW_RUNTIME.limits.split,
        enabled: true,
        maxShardChars: 1_000_000,
        maxFilesPerShard: 5,
        maxShards: 30,
        concurrency: 1,
        shardEstimateMs: 500_000,
      },
      timeouts: {
        ...DEFAULT_REVIEW_RUNTIME.limits.timeouts,
        mrHardMs: 1_000_000,
        mrWrapUpMs: 100_000,
      },
    },
  } satisfies ReviewRuntime;
  return runtime;
}

test("R-31 部分完成：第一片完成、第二片未派发，保留结果并记覆盖缺口", async () => {
  const baseMs = Date.parse("2026-12-07T00:00:00.000Z");
  let advanced = false;
  const outcome = await runReviewOutcome(
    baseInput({
      diff: filesDiff(6),
      runtime: timeBudgetRuntime(),
      startedAt: new Date(baseMs),
      now: () => (advanced ? baseMs + 400_001 : baseMs),
      onProgress: (event) => {
        if (event.kind === "phase" && event.shard?.index === 1) {
          advanced = true;
        }
      },
      fetch: fakeFetch(sixPhaseNoToolCorpus()).fetch,
    }),
  );

  expect(outcome.kind).toBe("reviewed");
  if (outcome.kind !== "reviewed") {
    throw new Error("expected reviewed");
  }
  expect(outcome.result.record.shards).toHaveLength(1);
  expect(outcome.result.timeBudget).toMatchObject({
    completedShards: 1,
    totalShards: 2,
    notReachedShards: [2],
    abortedShards: [],
    notReachedFiles: ["src/f5.ts"],
  });
  const audit = JSON.parse(readFileSync(outcome.result.auditPath, "utf8")) as {
    shards?: { status: string }[];
  };
  expect(audit.shards?.map((shard) => shard.status)).toEqual([
    "ok",
    "not-reached",
  ]);
  expect(outcome.result.coverage?.counts.notReached).toBeGreaterThan(0);
});

test("R-31 零片完成：整次转 budget-exhausted 跳过，不产生虚假结论", async () => {
  const baseMs = Date.parse("2026-12-07T00:00:00.000Z");
  const outcome = await runReviewOutcome(
    baseInput({
      diff: filesDiff(6),
      runtime: timeBudgetRuntime(),
      startedAt: new Date(baseMs),
      now: () => baseMs + 1_000_000,
      fetch: fakeFetch(sixPhaseNoToolCorpus()).fetch,
    }),
  );

  expect(outcome.kind).toBe("skipped");
  if (outcome.kind !== "skipped") {
    throw new Error("expected skipped");
  }
  expect(outcome.skip.reason).toBe("budget-exhausted");
  if (outcome.skip.reason === "budget-exhausted") {
    expect(outcome.skip.files).toHaveLength(6);
    expect(outcome.skip.totalShards).toBe(2);
  }
});

test("MR 单遍硬截止：到点 abort 在飞请求并以硬截止错误收尾（ADR-0149）", async () => {
  const runtime: ReviewRuntime = {
    ...DEFAULT_REVIEW_RUNTIME,
    limits: {
      ...DEFAULT_REVIEW_RUNTIME.limits,
      coverage: { ...DEFAULT_REVIEW_RUNTIME.limits.coverage, repair: { ...DEFAULT_REVIEW_RUNTIME.limits.coverage.repair, enabled: false } },
      split: { ...DEFAULT_REVIEW_RUNTIME.limits.split, enabled: false },
      timeouts: {
        ...DEFAULT_REVIEW_RUNTIME.limits.timeouts,
        mrHardMs: 200,
        mrWrapUpMs: 100,
      },
    },
  };
  let sawAbort = false;
  const hangingFetch: ReviewRunInput["fetch"] = async (_input, init) => {
    return new Promise<Response>((_, reject) => {
      const signal = init?.signal;
      const onAbort = (): void => {
        sawAbort = true;
        reject(new Error("request aborted by MR hard deadline"));
      };
      if (signal?.aborted === true) {
        onAbort();
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  };

  const outcome = runReviewOutcome(
    baseInput({ runtime, fetch: hangingFetch }),
  );
  await expect(
    Promise.race([
      outcome,
      new Promise<never>((_, reject) => {
        setTimeout(() => reject(new Error("test timeout: no hard deadline")), 2_000);
      }),
    ]),
  ).rejects.toThrow(/MR hard deadline exceeded/);
  expect(sawAbort).toBe(true);
});

test("MR 单遍外层 race：底层不响应 abort 也在宽限后失败（ADR-0150）", async () => {
  const runtime: ReviewRuntime = {
    ...DEFAULT_REVIEW_RUNTIME,
    limits: {
      ...DEFAULT_REVIEW_RUNTIME.limits,
      coverage: { ...DEFAULT_REVIEW_RUNTIME.limits.coverage, repair: { ...DEFAULT_REVIEW_RUNTIME.limits.coverage.repair, enabled: false } },
      split: { ...DEFAULT_REVIEW_RUNTIME.limits.split, enabled: false },
      timeouts: {
        ...DEFAULT_REVIEW_RUNTIME.limits.timeouts,
        mrHardMs: 200,
        mrWrapUpMs: 100,
      },
    },
  };
  const startedAt = Date.now();
  // 刻意忽略 abort：模拟 provider / 内核不响应取消的病态形态。
  const neverSettles: ReviewRunInput["fetch"] = async () =>
    new Promise<Response>(() => undefined);

  await expect(
    runReviewOutcome(
      baseInput({
        runtime,
        fetch: neverSettles,
        deadlineAbortGraceMs: 50,
      }),
    ),
  ).rejects.toThrow(/MR hard deadline exceeded/);
  expect(Date.now() - startedAt).toBeLessThan(2_000);
});
