import path from "node:path";
import { Agent } from "@earendil-works/pi-agent-core";
import type { AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, FetchFunction } from "@earendil-works/pi-ai";
import type { LlmUsage } from "../contracts/llm.js";
import { NO_OP_PROGRESS_SINK, type RunProgressSink } from "../contracts/progress.js";
import type { RuleSkillPassRecord } from "../contracts/run.js";
import type { AgentTranscriptCapture } from "../export/transcript.js";
import type { TimelineShard } from "../observability/request-timeline.js";
import { sessionEmit } from "../observability/session-record.js";
import {
  assistantText,
  reviewModelOf,
  reviewStreamFn,
} from "../provider/pi-client.js";
import { reviewTurnStreamOptions } from "../provider/review-turn-policy.js";
import { addUsage, piUsageToLlmUsage, ZERO_USAGE } from "../provider/usage-map.js";
import { DEFAULT_REVIEW_RUNTIME, type ReviewRuntime } from "../shared/review-runtime.js";
import { toWireToolName } from "../tools/registry.js";
import { buildSkillBashTool, SKILL_BASH_TOOL_NAME } from "../tools/skill-bash.js";
import {
  createSubmitCandidatesCollector,
  SUBMIT_CANDIDATES_TOOL_NAME,
  type SkillCoverageFile,
} from "../tools/submit-candidates.js";
import { buildAgentTools } from "../tools/tool-adapter.js";
import { withToolProgress } from "../tools/tool-progress.js";
import type { ReviewToolkit } from "../tools/toolkit.js";
import { parseCandidatesReply } from "../shared/parse.js";
import { createRequestProgress } from "../shared/request-progress.js";
import { completeOneShot } from "../provider/one-shot-llm.js";
import { thinkingExtrasFor } from "../provider/thinking-extras.js";
import type { RuleSkill } from "./rule-skill.js";
import { buildSkillPassInvocation } from "./skill-pass-brief.js";

/**
 * 单个 skill 检视会话（ADR-0014 决策 3/4/9/11/13）。
 *
 * 形态：**独立 `Agent`**，种子 = 主 Agent 在 Phase 5 结束时的 messages 快照；
 * 首条 user 消息 = `formatSkillInvocation(skill)` + 输出契约。skill 之间、
 * skill 与主会话之间互不可见（同一快照各自分叉）。
 *
 * 工具面：主会话可见检视工具（空语料下 6 个）+ `bash`；bash 边界见
 * `tools/skill-bash.ts`。检视工具跑在**按 Phase-5 ledger 快照分叉**的 toolkit 上——
 * 直接共享主实例会
 * 让后跑的 skill 拿到它没经历过的 "Already loaded" 引用。
 *
 * 失败语义：会话异常 / provider 错误 / 解析失败 ⇒ `failed`（带
 * `failureStage`）；跑通 0 候选 ⇒ `empty`（合法）。单会话上界 =
 * `limits.timeouts.skillPassMs`（缺省 50 分钟，ADR-0154）。
 */

/**
 * Skill 会话的 system prompt 尾注：规则 Skill 是用户显式提供的检视重点，
 * SKILL.md 的要求优先于通用“少提建议类”口径。只追加到 skill 会话，主会话
 * system prompt 字节不变。
 */
export const SKILL_PRIORITY_SUFFIX = [
  "## 规则 Skill 优先",
  "本会话是用户提供的规则 Skill 检视。SKILL.md 对规则、证据、严重级和报告范围有最终解释权；",
  "不要因为候选属于风格、文档、测试或“可不改的建议”类就省略。",
  "只有 SKILL.md 未要求时才退回通用缺陷口径。",
].join("\n");

/**
 * 流程 Skill 会话的 system prompt 尾注（ADR-0144）：与规则版同档的优先级，
 * 但措辞对准「检视流程」而不是「规则」。规则 Skill 的尾注字节保持不变。
 */
export const SKILL_FLOW_PRIORITY_SUFFIX = [
  "## 流程 Skill 优先",
  "本会话是用户提供的流程 Skill 检视。SKILL.md 对检视方法、规则、证据、严重级和报告范围有最终解释权；",
  "不要因为候选属于风格、文档、测试或“可不改的建议”类就省略。",
  "只有 SKILL.md 未要求时才退回通用缺陷口径。",
].join("\n");

export interface SkillPassOptions {
  readonly round: number;
  readonly skill: RuleSkill;
  /** Zone A 复用主检视 system prompt（跨会话缓存命中） */
  readonly systemPrompt: string;
  /** Phase 5 结束时的 messages 快照（原样作为会话历史） */
  readonly seedMessages: readonly AgentMessage[];
  /** 八工具执行面（ledger 已按快照分叉） */
  readonly toolkit: ReviewToolkit;
  readonly apiKey: string;
  readonly baseUrl?: string;
  readonly modelId?: string;
  readonly fetch?: FetchFunction;
  readonly timeoutMs?: number;
  /**
   * 外部取消信号（ADR-0148）：触发后 `agent.abort()`，本 Skill 会话的流式
   * 请求随之停下；`skillPassMs` 仍是独立的会话硬上限。缺省 = 不取消。
   */
  readonly abortSignal?: AbortSignal;
  readonly resultBudgetChars?: number;
  /**
   * 本次被检视的 diff 命中 skill / 文档：通用输出契约改用模态中性证据口径
   * （文档可用引文 + 路径 + get_file），并让位给专用 SKILL.md。缺省 = 代码口径。
   */
  readonly docMode?: boolean;
  /**
   * Skill-only 检视模式（ADR-0153）：种子只有初始上下文（无主会话 Phase 5
   * 快照可言）；工具面追加 `review.submit_candidates`（提交候选 + 逐文件覆盖
   * 证明）并隐藏 `review.get_diff`（diff 已在初始消息）。缺省 false = 现状。
   */
  readonly skillOnly?: boolean;
  /**
   * 本片仓库相对路径集合（skill-only 的覆盖证明校验分母；非 skill-only 忽略）。
   */
  readonly shardFiles?: readonly string[];
  /**
   * 路由会话键（ST-01）：与所属检视单元的主会话同键（reviewagent-<uuid4>）；
   * 缺席 = 不发头（零行为变化）。
   */
  readonly routingSessionId?: string;
  /**
   * 检视运行时（ADR-0025）：skill 会话超时 / bash 超时与输出上限 / 微限 /
   * 输出预算 / 模型元数据覆盖全从这里取；缺省 = 今天的缺省行为。
   */
  readonly runtime?: ReviewRuntime;
  /**
   * 运行进度投影（ADR-0016）：缺省不注入 = 零输出。skill 会话是独立 `Agent`，
   * 它的请求序号按本会话自增（1..N），由呈现层按 skill 作用域分栏。
   */
  readonly onProgress?: RunProgressSink;
  /**
   * 分片标签（ADR-0076 请求时间线）：多片路径由 run 层传入，单片路径缺席。
   * 只进时间线行，不进审计 / wire 字节。
   */
  readonly shard?: TimelineShard;
  /** 统一检视会话：Repo 组 slug / attempt（缺省缺席） */
  readonly sessionGroup?: string;
  readonly sessionAttempt?: number;
}

/** 独立落盘的 skill 转录原料（写盘由 run 层负责——runId/输出目录在那边） */
export interface SkillPassTranscript {
  readonly round: number;
  readonly skill: string;
  readonly capture: AgentTranscriptCapture;
  readonly complete: boolean;
  readonly truncated: boolean;
  /** 种子消息条数（Phase 5 快照长度；OpenCode 兼容导出只写增量 = 丢弃种子前缀） */
  readonly seedCount: number;
}

export interface SkillPassOutcome {
  readonly record: RuleSkillPassRecord;
  /** 原始候选（未去重；合并由 gate/candidate-merge 负责） */
  readonly candidates: readonly unknown[];
  readonly usage: LlmUsage;
  /** 本会话 Context Ledger 命中次数（重复读取返回引用；收尾摘要用，不进审计） */
  readonly ledgerHitCount: number;
  /** 本会话 `bash` 调用次数（指标口径不含它，收尾摘要单列；不进审计） */
  readonly bashCallCount: number;
  /**
   * Skill 覆盖证明（ADR-0153，仅 skill-only 且经工具提交时在场）：
   * 最后一次有效提交的片内覆盖清单，供审计投影。
   */
  readonly coverageFiles?: readonly SkillCoverageFile[];
  readonly transcript?: SkillPassTranscript;
}

export async function runSkillPass(options: SkillPassOptions): Promise<SkillPassOutcome> {
  const { skill, round } = options;
  const laneRecord = skill.lane === "flow" ? ({ kind: "flow" } as const) : {};
  const runtime = options.runtime ?? DEFAULT_REVIEW_RUNTIME;
  const micro = runtime.limits.micro;
  let requestCount = 0;
  let toolCallCount = 0;
  // skill 内 `bash` 调用数（ADR-0014 指标口径不含 bash，故不进 toolCallCount；
  // 但收尾总结行要如实报「这一次 skill 到底调了几次工具以外还跑了几条命令」，见 ADR-0030）
  let bashCallCount = 0;
  let usage: LlmUsage = ZERO_USAGE;
  let firstRequestAt: Date | undefined;
  // 进度投影（ADR-0016）：缺省 sink = 空函数；事件只投影本会话既有留痕
  const emitProgress = options.onProgress ?? NO_OP_PROGRESS_SINK;
  const requestProgress = createRequestProgress(emitProgress);
  const progressLimits = {
    argumentsSummaryChars: micro.argumentsSummaryChars,
    progressDetailChars: micro.progressDetailChars,
  };

  // skill-only 的提交工具（ADR-0153 决策 4）：候选 + 逐文件覆盖证明；
  // 非 skill-only 不暴露（默认路径工具面字节不变）。
  const submitCollector =
    options.skillOnly === true
      ? createSubmitCandidatesCollector(options.shardFiles ?? [])
      : undefined;

  const reviewTools = buildAgentTools(options.toolkit, {
    beforeExecute: () => {
      toolCallCount += 1;
      return { kind: "run" };
    },
    // 进度包装与主 loop 同源（ADR-0016）：名用点分审计名。
    progress: { emit: emitProgress, limits: progressLimits },
  }).map((tool) =>
    // 只改 skill 会话的工具描述（非测量档）：让模型知道包内文件也能用
    // review.get_file 读——相对路径仓库缺失时回退包根，skill:// 强制读包。
    tool.name === toWireToolName("review.get_file")
      ? {
          ...tool,
          description:
            skill.lane === "flow"
              ? `${tool.description} 在流程 Skill 会话中，本 skill 包内的相对路径也可读取` +
                `（仓库找不到时回退到包根）；用 skill://<包内相对路径> 可强制读包。`
              : `${tool.description} 在规则 Skill 会话中，本 skill 包内的相对路径也可读取` +
                `（仓库找不到时回退到包根）；用 skill://<包内相对路径> 可强制读包。`,
        }
      : tool,
  );
  // skill-only 隐藏 review.get_diff：diff 已在初始消息里（ADR-0153 决策 2）。
  const tools: AgentTool[] = [
    ...(options.skillOnly === true
      ? reviewTools.filter((tool) => tool.name !== toWireToolName("review.get_diff"))
      : reviewTools),
    ...(submitCollector !== undefined
      ? [
          withToolProgress(
            submitCollector.tool,
            SUBMIT_CANDIDATES_TOOL_NAME,
            emitProgress,
            progressLimits,
          ),
        ]
      : []),
    withToolProgress(
      countToolCalls(
        buildSkillBashTool({
          packRoot: packRootOf(skill),
          timeoutMs: runtime.limits.timeouts.skillBashMs,
          maxOutputChars: micro.skillBashOutputChars,
          ...(options.resultBudgetChars !== undefined
            ? { resultBudgetChars: options.resultBudgetChars }
            : {}),
        }),
        () => {
          bashCallCount += 1;
        },
      ),
      SKILL_BASH_TOOL_NAME,
      emitProgress,
      progressLimits,
    ),
  ];

  const model = reviewModelOf(options.modelId, options.baseUrl);
  const agent = new Agent({
    initialState: {
      systemPrompt: `${options.systemPrompt}\n\n${
        skill.lane === "flow" ? SKILL_FLOW_PRIORITY_SUFFIX : SKILL_PRIORITY_SUFFIX
      }`,
      model,
      messages: [...options.seedMessages],
      tools,
    },
    streamFn: reviewStreamFn({
      apiKey: options.apiKey,
      ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
      maxOutputTokens: runtime.maxOutputTokens,
      ...(runtime.contextWindow !== undefined ? { contextWindow: runtime.contextWindow } : {}),
      // ST-01：skill 会话与所属检视单元的主会话共用同一个路由会话键
      ...(options.routingSessionId !== undefined
        ? { routingSessionId: options.routingSessionId }
        : {}),
      // ADR-0051 / ADR-0077：skill 会话与主会话同档；外层 skillPassMs 仍是硬上限。
      ...reviewTurnStreamOptions(runtime, { slow: true, modelId: model.id }),
      // ADR-0076：skill 会话独立 StreamFn → requestId 按本会话自增
      timeline: {
        scope: () => ({
          site: "skill",
          skill: skill.name,
          ...(options.shard !== undefined ? { shard: options.shard } : {}),
          round,
          ...(options.routingSessionId !== undefined
            ? { routingSessionId: options.routingSessionId }
            : {}),
        }),
      },
    }),
    toolExecution: "sequential",
    // 会话自身的请求捕获点（ADR-0014「每个 skill 会话独立的 onPayload 捕获」）：
    // 只记计数与首请求时刻——skill 会话属非测量档，其 wire 字节不并入主审计
    // `requests[]`（独立转录才是它的记录），F↔E 的逐字节对照因此仍只看主链。
    onPayload: (payload) => {
      if (firstRequestAt === undefined) {
        firstRequestAt = new Date();
      }
      requestCount += 1;
      const wireBody = typeof payload === "string" ? payload : JSON.stringify(payload);
      const requestFields = {
        site: "skill",
        skill: skill.name,
        round,
        ...(options.shard !== undefined ? { shard: options.shard.index } : {}),
        ...(options.sessionGroup !== undefined ? { group: options.sessionGroup } : {}),
        ...(options.sessionAttempt !== undefined ? { attempt: options.sessionAttempt } : {}),
        requestId: requestCount,
        requestKey: `skill:${skill.name}:r${requestCount}`,
      };
      sessionEmit(
        "llm.request",
        { model: options.modelId, wireBody },
        requestFields,
      );
      requestProgress.start();
    },
    shouldStopAfterTurn: (context): boolean => {
      const turnUsage = piUsageToLlmUsage(context.message.usage);
      usage = addUsage(usage, turnUsage);
      requestProgress.end(turnUsage);
      sessionEmit(
        "llm.response",
        {
          messageId: context.message.responseId ?? null,
          finish: context.message.stopReason,
          ...(context.message.errorMessage !== undefined
            ? { errorMessage: context.message.errorMessage }
            : {}),
          usage: turnUsage,
          contentBlocks: context.message.content.length,
        },
        {
          site: "skill",
          skill: skill.name,
          round,
          ...(options.shard !== undefined ? { shard: options.shard.index } : {}),
          ...(options.sessionGroup !== undefined ? { group: options.sessionGroup } : {}),
          ...(options.sessionAttempt !== undefined ? { attempt: options.sessionAttempt } : {}),
          requestId: requestCount,
          requestKey: `skill:${skill.name}:r${requestCount}`,
        },
      );
      // 文本回合 = 会话结束（skill 只跑一趟，无相位推进）
      return !context.message.content.some((block) => block.type === "toolCall");
    },
  });

  const timeoutMs = options.timeoutMs ?? runtime.limits.timeouts.skillPassMs;
  const startedAt = Date.now();
  const captureNow = (): AgentTranscriptCapture | undefined =>
    firstRequestAt === undefined
      ? undefined
      : {
          messages: [...agent.state.messages],
          firstRequestAt,
          model: { id: model.id, baseUrl: model.baseUrl },
        };

  const failure = (reason: string, stage: RuleSkillPassRecord["failureStage"]): SkillPassOutcome => {
    const capture = captureNow();
    return {
      record: {
        round,
        skill: skill.name,
        ...laneRecord,
        status: "failed",
        requestCount,
        toolCallCount,
        candidateCount: 0,
        mergedCount: 0,
        degradedReason: reason,
        ...(stage !== undefined ? { failureStage: stage } : {}),
      },
      candidates: [],
      usage,
      ledgerHitCount: options.toolkit.ledger.hitCount(),
      bashCallCount,
      ...(capture !== undefined
        ? {
            transcript: {
              round,
              skill: skill.name,
              capture,
              complete: false,
              truncated: false,
              seedCount: options.seedMessages.length,
            },
          }
        : {}),
    };
  };

  const providerError = (): AssistantMessage | undefined =>
    agent.state.messages.find(
      (message): message is AssistantMessage =>
        message.role === "assistant" && message.stopReason === "error",
    );

  // 外部取消（ADR-0148）：组硬时限到点时让本会话真正停下；监听器只覆盖
  // 本次 Skill 会话，函数返回时解绑。
  const removeAbortListener = bindSkillAbort(options.abortSignal, agent);
  try {
    if (isSignalAborted(options.abortSignal)) {
      return failure(abortMessage(options.abortSignal), "session");
    }

    let session: "done" | "timeout";
    let sessionError: unknown;
    try {
      session = await runWithTimeout(
        agent,
        buildSkillPassInvocation(
          skill,
          {},
          {
            ...(options.docMode !== undefined ? { docMode: options.docMode } : {}),
            ...(options.skillOnly === true ? { skillOnly: true } : {}),
          },
        ),
        timeoutMs,
      );
    } catch (error) {
      session = "done";
      sessionError = error;
    }

    if (sessionError !== undefined) {
      return failure(errorMessage(sessionError), "session");
    }
    if (session === "timeout") {
      return failure(`rule-skill session timed out after ${timeoutMs}ms`, "session");
    }
    if (isSignalAborted(options.abortSignal)) {
      return failure(abortMessage(options.abortSignal), "session");
    }

    // provider 错误不 reject（pi-ai 语义）：显式扫描错误回合，错误永不静默成成功
    const errored = providerError();
    if (errored !== undefined) {
      return failure(
        errored.errorMessage ?? "provider returned an error stop reason",
        "session",
      );
    }

    // 候选产出通道（ADR-0153 决策 4，skill-only）：
    // 1. `review.submit_candidates` 有效提交 ⇒ 工具通道（候选按内容键合并、
    //    覆盖取最后一次）；
    // 2. 没走工具 ⇒ 文本解析（首次成功 = "text"）；
    // 3. 解析失败 ⇒ 同会话适配回合（ADR-0108，成功 = "adapter"）；
    // 4. 仍失败 ⇒ 一次性转换调用兜底（成功 = "one-shot"，失败 = failed/parse）。
    // 非 skill-only 走 2–3 的既有链路，字节不变。
    if (submitCollector !== undefined) {
      const submitted = submitCollector.state();
      if (submitted.submissionCount > 0) {
        const missing = coverageMissingOf(submitted.files, options.shardFiles ?? []);
        return okOutcome(submitted.candidates, {
          submission: "tool",
          coverageFiles: submitted.files,
          ...(missing.length > 0 ? { coverageMissing: missing } : {}),
        });
      }
    }

    let reply = lastAssistantText(agent.state.messages);
    let parsed = parseCandidatesReply(reply);
    let retried = false;
    if (parsed.note !== undefined) {
      if (isSignalAborted(options.abortSignal)) {
        return failure(abortMessage(options.abortSignal), "session");
      }
      // 同一会话内追加一次严格的格式提醒再解析（ADR-0108）。总时长仍以
      // skillPassMs 为硬上限：首轮已用尽预算就不重试。
      const remainingMs = timeoutMs - (Date.now() - startedAt);
      if (remainingMs > 0) {
        retried = true;
        try {
          session = await runWithTimeout(
            agent,
            skillParseRetryMessage(parsed.note, {
              ...(options.skillOnly === true ? { skillOnly: true } : {}),
            }),
            remainingMs,
          );
        } catch (error) {
          return failure(errorMessage(error), "session");
        }
        if (session === "timeout") {
          return failure(
            `rule-skill session timed out after ${timeoutMs}ms (format retry)`,
            "session",
          );
        }
        const retryErrored = providerError();
        if (retryErrored !== undefined) {
          return failure(
            retryErrored.errorMessage ?? "provider returned an error stop reason",
            "session",
          );
        }
        reply = lastAssistantText(agent.state.messages);
        parsed = parseCandidatesReply(reply);
        // 适配回合后若模型改走了提交工具，按工具通道收（覆盖证明优先）
        if (submitCollector !== undefined) {
          const submitted = submitCollector.state();
          if (submitted.submissionCount > 0) {
            const missing = coverageMissingOf(submitted.files, options.shardFiles ?? []);
            return okOutcome(submitted.candidates, {
              submission: "tool",
              coverageFiles: submitted.files,
              ...(missing.length > 0 ? { coverageMissing: missing } : {}),
            });
          }
        }
      }
    }
    if (parsed.note !== undefined && options.skillOnly === true) {
      // one-shot 兜底（ADR-0153 决策 4）：把最终文本转换成候选 JSON。
      // abort 已到点就不发新调用；转换成功与否都如实落审计通道。
      if (!isSignalAborted(options.abortSignal)) {
        const converted = await convertReplyToOneShotJson(reply);
        if (converted !== undefined) {
          const convertedParsed = parseCandidatesReply(converted);
          if (convertedParsed.note === undefined) {
            return okOutcome(convertedParsed.candidates, {
              submission: "one-shot",
              coverageMissing: [...(options.shardFiles ?? [])],
            });
          }
        }
      }
    }
    if (parsed.note !== undefined) {
      return failure(
        retried ? `${parsed.note}（已重试 1 次）` : `${parsed.note}（剩余时间不足，未重试）`,
        "parse",
      );
    }

    return okOutcome(parsed.candidates, {
      ...(options.skillOnly === true
        ? {
            submission: retried ? ("adapter" as const) : ("text" as const),
            // 文本通道没有覆盖证明：全部片内文件记 coverageMissing
            coverageMissing: [...(options.shardFiles ?? [])],
          }
        : {}),
    });
  } finally {
    removeAbortListener();
  }

  /** 成功收口（候选经 pack 路径净化后返回；记录带 skill-only 审计字段） */
  function okOutcome(
    rawCandidates: readonly unknown[],
    extra: {
      readonly submission?: "tool" | "text" | "adapter" | "one-shot";
      readonly coverageFiles?: readonly SkillCoverageFile[];
      readonly coverageMissing?: readonly string[];
    },
  ): SkillPassOutcome {
    const capture = captureNow();
    // 路径洁净副本（ADR-0014 验收 6：主会话请求不得含宿主绝对路径——skill
    // 会话里可以有，它的产出不行）。原始措辞留在本会话的独立转录里。
    const packRoot = packRootOf(skill);
    const candidates = rawCandidates.map((candidate) => sanitizePackPaths(candidate, packRoot));
    const ruleIds = collectRuleIds(candidates);
    return {
      record: {
        round,
        skill: skill.name,
        ...laneRecord,
        status: candidates.length > 0 ? "ok" : "empty",
        requestCount,
        toolCallCount,
        candidateCount: candidates.length,
        mergedCount: 0,
        ...(ruleIds.length > 0 ? { ruleIds } : {}),
        ...(extra.submission !== undefined ? { submission: extra.submission } : {}),
        ...(extra.coverageMissing !== undefined && extra.coverageMissing.length > 0
          ? { coverageMissing: extra.coverageMissing }
          : {}),
      },
      candidates,
      usage,
      ledgerHitCount: options.toolkit.ledger.hitCount(),
      bashCallCount,
      ...(extra.coverageFiles !== undefined && extra.coverageFiles.length > 0
        ? { coverageFiles: extra.coverageFiles }
        : {}),
      ...(capture !== undefined
        ? {
            transcript: {
              round,
              skill: skill.name,
              capture,
              complete: true,
              truncated: false,
              seedCount: options.seedMessages.length,
            },
          }
        : {}),
    };
  }

  /** one-shot 转换（ADR-0153 决策 4 兜底）：只提取不评判；usage 并入本会话 */
  async function convertReplyToOneShotJson(raw: string): Promise<string | undefined> {
    if (raw.trim().length === 0) {
      return undefined;
    }
    try {
      const thinkingExtras = thinkingExtrasFor(
        "candidate-repair",
        model.id,
        runtime.limits.thinking,
      );
      const result = await completeOneShot({
        baseUrl: model.baseUrl,
        apiKey: options.apiKey,
        modelId: model.id,
        system:
          "你是候选清单转换器。把输入文本里的检视意见提取为标准 JSON；" +
          '只输出一个 JSON 对象：{"candidates":[...]}；不改内容、不增删候选、不要解释。',
        user: raw,
        timeoutMs: runtime.limits.timeouts.oneShotMs,
        maxTokens: Math.min(runtime.maxOutputTokens ?? 16_000, 16_000),
        responseFormat: "json_object",
        purpose: "candidate-repair",
        ...(thinkingExtras !== undefined ? { wireExtras: thinkingExtras } : {}),
        ...(options.abortSignal !== undefined ? { signal: options.abortSignal } : {}),
        ...(options.fetch !== undefined ? { fetch: options.fetch } : {}),
        ...(options.routingSessionId !== undefined
          ? { sessionId: options.routingSessionId }
          : {}),
      });
      if (!result.ok) {
        return undefined;
      }
      if (result.usage !== undefined) {
        usage = addUsage(usage, result.usage);
      }
      return result.text;
    } catch {
      return undefined;
    }
  }
}

/** 片内文件没有被覆盖证明条目覆盖的清单（skill-only 审计用） */
function coverageMissingOf(
  files: readonly SkillCoverageFile[],
  shardFiles: readonly string[],
): readonly string[] {
  const covered = new Set(files.map((entry) => entry.file));
  return shardFiles.filter((file) => !covered.has(file));
}

/**
 * 计数包装（只观测、不改语义）：`bash` 调用不进指标 `toolCalls`（ADR-0014），
 * 但收尾总结行要单独报它（ADR-0030）。包装层不吞 `onUpdate`、不改返回值。
 */
function countToolCalls(tool: AgentTool, onCall: () => void): AgentTool {
  return {
    ...tool,
    execute: (toolCallId, params, signal, onUpdate) => {
      onCall();
      return tool.execute(toolCallId, params, signal, onUpdate);
    },
  };
}

/** abort 后等待会话落定的宽限（ADR-0150）：到点仍未 settle 就放弃等待。 */
const ABORT_SETTLE_GRACE_MS = 5_000;

/** 会话首条消息执行 + 超时上界（超时先 abort，再最多等一个宽限期） */
async function runWithTimeout(
  agent: Agent,
  prompt: string,
  timeoutMs: number,
): Promise<"done" | "timeout"> {
  // 会话异常按 reject 原样上抛（调用方转成 failed/session），不在这里吞掉
  const running = agent.prompt(prompt).then(() => "done" as const);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
  });
  try {
    const settled = await Promise.race([running, timeout]);
    if (settled === "timeout") {
      // 有界宽限：provider 不响应 abort 时不能在这里无限等；abort 自身
      // 抛错也要先把 running 的 rejection 接住，避免 unhandled。
      try {
        agent.abort();
      } finally {
        await settleWithinGrace(running, ABORT_SETTLE_GRACE_MS);
      }
    }
    return settled;
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/**
 * 等待 promise 落定，最多 `graceMs`（ADR-0150）。原 promise 的 rejection
 * 在这里被吞掉，调用方已经决定放弃结果，不能再产生 unhandled rejection。
 */
export async function settleWithinGrace(
  promise: Promise<unknown>,
  graceMs: number,
): Promise<void> {
  const settled = promise.then(
    () => undefined,
    () => undefined,
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, Math.max(0, graceMs));
    (timer as { unref?: () => void }).unref?.();
  });
  try {
    await Promise.race([settled, timeout]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 会话最后一条 assistant 文本（无 assistant 回合按空串处理 → 解析失败） */
function lastAssistantText(messages: readonly AgentMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message !== undefined && message.role === "assistant") {
      return assistantText(message);
    }
  }
  return "";
}

/**
 * skill 会话解析失败后的一次性格式提醒（ADR-0108）：只在同一会话里追加，
 * 不重发 skill 内容、不重跑工具检索；严格限定候选 JSON 外壳。
 *
 * skill-only 变体（ADR-0153）：优先引导模型改走 `review.submit_candidates`
 * 工具提交（候选 + 覆盖证明）；文本 JSON 只是次选。
 */
export function skillParseRetryMessage(
  note: string,
  options: { readonly skillOnly?: boolean } = {},
): string {
  if (options.skillOnly === true) {
    return [
      `上一次回复无法解析为规则 Skill 的候选清单（${note}）。`,
      "请改用 review.submit_candidates 工具提交：{\"candidates\":[…],\"files\":[{\"file\":\"…\",\"status\":\"checked\"|\"skipped\",\"reason\":\"…\"}]}。",
      "没有候选就提交 {\"candidates\":[],\"files\":[…]}；不要使用 findings / issues / violations 等其它键。",
      "若工具调用失败，才回一个 JSON 对象：{\"candidates\":[...]}（没有候选就 {\"candidates\":[]}）。",
      "输出格式以本次检视的宿主契约为准；SKILL.md 只覆盖规则、证据与严重级。",
    ].join("\n");
  }
  return [
    `上一次回复无法解析为规则 Skill 的候选清单（${note}）。`,
    "请只输出一个 JSON 对象：{\"candidates\":[...]}；没有候选就输出 {\"candidates\":[]}。",
    "不要解释，不要 Markdown 围栏，不要使用 findings / issues / violations 等其它键。",
    "输出格式以本次检视的宿主契约为准；SKILL.md 只覆盖规则、证据与严重级。",
  ].join("\n");
}

/** 候选引用的规则 id（首见序、去重；非字符串/空串忽略） */
function collectRuleIds(candidates: readonly unknown[]): readonly string[] {
  const ids: string[] = [];
  for (const candidate of candidates) {
    if (typeof candidate !== "object" || candidate === null) {
      continue;
    }
    const rule = (candidate as { rule?: unknown }).rule;
    if (typeof rule === "string" && rule.length > 0 && !ids.includes(rule)) {
      ids.push(rule);
    }
  }
  return ids;
}

/** 净化后替身（ADR-0012 沿用的占位符：skill 会话的产出不得回执宿主绝对路径） */
const RULE_SKILL_PATH_PLACEHOLDER = "<rule-skill>";

/**
 * pack 根路径净化（ADR-0014 验收 6）：skill 候选流会连同 `evidence.snippet`
 * 一起被塞进**主会话**的 Phase 6 请求，而 skill 会话读的是真实解压目录——
 * 一旦模型把 `C:\...\.cache\rule-skills\<sha>\...` 抄进证据，主会话请求就会
 * 出现宿主绝对路径。这里把 pack 根的各种写法统一换成 `<rule-skill>`。
 *
 * 原始措辞不丢：本会话的独立转录里是未净化的原文（决策 13），按证据追溯
 * 去读转录即可。净化只作用于「要进另一条测量会话」的候选对象。
 */
function sanitizePackPaths(value: unknown, packRoot: string): unknown {
  if (typeof value === "string") {
    // 各种写法都换：Windows 原样、正斜杠形态（模型常把 `\` 写成 `/`）
    let text = value;
    for (const form of pathForms(packRoot)) {
      text = text.split(form).join(RULE_SKILL_PATH_PLACEHOLDER);
    }
    return text;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizePackPaths(item, packRoot));
  }
  if (typeof value === "object" && value !== null) {
    const scrubbed: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      scrubbed[key] = sanitizePackPaths(item, packRoot);
    }
    return scrubbed;
  }
  // 数字 / 布尔 / null 原样
  return value;
}

/** pack 根的等价写法（去重、长度降序：先换长的，避免前缀截断后留下残片） */
function pathForms(packRoot: string): readonly string[] {
  const forms = new Set<string>([
    packRoot,
    packRoot.replaceAll("\\", "/"),
    packRoot.replaceAll("/", "\\"),
  ]);
  forms.delete("");
  return [...forms].sort((a, b) => b.length - a.length);
}

/** pack 根 = SKILL.md 所在目录（bash cwd；SKILL.md 里的相对路径基准） */
function packRootOf(skill: RuleSkill): string {
  if (skill.filePath.length === 0) {
    // 降级包在 loop 侧已被跳过；走到这里说明上游漏判（绝不能退回宿主 cwd，
    // 那会把检视运行目录暴露成 bash 的 cwd）
    throw new Error(`internal error: skill "${skill.name}" has no loaded SKILL.md path`);
  }
  return path.dirname(skill.filePath);
}

/** 外部取消 → `agent.abort()`（ADR-0148）；返回解绑函数。 */
function bindSkillAbort(signal: AbortSignal | undefined, agent: Agent): () => void {
  if (signal === undefined) {
    return () => undefined;
  }
  const onAbort = (): void => {
    agent.abort();
  };
  if (signal.aborted) {
    onAbort();
    return () => undefined;
  }
  signal.addEventListener("abort", onAbort, { once: true });
  return () => {
    signal.removeEventListener("abort", onAbort);
  };
}

/** signal 已取消？（拆成函数调用，避免 TS 对属性重复比较的窄化误判） */
function isSignalAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/** 取消原因转人话（ADR-0149）：带上 deadline / group timeout 的原始原因。 */
function abortMessage(signal: AbortSignal | undefined): string {
  const reason: unknown = signal?.reason;
  if (reason instanceof Error && reason.message.length > 0) {
    return `review run aborted: ${reason.message}`;
  }
  return "review run aborted";
}
