import { expect, test } from "vitest";

import { DEFAULT_LIMITS } from "../shared/config-limits.js";
import { buildSpikeRuntime } from "./runtime.js";

test("buildSpikeRuntime：工具预算取配置 limits.toolBudget（repo 唯一入口）", () => {
  const toolBudget = {
    ...DEFAULT_LIMITS.toolBudget,
    repo: { base: 4, perFile: 4, minCalls: 8, maxCalls: 20 },
  };
  const runtime = buildSpikeRuntime(1, false, undefined, toolBudget);
  expect(runtime.limits.toolBudget).toEqual(toolBudget);
  expect(runtime.maxToolCalls).toBeUndefined();
  expect(runtime.maxToolAttempts).toBeUndefined();
});

test("buildSpikeRuntime：用户配置的 genericReview 覆盖内置缺省", () => {
  const genericReview = {
    suppress: { severities: [], categories: [] },
  } as const;
  const runtime = buildSpikeRuntime(
    1,
    false,
    undefined,
    DEFAULT_LIMITS.toolBudget,
    genericReview,
  );
  expect(runtime.limits.genericReview).toEqual(genericReview);
});

test("buildSpikeRuntime：请求级首次 + 3 次重试、流重放 4 次，单请求 90s", () => {
  const runtime = buildSpikeRuntime(1, false, undefined, DEFAULT_LIMITS.toolBudget);
  expect(runtime.limits.retry.reviewTurnAttempts).toBe(4);
  expect(runtime.limits.retry.streamAttempts).toBe(4);
  expect(runtime.limits.retry.streamReplayBudgetMs).toBe(180_000);
  expect(runtime.limits.timeouts.reviewTurnMs).toBe(90_000);
});
