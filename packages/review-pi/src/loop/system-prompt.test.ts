import { expect, test } from "vitest";
import { PHASE_ORDER } from "../loop/phases.js";
import { RECALL_NEUTRAL_SYSTEM_PROMPT, RECALL_SYSTEM_PROMPT, SCAN_SYSTEM_PROMPT, SYSTEM_PROMPT, systemPromptFor } from "./system-prompt.js";

// Zone A 系统提示：不再对 DSH 审计真源逐字节对照（ADR-0038）。
//
// 保留的是「可安全装配进请求」这一独立性质，而不是内容复述：
// 非空、首尾无游离空白（messages[0].content 原样上 wire）、六阶段名全部点名
// （提示词与阶段机不能各说各话）。
test("两份系统提示都带 tips 通俗表达口径（ADR-0127）", () => {
  for (const prompt of [SYSTEM_PROMPT, SCAN_SYSTEM_PROMPT]) {
    expect(prompt).toContain("## 意见表达（给提交者看）");
    expect(prompt).toContain("刚接触这段代码的同事也能看懂");
    expect(prompt).toContain("第一句说清哪里有问题、会导致什么后果");
    expect(prompt).toContain("不写「存在隐患」「不够健壮」这类没有信息量的抽象结论");
    expect(prompt).toContain("简单不等于省略");
    expect(prompt).toContain("触发条件、失败路径、影响范围、关键证据");
    expect(prompt).toContain("可复核的最小失败路径");
  }
});

test("SYSTEM_PROMPT 可安全装配（非空、无首尾空白、点名六阶段）", () => {
  expect(SYSTEM_PROMPT.trim().length).toBeGreaterThan(0);
  expect(SYSTEM_PROMPT).toBe(SYSTEM_PROMPT.trim());
  for (const name of PHASE_ORDER) {
    expect(SYSTEM_PROMPT).toContain(name);
  }
});

test("SCAN_SYSTEM_PROMPT：既有仓库语义，不复用 MR 的变更措辞", () => {
  expect(SCAN_SYSTEM_PROMPT.trim().length).toBeGreaterThan(0);
  expect(SCAN_SYSTEM_PROMPT).toBe(SCAN_SYSTEM_PROMPT.trim());
  expect(SCAN_SYSTEM_PROMPT).toContain("仓库快照");
  expect(SCAN_SYSTEM_PROMPT).toContain("Code Understanding");
  expect(SCAN_SYSTEM_PROMPT).not.toContain("本次新增");
  expect(SCAN_SYSTEM_PROMPT).not.toContain("本次变更引入");
  expect(SCAN_SYSTEM_PROMPT).not.toContain("本遍 diff");
  // Finding schema 必须与 MR 版本同构：13 个字段全部出现。
  for (const field of [
    "id: string",
    "severity:",
    "category:",
    "file: string",
    "line: 整数",
    "title: string",
    "description: string",
    "evidence:",
    "rule: string",
    "confidence:",
    "tips.review:",
    "tips.suggestion:",
    "tips.subcategory:",
  ]) {
    expect(SCAN_SYSTEM_PROMPT).toContain(field);
  }
});

test("C-13 promptMode：default 逐字节不变，recall 只替换范围句", () => {
  expect(systemPromptFor()).toBe(SYSTEM_PROMPT);
  expect(systemPromptFor("default")).toBe(SYSTEM_PROMPT);
  expect(RECALL_SYSTEM_PROMPT).not.toBe(SYSTEM_PROMPT);
  expect(SYSTEM_PROMPT).toContain("由本次变更引入或加重");
  expect(SYSTEM_PROMPT).toContain("不要报测试缺失");
  expect(RECALL_SYSTEM_PROMPT).toContain("允许报告任何类型");
  expect(RECALL_SYSTEM_PROMPT).not.toContain("由本次变更引入或加重");
  expect(systemPromptFor("recall")).toBe(RECALL_SYSTEM_PROMPT);
  expect(RECALL_NEUTRAL_SYSTEM_PROMPT).not.toBe(SYSTEM_PROMPT);
  expect(RECALL_NEUTRAL_SYSTEM_PROMPT).not.toBe(RECALL_SYSTEM_PROMPT);
  expect(RECALL_NEUTRAL_SYSTEM_PROMPT).not.toContain("允许报告任何类型");
  expect(RECALL_NEUTRAL_SYSTEM_PROMPT).not.toContain("不要报测试缺失");
  expect(RECALL_NEUTRAL_SYSTEM_PROMPT).not.toContain("风格");
  expect(RECALL_NEUTRAL_SYSTEM_PROMPT).not.toContain("测试缺失");
  expect(RECALL_NEUTRAL_SYSTEM_PROMPT).not.toContain("命名");
  expect(RECALL_NEUTRAL_SYSTEM_PROMPT).not.toContain("格式");
  expect(systemPromptFor("recall-neutral")).toBe(RECALL_NEUTRAL_SYSTEM_PROMPT);
});

test("confirmed 模式只附加严格确认纪律，default 字节不变", () => {
  expect(SYSTEM_PROMPT).not.toContain("严格确认标准");
  expect(systemPromptFor("confirmed")).toContain("严格确认标准");
  expect(systemPromptFor("confirmed")).toContain("宁可漏报，不要猜测");
  expect(systemPromptFor("confirmed")).not.toContain("verification 字段");
  expect(systemPromptFor("confirmed-gated")).toContain("verification 字段");
  expect(systemPromptFor("confirmed-gated")).toContain('status 必须为 "confirmed"');
  expect(systemPromptFor("confirmed-gated")).not.toBe(systemPromptFor("confirmed"));
  expect(systemPromptFor("confirmed-gated")).not.toBe(SYSTEM_PROMPT);
});
