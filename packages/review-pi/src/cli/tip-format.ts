/**
 * 上报 tips 的 Markdown 格式化（四段式：问题描述 / 影响评估 / 重构思路 / 修改示例）。
 *
 * 只做**确定性排版**：标题独占一行、标题后空一行、跨字段搬运误放的小节；
 * 不增删正文、不改 `code`、不改其他字段；幂等。
 *
 * 生成侧（Phase 5 / 规则 Skill / 覆盖补漏）已按同一契约提示并做修复；
 * 这里是输出面最后一道保险，兼容历史格式（`[缺陷类型]` / `代码示例：`）。
 */

import {
  formatTipsBlocks,
  formatTipsField,
  REVIEW_SECTION_TITLES,
  SUGGESTION_SECTION_TITLES,
} from "../loop/tips-sections.js";

/** 意见正文：`#### [问题描述]` 与 `#### [影响评估]` */
export function formatTipReview(text: string): string {
  return formatTipsField(text, REVIEW_SECTION_TITLES);
}

/** 修改建议：`#### [重构思路]` 与 `#### [修改示例]` */
export function formatTipSuggestion(text: string): string {
  return formatTipsField(text, SUGGESTION_SECTION_TITLES);
}

/** 两个字段一起格式化：能把误放在另一字段的小节搬回正确位置 */
export function formatTipBlocksPair(
  review: string,
  suggestion: string,
): { readonly review: string; readonly suggestion: string } {
  return formatTipsBlocks(review, suggestion);
}
