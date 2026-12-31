import { expect, test } from "vitest";
import { PHASE_ORDER, SCAN_PHASE_ORDER } from "../loop/phases.js";
import {
  BALANCED_SYSTEM_PROMPT,
  BASE_P3_TAIL,
  COMBO_SYSTEM_PROMPT,
  CONFIDENCE_RUBRIC,
  CONFIDENCE_RUBRIC_1B,
  CONFIDENCE_RUBRIC_PRECISION,
  MR_SALIENCE_1A_SCOPE,
  MR_SALIENCE_1B_SCOPE,
  SALIENCE_1A_SYSTEM_PROMPT,
  SALIENCE_1B_SYSTEM_PROMPT,
  PRECISION_CONFIDENCE_SYSTEM_PROMPT,
  MR_BALANCED_SCOPE,
  MR_COMBO_SCOPE,
  MR_PRECISION_BROAD_SCOPE,
  MR_PRECISION_NEUTRAL_SCOPE,
  MR_PRECISION_SCOPE,
  MR_RECALL_SCOPE,
  PRECISION_BROAD_SYSTEM_PROMPT,
  PRECISION_NEUTRAL_SYSTEM_PROMPT,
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

test("两份系统提示都要求 evidence 使用标准行号+逐字代码格式", () => {
  for (const prompt of [SYSTEM_PROMPT, SCAN_SYSTEM_PROMPT, BALANCED_SYSTEM_PROMPT, SCAN_BALANCED_SYSTEM_PROMPT]) {
    expect(prompt).toContain("## 证据格式（evidence）");
    expect(prompt).toContain("<仓库相对路径>:<行号>[-<结束行>] — <逐字复制的代码片段>");
    expect(prompt).toContain("不要改写、概括、翻译");
  }
  expect(SYSTEM_PROMPT).toContain("应用本次变更后的文件（head 侧）逐字复制");
  expect(SCAN_SYSTEM_PROMPT).toContain("从仓库文件原文逐字复制");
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


test("salience-1a：仅 diff + balanced + 实验键生效，替换范围句与 confidence 刻度", () => {
  expect(systemPromptFor("diff", "balanced", "salience-1a")).toBe(SALIENCE_1A_SYSTEM_PROMPT);
  expect(systemPromptFor("diff", "precision", "salience-1a")).toBe(SYSTEM_PROMPT);
  expect(systemPromptFor("diff", "recall", "salience-1a")).toBe(RECALL_SYSTEM_PROMPT);
  expect(systemPromptFor("repo", "balanced", "salience-1a")).toBe(
    SCAN_BALANCED_SYSTEM_PROMPT,
  );
  expect(SALIENCE_1A_SYSTEM_PROMPT).toContain(MR_SALIENCE_1A_SCOPE);
  expect(SALIENCE_1A_SYSTEM_PROMPT).toContain(CONFIDENCE_RUBRIC);
  expect(SALIENCE_1A_SYSTEM_PROMPT).not.toContain(MR_BALANCED_SCOPE);
  expect(SALIENCE_1A_SYSTEM_PROMPT).not.toContain(PRIORITY_SEVERITY_TAIL);
  expect(SALIENCE_1A_SYSTEM_PROMPT).toContain(BASE_P3_TAIL);
  expect(
    SALIENCE_1A_SYSTEM_PROMPT
      .replace(MR_SALIENCE_1A_SCOPE, MR_PRECISION_SCOPE)
      .replace(CONFIDENCE_RUBRIC, "- confidence: 0 到 1 之间的数字"),
  ).toBe(SYSTEM_PROMPT);
});

test("salience-1b：仅 diff + balanced + 实验键生效，放宽高信号口径且取消 <0.5 硬抑制", () => {
  expect(systemPromptFor("diff", "balanced", "salience-1b")).toBe(SALIENCE_1B_SYSTEM_PROMPT);
  expect(systemPromptFor("diff", "precision", "salience-1b")).toBe(SYSTEM_PROMPT);
  expect(systemPromptFor("diff", "recall", "salience-1b")).toBe(RECALL_SYSTEM_PROMPT);
  expect(systemPromptFor("repo", "balanced", "salience-1b")).toBe(
    SCAN_BALANCED_SYSTEM_PROMPT,
  );
  expect(SALIENCE_1B_SYSTEM_PROMPT).toContain(MR_SALIENCE_1B_SCOPE);
  expect(SALIENCE_1B_SYSTEM_PROMPT).toContain(CONFIDENCE_RUBRIC_1B);
  expect(SALIENCE_1B_SYSTEM_PROMPT).not.toContain(MR_BALANCED_SCOPE);
  expect(SALIENCE_1B_SYSTEM_PROMPT).not.toContain("低于 0.5 不报");
  expect(SALIENCE_1B_SYSTEM_PROMPT).not.toContain("维护者知道后会要求修改");
  expect(SALIENCE_1B_SYSTEM_PROMPT).not.toContain(PRIORITY_SEVERITY_TAIL);
  expect(
    SALIENCE_1B_SYSTEM_PROMPT
      .replace(MR_SALIENCE_1B_SCOPE, MR_PRECISION_SCOPE)
      .replace(CONFIDENCE_RUBRIC_1B, "- confidence: 0 到 1 之间的数字"),
  ).toBe(SYSTEM_PROMPT);
});

test("precision-confidence：仅 diff + precision + 实验键生效，只替换 confidence 刻度", () => {
  expect(systemPromptFor("diff", "precision", "precision-confidence")).toBe(
    PRECISION_CONFIDENCE_SYSTEM_PROMPT,
  );
  expect(systemPromptFor("diff", "balanced", "precision-confidence")).toBe(
    BALANCED_SYSTEM_PROMPT,
  );
  expect(systemPromptFor("diff", "recall", "precision-confidence")).toBe(RECALL_SYSTEM_PROMPT);
  expect(systemPromptFor("repo", "precision", "precision-confidence")).toBe(SCAN_SYSTEM_PROMPT);
  expect(PRECISION_CONFIDENCE_SYSTEM_PROMPT).toContain(CONFIDENCE_RUBRIC_PRECISION);
  expect(PRECISION_CONFIDENCE_SYSTEM_PROMPT).toContain(MR_PRECISION_SCOPE);
  expect(PRECISION_CONFIDENCE_SYSTEM_PROMPT).not.toContain(MR_SALIENCE_1A_SCOPE);
  expect(PRECISION_CONFIDENCE_SYSTEM_PROMPT).not.toContain(MR_SALIENCE_1B_SCOPE);
  expect(PRECISION_CONFIDENCE_SYSTEM_PROMPT).not.toContain("宁缺毋滥");
  expect(
    PRECISION_CONFIDENCE_SYSTEM_PROMPT.replace(
      CONFIDENCE_RUBRIC_PRECISION,
      "- confidence: 0 到 1 之间的数字",
    ),
  ).toBe(SYSTEM_PROMPT);
});

test("precision-broad-scope：仅 diff + precision + 实验键生效，放宽范围句且默认 prompt 不变", () => {
  expect(systemPromptFor("diff", "precision", "precision-broad-scope")).toBe(
    PRECISION_BROAD_SYSTEM_PROMPT,
  );
  expect(systemPromptFor("diff", "balanced", "precision-broad-scope")).toBe(
    BALANCED_SYSTEM_PROMPT,
  );
  expect(systemPromptFor("diff", "recall", "precision-broad-scope")).toBe(RECALL_SYSTEM_PROMPT);
  expect(systemPromptFor("repo", "precision", "precision-broad-scope")).toBe(SCAN_SYSTEM_PROMPT);
  expect(systemPromptFor("diff", "precision", "none")).toBe(SYSTEM_PROMPT);
  expect(PRECISION_BROAD_SYSTEM_PROMPT).toContain(MR_PRECISION_BROAD_SCOPE);
  expect(PRECISION_BROAD_SYSTEM_PROMPT).not.toContain(MR_PRECISION_SCOPE);
  expect(PRECISION_BROAD_SYSTEM_PROMPT).toContain("测试缺失、文档/注释/命名/格式");
  expect(PRECISION_BROAD_SYSTEM_PROMPT).toContain("能给出具体触发场景或失败后果时一并说明");
  expect(PRECISION_BROAD_SYSTEM_PROMPT).toContain("不要报“仓库里本来存在”的问题");
  expect(PRECISION_BROAD_SYSTEM_PROMPT.replace(MR_PRECISION_BROAD_SCOPE, MR_PRECISION_SCOPE)).toBe(
    SYSTEM_PROMPT,
  );
  // 默认 base 仍逐字保持旧口径。
  expect(SYSTEM_PROMPT).toContain(MR_PRECISION_SCOPE);
  expect(SYSTEM_PROMPT).toContain("不要报测试缺失、文档/注释/命名/格式类建议");
});

test("precision-neutral-scope：仅 diff + precision + 实验键生效，只去禁止、不列举类别", () => {
  expect(systemPromptFor("diff", "precision", "precision-neutral-scope")).toBe(
    PRECISION_NEUTRAL_SYSTEM_PROMPT,
  );
  expect(systemPromptFor("diff", "balanced", "precision-neutral-scope")).toBe(
    BALANCED_SYSTEM_PROMPT,
  );
  expect(systemPromptFor("diff", "recall", "precision-neutral-scope")).toBe(RECALL_SYSTEM_PROMPT);
  expect(systemPromptFor("repo", "precision", "precision-neutral-scope")).toBe(SCAN_SYSTEM_PROMPT);
  expect(PRECISION_NEUTRAL_SYSTEM_PROMPT).toContain(MR_PRECISION_NEUTRAL_SCOPE);
  expect(PRECISION_NEUTRAL_SYSTEM_PROMPT).not.toContain(MR_PRECISION_SCOPE);
  expect(PRECISION_NEUTRAL_SYSTEM_PROMPT).not.toContain("不要报测试缺失、文档/注释/命名/格式类建议");
  for (const category of ["测试缺失", "文档/注释/命名/格式", "可维护性与设计改进建议"]) {
    expect(PRECISION_NEUTRAL_SYSTEM_PROMPT).not.toContain(category);
  }
  expect(PRECISION_NEUTRAL_SYSTEM_PROMPT).toContain("说明判断依据");
  expect(PRECISION_NEUTRAL_SYSTEM_PROMPT).toContain("能给出具体触发场景或失败后果时一并说明");
  expect(PRECISION_NEUTRAL_SYSTEM_PROMPT).toContain("不要报“仓库里本来存在”的问题");
  expect(PRECISION_NEUTRAL_SYSTEM_PROMPT.replace(MR_PRECISION_NEUTRAL_SCOPE, MR_PRECISION_SCOPE)).toBe(
    SYSTEM_PROMPT,
  );
});

