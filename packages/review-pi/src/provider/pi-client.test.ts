import { expect, test, vi } from "vitest";
import type { AssistantMessage, Context, FetchFunction, UserMessage } from "@earendil-works/pi-ai";
import { estimateContextTokens } from "@earendil-works/pi-ai/utils/estimate";
import { deepseekProvider } from "@earendil-works/pi-ai/providers/deepseek";
import { setRequestTimelineSink, type RequestTimelineEntry } from "../observability/request-timeline.js";
import { fakeFetch } from "./fake-fetch.js";
import {
  GATEWAY_MAX_TOKENS,
  LOCKED_EFFORT_LABEL,
  LOCKED_REASONING_EFFORT,
  REVIEW_MODEL_ID,
  assistantText,
  captureWire,
  maxTokensFor,
  reviewModelOf,
  reviewStreamFn,
  type WireCapture,
} from "./pi-client.js";

// pi-ai 序列化缝（内核变量面）：真 provider + 真 SDK 序列化路径 + fake 传输适配器。
// wireBody = onPayload 序列化点捕获的请求原文（审计 requests[].wireBody 真源）。
// 请求面对齐 DSH deepseek 画像：官方直连不传 max_tokens（t 系列审计 wireBody 无此键）；
// 网关档例外——显式发送输出预算，避免继承网关请求默认值（实测 2048 静默截断）。
// 锁档纪律（DSH 线 ADR-0002）：审计 effort 标签 "default"，线上档位 reasoning_effort "high"。
// 零网络纪律：全链只经注入的 fetch；globalThis.fetch 被替换为抛错探针仍全程可用。

const API_KEY = "offline-test";

function user(text: string): UserMessage {
  return { role: "user", content: text, timestamp: 0 };
}

const BASE_CONTEXT: Context = {
  systemPrompt: "You are the reviewer.",
  messages: [user("Review the diff.")],
};

interface TurnInput {
  readonly context: Context;
  readonly apiKey: string;
  readonly modelId?: string;
  readonly baseUrl?: string;
  readonly maxOutputTokens?: number | null;
  readonly maxRetries?: number;
  readonly maxRetryDelayMs?: number;
  readonly timeoutMs?: number;
  readonly fetch?: FetchFunction;
}

/**
 * 单回合 harness：直接走 provider 序列化点（原生产 `runReviewTurn` 测试入口已删，
 * ADR-0089）。测试与生产使用同一条 `deepseekProvider().stream` 路径。
 */
async function runReviewTurn(
  input: TurnInput,
): Promise<{ readonly message: AssistantMessage; readonly wire: WireCapture }> {
  const model = reviewModelOf(input.modelId, input.baseUrl);
  const maxTokens = maxTokensFor(model.baseUrl, input.maxOutputTokens);
  let wire: WireCapture | undefined;
  const stream = deepseekProvider().stream(model, input.context, {
    apiKey: input.apiKey,
    ...(input.fetch !== undefined ? { fetch: input.fetch } : {}),
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    reasoningEffort: LOCKED_REASONING_EFFORT,
    ...(input.maxRetries !== undefined ? { maxRetries: input.maxRetries } : {}),
    ...(input.maxRetryDelayMs !== undefined
      ? { maxRetryDelayMs: input.maxRetryDelayMs }
      : {}),
    ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    onPayload: (payload) => {
      wire = captureWire(payload);
    },
  });
  const message = await stream.result();
  if (message.stopReason === "error") {
    throw new Error(
      `review turn failed: ${message.errorMessage ?? "provider returned an error stop reason"}`,
    );
  }
  if (wire === undefined) {
    throw new Error("pi-ai did not reach the onPayload serialization point (wire capture missing)");
  }
  return { message, wire };
}

test("runReviewTurn：onPayload 序列化点捕获 wireBody 原文（模型 / 锁档 effort / 无 max_tokens / 无 tools）", async () => {
  const script = fakeFetch([
    { text: '{"summary":"ok"}', usage: { promptTokens: 100, completionTokens: 20, cacheReadTokens: 40 } },
  ]);
  const { message, wire } = await runReviewTurn({
    context: BASE_CONTEXT,
    apiKey: API_KEY,
    fetch: script.fetch,
  });

  expect(message.stopReason).toBe("stop");

  const parsed = JSON.parse(wire.wireBody) as Record<string, unknown>;
  expect(parsed.model).toBe("deepseek-v4-flash");
  expect(parsed.messages).toEqual([
    { role: "system", content: "You are the reviewer." },
    { role: "user", content: "Review the diff." },
  ]);
  expect(parsed.thinking).toEqual({ type: "enabled" });
  expect(parsed.reasoning_effort).toBe("high");
  expect(parsed.stream).toBe(true);
  // DSH deepseek 画像不传 max_tokens（t 系列审计 wireBody 无此键）；本用例无工具。
  expect("max_tokens" in parsed).toBe(false);
  expect("tools" in parsed).toBe(false);

  expect(wire.model).toBe(REVIEW_MODEL_ID);
  expect(wire.effort).toBe(LOCKED_EFFORT_LABEL);
  // 审计 requests[].messages ≡ wireBody.messages（同源投影，不允许两套序列化）。
  expect(wire.messages).toEqual(parsed.messages);
  expect(wire.tools).toEqual([]);
});

test("runReviewTurn：两段 content delta 拼接为回复文本，usage 按缓存口径折算", async () => {
  const script = fakeFetch([
    {
      text: '{"id":"F001","severity":"high"}',
      usage: { promptTokens: 100, completionTokens: 20, cacheReadTokens: 40 },
    },
  ]);
  const { message } = await runReviewTurn({ context: BASE_CONTEXT, apiKey: API_KEY, fetch: script.fetch });

  expect(message.stopReason).toBe("stop");
  expect(assistantText(message)).toBe('{"id":"F001","severity":"high"}');
  // pi-ai openai-completions：input = max(0, prompt_tokens − cacheRead − cacheWrite)。
  expect(message.usage).toMatchObject({ input: 60, output: 20, cacheRead: 40 });
});

test("runReviewTurn：assistant 回复回填上下文重放（deepseek 画像补空 reasoning_content）", async () => {
  const script = fakeFetch([
    { text: "phase-1 reply", usage: { promptTokens: 10, completionTokens: 5, cacheReadTokens: 0 } },
    { text: "phase-2 reply", usage: { promptTokens: 20, completionTokens: 6, cacheReadTokens: 0 } },
  ]);
  const turn1 = await runReviewTurn({ context: BASE_CONTEXT, apiKey: API_KEY, fetch: script.fetch });
  const turn2 = await runReviewTurn({
    context: {
      ...BASE_CONTEXT,
      messages: [...BASE_CONTEXT.messages, turn1.message, user("Phase 2: verify the finding.")],
    },
    apiKey: API_KEY,
    fetch: script.fetch,
  });

  expect(assistantText(turn1.message)).toBe("phase-1 reply");
  expect(assistantText(turn2.message)).toBe("phase-2 reply");

  // deepseek 画像 requiresReasoningContentOnAssistantMessages：无 thinking 的重放
  // assistant 条目补 reasoning_content: ""（pi 内核身份，审计如实记录实际序列化）。
  const parsed = JSON.parse(turn2.wire.wireBody) as { messages: unknown[] };
  expect(parsed.messages).toEqual([
    { role: "system", content: "You are the reviewer." },
    { role: "user", content: "Review the diff." },
    { role: "assistant", content: "phase-1 reply", reasoning_content: "" },
    { role: "user", content: "Phase 2: verify the finding." },
  ]);
});

test("runReviewTurn：零网络纪律——globalThis.fetch 抛错探针不被触碰", async () => {
  const originalFetch = globalThis.fetch;
  const networkProbe = vi.fn(() => {
    throw new Error("network access is disabled in offline tests");
  });
  globalThis.fetch = networkProbe as unknown as typeof globalThis.fetch;
  try {
    const script = fakeFetch([
      { text: "ok", usage: { promptTokens: 1, completionTokens: 1, cacheReadTokens: 0 } },
    ]);
    const { message } = await runReviewTurn({ context: BASE_CONTEXT, apiKey: API_KEY, fetch: script.fetch });
    expect(message.stopReason).toBe("stop");
  } finally {
    globalThis.fetch = originalFetch;
  }
  expect(networkProbe).not.toHaveBeenCalled();
});

test("runReviewTurn：stopReason error（finish_reason content_filter）→ 缝显式抛错", async () => {
  const script = fakeFetch([
    {
      text: "partial",
      finishReason: "content_filter",
      usage: { promptTokens: 1, completionTokens: 1, cacheReadTokens: 0 },
    },
  ]);
  await expect(
    runReviewTurn({ context: BASE_CONTEXT, apiKey: API_KEY, fetch: script.fetch }),
  ).rejects.toThrow(/content_filter/);
});

// ---- 网关注入（#4）：baseUrl 经 model.baseUrl 展开缝，自由 model id（#45 语义） ----

const GATEWAY_URL = "https://gw.example.com/v1";

test("runReviewTurn：缺省 baseUrl → 官方 api.deepseek.com；请求 URL 由 fake 适配器留痕", async () => {
  const script = fakeFetch([
    { text: "ok", usage: { promptTokens: 1, completionTokens: 1, cacheReadTokens: 0 } },
  ]);
  await runReviewTurn({ context: BASE_CONTEXT, apiKey: API_KEY, fetch: script.fetch });
  expect(script.requests[0]?.url).toBe("https://api.deepseek.com/chat/completions");
});

test("runReviewTurn：baseUrl 覆盖 → 请求命中网关端点（${baseUrl}/chat/completions）", async () => {
  const script = fakeFetch([
    { text: "ok", usage: { promptTokens: 1, completionTokens: 1, cacheReadTokens: 0 } },
  ]);
  await runReviewTurn({
    context: BASE_CONTEXT,
    apiKey: API_KEY,
    baseUrl: GATEWAY_URL,
    fetch: script.fetch,
  });
  expect(script.requests[0]?.url).toBe(`${GATEWAY_URL}/chat/completions`);
});

test("runReviewTurn：目录外自由 model id 可发（钉住模型画像作模板），wire 与捕获面一致", async () => {
  const script = fakeFetch([
    { text: "ok", usage: { promptTokens: 1, completionTokens: 1, cacheReadTokens: 0 } },
  ]);
  const { wire } = await runReviewTurn({
    context: BASE_CONTEXT,
    apiKey: API_KEY,
    baseUrl: GATEWAY_URL,
    modelId: "custom-gateway-model",
    fetch: script.fetch,
  });
  const parsed = JSON.parse(wire.wireBody) as Record<string, unknown>;
  // wire 携带自由 id；锁档序列化（thinking/reasoning_effort）不随 id 改变
  expect(parsed.model).toBe("custom-gateway-model");
  expect(wire.model).toBe("custom-gateway-model");
  expect(parsed.thinking).toEqual({ type: "enabled" });
  expect(parsed.reasoning_effort).toBe("high");
});

test("maxTokensFor：官方直连不发；网关档显式预算；配置值恒优先（ADR-0025）", () => {
  expect(maxTokensFor(undefined)).toBeUndefined();
  expect(maxTokensFor("https://api.deepseek.com")).toBeUndefined();
  expect(maxTokensFor("https://api.deepseek.com/")).toBeUndefined();
  expect(maxTokensFor("  https://api.deepseek.com  ")).toBeUndefined();
  // 判档归一化（ADR-0026）：scheme/host 大小写不改变档位——否则官方直连也发
  // max_tokens，ADR-0002 的 wire 字节对齐会悄悄破掉
  expect(maxTokensFor("HTTPS://API.DEEPSEEK.COM")).toBeUndefined();
  expect(maxTokensFor("https://api.deepseek.com//")).toBeUndefined();
  // 路径不同就不是官方端点（/v1 是另一个 base URL）
  expect(maxTokensFor("https://api.deepseek.com/v1")).toBe(GATEWAY_MAX_TOKENS);
  expect(maxTokensFor(GATEWAY_URL)).toBe(GATEWAY_MAX_TOKENS);
  // 配置了 reviewer.maxOutputTokens 即优先（官方直连也发）——字段可空，null = 自动判档
  expect(maxTokensFor(GATEWAY_URL, 8192)).toBe(8192);
  expect(maxTokensFor(undefined, 16384)).toBe(16384);
  expect(maxTokensFor(GATEWAY_URL, null)).toBe(GATEWAY_MAX_TOKENS);
  // 取值校验在配置层（fail fast），这里只做整数化
  expect(maxTokensFor(GATEWAY_URL, 8192.9)).toBe(8192);
});

test("runReviewTurn：网关档 wire 显式带 max_tokens（不继承网关请求默认值）", async () => {
  const script = fakeFetch([
    { text: "ok", usage: { promptTokens: 1, completionTokens: 1, cacheReadTokens: 0 } },
  ]);
  const { wire } = await runReviewTurn({
    context: BASE_CONTEXT,
    apiKey: API_KEY,
    baseUrl: GATEWAY_URL,
    fetch: script.fetch,
  });
  const parsed = JSON.parse(wire.wireBody) as Record<string, unknown>;
  expect(parsed.max_tokens).toBe(GATEWAY_MAX_TOKENS);
});

test("runReviewTurn：配置 maxOutputTokens 覆盖经网关请求落到 wire", async () => {
  const script = fakeFetch([
    { text: "ok", usage: { promptTokens: 1, completionTokens: 1, cacheReadTokens: 0 } },
  ]);
  const { wire } = await runReviewTurn({
    context: BASE_CONTEXT,
    apiKey: API_KEY,
    baseUrl: GATEWAY_URL,
    maxOutputTokens: 8192,
    fetch: script.fetch,
  });
  expect((JSON.parse(wire.wireBody) as Record<string, unknown>).max_tokens).toBe(8192);
});

test("runReviewTurn：modelId 空白 → fail fast（自由 id 非空校验）", async () => {
  const script = fakeFetch([
    { text: "ok", usage: { promptTokens: 1, completionTokens: 1, cacheReadTokens: 0 } },
  ]);
  await expect(
    runReviewTurn({ context: BASE_CONTEXT, apiKey: API_KEY, modelId: "   ", fetch: script.fetch }),
  ).rejects.toThrow(/model id/);
  expect(script.requests).toHaveLength(0);
});

// ??????ADR-0076???????? = attempt ? + request ??????
// ?? wire ?? / ???????
test("reviewStreamFn ????attempt + request ?????/???? usage", async () => {
  const entries: RequestTimelineEntry[] = [];
  setRequestTimelineSink((entry) => entries.push(entry));
  try {
    const script = fakeFetch([
      {
        text: "hello world",
        usage: { promptTokens: 40, completionTokens: 7, cacheReadTokens: 10 },
      },
    ]);
    const streamFn = reviewStreamFn({
      apiKey: API_KEY,
      fetch: script.fetch,
      timeline: {
        scope: () => ({
          site: "main",
          round: 1,
          phase: "risk_classification",
          phaseIndex: 2,
        }),
      },
    });
    const stream = await streamFn(
      reviewModelOf(undefined, "https://gw.example.com/v1"),
      BASE_CONTEXT,
      {},
    );
    const message = await stream.result();
    expect(message.stopReason).toBe("stop");
  } finally {
    setRequestTimelineSink(null);
  }

  expect(entries.map((entry) => entry.kind)).toEqual(["attempt", "request"]);
  const attempt = entries[0];
  if (attempt?.kind !== "attempt") {
    throw new Error("expected attempt line");
  }
  expect(attempt.status).toBe(200);
  expect(attempt.error).toBeNull();
  expect(attempt.headers?.["content-type"]).toContain("text/event-stream");
  expect(attempt.attempt).toBe(1);
  const request = entries[1];
  if (request?.kind !== "request") {
    throw new Error("expected request line");
  }
  expect(request.site).toBe("main");
  expect(request.phase).toBe("risk_classification");
  expect(request.phaseIndex).toBe(2);
  expect(request.baseUrlHost).toBe("gw.example.com");
  expect(request.stopReason).toBe("stop");
  expect(request.attempts).toBe(1);
  expect(request.firstDeltaAt).not.toBeNull();
  expect(request.lastDeltaAt).not.toBeNull();
  expect(request.deltaChars).toBe("hello world".length);
  expect(request.usage).toEqual({
    inputTokens: 30,
    outputTokens: 7,
    cacheReadTokens: 10,
  });
});

test("???????????????????????", async () => {
  const entries: RequestTimelineEntry[] = [];
  setRequestTimelineSink(null);
  const script = fakeFetch([
    { text: "ok", usage: { promptTokens: 1, completionTokens: 1, cacheReadTokens: 0 } },
  ]);
  const streamFn = reviewStreamFn({
    apiKey: API_KEY,
    fetch: script.fetch,
    timeline: { scope: () => ({ site: "main" }) },
  });
  const stream = await streamFn(reviewModelOf(undefined, undefined), BASE_CONTEXT, {});
  await stream.result();
  expect(entries).toHaveLength(0);
});

// ??????ADR-0077????????????? ? ???????????
// ???? replay 0/1 ??? request ??onPayload ???????
test("reviewStreamFn ???????????????? replay 0/1", async () => {
  const entries: RequestTimelineEntry[] = [];
  setRequestTimelineSink((entry) => entries.push(entry));
  const script = fakeFetch([
    { text: "recovered", usage: { promptTokens: 3, completionTokens: 2, cacheReadTokens: 0 } },
  ]);
  let calls = 0;
  let payloadCalls = 0;
  const fetch: FetchFunction = async (input, init) => {
    calls += 1;
    if (calls === 1) {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("data: {}\n\n"));
          controller.error(new TypeError("terminated", { cause: { code: "UND_ERR_SOCKET" } }));
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    }
    return script.fetch(input, init);
  };
  try {
    const streamFn = reviewStreamFn({
      apiKey: API_KEY,
      fetch,
      timeline: {
        scope: () => ({ site: "main", round: 1, phase: "risk_classification", phaseIndex: 2 }),
      },
      replay: { attempts: 2, budgetMs: 0, baseDelayMs: 0, maxDelayMs: 0 },
    });
    const stream = await streamFn(
      reviewModelOf(undefined, "https://gw.example.com/v1"),
      BASE_CONTEXT,
      { onPayload: () => { payloadCalls += 1; } },
    );
    const message = await stream.result();
    expect(message.stopReason).toBe("stop");
  } finally {
    setRequestTimelineSink(null);
  }

  const requests = entries.filter(
    (entry): entry is Extract<RequestTimelineEntry, { kind: "request" }> => entry.kind === "request",
  );
  expect(requests.map((entry) => entry.replay)).toEqual([0, 1]);
  expect(requests[0]?.error?.kind).toBe("transport");
  expect(requests[0]?.error?.code).toBe("UND_ERR_SOCKET");
  expect(requests[1]?.stopReason).toBe("stop");
  expect(requests[1]?.error).toBeNull();
  // ??????? onPayload??? requests[] / requestId ???
  expect(payloadCalls).toBe(1);
});

// ADR-0101：干净 EOF（body 正常读完、但没有任何 finish_reason）也按流截断重放。
function truncatedSseResponse(): Response {
  const frame = `data: ${JSON.stringify({
    id: "chatcmpl-truncated",
    object: "chat.completion.chunk",
    model: "deepseek-v4-flash",
    choices: [{ index: 0, delta: { content: "partial" }, finish_reason: null }],
  })}\n\n`;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(frame));
      // 干净 EOF：没有 finish_reason、没有 [DONE]，但 body 正常结束。
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function requestLines(entries: readonly RequestTimelineEntry[]) {
  return entries.filter(
    (entry): entry is Extract<RequestTimelineEntry, { kind: "request" }> => entry.kind === "request",
  );
}

test("干净 EOF（无 finish_reason）按流截断重放（ADR-0101）", async () => {
  const entries: RequestTimelineEntry[] = [];
  setRequestTimelineSink((entry) => entries.push(entry));
  const script = fakeFetch([
    { text: "recovered", usage: { promptTokens: 3, completionTokens: 2, cacheReadTokens: 0 } },
  ]);
  let calls = 0;
  let payloadCalls = 0;
  const fetch: FetchFunction = async (input, init) => {
    calls += 1;
    return calls === 1 ? truncatedSseResponse() : script.fetch(input, init);
  };
  try {
    const streamFn = reviewStreamFn({
      apiKey: API_KEY,
      fetch,
      timeline: {
        scope: () => ({ site: "main", round: 1, phase: "risk_classification", phaseIndex: 2 }),
      },
      replay: { attempts: 2, budgetMs: 0, baseDelayMs: 0, maxDelayMs: 0 },
    });
    const stream = await streamFn(
      reviewModelOf(undefined, "https://gw.example.com/v1"),
      BASE_CONTEXT,
      { onPayload: () => { payloadCalls += 1; } },
    );
    const message = await stream.result();
    expect(message.stopReason).toBe("stop");
  } finally {
    setRequestTimelineSink(null);
  }

  expect(calls).toBe(2);
  const requests = requestLines(entries);
  expect(requests.map((entry) => entry.replay)).toEqual([0, 1]);
  expect(requests[0]?.stopReason).toBe("error");
  expect(requests[0]?.error?.kind).toBe("provider");
  expect(requests[0]?.error?.message).toContain("Stream ended without finish_reason");
  expect(requests[1]?.stopReason).toBe("stop");
  expect(payloadCalls).toBe(1);
});

test("content_filter（有 finish_reason）不重放（ADR-0101 排除项）", async () => {
  const entries: RequestTimelineEntry[] = [];
  setRequestTimelineSink((entry) => entries.push(entry));
  const script = fakeFetch([
    { text: "blocked", finishReason: "content_filter", usage: { promptTokens: 3, completionTokens: 2, cacheReadTokens: 0 } },
    { text: "unused", usage: { promptTokens: 3, completionTokens: 2, cacheReadTokens: 0 } },
  ]);
  try {
    const streamFn = reviewStreamFn({
      apiKey: API_KEY,
      fetch: script.fetch,
      timeline: { scope: () => ({ site: "main" }) },
      replay: { attempts: 2, budgetMs: 0, baseDelayMs: 0, maxDelayMs: 0 },
    });
    const stream = await streamFn(
      reviewModelOf(undefined, "https://gw.example.com/v1"),
      BASE_CONTEXT,
      {},
    );
    const message = await stream.result();
    expect(message.stopReason).toBe("error");
  } finally {
    setRequestTimelineSink(null);
  }

  expect(script.requests).toHaveLength(1);
  const requests = requestLines(entries);
  expect(requests.map((entry) => entry.replay)).toEqual([0]);
  expect(requests[0]?.error?.message).toContain("content_filter");
});

test("没有 start 的失败（HTTP 4xx）不重放（ADR-0101 排除项）", async () => {
  const entries: RequestTimelineEntry[] = [];
  setRequestTimelineSink((entry) => entries.push(entry));
  let calls = 0;
  const fetch: FetchFunction = async () => {
    calls += 1;
    return new Response(JSON.stringify({ error: { message: "bad request" } }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    const streamFn = reviewStreamFn({
      apiKey: API_KEY,
      fetch,
      timeline: { scope: () => ({ site: "main" }) },
      replay: { attempts: 2, budgetMs: 0, baseDelayMs: 0, maxDelayMs: 0 },
    });
    const stream = await streamFn(
      reviewModelOf(undefined, "https://gw.example.com/v1"),
      BASE_CONTEXT,
      {},
    );
    const message = await stream.result();
    expect(message.stopReason).toBe("error");
  } finally {
    setRequestTimelineSink(null);
  }

  expect(calls).toBe(1);
  const requests = requestLines(entries);
  expect(requests.map((entry) => entry.replay)).toEqual([0]);
});

test("aborted 不重放（ADR-0101 排除项）", async () => {
  const entries: RequestTimelineEntry[] = [];
  setRequestTimelineSink((entry) => entries.push(entry));
  const controller = new AbortController();
  let calls = 0;
  const fetch: FetchFunction = async () => {
    calls += 1;
    const frame = `data: ${JSON.stringify({
      id: "chatcmpl-aborted",
      object: "chat.completion.chunk",
      model: "deepseek-v4-flash",
      choices: [{ index: 0, delta: { content: "partial" }, finish_reason: null }],
    })}\n\n`;
    const stream = new ReadableStream<Uint8Array>({
      start(inner) {
        inner.enqueue(new TextEncoder().encode(frame));
        controller.abort();
        inner.close();
      },
    });
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
  };
  try {
    const streamFn = reviewStreamFn({
      apiKey: API_KEY,
      fetch,
      timeline: { scope: () => ({ site: "main" }) },
      replay: { attempts: 2, budgetMs: 0, baseDelayMs: 0, maxDelayMs: 0 },
    });
    const stream = await streamFn(
      reviewModelOf(undefined, "https://gw.example.com/v1"),
      BASE_CONTEXT,
      { signal: controller.signal },
    );
    const message = await stream.result();
    expect(message.stopReason).toBe("aborted");
  } finally {
    setRequestTimelineSink(null);
  }

  expect(calls).toBe(1);
  const requests = requestLines(entries);
  expect(requests.map((entry) => entry.replay)).toEqual([0]);
});

// ADR-0102：B = 发送前按窗口收窄输出预算；A = 溢出 400 时减半重试。

function maxTokensOf(init: RequestInit | undefined): number | undefined {
  const raw = init?.body;
  const text =
    typeof raw === "string"
      ? raw
      : raw instanceof Uint8Array
        ? new TextDecoder().decode(raw)
        : undefined;
  if (text === undefined) {
    return undefined;
  }
  const parsed = JSON.parse(text) as { max_tokens?: number };
  return parsed.max_tokens;
}

function requestBodyOf(init: RequestInit | undefined): Record<string, unknown> {
  const raw = init?.body;
  const text =
    typeof raw === "string"
      ? raw
      : raw instanceof Uint8Array
        ? new TextDecoder().decode(raw)
        : "";
  return text === "" ? {} : (JSON.parse(text) as Record<string, unknown>);
}

test("reviewStreamFn：thinking off 不发 reasoning_effort，按 deepseek 兼容格式发 thinking disabled", async () => {
  const bodies: Record<string, unknown>[] = [];
  const script = fakeFetch([
    { text: "ok", usage: { promptTokens: 1, completionTokens: 1, cacheReadTokens: 0 } },
  ]);
  const fetch: FetchFunction = async (input, init) => {
    bodies.push(requestBodyOf(init));
    return script.fetch(input, init);
  };
  const streamFn = reviewStreamFn({ apiKey: API_KEY, fetch, thinking: "off" });
  const stream = await streamFn(
    reviewModelOf(undefined, "https://gw.example.com/v1"),
    BASE_CONTEXT,
    {},
  );
  const message = await stream.result();
  expect(message.stopReason).toBe("stop");
  expect(bodies[0]?.thinking).toEqual({ type: "disabled" });
  expect("reasoning_effort" in (bodies[0] ?? {})).toBe(false);
});

test("reviewStreamFn：thinking off + thinkingExtras 按 smoke 实测字段注入并抑制默认 thinking", async () => {
  for (const [extras, expected] of [
    [
      { chat_template_kwargs: { enable_thinking: false } },
      { chat_template_kwargs: { enable_thinking: false } },
    ],
    [
      { thinking: { type: "disabled" } },
      { thinking: { type: "disabled" } },
    ],
  ] as const) {
    const bodies: Record<string, unknown>[] = [];
    const script = fakeFetch([
      { text: "ok", usage: { promptTokens: 1, completionTokens: 1, cacheReadTokens: 0 } },
    ]);
    const fetch: FetchFunction = async (input, init) => {
      bodies.push(requestBodyOf(init));
      return script.fetch(input, init);
    };
    const streamFn = reviewStreamFn({
      apiKey: API_KEY,
      fetch,
      thinking: "off",
      thinkingExtras: extras,
    });
    const stream = await streamFn(
      reviewModelOf("qwen3-coder", "https://gw.example.com/v1"),
      BASE_CONTEXT,
      {},
    );
    const message = await stream.result();
    expect(message.stopReason).toBe("stop");
    expect(bodies[0]).toMatchObject(expected);
    expect("reasoning_effort" in (bodies[0] ?? {})).toBe(false);
    if ("chat_template_kwargs" in extras) {
      expect("thinking" in (bodies[0] ?? {})).toBe(false);
    }
  }
});

test("reviewStreamFn：thinking on / 缺省保持锁档 thinking enabled + reasoning_effort high", async () => {
  for (const thinking of [undefined, "on"] as const) {
    const bodies: Record<string, unknown>[] = [];
    const script = fakeFetch([
      { text: "ok", usage: { promptTokens: 1, completionTokens: 1, cacheReadTokens: 0 } },
    ]);
    const fetch: FetchFunction = async (input, init) => {
      bodies.push(requestBodyOf(init));
      return script.fetch(input, init);
    };
    const streamFn = reviewStreamFn({
      apiKey: API_KEY,
      fetch,
      ...(thinking !== undefined ? { thinking } : {}),
    });
    const stream = await streamFn(
      reviewModelOf(undefined, "https://gw.example.com/v1"),
      BASE_CONTEXT,
      {},
    );
    const message = await stream.result();
    expect(message.stopReason).toBe("stop");
    expect(bodies[0]?.thinking).toEqual({ type: "enabled" });
    expect(bodies[0]?.reasoning_effort).toBe("high");
  }
});

test("reviewStreamFn：thinkingEffort=omit 保持 thinking enabled 但不传 reasoning_effort", async () => {
  const bodies: Record<string, unknown>[] = [];
  const script = fakeFetch([
    { text: "ok", usage: { promptTokens: 1, completionTokens: 1, cacheReadTokens: 0 } },
  ]);
  const fetch: FetchFunction = async (input, init) => {
    bodies.push(requestBodyOf(init));
    return script.fetch(input, init);
  };
  const streamFn = reviewStreamFn({
    apiKey: API_KEY,
    fetch,
    thinking: "on",
    thinkingEffort: "omit",
  });
  const stream = await streamFn(
    reviewModelOf("qwen3.8-27b", "https://gw.example.com/v1"),
    BASE_CONTEXT,
    {},
  );
  const message = await stream.result();
  expect(message.stopReason).toBe("stop");
  expect(bodies[0]?.thinking).toEqual({ type: "enabled" });
  expect("reasoning_effort" in (bodies[0] ?? {})).toBe(false);
});

test("reviewStreamFn：thinkingEffort 显式档位透传 reasoning_effort", async () => {
  for (const effort of ["xhigh", "medium", "low"] as const) {
    const bodies: Record<string, unknown>[] = [];
    const script = fakeFetch([
      { text: "ok", usage: { promptTokens: 1, completionTokens: 1, cacheReadTokens: 0 } },
    ]);
    const fetch: FetchFunction = async (input, init) => {
      bodies.push(requestBodyOf(init));
      return script.fetch(input, init);
    };
    const streamFn = reviewStreamFn({
      apiKey: API_KEY,
      fetch,
      thinking: "on",
      thinkingEffort: effort,
    });
    const stream = await streamFn(
      reviewModelOf("qwen3.8-27b", "https://gw.example.com/v1"),
      BASE_CONTEXT,
      {},
    );
    const message = await stream.result();
    expect(message.stopReason).toBe("stop");
    expect(bodies[0]?.thinking).toEqual({ type: "enabled" });
    expect(bodies[0]?.reasoning_effort).toBe(effort);
  }
});

function overflow400(): Response {
  return new Response(
    JSON.stringify({
      code: "InvalidParameter",
      type: "invalid_request_error",
      message:
        "This model's maximum context length is 204800 tokens. However, you requested 32768 output tokens and your prompt contains at least 172033 input tokens, for a total of at least 204801 tokens. Please reduce the length of the input prompt or the number of requested output tokens. (parameter=input_tokens, value=172033)",
      param: null,
    }),
    { status: 400, headers: { "content-type": "application/json" } },
  );
}

test("B：配置 contextWindow 后发送前收窄 max_tokens（ADR-0102）", async () => {
  const longContext: Context = {
    systemPrompt: BASE_CONTEXT.systemPrompt,
    messages: [user("x".repeat(20_000))],
  };
  const bodies: (number | undefined)[] = [];
  const script = fakeFetch([
    { text: "ok", usage: { promptTokens: 1, completionTokens: 1, cacheReadTokens: 0 } },
  ]);
  const fetch: FetchFunction = async (input, init) => {
    bodies.push(maxTokensOf(init));
    return script.fetch(input, init);
  };
  const streamFn = reviewStreamFn({
    apiKey: API_KEY,
    fetch,
    maxOutputTokens: 32_768,
    contextWindow: 20_000,
  });
  const stream = await streamFn(
    reviewModelOf(undefined, "https://gw.example.com/v1"),
    longContext,
    {},
  );
  await stream.result();

  const estimate = estimateContextTokens(longContext);
  const estimatedInput =
    estimate.usageTokens + Math.ceil(estimate.trailingTokens * 1.25);
  const expected = Math.min(32_768, 20_000 - estimatedInput - 4_096);
  expect(bodies).toEqual([expected]);
  expect(expected).toBeLessThan(32_768);
  expect(expected).toBeGreaterThanOrEqual(2_048);
});

test("B：输入逼近窗口时本地 fail fast，零请求（ADR-0102）", () => {
  const hugeContext: Context = {
    systemPrompt: BASE_CONTEXT.systemPrompt,
    messages: [user("x".repeat(100_000))],
  };
  let calls = 0;
  const streamFn = reviewStreamFn({
    apiKey: API_KEY,
    fetch: async () => {
      calls += 1;
      throw new Error("should not be called");
    },
    maxOutputTokens: 32_768,
    contextWindow: 10_000,
  });
  expect(() =>
    streamFn(reviewModelOf(undefined, "https://gw.example.com/v1"), hugeContext, {}),
  ).toThrow(/context window exceeded before request/);
  expect(calls).toBe(0);
});

test("A：溢出 400 减半 max_tokens 后重试成功（ADR-0102）", async () => {
  const entries: RequestTimelineEntry[] = [];
  setRequestTimelineSink((entry) => entries.push(entry));
  const bodies: (number | undefined)[] = [];
  const script = fakeFetch([
    { text: "recovered", usage: { promptTokens: 3, completionTokens: 2, cacheReadTokens: 0 } },
  ]);
  let calls = 0;
  const fetch: FetchFunction = async (input, init) => {
    calls += 1;
    bodies.push(maxTokensOf(init));
    return calls === 1 ? overflow400() : script.fetch(input, init);
  };
  try {
    const streamFn = reviewStreamFn({
      apiKey: API_KEY,
      fetch,
      maxOutputTokens: 32_768,
      timeline: { scope: () => ({ site: "main" }) },
      replay: { attempts: 2, budgetMs: 0, baseDelayMs: 0, maxDelayMs: 0 },
    });
    const stream = await streamFn(
      reviewModelOf(undefined, "https://gw.example.com/v1"),
      BASE_CONTEXT,
      {},
    );
    const message = await stream.result();
    expect(message.stopReason).toBe("stop");
  } finally {
    setRequestTimelineSink(null);
  }

  expect(calls).toBe(2);
  expect(bodies).toEqual([32_768, 16_384]);
  const requests = requestLines(entries);
  expect(requests).toHaveLength(2);
  expect(requests[0]?.overflowRetry).toBeUndefined();
  expect(requests[1]?.overflowRetry).toBe(1);
});

test("A：非溢出 400 不重试（ADR-0102）", async () => {
  let calls = 0;
  const fetch: FetchFunction = async () => {
    calls += 1;
    return new Response(JSON.stringify({ error: { message: "invalid parameter" } }), {
      status: 400,
      headers: { "content-type": "application/json" },
    });
  };
  const streamFn = reviewStreamFn({
    apiKey: API_KEY,
    fetch,
    maxOutputTokens: 32_768,
    replay: { attempts: 2, budgetMs: 0, baseDelayMs: 0, maxDelayMs: 0 },
  });
  const stream = await streamFn(
    reviewModelOf(undefined, "https://gw.example.com/v1"),
    BASE_CONTEXT,
    {},
  );
  const message = await stream.result();
  expect(message.stopReason).toBe("error");
  expect(calls).toBe(1);
});

test("A：持续溢出最多重试两次后失败（ADR-0102）", async () => {
  let calls = 0;
  const fetch: FetchFunction = async () => {
    calls += 1;
    return overflow400();
  };
  const streamFn = reviewStreamFn({
    apiKey: API_KEY,
    fetch,
    maxOutputTokens: 32_768,
    replay: { attempts: 2, budgetMs: 0, baseDelayMs: 0, maxDelayMs: 0 },
  });
  const stream = await streamFn(
    reviewModelOf(undefined, "https://gw.example.com/v1"),
    BASE_CONTEXT,
    {},
  );
  const message = await stream.result();
  expect(message.stopReason).toBe("error");
  expect(calls).toBe(3); // 首次 + 两次降预算重试
});

test("stream idle：200 后 body 静默 → idle 超时并报错（ADR-0148）", async () => {
  let calls = 0;
  const fetch: FetchFunction = async () => {
    calls += 1;
    return new Response(
      new ReadableStream<Uint8Array>({
        start() {
          // 永不 enqueue / close：模拟网关返回 200 后 SSE 一个字节都不发。
        },
      }),
      { status: 200, headers: { "content-type": "text/event-stream" } },
    );
  };
  const streamFn = reviewStreamFn({
    apiKey: API_KEY,
    fetch,
    idleTimeoutMs: 25,
  });
  const stream = await streamFn(
    reviewModelOf(undefined, "https://gw.example.com/v1"),
    BASE_CONTEXT,
    {},
  );
  const message = await Promise.race([
    stream.result(),
    new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error("test timeout: stream did not settle")), 2_000);
    }),
  ]);
  expect(calls).toBe(1);
  expect(message.stopReason).toBe("error");
  expect(message.errorMessage ?? "").toContain("stream idle timeout");
});
