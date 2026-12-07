import { expect, test } from "vitest";

import { DEFAULT_LIMITS } from "../shared/config.js";
import { selectToolBudgetProfile } from "./review-pass.js";

const limits = DEFAULT_LIMITS.toolBudget;

test("PR lite：lite profile + mode=enforce + perFileCap", () => {
  expect(
    selectToolBudgetProfile({
      reviewMode: "diff",
      lite: true,
      sharded: true,
      limits,
    }),
  ).toEqual({
    profile: limits.lite,
    mode: "enforce",
    perFileCap: 6,
  });
});

test("PR full 分片：fullShard profile + modeFull=shadow + perFileCapFull", () => {
  expect(
    selectToolBudgetProfile({
      reviewMode: "diff",
      lite: false,
      sharded: true,
      limits,
    }),
  ).toEqual({
    profile: limits.fullShard,
    mode: "shadow",
    perFileCap: 10,
  });
});

test("PR full 单遍：沿用 singlePass 总上限 100，modeFull=shadow", () => {
  expect(
    selectToolBudgetProfile({
      reviewMode: "diff",
      lite: false,
      sharded: false,
      limits,
    }),
  ).toEqual({
    profile: { base: 0, perFile: 0, minCalls: 100, maxCalls: 100 },
    mode: "shadow",
    perFileCap: 10,
  });
});

test("PR 单遍尊重更低的 runtime.maxToolCalls", () => {
  expect(
    selectToolBudgetProfile({
      reviewMode: "diff",
      lite: false,
      sharded: false,
      maxToolCalls: 40,
      limits,
    }).profile.maxCalls,
  ).toBe(40);
});

test("repo：repo profile + modeRepo=enforce；runtime 上限只向下收窄", () => {
  expect(
    selectToolBudgetProfile({
      reviewMode: "repo",
      lite: false,
      sharded: false,
      limits,
    }),
  ).toEqual({
    profile: limits.repo,
    mode: "enforce",
    perFileCap: 6,
  });
  expect(
    selectToolBudgetProfile({
      reviewMode: "repo",
      lite: false,
      sharded: false,
      maxToolCalls: 30,
      limits,
    }).profile,
  ).toEqual({ ...limits.repo, maxCalls: 30 });
});
