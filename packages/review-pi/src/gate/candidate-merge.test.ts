import { expect, test } from "vitest";
import { mergeSkillCandidates } from "./candidate-merge.js";

// 跨 skill 候选合并（ADR-0014 决策 9 / ADR-0110）：候选门之前按同根因语义
// 去重——同文件、同 category、行号 ±5，且 rule 相同或标题相似度 ≥ 0.5；
// CLI 顺序最先者胜出，被合并者计入 mergedCount，schema 非法者不参与。

function candidate(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "F001",
    severity: "P1",
    category: "CORRECTNESS",
    file: "src/Foo.java",
    line: 42,
    title: "Null dereference",
    description: "The value may be null at this call site.",
    evidence: ["method Foo.bar at src/Foo.java:42"],
    rule: "CORRECTNESS-001",
    confidence: 0.8,
    ...overrides,
  };
}

test("无 skill 批次时原样返回主候选", () => {
  const primary = [candidate(), candidate({ id: "F002", line: 50 })];
  const out = mergeSkillCandidates({ primary, batches: [] });
  expect(out.candidates).toEqual(primary);
  expect(out.mergedCounts).toEqual([]);
});

test("主候选在前，skill 候选按批次顺序追加", () => {
  const primary = [candidate()];
  const out = mergeSkillCandidates({
    primary,
    batches: [
      { skill: "a", candidates: [candidate({ id: "S001", line: 7 })] },
      { skill: "b", candidates: [candidate({ id: "S002", line: 60 })] },
    ],
  });
  expect(out.candidates.map((entry) => (entry as { id: string }).id)).toEqual(["F001", "S001", "S002"]);
  expect(out.mergedCounts).toEqual([0, 0]);
});

test("同 (file, line, category) 且同 rule 的 skill 候选被主候选合并", () => {
  const out = mergeSkillCandidates({
    primary: [candidate()],
    batches: [{ skill: "a", candidates: [candidate({ id: "S001", title: "same spot, other words" })] }],
  });
  expect(out.candidates).toHaveLength(1);
  expect((out.candidates[0] as { id: string }).id).toBe("F001");
  expect(out.mergedCounts).toEqual([1]);
});

test("同位置同 category 但 rule 不同、标题也不相似 → 两条都保留", () => {
  const out = mergeSkillCandidates({
    primary: [candidate()],
    batches: [
      {
        skill: "a",
        candidates: [
          candidate({
            id: "S001",
            title: "Missing validation for empty input",
            rule: "ROBUSTNESS-001",
          }),
        ],
      },
    ],
  });
  expect(out.candidates.map((entry) => (entry as { id: string }).id)).toEqual(["F001", "S001"]);
  expect(out.mergedCounts).toEqual([0]);
});

test("同位置同 category、rule 不同但标题高相似 → 按同根因合并", () => {
  const out = mergeSkillCandidates({
    primary: [candidate()],
    batches: [
      {
        skill: "a",
        candidates: [candidate({ id: "S001", rule: "OTHER-001" })],
      },
    ],
  });
  expect(out.candidates.map((entry) => (entry as { id: string }).id)).toEqual(["F001"]);
  expect(out.mergedCounts).toEqual([1]);
});

test("同文件同 category、行号相差 5 行内且 rule 相同 → 合并", () => {
  const out = mergeSkillCandidates({
    primary: [candidate()],
    batches: [
      {
        skill: "a",
        candidates: [candidate({ id: "S001", line: 47, title: "Another wording" })],
      },
    ],
  });
  expect(out.candidates.map((entry) => (entry as { id: string }).id)).toEqual(["F001"]);
  expect(out.mergedCounts).toEqual([1]);
});

test("同文件同 category、行号相差 5 行内但语义不同 → 两条都保留", () => {
  const out = mergeSkillCandidates({
    primary: [candidate()],
    batches: [
      {
        skill: "a",
        candidates: [
          candidate({
            id: "S001",
            line: 47,
            title: "Missing validation for empty input",
            rule: "ROBUSTNESS-001",
          }),
        ],
      },
    ],
  });
  expect(out.candidates.map((entry) => (entry as { id: string }).id)).toEqual(["F001", "S001"]);
  expect(out.mergedCounts).toEqual([0]);
});

test("同文件同 category 但行号相差超过 5 行 → 不视为同根因", () => {
  const out = mergeSkillCandidates({
    primary: [candidate()],
    batches: [
      { skill: "a", candidates: [candidate({ id: "S001", line: 48 })] },
    ],
  });
  expect(out.candidates.map((entry) => (entry as { id: string }).id)).toEqual(["F001", "S001"]);
  expect(out.mergedCounts).toEqual([0]);
});

test("category 文案差异（大小写 / 连字符 / 语义桶）仍合并，不同桶不误合并", () => {
  const out = mergeSkillCandidates({
    primary: [candidate({ category: "NULL-SAFETY" })],
    batches: [
      {
        skill: "a",
        candidates: [
          candidate({ id: "S001", category: "null_safety" }),
          candidate({ id: "S002", category: "correctness" }),
          candidate({ id: "S003", category: "error-handling" }),
          // 同一位置但不同语义桶：不是同一缺陷，必须保留
          candidate({ id: "S004", category: "performance" }),
        ],
      },
    ],
  });
  expect(out.candidates.map((entry) => (entry as { id: string }).id)).toEqual(["F001", "S004"]);
  expect(out.mergedCounts).toEqual([3]);
});

test("跨 skill 重复：CLI 顺序最先的批次胜出", () => {
  const out = mergeSkillCandidates({
    primary: [],
    batches: [
      { skill: "a", candidates: [candidate({ id: "S001" })] },
      { skill: "b", candidates: [candidate({ id: "S002" }), candidate({ id: "S003", line: 60 })] },
      { skill: "c", candidates: [candidate({ id: "S004" })] },
    ],
  });
  expect(out.candidates.map((entry) => (entry as { id: string }).id)).toEqual(["S001", "S003"]);
  expect(out.mergedCounts).toEqual([0, 1, 1]);
});

test("同批次内重复也合并（先出现者胜出）", () => {
  const out = mergeSkillCandidates({
    primary: [],
    batches: [{ skill: "a", candidates: [candidate({ id: "S001" }), candidate({ id: "S002" })] }],
  });
  expect(out.candidates.map((entry) => (entry as { id: string }).id)).toEqual(["S001"]);
  expect(out.mergedCounts).toEqual([1]);
});

test("主候选内部重复不被去重（主路径行为零变化）", () => {
  const primary = [candidate(), candidate({ id: "F002" })];
  const out = mergeSkillCandidates({ primary, batches: [] });
  expect(out.candidates).toHaveLength(2);
});

test("schema 非法候选不参与去重，两条都留下（交给 SCHEMA_INVALID）", () => {
  const broken = candidate({ line: 0 });
  const out = mergeSkillCandidates({
    primary: [broken],
    batches: [{ skill: "a", candidates: [candidate({ id: "S001", line: 0 })] }],
  });
  expect(out.candidates).toHaveLength(2);
  expect(out.mergedCounts).toEqual([0]);
});

test("file / category 不同则不去重（语义冲突两条都留）", () => {
  const out = mergeSkillCandidates({
    primary: [candidate()],
    batches: [
      {
        skill: "a",
        candidates: [
          candidate({ id: "S001", file: "src/Bar.java" }),
          candidate({ id: "S002", category: "SECURITY" }),
        ],
      },
    ],
  });
  expect(out.candidates).toHaveLength(3);
  expect(out.mergedCounts).toEqual([0]);
});

test("存活批次与 mergedCounts 一一对应（Phase 6 清单只列存活项）", () => {
  const out = mergeSkillCandidates({
    primary: [candidate()],
    batches: [
      { skill: "a", candidates: [candidate({ id: "S001" }), candidate({ id: "S002", line: 7 })] },
      { skill: "b", candidates: [candidate({ id: "S003" })] },
    ],
  });
  expect(out.survivingBatches.map((batch) => batch.skill)).toEqual(["a", "b"]);
  expect(out.survivingBatches[0]?.candidates.map((entry) => (entry as { id: string }).id)).toEqual(["S002"]);
  expect(out.survivingBatches[1]?.candidates).toEqual([]);
});

test("入参不被原地修改", () => {
  const primary = [candidate()];
  const batches = [{ skill: "a", candidates: [candidate({ id: "S001" })] }];
  mergeSkillCandidates({ primary, batches });
  expect(primary).toHaveLength(1);
  expect(batches[0]?.candidates).toHaveLength(1);
});

// ADR-0143：规则 Skill 优先（priority: "skill"）——同根因冲突时 skill 胜出。
test("skill 优先：与 skill 同根因的主候选被合并，skill 候选保留", () => {
  const out = mergeSkillCandidates({
    primary: [candidate()],
    batches: [{ skill: "a", candidates: [candidate({ id: "S001" })] }],
    priority: "skill",
  });
  expect(out.candidates.map((entry) => (entry as { id: string }).id)).toEqual(["S001"]);
  expect(out.mergedCounts).toEqual([0]);
  expect(out.mergedPrimaryCount).toBe(1);
});

test("skill 优先：多个 skill 重复时第一个批次（CLI 顺序）胜出", () => {
  const out = mergeSkillCandidates({
    primary: [],
    batches: [
      { skill: "a", candidates: [candidate({ id: "S001" })] },
      { skill: "b", candidates: [candidate({ id: "S002" })] },
      { skill: "c", candidates: [candidate({ id: "S003", line: 60 })] },
    ],
    priority: "skill",
  });
  expect(out.candidates.map((entry) => (entry as { id: string }).id)).toEqual(["S001", "S003"]);
  expect(out.mergedCounts).toEqual([0, 1, 0]);
  expect(out.mergedPrimaryCount).toBe(0);
});

test("skill 优先：不与 skill 重复的主候选原样保留（候选流顺序不变，主候选在前）", () => {
  const out = mergeSkillCandidates({
    primary: [candidate({ id: "F001", line: 60 })],
    batches: [{ skill: "a", candidates: [candidate({ id: "S001" })] }],
    priority: "skill",
  });
  expect(out.candidates.map((entry) => (entry as { id: string }).id)).toEqual(["F001", "S001"]);
  expect(out.mergedCounts).toEqual([0]);
  expect(out.mergedPrimaryCount).toBe(0);
});

test("skill 优先：同根因主候选被合并、无关主候选保留且仍在 skill 之前", () => {
  const out = mergeSkillCandidates({
    primary: [candidate(), candidate({ id: "F002", line: 60 })],
    batches: [{ skill: "a", candidates: [candidate({ id: "S001" })] }],
    priority: "skill",
  });
  expect(out.candidates.map((entry) => (entry as { id: string }).id)).toEqual(["F002", "S001"]);
  expect(out.mergedCounts).toEqual([0]);
  expect(out.mergedPrimaryCount).toBe(1);
});

test("skill 优先：无 skill 批次时主候选原样返回", () => {
  const primary = [candidate(), candidate({ id: "F002", line: 50 })];
  const out = mergeSkillCandidates({ primary, batches: [], priority: "skill" });
  expect(out.candidates).toEqual(primary);
  expect(out.mergedCounts).toEqual([]);
  expect(out.mergedPrimaryCount).toBe(0);
});

test("skill 优先：schema 非法候选仍不参与去重（主候选不被误合并）", () => {
  const out = mergeSkillCandidates({
    primary: [candidate({ line: 0 })],
    batches: [{ skill: "a", candidates: [candidate({ id: "S001", line: 0 })] }],
    priority: "skill",
  });
  expect(out.candidates).toHaveLength(2);
  expect(out.mergedCounts).toEqual([0]);
  expect(out.mergedPrimaryCount).toBe(0);
});
