import { expect, test } from "vitest";

import { groupDepthProfile, isShallowShard } from "./group-depth.js";

const DIFF = (lines: number, path = "src/a.ts"): string =>
  [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    "@@ -1,1 +1,1 @@",
    ...Array.from({ length: lines }, (_, index) => `+const v${String(index)} = 1;`),
    "",
  ].join("\n");

test("深片（行/文件 > 阈值）走 full", () => {
  expect(groupDepthProfile({ diff: DIFF(42), files: ["src/a.ts"], threshold: 20 })).toBe("full");
});

test("浅片（行/文件 <= 阈值）走 lite", () => {
  expect(groupDepthProfile({ diff: DIFF(10), files: ["src/a.ts", "src/b.ts"], threshold: 20 })).toBe(
    "lite",
  );
});

test("阈值是严格大于：恰好等于阈值仍走 lite", () => {
  expect(groupDepthProfile({ diff: DIFF(20), files: ["src/a.ts"], threshold: 20 })).toBe("lite");
});

test("空文件列表走 lite（无内容可展开）", () => {
  expect(groupDepthProfile({ diff: DIFF(100), files: ["", ""], threshold: 20 })).toBe("lite");
});

test("多文件按不同路径数平均，不受同路径重复块影响", () => {
  // 60 行 / 2 个不同路径 = 30 > 20
  expect(
    groupDepthProfile({
      diff: DIFF(60),
      files: ["src/a.ts", "src/a.ts", "src/b.ts"],
      threshold: 20,
    }),
  ).toBe("full");
});

test("isShallowShard：所有文件都 ≤ 阈值才为 true", () => {
  expect(
    isShallowShard({
      diff: [DIFF(10), DIFF(20, "src/b.ts")].join("\n"),
      files: ["src/a.ts", "src/b.ts"],
      threshold: 20,
    }),
  ).toBe(true);
});

test("isShallowShard：混装片（1 深 + 浅）不降级", () => {
  expect(
    isShallowShard({
      diff: [DIFF(10), DIFF(40, "src/b.ts")].join("\n"),
      files: ["src/a.ts", "src/b.ts"],
      threshold: 20,
    }),
  ).toBe(false);
});

test("isShallowShard：同路径多块按总和判定", () => {
  // 两段各 15 行，合计 30 > 20
  expect(
    isShallowShard({
      diff: [DIFF(15), DIFF(15, "src/a.ts")].join("\n"),
      files: ["src/a.ts"],
      threshold: 20,
    }),
  ).toBe(false);
});

test("isShallowShard：空文件列表返回 false", () => {
  expect(isShallowShard({ diff: DIFF(1), files: [], threshold: 20 })).toBe(false);
});
