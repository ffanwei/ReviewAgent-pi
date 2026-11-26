import { expect, test } from "vitest";
import {
  CANDIDATES_PHASE_INDEX,
  PHASE_COUNT,
  PHASE_INSTRUCTIONS,
  PHASE_ORDER,
  buildPhaseInstruction,
  buildMultiRootCauseBrief,
  buildPerFileEnumerationBrief,
  buildPerHunkEnumerationBrief,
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

test("逐文件枚举只在多文件时生成 Phase 5 检查清单", () => {
  expect(buildPerFileEnumerationBrief([])).toBeUndefined();
  expect(buildPerFileEnumerationBrief([{ path: "src/A.java", hunks: 2 }])).toBeUndefined();
  const brief = buildPerFileEnumerationBrief([
    { path: "src/A.java", hunks: 2 },
    { path: "src/B.java", hunks: 1 },
  ]);
  expect(brief).toContain("逐文件枚举");
  expect(brief).toContain("src/A.java（2 个变更 hunk）");
  expect(brief).toContain("src/B.java（1 个变更 hunk）");
  expect(brief).toContain("逐文件检查不改变 Finding schema");
  expect(brief).not.toContain("fileVerdicts");
});

test("逐 hunk 回执列出文件与 hunk，并要求 candidate/no-issue", () => {
  expect(buildPerHunkEnumerationBrief([])).toBeUndefined();
  expect(buildPerHunkEnumerationBrief([{ path: "src/A.java", hunks: [] }])).toBeUndefined();
  const brief = buildPerHunkEnumerationBrief([
    {
      path: "src/A.java",
      hunks: [
        { index: 1, newStart: 10, newCount: 3 },
        { index: 2, newStart: 40, newCount: 1 },
      ],
    },
    { path: "src/B.java", hunks: [{ index: 1, newStart: 0, newCount: 0 }] },
  ]);
  expect(brief).toContain("逐 hunk 回执");
  expect(brief).toContain("2 个文件、3 个变更 hunk");
  expect(brief).toContain("hunk #1（新侧 10–12 行）");
  expect(brief).toContain("hunk #2（新侧 40–40 行）");
  expect(brief).toContain("新侧无行（删除）");
  expect(brief).toContain('"hunkReviews"');
  expect(brief).toContain('"status":"no-issue"');
  expect(brief).toContain("No Evidence, No Finding");
});

test("同 hunk 多根因枚举要求独立根因分别成条、不合并", () => {
  const brief = buildMultiRootCauseBrief();
  expect(brief).toContain("同 hunk 多根因枚举");
  expect(brief).toContain("所有相互独立的缺陷/风险根因");
  expect(brief).toContain("不同根因分别输出 candidate");
  expect(brief).toContain("不要合并成一条");
  expect(brief).toContain("不要在报出第一条后停止");
  expect(brief).toContain("同一根因的多个症状合并为一条");
  expect(brief).toContain("Finding schema 不变");
  expect(brief).not.toContain("no-issue");
});
