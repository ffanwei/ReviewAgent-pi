import { expect, test } from "vitest";
import {
  createSubmitCandidatesCollector,
  SUBMIT_CANDIDATES_TOOL_NAME,
} from "./submit-candidates.js";
import { toWireToolName } from "./registry.js";

// review.submit_candidates（ADR-0153 决策 4）：信封校验 + 覆盖证明 + 多次提交合并。
// 只做输出契约，不评判检视规则。

const SHARD_FILES = ["src/Foo.java", "src/Bar.ts"] as const;

function candidate(id: string, line = 11): Record<string, unknown> {
  return {
    id,
    severity: "P2",
    category: "可维护",
    file: "src/Foo.java",
    line,
    title: "示例候选",
    description: "示例说明",
    evidence: ["src/Foo.java:11 something"],
    rule: "RULE-001",
    confidence: 0.8,
  };
}

async function toolResult(
  collector: ReturnType<typeof createSubmitCandidatesCollector>,
  params: unknown,
): Promise<string> {
  const result = (await collector.tool.execute(
    "call-1",
    params as Record<string, unknown>,
  )) as { content: { type: string; text?: string }[] };
  return (result.content ?? []).map((block) => block.text ?? "").join("");
}

test("工具名与 wire 名：点分审计名 + 下划线 wire 名", () => {
  const collector = createSubmitCandidatesCollector([...SHARD_FILES]);
  expect(SUBMIT_CANDIDATES_TOOL_NAME).toBe("review.submit_candidates");
  expect(collector.tool.name).toBe(toWireToolName("review.submit_candidates"));
  expect(collector.tool.name).toBe("review_submit_candidates");
});

test("合法提交：候选记录 + 覆盖完整 → 确认文本；无 coverageMissing", async () => {
  const collector = createSubmitCandidatesCollector([...SHARD_FILES]);
  const text = await toolResult(collector, {
    candidates: [candidate("S1")],
    files: [
      { file: "src/Foo.java", status: "checked" },
      { file: "src/Bar.ts", status: "skipped", reason: "生成代码" },
    ],
  });
  expect(text).toContain("已接收 1 条候选");
  expect(text).toContain("2/2");
  const state = collector.state();
  expect(state.submissionCount).toBe(1);
  expect(state.rejectedCount).toBe(0);
  expect(state.candidates).toHaveLength(1);
  expect(state.files).toEqual([
    { file: "src/Foo.java", status: "checked" },
    { file: "src/Bar.ts", status: "skipped", reason: "生成代码" },
  ]);
});

test("覆盖缺失：提交照常记录 + 结果文本列出缺失文件引导补全", async () => {
  const collector = createSubmitCandidatesCollector([...SHARD_FILES]);
  const text = await toolResult(collector, {
    candidates: [candidate("S1")],
    files: [{ file: "src/Foo.java", status: "checked" }],
  });
  expect(text).toContain("还缺少 1 个片内文件：src/Bar.ts");
  expect(text).toContain("补全覆盖");
  const state = collector.state();
  expect(state.submissionCount).toBe(1);
  expect(state.files).toEqual([{ file: "src/Foo.java", status: "checked" }]);
});

test("信封非法：缺 candidates / 缺 files / skipped 无 reason → Error 文本且不记录", async () => {
  const collector = createSubmitCandidatesCollector([...SHARD_FILES]);
  expect(await toolResult(collector, { files: [] })).toMatch(/^Error: .*缺少 candidates 数组/);
  expect(await toolResult(collector, { candidates: [] })).toMatch(/^Error: .*缺少 files 数组/);
  expect(
    await toolResult(collector, {
      candidates: [],
      files: [{ file: "src/Foo.java", status: "skipped" }],
    }),
  ).toMatch(/^Error: .*skipped 但没有 reason/);
  // 非对象候选条目
  expect(
    await toolResult(collector, {
      candidates: ["not-an-object"],
      files: [{ file: "src/Foo.java", status: "checked" }],
    }),
  ).toMatch(/^Error: .*candidates\[0\]/);
  // 重复文件条目
  expect(
    await toolResult(collector, {
      candidates: [],
      files: [
        { file: "src/Foo.java", status: "checked" },
        { file: "src/Foo.java", status: "checked" },
      ],
    }),
  ).toMatch(/^Error: .*不止一条/);
  const state = collector.state();
  expect(state.submissionCount).toBe(0);
  expect(state.rejectedCount).toBe(5);
});

test("多次提交合并：候选按内容键后覆盖同键（位置不变）；files 取最后一次", async () => {
  const collector = createSubmitCandidatesCollector([...SHARD_FILES]);
  const first = candidate("S1");
  const updated = { ...first, title: "更新后的标题" };
  await toolResult(collector, {
    candidates: [first, candidate("S2", 12)],
    files: [{ file: "src/Foo.java", status: "checked" }],
  });
  // 第二次：同 (file,line,category) 覆盖 S1；files 换成完整覆盖
  await toolResult(collector, {
    candidates: [updated],
    files: [
      { file: "src/Foo.java", status: "checked" },
      { file: "src/Bar.ts", status: "checked" },
    ],
  });
  const state = collector.state();
  expect(state.submissionCount).toBe(2);
  expect(state.candidates).toHaveLength(2);
  expect(state.candidates[0]).toMatchObject({ id: "S1", title: "更新后的标题" });
  expect(state.candidates[1]).toMatchObject({ id: "S2" });
  expect(state.files).toEqual([
    { file: "src/Foo.java", status: "checked" },
    { file: "src/Bar.ts", status: "checked" },
  ]);
});

test("路径归一：反斜杠 / ./ 前缀 / 片外文件（忽略不记录）", async () => {
  const collector = createSubmitCandidatesCollector([...SHARD_FILES]);
  const text = await toolResult(collector, {
    candidates: [],
    files: [
      { file: ".\\src\\Foo.java", status: "checked" },
      { file: "not-in-shard.py", status: "checked" },
      { file: "src/Bar.ts", status: "checked" },
    ],
  });
  expect(text).toContain("2/2");
  const state = collector.state();
  expect(state.files.map((entry) => entry.file)).toEqual(["src/Foo.java", "src/Bar.ts"]);
});
