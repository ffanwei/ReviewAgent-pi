import { expect, test } from "vitest";
import type { Finding } from "../contracts/finding.js";
import type { SkillAttribution } from "../contracts/run.js";
import { findingMergeKey } from "../finding/finding-key.js";
import { attachSkillAttribution } from "./reviews-attribution.js";

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: "F001",
    severity: "P2",
    category: "可靠性",
    file: "src/Foo.java",
    line: 42,
    title: "空指针未防护",
    description: "公共方法解引用前未判空。",
    evidence: ["src/Foo.java:42 public int getBase() { return base.value; }"],
    rule: "GEN-NULL-001",
    confidence: 0.8,
    ...overrides,
  };
}

function mapOf(...entries: [Finding, SkillAttribution][]): Map<string, SkillAttribution> {
  return new Map(entries.map(([item, attribution]) => [findingMergeKey(item), attribution]));
}

test("无归属表 / 空表：原数组原样返回（不复制、不加键）", () => {
  const findings = [finding()];
  expect(attachSkillAttribution(findings, undefined)).toBe(findings);
  expect(attachSkillAttribution(findings, new Map())).toBe(findings);
});

test("流程 Skill：只加 skillName", () => {
  const item = finding();
  const out = attachSkillAttribution([item], mapOf([item, { skillName: "flow-review" }]));
  expect(out).toEqual([{ ...item, skillName: "flow-review" }]);
  expect(out[0]).not.toHaveProperty("ruleSkillName");
  expect(out[0]).not.toHaveProperty("ruleId");
});

test("规则 Skill + 流程 Skill：ruleSkillName / skillName / ruleId 同时在场", () => {
  const item = finding({ rule: "规则ID：1852" });
  const out = attachSkillAttribution(
    [item],
    mapOf([item, { skillName: "flow-review", ruleSkillName: "rule-a" }]),
  );
  expect(out[0]).toMatchObject({
    skillName: "flow-review",
    ruleSkillName: "rule-a",
    ruleId: "1852",
  });
});

test("只有规则 Skill：skillName 缺席，ruleSkillName / ruleId 在场", () => {
  const item = finding({ rule: "规则ID：1852" });
  const out = attachSkillAttribution([item], mapOf([item, { ruleSkillName: "rule-b" }]));
  expect(out[0]).toMatchObject({ ruleSkillName: "rule-b", ruleId: "1852" });
  expect(out[0]).not.toHaveProperty("skillName");
});

test("规则 Skill 但 rule 不是标记：ruleId 不落键（B-03）", () => {
  const item = finding({ rule: "GEN-SQL-001" });
  const out = attachSkillAttribution([item], mapOf([item, { ruleSkillName: "rule-b" }]));
  expect(out[0]).toMatchObject({ ruleSkillName: "rule-b" });
  expect(out[0]).not.toHaveProperty("ruleId");
});

test("rule 为空：ruleId 不落键", () => {
  const item = finding({ rule: "  " });
  const out = attachSkillAttribution([item], mapOf([item, { ruleSkillName: "rule-b" }]));
  expect(out[0]).toMatchObject({ ruleSkillName: "rule-b" });
  expect(out[0]).not.toHaveProperty("ruleId");
});

test("主会话 / 未命中：不加任何键，且表非空也返回原数组", () => {
  const main = finding();
  const skill = finding({ line: 60, title: "另一个问题" });
  const findings = [main, skill];
  const out = attachSkillAttribution(findings, mapOf([skill, { skillName: "flow-review" }]));
  expect(out).not.toBe(findings);
  expect(out[0]).toBe(main);
  expect(out[0]).not.toHaveProperty("skillName");
  expect(out[1]).toMatchObject({ skillName: "flow-review" });

  const unrelated = [finding({ line: 99 })];
  const none = attachSkillAttribution(unrelated, mapOf([skill, { skillName: "flow-review" }]));
  expect(none).toBe(unrelated);
  expect(none[0]).not.toHaveProperty("skillName");
});

test("分片重编号后的 F001… 仍按内容键命中", () => {
  const original = finding({ id: "RULE-CHECK@rule-a@src/Foo.java:42" });
  const renumbered = finding({ id: "F017" });
  const out = attachSkillAttribution(
    [renumbered],
    mapOf([original, { ruleSkillName: "rule-a" }]),
  );
  expect(out[0]).toMatchObject({ id: "F017", ruleSkillName: "rule-a" });
  expect(out[0]).not.toHaveProperty("ruleId");
});
