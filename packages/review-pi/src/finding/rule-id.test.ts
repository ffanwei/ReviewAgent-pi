import { expect, test } from "vitest";

import { normalizeRuleId } from "./rule-id.js";

test("`#### 规则ID：<数字>` 只保留数字", () => {
  expect(normalizeRuleId("#### 规则ID：1852")).toBe("1852");
  expect(normalizeRuleId("规则ID: 1852")).toBe("1852");
  expect(normalizeRuleId("### 规则 ID：`1852`")).toBe("1852");
});

test("frontmatter id / skill 名原样返回（只 trim）", () => {
  expect(normalizeRuleId("GEN-SQL-001")).toBe("GEN-SQL-001");
  expect(normalizeRuleId("  sample-rule  ")).toBe("sample-rule");
  expect(normalizeRuleId("")).toBe("");
});
