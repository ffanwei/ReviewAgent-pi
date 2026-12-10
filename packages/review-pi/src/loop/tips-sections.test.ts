import { expect, test } from "vitest";

import {
  formatTipsBlocks,
  formatTipsField,
  inspectTipsSections,
  mergeTipsFormatAudits,
  repairTipsSections,
  REVIEW_SECTION_TITLES,
  SUGGESTION_SECTION_TITLES,
} from "./tips-sections.js";

const VALID_REVIEW =
  "#### [问题描述]\n\n文件句柄泄漏。\n\n#### [影响评估]\n\nfd 耗尽后进程无法再打开文件。";
const VALID_SUGGESTION =
  "#### [重构思路]\n\n在错误路径上 defer Close。\n\n#### [修改示例]\n\n```go\ndefer f.Close()\n```";

test("合规输入：无问题、changed=false", () => {
  const repaired = repairTipsSections(VALID_REVIEW, VALID_SUGGESTION);
  expect(repaired.problems).toEqual([]);
  expect(repaired.changed).toBe(false);
  expect(repaired.review).toBe(VALID_REVIEW);
  expect(repaired.suggestion).toBe(VALID_SUGGESTION);
});

test("历史标签：确定性转成四个规范标题", () => {
  const repaired = repairTipsSections(
    "[缺陷类型] 文件句柄泄漏。影响评估：fd 耗尽。",
    "[重构思路] 加 defer。代码示例：`defer f.Close()`",
  );
  expect(repaired.problems).toEqual([]);
  expect(repaired.changed).toBe(true);
  expect(repaired.review).toBe(
    "#### [问题描述]\n\n文件句柄泄漏。\n\n#### [影响评估]\n\nfd 耗尽。",
  );
  expect(repaired.suggestion).toBe(
    "#### [重构思路]\n\n加 defer。\n\n#### [修改示例]\n\n`defer f.Close()`",
  );
});

test("跨字段：误放在 review 的后两节搬回 suggestion", () => {
  const review = `${VALID_REVIEW}\n\n${VALID_SUGGESTION}`;
  const repaired = repairTipsSections(review, "");
  expect(repaired.problems).toEqual([]);
  expect(repaired.review).toBe(VALID_REVIEW);
  expect(repaired.suggestion).toBe(VALID_SUGGESTION);
});

test("缺小节：保留已有内容并报告 missing，不编造", () => {
  const repaired = repairTipsSections(
    "#### [问题描述]\n\n文件句柄泄漏。",
    "#### [重构思路]\n\n加 defer。",
  );
  expect(repaired.review).toBe("#### [问题描述]\n\n文件句柄泄漏。");
  expect(repaired.suggestion).toBe("#### [重构思路]\n\n加 defer。");
  expect(repaired.problems).toEqual([
    { field: "review", section: "影响评估", kind: "missing" },
    { field: "suggestion", section: "修改示例", kind: "missing" },
  ]);
});

test("顺序错误：确定性重排", () => {
  const repaired = repairTipsSections(
    "#### [影响评估]\n\nfd 耗尽。\n\n#### [问题描述]\n\n文件句柄泄漏。",
    "#### [修改示例]\n\n`defer f.Close()`\n\n#### [重构思路]\n\n加 defer。",
  );
  expect(repaired.problems).toEqual([]);
  expect(repaired.review).toBe(
    "#### [问题描述]\n\n文件句柄泄漏。\n\n#### [影响评估]\n\nfd 耗尽。",
  );
  expect(repaired.suggestion).toBe(
    "#### [重构思路]\n\n加 defer。\n\n#### [修改示例]\n\n`defer f.Close()`",
  );
});

test("重复小节：正文合并去重", () => {
  const repaired = repairTipsSections(
    "#### [问题描述]\n\n泄漏。\n\n#### [问题描述]\n\n泄漏。\n\n#### [影响评估]\n\nfd 耗尽。",
    VALID_SUGGESTION,
  );
  expect(repaired.problems).toEqual([]);
  expect(repaired.review).toBe(
    "#### [问题描述]\n\n泄漏。\n\n#### [影响评估]\n\nfd 耗尽。",
  );
});

test("代码围栏内的标题不参与切分", () => {
  const suggestion =
    "#### [重构思路]\n\n改配置。\n\n#### [修改示例]\n\n```md\n#### [问题描述]\n示例\n```";
  const repaired = repairTipsSections(VALID_REVIEW, suggestion);
  expect(repaired.problems).toEqual([]);
  expect(repaired.suggestion).toBe(suggestion);
});

test("inspect 只回答缺没缺正文", () => {
  expect(inspectTipsSections(VALID_REVIEW, VALID_SUGGESTION)).toEqual([]);
  expect(inspectTipsSections("#### [影响评估]\n\nx", "")).toEqual([
    { field: "review", section: "问题描述", kind: "missing" },
    { field: "suggestion", section: "重构思路", kind: "missing" },
    { field: "suggestion", section: "修改示例", kind: "missing" },
  ]);
});

test("单行三反引号代码：展开成标准围栏，避免整段 Markdown 坏掉", () => {
  const repaired = repairTipsSections(
    VALID_REVIEW,
    "#### [重构思路]\n\n加 defer。\n\n#### [修改示例]\n\n```无```",
  );
  expect(repaired.problems).toEqual([]);
  expect(repaired.suggestion).toBe(
    "#### [重构思路]\n\n加 defer。\n\n#### [修改示例]\n\n```\n无\n```",
  );
});

test("代码围栏未闭合：报告 unbalanced-fence（交给一次短修复）", () => {
  const repaired = repairTipsSections(
    VALID_REVIEW,
    "#### [重构思路]\n\n加 defer。\n\n#### [修改示例]\n\n```go\ndefer f.Close()",
  );
  expect(repaired.problems).toContainEqual({
    field: "suggestion",
    section: "重构思路",
    kind: "unbalanced-fence",
  });
});

test("单字段格式化：保留非期望标题的正文，不丢内容", () => {
  expect(
    formatTipsField("#### [问题描述]\n\nx\n\n#### [风险]\n\ny", REVIEW_SECTION_TITLES),
  ).toBe("#### [问题描述]\n\nx\n\n#### [风险]\n\ny");
  expect(formatTipsField("", SUGGESTION_SECTION_TITLES)).toBe("");
});

test("跨字段格式化：空输入不产生空标题", () => {
  expect(formatTipsBlocks("", "")).toEqual({ review: "", suggestion: "" });
});

test("审计合并：计数累加、id 去重并截断", () => {
  expect(
    mergeTipsFormatAudits(
      { checked: 2, deterministic: 1, oneShot: 0, unresolved: 1, unresolvedCandidates: ["A"] },
      { checked: 3, deterministic: 1, oneShot: 1, unresolved: 1, unresolvedCandidates: ["A", "B"] },
    ),
  ).toEqual({
    checked: 5,
    deterministic: 2,
    oneShot: 1,
    unresolved: 2,
    unresolvedCandidates: ["A", "B"],
  });
});
