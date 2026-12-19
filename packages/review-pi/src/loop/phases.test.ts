import { expect, test } from "vitest";
import {
  CANDIDATES_PHASE_INDEX,
  PHASE_COUNT,
  PHASE_INSTRUCTIONS,
  PHASE_ORDER,
  RECALL_PHASE_INSTRUCTIONS,
  RECALL_NEUTRAL_PHASE_INSTRUCTIONS,
  SCAN_PHASE_INSTRUCTIONS,
  SCAN_PHASE_ORDER,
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

test("测试文件提示只挂在 Phase 5，其余阶段逐字节等于原指令", () => {
  PHASE_INSTRUCTIONS.forEach((instruction, index) => {
    const skipped = buildPhaseInstruction(index, true);
    const included = buildPhaseInstruction(index, false);
    if (index === CANDIDATES_PHASE_INDEX) {
      expect(skipped).toContain("测试文件已按配置从本 diff 中剔除");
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

test("C-13 promptMode：default 不变，recall 只改 Phase 5/6 的范围句", () => {
  expect(RECALL_PHASE_INSTRUCTIONS).toHaveLength(PHASE_INSTRUCTIONS.length);
  for (let index = 0; index < PHASE_COUNT; index += 1) {
    const original = PHASE_INSTRUCTIONS[index] ?? "";
    const recall = RECALL_PHASE_INSTRUCTIONS[index] ?? "";
    if (index === 4 || index === 5) {
      expect(recall).not.toBe(original);
    } else {
      expect(recall).toBe(original);
    }
  }
  expect(buildPhaseInstruction(4, false, "default")).toBe(buildPhaseInstruction(4, false));
  expect(buildPhaseInstruction(4, false, "recall")).toContain("允许报告任何类型");
  expect(buildPhaseInstruction(5, false, "recall")).not.toContain("不是本次变更引入或加重");
  expect(buildStageInstruction(4, false, "off", "diff", "recall")).toBe(
    buildPhaseInstruction(4, false, "recall"),
  );
  expect(buildStageInstruction(4, false, "off", "diff", "default")).toBe(
    buildPhaseInstruction(4, false, "default"),
  );
  // repo 模式不使用 MR recall 文案。
  expect(buildStageInstruction(4, false, "off", "repo", "recall")).toBe(
    SCAN_PHASE_INSTRUCTIONS[4],
  );
  expect(RECALL_NEUTRAL_PHASE_INSTRUCTIONS).toHaveLength(PHASE_INSTRUCTIONS.length);
  expect(buildPhaseInstruction(4, false, "recall-neutral")).not.toContain("允许报告任何类型");
  expect(buildPhaseInstruction(4, false, "recall-neutral")).not.toContain("测试缺失");
  expect(buildPhaseInstruction(4, false, "recall-neutral")).not.toContain("仓库里本来存在");
  expect(buildPhaseInstruction(5, false, "recall-neutral")).not.toContain(
    "不是本次变更引入或加重",
  );
  expect(buildStageInstruction(4, false, "off", "diff", "recall-neutral")).toBe(
    buildPhaseInstruction(4, false, "recall-neutral"),
  );
});

test("confirmed promptMode：只改 Phase 5/6，default 其余阶段字节不变", () => {
  for (let index = 0; index < PHASE_COUNT; index += 1) {
    const confirmed = buildPhaseInstruction(index, false, "confirmed");
    const original = PHASE_INSTRUCTIONS[index] ?? "";
    if (index === 4 || index === 5) {
      expect(confirmed).not.toBe(original);
    } else {
      expect(confirmed).toBe(original);
    }
  }
  expect(buildPhaseInstruction(4, false, "confirmed")).toContain("严格确认标准");
  expect(buildPhaseInstruction(5, false, "confirmed")).toContain("宁可漏报");
  expect(buildPhaseInstruction(4, false, "confirmed-gated")).toContain("verification");
  expect(buildPhaseInstruction(5, false, "confirmed-gated")).toContain("status 不是");
  expect(buildPhaseInstruction(4, false, "confirmed-gated")).not.toBe(
    buildPhaseInstruction(4, false, "confirmed"),
  );
});
