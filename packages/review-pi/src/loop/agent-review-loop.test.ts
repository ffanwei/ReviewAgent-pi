import { expect, test } from "vitest";
import type { FakeReply, FakeUsage } from "../provider/fake-fetch.js";
import { fakeFetch } from "../provider/fake-fetch.js";
import {
  LOCKED_REASONING_EFFORT,
  REVIEW_MODEL_ID,
} from "../provider/pi-client.js";
import { repoFixturePath } from "../testing/repos.js";
import { DEFAULT_REVIEW_RUNTIME, type ReviewRuntime } from "../shared/review-runtime.js";
import { buildReviewToolkit } from "../tools/toolkit.js";
import type { LlmMessage } from "../contracts/llm.js";
import type { WireMessage } from "../contracts/llm.js";
import type { RuleSkill } from "../knowledge/rule-skill.js";
import { findingContentKey } from "../finding/finding-key.js";
import {
  MAX_TOOL_CALLS,
  TOOL_BUDGET_EXHAUSTED_SUMMARY,
  TRUNCATION_MODEL_LENGTH,
  TRUNCATION_TOOL_BUDGET,
} from "./constants.js";
import { PHASE_COUNT, PHASE_INSTRUCTIONS, PHASE_ORDER, SKILL_ONLY_VERIFICATION_INSTRUCTION } from "./phases.js";
import { runAgentReviewLoop } from "./agent-review-loop.js";
import { ToolBudget } from "./tool-budget.js";
import {
  createUsageLedger,
  createUsageScope,
  type UsageScope,
} from "../observability/usage-ledger.js";

// agentLoop 钩子驱动循环（#6 P3a）：pi-agent-core Agent 上的
// 六阶段 + 工具子循环。时序真源 = t-series 审计：
// - 工具轮恒 recall（预算耗尽也 recall，相位只在文本回复时完结——无 force-complete）；
// - 预算上界 = 成功执行计数 6（失败也计入），超出即 "Error: tool call
//   budget exhausted" 应答（= 审计 resultSummary = wire tool content）；
// - PhaseRecord.note = "N tool call(s) skipped: budget exhausted"（相位内累计）；
// - 协议纪律：assistant tool_calls 后必须紧跟覆盖全部 id 的 tool 应答；
// - Zone A 稳定：tools 面与消息前缀跨请求 append-only。

const SYSTEM = "agent-loop-test system prompt";
const INITIAL: readonly LlmMessage[] = [
  { role: "user", content: "mr message" },
];
const DIFF = ["--- a/Foo.java", "+++ b/Foo.java", "@@ -1,2 +1,2 @@", "-old", "+new"].join("\n");
/** review.get_diff 执行输出（工具自带头行） */
const GET_DIFF_RESULT = `MR unified diff:\n${DIFF}`;

const VALID_CANDIDATE = {
  id: "F001",
  severity: "P3",
  category: "MAINTAINABILITY",
  file: "src/main/java/Foo.java",
  line: 10,
  title: "Unused helper method",
  description: "The helper is never referenced after the change.",
  evidence: ["src/main/java/Foo.java:10 private void helper()"],
  rule: "MAINTAINABILITY-001",
  confidence: 0.7,
} as const;

/**
 * 脚本 usage（fake 帧 prompt/completion/cacheRead 口径）：
 * pi-ai 折算 input = prompt − cacheRead（miss 口径），故期望 LlmUsage 为
 * {inputTokens: (i+1)*10, outputTokens: i+1, cacheReadTokens: (i+1)*5}。
 */
function usageOf(index: number): FakeUsage {
  return { promptTokens: (index + 1) * 15, completionTokens: index + 1, cacheReadTokens: (index + 1) * 5 };
}

/** 第 index 阶段的文本回复（phase-5 候选 / phase-6 裁决由调用方覆盖） */
function phaseText(phaseIndex: number): string {
  if (phaseIndex === 4) {
    return `{"candidates":[${JSON.stringify(VALID_CANDIDATE)}]}`;
  }
  if (phaseIndex === 5) {
    return '{"verdicts":[{"id":"F001","pass":true,"reason":"evidence supports"}],"complete":true}';
  }
  return `{"answer":"phase-${phaseIndex + 1}-done"}`;
}

function textReply(text: string, index: number): FakeReply {
  return { text, usage: usageOf(index) };
}

function toolReply(
  calls: readonly { id: string; name: string; args?: Record<string, unknown> }[],
  index: number,
): FakeReply {
  return {
    usage: usageOf(index),
    toolCalls: calls.map((call) => ({
      id: call.id,
      name: call.name,
      arguments: call.args ?? {},
    })),
  };
}

interface ScriptedRun {
  readonly run: () => ReturnType<typeof runAgentReviewLoop>;
  readonly requestUrls: readonly string[];
}

/** 单轮直驱脚本（phase-2 插入一批 get_diff 工具调用 + recall 文本收尾） */
function singleRoundScript(): readonly FakeReply[] {
  return [
    textReply(phaseText(0), 0),
    toolReply([{ id: "call-a", name: "review_get_diff" }], 1),
    textReply(phaseText(1), 2),
    textReply(phaseText(2), 3),
    textReply(phaseText(3), 4),
    textReply(phaseText(4), 5),
    textReply(phaseText(5), 6),
  ];
}


/** 六阶段手写脚本的运行时：显式钉 off（默认已切 compact，ADR-0113）。 */
function sixPhaseRuntime(): ReviewRuntime {
  return {
    ...DEFAULT_REVIEW_RUNTIME,
    limits: {
      ...DEFAULT_REVIEW_RUNTIME.limits, priorityExperiment: "none",
      loop: { ...DEFAULT_REVIEW_RUNTIME.limits.loop, stageCompression: "off" },
    },
  };
}

function scriptedLoop(
  replies: readonly FakeReply[],
  initial = INITIAL,
  runtime?: ReviewRuntime,
  phaseReplyRepair?: (input: { raw: string; phase: string }) => Promise<string | undefined>,
  phaseBrief?: (index: number) => string | undefined,
  usageScope?: UsageScope,
  toolBudget?: ToolBudget,
): ScriptedRun {
  const script = fakeFetch([...replies]);
  const toolkit = buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF });
  // 单元测试固定单次流尝试（ADR-0077）：默认 13 次重放会让「注入一次流错误」的
  // 用例真的重放十几轮并把脚本耗尽；重放行为本身另有用例覆盖。
  // 本文件的脚本文本按六阶段手写；默认运行时已切到 compact（ADR-0113），
  // 这里显式钉住 off，保持逐请求契约用例的原意。compact 行为另有用例覆盖。
  const base: ReviewRuntime =
    runtime ?? {
      ...DEFAULT_REVIEW_RUNTIME,
      limits: {
        ...DEFAULT_REVIEW_RUNTIME.limits, priorityExperiment: "none",
        loop: { ...DEFAULT_REVIEW_RUNTIME.limits.loop, stageCompression: "off" },
      },
    };
  const singleAttempt: ReviewRuntime = {
    ...base,
    limits: {
      ...base.limits,
      retry: { ...base.limits.retry, streamAttempts: 1 },
    },
  };
  const run = () =>
    runAgentReviewLoop({
      systemPrompt: SYSTEM,
      initialContextMessages: initial,
      toolkit,
      apiKey: "test-key",
      fetch: script.fetch,
      runtime: singleAttempt,
      ...(phaseReplyRepair !== undefined ? { phaseReplyRepair } : {}),
      ...(phaseBrief !== undefined ? { phaseBrief } : {}),
      ...(usageScope !== undefined ? { usageScope } : {}),
      ...(toolBudget !== undefined ? { toolBudget } : {}),
    });
  return { run, requestUrls: script.requests.map((request) => request.url) };
}

/** 只覆盖轮次上限的运行时（其余沿用缺省） */
function runtimeWith(maxRounds: number): ReviewRuntime {
  return {
    ...DEFAULT_REVIEW_RUNTIME,
    limits: { ...DEFAULT_REVIEW_RUNTIME.limits, priorityExperiment: "none", loop: { maxRounds, phase5Sweep: false, stageCompression: "off" } },
  };
}

test("循环常量与 DSH 线一致（工具预算 + 截断原因 + 预算耗尽应答字节）", () => {
  expect(MAX_TOOL_CALLS).toBe(100);
  expect(TRUNCATION_TOOL_BUDGET).toBe("TOOL_BUDGET_EXHAUSTED");
  expect(TOOL_BUDGET_EXHAUSTED_SUMMARY).toBe("Error: tool call budget exhausted");
});

test("phaseBrief：只在 Phase 5/6 追加，其余阶段保持基础指令", async () => {
  const replies = Array.from({ length: 6 }, (_, index) => textReply(phaseText(index), index));
  const { run } = scriptedLoop(
    replies,
    INITIAL,
    undefined,
    undefined,
    (index) =>
      index === 4 ? "PHASE5-OVERRIDE" : index === 5 ? "PHASE6-OVERRIDE" : undefined,
  );
  const outcome = await run();

  const phaseContent = (requestIndex: number): string => {
    const body = JSON.parse(outcome.audit.requests[requestIndex]!.wireBody) as {
      messages: { content: string }[];
    };
    return body.messages.at(-1)?.content ?? "";
  };

  for (const index of [0, 1, 2, 3]) {
    expect(phaseContent(index)).toBe(PHASE_INSTRUCTIONS[index]);
  }
  expect(phaseContent(4).startsWith(PHASE_INSTRUCTIONS[4])).toBe(true);
  expect(phaseContent(4)).toContain("PHASE5-OVERRIDE");
  expect(phaseContent(5).startsWith(PHASE_INSTRUCTIONS[5])).toBe(true);
  expect(phaseContent(5)).toContain("PHASE6-OVERRIDE");
});

test("单轮直驱 + 工具子循环：phase-2 执行 get_diff 后 recall 收尾，审计齐备", async () => {
  const { run } = scriptedLoop(singleRoundScript());
  const outcome = await run();

  expect(outcome.complete).toBe(true);
  expect(outcome.rounds).toBe(1);
  expect(outcome.toolCalls).toBe(1);
  expect(outcome.findings).toHaveLength(1);
  expect(outcome.findings[0]?.id).toBe("F001");

  // phaseLog：六阶段，phase-2 因工具子循环 2 请求
  expect(outcome.audit.phaseLog).toHaveLength(PHASE_COUNT);
  expect(outcome.audit.phaseLog.map((entry) => entry.requestCount)).toEqual([1, 2, 1, 1, 1, 1]);
  expect(outcome.audit.phaseLog.every((entry) => entry.round === 1)).toBe(true);
  expect(outcome.audit.phaseLog.every((entry) => entry.note === undefined)).toBe(true);

  // toolCallLog：1 条执行记录（点分名 + 参数 JSON + 真实 resultSummary）
  expect(outcome.audit.toolCallLog).toEqual([
    { name: "review.get_diff", argumentsJson: "{}", resultSummary: GET_DIFF_RESULT },
  ]);

  // usage：7 次请求累计
  expect(outcome.usage).toEqual({
    inputTokens: 10 + 20 + 30 + 40 + 50 + 60 + 70,
    outputTokens: 1 + 2 + 3 + 4 + 5 + 6 + 7,
    cacheReadTokens: 5 + 10 + 15 + 20 + 25 + 30 + 35,
  });

  // requests：7 条 wire 捕获；模型/锁档口径
  expect(outcome.audit.requests).toHaveLength(7);
  expect(outcome.audit.requests.every((request) => request.model === REVIEW_MODEL_ID)).toBe(true);
  expect(outcome.audit.requests.every((request) => request.effort === "default")).toBe(true);

  // 截断留痕：无
  expect(outcome.audit.truncated).toBe(false);
  expect(outcome.audit.truncationReasons).toEqual([]);
});

test("用量账本：Agent 每轮写一条账，audit.usage 从同一 scope 派生", async () => {
  const ledger = createUsageLedger();
  const scope = createUsageScope(ledger, "loop-test");
  const { run } = scriptedLoop(
    singleRoundScript(),
    INITIAL,
    undefined,
    undefined,
    undefined,
    scope,
  );
  const outcome = await run();

  const entries = ledger.entries({ scope: scope.id });
  expect(entries).toHaveLength(7);
  expect(entries.every((entry) => entry.source === "agent")).toBe(true);
  // 账本投影 = 审计 usage；没有第二条手工累加的路径
  expect(ledger.aggregate({ scope: scope.id, sources: ["agent", "skill", "reply-repair"] }).usage)
    .toEqual(outcome.usage);
});

test("Phase 6 缺 complete：按完成处理，不开下一轮（ADR-0105）", async () => {
  const replies = Array.from({ length: PHASE_COUNT }, (_, index) =>
    textReply(
      index === 5
        ? '{"verdicts":[{"id":"F001","pass":true,"reason":"evidence supports"}]}'
        : phaseText(index),
      index,
    ),
  );
  const { run } = scriptedLoop(replies);
  const outcome = await run();

  expect(outcome.rounds).toBe(1);
  expect(outcome.complete).toBe(true);
  expect(outcome.audit.requests).toHaveLength(PHASE_COUNT);
  expect(outcome.findings).toHaveLength(1);
});

test("Phase 6 显式 complete:false：仍按轮次上限续轮（ADR-0105）", async () => {
  const replies: FakeReply[] = [];
  for (let round = 1; round <= 2; round++) {
    for (let phaseIndex = 0; phaseIndex < PHASE_COUNT; phaseIndex++) {
      replies.push(
        textReply(
          phaseIndex === 5
            ? '{"verdicts":[{"id":"F001","pass":true,"reason":"ok"}],"complete":false}'
            : phaseText(phaseIndex),
          round * 10 + phaseIndex,
        ),
      );
    }
  }
  const { run } = scriptedLoop(replies, INITIAL, runtimeWith(2));
  const outcome = await run();

  expect(outcome.rounds).toBe(2);
  expect(outcome.audit.requests).toHaveLength(2 * PHASE_COUNT);
  expect(outcome.complete).toBe(true);
});

test("Phase 5 二次扫描：新增候选并入主候选，PhaseRecord 仍为六条", async () => {
  const sweepCandidate = {
    ...VALID_CANDIDATE,
    id: "F002",
    line: 20,
    title: "Second independent issue",
    rule: "MAINTAINABILITY-002",
  };
  const runtime: ReviewRuntime = {
    ...DEFAULT_REVIEW_RUNTIME,
    limits: {
      ...DEFAULT_REVIEW_RUNTIME.limits, priorityExperiment: "none",
      loop: { maxRounds: 3, phase5Sweep: true, stageCompression: "off" },
    },
  };
  const replies = [
    textReply(phaseText(0), 0),
    textReply(phaseText(1), 1),
    textReply(phaseText(2), 2),
    textReply(phaseText(3), 3),
    textReply(`{"candidates":[${JSON.stringify(VALID_CANDIDATE)}]}`, 4),
    textReply(
      `{"candidates":[${JSON.stringify(VALID_CANDIDATE)},${JSON.stringify(sweepCandidate)}]}`,
      5,
    ),
    textReply(
      '{"verdicts":[{"id":"F001","pass":true,"reason":"ok"},{"id":"F002","pass":true,"reason":"ok"}],"complete":true}',
      6,
    ),
  ];
  const { run } = scriptedLoop(replies, INITIAL, runtime);
  const outcome = await run();

  expect(outcome.findings.map((finding) => finding.id)).toEqual(["F001", "F002"]);
  expect(outcome.audit.phaseLog).toHaveLength(PHASE_COUNT);
  expect(outcome.audit.phaseLog[4]?.requestCount).toBe(2);
  expect(outcome.audit.phaseLog[4]?.note).toContain("六项镜头二次扫描新增 1 条");
  expect(outcome.audit.phaseLog[4]?.note).toContain("合并重复 1 条");
});

test("Zone A 稳定：可见工具面跨请求字节恒定（审计点分名 / wire 下划线名），消息前缀 append-only", async () => {
  const { run } = scriptedLoop(singleRoundScript());
  const outcome = await run();
  const requests = outcome.audit.requests;

  // 审计投影：空语料下 6 个可见工具、点分名、顺序与注册表一致
  for (const request of requests) {
    expect(request.tools.map((tool) => tool.name)).toEqual([
      "review.get_diff",
      "review.get_symbol",
      "review.get_file",
      "review.find_references",
      "review.get_call_chain",
      "review.search_code",
    ]);
  }
  // wire 体：工具名为下划线形态
  const wireTools = JSON.parse(requests[0]!.wireBody).tools as Array<{
    function: { name: string };
  }>;
  expect(wireTools.map((tool) => tool.function.name)).toEqual([
    "review_get_diff",
    "review_get_symbol",
    "review_get_file",
    "review_find_references",
    "review_get_call_chain",
    "review_search_code",
  ]);
  // 缺省 agent=on：锁档 thinking enabled + reasoning_effort high
  const firstWire = JSON.parse(requests[0]!.wireBody) as Record<string, unknown>;
  expect(firstWire.thinking).toEqual({ type: "enabled" });
  expect(firstWire.reasoning_effort).toBe(LOCKED_REASONING_EFFORT);

  // 首请求消息序：system → 初始上下文 → phase-1 指令
  const first = requests[0]!.messages;
  expect(first.map((message) => message.role)).toEqual(["system", "user", "user"]);
  expect(first[1]?.content).toBe("mr message");
  expect(first[2]?.content).toBe(PHASE_INSTRUCTIONS[0]);

  // append-only：后一请求的 messages 以前一请求为逐字节前缀
  for (let index = 1; index < requests.length; index++) {
    const previous = requests[index - 1]!.messages;
    const current = requests[index]!.messages;
    expect(current.length).toBeGreaterThan(previous.length);
    expect(current.slice(0, previous.length)).toEqual(previous);
  }
});

test("limits.thinking.categories.agent=off：主检视会话关闭思考（thinking disabled + 无 reasoning_effort）", async () => {
  const base = sixPhaseRuntime();
  const runtime: ReviewRuntime = {
    ...base,
    limits: {
      ...base.limits,
      thinking: {
        ...base.limits.thinking,
        categories: { ...base.limits.thinking.categories, agent: "off" },
      },
    },
  };
  const { run } = scriptedLoop(singleRoundScript(), INITIAL, runtime);
  const outcome = await run();
  const wire = JSON.parse(outcome.audit.requests[0]!.wireBody) as Record<string, unknown>;
  expect(wire.thinking).toEqual({ type: "disabled" });
  expect("reasoning_effort" in wire).toBe(false);
});

test("limits.thinking.categories.agent=off：主检视会话按 limits.thinking.off 映射发送 smoke 探测字段", async () => {
  const base = sixPhaseRuntime();
  const runtime: ReviewRuntime = {
    ...base,
    limits: {
      ...base.limits,
      thinking: {
        ...base.limits.thinking,
        categories: { ...base.limits.thinking.categories, agent: "off" },
        off: { deepseek: { chat_template_kwargs: { enable_thinking: false } } },
      },
    },
  };
  const { run } = scriptedLoop(singleRoundScript(), INITIAL, runtime);
  const outcome = await run();
  const wire = JSON.parse(outcome.audit.requests[0]!.wireBody) as Record<string, unknown>;
  expect(wire.chat_template_kwargs).toEqual({ enable_thinking: false });
  expect("thinking" in wire).toBe(false);
  expect("reasoning_effort" in wire).toBe(false);
});

test("协议完备性：assistant tool_calls 后紧跟覆盖全部 id 的 tool 应答；请求末消息非 assistant", async () => {
  const { run } = scriptedLoop(singleRoundScript());
  const outcome = await run();

  for (const request of outcome.audit.requests) {
    const messages = request.messages;
    expect(messages[messages.length - 1]?.role).not.toBe("assistant");
    const answered = new Set<string>();
    for (const message of messages) {
      if (message.role === "tool") {
        answered.add(String(message.tool_call_id));
      }
    }
    for (const message of messages) {
      const toolCalls = message.tool_calls as Array<{ id: string }> | undefined;
      if (message.role === "assistant" && Array.isArray(toolCalls)) {
        for (const call of toolCalls) {
          expect(answered.has(call.id), `tool call ${call.id} must be answered`).toBe(true);
        }
      }
    }
  }
  // 工具应答内容 = resultSummary（同一内容进审计与上下文）；应答出现在
  // recall 请求（requests[2]）——requests[1] 是携带工具调用的请求本身
  const second = outcome.audit.requests[2]!.messages;
  const toolMessages = second.filter((message: WireMessage) => message.role === "tool");
  expect(toolMessages).toHaveLength(1);
  expect(toolMessages[0]?.content).toBe(GET_DIFF_RESULT);
});

test("预算耗尽：第 7+ 次调用获 Error 应答、计数留痕、截断原因单列但不翻转 truncated", async () => {
  const overflowCalls = [
    { id: "call-o1", name: "review_get_diff" },
    { id: "call-o2", name: "review_get_diff" },
  ];
  const replies: FakeReply[] = [
    textReply(phaseText(0), 0),
    // 一批 6 个 get_diff：全执行（预算用满）
    toolReply(
      Array.from({ length: MAX_TOOL_CALLS }, (_, index) => ({ id: `call-e${index}`, name: "review_get_diff" })),
      1,
    ),
    // 再一批 2 个：全跳过（Error 应答）——t-series 语义：跳过后仍 recall
    toolReply(overflowCalls, 2),
    textReply(phaseText(1), 3),
    textReply(phaseText(2), 4),
    textReply(phaseText(3), 5),
    textReply(phaseText(4), 6),
    textReply(phaseText(5), 7),
  ];
  const { run } = scriptedLoop(replies);
  const outcome = await run();

  expect(outcome.complete).toBe(true);
  expect(outcome.toolCalls).toBe(MAX_TOOL_CALLS);
  expect(outcome.audit.truncated).toBe(false);
  expect(outcome.audit.truncationReasons).toEqual([TRUNCATION_TOOL_BUDGET]);

  // toolCallLog：6 条执行 + 2 条 Error 跳过（批序）
  const log = outcome.audit.toolCallLog;
  expect(log).toHaveLength(MAX_TOOL_CALLS + overflowCalls.length);
  expect(log.slice(0, MAX_TOOL_CALLS).every((entry) => entry.resultSummary === GET_DIFF_RESULT)).toBe(true);
  expect(log.slice(MAX_TOOL_CALLS)).toEqual([
    { name: "review.get_diff", argumentsJson: "{}", resultSummary: TOOL_BUDGET_EXHAUSTED_SUMMARY },
    { name: "review.get_diff", argumentsJson: "{}", resultSummary: TOOL_BUDGET_EXHAUSTED_SUMMARY },
  ]);

  // phase-2：3 请求 + 跳过计数 note
  const phase2 = outcome.audit.phaseLog[1];
  expect(phase2?.requestCount).toBe(3);
  expect(phase2?.note).toBe(`跳过 ${String(overflowCalls.length)} 次工具调用：预算耗尽`);

  // 跳过批的工具应答进上下文（跳过批 recall 请求 requests[3] 里可见——
  // requests[2] 是携带溢出工具调用的请求本身）
  const fourth = outcome.audit.requests[3]!.messages;
  const skippedToolMessages = fourth.filter((message: WireMessage) => message.role === "tool" && message.content === TOOL_BUDGET_EXHAUSTED_SUMMARY);
  expect(skippedToolMessages).toHaveLength(overflowCalls.length);
});

test("输出撞上界（finish_reason length）：truncated=true + MODEL_MAX_TOKENS_REACHED，不静默成完整 run", async () => {
  // phase-1 回复被输出上界截断（内容仍是合法 JSON，但语义已被裁掉）；后续阶段照常推进
  const replies = singleRoundScript().map((reply, index) =>
    index === 0 ? { ...reply, finishReason: "length" } : reply,
  );
  const { run } = scriptedLoop(replies);
  const outcome = await run();

  expect(outcome.audit.truncated).toBe(true);
  expect(outcome.audit.truncationReasons).toEqual([TRUNCATION_MODEL_LENGTH]);
  // 截断优先：裁决虽 complete，也不得宣称完整
  expect(outcome.complete).toBe(false);
});

test("轮次上限：complete 恒 false → 默认 3 轮后强制 complete、不截断", async () => {
  const verdicts = '{"verdicts":[{"id":"F001","pass":true,"reason":"ok"}],"complete":false}';
  const replies: FakeReply[] = [];
  let index = 0;
  for (let round = 1; round <= 3; round++) {
    for (let phaseIndex = 0; phaseIndex < PHASE_COUNT; phaseIndex++) {
      const text = phaseIndex === 5 ? verdicts : phaseText(phaseIndex);
      replies.push(textReply(text, index));
      index += 1;
    }
  }
  const { run } = scriptedLoop(replies);
  const outcome = await run();

  // 最后一轮强制 complete：轮次上限是成本线，不是失败
  expect(outcome.complete).toBe(true);
  expect(outcome.rounds).toBe(3);
  expect(outcome.audit.truncated).toBe(false);
  expect(outcome.audit.truncationReasons).toEqual([]);
  expect(outcome.audit.requests).toHaveLength(3 * PHASE_COUNT);
  expect(outcome.audit.phaseLog).toHaveLength(3 * PHASE_COUNT);
  // 每轮各产出 1 条 finding（同 id 跨轮去重：首轮后 DUPLICATE_ID 拒绝）
  expect(outcome.findings).toHaveLength(1);
  expect(outcome.audit.rejections).toHaveLength(2);
  expect(outcome.audit.rejections.every((entry) => entry.stage === "DUPLICATE_ID")).toBe(true);
});

test("轮次上限可配（limits.loop.maxRounds=2）：第 2 轮即强制 complete", async () => {
  const verdicts = '{"verdicts":[],"complete":false}';
  const replies: FakeReply[] = [];
  for (let round = 1; round <= 2; round++) {
    for (let phaseIndex = 0; phaseIndex < PHASE_COUNT; phaseIndex++) {
      replies.push(textReply(phaseIndex === 5 ? verdicts : phaseText(phaseIndex), round * 10 + phaseIndex));
    }
  }
  const { run } = scriptedLoop(replies, INITIAL, runtimeWith(2));
  const outcome = await run();

  expect(outcome.complete).toBe(true);
  expect(outcome.rounds).toBe(2);
  expect(outcome.audit.requests).toHaveLength(2 * PHASE_COUNT);
  expect(outcome.audit.truncated).toBe(false);
});

test("provider 错误（stopReason error）：显式抛错，不静默成成功 run", async () => {
  const replies: FakeReply[] = [
    { ...textReply(phaseText(0), 0), finishReason: "content_filter" },
  ];
  const { run } = scriptedLoop(replies);
  await run().then(
    () => {
      throw new Error("expected the run to fail");
    },
    (error: unknown) => {
      expect((error as Error).message).toMatch(/检视回合失败/);
    },
  );
});

// ---- 规则 Skill（ADR-0014）：Phase 5 → skill 会话 → Phase 6 ----

const SKILL_CANDIDATE = {
  id: "RULE-CHECK@sample-rule@src/main/java/Foo.java:20",
  severity: "P3",
  category: "MAINTAINABILITY",
  file: "src/main/java/Foo.java",
  line: 20,
  title: "Unused helper method",
  description: "The helper is never referenced after the change.",
  evidence: ["src/main/java/Foo.java:20 private void helper()"],
  rule: "sample-rule",
  confidence: 0.7,
} as const;

test("规则 Skill：Phase 5 文本回合后先跑 skill 会话，Phase 6 一次裁定两批候选", async () => {
  const skill: RuleSkill = {
    name: "sample-rule",
    description: "Sample project rule skill",
    content: "Check every public method for a null guard.",
    filePath: "C:\\cache\\deadbeef\\sample-rule\\SKILL.md",
    digest: "deadbeef",
    source: { kind: "zip", path: ".review-rules/rules.zip" },
    diagnostics: [],
  };

  const script = fakeFetch([
    textReply(phaseText(0), 0),
    textReply(phaseText(1), 1),
    textReply(phaseText(2), 2),
    textReply(phaseText(3), 3),
    // Phase 5：主候选
    textReply(phaseText(4), 4),
    // skill 会话：追加一批候选
    textReply(`{"candidates":[${JSON.stringify(SKILL_CANDIDATE)}]}`, 5),
    // Phase 6：两批一起裁定
    textReply(
      '{"verdicts":[{"id":"F001","pass":true,"reason":"ok"},{"id":"RULE-CHECK@sample-rule@src/main/java/Foo.java:20","pass":true,"reason":"ok"}],"complete":true}',
      6,
    ),
  ]);

  const outcome = await runAgentReviewLoop({
    systemPrompt: SYSTEM,
    initialContextMessages: INITIAL,
    toolkit: buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF }),
    apiKey: "test-key",
    fetch: script.fetch,
    runtime: sixPhaseRuntime(),
    skillPass: {
      skills: [skill],
      toolkitFor: () => buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF }),
    },
  });

  // 主链请求仍六条（skill 会话不进主审计 wire log）
  expect(script.requests).toHaveLength(7);
  expect(outcome.audit.requests).toHaveLength(6);
  // skill 回合不进 phaseLog（两者并列）
  expect(outcome.audit.phaseLog.map((record) => record.phase)).toEqual([
    "Change Understanding",
    "Risk Classification",
    "Context Decision",
    "Context Retrieval",
    "Deep Reasoning",
    "Evidence Verification",
  ]);

  const phase4 = JSON.parse(outcome.audit.requests[3].wireBody) as {
    messages: { role: string; content: string }[];
  };
  // Phase 4 消息逐字节 = 常量（ADR-0012 的候选阶段注入已随 ADR-0014 退役）
  expect(phase4.messages.at(-1)?.content).toBe(PHASE_INSTRUCTIONS[3]);

  // Phase 6 = 指令 + skill 候选清单（唯一的附加段）
  const phase6 = JSON.parse(outcome.audit.requests[5].wireBody) as {
    messages: { role: string; content: string }[];
  };
  const content = phase6.messages.at(-1)?.content ?? "";
  expect(content).toContain(PHASE_INSTRUCTIONS[5]);
  expect(content.indexOf(PHASE_INSTRUCTIONS[5])).toBe(0);
  expect(content).toContain(SKILL_CANDIDATE.id);

  // 执行留痕 + 两批候选都过 gate（候选流顺序仍是主候选在前、skill 追加）
  expect(outcome.skillPassLog).toHaveLength(1);
  expect(outcome.skillPassLog[0]).toMatchObject({
    round: 1,
    skill: "sample-rule",
    status: "ok",
    candidateCount: 1,
    mergedCount: 0,
  });
  expect(outcome.skillTranscripts).toHaveLength(1);
  expect(outcome.findings.map((finding) => finding.id)).toEqual(["F001", SKILL_CANDIDATE.id]);
  // ADR-0133：来源表按内容键登记 skill 显示名（zip = 压缩包文件名，路径最后一段）。
  expect(outcome.skillByMergeKey.size).toBe(1);
  expect(outcome.skillByMergeKey.get(findingContentKey(SKILL_CANDIDATE))).toEqual({
    ruleSkillName: "rules.zip",
  });
  expect(outcome.toolCalls).toBe(0);
});

test("规则 Skill 优先（ADR-0143）：与主候选同根因的重复由 skill 候选代表", async () => {
  const skill: RuleSkill = {
    name: "sample-rule",
    description: "Sample project rule skill",
    content: "Check every public method for a null guard.",
    filePath: "C:\\cache\\deadbeef\\sample-rule\\SKILL.md",
    digest: "deadbeef",
    source: { kind: "zip", path: ".review-rules/rules.zip" },
    diagnostics: [],
  };
  // 与 VALID_CANDIDATE 同文件 / 同 category / 行号 ±5 / 同标题 → 同根因。
  const duplicate = {
    ...SKILL_CANDIDATE,
    id: "RULE-CHECK@sample-rule@src/main/java/Foo.java:12",
    line: 12,
    title: VALID_CANDIDATE.title,
    rule: VALID_CANDIDATE.rule,
    evidence: ["src/main/java/Foo.java:12 private void helper()"],
  };

  const script = fakeFetch([
    textReply(phaseText(0), 0),
    textReply(phaseText(1), 1),
    textReply(phaseText(2), 2),
    textReply(phaseText(3), 3),
    textReply(phaseText(4), 4),
    textReply(`{"candidates":[${JSON.stringify(duplicate)}]}`, 5),
    textReply(
      '{"verdicts":[{"id":"RULE-CHECK@sample-rule@src/main/java/Foo.java:12","pass":true,"reason":"ok"}],"complete":true}',
      6,
    ),
  ]);

  const outcome = await runAgentReviewLoop({
    systemPrompt: SYSTEM,
    initialContextMessages: INITIAL,
    toolkit: buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF }),
    apiKey: "test-key",
    fetch: script.fetch,
    runtime: sixPhaseRuntime(),
    skillPass: {
      skills: [skill],
      toolkitFor: () => buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF }),
    },
  });

  // 主候选被同根因合并，skill 候选进入候选流并成为唯一 finding。
  expect(outcome.findings.map((finding) => finding.id)).toEqual([duplicate.id]);
  expect(outcome.skillPassLog[0]).toMatchObject({
    candidateCount: 1,
    mergedCount: 0,
  });
  expect(outcome.skillByMergeKey.get(findingContentKey(duplicate))).toEqual({
    ruleSkillName: "rules.zip",
  });
});

function skillFixture(overrides: Partial<RuleSkill> = {}): RuleSkill {
  return {
    name: "sample-rule",
    description: "Sample project rule skill",
    content: "Check every public method for a null guard.",
    filePath: "C:\\cache\\deadbeef\\sample-rule\\SKILL.md",
    digest: "deadbeef",
    source: { kind: "zip", path: ".review-rules/rules.zip" },
    diagnostics: [],
    ...overrides,
  };
}

test("流程 Skill（ADR-0144）：独立会话先跑，候选带 skillName 归属", async () => {
  const flowSkill = skillFixture({
    name: "flow-review",
    lane: "flow",
    source: { kind: "dir", path: "packs/flow-pack" },
  });
  const flowCandidate = {
    ...SKILL_CANDIDATE,
    id: "FLOW-CHECK@flow-review@src/main/java/Foo.java:20",
    rule: "flow-review",
  };
  const script = fakeFetch([
    textReply(phaseText(0), 0),
    textReply(phaseText(1), 1),
    textReply(phaseText(2), 2),
    textReply(phaseText(3), 3),
    textReply(phaseText(4), 4),
    textReply(`{"candidates":[${JSON.stringify(flowCandidate)}]}`, 5),
    textReply(
      '{"verdicts":[{"id":"F001","pass":true,"reason":"ok"},{"id":"FLOW-CHECK@flow-review@src/main/java/Foo.java:20","pass":true,"reason":"ok"}],"complete":true}',
      6,
    ),
  ]);

  const outcome = await runAgentReviewLoop({
    systemPrompt: SYSTEM,
    initialContextMessages: INITIAL,
    toolkit: buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF }),
    apiKey: "test-key",
    fetch: script.fetch,
    runtime: sixPhaseRuntime(),
    skillPass: {
      skills: [flowSkill],
      toolkitFor: () => buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF }),
    },
  });

  // 流程会话的候选 id 前缀与规则版不同（契约由 skill-pass-brief 单测覆盖）
  expect(outcome.skillPassLog[0]).toMatchObject({
    skill: "flow-review",
    kind: "flow",
    status: "ok",
  });
  expect(outcome.findings.map((finding) => finding.id)).toEqual(["F001", flowCandidate.id]);
  expect(outcome.skillByMergeKey.get(findingContentKey(flowCandidate))).toEqual({
    skillName: "flow-pack",
  });
});

test("流程 + 规则：流程先跑；规则候选带第一个流程的 skillName 与自己的 ruleSkillName", async () => {
  const flowSkill = skillFixture({
    name: "flow-review",
    lane: "flow",
    source: { kind: "dir", path: "packs/flow-pack" },
  });
  const ruleSkill = skillFixture();
  const flowCandidate = {
    ...SKILL_CANDIDATE,
    id: "FLOW-CHECK@flow-review@src/main/java/Foo.java:60",
    line: 60,
    rule: "flow-review",
  };
  const ruleCandidate = {
    ...SKILL_CANDIDATE,
    id: "RULE-CHECK@sample-rule@src/main/java/Foo.java:20",
    line: 20,
  };
  const script = fakeFetch([
    textReply(phaseText(0), 0),
    textReply(phaseText(1), 1),
    textReply(phaseText(2), 2),
    textReply(phaseText(3), 3),
    textReply(phaseText(4), 4),
    textReply(`{"candidates":[${JSON.stringify(flowCandidate)}]}`, 5),
    textReply(`{"candidates":[${JSON.stringify(ruleCandidate)}]}`, 6),
    textReply(
      '{"verdicts":[{"id":"F001","pass":true,"reason":"ok"},{"id":"FLOW-CHECK@flow-review@src/main/java/Foo.java:60","pass":true,"reason":"ok"},{"id":"RULE-CHECK@sample-rule@src/main/java/Foo.java:20","pass":true,"reason":"ok"}],"complete":true}',
      7,
    ),
  ]);

  const outcome = await runAgentReviewLoop({
    systemPrompt: SYSTEM,
    initialContextMessages: INITIAL,
    toolkit: buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF }),
    apiKey: "test-key",
    fetch: script.fetch,
    runtime: sixPhaseRuntime(),
    skillPass: {
      skills: [flowSkill, ruleSkill],
      toolkitFor: () => buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF }),
    },
  });

  // 会话顺序 = 流程先、规则后（提示词与候选 id 由 skill-pass-brief 单测覆盖）
  expect(outcome.skillPassLog.map((record) => record.skill)).toEqual([
    "flow-review",
    "sample-rule",
  ]);
  expect(outcome.skillPassLog.map((record) => record.kind)).toEqual(["flow", undefined]);
  expect(outcome.skillByMergeKey.get(findingContentKey(flowCandidate))).toEqual({
    skillName: "flow-pack",
  });
  expect(outcome.skillByMergeKey.get(findingContentKey(ruleCandidate))).toEqual({
    skillName: "flow-pack",
    ruleSkillName: "rules.zip",
  });
});

test("流程 Skill 优先：与规则 Skill 同根因时流程候选胜出", async () => {
  const flowSkill = skillFixture({
    name: "flow-review",
    lane: "flow",
    source: { kind: "dir", path: "packs/flow-pack" },
  });
  const ruleSkill = skillFixture();
  const shared = {
    id: "FLOW-CHECK@flow-review@src/main/java/Foo.java:20",
    rule: "sample-rule",
  };
  const flowCandidate = { ...SKILL_CANDIDATE, ...shared };
  const ruleCandidate = {
    ...SKILL_CANDIDATE,
    id: "RULE-CHECK@sample-rule@src/main/java/Foo.java:20",
  };
  const script = fakeFetch([
    textReply(phaseText(0), 0),
    textReply(phaseText(1), 1),
    textReply(phaseText(2), 2),
    textReply(phaseText(3), 3),
    textReply(phaseText(4), 4),
    textReply(`{"candidates":[${JSON.stringify(flowCandidate)}]}`, 5),
    textReply(`{"candidates":[${JSON.stringify(ruleCandidate)}]}`, 6),
    textReply(
      '{"verdicts":[{"id":"F001","pass":true,"reason":"ok"},{"id":"FLOW-CHECK@flow-review@src/main/java/Foo.java:20","pass":true,"reason":"ok"}],"complete":true}',
      7,
    ),
  ]);

  const outcome = await runAgentReviewLoop({
    systemPrompt: SYSTEM,
    initialContextMessages: INITIAL,
    toolkit: buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF }),
    apiKey: "test-key",
    fetch: script.fetch,
    runtime: sixPhaseRuntime(),
    skillPass: {
      skills: [flowSkill, ruleSkill],
      toolkitFor: () => buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF }),
    },
  });

  expect(outcome.findings.map((finding) => finding.id)).toEqual(["F001", flowCandidate.id]);
  expect(outcome.skillPassLog.map((record) => record.mergedCount)).toEqual([0, 1]);
  expect(outcome.skillByMergeKey.get(findingContentKey(flowCandidate))).toEqual({
    skillName: "flow-pack",
  });
});

test("通用建议类抑制：主会话 P3 被丢弃，规则 Skill 的 P3 保留", async () => {
  const skill: RuleSkill = {
    name: "sample-rule",
    description: "Sample project rule skill",
    content: "Check every public method for a null guard.",
    filePath: "C:\\cache\\deadbeef\\sample-rule\\SKILL.md",
    digest: "deadbeef",
    source: { kind: "zip", path: ".review-rules/rules.zip" },
    diagnostics: [],
  };

  const script = fakeFetch([
    textReply(phaseText(0), 0),
    textReply(phaseText(1), 1),
    textReply(phaseText(2), 2),
    textReply(phaseText(3), 3),
    textReply(phaseText(4), 4),
    textReply(`{"candidates":[${JSON.stringify(SKILL_CANDIDATE)}]}`, 5),
    textReply(
      '{"verdicts":[{"id":"F001","pass":true,"reason":"ok"},{"id":"RULE-CHECK@sample-rule@src/main/java/Foo.java:20","pass":true,"reason":"ok"}],"complete":true}',
      6,
    ),
  ]);

  const outcome = await runAgentReviewLoop({
    systemPrompt: SYSTEM,
    initialContextMessages: INITIAL,
    toolkit: buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF }),
    apiKey: "test-key",
    fetch: script.fetch,
    runtime: sixPhaseRuntime(),
    genericReview: {
      suppress: { rules: [{ severities: ["P3"], categories: ["可维护"] }] },
    },
    skillPass: {
      skills: [skill],
      toolkitFor: () => buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF }),
    },
  });

  // 全量真源保留被抑制的主候选；呈现层只保留规则 Skill 候选。
  expect(outcome.findings.map((finding) => finding.id)).toEqual([
    SKILL_CANDIDATE.id,
    "F001",
  ]);
  expect(outcome.presentationFindings.map((finding) => finding.id)).toEqual([
    SKILL_CANDIDATE.id,
  ]);
  expect(outcome.suppressedFindingIds).toEqual(["F001"]);
  expect(outcome.audit.genericReview).toEqual({
    policy: {
      rules: [{ severities: ["P3"], categories: ["可维护"] }],
    },
    dropped: 1,
    bySeverity: { P3: 1 },
    byCategory: { 可维护: 1 },
  });
});

test("Phase 5 解析失败：重试与短窗口修复均失败，留痕后本轮 0 候选继续推进", async () => {
  const { run } = scriptedLoop([
    textReply(phaseText(0), 0),
    textReply(phaseText(1), 1),
    textReply(phaseText(2), 2),
    textReply(phaseText(3), 3),
    textReply("not a JSON reply at all", 4),
    textReply("still not a JSON reply", 5),
    textReply('{"verdicts":[],"complete":true}', 6),
  ], INITIAL, undefined, async () => undefined);
  const outcome = await run();

  expect(outcome.rounds).toBe(1);
  expect(outcome.findings).toEqual([]);
  // 失败后追加一次重发 + 一次短窗口修复；不无限重试
  expect(outcome.audit.requests).toHaveLength(7);
  const phase5 = outcome.audit.phaseLog[4];
  expect(phase5?.parseFailure).toEqual({ expected: "candidates", kind: "not-json" });
  expect(phase5?.parseRetries).toBe(1);
  expect(phase5?.parseRecovered).toBe(false);
  expect(phase5?.parseRecovery).toBeUndefined();
  expect(phase5?.note).toContain("JSON");
  expect(outcome.audit.phaseLog[5]?.parseFailure).toBeUndefined();
});

test("Phase 5 解析失败：同会话重试成功，候选恢复且审计留痕", async () => {
  const { run } = scriptedLoop([
    textReply(phaseText(0), 0),
    textReply(phaseText(1), 1),
    textReply(phaseText(2), 2),
    textReply(phaseText(3), 3),
    textReply("not a JSON reply at all", 4),
    textReply(phaseText(4), 5),
    textReply(phaseText(5), 6),
  ]);
  const outcome = await run();

  expect(outcome.findings.map((finding) => finding.id)).toEqual(["F001"]);
  expect(outcome.audit.requests).toHaveLength(7);
  // 回灌的是一条短提示，不重发阶段指令
  expect(outcome.audit.requests[5]?.wireBody).toContain("上一次回复无法解析");
  const phase5 = outcome.audit.phaseLog[4];
  expect(phase5?.parseFailure).toBeUndefined();
  expect(phase5?.parseRetries).toBe(1);
  expect(phase5?.parseRecovered).toBe(true);
  expect(phase5?.parseRecovery).toBe("retry");
});

test("Phase 5 重复键折叠：判 duplicate-key 并同会话重试，不静默只留最后一条", async () => {
  const collapsed = '{"candidates":[{"id":"F001","id":"F002"}]}';
  const { run } = scriptedLoop([
    textReply(phaseText(0), 0),
    textReply(phaseText(1), 1),
    textReply(phaseText(2), 2),
    textReply(phaseText(3), 3),
    textReply(collapsed, 4),
    textReply(phaseText(4), 5),
    textReply(phaseText(5), 6),
  ]);
  const outcome = await run();

  expect(outcome.findings.map((finding) => finding.id)).toEqual(["F001"]);
  expect(outcome.audit.requests).toHaveLength(7);
  expect(outcome.audit.requests[5]?.wireBody).toContain("上一次回复无法解析");
  expect(outcome.audit.phaseLog[4]?.parseRetries).toBe(1);
  expect(outcome.audit.phaseLog[4]?.parseRecovered).toBe(true);
  expect(outcome.audit.phaseLog[4]?.parseRecovery).toBe("retry");
});

test("Phase 5 解析失败：离线 salvage 成功，不发起重试", async () => {
  const malformed =
    '{"candidates":[{"id":"F001","severity":"P3","category":"MAINTAINABILITY","file":"src/main/java/Foo.java","line":10,"title":"Unused helper method","description":"uses "foo" here","evidence":["src/main/java/Foo.java:10 private void helper()"],"rule":"MAINTAINABILITY-001","confidence":0.7}]}';
  const { run } = scriptedLoop([
    textReply(phaseText(0), 0),
    textReply(phaseText(1), 1),
    textReply(phaseText(2), 2),
    textReply(phaseText(3), 3),
    textReply(malformed, 4),
    textReply(phaseText(5), 5),
  ]);
  const outcome = await run();

  expect(outcome.findings.map((finding) => finding.id)).toEqual(["F001"]);
  expect(outcome.audit.requests).toHaveLength(6);
  const phase5 = outcome.audit.phaseLog[4];
  expect(phase5?.parseFailure).toBeUndefined();
  expect(phase5?.parseRetries).toBeUndefined();
  expect(phase5?.parseRecovered).toBe(true);
  expect(phase5?.parseRecovery).toBe("offline");
});

test("Phase 5 解析失败：同会话重试失败后，短窗口修复成功", async () => {
  const { run } = scriptedLoop([
    textReply(phaseText(0), 0),
    textReply(phaseText(1), 1),
    textReply(phaseText(2), 2),
    textReply(phaseText(3), 3),
    textReply("not a JSON reply at all", 4),
    textReply("still not a JSON reply", 5),
    textReply(phaseText(5), 6),
  ], INITIAL, undefined, async () => phaseText(4));
  const outcome = await run();

  expect(outcome.findings.map((finding) => finding.id)).toEqual(["F001"]);
  expect(outcome.audit.requests).toHaveLength(7);
  const phase5 = outcome.audit.phaseLog[4];
  expect(phase5?.parseFailure).toBeUndefined();
  expect(phase5?.parseRetries).toBe(1);
  expect(phase5?.parseRecovered).toBe(true);
  expect(phase5?.parseRecovery).toBe("short-llm");
});

test("Phase 6 解析失败：同会话重试成功，裁决生效", async () => {
  const { run } = scriptedLoop([
    textReply(phaseText(0), 0),
    textReply(phaseText(1), 1),
    textReply(phaseText(2), 2),
    textReply(phaseText(3), 3),
    textReply(phaseText(4), 4),
    textReply("not verdict JSON", 5),
    textReply(phaseText(5), 6),
  ]);
  const outcome = await run();

  expect(outcome.complete).toBe(true);
  expect(outcome.findings.map((finding) => finding.id)).toEqual(["F001"]);
  expect(outcome.audit.requests).toHaveLength(7);
  const phase6 = outcome.audit.phaseLog[5];
  expect(phase6?.parseFailure).toBeUndefined();
  expect(phase6?.parseRetries).toBe(1);
  expect(phase6?.parseRecovered).toBe(true);
  expect(phase6?.parseRecovery).toBe("retry");
});

test("Phase 5 截断：不追加解析重试", async () => {
  const { run } = scriptedLoop([
    textReply(phaseText(0), 0),
    textReply(phaseText(1), 1),
    textReply(phaseText(2), 2),
    textReply(phaseText(3), 3),
    textReply('{"candidates":[', 4),
    textReply('{"verdicts":[],"complete":true}', 5),
  ]);
  const outcome = await run();

  expect(outcome.audit.requests).toHaveLength(6);
  const phase5 = outcome.audit.phaseLog[4];
  expect(phase5?.parseFailure).toEqual({ expected: "candidates", kind: "truncated" });
  expect(phase5?.parseRetries).toBeUndefined();
});

test("Phase 5 宽松提取：示例对象在前、真候选在后，取真结果", async () => {
  const text =
    `格式示例：{"candidates":[]}\n本次结果：{"candidates":[${JSON.stringify(VALID_CANDIDATE)}]}`;
  const { run } = scriptedLoop([
    textReply(phaseText(0), 0),
    textReply(phaseText(1), 1),
    textReply(phaseText(2), 2),
    textReply(phaseText(3), 3),
    textReply(text, 4),
    textReply('{"verdicts":[{"id":"F001","pass":true,"reason":"ok"}],"complete":true}', 5),
  ]);
  const outcome = await run();

  expect(outcome.findings.map((finding) => finding.id)).toEqual(["F001"]);
  expect(outcome.audit.phaseLog[4]?.parseFailure).toBeUndefined();
});
test("确定性归一化：信封字段被修好 → 候选存活，审计留 deterministic 修复记录", async () => {
  const loose = {
    ...VALID_CANDIDATE,
    severity: "high",
    confidence: "70%",
    line: "L10",
    evidence: "src/main/java/Foo.java:10 private void helper()",
  };
  const { run } = scriptedLoop([
    textReply(phaseText(0), 0),
    textReply(phaseText(1), 1),
    textReply(phaseText(2), 2),
    textReply(phaseText(3), 3),
    textReply(`{"candidates":[${JSON.stringify(loose)}]}`, 4),
    textReply('{"verdicts":[{"id":"F001","pass":true,"reason":"ok"}],"complete":true}', 5),
  ]);
  const outcome = await run();

  expect(outcome.findings.map((finding) => finding.id)).toEqual(["F001"]);
  expect(outcome.findings[0]?.severity).toBe("P1");
  expect(outcome.findings[0]?.confidence).toBeCloseTo(0.7);
  expect(outcome.findings[0]?.line).toBe(10);
  const records = outcome.audit.candidateNormalizations ?? [];
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({ round: 1, candidateId: "F001", source: "deterministic" });
  expect(records[0]?.fields).toEqual(
    expect.arrayContaining(["severity", "confidence", "line", "evidence"]),
  );
  expect(outcome.audit.rejectionCounts).toBeUndefined();
});

test("有界一次性修复：确定性归一化救不回的候选在 Phase 6 后被修复并留 one-shot 记录", async () => {
  const { file: _file, ...missingFile } = VALID_CANDIDATE;
  const script = fakeFetch([
    textReply(phaseText(0), 0),
    textReply(phaseText(1), 1),
    textReply(phaseText(2), 2),
    textReply(phaseText(3), 3),
    textReply(`{"candidates":[${JSON.stringify(missingFile)}]}`, 4),
    textReply('{"verdicts":[{"id":"F001","pass":true,"reason":"ok"}],"complete":true}', 5),
  ]);
  const repairCalls: unknown[][] = [];
  const toolkit = buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF });
  const outcome = await runAgentReviewLoop({
    systemPrompt: SYSTEM,
    initialContextMessages: INITIAL,
    toolkit,
    apiKey: "test-key",
    fetch: script.fetch,
    candidateRepair: async (request) => {
      repairCalls.push([...request.candidates]);
      return [VALID_CANDIDATE];
    },
  });

  expect(repairCalls).toHaveLength(1);
  expect(repairCalls[0]).toHaveLength(1);
  expect(outcome.findings.map((finding) => finding.id)).toEqual(["F001"]);
  const records = outcome.audit.candidateNormalizations ?? [];
  expect(records.some((record) => record.source === "one-shot")).toBe(true);
  expect(outcome.audit.rejectionCounts).toBeUndefined();
});

/** 阶段压缩运行时（F-07 / ADR-0113）：maxRounds 固定 1，其余沿用缺省。 */
function compactRuntime(): ReviewRuntime {
  return {
    ...DEFAULT_REVIEW_RUNTIME,
    limits: {
      ...DEFAULT_REVIEW_RUNTIME.limits, priorityExperiment: "none",
      loop: { maxRounds: 1, phase5Sweep: false, stageCompression: "compact" },
    },
  };
}

test("阶段压缩：合并 Phase 1+2，Phase 3 无需求时跳过 Phase 4（单轮 4 请求）", async () => {
  const replies = [
    textReply('{"summary":"改了 Foo","riskClass":"Medium","reason":"契约变更"}', 0),
    textReply('{"neededContext":[],"reason":"diff 已足够"}', 1),
    textReply(phaseText(4), 2),
    textReply(phaseText(5), 3),
  ];
  const { run } = scriptedLoop(replies, INITIAL, compactRuntime());
  const outcome = await run();

  expect(outcome.complete).toBe(true);
  expect(outcome.audit.requests).toHaveLength(4);
  expect(outcome.findings.map((finding) => finding.id)).toEqual(["F001"]);
  // 六阶段审计记录保留，跳过项 requestCount = 0 且有原因。
  expect(outcome.audit.phaseLog.map((entry) => entry.phase)).toEqual([
    "Change Understanding",
    "Risk Classification",
    "Context Decision",
    "Context Retrieval",
    "Deep Reasoning",
    "Evidence Verification",
  ]);
  expect(outcome.audit.phaseLog.map((entry) => entry.requestCount)).toEqual([1, 0, 1, 0, 1, 1]);
  expect(outcome.audit.phaseLog[1]?.note).toContain("Phase 2 并入 Phase 1");
  expect(outcome.audit.phaseLog[1]?.note).toContain("riskClass=Medium");
  expect(outcome.audit.phaseLog[3]?.note).toContain("跳过 Phase 4");
});

test("阶段压缩：Phase 3 有额外上下文需求时保留 Phase 4（单轮 5 请求）", async () => {
  const replies = [
    textReply('{"summary":"改了 Foo","riskClass":"High","reason":"错误路径"}', 0),
    textReply('{"neededContext":["调用方 Bar"],"reason":"需要调用方"}', 1),
    textReply(phaseText(3), 2),
    textReply(phaseText(4), 3),
    textReply(phaseText(5), 4),
  ];
  const { run } = scriptedLoop(replies, INITIAL, compactRuntime());
  const outcome = await run();

  expect(outcome.audit.requests).toHaveLength(5);
  expect(outcome.audit.phaseLog.map((entry) => entry.requestCount)).toEqual([1, 0, 1, 1, 1, 1]);
  expect(outcome.audit.phaseLog[3]?.note).toBeUndefined();
});

test("阶段压缩：Phase 3 回复缺 neededContext 时不跳过 Phase 4（fail-open）", async () => {
  const replies = [
    textReply('{"summary":"改了 Foo","riskClass":"Low","reason":"局部"}', 0),
    textReply("garbage", 1),
    textReply(phaseText(3), 2),
    textReply(phaseText(4), 3),
    textReply(phaseText(5), 4),
  ];
  const { run } = scriptedLoop(replies, INITIAL, compactRuntime());
  const outcome = await run();

  expect(outcome.audit.requests).toHaveLength(5);
  expect(outcome.audit.phaseLog.map((entry) => entry.requestCount)).toEqual([1, 0, 1, 1, 1, 1]);
});

test("检索预算：同文件读取超限后返回跳过文本，计数进审计", async () => {
  const base = sixPhaseRuntime();
  const runtime: ReviewRuntime = {
    ...base,
    limits: {
      ...base.limits,
      retrieval: {
        ...base.limits.retrieval,
        maxReadsPerFile: 1,
        maxConsecutiveEmptySearches: 0,
        maxReadCharsPerRun: 0,
        softMaxReadsPerFile: 0,
        softCheckpointSearchCalls: 0,
        softCheckpointToolCalls: 0,
        softCheckpointMaxPerPhase: 1,
        diffOnly: false,
      },
    },
  };
  const replies = [
    textReply(phaseText(0), 0),
    toolReply([{ id: "call-a", name: "review_get_file", args: { path: "README.md" } }], 1),
    textReply(phaseText(1), 2),
    textReply(phaseText(2), 3),
    toolReply([{ id: "call-b", name: "review_get_file", args: { path: "README.md" } }], 4),
    textReply(phaseText(3), 5),
    textReply(phaseText(4), 6),
    textReply(phaseText(5), 7),
  ];
  const { run } = scriptedLoop(replies, INITIAL, runtime);
  const outcome = await run();

  expect(outcome.complete).toBe(true);
  expect(outcome.audit.retrievalBudget).toEqual({
    maxReadsPerFile: 1,
    maxConsecutiveEmptySearches: 0,
    maxReadCharsPerRun: 0,
    softMaxReadsPerFile: 0,
    softCheckpointSearchCalls: 0,
    softCheckpointToolCalls: 0,
    softCheckpointMaxPerPhase: 1,
    diffOnly: false,
    reads: 1,
    readSkips: 1,
    searchSkips: 0,
    emptySearches: 0,
    readChars: expect.any(Number),
  });
  expect(
    outcome.audit.toolCallLog.some((entry) => entry.resultSummary.includes("Retrieval budget")),
  ).toBe(true);
});

test("检索预算：连续空搜索达到上限后返回跳过文本", async () => {
  const base = sixPhaseRuntime();
  const runtime: ReviewRuntime = {
    ...base,
    limits: {
      ...base.limits,
      retrieval: {
        ...base.limits.retrieval,
        maxReadsPerFile: 0,
        maxConsecutiveEmptySearches: 1,
        maxReadCharsPerRun: 0,
        softMaxReadsPerFile: 0,
        softCheckpointSearchCalls: 0,
        softCheckpointToolCalls: 0,
        softCheckpointMaxPerPhase: 1,
        diffOnly: false,
      },
    },
  };
  const replies = [
    textReply(phaseText(0), 0),
    toolReply(
      [{ id: "call-a", name: "review_search_code", args: { query: "zzzz-not-present" } }],
      1,
    ),
    textReply(phaseText(1), 2),
    textReply(phaseText(2), 3),
    toolReply(
      [{ id: "call-b", name: "review_search_code", args: { query: "zzzz-not-present" } }],
      4,
    ),
    textReply(phaseText(3), 5),
    textReply(phaseText(4), 6),
    textReply(phaseText(5), 7),
  ];
  const { run } = scriptedLoop(replies, INITIAL, runtime);
  const outcome = await run();

  expect(outcome.complete).toBe(true);
  expect(outcome.audit.retrievalBudget?.emptySearches).toBe(1);
  expect(outcome.audit.retrievalBudget?.searchSkips).toBe(1);
  expect(
    outcome.audit.toolCallLog.some((entry) => entry.resultSummary.includes("consecutive searches")),
  ).toBe(true);
});

test("检索软检查点：search_code 达到阈值后注入一次收敛提示，不拦截工具", async () => {
  const base = sixPhaseRuntime();
  const runtime: ReviewRuntime = {
    ...base,
    limits: {
      ...base.limits,
      retrieval: {
        ...base.limits.retrieval,
        maxReadsPerFile: 0,
        maxConsecutiveEmptySearches: 0,
        maxReadCharsPerRun: 0,
        softMaxReadsPerFile: 0,
        softCheckpointSearchCalls: 1,
        softCheckpointToolCalls: 0,
        softCheckpointMaxPerPhase: 1,
        diffOnly: false,
      },
    },
  };
  const replies = [
    textReply(phaseText(0), 0),
    toolReply(
      [
        { id: "call-a", name: "review_search_code", args: { query: "class" } },
        { id: "call-b", name: "review_search_code", args: { query: "main" } },
      ],
      1,
    ),
    textReply(phaseText(1), 2),
    textReply(phaseText(2), 3),
    textReply(phaseText(3), 4),
    textReply(phaseText(4), 5),
    textReply(phaseText(5), 6),
  ];
  const { run } = scriptedLoop(replies, INITIAL, runtime);
  const outcome = await run();

  expect(outcome.complete).toBe(true);
  expect(outcome.toolCalls).toBe(2);
  expect(outcome.audit.retrievalBudget?.checkpoints).toEqual([
    { kind: "evidence-search", phase: PHASE_ORDER[1], count: 1, toolCalls: 1, searchCalls: 1 },
  ]);
  const countCheckpointMessages = (requestIndex: number): number => {
    const body = JSON.parse(outcome.audit.requests[requestIndex]!.wireBody) as {
      messages: { role: string; content?: unknown }[];
    };
    return body.messages.filter(
      (message) =>
        message.role === "user" &&
        typeof message.content === "string" &&
        message.content.includes("证据检查点"),
    ).length;
  };
  expect(countCheckpointMessages(1)).toBe(0);
  expect(countCheckpointMessages(2)).toBe(1);
  expect(countCheckpointMessages(outcome.audit.requests.length - 1)).toBe(1);
});

test("检索软提示：同一文件 get_file 达到阈值后注入一次收敛提示，不拦截读取", async () => {
  const base = sixPhaseRuntime();
  const runtime: ReviewRuntime = {
    ...base,
    limits: {
      ...base.limits,
      retrieval: {
        ...base.limits.retrieval,
        maxReadsPerFile: 0,
        maxConsecutiveEmptySearches: 0,
        maxReadCharsPerRun: 0,
        softMaxReadsPerFile: 2,
        softCheckpointSearchCalls: 0,
        softCheckpointToolCalls: 0,
        softCheckpointMaxPerPhase: 1,
        diffOnly: false,
      },
    },
  };
  const replies = [
    textReply(phaseText(0), 0),
    toolReply([{ id: "call-a", name: "review_get_file", args: { path: "README.md" } }], 1),
    toolReply([{ id: "call-b", name: "review_get_file", args: { path: "README.md" } }], 2),
    toolReply([{ id: "call-c", name: "review_get_file", args: { path: "README.md" } }], 3),
    textReply(phaseText(1), 4),
    textReply(phaseText(2), 5),
    textReply(phaseText(3), 6),
    textReply(phaseText(4), 7),
    textReply(phaseText(5), 8),
  ];
  const { run } = scriptedLoop(replies, INITIAL, runtime);
  const outcome = await run();

  expect(outcome.complete).toBe(true);
  expect(outcome.toolCalls).toBe(3);
  expect(outcome.audit.retrievalBudget?.checkpoints).toEqual([
    { kind: "reread", phase: PHASE_ORDER[1], path: "README.md", count: 2 },
  ]);
  const countCheckpointMessages = (requestIndex: number): number => {
    const body = JSON.parse(outcome.audit.requests[requestIndex]!.wireBody) as {
      messages: { role: string; content?: unknown }[];
    };
    return body.messages.filter(
      (message) =>
        message.role === "user" &&
        typeof message.content === "string" &&
        message.content.includes("证据检查点"),
    ).length;
  };
  expect(countCheckpointMessages(2)).toBe(0);
  expect(countCheckpointMessages(3)).toBe(1);
  expect(countCheckpointMessages(outcome.audit.requests.length - 1)).toBe(1);
});

test("lite：从 Phase 5 起跑，只发 5/6 两阶段，complete=false 也不开第二轮", async () => {
  const script = fakeFetch([
    textReply(phaseText(4), 0),
    textReply(
      '{"verdicts":[{"id":"F001","pass":true,"reason":"evidence supports"}],"complete":false}',
      1,
    ),
  ]);
  const toolkit = buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF });
  const outcome = await runAgentReviewLoop({
    systemPrompt: SYSTEM,
    initialContextMessages: INITIAL,
    toolkit,
    apiKey: "test-key",
    fetch: script.fetch,
    runtime: sixPhaseRuntime(),
    lite: true,
    liteTrigger: "test-trigger",
  });

  expect(script.requests).toHaveLength(2);
  expect(outcome.rounds).toBe(1);
  expect(outcome.complete).toBe(true);
  expect(outcome.audit.phaseLog.map((entry) => entry.phase)).toEqual([
    PHASE_ORDER[4],
    PHASE_ORDER[5],
  ]);
  expect(outcome.audit.phaseLog.map((entry) => entry.requestCount)).toEqual([1, 1]);
  expect(outcome.audit.lite).toEqual({
    enabled: true,
    trigger: "test-trigger",
    skippedPhases: [1, 2, 3, 4],
    phaseProfile: "lite",
    maxRounds: 1,
  });
});

test("工具预算：total 用尽后拒绝，回包带动态剩余，审计记 denied.total", async () => {
  const budget = new ToolBudget({
    files: ["Foo.java"],
    profile: { base: 1, perFile: 0, minCalls: 1, maxCalls: 1 },
    perFileFloor: 0,
    perFileCapRequested: 1,
    phase6ReserveRatio: 0,
    externalFileCap: 1,
    maxHopDepth: 1,
    attemptMultiplier: 2,
    mode: "enforce",
    disabledTools: [],
  });
  const replies = [
    toolReply(
      [
        { id: "call-a", name: "review_get_diff" },
        { id: "call-b", name: "review_get_diff" },
      ],
      0,
    ),
    textReply(phaseText(0), 1),
    textReply(phaseText(1), 2),
    textReply(phaseText(2), 3),
    textReply(phaseText(3), 4),
    textReply(phaseText(4), 5),
    textReply(phaseText(5), 6),
  ];
  const outcome = await scriptedLoop(
    replies,
    INITIAL,
    sixPhaseRuntime(),
    undefined,
    undefined,
    undefined,
    budget,
  ).run();

  expect(outcome.audit.toolBudget).toMatchObject({
    mode: "enforce",
    total: 1,
    executed: 1,
    denied: { total: 1 },
  });
  expect(outcome.audit.toolCallLog[1]?.resultSummary).toContain("Tool budget denied (total)");
  expect(outcome.audit.toolCallLog[1]?.resultSummary).toContain("total 1/1");
  expect(outcome.audit.truncationReasons).toContain(TRUNCATION_TOOL_BUDGET);
});

test("R-29 探索计划：Phase 4 计划外调用被拒，计划内调用执行并进审计", async () => {
  const plan =
    '{"neededContext":[{"file":"README.md","direction":"file","hop":1,"reason":"确认入口","priority":"must"}],"reason":"需要入口"}';
  const replies = [
    textReply(phaseText(0), 0),
    textReply(phaseText(1), 1),
    textReply(plan, 2),
    toolReply(
      [
        { id: "unplanned", name: "review_get_diff" },
        { id: "planned", name: "review_get_file", args: { path: "README.md" } },
      ],
      3,
    ),
    textReply('{"notes":"已读入口"}', 4),
    textReply(phaseText(4), 5),
    textReply(phaseText(5), 6),
  ];
  const outcome = await scriptedLoop(replies, INITIAL, sixPhaseRuntime()).run();

  expect(outcome.audit.explorationPlan).toMatchObject({
    source: "phase3",
    planned: 1,
    executed: 1,
    unplanned: 1,
    mustReserve: 1,
    mustSkipped: 0,
    denied: { plan: 1 },
  });
  expect(outcome.audit.explorationPlan?.items[0]).toMatchObject({
    file: "README.md",
    status: "executed",
    executions: 1,
  });
  expect(outcome.audit.toolCallLog[0]?.resultSummary).toContain("not in the Phase 3 exploration plan");
});

test("R-29 探索计划：Phase 4 没调用计划条目 → skipped not-called", async () => {
  const plan =
    '{"neededContext":[{"file":"README.md","direction":"file","hop":1,"reason":"确认入口","priority":"must"}],"reason":"需要入口"}';
  const replies = [
    textReply(phaseText(0), 0),
    textReply(phaseText(1), 1),
    textReply(plan, 2),
    textReply('{"notes":"无工具"}', 3),
    textReply(phaseText(4), 4),
    textReply(phaseText(5), 5),
  ];
  const outcome = await scriptedLoop(replies, INITIAL, sixPhaseRuntime()).run();

  expect(outcome.audit.explorationPlan).toMatchObject({
    planned: 1,
    executed: 0,
    unplanned: 0,
    mustReserve: 1,
    mustSkipped: 1,
  });
  expect(outcome.audit.explorationPlan?.items[0]).toMatchObject({
    status: "skipped",
    skipReason: "not-called",
  });
});

test("R-30 lite：缺 explorationCoverage 时补一次，审计 coverage 与确定性计划", async () => {
  const litePlan = [
    {
      file: "README.md",
      direction: "file" as const,
      hop: 1,
      reason: "读取入口",
      priority: "must" as const,
      startLine: 1,
      endLine: 40,
    },
  ];
  const script = fakeFetch([
    textReply('{"candidates":[]}', 0),
    textReply(
      '{"explorationCoverage":[{"file":"README.md","status":"checked","reason":"已看入口"}]}',
      1,
    ),
    textReply(phaseText(5), 2),
  ]);
  const toolkit = buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF });
  const outcome = await runAgentReviewLoop({
    systemPrompt: SYSTEM,
    initialContextMessages: INITIAL,
    toolkit,
    apiKey: "test-key",
    fetch: script.fetch,
    runtime: sixPhaseRuntime(),
    lite: true,
    litePlan,
  });

  expect(script.requests).toHaveLength(3);
  expect(outcome.audit.phaseLog).toHaveLength(2);
  expect(outcome.audit.explorationPlan).toMatchObject({
    source: "lite-deterministic",
    planned: 1,
    executed: 0,
    mustSkipped: 1,
  });
  expect(outcome.audit.explorationCoverage).toEqual({
    source: "model",
    items: [{ file: "README.md", status: "checked", reason: "已看入口" }],
    missingFiles: [],
    retried: true,
  });
});

test("R-30 lite：review.get_diff 被禁用，计划外调用只记 unplanned", async () => {
  const litePlan = [
    {
      file: "README.md",
      direction: "file" as const,
      hop: 1,
      reason: "读取入口",
      priority: "must" as const,
    },
  ];
  const script = fakeFetch([
    toolReply([{ id: "diff", name: "review_get_diff" }], 0),
    textReply(
      '{"explorationCoverage":[{"file":"README.md","status":"skipped","reason":"未读"}]}',
      1,
    ),
    textReply(phaseText(5), 2),
  ]);
  const toolkit = buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF });
  const outcome = await runAgentReviewLoop({
    systemPrompt: SYSTEM,
    initialContextMessages: INITIAL,
    toolkit,
    apiKey: "test-key",
    fetch: script.fetch,
    runtime: sixPhaseRuntime(),
    lite: true,
    litePlan,
  });

  expect(outcome.audit.toolCallLog[0]?.resultSummary).toContain("disabled in lite mode");
  expect(outcome.audit.explorationPlan).toMatchObject({
    planned: 1,
    executed: 0,
    unplanned: 1,
  });
  expect(outcome.audit.explorationCoverage).toMatchObject({
    items: [{ file: "README.md", status: "skipped", reason: "未读" }],
    retried: false,
  });
});

// ---- 逐文件覆盖契约（limits.exploration.fileCoverage=enforce） ----

function fileCoverageRuntime(): ReviewRuntime {
  const base = sixPhaseRuntime();
  return {
    ...base,
    limits: {
      ...base.limits,
      exploration: { ...base.limits.exploration, fileCoverage: "enforce" },
    },
  };
}

function runWithCoverage(
  replies: readonly FakeReply[],
  options: {
    readonly diff?: string;
    readonly runtime?: ReviewRuntime;
    readonly lite?: boolean;
    readonly litePlan?: readonly {
      readonly file: string;
      readonly direction: "file";
      readonly hop: 1;
      readonly reason: string;
      readonly priority: "must";
    }[];
  } = {},
) {
  const diff = options.diff ?? DIFF;
  const script = fakeFetch([...replies]);
  const toolkit = buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff });
  return runAgentReviewLoop({
    systemPrompt: SYSTEM,
    initialContextMessages: INITIAL,
    mrDiff: diff,
    toolkit,
    apiKey: "test-key",
    fetch: script.fetch,
    runtime: options.runtime ?? fileCoverageRuntime(),
    ...(options.lite === true ? { lite: true } : {}),
    ...(options.litePlan !== undefined ? { litePlan: options.litePlan } : {}),
  });
}

test("逐文件覆盖契约：Phase 5 注入文件清单，缺 fileCoverage 时补问一次并保留候选", async () => {
  const script = fakeFetch([
    textReply(phaseText(0), 0),
    textReply(phaseText(1), 1),
    textReply(phaseText(2), 2),
    textReply(phaseText(3), 3),
    textReply(`{"candidates":[${JSON.stringify(VALID_CANDIDATE)}]}`, 4),
    textReply('{"fileCoverage":[{"file":"Foo.java","status":"reviewed"}]}', 5),
    textReply(phaseText(5), 6),
  ]);
  const toolkit = buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF });
  const outcome = await runAgentReviewLoop({
    systemPrompt: SYSTEM,
    initialContextMessages: INITIAL,
    mrDiff: DIFF,
    toolkit,
    apiKey: "test-key",
    fetch: script.fetch,
    runtime: fileCoverageRuntime(),
  });

  expect(script.requests).toHaveLength(7);
  expect(JSON.stringify(outcome.audit.requests[4]?.messages)).toContain("本遍文件清单");
  expect(JSON.stringify(outcome.audit.requests[4]?.messages)).toContain("Foo.java — 1 hunk(s)");
  expect(JSON.stringify(outcome.audit.requests[4]?.messages)).toContain("otherFilesSummary");
  expect(JSON.stringify(outcome.audit.requests[4]?.messages)).toContain("不要仅因路径像测试文件或测试基线就跳过");
  expect(JSON.stringify(outcome.audit.requests[5]?.messages)).toContain("缺少以下文件的 fileCoverage");
  expect(outcome.findings).toHaveLength(1);
  expect(outcome.audit.phaseLog).toHaveLength(6);
  expect(outcome.audit.fileCoverage).toEqual({
    source: "model",
    items: [{ file: "Foo.java", status: "reviewed" }],
    missingFiles: ["Foo.java"],
    stillMissing: [],
    skipped: [],
    retried: true,
    unknownFiles: [],
    duplicateFiles: [],
    invalidEntries: 0,
  });
});

test("逐文件覆盖契约：补问后仍缺失只记录 stillMissing，不再无限追问", async () => {
  const script = fakeFetch([
    textReply(phaseText(0), 0),
    textReply(phaseText(1), 1),
    textReply(phaseText(2), 2),
    textReply(phaseText(3), 3),
    textReply('{"candidates":[]}', 4),
    textReply('{"fileCoverage":[]}', 5),
    textReply(phaseText(5), 6),
  ]);
  const toolkit = buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF });
  const outcome = await runAgentReviewLoop({
    systemPrompt: SYSTEM,
    initialContextMessages: INITIAL,
    mrDiff: DIFF,
    toolkit,
    apiKey: "test-key",
    fetch: script.fetch,
    runtime: fileCoverageRuntime(),
  });

  expect(script.requests).toHaveLength(7);
  expect(outcome.audit.fileCoverage).toMatchObject({
    items: [],
    missingFiles: ["Foo.java"],
    stillMissing: ["Foo.java"],
    retried: true,
  });
});

test("逐文件覆盖契约：重复/未知/缺 reason 的条目被校验并留痕", async () => {
  const multiDiff = [
    "--- a/Foo.java",
    "+++ b/Foo.java",
    "@@ -1,1 +1,1 @@",
    "-old",
    "+new",
    "--- a/Bar.java",
    "+++ b/Bar.java",
    "@@ -1,1 +1,1 @@",
    "-old",
    "+new",
  ].join("\n");
  const outcome = await runWithCoverage(
    [
      textReply(phaseText(0), 0),
      textReply(phaseText(1), 1),
      textReply(phaseText(2), 2),
      textReply(phaseText(3), 3),
      textReply(
        JSON.stringify({
          candidates: [],
          fileCoverage: [
            { file: "Foo.java", status: "reviewed" },
            { file: "Foo.java", status: "reviewed" },
            { file: "Ghost.java", status: "reviewed" },
            { file: "Bar.java", status: "skipped" },
            { file: "Bar.java", status: "skipped", reason: "纯生成文件，仅版本号变化" },
          ],
        }),
        4,
      ),
      textReply(phaseText(5), 5),
    ],
    { diff: multiDiff },
  );

  expect(outcome.audit.fileCoverage).toEqual({
    source: "model",
    items: [
      { file: "Foo.java", status: "reviewed" },
      { file: "Bar.java", status: "skipped", reason: "纯生成文件，仅版本号变化" },
    ],
    missingFiles: [],
    stillMissing: [],
    skipped: [{ file: "Bar.java", status: "skipped", reason: "纯生成文件，仅版本号变化" }],
    retried: false,
    unknownFiles: ["Ghost.java"],
    duplicateFiles: ["Foo.java"],
    invalidEntries: 1,
  });
});

test("逐文件覆盖契约：lite 兼容 explorationCoverage/checked 字段", async () => {
  const litePlan = [
    {
      file: "Foo.java",
      direction: "file" as const,
      hop: 1 as const,
      reason: "读取入口",
      priority: "must" as const,
    },
  ];
  const outcome = await runWithCoverage(
    [
      textReply('{"candidates":[],"explorationCoverage":[{"file":"Foo.java","status":"checked"}]}', 0),
      textReply(phaseText(5), 1),
    ],
    { lite: true, litePlan },
  );

  expect(outcome.audit.fileCoverage).toMatchObject({
    items: [{ file: "Foo.java", status: "reviewed" }],
    missingFiles: [],
    stillMissing: [],
    retried: false,
  });
  expect(outcome.audit.explorationCoverage).toBeUndefined();
});

// ---- Skill-only（ADR-0153）：跳过通用 Phase 1–5，只跑 Skill + Skill 口径 Phase 6 ----

/** skill-only 的 skillPass 接线（submit 契约 + 片内文件集） */
function skillOnlyPass(skills: readonly RuleSkill[]) {
  return {
    skills,
    toolkitFor: () => buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF }),
    skillOnly: true,
    shardFiles: ["src/main/java/Foo.java"],
  };
}

/** skill 会话第 1 回合：走 review_submit_candidates 工具提交 */
function submitReply(candidates: readonly unknown[], index: number): FakeReply {
  return toolReply(
    [
      {
        id: "call-submit",
        name: "review_submit_candidates",
        args: {
          candidates,
          files: [{ file: "src/main/java/Foo.java", status: "checked" }],
        },
      },
    ],
    index,
  );
}

test("skill-only：主会话零通用阶段请求；Skill 会话种子 = 初始上下文；Phase 6 用 Skill 口径指令", async () => {
  const script = fakeFetch([
    // skill 会话：submit 工具回合 + 确认文本回合（2 个请求）
    submitReply([SKILL_CANDIDATE], 0),
    textReply("已提交", 1),
    // 主会话：只有 Phase 6（1 个请求）
    textReply(
      `{"verdicts":[{"id":"${SKILL_CANDIDATE.id}","pass":true,"reason":"evidence supports"}],"complete":true}`,
      2,
    ),
  ]);

  const outcome = await runAgentReviewLoop({
    systemPrompt: SYSTEM,
    initialContextMessages: INITIAL,
    toolkit: buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF }),
    apiKey: "test-key",
    fetch: script.fetch,
    runtime: sixPhaseRuntime(),
    skillOnly: true,
    skillPass: skillOnlyPass([skillFixture()]),
  });

  // 请求面：主会话只有 Phase 6（通用 Phase 1–5 请求 = 0）；skill 会话走独立转录
  expect(script.requests).toHaveLength(3);
  expect(outcome.audit.requests).toHaveLength(1);
  expect(outcome.audit.phaseLog.map((record) => record.phase)).toEqual([
    "Evidence Verification",
  ]);

  // Skill 会话种子 = 初始上下文（不是 Phase 5 快照）：转录首条 user 消息就是
  // 初始 MR 消息，第二条是 skill 调用语（工具面断言在 skill-pass.test.ts，
  // 那边的 scriptedFetch 记录请求体）
  const skillMessages = outcome.skillTranscripts[0]?.capture.messages ?? [];
  expect(skillMessages[0]).toMatchObject({ role: "user", content: "mr message" });
  expect(skillMessages[1]?.role).toBe("user");

  // Phase 6 wire：Skill 口径指令打头 + skill 候选清单；不含通用判据句
  const phase6 = JSON.parse(outcome.audit.requests[0].wireBody) as {
    messages: { role: string; content: string }[];
    tools: { function?: { name?: string } }[];
  };
  const content = phase6.messages.at(-1)?.content ?? "";
  expect(content.indexOf(SKILL_ONLY_VERIFICATION_INSTRUCTION)).toBe(0);
  expect(content).toContain(SKILL_CANDIDATE.id);
  expect(content).toContain("本次运行没有通用检视");
  expect(content).not.toContain("若候选不是本次变更引入或加重");
  // 主会话（Phase 6）工具面不含 submit 工具
  expect(
    (phase6.tools ?? []).map((tool) => tool.function?.name),
  ).not.toContain("review_submit_candidates");

  // 收口：findings = skill 候选；来源表只有 ruleSkillName
  expect(outcome.findings.map((finding) => finding.id)).toEqual([SKILL_CANDIDATE.id]);
  expect(outcome.skillByMergeKey.get(findingContentKey(SKILL_CANDIDATE))).toEqual({
    ruleSkillName: "rules.zip",
  });
  expect(outcome.rounds).toBe(1);

  // skillPassLog：工具通道 + 覆盖完整（coverageMissing 缺席）
  expect(outcome.skillPassLog[0]).toMatchObject({
    round: 1,
    skill: "sample-rule",
    status: "ok",
    candidateCount: 1,
    submission: "tool",
  });
  expect("coverageMissing" in (outcome.skillPassLog[0] ?? {})).toBe(false);

  // 审计：skillOnly 记录在场
  expect(outcome.audit.skillOnly).toEqual({
    enabled: true,
    skippedPhases: [1, 2, 3, 4, 5],
    phaseProfile: "skill-only",
    maxRounds: 1,
    verify: "phase6",
    shardCount: 1,
    skillCount: 1,
  });
  // lite 键不出现（skill-only 压制 lite）
  expect(outcome.audit.lite).toBeUndefined();
});

test("skill-only：无候选（空提交）→ 跳过 Phase 6，零主会话请求，合法空结果", async () => {
  const script = fakeFetch([
    submitReply([], 0),
    textReply("已提交（无发现）", 1),
  ]);

  const outcome = await runAgentReviewLoop({
    systemPrompt: SYSTEM,
    initialContextMessages: INITIAL,
    toolkit: buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF }),
    apiKey: "test-key",
    fetch: script.fetch,
    runtime: sixPhaseRuntime(),
    skillOnly: true,
    skillPass: skillOnlyPass([skillFixture()]),
  });

  expect(script.requests).toHaveLength(2);
  expect(outcome.audit.requests).toHaveLength(0);
  expect(outcome.audit.phaseLog).toEqual([]);
  expect(outcome.findings).toEqual([]);
  expect(outcome.complete).toBe(true);
  expect(outcome.skillPassLog[0]).toMatchObject({ status: "empty", submission: "tool" });
  expect(outcome.audit.skillOnly).toMatchObject({
    phaseProfile: "skill-only",
    skillCount: 1,
  });
  expect("verifyFallback" in (outcome.audit.skillOnly ?? {})).toBe(false);
  // runId / firstRequestAt 取最早 Skill 请求（transcript 仍可用）
  expect(outcome.transcript.firstRequestAt).toBeInstanceOf(Date);
});

test("skill-only：装载后无可用 Skill → fail fast（不回退通用检视，零请求）", async () => {
  const script = fakeFetch([]);
  const degraded = skillFixture({ degradedReason: "SKILL.md missing" });

  await runAgentReviewLoop({
    systemPrompt: SYSTEM,
    initialContextMessages: INITIAL,
    toolkit: buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF }),
    apiKey: "test-key",
    fetch: script.fetch,
    runtime: sixPhaseRuntime(),
    skillOnly: true,
    skillPass: skillOnlyPass([degraded]),
  }).then(
    () => {
      throw new Error("expected skill-only run without usable skills to fail");
    },
    (error: unknown) => {
      expect((error as Error).message).toMatch(/没有可用的 Skill/);
    },
  );
  expect(script.requests).toHaveLength(0);
});

test("skill-only：全部 Skill 会话失败 → 非零（错误列出各 Skill 原因）", async () => {
  const script = fakeFetch([
    // skill 会话：provider error → failed/session
    { text: "", usage: usageOf(0), finishReason: "content_filter" },
  ]);

  await runAgentReviewLoop({
    systemPrompt: SYSTEM,
    initialContextMessages: INITIAL,
    toolkit: buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF }),
    apiKey: "test-key",
    fetch: script.fetch,
    runtime: sixPhaseRuntime(),
    skillOnly: true,
    skillPass: skillOnlyPass([skillFixture()]),
  }).then(
    () => {
      throw new Error("expected all-failed skill-only run to fail");
    },
    (error: unknown) => {
      expect((error as Error).message).toMatch(/全部 Skill 会话失败/);
      expect((error as Error).message).toContain("sample-rule");
    },
  );
});

test("skill-only：Phase 6 provider error → verifyFallback（确定性接受，不静默丢候选）", async () => {
  const script = fakeFetch([
    submitReply([SKILL_CANDIDATE], 0),
    textReply("已提交", 1),
    // Phase 6：provider 错误（stopReason error）
    { text: "", usage: usageOf(2), finishReason: "content_filter" },
  ]);

  const outcome = await runAgentReviewLoop({
    systemPrompt: SYSTEM,
    initialContextMessages: INITIAL,
    toolkit: buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF }),
    apiKey: "test-key",
    fetch: script.fetch,
    runtime: sixPhaseRuntime(),
    skillOnly: true,
    skillPass: skillOnlyPass([skillFixture()]),
  });

  // 候选存活（确定性接受），不会被 VERIFICATION_FAILED 拦截
  expect(outcome.findings.map((finding) => finding.id)).toEqual([SKILL_CANDIDATE.id]);
  expect(
    outcome.audit.rejections.some((rejection) => rejection.stage === "VERIFICATION_FAILED"),
  ).toBe(false);
  expect(outcome.audit.skillOnly).toMatchObject({ verifyFallback: true });
  expect(outcome.audit.phaseLog[0]?.note).toContain("verifyFallback");
});

test("skill-only：Phase 6 解析失败（重试后仍失败）→ verifyFallback", async () => {
  const script = fakeFetch([
    submitReply([SKILL_CANDIDATE], 0),
    textReply("已提交", 1),
    // Phase 6 首答：不可解析
    textReply("not-json-garbage", 2),
    // 同会话重试回答：仍不可解析
    textReply("still-not-json", 3),
  ]);

  const outcome = await runAgentReviewLoop({
    systemPrompt: SYSTEM,
    initialContextMessages: INITIAL,
    toolkit: buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF }),
    apiKey: "test-key",
    fetch: script.fetch,
    runtime: sixPhaseRuntime(),
    skillOnly: true,
    skillPass: skillOnlyPass([skillFixture()]),
    // 短窗口 LLM 修复注入为「失败」——测试只走 salvage + 会话内重试两层
    phaseReplyRepair: async () => undefined,
  });

  expect(outcome.findings.map((finding) => finding.id)).toEqual([SKILL_CANDIDATE.id]);
  expect(outcome.audit.skillOnly).toMatchObject({ verifyFallback: true });
  expect(outcome.audit.phaseLog[0]?.parseFailure).toMatchObject({
    expected: "verdicts",
  });
  expect(outcome.audit.phaseLog[0]?.note).toContain("verifyFallback");
});

test("skill-only：Phase 6 显式 pass:false 仍被尊重（fallback 只补缺失裁决）", async () => {
  const script = fakeFetch([
    submitReply([SKILL_CANDIDATE], 0),
    textReply("已提交", 1),
    textReply(
      `{"verdicts":[{"id":"${SKILL_CANDIDATE.id}","pass":false,"reason":"证据不支撑"}],"complete":true}`,
      2,
    ),
  ]);

  const outcome = await runAgentReviewLoop({
    systemPrompt: SYSTEM,
    initialContextMessages: INITIAL,
    toolkit: buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF }),
    apiKey: "test-key",
    fetch: script.fetch,
    runtime: sixPhaseRuntime(),
    skillOnly: true,
    skillPass: skillOnlyPass([skillFixture()]),
  });

  // 显式驳回生效：候选被 VERIFICATION_FAILED 拦截，且不是 verifyFallback
  expect(outcome.findings).toEqual([]);
  expect(
    outcome.audit.rejections.some(
      (rejection) => rejection.stage === "VERIFICATION_FAILED",
    ),
  ).toBe(true);
  expect(outcome.audit.skillOnly).not.toMatchObject({ verifyFallback: true });
});
