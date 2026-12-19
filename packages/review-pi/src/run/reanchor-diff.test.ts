import { expect, test } from "vitest";

import { buildReanchorDiffNote } from "./reanchor-diff.js";

const DIFF = [
  "diff --git a/src/a.ts b/src/a.ts",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -10,3 +10,4 @@",
  " const x = 1;",
  "+const y = 2;",
  " const z = 3;",
  "diff --git a/src/b.ts b/src/b.ts",
  "--- a/src/b.ts",
  "+++ b/src/b.ts",
  "@@ -1,1 +1,2 @@",
  "+import x;",
  " export {};",
  "",
].join("\n");

test("off：不追加任何内容", () => {
  expect(buildReanchorDiffNote("off", DIFF)).toBeUndefined();
});

test("空 diff：即使开启也不追加", () => {
  expect(buildReanchorDiffNote("full", "  \n")).toBeUndefined();
  expect(buildReanchorDiffNote("index", "")).toBeUndefined();
});

test("full：重贴完整 diff 并声明以本段为准", () => {
  const note = buildReanchorDiffNote("full", DIFF);
  expect(note).toBeDefined();
  expect(note).toContain("本片 diff 重新锚定");
  expect(note).toContain("```diff");
  expect(note).toContain("+const y = 2;");
  expect(note).toContain("+import x;");
});

test("index：只列文件与 hunk 头，不含变更行内容", () => {
  const note = buildReanchorDiffNote("index", DIFF);
  expect(note).toBeDefined();
  expect(note).toContain("src/a.ts（1 hunks，+1/-0）");
  expect(note).toContain("@@ -10,3 +10,4 @@");
  expect(note).toContain("src/b.ts（1 hunks，+1/-0）");
  expect(note).toContain("@@ -1,1 +1,2 @@");
  expect(note).not.toContain("+const y = 2;");
  expect(note).not.toContain("```diff");
});

test("index：比 full 显著更小", () => {
  const big = Array.from({ length: 40 }, (_, index) =>
    [
      `+const value${String(index)} = ${String(index)};`,
      `+const other${String(index)} = ${String(index)} * 2;`,
    ].join("\n"),
  );
  const diff = [
    "diff --git a/src/big.ts b/src/big.ts",
    "--- a/src/big.ts",
    "+++ b/src/big.ts",
    "@@ -1,1 +1,81 @@",
    "-const old = 0;",
    ...big,
    "",
  ].join("\n");
  const full = buildReanchorDiffNote("full", diff) ?? "";
  const index = buildReanchorDiffNote("index", diff) ?? "";
  expect(full.length).toBeGreaterThan(index.length * 5);
});
