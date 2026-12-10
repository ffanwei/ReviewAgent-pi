import { expect, test } from "vitest";

import { buildLiteExplorationPlan, formatLitePlanBrief } from "./lite-exploration-plan.js";

const DIFF = [
  "diff --git a/src/A.java b/src/A.java",
  "--- a/src/A.java",
  "+++ b/src/A.java",
  "@@ -10,1 +10,3 @@",
  " context",
  "+  public String getName() {",
  "+    return name;",
  "--- a/src/B.java",
  "+++ b/src/B.java",
  "@@ -1,1 +1,3 @@",
  " context",
  "+  // optional null guard",
  "+  if (value == null) { return; }",
].join("\n");

test("lite 计划：每个文件先一条 hunk 计划，再补 1-hop；受 maxItems 限制", () => {
  const plan = buildLiteExplorationPlan(DIFF, 6);
  expect(plan.source).toBe("lite-deterministic");
  expect(plan.items).toHaveLength(4);
  expect(plan.items[0]).toMatchObject({
    file: "src/A.java",
    direction: "file",
    priority: "must",
    startLine: 1,
    endLine: 43,
  });
  expect(plan.items[1]).toMatchObject({
    file: "src/B.java",
    direction: "file",
    priority: "must",
  });
  expect(plan.items[2]).toMatchObject({
    file: "src/A.java",
    direction: "callers",
    priority: "should",
  });
  expect(plan.items[3]).toMatchObject({
    file: "src/B.java",
    direction: "callers",
    priority: "should",
  });
});

test("lite 计划：maxItems=2 时只保留两个文件的 hunk 计划", () => {
  const plan = buildLiteExplorationPlan(DIFF, 2);
  expect(plan.items.map((item) => item.file)).toEqual(["src/A.java", "src/B.java"]);
  expect(plan.items.every((item) => item.direction === "file")).toBe(true);
});

test("lite 计划：brief 列出条目并要求 explorationCoverage", () => {
  const brief = formatLitePlanBrief(buildLiteExplorationPlan(DIFF, 6));
  expect(brief).toContain("## 确定性探索计划");
  expect(brief).toContain("1. [must] file src/A.java");
  expect(brief).toContain("explorationCoverage");
  expect(brief).toContain("每个本片文件恰好一条 coverage");
});
