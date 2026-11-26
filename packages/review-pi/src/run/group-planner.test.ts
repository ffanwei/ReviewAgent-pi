import { describe, expect, test } from "vitest";
import { planGroups, type GroupLimits } from "./group-planner.js";

function block(path: string, body: readonly string[] = ["@@ -1 +1 @@", "-old line", "+new line"]): string {
  return [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, ...body].join("\n");
}

function hunksBlock(path: string, hunkCount: number, padding: number): string {
  const body: string[] = [];
  for (let index = 0; index < hunkCount; index += 1) {
    const line = index * 10 + 1;
    body.push(
      `@@ -${String(line)},2 +${String(line)},2 @@`,
      `-old line ${String(index)}`,
      `+new line ${String(index)} ${"x".repeat(padding)}`,
      ` context ${String(index)}`,
    );
  }
  return block(path, body);
}

const LIMITS: GroupLimits = {
  maxGroupChars: 1_000_000,
  maxFilesPerGroup: 100,
  maxGroups: 12,
  contextSummaryChars: 8_000,
  keyMode: "diff-order",
};

describe("planGroups：文件级分组（零模型）", () => {
  test("预算内：单组，diff 逐字节不变，摘要为空", () => {
    const input = [block("src/A.java"), block("src/B.java")].join("\n");
    const plan = planGroups(input, LIMITS);
    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0]?.diff).toBe(input);
    expect(plan.groups[0]?.files).toEqual(["src/A.java", "src/B.java"]);
    expect(plan.groups[0]?.otherFilesSummary).toBe("");
    expect(plan.blockCount).toBe(2);
    expect(plan.unitCount).toBe(2);
  });

  test("文件数上限先于字符预算触发分组，拼回等于输入", () => {
    const a = block("src/A.java");
    const b = block("src/B.java");
    const c = block("src/C.java");
    const input = [a, b, c].join("\n");
    const plan = planGroups(input, { ...LIMITS, maxFilesPerGroup: 2 });
    expect(plan.groups).toHaveLength(2);
    expect(plan.groups[0]?.files).toEqual(["src/A.java", "src/B.java"]);
    expect(plan.groups[1]?.files).toEqual(["src/C.java"]);
    expect(plan.groups.map((group) => group.diff).join("\n")).toBe(input);
    expect(plan.groups.map((group) => group.index)).toEqual([1, 2]);
  });

  test("字符上限触发分组，拼回等于输入", () => {
    const a = block("src/A.java");
    const b = block("src/B.java");
    const c = block("src/C.java");
    const input = [a, b, c].join("\n");
    const plan = planGroups(input, {
      ...LIMITS,
      maxGroupChars: a.length + 1 + b.length,
    });
    expect(plan.groups).toHaveLength(2);
    expect(plan.groups[0]?.files).toEqual(["src/A.java", "src/B.java"]);
    expect(plan.groups[1]?.files).toEqual(["src/C.java"]);
    expect(plan.groups.map((group) => group.diff).join("\n")).toBe(input);
  });

  test("directory 模式：按顶层目录聚合，键顺序按首次出现", () => {
    const a = block("src/a.ts");
    const b = block("tests/b.ts");
    const c = block("src/c.ts");
    const input = [a, b, c].join("\n");
    const plan = planGroups(input, { ...LIMITS, keyMode: "directory", maxFilesPerGroup: 2 });
    expect(plan.groups).toHaveLength(2);
    expect(plan.groups[0]?.key).toBe("src");
    expect(plan.groups[0]?.files).toEqual(["src/a.ts", "src/c.ts"]);
    expect(plan.groups[1]?.key).toBe("tests");
    expect(plan.groups[1]?.files).toEqual(["tests/b.ts"]);
  });

  test("language 模式：按扩展名聚合", () => {
    const a = block("src/a.ts");
    const b = block("src/b.py");
    const c = block("src/c.ts");
    const input = [a, b, c].join("\n");
    const plan = planGroups(input, { ...LIMITS, keyMode: "language", maxFilesPerGroup: 2 });
    expect(plan.groups).toHaveLength(2);
    expect(plan.groups[0]?.key).toBe(".ts");
    expect(plan.groups[0]?.files).toEqual(["src/a.ts", "src/c.ts"]);
    expect(plan.groups[1]?.key).toBe(".py");
  });

  test("小 MR 快速路径：键模式不因跨目录强行拆组", () => {
    const input = [block("src/a.ts"), block("tests/b.ts")].join("\n");
    const plan = planGroups(input, { ...LIMITS, keyMode: "directory", maxFilesPerGroup: 5 });
    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0]?.key).toBe("(mixed)");
    expect(plan.groups[0]?.diff).toBe(input);
    expect(plan.groups[0]?.files).toEqual(["src/a.ts", "tests/b.ts"]);
  });

  test("同一路径的多个 diff 块合并为一个文件单元", () => {
    const first = block("src/A.java");
    const other = block("src/B.java");
    const second = block("src/A.java", ["@@ -10 +10 @@", "-old", "+new"]);
    const input = [first, other, second].join("\n");
    const plan = planGroups(input, LIMITS);
    expect(plan.unitCount).toBe(2);
    expect(plan.blockCount).toBe(3);
    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0]?.files).toEqual(["src/A.java", "src/B.java"]);
    expect(plan.groups[0]?.blockIndexes).toEqual([0, 1, 2]);
  });

  test("单文件超预算：按整 hunk 截取并留痕", () => {
    const text = hunksBlock("src/Huge.java", 5, 200);
    const lines = text.split("\n");
    const hunkStarts = lines
      .map((line, index) => (line.startsWith("@@ ") ? index : -1))
      .filter((index) => index >= 0);
    const prefixOf = (hunks: number): string =>
      lines.slice(0, hunkStarts[hunks] ?? lines.length).join("\n");
    const budget = prefixOf(2).length;

    const plan = planGroups(text, { ...LIMITS, maxGroupChars: budget });
    expect(plan.groups).toHaveLength(1);
    const group = plan.groups[0]!;
    expect(group.files).toEqual(["src/Huge.java"]);
    expect(group.diff).toBe(prefixOf(2));
    expect(group.diff).not.toContain("+new line 2");
    expect(group.truncated).toHaveLength(1);
    expect(group.truncated[0]?.droppedHunks).toBe(3);
  });

  test("组数超上限显式抛错", () => {
    const input = [block("src/A.java"), block("src/B.java"), block("src/C.java")].join("\n");
    expect(() =>
      planGroups(input, { ...LIMITS, maxFilesPerGroup: 1, maxGroups: 2 }),
    ).toThrow(/超过上限 limits\.group\.maxGroups=2/);
  });

  test("非法上限显式抛错", () => {
    const input = block("src/A.java");
    expect(() => planGroups(input, { ...LIMITS, maxFilesPerGroup: 0 })).toThrow(
      /maxFilesPerGroup 必须是正整数/,
    );
    expect(() => planGroups(input, { ...LIMITS, keyMode: "nope" as never })).toThrow(
      /keyMode 必须是/,
    );
  });

  test("前置块附加到第一组，且不计入文件数", () => {
    const preamble = "From 123 Mon Sep 17 00:00:00 2001";
    const input = [preamble, block("src/A.java")].join("\n");
    const plan = planGroups(input, LIMITS);
    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0]?.files).toEqual(["src/A.java"]);
    expect(plan.groups[0]?.blockIndexes).toEqual([0, 1]);
    expect(plan.groups[0]?.diff).toBe(input);
  });

  test("确定性：同输入 + 同配置 → 同分组", () => {
    const input = [
      block("src/a.ts"),
      block("tests/b.ts"),
      block("src/c.ts"),
      block("docs/readme.md"),
    ].join("\n");
    const one = planGroups(input, { ...LIMITS, keyMode: "directory", maxFilesPerGroup: 2 });
    const two = planGroups(input, { ...LIMITS, keyMode: "directory", maxFilesPerGroup: 2 });
    expect(one).toEqual(two);
  });

  test("所有文件恰好出现一次，不跨组重复", () => {
    const input = [
      block("src/a.ts"),
      block("src/b.ts"),
      block("src/c.ts"),
      block("src/d.ts"),
    ].join("\n");
    const plan = planGroups(input, { ...LIMITS, maxFilesPerGroup: 2 });
    const files = plan.groups.flatMap((group) => group.files);
    expect(files).toHaveLength(4);
    expect(new Set(files).size).toBe(4);
    expect(files.sort()).toEqual(["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"]);
  });

  test("semantic：按 keyResolver 分组，仍受文件数上限约束", () => {
    const input = [
      block("src/a.ts"),
      block("src/b.ts"),
      block("src/c.ts"),
    ].join("\n");
    const plan = planGroups(input, {
      ...LIMITS,
      keyMode: "semantic",
      maxFilesPerGroup: 2,
      keyResolver: (file) => (file === "src/c.ts" ? "独立" : "调用链"),
    });
    expect(plan.groups).toHaveLength(2);
    expect(plan.groups[0]?.files).toEqual(["src/a.ts", "src/b.ts"]);
    expect(plan.groups[0]?.key).toBe("调用链");
    expect(plan.groups[1]?.files).toEqual(["src/c.ts"]);
    expect(plan.groups[1]?.key).toBe("独立");
  });

  test("semantic：缺少 keyResolver 抛错", () => {
    expect(() =>
      planGroups(block("src/a.ts"), { ...LIMITS, keyMode: "semantic", maxFilesPerGroup: 1 }),
    ).toThrow(/keyResolver/);
  });
});
