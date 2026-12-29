import { retryPolicyFor } from "../shared/llm-retry.js";
import type { ThinkingEffort } from "../shared/config-limits.js";
import type { ReviewRuntime } from "../shared/review-runtime.js";
import type { StreamReplayPolicy } from "./pi-client.js";
import { resolveThinkingEffort, thinkingExtrasFor } from "./thinking-extras.js";

/**
 * Agent 内会话（主检视回合 / Phase 6 核验 / 规则 Skill 会话）共用的
 * `reviewStreamFn` 选项块（ADR-0087）：
 *
 * - pi-ai `maxRetries` 是**重试次数**，配置面是**总尝试次数（含首次）**，故 -1；
 * - `maxRetryDelayMs` 复用 `Retry-After` 上限；
 * - replay 四字段来自 ADR-0077 的 `limits.retry`；
 * - `thinking` 来自 ADR-0131 的 `limits.thinking.categories.agent`（缺省 on）；
 * - `thinkingExtras`：agent=off 且 `limits.thinking.off` 命中模型前缀时，由
 *   smoke 探测回写的关闭字段（经 pi-ai `samplingParams` 注入请求体）。
 *
 * 各调用点只保留各自的 `timeline` 作用域；重试/超时/重放/思考的映射只在这里。
 */
export interface ReviewTurnStreamOptions {
  readonly maxRetries: number;
  readonly maxRetryDelayMs: number;
  readonly timeoutMs: number | (() => number);
  readonly idleTimeoutMs: number | (() => number);
  readonly replay: StreamReplayPolicy;
  readonly thinking: "on" | "off";
  /** 主 agent 思考档位（按模型前缀映射解析；缺省 high） */
  readonly thinkingEffort: ThinkingEffort;
  readonly thinkingExtras?: Readonly<Record<string, unknown>>;
}

export interface ReviewTurnPhaseOptions {
  /** 当前阶段（1-based；P4 = 4）。运行时在每次请求发出时求值。 */
  readonly phase?: () => number;
  /** Skill 会话等固定走 slow 档的调用点。 */
  readonly slow?: boolean;
  /** 实际生效模型 id：agent=off 时用于匹配 `limits.thinking.off` 前缀映射 */
  readonly modelId?: string;
}

export function reviewTurnStreamOptions(
  runtime: ReviewRuntime,
  phaseOptions?: ReviewTurnPhaseOptions,
): ReviewTurnStreamOptions {
  const policy = retryPolicyFor(runtime.limits.retry, "reviewTurn");
  const phaseTimeouts = runtime.phaseTimeouts;
  const usePhaseTimeouts =
    phaseTimeouts !== undefined &&
    (phaseOptions?.slow === true || phaseOptions?.phase !== undefined);

  const fastTurnMs = phaseTimeouts?.fastTurnMs ?? runtime.limits.timeouts.reviewTurnMs;
  const fastIdleMs =
    phaseTimeouts?.fastIdleMs ?? runtime.limits.timeouts.reviewTurnIdleMs;

  const resolveSlot = (): { turn: number; idle: number } => {
    if (phaseTimeouts === undefined) {
      return { turn: fastTurnMs, idle: fastIdleMs };
    }
    if (phaseOptions?.slow === true) {
      return { turn: phaseTimeouts.slowTurnMs, idle: phaseTimeouts.slowIdleMs };
    }
    const phase = phaseOptions?.phase?.();
    if (phase !== undefined && phase >= phaseTimeouts.slowFromPhase) {
      return { turn: phaseTimeouts.slowTurnMs, idle: phaseTimeouts.slowIdleMs };
    }
    return { turn: fastTurnMs, idle: fastIdleMs };
  };

  const thinking: "on" | "off" =
    runtime.limits.thinking.categories.agent === "on" ? "on" : "off";
  const thinkingExtras =
    thinking === "off" && phaseOptions?.modelId !== undefined
      ? thinkingExtrasFor("agent", phaseOptions.modelId, runtime.limits.thinking)
      : undefined;
  const thinkingEffort =
    phaseOptions?.modelId !== undefined
      ? resolveThinkingEffort(phaseOptions.modelId, runtime.limits.thinking.effort).effort
      : "high";

  return {
    maxRetries: Math.max(0, policy.maxAttempts - 1),
    maxRetryDelayMs: policy.maxRetryAfterMs,
    timeoutMs: usePhaseTimeouts ? () => resolveSlot().turn : fastTurnMs,
    idleTimeoutMs: usePhaseTimeouts ? () => resolveSlot().idle : fastIdleMs,
    thinking,
    thinkingEffort,
    ...(thinkingExtras !== undefined ? { thinkingExtras } : {}),
    replay: {
      attempts: runtime.limits.retry.streamAttempts,
      budgetMs: runtime.limits.retry.streamReplayBudgetMs,
      baseDelayMs: runtime.limits.retry.baseDelayMs,
      maxDelayMs: runtime.limits.retry.maxDelayMs,
    },
  };
}
