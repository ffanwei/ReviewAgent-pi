import { expect, test } from "vitest";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { FetchFunction } from "@earendil-works/pi-ai";
import { sseBody, type FakeReply } from "../provider/fake-fetch.js";
import { DEFAULT_REVIEW_RUNTIME } from "../shared/review-runtime.js";
import { createInertContextLedger } from "../tools/ledger.js";
import { reviewToolSchemas } from "../tools/registry.js";
import type { ReviewToolkit } from "../tools/toolkit.js";
import { SYSTEM_PROMPT } from "../loop/system-prompt.js";
import type { RuleSkill } from "./rule-skill.js";
import { runSkillPass, settleWithinGrace, SKILL_PRIORITY_SUFFIX } from "./skill-pass.js";

// 单个 skill 检视会话（ADR-0014 决策 3/4/6/11）：
// - 独立 Agent，种子 = 主会话 Phase 5 末 messages 快照；
// - 工具面 = 可见检视工具（空语料下 6 个）+ bash；
// - 失败三态：ok / empty / failed（带 failureStage）；
// - 独立转录原料（写盘在 run 层）。

const PACK_ROOT = "C:\\cache\\deadbeef\\sample-rule";

const VISIBLE_SCHEMAS = reviewToolSchemas().filter(
  (schema) => schema.name !== "review.search_rule" && schema.name !== "review.search_history",
);

const SKILL: RuleSkill = {
  name: "sample-rule",
  description: "Sample project rule skill",
  content: "Check every public method for a null guard.",
  filePath: `${PACK_ROOT}\\SKILL.md`,
  digest: "deadbeef",
  source: { kind: "zip", path: ".review-rules/rules.zip" },
  diagnostics: [],
};

const SEED: AgentMessage[] = [
  { role: "user", content: [{ type: "text", text: "seed-1 (initial MR message)" }], timestamp: 1 },
  { role: "user", content: [{ type: "text", text: "seed-2 (phase 5 instruction)" }], timestamp: 2 },
];

/** 记录请求体（OpenAI SDK 以 fetch(url, { body: <json string> }) 调用注入缝） */
function scriptedFetch(replies: readonly FakeReply[]): {
  fetch: FetchFunction;
  bodies: Record<string, unknown>[];
} {
  const bodies: Record<string, unknown>[] = [];
  let calls = 0;
  const fetchFn = (async (_input: unknown, init?: RequestInit) => {
    calls += 1;
    bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
    const reply = replies[calls - 1];
    if (reply === undefined) {
      throw new Error(`no scripted reply for request ${calls}`);
    }
    return new Response(sseBody(reply), {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  }) as FetchFunction;
  return { fetch: fetchFn, bodies };
}

function stubToolkit(executed: string[] = []): ReviewToolkit {
  return {
    schemas: VISIBLE_SCHEMAS,
    ledger: createInertContextLedger(),
    micro: DEFAULT_REVIEW_RUNTIME.limits.micro,
    executeTool: async (name) => {
      executed.push(name);
      return `tool result: ${name}`;
    },
  };
}

const ZERO = { promptTokens: 0, completionTokens: 0, cacheReadTokens: 0 } as const;

function candidate(id: string, rule: unknown, line = 11): Record<string, unknown> {
  return {
    id,
    severity: "P2",
    category: "BUG",
    file: "src/main/java/com/example/Alpha.java",
    line,
    title: "Missing null guard on a public method",
    description: "A public method dereferences its argument without a null guard.",
    evidence: [`src/main/java/com/example/Alpha.java:${line} public int getBase() {`],
    rule,
    confidence: 0.8,
  };
}

function candidatesReply(candidates: readonly unknown[]): FakeReply {
  return { text: JSON.stringify({ candidates }), usage: ZERO };
}

function baseOptions(overrides: Partial<Parameters<typeof runSkillPass>[0]> = {}) {
  return {
    round: 1,
    skill: SKILL,
    systemPrompt: SYSTEM_PROMPT,
    seedMessages: SEED,
    toolkit: stubToolkit(),
    apiKey: "offline-test",
    ...overrides,
  };
}

test("独立会话：复用 system prompt、种子历史原样、可见工具面、真实 pack 路径、独立转录", async () => {
  const script = scriptedFetch([candidatesReply([candidate("S1", "sample-rule")])]);
  const outcome = await runSkillPass(baseOptions({ fetch: script.fetch }));

  const body = script.bodies[0] as {
    messages: { role: string; content: unknown }[];
    tools?: { function?: { name?: string } }[];
  };
  // Zone A 复用：同一 SYSTEM_PROMPT 前缀 + Skill 优先尾注（主会话字节不变）
  expect(body.messages[0]).toEqual({
    role: "system",
    content: `${SYSTEM_PROMPT}\n\n${SKILL_PRIORITY_SUFFIX}`,
  });
  // 种子 = 主会话 Phase 5 末快照（原样，不改写）
  expect(body.messages[1]).toMatchObject({ role: "user", content: [{ type: "text", text: "seed-1 (initial MR message)" }] });
  expect(body.messages[2]).toMatchObject({ role: "user", content: [{ type: "text", text: "seed-2 (phase 5 instruction)" }] });
  // 首条新消息 = skill 块（真实 pack 路径）+ 输出契约
  const invocation = body.messages.at(-1)?.content as { type: string; text?: string }[];
  const text = invocation.map((block) => block.text ?? "").join("");
  expect(text).toContain(`<skill name="sample-rule" location="${PACK_ROOT}\\SKILL.md">`);
  expect(text).toContain(`References are relative to ${PACK_ROOT}.`);
  expect(text).toContain(SKILL.content);
  expect(text).toContain('1) skill 的 rules/ 文件里该规则若有 `#### 规则ID：<数字>`');
  expect(text).toContain('3) 只有无法对应到单条规则时才用 "sample-rule"');
  // 工具面 = 空语料下的可见检视工具 + bash
  expect((body.tools ?? []).map((tool) => tool.function?.name)).toEqual([
    "review_get_diff",
    "review_get_symbol",
    "review_get_file",
    "review_find_references",
    "review_get_call_chain",
    "review_search_code",
    "bash",
  ]);
  // ADR-0107：只改 skill 会话的 get_file 描述，告知可读包内文件
  const getFileTool = (body.tools ?? []).find(
    (tool) => tool.function?.name === "review_get_file",
  ) as { function?: { description?: string } } | undefined;
  expect(getFileTool?.function?.description).toContain("skill://<包内相对路径>");

  expect(outcome.record).toMatchObject({
    round: 1,
    skill: "sample-rule",
    status: "ok",
    requestCount: 1,
    toolCallCount: 0,
    candidateCount: 1,
    mergedCount: 0,
    ruleIds: ["sample-rule"],
  });
  expect(outcome.candidates).toHaveLength(1);
  expect(outcome.transcript).toBeDefined();
  const transcript = outcome.transcript;
  if (transcript === undefined) {
    throw new Error("expected a transcript");
  }
  expect(transcript.complete).toBe(true);
  expect(transcript.capture.messages.slice(0, SEED.length)).toEqual(SEED);
  expect(transcript.capture.messages).toHaveLength(SEED.length + 2); // 首条 user + 回复
  expect(transcript.capture.firstRequestAt).toBeInstanceOf(Date);
});

test("docMode：skill 会话的通用契约改用文档证据口径", async () => {
  const script = scriptedFetch([candidatesReply([candidate("S1", "sample-rule")])]);
  await runSkillPass(baseOptions({ fetch: script.fetch, docMode: true }));

  const body = script.bodies[0] as { messages: { role: string; content: unknown }[] };
  const invocation = body.messages.at(-1)?.content as { type: string; text?: string }[];
  const text = invocation.map((block) => block.text ?? "").join("");
  expect(text).toContain("检查本次变更文件（代码与文档）");
  expect(text).toContain("文档用引文 + 目标文件:行 + review.get_file 的结果");
  expect(text).toContain("若本 skill 的 SKILL.md 对证据、示例或严重级有更具体规定，以其为准");
});

test("跑通 0 候选 = empty（合法，不是失败；也没有 degradedReason）", async () => {
  const script = scriptedFetch([candidatesReply([])]);
  const outcome = await runSkillPass(baseOptions({ fetch: script.fetch }));

  expect(outcome.record).toMatchObject({
    status: "empty",
    candidateCount: 0,
    mergedCount: 0,
  });
  expect(outcome.record.degradedReason).toBeUndefined();
  expect(outcome.record.failureStage).toBeUndefined();
  expect(outcome.candidates).toEqual([]);
  expect(outcome.transcript?.complete).toBe(true);
});

test("解析失败 = failed/parse（带 degradedReason，候选为空）", async () => {
  // 第一次失败后会在同一会话内重试一次（ADR-0108）；这里两次都不合契约。
  const script = scriptedFetch([
    { text: "I could not decide.", usage: ZERO },
    { text: "still not the candidate JSON", usage: ZERO },
  ]);
  const outcome = await runSkillPass(baseOptions({ fetch: script.fetch }));

  expect(outcome.record).toMatchObject({
    status: "failed",
    failureStage: "parse",
    candidateCount: 0,
    requestCount: 2,
  });
  expect(String(outcome.record.degradedReason)).toContain("JSON");
  expect(String(outcome.record.degradedReason)).toContain("已重试 1 次");
  expect(outcome.candidates).toEqual([]);
  expect(outcome.transcript?.complete).toBe(false);
});

test("解析失败后同会话重试成功（ADR-0108）：只追加格式提醒，不重跑检索", async () => {
  const script = scriptedFetch([
    { text: JSON.stringify({ findings: [] }), usage: ZERO },
    candidatesReply([candidate("S1", "sample-rule")]),
  ]);
  const outcome = await runSkillPass(baseOptions({ fetch: script.fetch }));

  expect(outcome.record).toMatchObject({ status: "ok", candidateCount: 1, requestCount: 2 });
  expect(outcome.record.degradedReason).toBeUndefined();
  expect(outcome.candidates).toHaveLength(1);
  expect(outcome.transcript?.complete).toBe(true);
  // 第二次请求的末条消息是重试提醒，且原有种子/工具结果仍在
  const retryBody = script.bodies[1] as {
    messages: { role: string; content: { type: string; text?: string }[] }[];
  };
  const last = retryBody.messages.at(-1);
  expect(last?.role).toBe("user");
  expect(last?.content.map((block) => block.text ?? "").join("")).toContain(
    "上一次回复无法解析为规则 Skill 的候选清单",
  );
  const firstBody = script.bodies[0] as { messages: unknown[] };
  expect(retryBody.messages.length).toBeGreaterThan(firstBody.messages.length);
});

test("会话异常 = failed/session（provider/fetch 抛错不穿透 run）", async () => {
  const throwingFetch = (async () => {
    throw new Error("network exploded");
  }) as unknown as FetchFunction;
  const outcome = await runSkillPass(baseOptions({ fetch: throwingFetch }));

  expect(outcome.record).toMatchObject({ status: "failed", failureStage: "session" });
  expect(outcome.record.degradedReason?.length).toBeGreaterThan(0);
  // 请求已发出过 ⇒ 会话转录留有现场，但标记未完成
  expect(outcome.transcript?.complete ?? false).toBe(false);
});

test("会话超时 = failed/session（10 min 上界可注入）", async () => {
  const hangingFetch = ((_input: unknown, init?: RequestInit) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        reject(new DOMException("aborted", "AbortError"));
      });
    })) as FetchFunction;
  const outcome = await runSkillPass(baseOptions({ fetch: hangingFetch, timeoutMs: 25 }));

  expect(outcome.record).toMatchObject({ status: "failed", failureStage: "session" });
  expect(String(outcome.record.degradedReason)).toContain("timed out");
});

test("工具回合：可见工具经 executeTool 执行并回填，toolCallCount 记数", async () => {
  const executed: string[] = [];
  const script = scriptedFetch([
    {
      text: "let me look",
      toolCalls: [{ id: "call-1", name: "review_get_diff", arguments: {} }],
      usage: ZERO,
    },
    candidatesReply([candidate("S1", "sample-rule")]),
  ]);
  const outcome = await runSkillPass(
    baseOptions({ fetch: script.fetch, toolkit: stubToolkit(executed) }),
  );

  expect(executed).toEqual(["review.get_diff"]);
  expect(outcome.record).toMatchObject({ status: "ok", requestCount: 2, toolCallCount: 1 });
  const transcript = outcome.transcript;
  expect(transcript?.capture.messages.some((message) => message.role === "toolResult")).toBe(true);
});

test("ruleIds 首见序去重；非字符串 rule 忽略", async () => {
  const script = scriptedFetch([
    candidatesReply([
      candidate("S1", "alpha", 11),
      candidate("S2", "beta", 12),
      candidate("S3", "alpha", 13),
      candidate("S4", 42, 14),
    ]),
  ]);
  const outcome = await runSkillPass(baseOptions({ fetch: script.fetch }));
  expect(outcome.record.ruleIds).toEqual(["alpha", "beta"]);
});

// ADR-0014 验收 6：skill 会话可以有真实 pack 路径，但**主会话请求**不能有——
// 候选对象要进 Phase 6 请求，所以在这里把 pack 根换成占位符（原始措辞留在
// 本会话的独立转录里）。
test("候选文本里的 pack 根被净化成 <rule-skill>（含正斜杠写法，递归到数组/对象）", async () => {
  const raw = candidate("S1", "sample-rule");
  const script = scriptedFetch([
    candidatesReply([
      {
        ...raw,
        description: `Rule at ${PACK_ROOT}\\rules\\01-null-dereference.md is violated.`,
        evidence: [
          `${PACK_ROOT}/rules/02-resource-leak.md:3 close() is missing`,
          { file: `${PACK_ROOT}\\scripts\\filter_rules.py`, nested: [`${PACK_ROOT}\\x`] },
        ],
      },
    ]),
  ]);
  const outcome = await runSkillPass(baseOptions({ fetch: script.fetch }));

  const serialized = JSON.stringify(outcome.candidates);
  expect(serialized).not.toContain(PACK_ROOT);
  expect(serialized).not.toContain(PACK_ROOT.replaceAll("\\", "/"));
  // 数组与嵌套对象逐层净化
  expect(outcome.candidates[0]).toMatchObject({
    description: "Rule at <rule-skill>\\rules\\01-null-dereference.md is violated.",
    evidence: [
      "<rule-skill>/rules/02-resource-leak.md:3 close() is missing",
      { file: "<rule-skill>\\scripts\\filter_rules.py", nested: ["<rule-skill>\\x"] },
    ],
  });
  // 原始措辞不丢：独立转录里仍是未净化的原文（转录存的是模型回复字节，
  // 回复是 JSON，故 pack 根以转义形态出现）
  const reply = outcome.transcript?.capture.messages.filter((message) => message.role === "assistant").at(-1);
  if (reply === undefined) {
    throw new Error("expected an assistant reply in the transcript");
  }
  const replyText = (reply.content as { type: string; text?: string }[])
    .map((block) => block.text ?? "")
    .join("");
  expect(replyText).toContain(PACK_ROOT.replaceAll("\\", "\\\\"));
});

test("settleWithinGrace：永不 settle 的会话在宽限后返回，rejection 不泄漏（ADR-0150）", async () => {
  const startedAt = Date.now();
  await settleWithinGrace(new Promise<never>(() => undefined), 20);
  expect(Date.now() - startedAt).toBeLessThan(1_000);

  await expect(
    settleWithinGrace(Promise.reject(new Error("late failure")), 100),
  ).resolves.toBeUndefined();
});

// ---- skill-only（ADR-0153）：submit 工具契约 + 覆盖证明 + 兜底链 ----

const SHARD_FILE = "src/main/java/com/example/Alpha.java";

/** skill-only 基础选项（submit 契约 + 片内文件集） */
function skillOnlyOptions(overrides: Partial<Parameters<typeof runSkillPass>[0]> = {}) {
  return baseOptions({
    skillOnly: true,
    shardFiles: [SHARD_FILE],
    ...overrides,
  });
}

/** submit 工具调用回合 */
function submitToolReply(
  args: Record<string, unknown>,
  index: number,
): FakeReply {
  return {
    usage: ZERO,
    toolCalls: [{ id: `call-submit-${String(index)}`, name: "review_submit_candidates", arguments: args }],
  };
}

test("skill-only 工具面：有 review_submit_candidates、没有 review.get_diff；调用语引导走工具", async () => {
  const script = scriptedFetch([
    submitToolReply(
      { candidates: [candidate("S1", "sample-rule")], files: [{ file: SHARD_FILE, status: "checked" }] },
      0,
    ),
    candidatesReply([]),
  ]);
  await runSkillPass(skillOnlyOptions({ fetch: script.fetch }));

  const body = script.bodies[0] as {
    messages?: { role: string; content: unknown }[];
    tools?: { function?: { name?: string } }[];
  };
  const toolNames = (body.tools ?? []).map((tool) => tool.function?.name);
  expect(toolNames).toContain("review_submit_candidates");
  expect(toolNames).not.toContain("review_get_diff");
  expect(toolNames).toContain("bash");
  expect(toolNames).toContain("review_get_file");

  // 调用语：说明「只有初始上下文」+ submit 契约 + 粒度纪律
  const invocation = (body.messages ?? []).at(-1)?.content as { type: string; text?: string }[];
  const text = invocation.map((block) => block.text ?? "").join("");
  expect(text).toContain("只有本次检视的初始上下文");
  expect(text).toContain("review.submit_candidates");
  expect(text).toContain("不要套用通用");
  expect(text).toContain("各报一条");
  expect(text).not.toContain("不要重复主会话已报告");
});

test("skill-only 提交工具：合法提交 → 工具通道 + 覆盖证明完整", async () => {
  const script = scriptedFetch([
    submitToolReply(
      { candidates: [candidate("S1", "sample-rule")], files: [{ file: SHARD_FILE, status: "checked" }] },
      0,
    ),
    candidatesReply([]),
  ]);
  const outcome = await runSkillPass(skillOnlyOptions({ fetch: script.fetch }));

  expect(outcome.record).toMatchObject({
    status: "ok",
    requestCount: 2,
    candidateCount: 1,
    submission: "tool",
  });
  expect("coverageMissing" in outcome.record).toBe(false);
  expect(outcome.coverageFiles).toEqual([{ file: SHARD_FILE, status: "checked" }]);
  // 候选照常过 pack 路径净化
  expect(outcome.candidates).toHaveLength(1);
});

test("skill-only 提交工具：覆盖缺失 → 提交照常记录 + 审计 coverageMissing（不 fail）", async () => {
  const script = scriptedFetch([
    // 第一次：覆盖缺失（只有候选，没有 files 条目）
    submitToolReply({ candidates: [candidate("S1", "sample-rule")], files: [] }, 0),
    // 工具结果会提示补全；模型第二次只补 files
    submitToolReply(
      { candidates: [], files: [{ file: SHARD_FILE, status: "skipped", reason: "纯配置文件" }] },
      1,
    ),
    candidatesReply([]),
  ]);
  const outcome = await runSkillPass(skillOnlyOptions({ fetch: script.fetch }));

  expect(outcome.record).toMatchObject({ status: "ok", submission: "tool" });
  // 多次提交：候选按内容键合并（第一次 1 条 + 第二次 0 条 = 1）；files 取最后一次
  expect(outcome.candidates).toHaveLength(1);
  expect(outcome.coverageFiles).toEqual([
    { file: SHARD_FILE, status: "skipped", reason: "纯配置文件" },
  ]);
  expect("coverageMissing" in outcome.record).toBe(false);
});

test("skill-only 提交工具：模型不补全覆盖 → coverageMissing 记片内缺失文件", async () => {
  const script = scriptedFetch([
    submitToolReply({ candidates: [candidate("S1", "sample-rule")], files: [] }, 0),
    candidatesReply([]),
  ]);
  const outcome = await runSkillPass(skillOnlyOptions({ fetch: script.fetch }));

  expect(outcome.record).toMatchObject({ status: "ok", submission: "tool" });
  expect(outcome.record.coverageMissing).toEqual([SHARD_FILE]);
});

test("skill-only 提交工具：非法信封 → Error 文本 + 不记录；重提合法后成功", async () => {
  const script = scriptedFetch([
    // 缺 files → 硬错误（本次不记录）
    submitToolReply({ candidates: [candidate("S1", "sample-rule")] }, 0),
    // 模型重提：合法信封（skipped 无 reason 之外都齐）
    submitToolReply(
      {
        candidates: [candidate("S1", "sample-rule")],
        files: [{ file: SHARD_FILE, status: "checked" }],
      },
      1,
    ),
    candidatesReply([]),
  ]);
  const outcome = await runSkillPass(skillOnlyOptions({ fetch: script.fetch }));

  expect(outcome.record).toMatchObject({ status: "ok", submission: "tool", candidateCount: 1 });
  expect("coverageMissing" in outcome.record).toBe(false);
});

test("skill-only 多次提交合并：后提交覆盖同内容键；未知文件条目被忽略", async () => {
  const other = candidate("S1", "sample-rule");
  const updated = { ...other, title: "升级后的标题", description: "更完整的说明" };
  const script = scriptedFetch([
    submitToolReply(
      { candidates: [other], files: [{ file: SHARD_FILE, status: "checked" }] },
      0,
    ),
    submitToolReply(
      {
        candidates: [updated],
        files: [
          { file: SHARD_FILE, status: "checked" },
          { file: "not-in-shard.ts", status: "checked" },
        ],
      },
      1,
    ),
    candidatesReply([]),
  ]);
  const outcome = await runSkillPass(skillOnlyOptions({ fetch: script.fetch }));

  expect(outcome.candidates).toHaveLength(1);
  expect(outcome.candidates[0]).toMatchObject({ title: "升级后的标题" });
  // 片外文件被忽略：覆盖清单只有片内文件
  expect(outcome.coverageFiles).toEqual([{ file: SHARD_FILE, status: "checked" }]);
});

test("skill-only 无工具调用：文本直接解析 → text 通道 + 覆盖全缺失", async () => {
  const script = scriptedFetch([candidatesReply([candidate("S1", "sample-rule")])]);
  const outcome = await runSkillPass(skillOnlyOptions({ fetch: script.fetch }));

  expect(outcome.record).toMatchObject({ status: "ok", submission: "text", candidateCount: 1 });
  expect(outcome.record.coverageMissing).toEqual([SHARD_FILE]);
  expect(outcome.coverageFiles).toBeUndefined();
});

test("skill-only 解析失败 → 适配回合（skill-only 措辞引导工具）→ 恢复后仍是 text/工具通道", async () => {
  const script = scriptedFetch([
    { text: "我找到了一个空指针问题，建议……", usage: ZERO },
    // 适配回合后的回复：合法 JSON（模型没走工具）
    candidatesReply([candidate("S1", "sample-rule")]),
  ]);
  const outcome = await runSkillPass(skillOnlyOptions({ fetch: script.fetch }));

  expect(outcome.record).toMatchObject({ status: "ok", submission: "adapter", candidateCount: 1 });
  expect(outcome.record.coverageMissing).toEqual([SHARD_FILE]);
  // 适配消息是 skill-only 措辞（引导 submit 工具，点分工具名）
  const retryBody = script.bodies[1] as { messages: { role: string; content: unknown }[] };
  const retryText = JSON.stringify(retryBody.messages.at(-1)?.content ?? "");
  expect(retryText).toContain("review.submit_candidates");
});

test("skill-only 解析与适配都失败 → one-shot 转换兜底", async () => {
  // Agent 会话走 SSE 流式；one-shot 转换走非流式 JSON completion（同一注入 fetch 分发）
  const bodies: Record<string, unknown>[] = [];
  let calls = 0;
  const fetch = (async (_input: unknown, init?: RequestInit) => {
    calls += 1;
    bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
    if (calls <= 2) {
      // skill 会话两回合（首答 + 适配重试答）：都是垃圾文本
      const text = calls === 1 ? "完全不是 JSON 的回复" : "还是不是 JSON";
      return new Response(sseBody({ text, usage: ZERO }), {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    }
    // one-shot 转换回包：合法候选 JSON
    return new Response(
      JSON.stringify({
        choices: [
          { message: { role: "assistant", content: JSON.stringify({ candidates: [candidate("S1", "sample-rule")] }) } },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as FetchFunction;
  const outcome = await runSkillPass(skillOnlyOptions({ fetch }));

  expect(outcome.record).toMatchObject({ status: "ok", submission: "one-shot", candidateCount: 1 });
  expect(outcome.record.coverageMissing).toEqual([SHARD_FILE]);
  // one-shot 转换调用是独立的非流式请求（不带会话历史）
  expect(bodies.length).toBe(3);
  const oneShotBody = bodies[2] as {
    messages?: { role: string; content: unknown }[];
    response_format?: { type?: string };
    thinking?: unknown;
  };
  expect(oneShotBody.response_format).toEqual({ type: "json_object" });
  expect(oneShotBody.messages?.[0]?.role).toBe("system");
  // 缺省 agent=on：Agent 流式会话保留锁档开启思考；one-shot 兜底按 candidate-repair 关思考
  expect(bodies[0]?.thinking).toEqual({ type: "enabled" });
  expect(bodies[0]?.reasoning_effort).toBe("high");
  expect(oneShotBody.thinking).toEqual({ type: "disabled" });
});
