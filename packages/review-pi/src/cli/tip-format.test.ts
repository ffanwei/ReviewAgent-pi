import { expect, test } from "vitest";

import {
  formatTipBlocksPair,
  formatTipReview,
  formatTipSuggestion,
} from "./tip-format.js";

// 四段式 Markdown：历史标签确定性转规范标题，正文只重排不增删。

test("review：历史标签转 `#### [问题描述]` / `#### [影响评估]`", () => {
  expect(formatTipReview("[缺陷类型] 文件句柄泄漏。影响评估：fd 耗尽。")).toBe(
    "#### [问题描述]\n\n文件句柄泄漏。\n\n#### [影响评估]\n\nfd 耗尽。",
  );
});

test("suggestion：历史标签转 `#### [重构思路]` / `#### [修改示例]`", () => {
  expect(formatTipSuggestion("[重构思路] 加 defer。代码示例：`defer f.Close()`")).toBe(
    "#### [重构思路]\n\n加 defer。\n\n#### [修改示例]\n\n`defer f.Close()`",
  );
});

test("suggestion：fenced code block 保持完整并从小节正文开始", () => {
  expect(formatTipSuggestion("[重构思路] 加 defer。代码示例：```go\ndefer f.Close()\n```")).toBe(
    "#### [重构思路]\n\n加 defer。\n\n#### [修改示例]\n\n```go\ndefer f.Close()\n```",
  );
});

test("已经是规范四段式时原样保留（幂等）", () => {
  const review = "#### [问题描述]\n\n文件句柄泄漏。\n\n#### [影响评估]\n\nfd 耗尽。";
  const suggestion = "#### [重构思路]\n\n加 defer。\n\n#### [修改示例]\n\n```go\ndefer f.Close()\n```";
  expect(formatTipReview(review)).toBe(review);
  expect(formatTipReview(formatTipReview(review))).toBe(review);
  expect(formatTipSuggestion(suggestion)).toBe(suggestion);
  expect(formatTipSuggestion(formatTipSuggestion(suggestion))).toBe(suggestion);
});

test("跨字段：四节都写在 review 时拆回 review / suggestion", () => {
  const all =
    "#### [问题描述]\n\n泄漏。\n\n#### [影响评估]\n\nfd 耗尽。\n\n#### [重构思路]\n\n加 defer。\n\n#### [修改示例]\n\n`defer f.Close()`";
  expect(formatTipBlocksPair(all, "")).toEqual({
    review: "#### [问题描述]\n\n泄漏。\n\n#### [影响评估]\n\nfd 耗尽。",
    suggestion: "#### [重构思路]\n\n加 defer。\n\n#### [修改示例]\n\n`defer f.Close()`",
  });
});

test("无标题的纯文本：补该字段的第一节标题", () => {
  expect(formatTipReview("文件句柄泄漏，fd 耗尽。")).toBe(
    "#### [问题描述]\n\n文件句柄泄漏，fd 耗尽。",
  );
  expect(formatTipSuggestion("加 defer。")).toBe("#### [重构思路]\n\n加 defer。");
});

test("空文本保持为空（不编造小节）", () => {
  expect(formatTipReview("   ")).toBe("");
  expect(formatTipSuggestion("")).toBe("");
});

test("墙内 `####` 不被误当作小节标题", () => {
  const suggestion =
    "#### [重构思路]\n\n改配置。\n\n#### [修改示例]\n\n```md\n#### [问题描述]\n这是示例文本\n```";
  expect(formatTipSuggestion(suggestion)).toBe(suggestion);
});
