import { describe, expect, test } from "vitest";

import { measureDiffChangeMetrics } from "./metrics.js";

const MIXED_DIFF = [
  "diff --git a/src/a.ts b/src/a.ts",
  "index 1111111..2222222 100644",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,2 +1,3 @@",
  " const a = 1;",
  "-const b = 2;",
  "+const b = 3;",
  "+const c = 4;",
  "diff --git a/src/gone.ts b/src/gone.ts",
  "deleted file mode 100644",
  "index 3333333..0000000",
  "--- a/src/gone.ts",
  "+++ /dev/null",
  "@@ -1,2 +0,0 @@",
  "-const gone = 1;",
  "-const gone2 = 2;",
  "diff --git a/src/new.ts b/src/new.ts",
  "new file mode 100644",
  "index 0000000..4444444",
  "--- /dev/null",
  "+++ b/src/new.ts",
  "@@ -0,0 +1,1 @@",
  "+const n = 1;",
].join("\n");

describe("measureDiffChangeMetrics", () => {
  test("混合新增 / 修改 / 删除：files、dispatchFiles、deletedFiles 与行数", () => {
    expect(measureDiffChangeMetrics(MIXED_DIFF)).toEqual({
      files: 3,
      dispatchFiles: 2,
      deletedFiles: ["src/gone.ts"],
      addedLines: 3,
      removedLines: 3,
      changedLines: 6,
    });
  });

  test("context / 文件头 / hunk 头不计入 changedLines", () => {
    const metrics = measureDiffChangeMetrics(MIXED_DIFF);
    expect(metrics?.changedLines).toBe(6);
  });

  test("纯删除：dispatchFiles = 0", () => {
    const diff = [
      "diff --git a/a.ts b/a.ts",
      "deleted file mode 100644",
      "--- a/a.ts",
      "+++ /dev/null",
      "@@ -1,1 +0,0 @@",
      "-const a = 1;",
      "diff --git a/b.ts b/b.ts",
      "deleted file mode 100644",
      "--- a/b.ts",
      "+++ /dev/null",
      "@@ -1,1 +0,0 @@",
      "-const b = 1;",
    ].join("\n");
    expect(measureDiffChangeMetrics(diff)).toEqual({
      files: 2,
      dispatchFiles: 0,
      deletedFiles: ["a.ts", "b.ts"],
      addedLines: 0,
      removedLines: 2,
      changedLines: 2,
    });
  });

  test("同一路径多个块只计一个文件；删除 + 修改混杂时仍可派发", () => {
    const diff = [
      "diff --git a/src/x.ts b/src/x.ts",
      "index 1111111..2222222 100644",
      "--- a/src/x.ts",
      "+++ b/src/x.ts",
      "@@ -1,1 +1,1 @@",
      "-const x = 1;",
      "+const x = 2;",
      "diff --git a/src/x.ts b/src/x.ts",
      "deleted file mode 100644",
      "--- a/src/x.ts",
      "+++ /dev/null",
      "@@ -1,1 +0,0 @@",
      "-const x = 2;",
    ].join("\n");
    expect(measureDiffChangeMetrics(diff)).toMatchObject({
      files: 1,
      dispatchFiles: 1,
      deletedFiles: [],
    });
  });

  test("行数不可度量时仍返回文件与删除指标", () => {
    const diff = [
      "diff --git a/src/bad.ts b/src/bad.ts",
      "--- a/src/bad.ts",
      "+++ b/src/bad.ts",
      "@@ -1,3 +1,3 @@",
      "-const a = 1;",
    ].join("\n");
    expect(measureDiffChangeMetrics(diff)).toEqual({
      files: 1,
      dispatchFiles: 1,
      deletedFiles: [],
      addedLines: null,
      removedLines: null,
      changedLines: null,
    });
  });

  test("只靠 +++ /dev/null 也能识别删除", () => {
    const diff = [
      "diff --git a/src/y.ts b/src/y.ts",
      "--- a/src/y.ts",
      "+++ /dev/null",
      "@@ -1,1 +0,0 @@",
      "-const y = 1;",
    ].join("\n");
    expect(measureDiffChangeMetrics(diff)?.deletedFiles).toEqual(["src/y.ts"]);
  });

  test("空 diff / 非 diff 文本返回 null", () => {
    expect(measureDiffChangeMetrics("")).toBeNull();
    expect(measureDiffChangeMetrics("   ")).toBeNull();
    expect(measureDiffChangeMetrics("not a diff")).toBeNull();
  });
});
