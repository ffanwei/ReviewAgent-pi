import { expect, test } from "vitest";

import type { Finding } from "../contracts/finding.js";
import { findingMergeKey } from "../run/findings-merge.js";
import { buildShardReport } from "./report-payload.js";

/**
 * ADR-0133：规则 Skill 来源表 → 报文可选字段 `skillName`。
 *
 * 来源表在 skill 候选归并处按内容键打标（不解析模型抄写的候选 id）；这里只
 * 验证组装投影：命中带的意见带 `skillName`，主会话意见不带。
 */

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: "RULE-CHECK@sample-rule@src/Foo.java:42",
    severity: "P1",
    category: "安全",
    file: "src/Foo.java",
    line: 42,
    title: "未校验的重定向目标",
    description: "redirect(target) 直接使用用户输入。",
    evidence: ["src/Foo.java:42 redirect(target);"],
    rule: "SECURITY-001",
    confidence: 0.9,
    tips: {
      review: "[缺陷类型] 未校验的重定向。影响评估：钓鱼跳转。",
      suggestion: "[重构思路] 白名单校验。代码示例：`if (!ALLOWED.has(t)) return;`",
      subcategory: "URL 注入",
    },
    ...overrides,
  };
}

test("来源表命中：skill 产出的意见带 skillName", () => {
  const skillFinding = finding();
  const outcome = buildShardReport({
    findings: [skillFinding],
    codeByFinding: { [skillFinding.id]: "redirect(target);" },
    skillByMergeKey: new Map([[findingMergeKey(skillFinding), "general-code-review"]]),
  });

  if (outcome.kind !== "ok") {
    throw new Error("expected ok");
  }
  expect(outcome.files[0]?.reviewTips[0]).toMatchObject({
    skillName: "general-code-review",
    ruleId: "SECURITY-001",
  });
});

test("来源表未命中：主会话意见不带 skillName（可选字段缺席）", () => {
  const mainFinding = finding({
    id: "F001",
    rule: "MAIN-001",
  });
  const outcome = buildShardReport({
    findings: [mainFinding],
    codeByFinding: { F001: "redirect(target);" },
    skillByMergeKey: new Map(),
  });

  if (outcome.kind !== "ok") {
    throw new Error("expected ok");
  }
  expect(outcome.files[0]?.reviewTips[0]).not.toHaveProperty("skillName");
});

test("同一文件混排：只给命中来源表的条目加 skillName", () => {
  const skillFinding = finding();
  const mainFinding = finding({
    id: "F002",
    line: 50,
    title: "另一个主会话问题",
    rule: "MAIN-001",
  });
  const outcome = buildShardReport({
    findings: [skillFinding, mainFinding],
    codeByFinding: {
      [skillFinding.id]: "redirect(target);",
      F002: "another();",
    },
    skillByMergeKey: new Map([[findingMergeKey(skillFinding), "java-review"]]),
  });

  if (outcome.kind !== "ok") {
    throw new Error("expected ok");
  }
  const tips = outcome.files[0]?.reviewTips ?? [];
  expect(tips).toHaveLength(2);
  expect(tips[0]?.skillName).toBe("java-review");
  expect(tips[1]).not.toHaveProperty("skillName");
});
