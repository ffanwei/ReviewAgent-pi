import type { FetchFunction } from "@earendil-works/pi-ai";

import type { LlmUsage } from "../contracts/llm.js";
import type { StructuredResponseFormat } from "../contracts/structured.js";
import {
  classifyHttpFailure,
  classifyThrownFailure,
  DEFAULT_RETRY_POLICY,
  malformedFailure,
  runWithRetry,
  type RetryAttempt,
  type RetryFailure,
  type RetryPolicy,
} from "../shared/llm-retry.js";
import {
  createTimelineRecorder,
  describeThrownError,
  hasRequestTimelineSink,
  nextTimelineRequestId,
  truncateTimelineMessage,
  type TimelineRecorder,
  type TimelineSite,
} from "../observability/request-timeline.js";
import { extractModelJson } from "../shared/model-json.js";
import { extractChatUsage, type RawWireUsage } from "../shared/wire-usage.js";
import type { UsageScope, UsageSource } from "../observability/usage-ledger.js";

/**
 * 一次性模型调用缝（ADR-0045）：报文 / 总结 / 候选修复生成用的最小 chat completion。
 *
 * 不走 pi-ai 序列化缝（那是检视会话的八工具循环）也不走呈现引擎（那是可注入
 * 的核外模块）——这里是核外自有的一次性请求：system + user 两条消息、非流式、
 * 期望纯文本或 JSON 回包。与 `provider/gateway-probe.ts` 同款裸 fetch 形态
 * （OpenAI 兼容：`<baseUrl>/chat/completions`，baseUrl 需自带 `/v1`）。
 *
 * 重试（ADR-0051）：每次尝试独立 `AbortSignal.timeout(timeoutMs)`，只有传输
 * 失败 / 408 / 409 / 429 / 5xx / `x-should-retry: true` 才重试；4xx（除上述）、
 * 配额类 429、非 JSON / 缺 content 的确定性非法输出不重试。次数与退避来自
 * `limits.retry.oneShotAttempts` / `limits.retry.*`（经 `ReportLlmRuntime`）。
 *
 * 结构化输出（P1 步骤 4）：可选 `responseFormat`，支持 `json_object` 与
 * `json_schema`。供应商不支持时按 `json_schema → json_object → 无` 有界降级
 * （只在 HTTP 400/422 时触发，最多两次额外尝试）。
 *
 * 纪律：**绝不抛错**（失败收敛为 `{ok:false, reason}`，调用方决定降级）；
 * key 只进 Authorization 头，绝不进 reason / 任何留痕。
 */

export interface OneShotLlmInput {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly modelId: string;
  readonly system: string;
  readonly user: string;
  /** 单次尝试超时（每次重试重新计时） */
  readonly timeoutMs: number;
  /** 重试策略（缺省 = 全局 default：3 次尝试） */
  readonly retry?: RetryPolicy;
  /** 输出预算（生成 Markdown / JSON 的上限；缺席 = 服务端缺省） */
  readonly maxTokens?: number;
  /** 结构化输出请求（`json_object` 或 `json_schema`；供应商不支持时自动降级） */
  readonly responseFormat?: StructuredResponseFormat;
  /** 调用用途（进程级 usage 观测用；缺席 = 不分类） */
  readonly purpose?: OneShotPurpose;
  /**
   * 用量账本作用域（ADR-0066 收敛）：成功回包时按 `purpose` 写一条账。
   * 缺席 = 不写账（直调内核 / 测试；行为与历史一致）。
   */
  readonly usageScope?: UsageScope;
  /**
   * 供应商专属请求体附加字段（如「关思考」；缺省 = 不加，行为与历史一致）。
   * 只做顶层合并：`model` / `messages` / `max_tokens` / `response_format` /
   * `stream` 等标准字段永远优先，extras 不会改写它们。
   *
   * 供应商以 400/422 拒绝 extras 时，本层会摘掉 extras 重发一次，并按
   * `baseUrl + modelId` 记住「该模型不吃 extras」，进程内后续请求不再携带。
   */
  readonly wireExtras?: Readonly<Record<string, unknown>>;
  /**
   * 路由会话键（ST-01）：在场时请求带 `X-Session-Id` 头，与该检视单元的
   * 流式请求同键。缺席 = 不发头（零行为变化）。
   */
  readonly sessionId?: string;
  /** 传输层注入（测试确定性）；缺省 globalThis.fetch */
  readonly fetch?: FetchFunction;
  /**
   * 外部取消信号（ADR-0149）：与单次 `timeoutMs` 合并；触发后本次调用
   * 不重试、直接失败。缺省 = 只受 timeout 约束。
   */
  readonly signal?: AbortSignal;
  /**
   * 空 content / 截断回包的一次预算感知重试（F-17，缺省开启）：
   * 推理模型可能把 completion 预算花在隐藏推理上，content 为空或
   * `finish_reason=length`；此时用双倍 maxTokens 再发一次，仍失败则返回第二次结果。
   * 只加一次逻辑请求，不做循环。
   */
  readonly retryOnTruncation?: boolean;
}

/** 一次性调用的用途分类（只用于日志账本，不改变任何请求字节） */
export type OneShotPurpose =
  | "tips"
  | "summary"
  | "candidate-repair"
  | "reply-repair"
  | "tips-format-repair"
  | "coverage-repair"
  | "finding-verification"
  | "history-verdict";

/**
 * 一次成功的一次性调用样本（进程级 usage 观测）。
 *
 * - 只有「HTTP 2xx + 可读出文本」才记样本；失败尝试没有可用 usage；
 * - `usage` 缺席 = 响应未带 usage（调用次数仍计入，token 记 0）；
 * - 绝不携带 apiKey / 请求正文，只记模型 id、用途与用量。
 */
export interface OneShotCallSample {
  readonly modelId: string;
  readonly purpose?: OneShotPurpose;
  readonly usage?: LlmUsage;
}

/** 进程级 usage 观测缝（CLI 安装；缺省 null = 零行为变化） */
export type OneShotUsageSink = (sample: OneShotCallSample) => void;

let usageSink: OneShotUsageSink | null = null;

/** 安装 / 清除进程级 usage 观测器（只影响样本采集，不改变调用结果） */
export function setOneShotUsageSink(sink: OneShotUsageSink | null): void {
  usageSink = sink;
}

/**
 * 一次一次性调用的全文留痕事件（ADR-0073）：把「发给模型的 prompt / 模型
 * 回包」原文记进会话生命周期，与 `OneShotUsageSink`（只记用量）并列。
 * 只在成功 / 失败确定后发一次（重试 / response_format 降级不逐次发）。
 */
export interface OneShotLifecycleEvent {
  readonly purpose?: OneShotPurpose;
  /** 请求体里的 system 消息原文 */
  readonly system: string;
  /** 请求体里的 user 消息原文 */
  readonly user: string;
  /** 成功时的模型回包全文（失败缺席） */
  readonly response?: string;
  /** 失败时的人话原因（成功缺席） */
  readonly error?: string;
  /** 首次尝试开始时刻（epoch ms） */
  readonly startedAt: number;
  readonly usage?: LlmUsage;
}

/** 进程级全文留痕缝（CLI 安装；缺省 null = 零行为变化、绝不携带 key） */
export type OneShotLifecycleSink = (event: OneShotLifecycleEvent) => void;

let lifecycleSink: OneShotLifecycleSink | null = null;

/** 安装 / 清除进程级全文留痕观测器（只影响留痕采集，不改变调用结果） */
export function setOneShotLifecycleSink(sink: OneShotLifecycleSink | null): void {
  lifecycleSink = sink;
}

export type OneShotLlmResult =
  | {
      readonly ok: true;
      readonly text: string;
      readonly usage?: LlmUsage;
      /** `choices[0].finish_reason`（缺席 = 回包未带；调用方据此判截断） */
      readonly finishReason?: string;
      /** 回包里的思考 token（观测用，已含在 outputTokens 内；缺席 = 响应未带） */
      readonly reasoningTokens?: number;
    }
  | { readonly ok: false; readonly reason: string; readonly status?: number };

export async function completeOneShot(input: OneShotLlmInput): Promise<OneShotLlmResult> {
  const startedAt = Date.now();
  const policy = input.retry ?? DEFAULT_RETRY_POLICY;
  const timeline = createOneShotTimeline(input);
  // 该模型已证明不吃 extras：后续请求直接不带，避免每次都先撞一次 400。
  let effectiveInput =
    hasWireExtras(input) && wireExtrasRejectedFor(input) ? withoutWireExtras(input) : input;
  const first = await runAttempts(effectiveInput, policy, timeline);
  let result: OneShotLlmResult;
  if (first.ok) {
    result = toResult(first);
  } else if (
    isUnsupportedFormatStatus(first.failure.status) &&
    hasWireExtras(effectiveInput) &&
    !wireExtrasRejectedFor(effectiveInput)
  ) {
    // extras（关思考等）不被供应商接受：摘掉 extras 重发一次，记住该模型。
    // 先摘 extras 再降 response_format —— 前者是成本优化，后者才是回包契约。
    markWireExtrasRejected(effectiveInput);
    effectiveInput = withoutWireExtras(effectiveInput);
    const retried = await runAttempts(effectiveInput, policy, timeline);
    if (retried.ok) {
      result = toResult(retried);
    } else if (
      effectiveInput.responseFormat !== undefined &&
      isUnsupportedFormatStatus(retried.failure.status)
    ) {
      result = await retryWithFallbackFormats(effectiveInput, policy, timeline);
    } else {
      result = toResult(retried, "after retrying without wire extras");
    }
  } else if (input.responseFormat !== undefined && isUnsupportedFormatStatus(first.failure.status)) {
    result = await retryWithFallbackFormats(input, policy, timeline);
  } else {
    result = toResult(first);
  }
  // F-17：空 content / 截断回包只重发一次，预算翻倍（调用方仍按 ok/reason 处理）
  if (
    result.ok &&
    !isSignalAborted(input.signal) &&
    input.retryOnTruncation !== false &&
    (result.text.trim() === "" || result.finishReason === "length")
  ) {
    const retryInput: OneShotLlmInput = {
      ...effectiveInput,
      maxTokens:
        effectiveInput.maxTokens === undefined ? 4_096 : Math.min(effectiveInput.maxTokens * 2, 65_536),
    };
    const previousUsage = result.usage;
    const retried = await runAttempts(retryInput, policy, timeline);
    result = toResult(retried, "after retrying empty/truncated reply");
    if (result.ok) {
      const combined = sumUsage(previousUsage, result.usage);
      if (combined !== undefined) {
        result = { ...result, usage: combined };
      }
    }
  }
  finishOneShotTimeline(timeline, result, first.ok ? undefined : first.failure);
  emitOneShotLifecycle(input, result, startedAt);
  return result;
}

/** 供应商明确拒绝 response_format 的状态；其余 4xx 不降级，避免掩盖坏请求 */
function isUnsupportedFormatStatus(status: number | undefined): boolean {
  return status === 400 || status === 422;
}

/** 外部取消（ADR-0149）：不重试、不降级，直接把调用收口为失败 */
function abortedFailure(): RetryFailure {
  return { retryable: false, kind: "timeout", reason: "request aborted" };
}

/**
 * 进程内「该 baseUrl+model 不吃 wireExtras」备忘。只在首次 400/422 后置位；
 * 一旦置位，后续请求直接不带 extras，避免每次补漏都先撞一次 400。
 */
const wireExtrasRejectedModels = new Set<string>();

function wireExtrasKey(input: OneShotLlmInput): string {
  return `${input.baseUrl}\u0000${input.modelId}`;
}

function wireExtrasRejectedFor(input: OneShotLlmInput): boolean {
  return wireExtrasRejectedModels.has(wireExtrasKey(input));
}

function markWireExtrasRejected(input: OneShotLlmInput): void {
  wireExtrasRejectedModels.add(wireExtrasKey(input));
}

/** 测试用：清空 extras 回退备忘（生产不需要） */
export function clearWireExtrasRejectionMemo(): void {
  wireExtrasRejectedModels.clear();
}

function hasWireExtras(input: OneShotLlmInput): boolean {
  return input.wireExtras !== undefined && Object.keys(input.wireExtras).length > 0;
}

function withoutWireExtras(input: OneShotLlmInput): OneShotLlmInput {
  if (input.wireExtras === undefined) {
    return input;
  }
  const { wireExtras: _omit, ...rest } = input;
  return rest;
}

/**
 * 有界降级：`json_schema → json_object → 无`。
 *
 * 只在供应商返回 400/422 时触发；每一档最多一轮（内部传输重试仍按策略），
 * 一旦成功或换成非格式错误就停止。避免结构化选项把调用直接打死。
 */
async function retryWithFallbackFormats(
  input: OneShotLlmInput,
  policy: RetryPolicy,
  timeline: TimelineRecorder | null,
): Promise<OneShotLlmResult> {
  let format = input.responseFormat;
  let result: OneShotLlmResult | undefined;
  while (format !== undefined) {
    const nextFormat = format === "json_object" ? undefined : "json_object";
    const nextInput: OneShotLlmInput =
      nextFormat === undefined
        ? withoutResponseFormat(input)
        : { ...input, responseFormat: nextFormat };
    const outcome = await runAttempts(nextInput, policy, timeline);
    const suffix =
      nextFormat === undefined
        ? "after retrying without response_format"
        : "after retrying with json_object";
    result = toResult(outcome, suffix);
    if (outcome.ok || !isUnsupportedFormatStatus(outcome.failure.status)) {
      return result;
    }
    format = nextFormat;
  }
  // 循环从已声明的 format 进入，至少执行一次；保底返回避免类型上的 undefined。
  return result ?? toResult(
    await runAttempts(withoutResponseFormat(input), policy, timeline),
    "after retrying without response_format",
  );
}

function withoutResponseFormat(input: OneShotLlmInput): OneShotLlmInput {
  const { responseFormat: _omit, ...rest } = input;
  return rest;
}

/** 全文留痕（ADR-0073）：成功发 response、失败发 error；仅当 sink 已安装时生效 */
function emitOneShotLifecycle(
  input: OneShotLlmInput,
  result: OneShotLlmResult,
  startedAt: number,
): void {
  const sink = lifecycleSink;
  if (sink === null) {
    return;
  }
  sink({
    ...(input.purpose !== undefined ? { purpose: input.purpose } : {}),
    system: input.system,
    user: input.user,
    ...(result.ok
      ? { response: result.text, ...(result.usage !== undefined ? { usage: result.usage } : {}) }
      : { error: result.reason }),
    startedAt,
  });
}

/** 一次成功回包的文本 + 可选 usage / 截断与思考观测（重试只保留最终成功的那次） */
interface OneShotCompletion {
  readonly text: string;
  readonly usage?: LlmUsage;
  readonly finishReason?: string;
  readonly reasoningTokens?: number;
}

async function runAttempts(
  input: OneShotLlmInput,
  policy: RetryPolicy,
  timeline: TimelineRecorder | null,
): Promise<Awaited<ReturnType<typeof runWithRetry<OneShotCompletion>>>> {
  return runWithRetry(policy, () => attemptOneShot(input, policy, timeline));
}

function toResult(
  outcome: Awaited<ReturnType<typeof runWithRetry<OneShotCompletion>>>,
  suffix?: string,
): OneShotLlmResult {
  if (outcome.ok) {
    return {
      ok: true,
      text: outcome.value.text,
      ...(outcome.value.usage !== undefined ? { usage: outcome.value.usage } : {}),
      ...(outcome.value.finishReason !== undefined
        ? { finishReason: outcome.value.finishReason }
        : {}),
      ...(outcome.value.reasoningTokens !== undefined
        ? { reasoningTokens: outcome.value.reasoningTokens }
        : {}),
    };
  }
  const attemptsSuffix = outcome.attempts > 1 ? ` (after ${String(outcome.attempts)} attempts)` : "";
  const fallbackSuffix = suffix !== undefined ? ` (${suffix})` : "";
  return {
    ok: false,
    reason: `${outcome.failure.reason}${attemptsSuffix}${fallbackSuffix}`,
    ...(outcome.failure.status !== undefined ? { status: outcome.failure.status } : {}),
  };
}

async function attemptOneShot(
  input: OneShotLlmInput,
  policy: RetryPolicy,
  timeline: TimelineRecorder | null,
): Promise<RetryAttempt<OneShotCompletion>> {
  const externalSignal = input.signal;
  if (isSignalAborted(externalSignal)) {
    return { ok: false, failure: abortedFailure() };
  }
  const fetch = input.fetch ?? globalThis.fetch;
  const timeoutSignal = AbortSignal.timeout(input.timeoutMs);
  const signal =
    externalSignal !== undefined
      ? AbortSignal.any([externalSignal, timeoutSignal])
      : timeoutSignal;
  // extras 先展开：标准字段写在后面，任何同名键都以标准字段为准。
  const body = JSON.stringify({
    ...(input.wireExtras ?? {}),
    model: input.modelId,
    messages: [
      { role: "system", content: input.system },
      { role: "user", content: input.user },
    ],
    ...(input.maxTokens !== undefined ? { max_tokens: input.maxTokens } : {}),
    ...(input.responseFormat !== undefined
      ? {
          response_format:
            typeof input.responseFormat === "string"
              ? { type: input.responseFormat }
              : input.responseFormat,
        }
      : {}),
    stream: false,
  });
  const probe = timeline?.beginAttempt();
  let response: Response;
  try {
    response = await fetch(`${input.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${input.apiKey}`,
        ...(input.sessionId !== undefined ? { "X-Session-Id": input.sessionId } : {}),
      },
      body,
      signal,
    });
  } catch (error) {
    const failure =
      isSignalAborted(externalSignal)
        ? abortedFailure()
        : classifyThrownFailure(error, "request failed");
    timeline?.endAttempt(probe, { error: describeThrownError(error) });
    return { ok: false, failure };
  }
  const headersAt = timeline?.now() ?? null;
  if (response.status < 200 || response.status >= 300) {
    const detail = await response.text().catch(() => "");
    const failure = classifyHttpFailure(response.status, response.headers, detail, policy);
    timeline?.endAttempt(probe, {
      headersAt,
      status: response.status,
      responseHeaders: response.headers,
      error: {
        kind: "http",
        status: response.status,
        message: truncateTimelineMessage(failure.reason),
      },
    });
    return { ok: false, failure };
  }
  // 归因修正（ADR-0076 决策 6）：读 body 抛错 ≠ 非法 JSON。2xx 之后连接断掉
  // 是传输失败，不是确定性非法输出——只改标签，`retryable` 仍为 false（行为不变）。
  let bodyText: string;
  try {
    bodyText = await response.text();
  } catch (error) {
    const failure: RetryFailure =
      isSignalAborted(externalSignal)
        ? abortedFailure()
        : {
            retryable: true,
            kind: "transport",
            reason: `response body read failed: ${errorMessage(error)}`,
            cause: error,
          };
    timeline?.endAttempt(probe, {
      headersAt,
      status: response.status,
      responseHeaders: response.headers,
      error: describeThrownError(error),
    });
    return { ok: false, failure };
  }
  let payload: unknown;
  try {
    payload = JSON.parse(bodyText) as unknown;
  } catch {
    timeline?.endAttempt(probe, {
    headersAt,
    status: response.status,
    responseHeaders: response.headers,
  });
    return { ok: false, failure: malformedFailure("response is not valid JSON") };
  }
  const text = readContentText(payload);
  if (text === undefined) {
    timeline?.endAttempt(probe, {
    headersAt,
    status: response.status,
    responseHeaders: response.headers,
  });
    return { ok: false, failure: malformedFailure("response has no message content text") };
  }
  const rawUsage = extractChatUsage(payload);
  const usage = wireUsageToLlmUsage(rawUsage);
  const finishReason = readFinishReason(payload);
  timeline?.endAttempt(probe, {
    headersAt,
    status: response.status,
    responseHeaders: response.headers,
  });
  emitOneShotSample(input, usage);
  return {
    ok: true,
    value: {
      text,
      ...(usage !== undefined ? { usage } : {}),
      ...(finishReason !== undefined ? { finishReason } : {}),
      ...(rawUsage?.reasoningTokens !== undefined
        ? { reasoningTokens: rawUsage.reasoningTokens }
        : {}),
    },
  };
}

/**
 * 原始 usage → DSH 口径：`inputTokens` 是**未命中**输入（与 pi-ai
 * openai-completions 的折算一致：`max(0, prompt − cacheRead − cacheWrite)`）。
 * 响应未带 usage 时返回 undefined（调用次数仍由 sink 计入）。
 */
/**
 * 请求时间线探针（ADR-0076）：一次性调用没有流，只有 attempt 级的
 * 「发出 / 响应头 / 错误」。逻辑请求行由 `completeOneShot` 在结果确定后发。
 */
function createOneShotTimeline(input: OneShotLlmInput): TimelineRecorder | null {
  if (!hasRequestTimelineSink()) {
    return null;
  }
  return createTimelineRecorder({
    scope: { site: siteOfPurpose(input.purpose) },
    model: input.modelId,
    ...(input.baseUrl !== undefined ? { baseUrl: input.baseUrl } : {}),
    replay: 0,
    now: Date.now,
    requestId: nextTimelineRequestId(),
  });
}

function finishOneShotTimeline(
  timeline: TimelineRecorder | null,
  result: OneShotLlmResult,
  failure: RetryFailure | undefined,
): void {
  if (timeline === null) {
    return;
  }
  if (result.ok && result.usage !== undefined) {
    timeline.setUsage(result.usage);
  }
  timeline.finish({
    error: result.ok
      ? null
      : {
          kind: failure?.kind ?? "malformed",
          ...(failure?.status !== undefined ? { status: failure.status } : {}),
          message: truncateTimelineMessage(result.reason),
        },
  });
}

/** 用途 → 调用点归属（`one-shot` 是用途未知时的诚实回落，绝不冒名顶替） */
function siteOfPurpose(purpose: OneShotPurpose | undefined): TimelineSite {
  switch (purpose) {
    case "tips":
      return "shard-report";
    case "summary":
      return "summary";
    case "candidate-repair":
    case "reply-repair":
      return "repair";
    default:
      return "one-shot";
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function wireUsageToLlmUsage(raw: RawWireUsage | null): LlmUsage | undefined {
  if (raw === null) {
    return undefined;
  }
  const cacheRead = raw.cacheReadTokens;
  const cacheWrite = raw.cacheWriteTokens ?? 0;
  return {
    inputTokens: Math.max(0, raw.promptTokens - cacheRead - cacheWrite),
    outputTokens: raw.completionTokens,
    cacheReadTokens: cacheRead,
    ...(cacheWrite > 0 ? { cacheWriteTokens: cacheWrite } : {}),
  };
}

function emitOneShotSample(input: OneShotLlmInput, usage: LlmUsage | undefined): void {
  const sink = usageSink;
  if (sink !== null) {
    sink({
      modelId: input.modelId,
      ...(input.purpose !== undefined ? { purpose: input.purpose } : {}),
      ...(usage !== undefined ? { usage } : {}),
    });
  }
  // 账本写入与 sink 并列：sink 是历史观测缝（CLI 旧 collector），账本是
  // 唯一汇总源。缺席 scope = 直调内核 / 测试，不写账（零行为变化）。
  const scope = input.usageScope;
  if (scope !== undefined) {
    scope.ledger.record({
      scope: scope.id,
      source: purposeSource(input.purpose),
      modelId: input.modelId,
      ...(usage !== undefined ? { usage } : {}),
      attempts: 1,
    });
  }
}

/** 一次性用途 → 账本来源（同一枚举，缺省归 other） */
function purposeSource(purpose: OneShotPurpose | undefined): UsageSource {
  return purpose ?? "other";
}

/**
 * 从回包挑文本：`choices[0].message.content`（string 或分段数组取 text 拼接）。
 * 思维链（`reasoning_content`）不计入。
 */
function readContentText(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) {
    return undefined;
  }
  const choices = (payload as Record<string, unknown>).choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    return undefined;
  }
  const message = (choices[0] as Record<string, unknown> | null)?.message;
  if (typeof message !== "object" || message === null) {
    return undefined;
  }
  const content = (message as Record<string, unknown>).content;
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const block of content) {
      if (
        typeof block === "object" &&
        block !== null &&
        (block as Record<string, unknown>).type === "text" &&
        typeof (block as Record<string, unknown>).text === "string"
      ) {
        parts.push((block as Record<string, unknown>).text as string);
      }
    }
    if (parts.length > 0) {
      return parts.join("\n");
    }
  }
  return undefined;
}

/**
 * `choices[0].finish_reason`（截断判定用；缺席 = 回包未带）。
 * 只判类型，不改语义：调用方决定 `length` 等值是否可接受。
 */
function readFinishReason(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) {
    return undefined;
  }
  const choices = (payload as Record<string, unknown>).choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    return undefined;
  }
  const choice = choices[0] as Record<string, unknown> | null;
  const finishReason = choice?.finish_reason;
  return typeof finishReason === "string" && finishReason !== "" ? finishReason : undefined;
}

/**
 * 宽松 JSON 提取（模型常把 JSON 包进 ```json 代码栅栏或前后白话）。
 * 与阶段解析共用 `shared/model-json`：整串 → 剥围栏 → 花括号配平扫描；
 * `preferKey` 让多对象场景取「含目标键的最后一个对象」（避开示例对象陷阱）。
 * 解析失败返回 null（调用方按「报文调用失败」处理）。
 */
export function extractJsonObject(
  text: string,
  options: { readonly preferKey?: string } = {},
): unknown | null {
  return extractModelJson(text, options).value ?? null;
}

/** 两次逻辑请求的 usage 相加（缺席按 0；两者都缺席返回 undefined） */
function sumUsage(
  left: LlmUsage | undefined,
  right: LlmUsage | undefined,
): LlmUsage | undefined {
  if (left === undefined && right === undefined) {
    return undefined;
  }
  const cacheReadTokens = (left?.cacheReadTokens ?? 0) + (right?.cacheReadTokens ?? 0);
  const cacheWriteTokens = (left?.cacheWriteTokens ?? 0) + (right?.cacheWriteTokens ?? 0);
  return {
    inputTokens: (left?.inputTokens ?? 0) + (right?.inputTokens ?? 0),
    outputTokens: (left?.outputTokens ?? 0) + (right?.outputTokens ?? 0),
    ...(cacheReadTokens > 0 ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
  };
}

/** 失败归因的类型别名（调用方需要时可直接 import） */
export type OneShotFailure = RetryFailure;

/** signal 已取消？（拆成函数调用，避免 TS 对属性重复比较的窄化误判） */
function isSignalAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}
