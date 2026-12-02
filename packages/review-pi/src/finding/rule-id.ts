/**
 * 规则 Skill 的 `rule` 字段轻量归一化。
 *
 * 规则文件可能写成 `#### 规则ID：1852`（数字 ID），也可能只有 frontmatter
 * `id: GEN-SQL-001`。提示词要求模型优先填数字 ID；这里再做一层确定性兜底，
 * 把模型原样抄回的 `#### 规则ID：1852` / `规则ID：1852` 收敛成 `"1852"`。
 *
 * 只做去标签与 trim，不改写其它形式的 `rule`（例如 `GEN-SQL-001`）。
 */
const RULE_ID_LABEL =
  /(?:^|\n)\s*(?:#{1,6}\s*)?规则\s*ID\s*[:：]\s*[`"']?\s*(\d+)\s*[`"']?\s*(?=\n|$)/iu;

export function normalizeRuleId(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "") {
    return "";
  }
  const match = RULE_ID_LABEL.exec(trimmed);
  return match?.[1] ?? trimmed;
}
