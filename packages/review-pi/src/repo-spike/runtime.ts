import type {
  GenericReviewLimits,
  LanguageRulesLimits,
  RepoScanRetryLimits,
  RepoScanTimeoutLimits,
  SessionAffinityLimits,
  SessionArtifactsLimits,
  ToolBudgetLimits,
} from "../shared/config-limits.js";
import { DEFAULT_LIMITS } from "../shared/config-limits.js";
import { DEFAULT_REVIEW_RUNTIME, type ReviewRuntime } from "../shared/review-runtime.js";

/**
 * spike 专用运行时：只覆盖与「全仓合成 diff」直接冲突的门槛，
 * **不修改 DEFAULT_LIMITS / DEFAULT_REVIEW_RUNTIME**，因此 MR 路径完全不受影响。
 *
 * - boundary 全开：文件数 / diff 行数 / diff 字符数不设界（组已由 spike 自己限界）；
 * - split 关闭：每个组已经按 maxGroupChars 切好，避免现有字符装箱再切一次；
 * - testFiles 缺省跳过：全仓扫描契约缺省不扫测试；显式 --include-tests 才纳入；
 * - mrFilter 清空：避免用户配置的 MR 正则误伤全仓文件；
 * - findingScope 关闭：合成 diff 里所有行都是 `+`，不应再按 hunk 收窄；
 * - evidence 用 warn：先观察接地率，不直接 drop；
 * - coverage.repair 关闭：避免在合成 diff 上触发补漏；
 * - 工具预算统一取配置 `limits.toolBudget`（repo profile）；不再有第二套
 *   `limits.repoScan` 调用数配置。
 */
export function buildSpikeRuntime(
  maxRounds: number,
  includeTests: boolean,
  languageRules: LanguageRulesLimits | undefined,
  toolBudget: ToolBudgetLimits | undefined,
  genericReview?: GenericReviewLimits,
  repoTimeouts?: RepoScanTimeoutLimits,
  repoRetry?: RepoScanRetryLimits,
  retrievalMaxReadChars?: number,
  sessionAffinity?: SessionAffinityLimits,
  sessionArtifacts?: SessionArtifactsLimits,
): ReviewRuntime {
  const defaults = DEFAULT_REVIEW_RUNTIME;
  const limits = defaults.limits;
  const toolBudgetLimits = toolBudget ?? limits.toolBudget;
  const timeouts = repoTimeouts ?? DEFAULT_LIMITS.repoScan.timeouts;
  const retry = repoRetry ?? DEFAULT_LIMITS.repoScan.retry;
  return {
    ...defaults,
    limits: {
      ...limits,
      toolBudget: toolBudgetLimits,
      languageRules: languageRules ?? limits.languageRules,
      // ST-01：会话亲和取用户配置（repo 维默认开）；缺席沿用内置缺省
      sessionAffinity: sessionAffinity ?? limits.sessionAffinity,
      sessionArtifacts: sessionArtifacts ?? limits.sessionArtifacts,
      // 通用检视建议类抑制：repo 与 MR 共用用户配置；缺席时沿用内置缺省。
      ...(genericReview !== undefined ? { genericReview } : {}),
      loop: {
        ...limits.loop,
        maxRounds: Math.max(1, Math.floor(maxRounds)),
      },
      // A2：REPO 专属分阶段超时。P1–P3 用 fast 档；P4–P6 用 slow 档
      // （默认 660s，覆盖 600s 首 token + 10% 余量）。PR 路径不读本块。
      timeouts: {
        ...limits.timeouts,
        reviewTurnMs: timeouts.reviewTurnMs,
        reviewTurnIdleMs: timeouts.reviewTurnIdleMs,
        oneShotMs: timeouts.oneShotMs,
      },
      retry: {
        ...limits.retry,
        reviewTurnAttempts: retry.reviewTurnAttempts,
        streamAttempts: retry.streamAttempts,
        streamReplayBudgetMs: retry.streamReplayBudgetMs,
      },
      testFiles: {
        ...limits.testFiles,
        skip: !includeTests,
      },
      mrFilter: {
        excludeGlobs: [],
        includeRegex: [],
        excludeRegex: [],
      },
      findingScope: {
        ...limits.findingScope,
        enabled: false,
      },
      boundary: {
        maxFiles: null,
        maxDiffLines: null,
        maxDiffChars: null,
      },
      split: {
        ...limits.split,
        enabled: false,
        concurrency: 1,
      },
      evidence: {
        ...limits.evidence,
        mode: "warn",
      },
      coverage: {
        ...limits.coverage,
        repair: {
          ...limits.coverage.repair,
          enabled: false,
        },
      },
      retrieval: {
        ...limits.retrieval,
        maxReadsPerFile: 1,
        maxConsecutiveEmptySearches: 2,
        maxReadCharsPerRun: retrievalMaxReadChars ?? 120_000,
        diffOnly: false,
      },
    },
    phaseTimeouts: {
      fastTurnMs: timeouts.reviewTurnMs,
      fastIdleMs: timeouts.reviewTurnIdleMs,
      slowTurnMs: timeouts.slowPhaseTurnMs,
      slowIdleMs: timeouts.slowPhaseIdleMs,
      slowFromPhase: timeouts.slowFromPhase,
    },
  };
}
