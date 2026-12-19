import type { GenericReviewLimits, LanguageRulesLimits, Limits } from "../shared/config-limits.js";
import { DEFAULT_REPO_LIMITS } from "../shared/config-limits.js";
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
 * - evidence / coverage.repair / diffOnly 跟随 `limits.reviewPriority.repo` 解析后的
 *   生效值：均衡默认 warn + 补漏关 + 工具开；召回目标可开补漏；准确率目标可 drop + diffOnly；
 * - 工具预算按文件数分配：`min(maxToolCallsPerGroup, maxToolCallsPerFile × 文件数)`；
 *   合成 diff 已含整文件内容，Context Retrieval 的边际收益低，仍保留单组硬上限。
 */
export interface SpikeToolBudget {
  readonly maxToolCalls: number;
  readonly maxToolAttempts: number;
}

/**
 * 按文件数计算单组工具预算。
 *
 * - 每文件预算 `perFile`（缺省 8）；
 * - 单组硬上限 `maxPerGroup`（缺省 40）；
 * - 尝试预算 = 执行预算 + 10，避免被 retrieval 拒绝的重复请求先耗尽尝试次数。
 */
export function computeSpikeToolBudget(
  fileCount: number,
  perFile: number,
  maxPerGroup: number,
): SpikeToolBudget {
  const files = Math.max(1, Math.floor(fileCount));
  const per = Math.max(1, Math.floor(perFile));
  const cap = Math.max(1, Math.floor(maxPerGroup));
  const maxToolCalls = Math.min(cap, per * files);
  return { maxToolCalls, maxToolAttempts: maxToolCalls + 10 };
}

export function buildSpikeRuntime(
  maxRounds: number,
  includeTests: boolean,
  languageRules: LanguageRulesLimits | undefined,
  toolBudget: SpikeToolBudget,
  genericReview?: GenericReviewLimits,
  baseLimits?: Limits,
): ReviewRuntime {
  const defaults = DEFAULT_REVIEW_RUNTIME;
  const limits = baseLimits ?? DEFAULT_REPO_LIMITS;
  return {
    ...defaults,
    maxToolCalls: toolBudget.maxToolCalls,
    maxToolAttempts: toolBudget.maxToolAttempts,
    limits: {
      ...limits,
      languageRules: languageRules ?? limits.languageRules,
      // 通用检视建议类抑制：repo 与 MR 共用用户配置；缺席时沿用内置缺省。
      ...(genericReview !== undefined ? { genericReview } : {}),
      loop: {
        ...limits.loop,
        maxRounds: Math.max(1, Math.floor(maxRounds)),
      },
      // 全仓组多，固定「180s × 3」会让一个组卡 9 分钟；这里把单请求上界压到
      // 90s，但恢复请求级重试：首次 + 3 次重试（总尝试 4 次），流断开同样
      // 重放 4 次，重放预算 180s。组级仍有墙钟预算（run.ts）兜住最坏情况。
      timeouts: {
        ...limits.timeouts,
        reviewTurnMs: 90_000,
        oneShotMs: 120_000,
      },
      retry: {
        ...limits.retry,
        reviewTurnAttempts: 4,
        streamAttempts: 4,
        streamReplayBudgetMs: 180_000,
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
        // 全仓默认仍是 warn；precision 目标可把它推到 drop，recall 保持 warn。
        mode: limits.evidence.mode,
      },
      coverage: {
        repair: {
          ...limits.coverage.repair,
          // 全仓默认关闭（合成 diff 已含整文件）；recall 目标显式开启时生效。
          enabled: limits.coverage.repair.enabled,
        },
      },
      retrieval: {
        maxReadsPerFile: 1,
        maxConsecutiveEmptySearches: 2,
        maxReadCharsPerRun: 120_000,
        // precision 目标可以只给合成 diff；默认/召回仍保留工具。
        diffOnly: limits.retrieval.diffOnly,
      },
    },
  };
}
