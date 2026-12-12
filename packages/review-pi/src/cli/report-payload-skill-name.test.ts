import { expect, test } from "vitest";

import type { Finding } from "../contracts/finding.js";
import { findingMergeKey } from "../run/findings-merge.js";
import { buildShardReport } from "./report-payload.js";

/**
 * ADR-0133 / ADR-0144：Skill 来源表 → 报文可选字段 `skillName` / `ruleSkillName`。
 *
 * 来源表在 skill 候选归并处按内容键打标（不解析模型抄写的候选 id）；这里只
 * 验证组装投影：流程 Skill 带 `skillName`，规则 Skill 带 `ruleSkillName`（有
 * 流程 Skill 时同时带第一个流程的 `skillName`），主会话意见两个字段都不带。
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
    rule: "规则ID：1852",
    confidence: 0.9,
    tips: {
      review: "[缺陷类型] 未校验的重定向。影响评估：钓鱼跳转。",
      suggestion: "[重构思路] 白名单校验。代码示例：`if (!ALLOWED.has(t)) return;`",
      subcategory: "URL 注入",
    },
    ...overrides,
  };
}

test("规则 Skill 来源：带 ruleSkillName，不带 skillName（本次无流程 Skill）", () => {
  const ruleFinding = finding();
  const outcome = buildShardReport({
    findings: [ruleFinding],
    codeByFinding: { [ruleFinding.id]: "redirect(target);" },
    skillByMergeKey: new Map([
      [findingMergeKey(ruleFinding), { ruleSkillName: "general-code-review" }],
    ]),
  });

  if (outcome.kind !== "ok") {
    throw new Error("expected ok");
  }
  expect(outcome.files[0]?.reviewTips[0]).toMatchObject({
    ruleSkillName: "general-code-review",
    ruleId: "1852",
  });
  expect(outcome.files[0]?.reviewTips[0]).not.toHaveProperty("skillName");
  expect(outcome.semanticByKey.get(findingMergeKey(ruleFinding))?.source).toBe(
    "rule-reviewer",
  );
});

test("规则 Skill 但 rule 不是 `规则ID：<数字>` 标记：ruleId 为 null（B-03）", () => {
  const ruleFinding = finding({ rule: "GEN-SQL-001" });
  const outcome = buildShardReport({
    findings: [ruleFinding],
    codeByFinding: { [ruleFinding.id]: "redirect(target);" },
    skillByMergeKey: new Map([
      [findingMergeKey(ruleFinding), { ruleSkillName: "general-code-review" }],
    ]),
  });

  if (outcome.kind !== "ok") {
    throw new Error("expected ok");
  }
  expect(outcome.files[0]?.reviewTips[0]).toMatchObject({
    ruleSkillName: "general-code-review",
    ruleId: null,
  });
  expect(
    outcome.semanticByKey.get(findingMergeKey(ruleFinding))?.ruleId,
  ).toBe("");
});

test("流程 + 规则：规则意见同时带第一个流程的 skillName 与自己的 ruleSkillName", () => {
  const ruleFinding = finding();
  const outcome = buildShardReport({
    findings: [ruleFinding],
    codeByFinding: { [ruleFinding.id]: "redirect(target);" },
    skillByMergeKey: new Map([
      [
        findingMergeKey(ruleFinding),
        { skillName: "flow-review", ruleSkillName: "java-review" },
      ],
    ]),
  });

  if (outcome.kind !== "ok") {
    throw new Error("expected ok");
  }
  expect(outcome.files[0]?.reviewTips[0]).toMatchObject({
    skillName: "flow-review",
    ruleSkillName: "java-review",
    ruleId: "1852",
  });
});

test("流程 Skill 来源：带 skillName，不带 ruleSkillName / ruleId", () => {
  const flowFinding = finding({
    id: "FLOW-CHECK@flow-review@src/Foo.java:42",
  });
  const outcome = buildShardReport({
    findings: [flowFinding],
    codeByFinding: { [flowFinding.id]: "redirect(target);" },
    skillByMergeKey: new Map([
      [findingMergeKey(flowFinding), { skillName: "flow-review" }],
    ]),
  });

  if (outcome.kind !== "ok") {
    throw new Error("expected ok");
  }
  expect(outcome.files[0]?.reviewTips[0]).toMatchObject({
    skillName: "flow-review",
    ruleId: null,
  });
  expect(outcome.files[0]?.reviewTips[0]).not.toHaveProperty("ruleSkillName");
  expect(outcome.semanticByKey.get(findingMergeKey(flowFinding))?.source).toBe(
    "flow-reviewer",
  );
});

test("来源表未命中：主会话意见两个字段都缺席", () => {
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
  const tip = outcome.files[0]?.reviewTips[0];
  expect(tip).not.toHaveProperty("skillName");
  expect(tip).not.toHaveProperty("ruleSkillName");
  expect(outcome.semanticByKey.get(findingMergeKey(mainFinding))?.source).toBe(
    "common-reviewer",
  );
});

test("同一文件混排：只给命中来源表的条目加归属字段", () => {
  const flowFinding = finding({
    id: "FLOW-CHECK@flow-review@src/Foo.java:42",
  });
  const mainFinding = finding({
    id: "F002",
    line: 50,
    title: "另一个主会话问题",
    rule: "MAIN-001",
  });
  const outcome = buildShardReport({
    findings: [flowFinding, mainFinding],
    codeByFinding: {
      [flowFinding.id]: "redirect(target);",
      F002: "another();",
    },
    skillByMergeKey: new Map([
      [findingMergeKey(flowFinding), { skillName: "flow-review" }],
    ]),
  });

  if (outcome.kind !== "ok") {
    throw new Error("expected ok");
  }
  const tips = outcome.files[0]?.reviewTips ?? [];
  expect(tips).toHaveLength(2);
  expect(tips[0]?.skillName).toBe("flow-review");
  expect(tips[1]).not.toHaveProperty("skillName");
  expect(tips[1]).not.toHaveProperty("ruleSkillName");
});
