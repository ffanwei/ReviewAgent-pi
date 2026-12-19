import { expect, test } from "vitest";

import { DEFAULT_LIMITS, type Limits } from "../shared/config-limits.js";
import { buildSpikeRuntime, computeSpikeToolBudget } from "./runtime.js";

test("computeSpikeToolBudget：8 次/文件，5 文件封顶 40，尝试预算 +10", () => {
  expect(computeSpikeToolBudget(1, 8, 40)).toEqual({ maxToolCalls: 8, maxToolAttempts: 18 });
  expect(computeSpikeToolBudget(3, 8, 40)).toEqual({ maxToolCalls: 24, maxToolAttempts: 34 });
  expect(computeSpikeToolBudget(5, 8, 40)).toEqual({ maxToolCalls: 40, maxToolAttempts: 50 });
  expect(computeSpikeToolBudget(8, 8, 40)).toEqual({ maxToolCalls: 40, maxToolAttempts: 50 });
});

test("computeSpikeToolBudget：组上限可低于文件数乘积", () => {
  expect(computeSpikeToolBudget(5, 8, 30)).toEqual({ maxToolCalls: 30, maxToolAttempts: 40 });
});

test("buildSpikeRuntime：工具预算进入运行时", () => {
  const runtime = buildSpikeRuntime(
    1,
    false,
    undefined,
    computeSpikeToolBudget(5, 8, 40),
  );
  expect(runtime.maxToolCalls).toBe(40);
  expect(runtime.maxToolAttempts).toBe(50);
});

test("buildSpikeRuntime：用户配置的 genericReview 覆盖内置缺省", () => {
  const genericReview = {
    suppress: { severities: [], categories: [] },
  } as const;
  const runtime = buildSpikeRuntime(
    1,
    false,
    undefined,
    computeSpikeToolBudget(5, 8, 40),
    genericReview,
  );
  expect(runtime.limits.genericReview).toEqual(genericReview);
});

test("buildSpikeRuntime：请求级首次 + 3 次重试、流重放 4 次，单请求 90s", () => {
  const runtime = buildSpikeRuntime(1, false, undefined, computeSpikeToolBudget(5, 8, 40));
  expect(runtime.limits.retry.reviewTurnAttempts).toBe(4);
  expect(runtime.limits.retry.streamAttempts).toBe(4);
  expect(runtime.limits.retry.streamReplayBudgetMs).toBe(180_000);
  expect(runtime.limits.timeouts.reviewTurnMs).toBe(90_000);
});

test("buildSpikeRuntime：reviewPriority.repo 生效值进入运行时", () => {
  const recall: Limits = {
    ...DEFAULT_LIMITS,
    promptMode: "recall",
    loop: { ...DEFAULT_LIMITS.loop, phase5Sweep: true },
    evidence: { ...DEFAULT_LIMITS.evidence, mode: "warn" },
    coverage: {
      repair: { ...DEFAULT_LIMITS.coverage.repair, enabled: true, maxRequests: 12 },
    },
    retrieval: { ...DEFAULT_LIMITS.retrieval, diffOnly: false },
  };
  const runtime = buildSpikeRuntime(
    2,
    false,
    undefined,
    computeSpikeToolBudget(5, 8, 40),
    undefined,
    recall,
  );
  expect(runtime.limits.promptMode).toBe("recall");
  expect(runtime.limits.loop.phase5Sweep).toBe(true);
  expect(runtime.limits.loop.maxRounds).toBe(2);
  expect(runtime.limits.coverage.repair.enabled).toBe(true);
  expect(runtime.limits.retrieval.diffOnly).toBe(false);
  // 全仓结构约束不随目标变化。
  expect(runtime.limits.findingScope.enabled).toBe(false);
  expect(runtime.limits.split.enabled).toBe(false);
  expect(runtime.limits.boundary.maxFiles).toBeNull();
});

test("buildSpikeRuntime：precision 目标 = 证据 drop + 补漏关；diffOnly 不随预设开", () => {
  const precision: Limits = {
    ...DEFAULT_LIMITS,
    promptMode: "default",
    loop: { ...DEFAULT_LIMITS.loop, maxRounds: 1 },
    evidence: { ...DEFAULT_LIMITS.evidence, mode: "drop" },
    coverage: { repair: { ...DEFAULT_LIMITS.coverage.repair, enabled: false } },
  };
  const runtime = buildSpikeRuntime(
    1,
    false,
    undefined,
    computeSpikeToolBudget(5, 8, 40),
    undefined,
    precision,
  );
  expect(runtime.limits.retrieval.diffOnly).toBe(false);
  expect(runtime.limits.evidence.mode).toBe("drop");
  expect(runtime.limits.coverage.repair.enabled).toBe(false);
});

test("buildSpikeRuntime：显式 diffOnly 仍可进入全仓运行时", () => {
  const diffOnly: Limits = {
    ...DEFAULT_LIMITS,
    retrieval: { ...DEFAULT_LIMITS.retrieval, diffOnly: true },
  };
  const runtime = buildSpikeRuntime(
    1,
    false,
    undefined,
    computeSpikeToolBudget(5, 8, 40),
    undefined,
    diffOnly,
  );
  expect(runtime.limits.retrieval.diffOnly).toBe(true);
});
