import type { FetchFunction } from "@earendil-works/pi-ai";

import {
  classifyHttpFailure,
  classifyThrownFailure,
  runWithRetry,
  SINGLE_ATTEMPT_POLICY,
  type RetryAttempt,
  type RetryFailure,
  type RetryPolicy,
} from "../shared/llm-retry.js";
import { extractChatUsage, type RawWireUsage } from "../shared/wire-usage.js";
import type { ThinkingEffort, ThinkingEffortMap } from "../shared/config-limits.js";
import { resolveThinkingEffort, resolveThinkingOffExtras } from "./thinking-extras.js";

// usage 提取器已下沉到 `shared/wire-usage.ts`（一次性调用与 e2e 录制共用）；
// 这里 re-export 保持既有导入路径（`provider/gateway-probe.js`）不变。
export { extractChatUsage, type RawWireUsage } from "../shared/wire-usage.js";

// 冒烟探针（网关健康 / 模型可达 / 流式 / thinking-off / reasoning-effort）：
// - 探针 1 网关健康：传输层可达（任何 HTTP 响应 = 网关活着；不判鉴权/模型）。
// - 探针 2 模型可达：最小 chat completion 一次验证鉴权 + 模型 id + 请求体
//   + 响应回显（跨族回显不一致 = 静默错路由签名，本机 2026-09-19 实测：缺 /v1
//   的 baseUrl 会把 deepseek 请求 id 静默路由到 glm-5.3-flash；同日实测
//   网关还会把别名合法解析为版本化 GA 快照 deepseek-v4-flash-ga-260731——
//   modelEchoMatches 区分这两类，只拦跨族错路由）。
// 每类失败一条人话诊断（错误码 → 归因 → 下一步动作）。
//
// 纪律：key 只进 Authorization 头，绝不进诊断/异常/留痕（哨兵测试断言）；
// 探针不走过 pi-ai 序列化缝——探针请求是最小诊断请求，分类需要原始
// HTTP 状态码与错误体（pi-ai 会把 provider 错误折叠成 error stopReason）；
// 全链序列化路径由真跑冒烟本体验证。

export type ProbeFailureKind =
  | "UNREACHABLE"
  | "AUTH_REJECTED"
  | "MODEL_NOT_FOUND"
  | "MODEL_MISMATCH"
  | "REQUEST_REJECTED"
  | "RATE_LIMITED"
  | "SERVER_ERROR"
  | "MALFORMED_RESPONSE"
  | "STREAM_UNSUPPORTED"
  | "STREAM_MALFORMED";

export const DEFAULT_HEALTH_TIMEOUT_MS = 15_000;
export const DEFAULT_MODEL_TIMEOUT_MS = 120_000;

export interface HealthProbeInput {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly fetch?: FetchFunction;
  readonly healthTimeoutMs?: number;
  /** 重试策略（缺省 1 次尝试 = 不重试，ADR-0051） */
  readonly retry?: RetryPolicy;
}

export interface GatewayHealthResult {
  readonly reachable: boolean;
  readonly diagnostic: string;
  readonly detail?: string;
}

export interface ModelProbeInput {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly modelId: string;
  readonly fetch?: FetchFunction;
  readonly modelTimeoutMs?: number;
  /** 重试策略（缺省 1 次尝试 = 不重试，ADR-0051） */
  readonly retry?: RetryPolicy;
}

export interface ModelProbeResult {
  readonly ok: boolean;
  readonly failureKind?: ProbeFailureKind;
  readonly diagnostic: string;
  readonly detail?: string;
  readonly respondedModel?: string;
  readonly rawUsage?: RawWireUsage;
}

/** 流式探针：检视主链路走 SSE，非流式通过不能代表检视能跑 */
export interface StreamProbeInput extends ModelProbeInput {}

export interface StreamProbeResult {
  readonly ok: boolean;
  readonly failureKind?: ProbeFailureKind;
  readonly diagnostic: string;
  readonly detail?: string;
  /** 收到的 SSE data 帧数（含空 delta；用于诊断） */
  readonly chunks?: number;
  readonly rawUsage?: RawWireUsage;
}

/** thinking-off 候选字段（按网关族；按顺序探测） */
export interface ThinkingOffCandidate {
  readonly key: string;
  readonly extras: Readonly<Record<string, unknown>>;
}

export const DEFAULT_THINKING_OFF_CANDIDATES: readonly ThinkingOffCandidate[] = [
  { key: "thinking.type=disabled", extras: { thinking: { type: "disabled" } } },
  {
    key: "chat_template_kwargs.enable_thinking=false",
    extras: { chat_template_kwargs: { enable_thinking: false } },
  },
  { key: "enable_thinking=false", extras: { enable_thinking: false } },
];

/**
 * 多级思考探针问题（从便宜到接近真实检视任务）。
 *
 * 混合推理模型常按难度自适应：简单算术不思考，多步边界分析才思考。
 * 只用第一题会把「简单问题不 think」误判成「模型不思考」。
 */
export const THINKING_PROBE_PROMPTS: readonly string[] = [
  "请先逐步思考，再回答：17 × 19 等于多少？",
  "请先逐步思考，再回答：一个函数先把数组按绝对值排序，再取前 k 个求和并返回平均值。当 k 大于数组长度、数组为空、或数组含 NaN 时分别会发生什么？给出边界判断的修复思路。",
];
/** 兼容旧导出：第一题（最便宜） */
export const THINKING_PROBE_PROMPT = THINKING_PROBE_PROMPTS[0] ?? "";
const THINKING_PROBE_MAX_TOKENS = 192;

export interface ThinkingProbeInput extends ModelProbeInput {
  /** 当前配置里该模型命中的 extras（优先探测，避免无谓写回） */
  readonly currentExtras?: Readonly<Record<string, unknown>>;
  /** 覆盖候选（测试用；缺省 DEFAULT_THINKING_OFF_CANDIDATES） */
  readonly candidates?: readonly ThinkingOffCandidate[];
}

export interface ThinkingCandidateResult {
  readonly key: string;
  readonly extras: Readonly<Record<string, unknown>>;
  /** HTTP 200 且回包可解析 */
  readonly accepted: boolean;
  /** accepted 且实测推理信号消失 */
  readonly disabled: boolean;
  readonly diagnostic: string;
}

export interface ThinkingProbeResult {
  /** 探针本身跑通（鉴权/网络/可解析）；不代表已找到可写回的字段 */
  readonly ok: boolean;
  /** 基线是否真的观测到推理（无推理 = 模型不思考，无需写回） */
  readonly thinkingObserved: boolean;
  readonly baselineReasoningContent: boolean;
  readonly baselineReasoningTokens?: number;
  readonly candidates: readonly ThinkingCandidateResult[];
  /** 本次真正触发思考的探针问题（候选字段用它做同题对照） */
  readonly probePrompt?: string;
  /** 实测可关闭推理的字段；仅 verified 时建议写回 */
  readonly selected?: ThinkingOffCandidate;
  readonly diagnostic: string;
  readonly detail?: string;
}

/** reasoning-effort 候选探测顺序：优先 omit（沿用供应商默认），再常见档位。 */
export const DEFAULT_REASONING_EFFORT_CANDIDATES: readonly ThinkingEffort[] = [
  "omit",
  "xhigh",
  "medium",
  "low",
  "minimal",
  "max",
  "high",
];

export interface ReasoningEffortProbeInput extends ModelProbeInput {
  /** 当前配置/缺省档位；缺省 high */
  readonly currentEffort?: ThinkingEffort;
  /** 模型推理信号是否可观测（来自 thinking-off 探测基线） */
  readonly reasoningObservable?: boolean;
  /** 触发推理的探针问题（复用 thinking 探测基线题，便于同题对照） */
  readonly probePrompt?: string;
  /** 覆盖候选档位（测试用） */
  readonly candidates?: readonly ThinkingEffort[];
}

export interface ReasoningEffortCandidateResult {
  readonly key: string;
  readonly effort: ThinkingEffort;
  readonly extras: Readonly<Record<string, unknown>>;
  readonly accepted: boolean;
  readonly verified: boolean;
  readonly reasoningObserved: boolean;
  readonly diagnostic: string;
}

export interface ReasoningEffortProbeResult {
  /** 当前档位可用，或找到了实测可用的替代档位 */
  readonly ok: boolean;
  readonly currentEffort: ThinkingEffort;
  readonly currentAccepted: boolean;
  readonly currentReasoningObserved?: boolean;
  readonly candidates: readonly ReasoningEffortCandidateResult[];
  readonly selected?: {
    readonly key: string;
    readonly effort: ThinkingEffort;
    readonly extras: Readonly<Record<string, unknown>>;
  };
  readonly diagnostic: string;
  readonly detail?: string;
}

export interface SmokeProbeInput {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly modelId: string;
  readonly fetch?: FetchFunction;
  readonly healthTimeoutMs?: number;
  readonly modelTimeoutMs?: number;
  /** 重试策略（缺省 1 次尝试 = 不重试；来自 `limits.retry.smokeAttempts`） */
  readonly retry?: RetryPolicy;
  /** 当前 thinkingOff 映射（命中项优先探测） */
  readonly thinkingOff?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  /** 当前 thinking.effort 映射（命中项作为当前档位探测） */
  readonly thinkingEffort?: ThinkingEffortMap;
}

export interface SmokeProbesResult {
  readonly baseUrl: string;
  readonly modelId: string;
  readonly health: GatewayHealthResult;
  readonly model: ModelProbeResult;
  readonly stream: StreamProbeResult;
  readonly thinking: ThinkingProbeResult;
  readonly reasoningEffort: ReasoningEffortProbeResult;
  /** 主链路可用性：健康 + 非流式 + 流式 + 思考档位兼容 */
  readonly ok: boolean;
}

export async function probeGatewayHealth(input: HealthProbeInput): Promise<GatewayHealthResult> {
  const timeoutMs = input.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS;
  const fetch = input.fetch ?? globalThis.fetch;
  const policy = input.retry ?? SINGLE_ATTEMPT_POLICY;
  const outcome = await runWithRetry(policy, async (): Promise<RetryAttempt<Response>> => {
    try {
      const response = await withTimeout(
        fetch(`${input.baseUrl}/models`, {
          method: "GET",
          headers: { authorization: `Bearer ${input.apiKey}` },
          signal: AbortSignal.timeout(timeoutMs),
        }),
        timeoutMs,
        "gateway health probe",
      );
      return { ok: true, value: response };
    } catch (error) {
      return { ok: false, failure: classifyThrownFailure(error, "gateway health probe") };
    }
  });
  if (!outcome.ok) {
    const error = probeErrorOf(outcome.failure);
    const detail = errorSummary(error);
    return {
      reachable: false,
      diagnostic: unreachableDiagnostic(input.baseUrl, error),
      ...(detail !== undefined ? { detail } : {}),
    };
  }
  const response = outcome.value;
  return {
    reachable: true,
    diagnostic: `gateway is up at ${input.baseUrl} (HTTP ${response.status})`,
    ...(await healthDetail(response)),
  };
}

export async function probeModelReachability(input: ModelProbeInput): Promise<ModelProbeResult> {
  const timeoutMs = input.modelTimeoutMs ?? DEFAULT_MODEL_TIMEOUT_MS;
  const fetch = input.fetch ?? globalThis.fetch;
  const policy = input.retry ?? SINGLE_ATTEMPT_POLICY;
  const body = JSON.stringify({
    model: input.modelId,
    messages: [{ role: "user", content: "ping" }],
    max_tokens: 1,
    stream: false,
  });
  const outcome = await runWithRetry(
    policy,
    async (): Promise<RetryAttempt<{ readonly status: number; readonly bodyText: string }>> => {
      let response: Response;
      try {
        response = await withTimeout(
          fetch(`${input.baseUrl}/chat/completions`, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${input.apiKey}` },
            body,
            signal: AbortSignal.timeout(timeoutMs),
          }),
          timeoutMs,
          "model reachability probe",
        );
      } catch (error) {
        return { ok: false, failure: classifyThrownFailure(error, "model reachability probe") };
      }
      if (response.status >= 400) {
        const bodyText = await response.text().catch(() => "");
        return {
          ok: false,
          failure: classifyHttpFailure(response.status, response.headers, bodyText, policy),
        };
      }
      const bodyText = await response.text().catch(() => "");
      return { ok: true, value: { status: response.status, bodyText } };
    },
  );
  if (!outcome.ok) {
    const failure = outcome.failure;
    if (failure.status !== undefined) {
      return classifyModelResponse(input, failure.status, failure.bodyText ?? "");
    }
    const error = probeErrorOf(failure);
    const detail = errorSummary(error);
    return {
      ok: false,
      failureKind: "UNREACHABLE",
      diagnostic: unreachableDiagnostic(input.baseUrl, error),
      ...(detail !== undefined ? { detail } : {}),
    };
  }
  return classifyModelResponse(input, outcome.value.status, outcome.value.bodyText);
}

/**
 * 流式探针：与真跑同形的最小 `stream:true` 请求。
 *
 * 非流式通过 ≠ 检视可跑：只支持非流式的网关会让 smoke 绿、检视请求失败。
 * 判定只看有没有真正的 SSE data 帧；回包是单个 chat.completion JSON =
 * 网关忽略了 stream=true（STREAM_UNSUPPORTED）。
 */
export async function probeStreaming(input: StreamProbeInput): Promise<StreamProbeResult> {
  const timeoutMs = input.modelTimeoutMs ?? DEFAULT_MODEL_TIMEOUT_MS;
  const fetch = input.fetch ?? globalThis.fetch;
  const policy = input.retry ?? SINGLE_ATTEMPT_POLICY;
  const body = JSON.stringify({
    model: input.modelId,
    messages: [{ role: "user", content: "ping" }],
    max_tokens: 1,
    stream: true,
  });
  const outcome = await runWithRetry(
    policy,
    async (): Promise<RetryAttempt<{ readonly status: number; readonly bodyText: string }>> => {
      let response: Response;
      try {
        response = await withTimeout(
          fetch(`${input.baseUrl}/chat/completions`, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${input.apiKey}` },
            body,
            signal: AbortSignal.timeout(timeoutMs),
          }),
          timeoutMs,
          "streaming probe",
        );
      } catch (error) {
        return { ok: false, failure: classifyThrownFailure(error, "streaming probe") };
      }
      if (response.status >= 400) {
        const bodyText = await response.text().catch(() => "");
        return {
          ok: false,
          failure: classifyHttpFailure(response.status, response.headers, bodyText, policy),
        };
      }
      const bodyText = await readStreamPreview(response).catch(() => "");
      return { ok: true, value: { status: response.status, bodyText } };
    },
  );
  if (!outcome.ok) {
    const failure = outcome.failure;
    if (failure.status !== undefined) {
      // 4xx / 5xx 的归因与非流式一致（鉴权、模型、限流、路径）。
      const classified = classifyModelResponse(input, failure.status, failure.bodyText ?? "");
      return {
        ok: false,
        ...(classified.failureKind !== undefined ? { failureKind: classified.failureKind } : {}),
        diagnostic: classified.diagnostic,
        ...(classified.detail !== undefined ? { detail: classified.detail } : {}),
      };
    }
    const error = probeErrorOf(failure);
    const detail = errorSummary(error);
    return {
      ok: false,
      failureKind: "UNREACHABLE",
      diagnostic: unreachableDiagnostic(input.baseUrl, error),
      ...(detail !== undefined ? { detail } : {}),
    };
  }

  const text = outcome.value.bodyText;
  const sse = parseSseText(text);
  if (sse.chunks > 0) {
    return {
      ok: true,
      diagnostic:
        `model "${input.modelId}" streams at ${input.baseUrl} ` +
        `(SSE chunks=${String(sse.chunks)}${sse.done ? ", [DONE]" : ""})` +
        (sse.usage !== undefined
          ? `; probe usage: input ${String(sse.usage.promptTokens - sse.usage.cacheReadTokens)}, ` +
            `output ${String(sse.usage.completionTokens)}.`
          : "."),
      chunks: sse.chunks,
      ...(sse.usage !== undefined ? { rawUsage: sse.usage } : {}),
    };
  }

  const json = parseJsonOrNull(text);
  const jsonHasChoices =
    typeof json === "object" && json !== null && Array.isArray((json as { choices?: unknown }).choices);
  if (jsonHasChoices) {
    return {
      ok: false,
      failureKind: "STREAM_UNSUPPORTED",
      diagnostic:
        `the gateway ignored stream=true and returned a single non-streaming completion at ${input.baseUrl}. ` +
        "This endpoint only supports non-streaming requests, but the review loop uses SSE; the smoke would " +
        "pass while every review turn fails. Point reviewer.baseUrl at a streaming-capable endpoint.",
      detail: `response excerpt: ${excerpt(text)}`,
    };
  }
  return {
    ok: false,
    failureKind: "STREAM_MALFORMED",
    diagnostic:
      sse.dataFrames > 0
        ? `the gateway returned SSE frames but none carried a chat.completion chunk at ${input.baseUrl}.`
        : `the gateway returned no SSE data frames for stream=true at ${input.baseUrl} ` +
          "(the endpoint may not support streaming).",
    detail: `response excerpt: ${sse.errorText ?? excerpt(text)}`,
  };
}

/** 读 SSE 预览：拿到首个含 choices 的帧即停，不等网关关闭长连接 */
async function readStreamPreview(response: Response, maxChars = 64 * 1024): Promise<string> {
  const body = response.body;
  if (body === null || typeof body.getReader !== "function") {
    return response.text();
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  try {
    while (text.length < maxChars) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      text += decoder.decode(value, { stream: true });
      if (text.includes("[DONE]") || /"choices"\s*:/.test(text)) {
        break;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return text;
}

interface SseSummary {
  readonly dataFrames: number;
  readonly chunks: number;
  readonly done: boolean;
  readonly errorText?: string;
  readonly usage?: RawWireUsage;
}

function parseSseText(text: string): SseSummary {
  let dataFrames = 0;
  let chunks = 0;
  let done = false;
  let errorText: string | undefined;
  let usage: RawWireUsage | undefined;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("data:")) {
      continue;
    }
    dataFrames += 1;
    const payload = line.slice(5).trim();
    if (payload === "[DONE]") {
      done = true;
      continue;
    }
    const parsed = parseJsonOrNull(payload);
    if (parsed === null) {
      continue;
    }
    const error = errorTextOf(parsed);
    if (error !== null) {
      errorText = error;
      continue;
    }
    const choices = (parsed as { choices?: unknown }).choices;
    if (Array.isArray(choices)) {
      chunks += 1;
      const frameUsage = extractChatUsage(parsed);
      if (frameUsage !== null) {
        usage = frameUsage;
      }
    }
  }
  return {
    dataFrames,
    chunks,
    done,
    ...(errorText !== undefined ? { errorText } : {}),
    ...(usage !== undefined ? { usage } : {}),
  };
}

/**
 * thinking-off 字段探测：基线请求先确认模型真的会思考，再逐个候选字段
 * 请求；只有**实测推理信号消失**才算 verified（仅 HTTP 200 不算——例如
 * Ark 接受 `chat_template_kwargs` 但不生效）。
 */
export async function probeThinkingOff(input: ThinkingProbeInput): Promise<ThinkingProbeResult> {
  const timeoutMs = input.modelTimeoutMs ?? DEFAULT_MODEL_TIMEOUT_MS;
  const fetch = input.fetch ?? globalThis.fetch;
  const policy = input.retry ?? SINGLE_ATTEMPT_POLICY;
  // 逐级升难度：简单题不思考的模型，用多步代码分析再试一次。
  let baseline: ThinkingProbeReply | undefined;
  let baselinePrompt: string | undefined;
  let baselineSignal: { readonly hasContent: boolean; readonly reasoningTokens?: number } | undefined;
  for (const prompt of THINKING_PROBE_PROMPTS) {
    const reply = await postThinkingProbe(fetch, input, timeoutMs, policy, prompt, undefined);
    if (!reply.ok) {
      return {
        ok: false,
        thinkingObserved: false,
        baselineReasoningContent: false,
        candidates: [],
        diagnostic:
          reply.status !== undefined
            ? `thinking probe could not establish a baseline (HTTP ${String(reply.status)}): ${reply.diagnostic}`
            : `thinking probe could not reach ${input.baseUrl}: ${reply.diagnostic}`,
        ...(reply.detail !== undefined ? { detail: reply.detail } : {}),
      };
    }
    const signal = reasoningSignalOf(reply.parsed);
    if (signal.hasContent || (signal.reasoningTokens ?? 0) > 0) {
      baseline = reply;
      baselinePrompt = prompt;
      baselineSignal = signal;
      break;
    }
  }
  if (baseline === undefined || baselinePrompt === undefined || baselineSignal === undefined) {
    return {
      ok: true,
      thinkingObserved: false,
      baselineReasoningContent: false,
      candidates: [],
      diagnostic:
        `model "${input.modelId}" did not emit reasoning tokens/content across ` +
        `${String(THINKING_PROBE_PROMPTS.length)} probe prompts (simple + multi-step code analysis); ` +
        "thinking-off is not observable for this gateway (no config written).",
    };
  }
  const baselineTokens = baselineSignal.reasoningTokens;
  const thinkingObserved = true;

  const candidates = orderThinkingCandidates(
    input.candidates ?? DEFAULT_THINKING_OFF_CANDIDATES,
    input.currentExtras,
  );
  const results: ThinkingCandidateResult[] = [];
  let selected: ThinkingOffCandidate | undefined;
  for (const candidate of candidates) {
    const probe = await postThinkingProbe(
      fetch,
      input,
      timeoutMs,
      policy,
      baselinePrompt,
      candidate.extras,
    );
    if (!probe.ok) {
      results.push({
        key: candidate.key,
        extras: candidate.extras,
        accepted: false,
        disabled: false,
        diagnostic:
          probe.status !== undefined
            ? `HTTP ${String(probe.status)}: ${probe.diagnostic}`
            : probe.diagnostic,
      });
      continue;
    }
    const signal = reasoningSignalOf(probe.parsed);
    const disabled = thinkingDisabledBy(baselineSignal, signal);
    results.push({
      key: candidate.key,
      extras: candidate.extras,
      accepted: true,
      disabled,
      diagnostic: disabled
        ? "accepted; reasoning signal disappeared"
        : signal.hasContent || (signal.reasoningTokens ?? 0) > 0
          ? "accepted; reasoning signal still present"
          : "accepted; effect could not be verified",
    });
    if (disabled && selected === undefined) {
      selected = candidate;
      // 已验证到可用字段就停，避免多付候选请求；当前配置命中的候选排最前。
      break;
    }
  }

  if (selected !== undefined) {
    return {
      ok: true,
      thinkingObserved: true,
      baselineReasoningContent: baselineSignal.hasContent,
      ...(baselineTokens !== undefined ? { baselineReasoningTokens: baselineTokens } : {}),
      candidates: results,
      probePrompt: baselinePrompt,
      selected,
      diagnostic:
        `thinking-off verified with "${selected.key}" for "${input.modelId}" ` +
        "(reasoning signal disappeared under the same probe).",
    };
  }
  const accepted = results.filter((item) => item.accepted);
  return {
    ok: accepted.length > 0,
    thinkingObserved: true,
    baselineReasoningContent: baselineSignal.hasContent,
    ...(baselineTokens !== undefined ? { baselineReasoningTokens: baselineTokens } : {}),
    candidates: results,
    probePrompt: baselinePrompt,
    diagnostic:
      accepted.length > 0
        ? `thinking-off fields were accepted but their effect could not be verified; ` +
          "no config written. Candidates: " + accepted.map((item) => item.key).join(", ")
        : `the gateway rejected every thinking-off candidate for "${input.modelId}"; no config written.`,
  };
}

function effortExtras(effort: ThinkingEffort): Readonly<Record<string, unknown>> {
  return {
    thinking: { type: "enabled" },
    ...(effort === "omit" ? {} : { reasoning_effort: effort }),
  };
}

/** 从 400 错误文本解析 "Supported types are xhigh (default), medium, and low." */
function supportedEffortsFrom(text: string): ThinkingEffort[] {
  const match = /supported (?:types|values) are\s+([^.\n]+)/i.exec(text);
  if (match?.[1] === undefined) {
    return [];
  }
  const found: ThinkingEffort[] = [];
  for (const raw of match[1].split(/,|\band\b/i)) {
    const cleaned = raw
      .replace(/\([^)]*\)/g, "")
      .replace(/[^a-zA-Z0-9_-]/g, "")
      .toLowerCase();
    if ((DEFAULT_REASONING_EFFORT_CANDIDATES as readonly string[]).includes(cleaned)) {
      const effort = cleaned as ThinkingEffort;
      if (!found.includes(effort)) {
        found.push(effort);
      }
    }
  }
  return found;
}

/**
 * 主 agent 思考档位探测：按生产 wire 发送 `thinking:{type:"enabled"}` +
 * `reasoning_effort:<档位>`。当前档位 HTTP 200 即通过；400/422 拒绝时按
 * （omit 优先 + 错误里的 supported types + 常见档位）逐个探测，只有 HTTP 200
 * 且在推理可观测时确实出现推理信号才算 verified，供 smoke 自动回写
 * `limits.thinking.effort.<prefix>`。
 */
export async function probeReasoningEffort(
  input: ReasoningEffortProbeInput,
): Promise<ReasoningEffortProbeResult> {
  const timeoutMs = input.modelTimeoutMs ?? DEFAULT_MODEL_TIMEOUT_MS;
  const fetch = input.fetch ?? globalThis.fetch;
  const policy = input.retry ?? SINGLE_ATTEMPT_POLICY;
  const currentEffort: ThinkingEffort = input.currentEffort ?? "high";
  const prompt = input.probePrompt ?? THINKING_PROBE_PROMPTS[0] ?? "";
  const currentExtras = effortExtras(currentEffort);
  const currentReply = await postThinkingProbe(
    fetch,
    input,
    timeoutMs,
    policy,
    prompt,
    currentExtras,
  );
  if (currentReply.ok) {
    const signal = reasoningSignalOf(currentReply.parsed);
    const observed = signal.hasContent || (signal.reasoningTokens ?? 0) > 0;
    return {
      ok: true,
      currentEffort,
      currentAccepted: true,
      ...(observed ? { currentReasoningObserved: true } : {}),
      candidates: [],
      diagnostic: `reasoning effort "${currentEffort}" accepted for "${input.modelId}".`,
    };
  }
  if (currentReply.status !== 400 && currentReply.status !== 422) {
    return {
      ok: false,
      currentEffort,
      currentAccepted: false,
      candidates: [],
      diagnostic:
        currentReply.status !== undefined
          ? `reasoning-effort probe failed (HTTP ${String(currentReply.status)}): ${currentReply.diagnostic}`
          : `reasoning-effort probe could not reach ${input.baseUrl}: ${currentReply.diagnostic}`,
      ...(currentReply.detail !== undefined ? { detail: currentReply.detail } : {}),
    };
  }
  const rejectText = `${currentReply.diagnostic} ${currentReply.detail ?? ""}`;
  const fromError = supportedEffortsFrom(rejectText);
  const ordered: ThinkingEffort[] = [];
  const pool = [
    ...(input.candidates ?? []),
    ...(input.candidates === undefined
      ? ["omit" as const, ...fromError, ...DEFAULT_REASONING_EFFORT_CANDIDATES]
      : []),
  ];
  for (const effort of pool) {
    if (effort !== currentEffort && !ordered.includes(effort)) {
      ordered.push(effort);
    }
  }
  const needReasoning = input.reasoningObservable === true;
  const results: ReasoningEffortCandidateResult[] = [];
  let selected: ReasoningEffortCandidateResult | undefined;
  for (const effort of ordered) {
    const extras = effortExtras(effort);
    const reply = await postThinkingProbe(fetch, input, timeoutMs, policy, prompt, extras);
    if (!reply.ok) {
      results.push({
        key: effort === "omit" ? "omit" : `reasoning_effort=${effort}`,
        effort,
        extras,
        accepted: false,
        verified: false,
        reasoningObserved: false,
        diagnostic:
          reply.status !== undefined
            ? `HTTP ${String(reply.status)}: ${reply.diagnostic}`
            : reply.diagnostic,
      });
      continue;
    }
    const signal = reasoningSignalOf(reply.parsed);
    const reasoningObserved = signal.hasContent || (signal.reasoningTokens ?? 0) > 0;
    const verified = !needReasoning || reasoningObserved;
    const entry: ReasoningEffortCandidateResult = {
      key: effort === "omit" ? "omit" : `reasoning_effort=${effort}`,
      effort,
      extras,
      accepted: true,
      verified,
      reasoningObserved,
      diagnostic: verified
        ? reasoningObserved
          ? "accepted; reasoning signal observed"
          : "accepted"
        : "accepted; reasoning signal not observed",
    };
    results.push(entry);
    if (verified) {
      selected = entry;
      break;
    }
  }
  if (selected !== undefined) {
    return {
      ok: true,
      currentEffort,
      currentAccepted: false,
      candidates: results,
      selected: { key: selected.key, effort: selected.effort, extras: selected.extras },
      diagnostic:
        `reasoning effort "${currentEffort}" was rejected; verified "${selected.key}" ` +
        `for "${input.modelId}".`,
      detail: `${currentReply.diagnostic}${currentReply.detail !== undefined ? ` — ${currentReply.detail}` : ""}`,
    };
  }
  const accepted = results.filter((item) => item.accepted);
  return {
    ok: accepted.length > 0,
    currentEffort,
    currentAccepted: false,
    candidates: results,
    diagnostic:
      accepted.length > 0
        ? `reasoning-effort candidates were accepted but reasoning could not be verified for "${input.modelId}"; no config written.`
        : `the gateway rejected every reasoning-effort candidate for "${input.modelId}"; no config written.`,
    ...(currentReply.detail !== undefined ? { detail: currentReply.detail } : {}),
  };
}

interface ThinkingProbeReply {
  readonly ok: boolean;
  readonly status?: number;
  readonly parsed?: unknown;
  readonly diagnostic: string;
  readonly detail?: string;
}

async function postThinkingProbe(
  fetch: FetchFunction,
  input: ModelProbeInput,
  timeoutMs: number,
  policy: RetryPolicy,
  prompt: string,
  extras: Readonly<Record<string, unknown>> | undefined,
): Promise<ThinkingProbeReply> {
  const body = JSON.stringify({
    model: input.modelId,
    messages: [{ role: "user", content: prompt }],
    max_tokens: THINKING_PROBE_MAX_TOKENS,
    stream: false,
    ...(extras ?? {}),
  });
  const outcome = await runWithRetry(
    policy,
    async (): Promise<RetryAttempt<{ readonly status: number; readonly bodyText: string }>> => {
      let response: Response;
      try {
        response = await withTimeout(
          fetch(`${input.baseUrl}/chat/completions`, {
            method: "POST",
            headers: { "content-type": "application/json", authorization: `Bearer ${input.apiKey}` },
            body,
            signal: AbortSignal.timeout(timeoutMs),
          }),
          timeoutMs,
          "thinking probe",
        );
      } catch (error) {
        return { ok: false, failure: classifyThrownFailure(error, "thinking probe") };
      }
      if (response.status >= 400) {
        const bodyText = await response.text().catch(() => "");
        return {
          ok: false,
          failure: classifyHttpFailure(response.status, response.headers, bodyText, policy),
        };
      }
      const bodyText = await response.text().catch(() => "");
      return { ok: true, value: { status: response.status, bodyText } };
    },
  );
  if (!outcome.ok) {
    const failure = outcome.failure;
    const classified =
      failure.status !== undefined
        ? classifyModelResponse(input, failure.status, failure.bodyText ?? "")
        : undefined;
    return {
      ok: false,
      ...(failure.status !== undefined ? { status: failure.status } : {}),
      diagnostic: classified?.diagnostic ?? failure.reason,
      ...(classified?.detail !== undefined ? { detail: classified.detail } : {}),
    };
  }
  const parsed = parseJsonOrNull(outcome.value.bodyText);
  if (parsed === null) {
    return {
      ok: false,
      status: outcome.value.status,
      diagnostic: `non-JSON response: ${excerpt(outcome.value.bodyText)}`,
    };
  }
  return { ok: true, status: outcome.value.status, parsed, diagnostic: "ok" };
}

function reasoningSignalOf(parsed: unknown): {
  readonly hasContent: boolean;
  readonly reasoningTokens?: number;
} {
  const usage = extractChatUsage(parsed);
  const choices =
    typeof parsed === "object" && parsed !== null && Array.isArray((parsed as { choices?: unknown }).choices)
      ? ((parsed as { choices: unknown[] }).choices)
      : [];
  const first = choices[0];
  const message =
    typeof first === "object" && first !== null
      ? ((first as { message?: unknown }).message)
      : undefined;
  const reasoning =
    typeof message === "object" && message !== null
      ? ((message as { reasoning_content?: unknown; reasoning?: unknown }).reasoning_content ??
        (message as { reasoning?: unknown }).reasoning)
      : undefined;
  return {
    hasContent: typeof reasoning === "string" && reasoning.trim() !== "",
    ...(usage?.reasoningTokens !== undefined ? { reasoningTokens: usage.reasoningTokens } : {}),
  };
}

function thinkingDisabledBy(
  baseline: { readonly hasContent: boolean; readonly reasoningTokens?: number },
  candidate: { readonly hasContent: boolean; readonly reasoningTokens?: number },
): boolean {
  if (baseline.hasContent) {
    if (candidate.hasContent) {
      return false;
    }
    if ((baseline.reasoningTokens ?? 0) > 0) {
      return candidate.reasoningTokens === 0;
    }
    return true;
  }
  return (baseline.reasoningTokens ?? 0) > 0 && candidate.reasoningTokens === 0;
}

function orderThinkingCandidates(
  candidates: readonly ThinkingOffCandidate[],
  current: Readonly<Record<string, unknown>> | undefined,
): readonly ThinkingOffCandidate[] {
  if (current === undefined) {
    return candidates;
  }
  const currentKey = canonicalJson(current);
  return [...candidates].sort((left, right) => {
    const leftMatch = canonicalJson(left.extras) === currentKey ? 0 : 1;
    const rightMatch = canonicalJson(right.extras) === currentKey ? 0 : 1;
    return leftMatch - rightMatch;
  });
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

export async function runSmokeProbes(input: SmokeProbeInput): Promise<SmokeProbesResult> {
  const fetch = input.fetch ?? globalThis.fetch;
  const retry = input.retry ?? SINGLE_ATTEMPT_POLICY;
  const health = await probeGatewayHealth({
    baseUrl: input.baseUrl,
    apiKey: input.apiKey,
    fetch,
    retry,
    ...(input.healthTimeoutMs !== undefined ? { healthTimeoutMs: input.healthTimeoutMs } : {}),
  });
  const model = health.reachable
    ? await probeModelReachability({
        baseUrl: input.baseUrl,
        apiKey: input.apiKey,
        modelId: input.modelId,
        fetch,
        retry,
        ...(input.modelTimeoutMs !== undefined ? { modelTimeoutMs: input.modelTimeoutMs } : {}),
      })
    : skippedModelProbe();
  const stream = model.ok
    ? await probeStreaming({
        baseUrl: input.baseUrl,
        apiKey: input.apiKey,
        modelId: input.modelId,
        fetch,
        retry,
        ...(input.modelTimeoutMs !== undefined ? { modelTimeoutMs: input.modelTimeoutMs } : {}),
      })
    : skippedStreamProbe();
  const currentExtras = resolveThinkingOffExtras(
    input.modelId,
    input.thinkingOff ?? {},
  )?.extras;
  const currentEffort = resolveThinkingEffort(input.modelId, input.thinkingEffort ?? {}).effort;
  const thinking = model.ok
    ? await probeThinkingOff({
        baseUrl: input.baseUrl,
        apiKey: input.apiKey,
        modelId: input.modelId,
        fetch,
        retry,
        ...(input.modelTimeoutMs !== undefined ? { modelTimeoutMs: input.modelTimeoutMs } : {}),
        ...(currentExtras !== undefined ? { currentExtras } : {}),
      })
    : skippedThinkingProbe();
  const reasoningEffort = model.ok
    ? await probeReasoningEffort({
        baseUrl: input.baseUrl,
        apiKey: input.apiKey,
        modelId: input.modelId,
        fetch,
        retry,
        ...(input.modelTimeoutMs !== undefined ? { modelTimeoutMs: input.modelTimeoutMs } : {}),
        currentEffort,
        reasoningObservable: thinking.thinkingObserved,
        ...(thinking.probePrompt !== undefined ? { probePrompt: thinking.probePrompt } : {}),
      })
    : skippedReasoningEffortProbe(currentEffort);
  return {
    baseUrl: input.baseUrl,
    modelId: input.modelId,
    health,
    model,
    stream,
    thinking,
    reasoningEffort,
    ok:
      health.reachable &&
      model.ok &&
      stream.ok &&
      (reasoningEffort.currentAccepted || reasoningEffort.selected !== undefined),
  };
}

/** 五探针结果 → 多行人话报告 */
export function formatSmokeDiagnostics(result: SmokeProbesResult): string {
  const lines = [
    `smoke probes at ${result.baseUrl} (model ${result.modelId}): ${result.ok ? "OK" : "FAILED"}`,
    `[1/5] gateway health: ${result.health.diagnostic}`,
    ...(result.health.detail !== undefined ? [`      ${result.health.detail}`] : []),
    `[2/5] model reachability (non-stream): ${result.model.diagnostic}`,
    ...(result.model.detail !== undefined ? [`      ${result.model.detail}`] : []),
    `[3/5] streaming: ${result.stream.diagnostic}`,
    ...(result.stream.detail !== undefined ? [`      ${result.stream.detail}`] : []),
    `[4/5] thinking-off: ${result.thinking.diagnostic}`,
    ...thinkingCandidateLines(result.thinking),
    `[5/5] reasoning-effort: ${result.reasoningEffort.diagnostic}`,
    ...reasoningEffortCandidateLines(result.reasoningEffort),
  ];
  return lines.join("\n");
}

function reasoningEffortCandidateLines(result: ReasoningEffortProbeResult): string[] {
  if (result.candidates.length === 0) {
    return [];
  }
  return result.candidates.map(
    (candidate) =>
      `      ${candidate.verified ? "✓" : candidate.accepted ? "~" : "✗"} ${candidate.key}: ${candidate.diagnostic}`,
  );
}

function thinkingCandidateLines(result: ThinkingProbeResult): string[] {
  if (result.candidates.length === 0) {
    return [];
  }
  return result.candidates.map(
    (candidate) =>
      `      ${candidate.disabled ? "✓" : candidate.accepted ? "~" : "✗"} ${candidate.key}: ${candidate.diagnostic}`,
  );
}

function skippedModelProbe(): ModelProbeResult {
  return {
    ok: false,
    failureKind: "UNREACHABLE",
    diagnostic: "skipped: the gateway is unreachable (fix the health probe findings first)",
  };
}

function skippedStreamProbe(): StreamProbeResult {
  return {
    ok: false,
    failureKind: "UNREACHABLE",
    diagnostic: "skipped: the model is unreachable (fix the model probe findings first)",
  };
}

function skippedThinkingProbe(): ThinkingProbeResult {
  return {
    ok: false,
    thinkingObserved: false,
    baselineReasoningContent: false,
    candidates: [],
    diagnostic: "skipped: the model is unreachable (fix the model probe findings first)",
  };
}

function skippedReasoningEffortProbe(currentEffort: ThinkingEffort): ReasoningEffortProbeResult {
  return {
    ok: false,
    currentEffort,
    currentAccepted: false,
    candidates: [],
    diagnostic: "skipped: the model is unreachable (fix the model probe findings first)",
  };
}

/** 200 + 可解析模型清单 → 可见 id 摘要；其余状态只注明健康口径只看传输层 */
async function healthDetail(response: Response): Promise<{ detail?: string }> {
  if (response.status !== 200) {
    return { detail: `health only requires any HTTP response; GET /models returned ${response.status}` };
  }
  const parsed = parseJsonOrNull(await response.text());
  const ids = modelListIds(parsed);
  if (parsed === null || ids === null) {
    return { detail: "GET /models returned 200 (model list not parseable — not required for health)" };
  }
  const shown = ids.slice(0, 8).join(", ");
  return {
    detail: `models visible at the gateway (first 8 of ${ids.length}): ${shown}${ids.length > 8 ? ", …" : ""}`,
  };
}

function modelListIds(parsed: unknown): string[] | null {
  if (typeof parsed !== "object" || parsed === null || !Array.isArray((parsed as { data?: unknown }).data)) {
    return null;
  }
  const entries = (parsed as { data: unknown[] }).data;
  const ids = entries
    .map((entry) => (typeof entry === "object" && entry !== null ? (entry as { id?: unknown }).id : undefined))
    .filter((id): id is string => typeof id === "string");
  return ids.length > 0 ? ids : null;
}

function classifyModelResponse(
  input: ModelProbeInput,
  status: number,
  bodyText: string,
): ModelProbeResult {
  const parsed = parseJsonOrNull(bodyText);
  const bodyError = errorTextOf(parsed) ?? excerpt(bodyText);

  if (status === 401 || status === 403) {
    return {
      ok: false,
      failureKind: "AUTH_REJECTED",
      diagnostic:
        `authentication failed at ${input.baseUrl} (HTTP ${status}): the gateway rejected the API key. ` +
        "Check reviewer.apiKey in your PiAgent.jsonc (review-pi config show) — environment variables are " +
        "no longer read, and the key is never logged or persisted.",
      detail: `gateway error body: ${bodyError}`,
    };
  }
  if (status === 429) {
    return {
      ok: false,
      failureKind: "RATE_LIMITED",
      diagnostic:
        `rate limited at ${input.baseUrl} (HTTP 429): the gateway is up and the key is valid, ` +
        "but requests are being throttled. Retry the smoke later.",
      detail: `gateway error body: ${bodyError}`,
    };
  }
  if (status === 404) {
    return {
      ok: false,
      failureKind: "MODEL_NOT_FOUND",
      diagnostic:
        `model "${input.modelId}" was not found (HTTP 404) at ${input.baseUrl}. Either the gateway does not ` +
        "serve this model id, or the endpoint path is wrong — this gateway family requires the /v1 " +
        "prefix in reviewer.baseUrl (the OpenAI-compatible path is <baseUrl>/chat/completions).",
      detail: `gateway error body: ${bodyError}`,
    };
  }
  if (status >= 500) {
    return {
      ok: false,
      failureKind: "SERVER_ERROR",
      diagnostic:
        `gateway server error (HTTP ${status}) at ${input.baseUrl}: the endpoint is reachable ` +
        "and authenticated but failed server-side. Retry later or contact the gateway operator.",
      detail: `gateway error body: ${bodyError}`,
    };
  }
  if (status >= 400) {
    if (isModelNotExistText(bodyError)) {
      return {
        ok: false,
        failureKind: "MODEL_NOT_FOUND",
        diagnostic:
          `model "${input.modelId}" was rejected by the gateway: ${bodyError} The model id is not served ` +
          "at this endpoint; check the gateway's model list or the model id in use.",
        detail: `gateway error body: ${bodyError}`,
      };
    }
    return {
      ok: false,
      failureKind: "REQUEST_REJECTED",
      diagnostic:
        `the gateway rejected the request body (HTTP ${status}) at ${input.baseUrl}: the endpoint ` +
        "is reachable and authenticated, but does not accept the request as sent.",
      detail: `gateway error body: ${bodyError}`,
    };
  }

  const usage = extractChatUsage(parsed);
  const hasChoices =
    typeof parsed === "object" && parsed !== null && Array.isArray((parsed as { choices?: unknown }).choices);
  if (usage === null || !hasChoices) {
    return {
      ok: false,
      failureKind: "MALFORMED_RESPONSE",
      diagnostic:
        `the gateway responded HTTP ${status} but not with a chat completion carrying choices and ` +
        "usage (usage reporting is required for the token accounting): " + excerpt(bodyText),
    };
  }
  const respondedModel = typeof (parsed as { model?: unknown }).model === "string"
    ? (parsed as { model: string }).model
    : undefined;
  if (respondedModel !== undefined && !modelEchoMatches(input.modelId, respondedModel)) {
    return {
      ok: false,
      failureKind: "MODEL_MISMATCH",
      diagnostic:
        `the gateway silently routed to a different model: requested "${input.modelId}" but the response ` +
        `reports "${respondedModel}". This is the misrouting signature of a wrong reviewer.baseUrl path ` +
        "(e.g. missing the /v1 prefix); do not trust any run against this endpoint until it is fixed.",
      detail: `responded model field: ${JSON.stringify(respondedModel)}`,
    };
  }
  return {
    ok: true,
    diagnostic:
      `model "${input.modelId}" is reachable at ${input.baseUrl}` +
      (respondedModel !== undefined && respondedModel !== input.modelId
        ? ` (response model field resolves to the versioned build "${respondedModel}")`
        : respondedModel !== undefined
          ? ` (response model field echoes "${respondedModel}")`
          : "") +
      `; probe usage: input ${usage.promptTokens - usage.cacheReadTokens}, output ${usage.completionTokens}, ` +
      `cacheRead ${usage.cacheReadTokens}.`,
    ...(respondedModel !== undefined ? { respondedModel } : {}),
    rawUsage: usage,
  };
}

/**
 * 模型回显匹配口径（探针与真跑逐请求断言单源）：精确相等，或互为
 * 「分隔符后缀的版本化构建」（deepseek-v4-flash → deepseek-v4-flash-ga-260731，
 * 火山引擎网关的别名→GA 快照解析）。已知局限（探针只拦跨族静默错路由）：
 * 同族层级漂移（glm-5.3 → glm-5.3-flash）不判错；回显缺席（响应无
 * model 字段）时调用面（探针与真跑）不比对——不回显的网关可绕过检测。
 */
export function modelEchoMatches(requested: string, responded: string): boolean {
  return (
    requested === responded ||
    isVersionedBuildOf(requested, responded) ||
    isVersionedBuildOf(responded, requested)
  );
}

/** extended = base + 分隔符（- . :）开头的版本后缀（黏连不算，如 deepseek-v4-flashy） */
function isVersionedBuildOf(base: string, extended: string): boolean {
  return extended.length > base.length && /^[-.:]/.test(extended.slice(base.length));
}

/** deepseek 口径「Model Not Exist」等模型不存在文案（错误码不总是 404） */
function isModelNotExistText(text: string): boolean {
  return /model[^\n]{0,60}(not\s*exist|not\s*found|does\s*not\s*exist|doesn'?t\s*exist)|(unknown|invalid|no\s*such)[^\n]{0,30}model/i.test(
    text,
  );
}

function errorTextOf(parsed: unknown): string | null {
  if (typeof parsed !== "object" || parsed === null) {
    return null;
  }
  const error = (parsed as { error?: unknown }).error;
  if (typeof error === "object" && error !== null) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.length > 0) {
      return message;
    }
  }
  const message = (parsed as { message?: unknown }).message;
  return typeof message === "string" && message.length > 0 ? message : null;
}

function parseJsonOrNull(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function excerpt(text: string, maxLength = 200): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length <= maxLength ? collapsed : `${collapsed.slice(0, maxLength)}…`;
}

function unreachableDiagnostic(baseUrl: string, error: unknown): string {
  const timedOut = isTimeoutError(error);
  const cause = timedOut ? `request timed out` : networkCauseText(error);
  return (
    `gateway unreachable at ${baseUrl}: ${cause}. Check reviewer.baseUrl (OpenAI-compatible gateways ` +
    "usually need the /v1 path prefix), network connectivity, and any proxy settings."
  );
}

function isTimeoutError(error: unknown): boolean {
  if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) {
    return true;
  }
  return error instanceof Error && /timed out/.test(error.message);
}

/** 网络错误 → 人话归因（DNS / 拒连 / 超时 / 原始消息） */
function networkCauseText(error: unknown): string {
  const cause = (error as { cause?: unknown })?.cause;
  const code = (cause as { code?: unknown } | undefined)?.code;
  if (code === "ENOTFOUND") {
    return "DNS lookup failed (the hostname does not resolve)";
  }
  if (code === "ECONNREFUSED") {
    return "connection refused (nothing is listening on that host and port)";
  }
  if (code === "ETIMEDOUT") {
    return "connection timed out";
  }
  const message = error instanceof Error ? error.message : String(error);
  return message;
}

/** 探针失败 → 原始异常（网络归因用）：有 cause 用 cause，否则按 kind 构造 */
function probeErrorOf(failure: RetryFailure): unknown {
  if (failure.cause !== undefined) {
    return failure.cause;
  }
  const error = new Error(failure.reason);
  if (failure.kind === "timeout") {
    error.name = "TimeoutError";
  }
  return error;
}

/** 异常摘要（detail 行；网络错误带 cause 链；不含 key——网络层错误天然不含 */
function errorSummary(error: unknown): string | undefined {
  if (error instanceof Error) {
    const cause = (error as { cause?: unknown }).cause;
    const causeText =
      cause instanceof Error ? ` (cause: ${cause.message})` : cause !== undefined ? ` (cause: ${String(cause)})` : "";
    return `${error.name}: ${error.message}${causeText}`;
  }
  return String(error);
}

/**
 * 有界等待：fetch 自身经 AbortSignal 自毁（真 fetch 尊重 signal）；对不
 * 尊重 signal 的实现（注入适配器）再兜一层 race——两侧任一超时即判超时。
 */
async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s`)),
      timeoutMs,
    );
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}
