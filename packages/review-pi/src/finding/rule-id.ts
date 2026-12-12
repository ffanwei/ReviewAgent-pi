/**
 * 规则 Skill 的 `rule` 字段 → 出站 `ruleId` 的严格提取（B-03）。
 *
 * 只有规则文件里的 `#### 规则ID：<数字>` 标记才算权威规则 ID；提示词要求模型
 * 填完整标记（而不是只填数字），所以 frontmatter id（`GEN-SQL-001`）、skill 名、
 * 裸数字或自由文本都**不是**可上报的 `ruleId`。
 *
 * 只做提取，不做成员校验：数字是否真的存在于 skill 的 rules/ 目录由后续的
 * 目录校验负责。
 */
const RULE_ID_LABEL =
  /(?:^|\n)\s*(?:#{1,6}\s*)?规则\s*ID\s*[:：]\s*[`"']?\s*(\d+)\s*[`"']?\s*(?=\n|$)/iu;

/** 命中 `规则ID：<数字>` 标记 → 数字；其它形态一律 null（不上报 ruleId）。 */
export function extractRuleId(raw: string): string | null {
  const match = RULE_ID_LABEL.exec(raw.trim());
  return match?.[1] ?? null;
}
