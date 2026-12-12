import { expect, test } from "vitest";

import { extractRuleId } from "./rule-id.js";

test("`规则ID：<数字>` 标记提取数字", () => {
  expect(extractRuleId("#### 规则ID：1852")).toBe("1852");
  expect(extractRuleId("规则ID: 1852")).toBe("1852");
  expect(extractRuleId("### 规则 ID：`1852`")).toBe("1852");
});

test("非标记形态一律 null（B-03：只上报标记里的数字）", () => {
  expect(extractRuleId("GEN-SQL-001")).toBeNull();
  expect(extractRuleId("sample-rule")).toBeNull();
  expect(extractRuleId("  sample-rule  ")).toBeNull();
  // 模型按旧提示词只填数字，不再视为可上报的 ruleId
  expect(extractRuleId("1852")).toBeNull();
  expect(extractRuleId("")).toBeNull();
  // 标记不在行首 / 数字后还有其它内容：不提取
  expect(extractRuleId("见规则ID：1852")).toBeNull();
  expect(extractRuleId("规则ID：1852-1855")).toBeNull();
});
