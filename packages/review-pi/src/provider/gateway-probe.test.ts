import { expect, test } from "vitest";
import type { FetchFunction } from "@earendil-works/pi-ai";
import {
  formatSmokeDiagnostics,
  modelEchoMatches,
  probeGatewayHealth,
  probeModelReachability,
  probeReasoningEffort,
  probeStreaming,
  probeThinkingOff,
  runSmokeProbes,
  THINKING_PROBE_PROMPT,
  THINKING_PROBE_PROMPTS,
} from "./gateway-probe.js";

// 冒烟双探针（#4，R4 网关+自由 id 关闭面）：网关健康（传输层可达）+
// 模型可达（鉴权/模型 id/请求体/回显），每类失败路径一条人话诊断。
// 期望措辞锚定真实失败形态：无 /v1 的网关 URL 会被静默路由到别的模型
// （本机 2026-09-19 实测：deepseek 请求 id 被路由到 glm-5.3-flash）——
// MODEL_MISMATCH 诊断必须点名这个签名。
// 离线纪律：fetch 全注入；诊断断言不含 key 值（哨兵断言）。

const BASE_URL = "https://gw.example.com/v1";
const API_KEY = "sk-probe-sentinel";
const MODEL_ID = "deepseek-v4-flash";

/** 请求捕获 + 脚本化响应的 fake 传输层（探针测试专用；非 SDK SSE 形态） */
function scriptedFetch(
  handler: (request: { url: string; init: RequestInit }) => Response | Promise<Response>,
): { fetch: FetchFunction; requests: { url: string; init: RequestInit }[] } {
  const requests: { url: string; init: RequestInit }[] = [];
  const fetch: FetchFunction = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    requests.push({ url, init: init ?? {} });
    return handler({ url, init: init ?? {} });
  };
  return { fetch, requests };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** SSE 回包：对象帧按 `data: <json>`，字符串帧按 `data: <text>`（如 [DONE]） */
function sseResponse(frames: readonly unknown[]): Response {
  const body = frames
    .map((frame) => `data: ${typeof frame === "string" ? frame : JSON.stringify(frame)}\n\n`)
    .join("");
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function networkError(cause?: unknown): never {
  throw new TypeError("fetch failed", { cause });
}

test("网关健康：网络错误（ENOTFOUND）→ 不可达 + 人话诊断含地址与 DNS 归因", async () => {
  const { fetch } = scriptedFetch(() => networkError({ code: "ENOTFOUND", message: "getaddrinfo ENOTFOUND gw.example.com" }));
  const result = await probeGatewayHealth({ baseUrl: BASE_URL, apiKey: API_KEY, fetch });
  expect(result.reachable).toBe(false);
  expect(result.diagnostic).toContain(BASE_URL);
  expect(result.diagnostic).toContain("DNS");
  expect(result.diagnostic).toContain("reviewer.baseUrl");
});

test("网关健康：任何 HTTP 响应（含 404）= 网关活着（健康探针只判传输层可达）", async () => {
  const { fetch } = scriptedFetch(() => jsonResponse(404, { error: "not found" }));
  const result = await probeGatewayHealth({ baseUrl: BASE_URL, apiKey: API_KEY, fetch });
  expect(result.reachable).toBe(true);
  expect(result.diagnostic).not.toContain("DNS");
});

test("网关健康：请求命中 ${baseUrl}/models 且携带 Bearer；诊断不泄漏 key", async () => {
  const { fetch, requests } = scriptedFetch(() => jsonResponse(200, { object: "list", data: [{ id: "deepseek-v4-flash" }, { id: "glm-5.3" }] }));
  const result = await probeGatewayHealth({ baseUrl: BASE_URL, apiKey: API_KEY, fetch });
  expect(requests).toHaveLength(1);
  expect(requests[0]?.url).toBe(`${BASE_URL}/models`);
  const headers = new Headers(requests[0]?.init.headers);
  expect(headers.get("authorization")).toBe(`Bearer ${API_KEY}`);
  expect(result.reachable).toBe(true);
  // 200 + 可解析模型清单 → 细节里给出可见 id（人话提示）
  expect(result.detail).toContain("deepseek-v4-flash");
  expect(result.diagnostic).not.toContain(API_KEY);
  expect(result.detail ?? "").not.toContain(API_KEY);
});

test("网关健康：超时 → 不可达 + 超时措辞", async () => {
  const { fetch } = scriptedFetch(
    () =>
      new Promise<Response>(() => {
        // 永不 resolve：交给探针的 AbortSignal.timeout 触发
      }),
  );
  const result = await probeGatewayHealth({ baseUrl: BASE_URL, apiKey: API_KEY, fetch, healthTimeoutMs: 50 });
  expect(result.reachable).toBe(false);
  expect(result.diagnostic).toContain("timed out");
});

// ---- 探针 2：模型可达（每类失败路径一条人话诊断） ----

test("模型探针：请求形态——POST ${baseUrl}/chat/completions，体含模型 id + stream:false", async () => {
  const { fetch, requests } = scriptedFetch(() =>
    jsonResponse(200, {
      model: MODEL_ID,
      choices: [{ index: 0, message: { role: "assistant", content: "" } }],
      usage: { prompt_tokens: 9, completion_tokens: 1, prompt_cache_hit_tokens: 4 },
    }),
  );
  await probeModelReachability({ baseUrl: BASE_URL, apiKey: API_KEY, modelId: MODEL_ID, fetch });
  expect(requests).toHaveLength(1);
  expect(requests[0]?.url).toBe(`${BASE_URL}/chat/completions`);
  expect(requests[0]?.init.method).toBe("POST");
  const headers = new Headers(requests[0]?.init.headers);
  expect(headers.get("authorization")).toBe(`Bearer ${API_KEY}`);
  expect(JSON.parse(String(requests[0]?.init.body))).toEqual({
    model: MODEL_ID,
    messages: [{ role: "user", content: "ping" }],
    max_tokens: 1,
    stream: false,
  });
});

test("模型探针：401 → AUTH_REJECTED，诊断点名配置键、绝不泄漏 key 值", async () => {
  const { fetch } = scriptedFetch(() =>
    jsonResponse(401, { error: { message: "Authentication Fails (incorrect api key)" } }),
  );
  const result = await probeModelReachability({ baseUrl: BASE_URL, apiKey: API_KEY, modelId: MODEL_ID, fetch });
  expect(result.ok).toBe(false);
  expect(result.failureKind).toBe("AUTH_REJECTED");
  expect(result.diagnostic).toContain("reviewer.apiKey");
  expect(`${result.diagnostic}\n${result.detail ?? ""}`).not.toContain(API_KEY);
});

test("模型探针：404 → MODEL_NOT_FOUND，诊断含模型 id 与 /v1 路径提示", async () => {
  const { fetch } = scriptedFetch(() => jsonResponse(404, { error: { message: "path not found" } }));
  const result = await probeModelReachability({ baseUrl: BASE_URL, apiKey: API_KEY, modelId: MODEL_ID, fetch });
  expect(result.failureKind).toBe("MODEL_NOT_FOUND");
  expect(result.diagnostic).toContain(MODEL_ID);
  expect(result.diagnostic).toContain("/v1");
});

test("模型探针：400 + deepseek 口径「Model Not Exist」→ MODEL_NOT_FOUND（不误判请求体被拒）", async () => {
  const { fetch } = scriptedFetch(() =>
    jsonResponse(400, { error: { message: "Model Not Exist", type: "invalid_request_error" } }),
  );
  const result = await probeModelReachability({ baseUrl: BASE_URL, apiKey: API_KEY, modelId: "no-such-model", fetch });
  expect(result.failureKind).toBe("MODEL_NOT_FOUND");
  expect(result.diagnostic).toContain("no-such-model");
});

test("模型探针：400 其他错误 → REQUEST_REJECTED，detail 含网关错误体摘录", async () => {
  const { fetch } = scriptedFetch(() =>
    jsonResponse(400, { error: { message: "Invalid request: field 'messages' is required" } }),
  );
  const result = await probeModelReachability({ baseUrl: BASE_URL, apiKey: API_KEY, modelId: MODEL_ID, fetch });
  expect(result.failureKind).toBe("REQUEST_REJECTED");
  expect(result.detail).toContain("messages");
});

test("模型探针：429 → RATE_LIMITED", async () => {
  const { fetch } = scriptedFetch(() => jsonResponse(429, { error: { message: "Too Many Requests" } }));
  const result = await probeModelReachability({ baseUrl: BASE_URL, apiKey: API_KEY, modelId: MODEL_ID, fetch });
  expect(result.failureKind).toBe("RATE_LIMITED");
});

test("模型探针：5xx → SERVER_ERROR", async () => {
  const { fetch } = scriptedFetch(() => jsonResponse(502, { error: { message: "upstream bad gateway" } }));
  const result = await probeModelReachability({ baseUrl: BASE_URL, apiKey: API_KEY, modelId: MODEL_ID, fetch });
  expect(result.failureKind).toBe("SERVER_ERROR");
  expect(result.diagnostic).toContain("502");
});

test("模型探针：200 非 JSON / 缺 usage → MALFORMED_RESPONSE", async () => {
  const plain = scriptedFetch(() => new Response("<html>login page</html>", { status: 200 }));
  const noUsage = scriptedFetch(() =>
    jsonResponse(200, { model: MODEL_ID, choices: [{ index: 0 }] }),
  );
  for (const { fetch } of [plain, noUsage]) {
    const result = await probeModelReachability({ baseUrl: BASE_URL, apiKey: API_KEY, modelId: MODEL_ID, fetch });
    expect(result.ok).toBe(false);
    expect(result.failureKind).toBe("MALFORMED_RESPONSE");
  }
});

test("模型探针：200 回显不一致（glm-5.3-flash）→ MODEL_MISMATCH，点名静默错路由签名与 /v1 修复", async () => {
  const { fetch } = scriptedFetch(() =>
    jsonResponse(200, {
      model: "glm-5.3-flash",
      choices: [{ index: 0, message: { role: "assistant", content: "" } }],
      usage: { prompt_tokens: 9, completion_tokens: 1, prompt_cache_hit_tokens: 4 },
    }),
  );
  const result = await probeModelReachability({ baseUrl: BASE_URL, apiKey: API_KEY, modelId: MODEL_ID, fetch });
  expect(result.ok).toBe(false);
  expect(result.failureKind).toBe("MODEL_MISMATCH");
  expect(result.diagnostic).toContain("glm-5.3-flash");
  expect(result.diagnostic).toContain("deepseek-v4-flash");
  expect(result.diagnostic).toContain("/v1");
});

test("模型探针：200 回显 = 版本化构建（deepseek-v4-flash-ga-260731）→ ok（网关别名解析合法），诊断注明解析产物", async () => {
  const { fetch } = scriptedFetch(() =>
    jsonResponse(200, {
      model: "deepseek-v4-flash-ga-260731",
      choices: [{ index: 0, message: { role: "assistant", content: "" } }],
      usage: { prompt_tokens: 9, completion_tokens: 1, prompt_cache_hit_tokens: 4 },
    }),
  );
  const result = await probeModelReachability({ baseUrl: BASE_URL, apiKey: API_KEY, modelId: MODEL_ID, fetch });
  // 火山引擎网关把别名解析为带日期的 GA 快照（本机 2026-09-19 实测）——
  // 同族版本化构建是合法回显，不是静默错路由
  expect(result.ok).toBe(true);
  expect(result.respondedModel).toBe("deepseek-v4-flash-ga-260731");
  expect(result.diagnostic).toContain("deepseek-v4-flash-ga-260731");
});

test("modelEchoMatches：同族边界口径（分隔符后缀 = 版本化；跨界族 = 不匹配）", () => {
  expect(modelEchoMatches("deepseek-v4-flash", "deepseek-v4-flash")).toBe(true);
  expect(modelEchoMatches("deepseek-v4-flash", "deepseek-v4-flash-ga-260731")).toBe(true);
  expect(modelEchoMatches("deepseek-v4-flash", "deepseek-v4-flash.1")).toBe(true);
  expect(modelEchoMatches("glm-5.3", "glm-5.3-flash")).toBe(true); // 同族层级漂移不判错（已知局限：探针只拦跨族错路由）
  expect(modelEchoMatches("deepseek-v4-flash", "glm-5.3-flash")).toBe(false);
  expect(modelEchoMatches("deepseek-v4-flash", "deepseek-v4-flashy")).toBe(false); // 无分隔符的黏连不算版本化
  expect(modelEchoMatches("glm-5.3", "glm-5.35")).toBe(false);
});

test("模型探针：200 回显一致 → ok，rawUsage 逐字段捕获（R2 断言真源）", async () => {
  const { fetch } = scriptedFetch(() =>
    jsonResponse(200, {
      model: MODEL_ID,
      choices: [{ index: 0, message: { role: "assistant", content: "" } }],
      usage: { prompt_tokens: 1000, completion_tokens: 7, prompt_cache_hit_tokens: 240 },
    }),
  );
  const result = await probeModelReachability({ baseUrl: BASE_URL, apiKey: API_KEY, modelId: MODEL_ID, fetch });
  expect(result.ok).toBe(true);
  expect(result.respondedModel).toBe(MODEL_ID);
  expect(result.rawUsage).toEqual({ promptTokens: 1000, completionTokens: 7, cacheReadTokens: 240 });
  expect(result.diagnostic).toContain("cacheRead 240");
});

test("模型探针：网络错误 → UNREACHABLE（探针 2 与探针 1 同归因措辞）", async () => {
  const { fetch } = scriptedFetch(() => networkError({ code: "ECONNREFUSED", message: "connect ECONNREFUSED 1.2.3.4:443" }));
  const result = await probeModelReachability({ baseUrl: BASE_URL, apiKey: API_KEY, modelId: MODEL_ID, fetch });
  expect(result.ok).toBe(false);
  expect(result.failureKind).toBe("UNREACHABLE");
  expect(result.diagnostic).toContain("connection refused");
});

// ---- 探针 3：流式（非流式通过 ≠ 检视可跑） ----

test("流式探针：收到 SSE chat.completion 帧 → ok（含 chunks）", async () => {
  const { fetch, requests } = scriptedFetch(() =>
    sseResponse([
      { id: "c1", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "po" } }] },
      { id: "c1", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "ng" } }] },
      "[DONE]",
    ]),
  );
  const result = await probeStreaming({ baseUrl: BASE_URL, apiKey: API_KEY, modelId: MODEL_ID, fetch });
  expect(result.ok).toBe(true);
  expect(result.chunks).toBe(2);
  expect(requests[0]?.url).toBe(`${BASE_URL}/chat/completions`);
  const body = JSON.parse(String(requests[0]?.init.body)) as { stream?: boolean };
  expect(body.stream).toBe(true);
});

test("流式探针：网关忽略 stream=true 回单个 JSON completion → STREAM_UNSUPPORTED", async () => {
  const { fetch } = scriptedFetch(() =>
    jsonResponse(200, {
      model: MODEL_ID,
      choices: [{ index: 0, message: { role: "assistant", content: "pong" } }],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    }),
  );
  const result = await probeStreaming({ baseUrl: BASE_URL, apiKey: API_KEY, modelId: MODEL_ID, fetch });
  expect(result.ok).toBe(false);
  expect(result.failureKind).toBe("STREAM_UNSUPPORTED");
  expect(result.diagnostic).toContain("streaming");
  expect(result.diagnostic).toContain("reviewer.baseUrl");
});

test("流式探针：没有 SSE data 帧 → STREAM_MALFORMED", async () => {
  const { fetch } = scriptedFetch(() => new Response("<html>login</html>", { status: 200 }));
  const result = await probeStreaming({ baseUrl: BASE_URL, apiKey: API_KEY, modelId: MODEL_ID, fetch });
  expect(result.ok).toBe(false);
  expect(result.failureKind).toBe("STREAM_MALFORMED");
});

// ---- 探针 4：thinking-off 字段（只有实测推理消失才算 verified） ----

function thinkingBody(extras: Record<string, unknown>): string {
  return JSON.stringify({
    model: MODEL_ID,
    messages: [{ role: "user", content: THINKING_PROBE_PROMPT }],
    max_tokens: 192,
    stream: false,
    ...extras,
  });
}

test("thinking 探针：基线有 reasoning_content，thinking.type=disabled 使其消失 → verified", async () => {
  const { fetch, requests } = scriptedFetch(({ init }) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    const disabled = JSON.stringify(body.thinking) === JSON.stringify({ type: "disabled" });
    return jsonResponse(200, {
      model: MODEL_ID,
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: "323",
            ...(disabled ? {} : { reasoning_content: "17*19 = 323，逐步计算…" }),
          },
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 8 },
    });
  });
  const result = await probeThinkingOff({ baseUrl: BASE_URL, apiKey: API_KEY, modelId: MODEL_ID, fetch });
  expect(result.ok).toBe(true);
  expect(result.thinkingObserved).toBe(true);
  expect(result.selected?.key).toBe("thinking.type=disabled");
  expect(result.candidates.find((item) => item.key === "thinking.type=disabled")?.disabled).toBe(true);
  expect(requests[0]?.init.body).toBe(thinkingBody({}));
});

test("thinking 探针：基线 reasoning_tokens>0，候选 tokens=0 → verified", async () => {
  const { fetch } = scriptedFetch(({ init }) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    const disabled = JSON.stringify(body.thinking) === JSON.stringify({ type: "disabled" });
    return jsonResponse(200, {
      model: MODEL_ID,
      choices: [{ index: 0, message: { role: "assistant", content: "323" } }],
      usage: {
        prompt_tokens: 10,
        completion_tokens: 8,
        completion_tokens_details: { reasoning_tokens: disabled ? 0 : 6 },
      },
    });
  });
  const result = await probeThinkingOff({ baseUrl: BASE_URL, apiKey: API_KEY, modelId: MODEL_ID, fetch });
  expect(result.selected?.key).toBe("thinking.type=disabled");
  expect(result.baselineReasoningTokens).toBe(6);
});

test("thinking 探针：字段被接受但推理仍在 → 不 selected，不写回", async () => {
  const { fetch } = scriptedFetch(() =>
    jsonResponse(200, {
      model: MODEL_ID,
      choices: [
        { index: 0, message: { role: "assistant", content: "323", reasoning_content: "still thinking" } },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 8 },
    }),
  );
  const result = await probeThinkingOff({ baseUrl: BASE_URL, apiKey: API_KEY, modelId: MODEL_ID, fetch });
  expect(result.ok).toBe(true);
  expect(result.selected).toBeUndefined();
  expect(result.diagnostic).toContain("could not be verified");
});

test("thinking 探针：简单题不思考、多步题才思考 → 自动升级并记录触发问题", async () => {
  const { fetch, requests } = scriptedFetch(({ init }) => {
    const body = JSON.parse(String(init.body)) as {
      messages: { content: string }[];
      thinking?: unknown;
    };
    const hardPrompt = body.messages[0]?.content === THINKING_PROBE_PROMPTS[1];
    const disabled = JSON.stringify(body.thinking) === JSON.stringify({ type: "disabled" });
    const reasoning = hardPrompt && !disabled;
    return jsonResponse(200, {
      model: MODEL_ID,
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: "323",
            ...(reasoning ? { reasoning_content: "多步分析…" } : {}),
          },
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 8 },
    });
  });
  const result = await probeThinkingOff({ baseUrl: BASE_URL, apiKey: API_KEY, modelId: MODEL_ID, fetch });
  expect(result.thinkingObserved).toBe(true);
  expect(result.probePrompt).toBe(THINKING_PROBE_PROMPTS[1]);
  expect(result.selected?.key).toBe("thinking.type=disabled");
  // 第一次简单题 + 第二次多步题 + 第一个候选（已验证即停）
  expect(requests).toHaveLength(3);
  expect(JSON.parse(String(requests[2]?.init.body)).messages[0].content).toBe(
    THINKING_PROBE_PROMPTS[1],
  );
});

test("thinking 探针：基线没有推理 → 逐级试完所有探针问题，判定不可观测、不写回", async () => {
  const { fetch, requests } = scriptedFetch(() =>
    jsonResponse(200, {
      model: MODEL_ID,
      choices: [{ index: 0, message: { role: "assistant", content: "323" } }],
      usage: { prompt_tokens: 10, completion_tokens: 8 },
    }),
  );
  const result = await probeThinkingOff({ baseUrl: BASE_URL, apiKey: API_KEY, modelId: MODEL_ID, fetch });
  expect(result.ok).toBe(true);
  expect(result.thinkingObserved).toBe(false);
  expect(result.candidates).toEqual([]);
  expect(requests).toHaveLength(THINKING_PROBE_PROMPTS.length);
  expect(result.diagnostic).toContain("did not emit reasoning");
});

// ---- 组合：runSmokeProbes + 人话汇总 ----

test("runSmokeProbes：网关不可达 → 后续探针跳过 + 组合 FAILED + 汇总四行可读", async () => {
  const { fetch } = scriptedFetch(() => networkError({ code: "ENOTFOUND", message: "getaddrinfo ENOTFOUND gw.example.com" }));
  const result = await runSmokeProbes({ baseUrl: BASE_URL, apiKey: API_KEY, modelId: MODEL_ID, fetch });
  expect(result.ok).toBe(false);
  expect(result.health.reachable).toBe(false);
  expect(result.model.ok).toBe(false);
  expect(result.model.diagnostic).toContain("skipped");
  expect(result.stream.diagnostic).toContain("skipped");
  expect(result.thinking.diagnostic).toContain("skipped");
  const text = formatSmokeDiagnostics(result);
  expect(text).toContain("FAILED");
  expect(text).toContain("[1/5] gateway health:");
  expect(text).toContain("[2/5] model reachability (non-stream):");
  expect(text).toContain("[3/5] streaming:");
  expect(text).toContain("[4/5] thinking-off:");
  expect(text).toContain("[5/5] reasoning-effort:");
  expect(text).toContain(BASE_URL);
  expect(text).toContain(MODEL_ID);
});

test("runSmokeProbes：五探针全过 → ok + 汇总 OK", async () => {
  const { fetch } = scriptedFetch(({ url, init }) => {
    if (url.endsWith("/models")) {
      return jsonResponse(200, { object: "list", data: [{ id: MODEL_ID }] });
    }
    const body = JSON.parse(String(init.body)) as { stream?: boolean; messages?: { content?: string }[] };
    if (body.stream === true) {
      return sseResponse([
        { id: "c1", object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "pong" } }] },
        "[DONE]",
      ]);
    }
    if (body.messages?.[0]?.content === THINKING_PROBE_PROMPT) {
      // 基线不带推理 → thinking 探针判定「不需要」并跳过候选
      return jsonResponse(200, {
        model: MODEL_ID,
        choices: [{ index: 0, message: { role: "assistant", content: "323" } }],
        usage: { prompt_tokens: 9, completion_tokens: 4 },
      });
    }
    return jsonResponse(200, {
      model: MODEL_ID,
      choices: [{ index: 0 }],
      usage: { prompt_tokens: 9, completion_tokens: 1, prompt_cache_hit_tokens: 4 },
    });
  });
  const result = await runSmokeProbes({ baseUrl: BASE_URL, apiKey: API_KEY, modelId: MODEL_ID, fetch });
  expect(result.ok).toBe(true);
  expect(result.stream.ok).toBe(true);
  expect(result.thinking.thinkingObserved).toBe(false);
  expect(formatSmokeDiagnostics(result)).toContain("OK");
});

// ---- 探针 5：reasoning-effort 兼容探测 ----

test("effort 探针：当前 high 被 200 接受 → 不写回", async () => {
  const { fetch, requests } = scriptedFetch(() =>
    jsonResponse(200, {
      model: MODEL_ID,
      choices: [
        { index: 0, message: { role: "assistant", content: "323", reasoning_content: "thinking" } },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 8 },
    }),
  );
  const result = await probeReasoningEffort({
    baseUrl: BASE_URL,
    apiKey: API_KEY,
    modelId: "qwen3.8-27b",
    fetch,
  });
  expect(result.currentAccepted).toBe(true);
  expect(result.selected).toBeUndefined();
  expect(requests).toHaveLength(1);
  const body = JSON.parse(String(requests[0]?.init.body)) as Record<string, unknown>;
  expect(body.thinking).toEqual({ type: "enabled" });
  expect(body.reasoning_effort).toBe("high");
});

test("effort 探针：high 被 400 拒绝 → 优先探测 omit 并验证思考仍在", async () => {
  const { fetch, requests } = scriptedFetch(({ init }) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    if (body.reasoning_effort === "high") {
      return jsonResponse(400, {
        error: {
          message:
            "Unexpected reasoning effort high. Supported types are xhigh (default), medium, and low.",
        },
      });
    }
    return jsonResponse(200, {
      model: "qwen3.8-27b",
      choices: [
        { index: 0, message: { role: "assistant", content: "323", reasoning_content: "default xhigh thinking" } },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 8 },
    });
  });
  const result = await probeReasoningEffort({
    baseUrl: BASE_URL,
    apiKey: API_KEY,
    modelId: "qwen3.8-27b",
    fetch,
    reasoningObservable: true,
  });
  expect(result.selected?.effort).toBe("omit");
  expect(result.selected?.key).toBe("omit");
  expect(result.candidates[0]).toMatchObject({ accepted: true, verified: true });
  const omitBody = JSON.parse(String(requests[1]?.init.body)) as Record<string, unknown>;
  expect(omitBody.thinking).toEqual({ type: "enabled" });
  expect("reasoning_effort" in omitBody).toBe(false);
});

test("effort 探针：omit 被接受但推理未出现（基线可观测）→ 继续探测 xhigh", async () => {
  const { fetch } = scriptedFetch(({ init }) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    if (body.reasoning_effort === "high") {
      return jsonResponse(400, {
        error: { message: "Unexpected reasoning effort high. Supported types are xhigh (default), medium, and low." },
      });
    }
    const hasEffort = typeof body.reasoning_effort === "string";
    return jsonResponse(200, {
      model: "qwen3.8-27b",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: "323",
            ...(hasEffort ? { reasoning_content: "thinking" } : {}),
          },
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 8 },
    });
  });
  const result = await probeReasoningEffort({
    baseUrl: BASE_URL,
    apiKey: API_KEY,
    modelId: "qwen3.8-27b",
    fetch,
    reasoningObservable: true,
  });
  expect(result.candidates[0]?.effort).toBe("omit");
  expect(result.candidates[0]?.accepted).toBe(true);
  expect(result.candidates[0]?.verified).toBe(false);
  expect(result.selected?.effort).toBe("xhigh");
});

test("effort 探针：所有候选被拒绝 → ok=false 且不 selected", async () => {
  const { fetch } = scriptedFetch(() =>
    jsonResponse(400, { error: { message: "Unexpected reasoning effort high. Supported types are xhigh (default), medium, and low." } }),
  );
  const result = await probeReasoningEffort({
    baseUrl: BASE_URL,
    apiKey: API_KEY,
    modelId: "qwen3.8-27b",
    fetch,
  });
  expect(result.ok).toBe(false);
  expect(result.selected).toBeUndefined();
});

// ---- 重试（ADR-0051）：探针缺省单次尝试，显式配置才重试 ----

const RETRY_3 = {
  maxAttempts: 3,
  baseDelayMs: 0,
  maxDelayMs: 0,
  maxRetryAfterMs: 30_000,
} as const;

test("重试缺省：探针失败只发一次（不因瞬时抖动拖慢 smoke）", async () => {
  const { fetch, requests } = scriptedFetch(() => networkError({ code: "ECONNREFUSED", message: "connect ECONNREFUSED" }));
  const result = await probeGatewayHealth({ baseUrl: BASE_URL, apiKey: API_KEY, fetch });
  expect(result.reachable).toBe(false);
  expect(requests).toHaveLength(1);
});

test("网关健康重试：两次网络错误后成功 → 共 3 次请求", async () => {
  let attempts = 0;
  const { fetch, requests } = scriptedFetch(() => {
    attempts += 1;
    if (attempts < 3) {
      return networkError({ code: "ECONNRESET", message: "socket hang up" });
    }
    return jsonResponse(200, { object: "list", data: [] });
  });
  const result = await probeGatewayHealth({
    baseUrl: BASE_URL,
    apiKey: API_KEY,
    fetch,
    retry: RETRY_3,
  });
  expect(result.reachable).toBe(true);
  expect(requests).toHaveLength(3);
});

test("模型探针重试：503 两次后成功 → ok，请求体每次重建", async () => {
  let attempts = 0;
  const { fetch, requests } = scriptedFetch(() => {
    attempts += 1;
    if (attempts < 3) {
      return jsonResponse(503, { error: "busy" });
    }
    return jsonResponse(200, {
      model: MODEL_ID,
      choices: [{ index: 0 }],
      usage: { prompt_tokens: 9, completion_tokens: 1, prompt_cache_hit_tokens: 4 },
    });
  });
  const result = await probeModelReachability({
    baseUrl: BASE_URL,
    apiKey: API_KEY,
    modelId: MODEL_ID,
    fetch,
    retry: RETRY_3,
  });
  expect(result.ok).toBe(true);
  expect(requests).toHaveLength(3);
  const bodies = new Set(requests.map((request) => String(request.init.body)));
  expect(bodies.size).toBe(1);
});

test("模型探针重试：x-should-retry: false 的 5xx 不重试", async () => {
  const { fetch, requests } = scriptedFetch(() =>
    new Response(JSON.stringify({ error: "do not retry" }), {
      status: 503,
      headers: { "content-type": "application/json", "x-should-retry": "false" },
    }),
  );
  const result = await probeModelReachability({
    baseUrl: BASE_URL,
    apiKey: API_KEY,
    modelId: MODEL_ID,
    fetch,
    retry: RETRY_3,
  });
  expect(result.ok).toBe(false);
  expect(result.failureKind).toBe("SERVER_ERROR");
  expect(requests).toHaveLength(1);
});

