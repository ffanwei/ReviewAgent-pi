import { expect, test } from "vitest";

import { parseSemanticGroupingReply } from "./semantic-group-planner.js";

function block(path: string): string {
  return [
    `diff --git a/${path} b/${path}`,
    `--- a/${path}`,
    `+++ b/${path}`,
    "@@ -1,1 +1,2 @@",
    "-old",
    "+new",
    "+added",
  ].join("\n");
}

const DIFF = [block("src/A.java"), block("src/B.java"), block("src/C.java")].join("\n");

test("语义分组：按下标建立路径 → 标签", () => {
  const parsed = parseSemanticGroupingReply(
    DIFF,
    '{"groups":[{"label":"调用链","files":[0,1]},{"label":"独立","files":[2]}]}',
  );
  expect(parsed).toBeDefined();
  expect(parsed?.assignment.get("src/A.java")).toBe("调用链");
  expect(parsed?.assignment.get("src/B.java")).toBe("调用链");
  expect(parsed?.assignment.get("src/C.java")).toBe("独立");
});

test("语义分组：未分配文件各自成组，重复下标不覆盖", () => {
  const parsed = parseSemanticGroupingReply(
    DIFF,
    '{"groups":[{"label":"A组","files":[0]},{"label":"重复","files":[0]}]}',
  );
  expect(parsed?.assignment.get("src/A.java")).toBe("A组");
  expect(parsed?.assignment.get("src/B.java")).toBe("(unassigned-1)");
  expect(parsed?.assignment.get("src/C.java")).toBe("(unassigned-2)");
});

test("语义分组：非法回复返回 undefined", () => {
  expect(parseSemanticGroupingReply(DIFF, "not json")).toBeUndefined();
  expect(parseSemanticGroupingReply(DIFF, '{"groups":[]}')).toBeUndefined();
  expect(parseSemanticGroupingReply(DIFF, '{"groups":[{"files":[99]}]}')).toBeUndefined();
});
