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
    suppress: { rules: [] },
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

test("buildSpikeRuntime：A2 慢阶段超时与重试缺省", () => {
  const runtime = buildSpikeRuntime(1, false, undefined, DEFAULT_LIMITS.toolBudget);
  expect(runtime.limits.retry.reviewTurnAttempts).toBe(2);
  expect(runtime.limits.retry.streamAttempts).toBe(2);
  expect(runtime.limits.retry.streamReplayBudgetMs).toBe(1_800_000);
  expect(runtime.limits.timeouts.reviewTurnMs).toBe(90_000);
  expect(runtime.limits.timeouts.reviewTurnIdleMs).toBe(180_000);
  expect(runtime.limits.timeouts.oneShotMs).toBe(660_000);
  expect(runtime.limits.retrieval.maxReadCharsPerRun).toBe(120_000);
  expect(runtime.phaseTimeouts).toEqual({
    fastTurnMs: 90_000,
    fastIdleMs: 180_000,
    slowTurnMs: 660_000,
    slowIdleMs: 660_000,
    slowFromPhase: 4,
  });
});

test("buildSpikeRuntime：repoScan 自定义超时覆盖 A2 缺省", () => {
  const runtime = buildSpikeRuntime(
    1,
    false,
    undefined,
    DEFAULT_LIMITS.toolBudget,
    undefined,
    {
      reviewTurnMs: 120_000,
      reviewTurnIdleMs: 150_000,
      slowPhaseTurnMs: 720_000,
      slowPhaseIdleMs: 700_000,
      slowFromPhase: 5,
      oneShotMs: 800_000,
    },
    {
      streamReplayBudgetMs: 2_000_000,
      reviewTurnAttempts: 3,
      streamAttempts: 2,
    },
    60_000,
  );
  expect(runtime.limits.timeouts.reviewTurnMs).toBe(120_000);
  expect(runtime.limits.timeouts.reviewTurnIdleMs).toBe(150_000);
  expect(runtime.limits.timeouts.oneShotMs).toBe(800_000);
  expect(runtime.limits.retrieval.maxReadCharsPerRun).toBe(60_000);
  expect(runtime.limits.retry.reviewTurnAttempts).toBe(3);
  expect(runtime.phaseTimeouts).toEqual({
    fastTurnMs: 120_000,
    fastIdleMs: 150_000,
    slowTurnMs: 720_000,
    slowIdleMs: 700_000,
    slowFromPhase: 5,
  });
});

test("buildSpikeRuntime：用户配置的 sessionAffinity 覆盖内置缺省（ST-01）", () => {
  // 缺席 = 内置缺省（repo 开 / mr 关）
  const defaulted = buildSpikeRuntime(1, false, undefined, DEFAULT_LIMITS.toolBudget);
  expect(defaulted.limits.sessionAffinity).toEqual({ mr: false, repo: true });

  // 用户显式关闭 repo 维 → 运行时必须跟随（repo 路径唯一入口）
  const off = buildSpikeRuntime(
    1,
    false,
    undefined,
    DEFAULT_LIMITS.toolBudget,
    undefined,
    undefined,
    undefined,
    undefined,
    { mr: false, repo: false },
  );
  expect(off.limits.sessionAffinity).toEqual({ mr: false, repo: false });
});
