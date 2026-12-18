import { expect, test } from "vitest";
import { PHASE_ORDER, SCAN_PHASE_ORDER } from "../loop/phases.js";
import {
  BALANCED_SYSTEM_PROMPT,
  BASE_P3_TAIL,
  COMBO_SYSTEM_PROMPT,
  MR_BALANCED_SCOPE,
  MR_COMBO_SCOPE,
  MR_PRECISION_SCOPE,
  MR_RECALL_SCOPE,
  PRIORITY_SEVERITY_TAIL,
  RECALL_SYSTEM_PROMPT,
  SCAN_BALANCED_SCOPE,
  SCAN_BALANCED_SYSTEM_PROMPT,
  SCAN_PRECISION_SCOPE,
  SCAN_RECALL_SCOPE,
  SCAN_RECALL_SYSTEM_PROMPT,
  SCAN_SYSTEM_PROMPT,
  SYSTEM_PROMPT,
  systemPromptFor,
} from "./system-prompt.js";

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
    "tips.review / tips.suggestion:",
    "tips.subcategory:",
  ]) {
    expect(SCAN_SYSTEM_PROMPT).toContain(field);
  }
});

// ---- 检视优先级（ADR-0155）----

test("priority：六个变体两两互异，precision 双冻结", () => {
  expect(systemPromptFor("diff", "precision")).toBe(SYSTEM_PROMPT);
  expect(systemPromptFor("repo", "precision")).toBe(SCAN_SYSTEM_PROMPT);
  const all = [
    SYSTEM_PROMPT,
    BALANCED_SYSTEM_PROMPT,
    RECALL_SYSTEM_PROMPT,
    SCAN_SYSTEM_PROMPT,
    SCAN_BALANCED_SYSTEM_PROMPT,
    SCAN_RECALL_SYSTEM_PROMPT,
  ];
  expect(new Set(all).size).toBe(6);
  expect(systemPromptFor("diff", "balanced")).toBe(BALANCED_SYSTEM_PROMPT);
  expect(systemPromptFor("diff", "recall")).toBe(RECALL_SYSTEM_PROMPT);
  expect(systemPromptFor("repo", "balanced")).toBe(SCAN_BALANCED_SYSTEM_PROMPT);
  expect(systemPromptFor("repo", "recall")).toBe(SCAN_RECALL_SYSTEM_PROMPT);
});

test("priority：MR balanced/recall 往返回 base；recall 不加 A3", () => {
  expect(
    BALANCED_SYSTEM_PROMPT.replace(MR_BALANCED_SCOPE, MR_PRECISION_SCOPE).replace(
      PRIORITY_SEVERITY_TAIL,
      BASE_P3_TAIL,
    ),
  ).toBe(SYSTEM_PROMPT);
  expect(RECALL_SYSTEM_PROMPT.replace(MR_RECALL_SCOPE, MR_PRECISION_SCOPE)).toBe(
    SYSTEM_PROMPT,
  );
  expect(BALANCED_SYSTEM_PROMPT).toContain(PRIORITY_SEVERITY_TAIL);
  expect(RECALL_SYSTEM_PROMPT).not.toContain("存疑设计后果类候选");
});

test("priority：repo balanced/recall 往返回 scan base", () => {
  const variants = [
    [SCAN_BALANCED_SYSTEM_PROMPT, SCAN_BALANCED_SCOPE],
    [SCAN_RECALL_SYSTEM_PROMPT, SCAN_RECALL_SCOPE],
  ] as const;
  for (const [variant, scope] of variants) {
    expect(
      variant.replace(scope, SCAN_PRECISION_SCOPE).replace(
        PRIORITY_SEVERITY_TAIL,
        BASE_P3_TAIL,
      ),
    ).toBe(SCAN_SYSTEM_PROMPT);
    expect(variant).toContain(PRIORITY_SEVERITY_TAIL);
  }
});

test("priority：六变体都可安全装配（非空、无首尾空白、点名阶段）", () => {
  const cases = [
    [SYSTEM_PROMPT, PHASE_ORDER],
    [BALANCED_SYSTEM_PROMPT, PHASE_ORDER],
    [RECALL_SYSTEM_PROMPT, PHASE_ORDER],
    [SCAN_SYSTEM_PROMPT, SCAN_PHASE_ORDER],
    [SCAN_BALANCED_SYSTEM_PROMPT, SCAN_PHASE_ORDER],
    [SCAN_RECALL_SYSTEM_PROMPT, SCAN_PHASE_ORDER],
  ] as const;
  for (const [prompt, order] of cases) {
    expect(prompt.trim().length).toBeGreaterThan(0);
    expect(prompt).toBe(prompt.trim());
    for (const name of order) {
      expect(prompt).toContain(name);
    }
  }
});

test("RM-02 combo：仅 balanced + 实验键生效，类型闸放开、来源闸保留", () => {
  expect(systemPromptFor("diff", "balanced", "combo-type-gate")).toBe(COMBO_SYSTEM_PROMPT);
  expect(systemPromptFor("diff", "precision", "combo-type-gate")).toBe(SYSTEM_PROMPT);
  expect(systemPromptFor("diff", "recall", "combo-type-gate")).toBe(RECALL_SYSTEM_PROMPT);
  expect(systemPromptFor("repo", "balanced", "combo-type-gate")).toBe(
    SCAN_BALANCED_SYSTEM_PROMPT,
  );
  expect(COMBO_SYSTEM_PROMPT).toContain("允许报告测试缺失");
  expect(COMBO_SYSTEM_PROMPT).not.toContain("也不要报测试缺失");
  expect(COMBO_SYSTEM_PROMPT).toContain("由本次变更引入或加重");
  expect(COMBO_SYSTEM_PROMPT).toContain(PRIORITY_SEVERITY_TAIL);
  expect(COMBO_SYSTEM_PROMPT.replace(MR_COMBO_SCOPE, MR_BALANCED_SCOPE)).toBe(
    BALANCED_SYSTEM_PROMPT,
  );
});
