import { expect, test } from "vitest";
import {
  CANDIDATES_PHASE_INDEX,
  MR_BALANCED_PHASE5_SCOPE,
  MR_COMBO_PHASE5_SCOPE,
  MR_PRECISION_BROAD_PHASE5_SCOPE,
  MR_PRECISION_NEUTRAL_PHASE5_SCOPE,
  MR_PRECISION_PHASE5_SCOPE,
  MR_PRECISION_PHASE6_VERDICT,
  MR_RECALL_PHASE5_SCOPE,
  MR_RECALL_PHASE6_VERDICT,
  MR_SALIENCE_1A_CONFIDENCE_LINE,
  MR_SALIENCE_1A_PHASE5_SCOPE,
  MR_SALIENCE_1A_REPORT_GRANULARITY,
  MR_SALIENCE_1B_CONFIDENCE_LINE,
  MR_SALIENCE_1B_PHASE5_SCOPE,
  MR_SALIENCE_1B_REPORT_GRANULARITY,
  MR_PRECISION_CONFIDENCE_FIELD_LINE,
  PHASE_COUNT,
  PHASE_INSTRUCTIONS,
  PHASE_ORDER,
  SCAN_BALANCED_PHASE5_SCOPE,
  SCAN_PHASE_INSTRUCTIONS,
  SCAN_PHASE_ORDER,
  SCAN_PRECISION_PHASE5_SCOPE,
  SCAN_PRECISION_PHASE6_VERDICT,
  SCAN_RECALL_PHASE5_SCOPE,
  SCAN_RELAXED_PHASE6_VERDICT,
  buildPhaseInstruction,
  buildStageInstruction,
} from "./phases.js";

// 六阶段指令（中文原生，ADR-0090）：不再对 DSH 审计真源逐字节对照（ADR-0038）。
//
// 保留三条可独立判断的性质（阶段内容可演进，但骨架不能悄悄坏）：
// - 数量与命名序一一对应；
// - 每条以 `Phase N of 6 - <name>.` 起头（模型按此识别当前阶段）；
// - 每条都要求「只回一个 JSON 对象」（阶段解析器的前提）。
test("六阶段指令与命名序一一对应", () => {
  expect(PHASE_INSTRUCTIONS).toHaveLength(6);
  expect(PHASE_ORDER).toHaveLength(PHASE_INSTRUCTIONS.length);
  expect(PHASE_COUNT).toBe(6);
});

test("每条指令以 `Phase N of 6 - <name>.` 起头", () => {
  PHASE_INSTRUCTIONS.forEach((instruction, index) => {
    expect(instruction.startsWith(`Phase ${index + 1} of 6 - ${PHASE_ORDER[index]}.\n`)).toBe(true);
  });
});

test("每条指令都要求以单个 JSON 对象回复（ADR-0090 中文措辞）", () => {
  for (const instruction of PHASE_INSTRUCTIONS) {
    expect(instruction).toContain("只回一个 JSON 对象：");
  }
});

test("Phase 5（MR / repo）都要求 tips 用简单直白的中文（ADR-0127）", () => {
  for (const instruction of [
    PHASE_INSTRUCTIONS[CANDIDATES_PHASE_INDEX],
    SCAN_PHASE_INSTRUCTIONS[CANDIDATES_PHASE_INDEX],
  ]) {
    expect(instruction).toContain("用简单直白的中文");
    expect(instruction).toContain("先一句话说清");
    expect(instruction).toContain("不堆术语");
    expect(instruction).toContain("关键证据不能省");
    expect(instruction).toContain("可复核的最小失败路径");
  }
});

test("Phase 5（MR / repo）都要求 evidence 使用标准行号+逐字代码格式", () => {
  for (const instruction of [
    PHASE_INSTRUCTIONS[CANDIDATES_PHASE_INDEX],
    SCAN_PHASE_INSTRUCTIONS[CANDIDATES_PHASE_INDEX],
  ]) {
    expect(instruction).toContain('<仓库相对路径>:<行号>[-<结束行>] — <逐字复制的代码片段>');
    expect(instruction).toContain("代码必须逐字来自当前文件原文");
    expect(instruction).toContain("行号用当前文件真实行号");
  }
});

test("Phase 5 示例演示两条候选的数组边界", () => {
  for (const instruction of [
    PHASE_INSTRUCTIONS[CANDIDATES_PHASE_INDEX],
    SCAN_PHASE_INSTRUCTIONS[CANDIDATES_PHASE_INDEX],
  ]) {
    expect(instruction).toContain("两条候选");
    expect(instruction).toContain('},{"id":"F002"');
    expect(instruction).toContain("每个对象只出现一次 id");
  }
});

// S-01（exp-stability）：跨文件/同文件多位置不折叠 + 逐文件过一遍的义务。
// 依据：21+ 会话诊断——模型自发把镜像重复代码合并进一个文件报（lvgl style.c ↔
// obj_parser），普查 B+A2 桶占 miss 的 27–31%；措辞对齐 OCR 的正向义务表述。
test("Phase 5（MR / repo）要求逐文件报告，不折叠跨文件或同文件多位置重复（S-01）", () => {
  for (const instruction of [
    PHASE_INSTRUCTIONS[CANDIDATES_PHASE_INDEX],
    SCAN_PHASE_INSTRUCTIONS[CANDIDATES_PHASE_INDEX],
  ]) {
    expect(instruction).toContain("每个文件位置各报一条候选");
    expect(instruction).toContain("不得因为另一个文件已报而省略本文件");
    expect(instruction).toContain("不得把跨文件重复折叠成一条");
    expect(instruction).toContain("同一文件内不同位置的问题也各报一条");
    expect(instruction).toContain("都单独过过一遍");
    expect(instruction).toContain("不是跳过它的理由");
  }
});

test("测试文件提示只挂在 Phase 5，其余阶段逐字节等于原指令", () => {
  PHASE_INSTRUCTIONS.forEach((instruction, index) => {
    const skipped = buildPhaseInstruction(index, true);
    const included = buildPhaseInstruction(index, false);
    if (index === CANDIDATES_PHASE_INDEX) {
      expect(skipped).toContain("测试文件已按配置从本 diff 中剔除");
      expect(skipped).toContain("testdata 目录");
      expect(skipped).not.toContain("testdata/测试基线");
      expect(included).toContain("测试文件已按配置包含在本 diff 中");
      expect(skipped.startsWith(instruction)).toBe(true);
      expect(included.startsWith(instruction)).toBe(true);
    } else {
      expect(skipped).toBe(instruction);
      expect(included).toBe(instruction);
    }
  });
});

test("compact：Phase 1 合并风险分级、Phase 3 允许空 neededContext，其余阶段不变", () => {
  for (let index = 0; index < PHASE_COUNT; index += 1) {
    const compact = buildStageInstruction(index, false, "compact");
    if (index === 0) {
      expect(compact.startsWith(`Phase 1 of 6 - ${PHASE_ORDER[0]}.\n`)).toBe(true);
      expect(compact).toContain('"riskClass"');
      expect(compact).toContain("不要调用工具");
      expect(compact).toContain('"summary"');
    } else if (index === 2) {
      expect(compact.startsWith(`Phase 3 of 6 - ${PHASE_ORDER[2]}.\n`)).toBe(true);
      expect(compact).toContain("neededContext 返回空数组");
    } else {
      expect(compact).toBe(buildPhaseInstruction(index, false));
    }
  }
});

test("repo 模式：scan 六阶段与命名序一一对应，且不带 MR 变更语义", () => {
  expect(SCAN_PHASE_INSTRUCTIONS).toHaveLength(6);
  expect(SCAN_PHASE_ORDER).toHaveLength(6);
  SCAN_PHASE_INSTRUCTIONS.forEach((instruction, index) => {
    expect(instruction.startsWith(`Phase ${index + 1} of 6 - ${SCAN_PHASE_ORDER[index]}.`)).toBe(
      true,
    );
    expect(instruction).toContain("只回一个 JSON 对象：");
    expect(instruction).not.toContain("本次 diff");
    expect(instruction).not.toContain("本次变更引入");
    // compact / 测试文件提示都不应把 MR 指令混进 repo 模式。
    expect(buildStageInstruction(index, true, "compact", "repo")).toBe(instruction);
  });
});

// ---- 检视优先级（ADR-0155）----

test("priority：MR precision 五参调用与四参缺省逐字节一致", () => {
  for (let index = 0; index < PHASE_COUNT; index += 1) {
    expect(buildStageInstruction(index, false, "off", "diff", "precision")).toBe(
      buildStageInstruction(index, false, "off", "diff"),
    );
    expect(buildStageInstruction(index, false, "compact", "diff", "precision")).toBe(
      buildStageInstruction(index, false, "compact", "diff"),
    );
  }
});

test("priority：MR balanced 只换 Phase 5 范围句", () => {
  for (let index = 0; index < PHASE_COUNT; index += 1) {
    const precision = buildStageInstruction(index, false, "off", "diff", "precision");
    const balanced = buildStageInstruction(index, false, "off", "diff", "balanced");
    if (index === CANDIDATES_PHASE_INDEX) {
      expect(balanced).toContain(MR_BALANCED_PHASE5_SCOPE);
      expect(balanced).not.toContain(MR_PRECISION_PHASE5_SCOPE);
      expect(balanced.replace(MR_BALANCED_PHASE5_SCOPE, MR_PRECISION_PHASE5_SCOPE)).toBe(
        precision,
      );
    } else {
      expect(balanced).toBe(precision);
    }
  }
});

test("priority：MR recall 换 Phase 5/6，且不加 A3", () => {
  const phase5 = buildStageInstruction(CANDIDATES_PHASE_INDEX, false, "off", "diff", "recall");
  const phase6 = buildStageInstruction(5, false, "off", "diff", "recall");
  expect(phase5).toContain(MR_RECALL_PHASE5_SCOPE);
  expect(phase5).not.toContain(MR_PRECISION_PHASE5_SCOPE);
  expect(phase6).toContain(MR_RECALL_PHASE6_VERDICT);
  expect(phase6).not.toContain(MR_PRECISION_PHASE6_VERDICT);
  for (const index of [0, 1, 2, 3]) {
    expect(buildStageInstruction(index, false, "off", "diff", "recall")).toBe(
      buildStageInstruction(index, false, "off", "diff", "precision"),
    );
  }
  expect(phase5.replace(MR_RECALL_PHASE5_SCOPE, MR_PRECISION_PHASE5_SCOPE)).toBe(
    buildStageInstruction(CANDIDATES_PHASE_INDEX, false, "off", "diff", "precision"),
  );
  expect(phase6.replace(MR_RECALL_PHASE6_VERDICT, MR_PRECISION_PHASE6_VERDICT)).toBe(
    buildStageInstruction(5, false, "off", "diff", "precision"),
  );
});

test("priority：repo precision 双冻结；balanced/recall 换 Phase 5 + Phase 6 定性判据", () => {
  for (let index = 0; index < PHASE_COUNT; index += 1) {
    const precision = buildStageInstruction(index, false, "off", "repo", "precision");
    expect(precision).toBe(SCAN_PHASE_INSTRUCTIONS[index]);
    const balanced = buildStageInstruction(index, false, "off", "repo", "balanced");
    const recall = buildStageInstruction(index, false, "off", "repo", "recall");
    if (index === CANDIDATES_PHASE_INDEX) {
      expect(balanced).toContain(SCAN_BALANCED_PHASE5_SCOPE);
      expect(recall).toContain(SCAN_RECALL_PHASE5_SCOPE);
      expect(balanced).not.toContain(SCAN_PRECISION_PHASE5_SCOPE);
      expect(recall).not.toContain(SCAN_PRECISION_PHASE5_SCOPE);
    } else if (index === 5) {
      for (const variant of [balanced, recall]) {
        expect(variant).toContain(SCAN_RELAXED_PHASE6_VERDICT);
        expect(variant).not.toContain(SCAN_PRECISION_PHASE6_VERDICT);
        expect(
          variant.replace(SCAN_RELAXED_PHASE6_VERDICT, SCAN_PRECISION_PHASE6_VERDICT),
        ).toBe(precision);
      }
    } else {
      expect(balanced).toBe(precision);
      expect(recall).toBe(precision);
    }
  }
});

test("priority：六档 Phase 5 指令两两互异（防假配置值）", () => {
  const variants = [];
  for (const reviewMode of ["diff", "repo"] as const) {
    for (const priority of ["precision", "balanced", "recall"] as const) {
      variants.push(
        buildStageInstruction(CANDIDATES_PHASE_INDEX, false, "off", reviewMode, priority),
      );
    }
  }
  expect(new Set(variants).size).toBe(6);
});

test("RM-02 combo：仅 balanced + 实验键生效，只换 Phase 5 类型闸句", () => {
  const balanced = buildStageInstruction(
    CANDIDATES_PHASE_INDEX,
    false,
    "off",
    "diff",
    "balanced",
  );
  const combo = buildStageInstruction(
    CANDIDATES_PHASE_INDEX,
    false,
    "off",
    "diff",
    "balanced",
    "combo-type-gate",
  );
  expect(combo).toContain(MR_COMBO_PHASE5_SCOPE);
  expect(combo).not.toBe(balanced);
  expect(combo.replace(MR_COMBO_PHASE5_SCOPE, MR_BALANCED_PHASE5_SCOPE)).toBe(balanced);
  expect(combo).toContain("允许报告测试缺失");
  expect(combo).toContain("由本次变更引入或加重");

  for (const index of [0, 1, 2, 3, 5]) {
    expect(
      buildStageInstruction(index, false, "off", "diff", "balanced", "combo-type-gate"),
    ).toBe(buildStageInstruction(index, false, "off", "diff", "balanced"));
  }
  expect(
    buildStageInstruction(
      CANDIDATES_PHASE_INDEX,
      false,
      "off",
      "diff",
      "precision",
      "combo-type-gate",
    ),
  ).toBe(buildStageInstruction(CANDIDATES_PHASE_INDEX, false, "off", "diff", "precision"));
});


test("salience-1a：仅 balanced + 实验键生效，替换 Phase 5 范围/粒度/confidence 句", () => {
  const balanced = buildStageInstruction(
    CANDIDATES_PHASE_INDEX,
    false,
    "off",
    "diff",
    "balanced",
  );
  const variant = buildStageInstruction(
    CANDIDATES_PHASE_INDEX,
    false,
    "off",
    "diff",
    "balanced",
    "salience-1a",
  );
  expect(variant).toContain(MR_SALIENCE_1A_PHASE5_SCOPE);
  expect(variant).toContain(MR_SALIENCE_1A_REPORT_GRANULARITY);
  expect(variant).toContain(MR_SALIENCE_1A_CONFIDENCE_LINE);
  expect(variant).not.toContain(MR_BALANCED_PHASE5_SCOPE);
  expect(variant).not.toContain("每个文件位置各报一条候选");
  expect(variant).not.toBe(balanced);
  expect(variant).toContain("宁缺毋滥");
  expect(variant).not.toContain("不要因存疑而不报");

  for (const index of [0, 1, 2, 3, 5]) {
    expect(
      buildStageInstruction(index, false, "off", "diff", "balanced", "salience-1a"),
    ).toBe(buildStageInstruction(index, false, "off", "diff", "balanced"));
  }
  for (const priority of ["precision", "recall"] as const) {
    expect(
      buildStageInstruction(
        CANDIDATES_PHASE_INDEX,
        false,
        "off",
        "diff",
        priority,
        "salience-1a",
      ),
    ).toBe(buildStageInstruction(CANDIDATES_PHASE_INDEX, false, "off", "diff", priority));
  }
  expect(
    buildStageInstruction(
      CANDIDATES_PHASE_INDEX,
      false,
      "off",
      "repo",
      "balanced",
      "salience-1a",
    ),
  ).toBe(buildStageInstruction(CANDIDATES_PHASE_INDEX, false, "off", "repo", "balanced"));
});

test("salience-1b：仅 balanced + 实验键生效，保留合并与 confidence 句但取消低置信度硬抑制", () => {
  const variant = buildStageInstruction(
    CANDIDATES_PHASE_INDEX,
    false,
    "off",
    "diff",
    "balanced",
    "salience-1b",
  );
  expect(variant).toContain(MR_SALIENCE_1B_PHASE5_SCOPE);
  expect(variant).toContain(MR_SALIENCE_1B_REPORT_GRANULARITY);
  expect(variant).toContain(MR_SALIENCE_1B_CONFIDENCE_LINE);
  expect(variant).not.toContain(MR_BALANCED_PHASE5_SCOPE);
  expect(variant).not.toContain("低于 0.5 或没有具体失败路径不要报");
  expect(variant).not.toContain("每个文件位置各报一条候选");
  expect(variant).not.toContain("维护者知道后会要求修改");
  expect(variant).toContain("不要因存疑而不报");
  expect(variant).toContain("同一根因出现在多个文件");

  for (const index of [0, 1, 2, 3, 5]) {
    expect(
      buildStageInstruction(index, false, "off", "diff", "balanced", "salience-1b"),
    ).toBe(buildStageInstruction(index, false, "off", "diff", "balanced"));
  }
  for (const priority of ["precision", "recall"] as const) {
    expect(
      buildStageInstruction(
        CANDIDATES_PHASE_INDEX,
        false,
        "off",
        "diff",
        priority,
        "salience-1b",
      ),
    ).toBe(buildStageInstruction(CANDIDATES_PHASE_INDEX, false, "off", "diff", priority));
  }
  expect(
    buildStageInstruction(
      CANDIDATES_PHASE_INDEX,
      false,
      "off",
      "repo",
      "balanced",
      "salience-1b",
    ),
  ).toBe(buildStageInstruction(CANDIDATES_PHASE_INDEX, false, "off", "repo", "balanced"));
});

test("precision-confidence：仅 precision + 实验键替换 Phase 5 confidence 句，保留 P 档范围与粒度", () => {
  const precision = buildStageInstruction(
    CANDIDATES_PHASE_INDEX,
    false,
    "off",
    "diff",
    "precision",
  );
  const variant = buildStageInstruction(
    CANDIDATES_PHASE_INDEX,
    false,
    "off",
    "diff",
    "precision",
    "precision-confidence",
  );
  expect(variant).toContain(MR_PRECISION_CONFIDENCE_FIELD_LINE);
  expect(variant).not.toContain("- confidence: 0 到 1 之间的数字（不是百分比字符串）");
  expect(variant).toContain(MR_PRECISION_PHASE5_SCOPE);
  expect(variant).not.toContain("宁缺毋滥");
  expect(variant).toContain("每个文件位置各报一条候选");
  expect(variant.replace(MR_PRECISION_CONFIDENCE_FIELD_LINE, "- confidence: 0 到 1 之间的数字（不是百分比字符串）")).toBe(precision);
  for (const index of [0, 1, 2, 3, 5]) {
    expect(
      buildStageInstruction(index, false, "off", "diff", "precision", "precision-confidence"),
    ).toBe(buildStageInstruction(index, false, "off", "diff", "precision"));
  }
  for (const priority of ["balanced", "recall"] as const) {
    expect(
      buildStageInstruction(CANDIDATES_PHASE_INDEX, false, "off", "diff", priority, "precision-confidence"),
    ).toBe(buildStageInstruction(CANDIDATES_PHASE_INDEX, false, "off", "diff", priority));
  }
  expect(
    buildStageInstruction(CANDIDATES_PHASE_INDEX, false, "off", "repo", "precision", "precision-confidence"),
  ).toBe(buildStageInstruction(CANDIDATES_PHASE_INDEX, false, "off", "repo", "precision"));
});

test("precision-broad-scope：仅 diff + precision + 实验键替换 Phase 5 范围句，其余阶段与档位不变", () => {
  const precision = buildStageInstruction(
    CANDIDATES_PHASE_INDEX,
    false,
    "off",
    "diff",
    "precision",
  );
  const variant = buildStageInstruction(
    CANDIDATES_PHASE_INDEX,
    false,
    "off",
    "diff",
    "precision",
    "precision-broad-scope",
  );
  expect(variant).toContain(MR_PRECISION_BROAD_PHASE5_SCOPE);
  expect(variant).not.toContain(MR_PRECISION_PHASE5_SCOPE);
  expect(variant).toContain("测试缺失、文档/注释/命名/格式");
  expect(variant).not.toContain("且有具体失败场景的问题");
  expect(variant).not.toContain("不要报测试缺失、文档/注释/命名/格式类建议");
  expect(variant).toContain("不要报“仓库里本来存在”的问题");
  expect(variant).toContain("每个文件位置各报一条候选");
  expect(variant.replace(MR_PRECISION_BROAD_PHASE5_SCOPE, MR_PRECISION_PHASE5_SCOPE)).toBe(
    precision,
  );
  for (const index of [0, 1, 2, 3, 5]) {
    expect(
      buildStageInstruction(index, false, "off", "diff", "precision", "precision-broad-scope"),
    ).toBe(buildStageInstruction(index, false, "off", "diff", "precision"));
  }
  for (const priority of ["balanced", "recall"] as const) {
    expect(
      buildStageInstruction(
        CANDIDATES_PHASE_INDEX,
        false,
        "off",
        "diff",
        priority,
        "precision-broad-scope",
      ),
    ).toBe(buildStageInstruction(CANDIDATES_PHASE_INDEX, false, "off", "diff", priority));
  }
  expect(
    buildStageInstruction(
      CANDIDATES_PHASE_INDEX,
      false,
      "off",
      "repo",
      "precision",
      "precision-broad-scope",
    ),
  ).toBe(buildStageInstruction(CANDIDATES_PHASE_INDEX, false, "off", "repo", "precision"));
});

test("precision-neutral-scope：仅 diff + precision + 实验键替换 Phase 5 范围句，只去禁止不列举类别", () => {
  const precision = buildStageInstruction(
    CANDIDATES_PHASE_INDEX,
    false,
    "off",
    "diff",
    "precision",
  );
  const variant = buildStageInstruction(
    CANDIDATES_PHASE_INDEX,
    false,
    "off",
    "diff",
    "precision",
    "precision-neutral-scope",
  );
  expect(variant).toContain(MR_PRECISION_NEUTRAL_PHASE5_SCOPE);
  expect(variant).not.toContain(MR_PRECISION_PHASE5_SCOPE);
  expect(variant).not.toContain("不要报测试缺失、文档/注释/命名/格式类建议");
  expect(variant).not.toContain("测试缺失");
  expect(variant).not.toContain("可维护性与设计改进建议");
  expect(variant).not.toContain("且有具体失败场景的问题");
  expect(variant).toContain("说明判断依据");
  expect(variant).toContain("不要报“仓库里本来存在”的问题");
  expect(variant).toContain("每个文件位置各报一条候选");
  expect(variant.replace(MR_PRECISION_NEUTRAL_PHASE5_SCOPE, MR_PRECISION_PHASE5_SCOPE)).toBe(
    precision,
  );
  for (const index of [0, 1, 2, 3, 5]) {
    expect(
      buildStageInstruction(
        index,
        false,
        "off",
        "diff",
        "precision",
        "precision-neutral-scope",
      ),
    ).toBe(buildStageInstruction(index, false, "off", "diff", "precision"));
  }
  for (const priority of ["balanced", "recall"] as const) {
    expect(
      buildStageInstruction(
        CANDIDATES_PHASE_INDEX,
        false,
        "off",
        "diff",
        priority,
        "precision-neutral-scope",
      ),
    ).toBe(buildStageInstruction(CANDIDATES_PHASE_INDEX, false, "off", "diff", priority));
  }
  expect(
    buildStageInstruction(
      CANDIDATES_PHASE_INDEX,
      false,
      "off",
      "repo",
      "precision",
      "precision-neutral-scope",
    ),
  ).toBe(buildStageInstruction(CANDIDATES_PHASE_INDEX, false, "off", "repo", "precision"));
});

