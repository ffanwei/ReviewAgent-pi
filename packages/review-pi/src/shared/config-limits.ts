// 检视限额配置（ADR-0025）：类型、缺省值与装载期解析。
//
// 从 `shared/config.ts` 拆出：limits 是配置面最大的一块（12 个子块、40+ 个
// 数值），但只依赖通用校验工具与 glob / 正则列表解析。

import {
  asObject,
  assertKnownKeys,
  boolOr,
  ConfigError,
  CONFIG_FILE_NAME,
  intOr,
  isPlainObject,
  numberOr,
  optionalInt,
  optionalObject,
  parseGlobList,
  parseRegexList,
  severityOr,
} from "./config-schema.js";
import {
  REVIEW_CATEGORIES,
  REVIEW_SEVERITIES,
  type ReviewCategory,
  type ReviewSeverity,
} from "../contracts/finding.js";

export interface TimeoutLimits {
  readonly skillPassMs: number;
  readonly skillBashMs: number;
  readonly ruleSkillExtractMs: number;
  readonly ripgrepMs: number;
  readonly probeHealthMs: number;
  readonly probeModelMs: number;
  readonly reviewTurnMs: number;
  readonly oneShotMs: number;
}

/**
 * LLM 调用重试（ADR-0051）：`maxAttempts` 一律是**总尝试次数（含首次）**。
 *
 * 分工：
 * - Agent 内会话（主检视回合 / 规则 Skill 会话）用 `reviewTurnAttempts` +
 *   `maxRetryAfterMs` → pi-ai `maxRetries` / `maxRetryDelayMs`；
 * - 核外一次性调用（片级报文 / 收尾总结）用 `oneShotAttempts`；
 * - smoke 探针缺省**不重试**（`smokeAttempts = 1`），要重试须显式配置；
 * - **流中断重放**（ADR-0077）：`streamAttempts` 是**一次逻辑流请求的总尝试次数**
 *   （含首次），`streamReplayBudgetMs` 是重放总墙钟预算（含退避，0 = 不设上限）。
 *   它叠在 `reviewTurnAttempts` 之上：后者管「请求建立」，前者管「流已开始后断开」。
 *
 * `baseDelayMs` / `maxDelayMs` 只作用于核外一次性调用与流中断重放；Agent 层
 * 建连重试的退避由 pi-ai 自身固定（0.5s→8s），本仓不 fork 上游、只透传次数与超时。
 */
export interface RetryLimits {
  readonly maxAttempts: number;
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  readonly maxRetryAfterMs: number;
  readonly reviewTurnAttempts: number;
  readonly oneShotAttempts: number;
  readonly smokeAttempts: number;
  /** 一次逻辑流请求的总尝试次数（含首次）；1 = 不重放，3 = 1 次首次 + 2 次重放 */
  readonly streamAttempts: number;
  /** 流中断重放的总墙钟预算（毫秒；从首次尝试发出起算、含退避）；0 = 不设上限 */
  readonly streamReplayBudgetMs: number;
}

/** 阶段计划：`off` = 六阶段各发一次请求；`compact` = 合并 1+2 + 无需求时跳过 Phase 4 */
export type StageCompression = "off" | "compact";

/**
 * 阶段配置：`full`（缺省）= 六阶段完整执行；`lite` = 仅在分片路径上只执行
 * Phase 5（Deep Reasoning）+ Phase 6（Evidence Verification），Phase 1–4 记
 * `requestCount: 0` 的 skipped 记录。单遍路径与 repo 扫描始终 full。
 */
export type PhaseProfile = "full" | "lite";

/**
 * Phase 5 重新锚定 diff：`off`（缺省）= 不追加；`full` = 在 Phase 5 消息末尾
 * 重贴本片完整 diff；`index` = 只贴文件路径 + hunk 头索引（约 1/10 体积）。
 * 目的：工具往返之后原始 diff 在上下文里被推远，重新锚定让模型先回到变更行。
 */
export type ReanchorDiff = "off" | "full" | "index";

/** 检视循环上限（ADR-0046） */
export interface LoopLimits {
  /**
   * 最大轮次（一轮 = 六阶段完整一遍）。**最后一轮强制 complete**：
   * 模型说「还要再审」也不再开新轮，本轮产出即最终结果——轮次上限是成本线，
   * 不是失败，不产生 `MAX_ROUNDS_REACHED` 截断。
   */
  readonly maxRounds: number;
  /**
   * Phase 5 六项缺陷镜头二次扫描：开启后，主 Phase 5 候选产出后再发一次
   * 独立补漏请求（空值/边界/类型/错误路径/资源/顺序并发），新增候选与主候选
   * 按 (file, line, category) 合并，主候选永不被丢弃。缺省关闭。
   */
  readonly phase5Sweep: boolean;
  /**
   * 阶段压缩：`off`（缺省）= 六阶段各发一次请求；`compact` = Phase 1+2 合并为
   * 一次请求（同时产出 summary 与 riskClass），Phase 3 的 `neededContext` 为空时
   * 跳过 Phase 4。审计仍保留六阶段记录（跳过项 requestCount = 0）。
   */
  readonly stageCompression: StageCompression;
  /**
   * 阶段配置（缺省 `full`）：`lite` 只影响分片路径（`shards.total > 1`），
   * 只跑 Phase 5+6；Phase 1–4 在审计里记 skipped。单遍路径不受影响。
   */
  readonly phaseProfile: PhaseProfile;
  /**
   * Phase 5 末尾重新锚定 diff（缺省 `off`）：`full` 重贴完整 diff，
   * `index` 只贴文件路径 + hunk 头。只影响 Phase 5（含 lite 分片路径）。
   */
  readonly reanchorDiff: ReanchorDiff;
}

/**
 * 中文 tips 的置信度过滤（ADR-0052）：`confidence < min` 的检视意见不进入
 * `reviews_tips_zh.json` 与 `mrReviewResult.reviewTips`。英文 findings 不受影响。
 * 取值 0–1，缺省 0.5（= 过滤 Low 档）；`0` = 不过滤，`1` = 只保留满置信。
 */
export interface ConfidenceLimits {
  readonly min: number;
}

/**
 * 中文 tips / MCP 上报的严重级过滤：`severity` 低于 min 的检视意见不进入
 * `reviews_tips_zh.json` 与 `mrReviewResult.reviewTips`。英文 findings / stdout
 * / 审计 findings 不受影响。取值 P0–P3，缺省 P3（= 不过滤）。
 */
export interface SeverityLimits {
  readonly min: "P0" | "P1" | "P2" | "P3";
}

/**
 * 测试文件检视开关：`skip = true`（缺省）时，`run/mr-input.ts` 在检视输入阶段
 * 按文件块整块剔除测试文件；`false` 时原样保留。影响的是**检视输入本身**
 * （findings / tips / MCP 上报同时生效），与 `limits.severity` / `limits.confidence`
 * 的输出侧过滤不同。
 */
export interface TestFileLimits {
  readonly skip: boolean;
}

/**
 * 按 glob 跳过检视（ADR-0069）与按正则限定/排除检视范围（ADR-0078）。
 * 命中的文件块在**检视输入阶段**整块剔除，不进 diff / findings / 中文 tips /
 * MCP 意见；但它们仍是「变更过的文件」，收尾按 ADR-0068 补一条空
 * `reviewTips` 的 `mrReviewResult`。
 *
 * `excludeGlobs` 匹配对象是 diff 里的仓库相对 POSIX 路径，大小写不敏感；
 * 不含 `/` 的 glob 只比文件名（`*.md` 与 `**\/*.md` 等价）。空数组 = 不排除。
 *
 * `includeRegex` / `excludeRegex` 是正则（大小写敏感，匹配前做 git 引号归一化）；
 * `includeRegex` 非空 = 白名单（命中者越过全部启发式过滤），`excludeRegex`
 * 优先于 `includeRegex`。空数组 = 该维度不生效。CLI `--include` / `--exclude`
 * 出现时整体替换对应维度（ADR-0078）。
 */
export interface MrFilterLimits {
  readonly excludeGlobs: readonly string[];
  readonly includeRegex: readonly string[];
  readonly excludeRegex: readonly string[];
}

/**
 * 非 diff 区域过滤：`enabled = true`（缺省）时，候选拦截链只保留落在本遍
 * diff 变更 hunk 内（或距 hunk 边界不超过 `contextLines` 行）的检视意见；
 * 文件不在本遍 diff 的直接拒绝（`OUT_OF_SCOPE`）。影响 findings / tips /
 * MCP / 审计（被拒候选只留 rejectionCounts），关闭 = 保留同文件远处甚至
 * 未改动文件里的意见。
 */
export interface FindingScopeLimits {
  readonly enabled: boolean;
  readonly contextLines: number;
}

export interface EvidenceLimits {
  /** off = 不核对（默认）；warn = 只计数；drop = 无接地候选进候选门拒绝 */
  readonly mode: "off" | "warn" | "drop";
  /** 长代码片段的窗口匹配长度（8–200）；整段逐字命中不受此限 */
  readonly minMatchChars: number;
}

export interface BoundaryLimits {
  /** `>` 即降级；null = 该维度不设界 */
  readonly maxFiles: number | null;
  readonly maxDiffLines: number | null;
  /** 过滤后的 diff 字符数上限；超限直接报错，null = 关闭该门禁 */
  readonly maxDiffChars: number | null;
}

export interface SplitLimits {
  /** 是否允许在过滤后 diff 超过 maxShardChars 时自动分片（ADR-0039）；false = 保持单遍旧行为 */
  readonly enabled: boolean;
  /** 单片字符目标（不是硬失败线；单块超过它时按整 hunk 截取，ADR-0070） */
  readonly maxShardChars: number;
  /** 片数上限（成本护栏）：需要更多片直接报错，由使用方拆 MR */
  readonly maxShards: number;
  /** 每片附带的「其他文件变更摘要」字符上限 */
  readonly contextSummaryChars: number;
  /**
   * 按文件数装箱：单片最多多少个**不同路径**的文件块；`null` = 关闭（缺省）。
   * 只在显式配置时生效；同一路径的多个 diff 块不会被拆到不同片。
   */
  readonly maxFilesPerShard: number | null;
  /**
   * 文件数触发分片的最小文件数：只有 `fileCount >= minFilesToSplit` 且
   * `fileCount > maxFilesPerShard` 时才因文件数分片。字符触发不受此值影响。
   */
  readonly minFilesToSplit: number;
  /**
   * 文件数触发分片的最小变更行数（新增+删除，不含 +++/---）：只有总变更行数
   * `>= minChangedLines` 时才因文件数分片；0 = 关闭（缺省）。字符触发不受影响。
   * 用于避免「文件多但 diff 很小」的 MR 被切碎而丢掉全局上下文。
   */
  readonly minChangedLines: number;
  /**
   * 按组深度路由（C-14 G 臂）：`off`（缺省）= 所有片用同一个 `phaseProfile`；
   * `auto` = 每片按「本片变更行数 / 文件数」独立选择：高于
   * `groupDepthThreshold` 的片走完整六阶段，其余走 lite（只 Phase 5+6）。
   * 只在多片路径生效；单遍路径不受影响。
   */
  readonly groupDepthRouting: "off" | "auto";
  /** 组深度阈值（变更行/文件）：严格大于该值时该片走 full；只在 auto 下使用。 */
  readonly groupDepthThreshold: number;
  /**
   * 纯浅片的工具面（V4a）：`full`（缺省）= 不限制；`read-only` = 只保留
   * `review.get_diff` / `review.get_file`，隐藏 search/symbol/reference 工具。
   * 只对「片内所有文件深度 ≤ shallowToolDepth」的片生效；混装片不降级。
   */
  readonly shallowToolProfile: "full" | "read-only";
  /** 纯浅片判定阈值（单文件变更行数上限）；只在 shallowToolProfile/预算启用时使用。 */
  readonly shallowToolDepth: number;
  /**
   * 纯浅片每文件工具调用预算（V4b）：0 = 关闭；>0 时单片预算 =
   * min(shallowToolMaxCalls, 本值 × 文件数)。只对纯浅片生效。
   */
  readonly shallowToolMaxPerFile: number;
  /** 纯浅片工具调用总预算上限（配合 shallowToolMaxPerFile）。 */
  readonly shallowToolMaxCalls: number;
  /**
   * 同一 review 内同时执行的分片数（F-03）。默认 1 = 保持串行旧行为；
   * 仅在多片路径生效，单遍路径恒为 1。上限 8，避免把进程级并发放大成请求风暴。
   */
  readonly concurrency: number;
}

export interface ArchiveLimits {
  readonly maxArchiveBytes: number;
  readonly maxEntries: number;
  readonly maxTotalUncompressed: number;
  readonly maxCompressionRatio: number;
}

/**
 * 检索预算（F-08b）：工具层的确定性护栏，缺省全部 0 = 不限制。
 *
 * - `maxReadsPerFile`：同一路径一次检视内最多 `get_file` 次数；
 * - `maxConsecutiveEmptySearches`：连续空 `search_code` 达到上限后停止继续搜索；
 * - `maxReadCharsPerRun`：一次检视内 `get_file` 结果字符总量上限。
 *
 * 只影响工具执行，不改变 findings 语义；跳过与命中都进审计。
 */
export interface RetrievalLimits {
  readonly maxReadsPerFile: number;
  readonly maxConsecutiveEmptySearches: number;
  readonly maxReadCharsPerRun: number;
  /**
   * 只看 diff（消融开关，缺省 false）：true 时主检视不暴露任何 review.* 工具，
   * 模型只能依据 prompt 里的 diff 判断。不是「工具被预算拒绝」——工具 schema
   * 直接不进请求，避免模型把轮次浪费在被 gate 拦掉的调用上。
   */
  readonly diffOnly: boolean;
}

export interface MicroLimits {
  readonly skillBashOutputChars: number;
  readonly queryEchoChars: number;
  readonly callChainHops: number;
  readonly toolNameChars: number;
  readonly argumentsSummaryChars: number;
  readonly progressDetailChars: number;
}

/**
 * 覆盖缺口补漏（F-01b）：只对账本里未覆盖的 hunk 发独立请求。
 *
 * - `enabled = false`（缺省）= 不补漏，行为与 F-01a 完全一致；
 * - `maxRequests` 是每个 pass 的请求硬上限，超出保持 `not-reached(budget)`；
 * - `maxChars` 是单个请求的 hunk 正文字符预算（文件头与提示词另计）；
 * - `maxHunksPerRequest` 是单个请求最多携带的 hunk 数。
 *
 * 关思考不再挂在这里：统一由 `limits.thinking` 按调用类别控制（ADR-0131）。
 */
export interface CoverageRepairLimits {
  readonly enabled: boolean;
  readonly maxRequests: number;
  readonly maxChars: number;
  readonly maxHunksPerRequest: number;
}

export interface CoverageLimits {
  readonly repair: CoverageRepairLimits;
}

/** 可独立控制思考的一次性调用类别（主检视 / smoke 不在内，另行锁档） */
export const THINKING_CATEGORIES = [
  "coverage-repair",
  "candidate-repair",
  "reply-repair",
  "summary",
  "history-verdict",
] as const;

export type ThinkingCategory = (typeof THINKING_CATEGORIES)[number];
export type ThinkingMode = "on" | "off";

/**
 * 提示词模式（C-12/C-13）：
 * - `default`：现有产品提示词，逐字节不变；
 * - `recall`：放宽 MR 的类型 / 来源禁令，并明确允许风格/测试/文档类；
 * - `recall-neutral`：同样放宽来源禁令，但不禁止也不主动提风格/测试/文档类，
 *   避免提示词 priming；仅通过显式配置启用。
 */
export type PromptMode =
  | "default"
  | "recall"
  | "recall-neutral"
  | "confirmed"
  | "confirmed-gated";

/**
 * 检视目标（ADR-0132）：在「准确率优先 / 均衡 / 召回率优先」之间切换。
 *
 * 这是一个**预设层**，不是新的执行开关：preset 只改写一组与目标直接相关的
 * 缺省值（提示词、轮次、补漏、证据接地、diffOnly、tips 过滤）。用户显式写在
 * `limits` 里的同名键优先——所以生成模板默认把这些键注释掉，改模式即可生效；
 * 需要单点微调时再取消注释写出自己的值。
 */
export type ReviewPriority = "precision" | "balanced" | "recall";

export interface ReviewPrioritySettings {
  /** PR / MR 检视目标（缺省 precision） */
  readonly mr: ReviewPriority;
  /** 全仓检视目标（缺省 recall） */
  readonly repo: ReviewPriority;
}

export const REVIEW_PRIORITIES = ["precision", "balanced", "recall"] as const;

/**
 * 按调用类别控制思维链（ADR-0131）。
 *
 * - `categories[cat] = "off"` 时，该类别命中 `off` 映射的模型前缀会携带
 *   供应商关思考字段；`"on"` = 不干预（模型默认行为）。
 * - `off` 是按模型 id 前缀（/ 分段、最长匹配）的请求体映射；请求带 extras
 *   被 400/422 拒绝时，one-shot 层会摘掉 extras 重发一次。
 * - `coverage-repair` 同时覆盖补漏生成与补漏候选验证（两者共用同一 llm）。
 */
export interface ThinkingLimits {
  readonly categories: Readonly<Record<ThinkingCategory, ThinkingMode>>;
  readonly off: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

/**
 * 全仓扫描（`repo-review`）缺省值（ADR-0117 后续修订）。CLI 显式旗标优先；
 * 配置只提供「没传旗标时」的缺省，`--taskId` / `--tasks-dir` / `--out` /
 * `--model` 不在此块（单次身份 / 环境路径 / 废弃旗标）。
 */
export interface RepoScanLimits {
  readonly groupBy: "directory" | "files" | "language" | "none";
  readonly maxFilesPerGroup: number;
  readonly maxGroupChars: number;
  readonly maxGroups: number;
  readonly maxFiles: number;
  readonly maxFileChars: number;
  /** 每文件平均工具调用预算；单组预算 = min(maxToolCallsPerGroup, 本值 × 文件数) */
  readonly maxToolCallsPerFile: number;
  /** 单组工具调用硬上限 */
  readonly maxToolCallsPerGroup: number;
  readonly maxRounds: number;
  readonly groupConcurrency: number;
  readonly maxTotalTokens: number;
  readonly groupAttempts: number;
  /** 单组墙钟预算（毫秒；0 = 不限）：超预算后不再做组级重试，直接记 failed */
  readonly groupTimeBudgetMs: number;
  readonly includeTests: boolean;
  /**
   * git 仓库是否只枚举已跟踪文件（缺省 true）。false = 同时纳入未被 ignore 的
   * untracked 文件（旧行为）；非 git 仓库此开关不生效，仍走文件系统遍历。
   */
  readonly trackedOnly: boolean;
  /** 仓库相对 POSIX 路径白名单；空 = 不过滤 */
  readonly includeRegex: readonly string[];
  /** 仓库相对 POSIX 路径黑名单；命中即剔除，优先于白名单 */
  readonly excludeRegex: readonly string[];
  /** 历史意见失效检查（R-21）：`.aireview/history_review_tips.json` */
  readonly historyTips: HistoryTipsLimits;
}

/**
 * 历史意见失效检查（R-21，repo 模式专用）。
 *
 * - `statuses`：哪些状态的历史意见参与失效/重复判定。INVALIDATED（已上报过
 *   失效）恒不参与，写进列表装载期报错。缺省只查 PENDING——ACCEPTED
 *   （人工采纳，误失效代价最高）与 REJECTED（平台侧可能已不展示）需要显式
 *   加入。空数组 = 不做任何检查（currentTips 仍发空数组）。
 * - `semanticVerdict.enabled`：LLM 语义裁决开关。true = 确定性规则无法判定
 *   的中间地带（锚点变更 / 配对疑问）发一次性结构化裁决；false = 中间地带
 *   保守保留，只在 sidecar 留痕。
 */
export interface HistoryTipsLimits {
  readonly statuses: readonly string[];
  readonly semanticVerdict: {
    readonly enabled: boolean;
  };
}

/** 历史意见状态全集（服务端契约）；INVALIDATED 只用于排除，不可配置 */
export const HISTORY_TIP_STATUSES = ["PENDING", "ACCEPTED", "REJECTED"] as const;
/** 参与检查的状态缺省：只查待处理意见 */
export const DEFAULT_HISTORY_TIP_STATUSES: readonly string[] = ["PENDING"];

/**
 * 语言缺陷清单注入（ADR-0118）：MR 与全仓扫描各自独立开关。开启后只在
 * Phase 5（候选生成）追加对应语言的规则块；缺省关闭，避免改变既有测量面。
 */
export type LanguageRuleProfile = "defect" | "ocr";

export interface LanguageRulesLimits {
  readonly mr: boolean;
  readonly repo: boolean;
  /**
   * 清单口径：
   * - `defect`：ADR-0118 的缺陷导向中文子集（缺省，保持既有行为）；
   * - `ocr`：OCR 全量语言清单的中文翻译，含拼写/命名/注释/测试覆盖等条目；
   *   仅在 MR / repo 开关打开时生效。
   */
  readonly profile: LanguageRuleProfile;
}

/**
 * 通用检视建议类抑制（MR + repo）：只作用于通用检视 findings，规则 Skill 候选不走。
 *
 * 呈现层口径：命中的 finding 仍进 `reviews_all` / stdout 全量真源，只在中文
 * tips / MCP 上报中隐藏。
 *
 * - `severities` 空 = 不过滤；
 * - `categories` 空 = 不按类别限制（对 `severities` 命中的所有类别生效）；
 * - 默认隐藏 P3 且落在「可维护 / 可读性 / 可测试性」的意见，保留 P3 的安全 /
 *   可靠性 / 性能意见。
 */
export interface GenericReviewLimits {
  readonly suppress: {
    readonly severities: readonly ReviewSeverity[];
    readonly categories: readonly ReviewCategory[];
  };
}

export interface Limits {
  readonly reviewPriority: ReviewPrioritySettings;
  readonly promptMode: PromptMode;
  readonly loop: LoopLimits;
  readonly timeouts: TimeoutLimits;
  readonly retry: RetryLimits;
  readonly confidence: ConfidenceLimits;
  readonly severity: SeverityLimits;
  readonly testFiles: TestFileLimits;
  readonly mrFilter: MrFilterLimits;
  readonly findingScope: FindingScopeLimits;
  readonly genericReview: GenericReviewLimits;
  readonly evidence: EvidenceLimits;
  readonly boundary: BoundaryLimits;
  readonly split: SplitLimits;
  readonly archive: ArchiveLimits;
  readonly micro: MicroLimits;
  readonly retrieval: RetrievalLimits;
  readonly thinking: ThinkingLimits;
  readonly coverage: CoverageLimits;
  readonly repoScan: RepoScanLimits;
  readonly languageRules: LanguageRulesLimits;
}

export const DEFAULT_LIMITS: Limits = {
  // 缺省目标：PR 准确率优先、全仓召回率优先。这里只放原始基线值；
  // `parseLimits` / `parseRepoLimits` 会按 reviewPriority 解析出生效值
  // （DEFAULT_MR_LIMITS / DEFAULT_REPO_LIMITS）。显式 balanced 可恢复旧行为。
  reviewPriority: { mr: "precision", repo: "recall" },
  promptMode: "default",
  loop: {
    maxRounds: 3,
    phase5Sweep: false,
    stageCompression: "off",
    phaseProfile: "full",
    reanchorDiff: "off",
  },  timeouts: {
    skillPassMs: 1_200_000,
    skillBashMs: 120_000,
    ruleSkillExtractMs: 30_000,
    ripgrepMs: 30_000,
    probeHealthMs: 15_000,
    probeModelMs: 120_000,
    reviewTurnMs: 180_000,
    oneShotMs: 300_000,
  },
  retry: {
    maxAttempts: 3,
    baseDelayMs: 500,
    maxDelayMs: 10_000,
    maxRetryAfterMs: 30_000,
    reviewTurnAttempts: 3,
    oneShotAttempts: 3,
    smokeAttempts: 1,
    streamAttempts: 3,
    streamReplayBudgetMs: 600_000,
  },
  confidence: { min: 0.3 },
  severity: { min: "P3" },
  testFiles: { skip: false },
  mrFilter: {
    excludeGlobs: ["**/*.lock", "**/fixtures/**", "**/*.snap"],
    includeRegex: [],
    excludeRegex: [],
  },
  findingScope: { enabled: true, contextLines: 10 },
  genericReview: {
    suppress: {
      severities: ["P2", "P3"],
      categories: ["可维护", "可读性", "可测试性"],
    },
  },
  evidence: { mode: "warn", minMatchChars: 30 },
  boundary: { maxFiles: 10, maxDiffLines: 2_000, maxDiffChars: 1_000_000 },
  split: {
    enabled: true,
    maxShardChars: 120_000,
    maxShards: 12,
    contextSummaryChars: 8_000,
    maxFilesPerShard: null,
    minFilesToSplit: 6,
    minChangedLines: 0,
    groupDepthRouting: "off",
    groupDepthThreshold: 20,
    shallowToolProfile: "full",
    shallowToolDepth: 20,
    shallowToolMaxPerFile: 0,
    shallowToolMaxCalls: 60,
    concurrency: 1,
  },
  archive: {
    maxArchiveBytes: 8 * 1024 * 1024,
    maxEntries: 2_000,
    maxTotalUncompressed: 64 * 1024 * 1024,
    maxCompressionRatio: 100,
  },
  retrieval: { maxReadsPerFile: 0, maxConsecutiveEmptySearches: 0, maxReadCharsPerRun: 0, diffOnly: false },
  micro: {
    skillBashOutputChars: 256_000,
    queryEchoChars: 120,
    callChainHops: 2,
    toolNameChars: 60,
    argumentsSummaryChars: 80,
    progressDetailChars: 120,
  },
  coverage: {
    repair: {
      enabled: false,
      maxRequests: 8,
      maxChars: 24_000,
      maxHunksPerRequest: 12,
    },
  },
  thinking: {
    categories: {
      "coverage-repair": "off",
      "candidate-repair": "off",
      "reply-repair": "off",
      summary: "off",
      "history-verdict": "off",
    },
    off: {
      deepseek: { thinking: { type: "disabled" } },
      qwen: { chat_template_kwargs: { enable_thinking: false } },
      glm: { thinking: { type: "disabled" } },
    },
  },
  // 5 文件/组来自全仓实跑：单组超过 5 个文件后注意力下降。
  // 80k/组 ≈ 2,270 行、120k/文件 ≈ 3,400 行（按 35.2 B/行）：
  // 80–120k 的单文件按大文件例外单独成组，不再整文件跳过。
  // 工具预算：min(maxToolCallsPerGroup, maxToolCallsPerFile × 文件数)；
  // 5 文件组默认 8 × 5 = 40 次。
  repoScan: {
    groupBy: "directory",
    maxFilesPerGroup: 5,
    maxGroupChars: 80_000,
    maxGroups: 500,
    maxFiles: 2_000,
    maxFileChars: 120_000,
    maxToolCallsPerFile: 8,
    maxToolCallsPerGroup: 40,
    maxRounds: 1,
    groupConcurrency: 1,
    maxTotalTokens: 0,
    groupAttempts: 3,
    groupTimeBudgetMs: 600_000,
    includeTests: false,
    trackedOnly: true,
    historyTips: {
      statuses: ["PENDING"],
      semanticVerdict: { enabled: true },
    },
    includeRegex: [],
    excludeRegex: [],
  },
  languageRules: { mr: false, repo: false, profile: "defect" },
};


const REVIEW_PRIORITY_PRESETS: Readonly<
  Record<Exclude<ReviewPriority, "balanced">, Readonly<Record<string, unknown>>>
> = {
  precision: {
    // 准确率优先：单轮、关补漏、证据不接地即 drop；
    // 产品 tips 侧再压掉 P2/P3 与可维护/可读性/可测试性。
    // 注意：不预设 diffOnly。纯 diff 在带 GT 的测评集上 P 更高，但干净 PR
    // 上的 FP/PR 未测；它保持独立路由开关，先过 clean-PR 误报测试再转正。
    promptMode: "default",
    loop: { maxRounds: 1, phase5Sweep: false },
    evidence: { mode: "drop" },
    coverage: { repair: { enabled: false } },
    confidence: { min: 0.5 },
    severity: { min: "P2" },
    genericReview: {
      suppress: {
        severities: ["P2", "P3"],
        categories: ["可维护", "可读性", "可测试性"],
      },
    },
  },
  recall: {
    // 召回率优先：放宽提示词、开补漏与 Phase 5 补扫、保留证据告警但不 drop；
    // 产品 tips 侧不压 P2/P3，也不压可维护/可读性/可测试性。
    promptMode: "recall",
    loop: { maxRounds: 3, phase5Sweep: true },
    evidence: { mode: "warn" },
    coverage: { repair: { enabled: true, maxRequests: 12, maxChars: 32_000 } },
    confidence: { min: 0 },
    severity: { min: "P3" },
    genericReview: { suppress: { severities: [], categories: [] } },
  },
};

const LIMITS_KEYS = ["reviewPriority", "promptMode", "loop", "timeouts", "retry", "confidence", "severity", "testFiles", "mrFilter", "findingScope", "genericReview", "evidence", "boundary", "split", "archive", "micro", "retrieval", "thinking", "coverage", "repoScan", "languageRules"] as const;
const REVIEW_PRIORITY_KEYS = ["mr", "repo"] as const;


const LOOP_KEYS = [
  "maxRounds",
  "phase5Sweep",
  "stageCompression",
  "phaseProfile",
  "reanchorDiff",
] as const;
const TIMEOUT_KEYS = [
  "skillPassMs",
  "skillBashMs",
  "ruleSkillExtractMs",
  "ripgrepMs",
  "probeHealthMs",
  "probeModelMs",
  "reviewTurnMs",
  "oneShotMs",
] as const;
const RETRY_KEYS = [
  "maxAttempts",
  "baseDelayMs",
  "maxDelayMs",
  "maxRetryAfterMs",
  "reviewTurnAttempts",
  "oneShotAttempts",
  "smokeAttempts",
  "streamAttempts",
  "streamReplayBudgetMs",
] as const;
const CONFIDENCE_KEYS = ["min"] as const;
const SEVERITY_KEYS = ["min"] as const;
const TEST_FILES_KEYS = ["skip"] as const;
const MR_FILTER_KEYS = ["excludeGlobs", "includeRegex", "excludeRegex"] as const;
const FINDING_SCOPE_KEYS = ["enabled", "contextLines"] as const;
const GENERIC_REVIEW_KEYS = ["suppress"] as const;
const GENERIC_REVIEW_SUPPRESS_KEYS = ["severities", "categories"] as const;
const BOUNDARY_KEYS = ["maxFiles", "maxDiffLines", "maxDiffChars"] as const;
const EVIDENCE_KEYS = ["mode", "minMatchChars"] as const;

const SPLIT_KEYS = [
  "enabled",
  "maxShardChars",
  "maxShards",
  "contextSummaryChars",
  "maxFilesPerShard",
  "minFilesToSplit",
  "minChangedLines",
  "groupDepthRouting",
  "groupDepthThreshold",
  "shallowToolProfile",
  "shallowToolDepth",
  "shallowToolMaxPerFile",
  "shallowToolMaxCalls",
  "concurrency",
] as const;
const ARCHIVE_KEYS = ["maxArchiveBytes", "maxEntries", "maxTotalUncompressed", "maxCompressionRatio"] as const;
const RETRIEVAL_KEYS = ["maxReadsPerFile", "maxConsecutiveEmptySearches", "maxReadCharsPerRun", "diffOnly"] as const;
const MICRO_KEYS = [
  "skillBashOutputChars",
  "queryEchoChars",
  "callChainHops",
  "toolNameChars",
  "argumentsSummaryChars",
  "progressDetailChars",
] as const;
const COVERAGE_KEYS = ["repair"] as const;
const COVERAGE_REPAIR_KEYS = [
  "enabled",
  "maxRequests",
  "maxChars",
  "maxHunksPerRequest",
  // 兼容旧配置：读取时作为 limits.thinking.off 的回退，新配置不再写在这里。
  "thinkingOff",
] as const;
const THINKING_KEYS = ["categories", "off"] as const;
const REPO_SCAN_KEYS = [
  "groupBy",
  "maxFilesPerGroup",
  "maxGroupChars",
  "maxGroups",
  "maxFiles",
  "maxFileChars",
  "maxToolCallsPerFile",
  "maxToolCallsPerGroup",
  "maxRounds",
  "groupConcurrency",
  "maxTotalTokens",
  "groupAttempts",
  "groupTimeBudgetMs",
  "includeTests",
  "trackedOnly",
  "historyTips",
  "includeRegex",
  "excludeRegex",
] as const;
const HISTORY_TIPS_KEYS = ["statuses", "semanticVerdict"] as const;
const HISTORY_TIPS_SEMANTIC_KEYS = ["enabled"] as const;
const LANGUAGE_RULES_KEYS = ["mr", "repo", "profile"] as const;


export function parseLimits(raw: unknown, warnings: string[]): Limits {
  const reviewPriority = parseReviewPriority(raw, warnings);
  return parseLimitsObject(
    mergeReviewPriorityPreset(raw, reviewPriority.mr),
    reviewPriority,
    warnings,
  );
}

/** 全仓检视生效的 limits：与 PR 共用同一份文件，只把目标预设换成 repo。 */
export function parseRepoLimits(raw: unknown, warnings: string[]): Limits {
  const reviewPriority = parseReviewPriority(raw, warnings);
  return parseLimitsObject(
    mergeReviewPriorityPreset(raw, reviewPriority.repo),
    reviewPriority,
    warnings,
  );
}

/** 目标预设解析：`{ mr, repo }`，非法值装载期 fail fast。 */
export function parseReviewPriority(raw: unknown, warnings: string[]): ReviewPrioritySettings {
  if (raw === undefined) {
    return DEFAULT_LIMITS.reviewPriority;
  }
  const limits = asObject(raw, "limits", warnings);
  const obj = optionalObject(limits.reviewPriority, "limits.reviewPriority", warnings);
  assertKnownKeys(obj, REVIEW_PRIORITY_KEYS, "limits.reviewPriority", warnings);
  return {
    mr: reviewPriorityOr(obj.mr, "limits.reviewPriority.mr", DEFAULT_LIMITS.reviewPriority.mr),
    repo: reviewPriorityOr(
      obj.repo,
      "limits.reviewPriority.repo",
      DEFAULT_LIMITS.reviewPriority.repo,
    ),
  };
}

function reviewPriorityOr(
  value: unknown,
  path: string,
  fallback: ReviewPriority,
): ReviewPriority {
  if (value === undefined) {
    return fallback;
  }
  if (value !== "precision" && value !== "balanced" && value !== "recall") {
    throw new ConfigError(
      `${CONFIG_FILE_NAME}: ${path} must be "precision", "balanced" or "recall"`,
    );
  }
  return value;
}

/**
 * 预设合并：preset 作底、用户配置逐叶覆盖。
 *
 * 语义是「显式键优先」：配置里写了的键（包括写成缺省值）都保留；没写的键由
 * 模式预设补齐。模板因此把模式控制的键注释掉——改模式即可生效，取消注释
 * 才表示单点覆盖。
 */
function mergeReviewPriorityPreset(raw: unknown, priority: ReviewPriority): unknown {
  if (priority === "balanced") {
    return raw;
  }
  const preset = REVIEW_PRIORITY_PRESETS[priority];
  if (raw === undefined) {
    return preset;
  }
  if (!isPlainObject(raw)) {
    // 交给 parseLimitsObject 抛类型错误，不在这里吞掉。
    return raw;
  }
  return deepMergeObjects(preset, raw);
}

function deepMergeObjects(
  base: Readonly<Record<string, unknown>>,
  override: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    const current = out[key];
    out[key] =
      isPlainObject(current) && isPlainObject(value)
        ? deepMergeObjects(current, value)
        : value;
  }
  return out;
}

function parseLimitsObject(
  raw: unknown,
  reviewPriority: ReviewPrioritySettings,
  warnings: string[],
): Limits {
  if (raw === undefined) {
    return { ...DEFAULT_LIMITS, reviewPriority };
  }
  const limits = asObject(raw, "limits", warnings);
  assertKnownKeys(limits, LIMITS_KEYS, "limits", warnings);

  const promptMode = limits.promptMode;
  if (
    promptMode !== undefined &&
    promptMode !== "default" &&
    promptMode !== "recall" &&
    promptMode !== "recall-neutral" &&
    promptMode !== "confirmed" &&
    promptMode !== "confirmed-gated"
  ) {
    throw new Error(
      'limits.promptMode must be "default", "recall", "recall-neutral", "confirmed" or "confirmed-gated"',
    );
  }
  const resolvedPromptMode: PromptMode = promptMode ?? DEFAULT_LIMITS.promptMode;

  const loopObj = optionalObject(limits.loop, "limits.loop", warnings);
  assertKnownKeys(loopObj, LOOP_KEYS, "limits.loop", warnings);
  const stageCompression = loopObj.stageCompression;
  if (
    stageCompression !== undefined &&
    stageCompression !== "off" &&
    stageCompression !== "compact"
  ) {
    throw new Error('limits.loop.stageCompression must be "off" or "compact"');
  }
  const phaseProfile = loopObj.phaseProfile;
  if (phaseProfile !== undefined && phaseProfile !== "full" && phaseProfile !== "lite") {
    throw new Error('limits.loop.phaseProfile must be "full" or "lite"');
  }
  const reanchorDiff = loopObj.reanchorDiff;
  if (
    reanchorDiff !== undefined &&
    reanchorDiff !== "off" &&
    reanchorDiff !== "full" &&
    reanchorDiff !== "index"
  ) {
    throw new Error('limits.loop.reanchorDiff must be "off", "full" or "index"');
  }
  const loop: LoopLimits = {
    maxRounds: intOr(loopObj.maxRounds, "limits.loop.maxRounds", 1, 20, DEFAULT_LIMITS.loop.maxRounds),
    phase5Sweep: boolOr(
      loopObj.phase5Sweep,
      "limits.loop.phase5Sweep",
      DEFAULT_LIMITS.loop.phase5Sweep,
    ),
    stageCompression: stageCompression ?? DEFAULT_LIMITS.loop.stageCompression,
    phaseProfile: phaseProfile ?? DEFAULT_LIMITS.loop.phaseProfile,
    reanchorDiff: reanchorDiff ?? DEFAULT_LIMITS.loop.reanchorDiff,
  };

  const timeoutsObj = optionalObject(limits.timeouts, "limits.timeouts", warnings);
  assertKnownKeys(timeoutsObj, TIMEOUT_KEYS, "limits.timeouts", warnings);
  const timeouts: TimeoutLimits = {
    skillPassMs: intOr(timeoutsObj.skillPassMs, "limits.timeouts.skillPassMs", 1_000, 3_600_000, DEFAULT_LIMITS.timeouts.skillPassMs),
    skillBashMs: intOr(timeoutsObj.skillBashMs, "limits.timeouts.skillBashMs", 1_000, 600_000, DEFAULT_LIMITS.timeouts.skillBashMs),
    ruleSkillExtractMs: intOr(timeoutsObj.ruleSkillExtractMs, "limits.timeouts.ruleSkillExtractMs", 1_000, 600_000, DEFAULT_LIMITS.timeouts.ruleSkillExtractMs),
    ripgrepMs: intOr(timeoutsObj.ripgrepMs, "limits.timeouts.ripgrepMs", 1_000, 600_000, DEFAULT_LIMITS.timeouts.ripgrepMs),
    probeHealthMs: intOr(timeoutsObj.probeHealthMs, "limits.timeouts.probeHealthMs", 1_000, 120_000, DEFAULT_LIMITS.timeouts.probeHealthMs),
    probeModelMs: intOr(timeoutsObj.probeModelMs, "limits.timeouts.probeModelMs", 10_000, 600_000, DEFAULT_LIMITS.timeouts.probeModelMs),
    reviewTurnMs: intOr(timeoutsObj.reviewTurnMs, "limits.timeouts.reviewTurnMs", 1_000, 3_600_000, DEFAULT_LIMITS.timeouts.reviewTurnMs),
    oneShotMs: intOr(timeoutsObj.oneShotMs, "limits.timeouts.oneShotMs", 1_000, 3_600_000, DEFAULT_LIMITS.timeouts.oneShotMs),
  };

  const retryObj = optionalObject(limits.retry, "limits.retry", warnings);
  assertKnownKeys(retryObj, RETRY_KEYS, "limits.retry", warnings);
  const maxAttempts = intOr(
    retryObj.maxAttempts,
    "limits.retry.maxAttempts",
    1,
    10,
    DEFAULT_LIMITS.retry.maxAttempts,
  );
  // 路径级次数缺省继承 maxAttempts；smoke 例外（缺省 1 = 探针不重试），
  // 只有显式 smokeAttempts 才改变探针行为。
  const inheritedAttempts = (key: keyof RetryLimits, raw: unknown): number =>
    intOr(raw, `limits.retry.${key}`, 1, 10, maxAttempts);
  const retry: RetryLimits = {
    maxAttempts,
    baseDelayMs: intOr(retryObj.baseDelayMs, "limits.retry.baseDelayMs", 0, 60_000, DEFAULT_LIMITS.retry.baseDelayMs),
    maxDelayMs: intOr(retryObj.maxDelayMs, "limits.retry.maxDelayMs", 0, 600_000, DEFAULT_LIMITS.retry.maxDelayMs),
    maxRetryAfterMs: intOr(retryObj.maxRetryAfterMs, "limits.retry.maxRetryAfterMs", 0, 600_000, DEFAULT_LIMITS.retry.maxRetryAfterMs),
    reviewTurnAttempts: inheritedAttempts("reviewTurnAttempts", retryObj.reviewTurnAttempts),
    oneShotAttempts: inheritedAttempts("oneShotAttempts", retryObj.oneShotAttempts),
    smokeAttempts: intOr(
      retryObj.smokeAttempts,
      "limits.retry.smokeAttempts",
      1,
      10,
      DEFAULT_LIMITS.retry.smokeAttempts,
    ),
    // 流中断重放（ADR-0077）：独立于建连次数；13 = 1 次首次 + 12 次重放
    streamAttempts: intOr(
      retryObj.streamAttempts,
      "limits.retry.streamAttempts",
      1,
      100,
      DEFAULT_LIMITS.retry.streamAttempts,
    ),
    streamReplayBudgetMs: intOr(
      retryObj.streamReplayBudgetMs,
      "limits.retry.streamReplayBudgetMs",
      0,
      3_600_000,
      DEFAULT_LIMITS.retry.streamReplayBudgetMs,
    ),
  };


  const confidenceObj = optionalObject(limits.confidence, "limits.confidence", warnings);
  assertKnownKeys(confidenceObj, CONFIDENCE_KEYS, "limits.confidence", warnings);
  const confidence: ConfidenceLimits = {
    min: numberOr(
      confidenceObj.min,
      "limits.confidence.min",
      0,
      1,
      DEFAULT_LIMITS.confidence.min,
    ),
  };

  const severityObj = optionalObject(limits.severity, "limits.severity", warnings);
  assertKnownKeys(severityObj, SEVERITY_KEYS, "limits.severity", warnings);
  const severity: SeverityLimits = {
    min: severityOr(severityObj.min, "limits.severity.min", DEFAULT_LIMITS.severity.min),
  };

  const testFilesObj = optionalObject(limits.testFiles, "limits.testFiles", warnings);
  assertKnownKeys(testFilesObj, TEST_FILES_KEYS, "limits.testFiles", warnings);
  const testFiles: TestFileLimits = {
    skip: boolOr(testFilesObj.skip, "limits.testFiles.skip", DEFAULT_LIMITS.testFiles.skip),
  };

  const mrFilterObj = optionalObject(limits.mrFilter, "limits.mrFilter", warnings);
  assertKnownKeys(mrFilterObj, MR_FILTER_KEYS, "limits.mrFilter", warnings);
  const mrFilter: MrFilterLimits = {
    excludeGlobs: parseGlobList(
      mrFilterObj.excludeGlobs,
      "limits.mrFilter.excludeGlobs",
      DEFAULT_LIMITS.mrFilter.excludeGlobs,
    ),
    includeRegex: parseRegexList(
      mrFilterObj.includeRegex,
      "limits.mrFilter.includeRegex",
      DEFAULT_LIMITS.mrFilter.includeRegex,
    ),
    excludeRegex: parseRegexList(
      mrFilterObj.excludeRegex,
      "limits.mrFilter.excludeRegex",
      DEFAULT_LIMITS.mrFilter.excludeRegex,
    ),
  };

  const findingScopeObj = optionalObject(limits.findingScope, "limits.findingScope", warnings);
  assertKnownKeys(findingScopeObj, FINDING_SCOPE_KEYS, "limits.findingScope", warnings);
  const findingScope: FindingScopeLimits = {
    enabled: boolOr(
      findingScopeObj.enabled,
      "limits.findingScope.enabled",
      DEFAULT_LIMITS.findingScope.enabled,
    ),
    contextLines: intOr(
      findingScopeObj.contextLines,
      "limits.findingScope.contextLines",
      0,
      2_000,
      DEFAULT_LIMITS.findingScope.contextLines,
    ),
  };

  const genericReviewObj = optionalObject(
    limits.genericReview,
    "limits.genericReview",
    warnings,
  );
  assertKnownKeys(genericReviewObj, GENERIC_REVIEW_KEYS, "limits.genericReview", warnings);
  const genericSuppressObj = optionalObject(
    genericReviewObj.suppress,
    "limits.genericReview.suppress",
    warnings,
  );
  assertKnownKeys(
    genericSuppressObj,
    GENERIC_REVIEW_SUPPRESS_KEYS,
    "limits.genericReview.suppress",
    warnings,
  );
  const genericReview: GenericReviewLimits = {
    suppress: {
      severities: enumListOr(
        genericSuppressObj.severities,
        "limits.genericReview.suppress.severities",
        REVIEW_SEVERITIES,
        DEFAULT_LIMITS.genericReview.suppress.severities,
      ),
      categories: enumListOr(
        genericSuppressObj.categories,
        "limits.genericReview.suppress.categories",
        REVIEW_CATEGORIES,
        DEFAULT_LIMITS.genericReview.suppress.categories,
      ),
    },
  };

  const boundaryObj = optionalObject(limits.boundary, "limits.boundary", warnings);
  assertKnownKeys(boundaryObj, BOUNDARY_KEYS, "limits.boundary", warnings);
  const maxFiles =
    optionalInt(boundaryObj.maxFiles, "limits.boundary.maxFiles", {
      min: 1,
      max: 10_000,
      nullable: true,
    }) ?? DEFAULT_LIMITS.boundary.maxFiles;
  const maxDiffLines =
    optionalInt(boundaryObj.maxDiffLines, "limits.boundary.maxDiffLines", {
      min: 1,
      max: 1_000_000,
      nullable: true,
    }) ?? DEFAULT_LIMITS.boundary.maxDiffLines;
  const boundary: BoundaryLimits = {
    maxFiles: boundaryObj.maxFiles === null ? null : maxFiles,
    maxDiffLines: boundaryObj.maxDiffLines === null ? null : maxDiffLines,
    maxDiffChars:
      boundaryObj.maxDiffChars === null
        ? null
        : (optionalInt(boundaryObj.maxDiffChars, "limits.boundary.maxDiffChars", {
            min: 1_000,
            max: 100_000_000,
            nullable: true,
          }) ?? DEFAULT_LIMITS.boundary.maxDiffChars),
  };

  const evidenceObj = optionalObject(limits.evidence, "limits.evidence", warnings);
  assertKnownKeys(evidenceObj, EVIDENCE_KEYS, "limits.evidence", warnings);
  const evidenceMode = evidenceObj.mode;
  if (
    evidenceMode !== undefined &&
    evidenceMode !== "off" &&
    evidenceMode !== "warn" &&
    evidenceMode !== "drop"
  ) {
    throw new Error('limits.evidence.mode must be "off", "warn" or "drop"');
  }
  const evidence: EvidenceLimits = {
    mode: evidenceMode ?? DEFAULT_LIMITS.evidence.mode,
    minMatchChars: intOr(
      evidenceObj.minMatchChars,
      "limits.evidence.minMatchChars",
      8,
      200,
      DEFAULT_LIMITS.evidence.minMatchChars,
    ),
  };

  const splitObj = optionalObject(limits.split, "limits.split", warnings);
  assertKnownKeys(splitObj, SPLIT_KEYS, "limits.split", warnings);
  const groupDepthRouting = splitObj.groupDepthRouting;
  if (
    groupDepthRouting !== undefined &&
    groupDepthRouting !== "off" &&
    groupDepthRouting !== "auto"
  ) {
    throw new Error('limits.split.groupDepthRouting must be "off" or "auto"');
  }
  const shallowToolProfile = splitObj.shallowToolProfile;
  if (
    shallowToolProfile !== undefined &&
    shallowToolProfile !== "full" &&
    shallowToolProfile !== "read-only"
  ) {
    throw new Error('limits.split.shallowToolProfile must be "full" or "read-only"');
  }
  const split: SplitLimits = {
    enabled: boolOr(splitObj.enabled, "limits.split.enabled", DEFAULT_LIMITS.split.enabled),
    maxShardChars: intOr(
      splitObj.maxShardChars,
      "limits.split.maxShardChars",
      10_000,
      100_000_000,
      DEFAULT_LIMITS.split.maxShardChars,
    ),
    maxShards: intOr(splitObj.maxShards, "limits.split.maxShards", 1, 64, DEFAULT_LIMITS.split.maxShards),
    contextSummaryChars: intOr(
      splitObj.contextSummaryChars,
      "limits.split.contextSummaryChars",
      1_000,
      64_000,
      DEFAULT_LIMITS.split.contextSummaryChars,
    ),
    maxFilesPerShard:
      splitObj.maxFilesPerShard === null
        ? null
        : (optionalInt(splitObj.maxFilesPerShard, "limits.split.maxFilesPerShard", {
            min: 1,
            max: 64,
            nullable: true,
          }) ?? DEFAULT_LIMITS.split.maxFilesPerShard),
    minFilesToSplit: intOr(
      splitObj.minFilesToSplit,
      "limits.split.minFilesToSplit",
      1,
      64,
      DEFAULT_LIMITS.split.minFilesToSplit,
    ),
    minChangedLines: intOr(
      splitObj.minChangedLines,
      "limits.split.minChangedLines",
      0,
      1_000_000,
      DEFAULT_LIMITS.split.minChangedLines,
    ),
    groupDepthRouting: groupDepthRouting ?? DEFAULT_LIMITS.split.groupDepthRouting,
    groupDepthThreshold: intOr(
      splitObj.groupDepthThreshold,
      "limits.split.groupDepthThreshold",
      0,
      1_000_000,
      DEFAULT_LIMITS.split.groupDepthThreshold,
    ),
    shallowToolProfile: shallowToolProfile ?? DEFAULT_LIMITS.split.shallowToolProfile,
    shallowToolDepth: intOr(
      splitObj.shallowToolDepth,
      "limits.split.shallowToolDepth",
      0,
      1_000_000,
      DEFAULT_LIMITS.split.shallowToolDepth,
    ),
    shallowToolMaxPerFile: intOr(
      splitObj.shallowToolMaxPerFile,
      "limits.split.shallowToolMaxPerFile",
      0,
      1_000_000,
      DEFAULT_LIMITS.split.shallowToolMaxPerFile,
    ),
    shallowToolMaxCalls: intOr(
      splitObj.shallowToolMaxCalls,
      "limits.split.shallowToolMaxCalls",
      0,
      1_000_000,
      DEFAULT_LIMITS.split.shallowToolMaxCalls,
    ),
    concurrency: intOr(
      splitObj.concurrency,
      "limits.split.concurrency",
      1,
      8,
      DEFAULT_LIMITS.split.concurrency,
    ),
  };

  const archiveObj = optionalObject(limits.archive, "limits.archive", warnings);
  assertKnownKeys(archiveObj, ARCHIVE_KEYS, "limits.archive", warnings);
  const archive: ArchiveLimits = {
    maxArchiveBytes: intOr(archiveObj.maxArchiveBytes, "limits.archive.maxArchiveBytes", 1, 1_000_000_000, DEFAULT_LIMITS.archive.maxArchiveBytes),
    maxEntries: intOr(archiveObj.maxEntries, "limits.archive.maxEntries", 1, 100_000, DEFAULT_LIMITS.archive.maxEntries),
    maxTotalUncompressed: intOr(archiveObj.maxTotalUncompressed, "limits.archive.maxTotalUncompressed", 1, 10_000_000_000, DEFAULT_LIMITS.archive.maxTotalUncompressed),
    maxCompressionRatio: intOr(archiveObj.maxCompressionRatio, "limits.archive.maxCompressionRatio", 1, 10_000, DEFAULT_LIMITS.archive.maxCompressionRatio),
  };

  const retrievalObj = optionalObject(limits.retrieval, "limits.retrieval", warnings);
  assertKnownKeys(retrievalObj, RETRIEVAL_KEYS, "limits.retrieval", warnings);
  const retrieval: RetrievalLimits = {
    maxReadsPerFile: intOr(retrievalObj.maxReadsPerFile, "limits.retrieval.maxReadsPerFile", 0, 100, DEFAULT_LIMITS.retrieval.maxReadsPerFile),
    maxConsecutiveEmptySearches: intOr(retrievalObj.maxConsecutiveEmptySearches, "limits.retrieval.maxConsecutiveEmptySearches", 0, 100, DEFAULT_LIMITS.retrieval.maxConsecutiveEmptySearches),
    maxReadCharsPerRun: intOr(retrievalObj.maxReadCharsPerRun, "limits.retrieval.maxReadCharsPerRun", 0, 100_000_000, DEFAULT_LIMITS.retrieval.maxReadCharsPerRun),
    diffOnly: boolOr(retrievalObj.diffOnly, "limits.retrieval.diffOnly", DEFAULT_LIMITS.retrieval.diffOnly),
  };

  const microObj = optionalObject(limits.micro, "limits.micro", warnings);
  assertKnownKeys(microObj, MICRO_KEYS, "limits.micro", warnings);
  const micro: MicroLimits = {
    skillBashOutputChars: intOr(microObj.skillBashOutputChars, "limits.micro.skillBashOutputChars", 1, 10_000_000, DEFAULT_LIMITS.micro.skillBashOutputChars),
    queryEchoChars: intOr(microObj.queryEchoChars, "limits.micro.queryEchoChars", 1, 10_000, DEFAULT_LIMITS.micro.queryEchoChars),
    callChainHops: intOr(microObj.callChainHops, "limits.micro.callChainHops", 1, 3, DEFAULT_LIMITS.micro.callChainHops),
    toolNameChars: intOr(microObj.toolNameChars, "limits.micro.toolNameChars", 1, 10_000, DEFAULT_LIMITS.micro.toolNameChars),
    argumentsSummaryChars: intOr(microObj.argumentsSummaryChars, "limits.micro.argumentsSummaryChars", 1, 10_000, DEFAULT_LIMITS.micro.argumentsSummaryChars),
    progressDetailChars: intOr(microObj.progressDetailChars, "limits.micro.progressDetailChars", 1, 10_000, DEFAULT_LIMITS.micro.progressDetailChars),
  };


  const coverageObj = optionalObject(limits.coverage, "limits.coverage", warnings);
  assertKnownKeys(coverageObj, COVERAGE_KEYS, "limits.coverage", warnings);
  const repairObj = optionalObject(coverageObj.repair, "limits.coverage.repair", warnings);
  assertKnownKeys(repairObj, COVERAGE_REPAIR_KEYS, "limits.coverage.repair", warnings);
  const coverage: CoverageLimits = {
    repair: {
      enabled: boolOr(
        repairObj.enabled,
        "limits.coverage.repair.enabled",
        DEFAULT_LIMITS.coverage.repair.enabled,
      ),
      maxRequests: intOr(
        repairObj.maxRequests,
        "limits.coverage.repair.maxRequests",
        0,
        64,
        DEFAULT_LIMITS.coverage.repair.maxRequests,
      ),
      maxChars: intOr(
        repairObj.maxChars,
        "limits.coverage.repair.maxChars",
        1_000,
        500_000,
        DEFAULT_LIMITS.coverage.repair.maxChars,
      ),
      maxHunksPerRequest: intOr(
        repairObj.maxHunksPerRequest,
        "limits.coverage.repair.maxHunksPerRequest",
        1,
        50,
        DEFAULT_LIMITS.coverage.repair.maxHunksPerRequest,
      ),
    },
  };

  // limits.thinking（ADR-0131）：类别开关 + 按模型前缀的关闭字段映射。
  // 旧键 limits.coverage.repair.thinkingOff 作为 off 映射的回退，保证旧配置
  // 不静默改变行为；同时给出迁移警告。
  const thinkingObj = optionalObject(limits.thinking, "limits.thinking", warnings);
  assertKnownKeys(thinkingObj, THINKING_KEYS, "limits.thinking", warnings);
  const categoriesObj = optionalObject(
    thinkingObj.categories,
    "limits.thinking.categories",
    warnings,
  );
  assertKnownKeys(categoriesObj, THINKING_CATEGORIES, "limits.thinking.categories", warnings);
  const categories: Record<ThinkingCategory, ThinkingMode> = {
    ...DEFAULT_LIMITS.thinking.categories,
  };
  for (const category of THINKING_CATEGORIES) {
    const value = categoriesObj[category];
    if (value === undefined) {
      continue;
    }
    if (value !== "on" && value !== "off") {
      throw new ConfigError(
        `${CONFIG_FILE_NAME}: limits.thinking.categories.${category} must be "on" or "off"`,
      );
    }
    categories[category] = value;
  }
  let thinkingOff = DEFAULT_LIMITS.thinking.off;
  if (thinkingObj.off !== undefined) {
    thinkingOff = extrasMapOr(thinkingObj.off, "limits.thinking.off", thinkingOff);
  } else if (repairObj.thinkingOff !== undefined) {
    thinkingOff = extrasMapOr(
      repairObj.thinkingOff,
      "limits.coverage.repair.thinkingOff",
      thinkingOff,
    );
    warnings.push(
      "limits.coverage.repair.thinkingOff 已废弃，改用 limits.thinking.off（当前按旧键生效）",
    );
  }
  const thinking: ThinkingLimits = { categories, off: thinkingOff };

  const repoScanObj = optionalObject(limits.repoScan, "limits.repoScan", warnings);
  assertKnownKeys(repoScanObj, REPO_SCAN_KEYS, "limits.repoScan", warnings);
  const repoGroupBy = repoScanObj.groupBy;
  if (
    repoGroupBy !== undefined &&
    repoGroupBy !== "directory" &&
    repoGroupBy !== "files" &&
    repoGroupBy !== "language" &&
    repoGroupBy !== "none"
  ) {
    throw new Error(
      'limits.repoScan.groupBy must be "directory", "files", "language" or "none"',
    );
  }
  const repoScan: RepoScanLimits = {
    groupBy: repoGroupBy ?? DEFAULT_LIMITS.repoScan.groupBy,
    maxFilesPerGroup: intOr(
      repoScanObj.maxFilesPerGroup,
      "limits.repoScan.maxFilesPerGroup",
      1,
      1_000,
      DEFAULT_LIMITS.repoScan.maxFilesPerGroup,
    ),
    maxGroupChars: intOr(
      repoScanObj.maxGroupChars,
      "limits.repoScan.maxGroupChars",
      1_000,
      10_000_000,
      DEFAULT_LIMITS.repoScan.maxGroupChars,
    ),
    maxGroups: intOr(
      repoScanObj.maxGroups,
      "limits.repoScan.maxGroups",
      1,
      100_000,
      DEFAULT_LIMITS.repoScan.maxGroups,
    ),
    maxFiles: intOr(
      repoScanObj.maxFiles,
      "limits.repoScan.maxFiles",
      1,
      100_000,
      DEFAULT_LIMITS.repoScan.maxFiles,
    ),
    maxFileChars: intOr(
      repoScanObj.maxFileChars,
      "limits.repoScan.maxFileChars",
      1_000,
      10_000_000,
      DEFAULT_LIMITS.repoScan.maxFileChars,
    ),
    maxToolCallsPerFile: intOr(
      repoScanObj.maxToolCallsPerFile,
      "limits.repoScan.maxToolCallsPerFile",
      1,
      1_000,
      DEFAULT_LIMITS.repoScan.maxToolCallsPerFile,
    ),
    maxToolCallsPerGroup: intOr(
      repoScanObj.maxToolCallsPerGroup,
      "limits.repoScan.maxToolCallsPerGroup",
      1,
      1_000,
      DEFAULT_LIMITS.repoScan.maxToolCallsPerGroup,
    ),
    maxRounds: intOr(
      repoScanObj.maxRounds,
      "limits.repoScan.maxRounds",
      1,
      10,
      DEFAULT_LIMITS.repoScan.maxRounds,
    ),
    groupConcurrency: intOr(
      repoScanObj.groupConcurrency,
      "limits.repoScan.groupConcurrency",
      1,
      5,
      DEFAULT_LIMITS.repoScan.groupConcurrency,
    ),
    maxTotalTokens: intOr(
      repoScanObj.maxTotalTokens,
      "limits.repoScan.maxTotalTokens",
      0,
      1_000_000_000,
      DEFAULT_LIMITS.repoScan.maxTotalTokens,
    ),
    groupAttempts: intOr(
      repoScanObj.groupAttempts,
      "limits.repoScan.groupAttempts",
      1,
      10,
      DEFAULT_LIMITS.repoScan.groupAttempts,
    ),
    groupTimeBudgetMs: intOr(
      repoScanObj.groupTimeBudgetMs,
      "limits.repoScan.groupTimeBudgetMs",
      0,
      86_400_000,
      DEFAULT_LIMITS.repoScan.groupTimeBudgetMs,
    ),
    includeTests: boolOr(
      repoScanObj.includeTests,
      "limits.repoScan.includeTests",
      DEFAULT_LIMITS.repoScan.includeTests,
    ),
    trackedOnly: boolOr(
      repoScanObj.trackedOnly,
      "limits.repoScan.trackedOnly",
      DEFAULT_LIMITS.repoScan.trackedOnly,
    ),
    historyTips: parseHistoryTips(repoScanObj.historyTips),
    includeRegex: parseRegexList(
      repoScanObj.includeRegex,
      "limits.repoScan.includeRegex",
      DEFAULT_LIMITS.repoScan.includeRegex,
    ),
    excludeRegex: parseRegexList(
      repoScanObj.excludeRegex,
      "limits.repoScan.excludeRegex",
      DEFAULT_LIMITS.repoScan.excludeRegex,
    ),
  };

  const languageRulesObj = optionalObject(
    limits.languageRules,
    "limits.languageRules",
    warnings,
  );
  assertKnownKeys(languageRulesObj, LANGUAGE_RULES_KEYS, "limits.languageRules", warnings);
  const languageRuleProfile = languageRulesObj.profile;
  if (
    languageRuleProfile !== undefined &&
    languageRuleProfile !== "defect" &&
    languageRuleProfile !== "ocr"
  ) {
    throw new Error('limits.languageRules.profile must be "defect" or "ocr"');
  }
  const languageRules: LanguageRulesLimits = {
    mr: boolOr(
      languageRulesObj.mr,
      "limits.languageRules.mr",
      DEFAULT_LIMITS.languageRules.mr,
    ),
    repo: boolOr(
      languageRulesObj.repo,
      "limits.languageRules.repo",
      DEFAULT_LIMITS.languageRules.repo,
    ),
    profile: languageRuleProfile ?? DEFAULT_LIMITS.languageRules.profile,
  };

  return { reviewPriority, promptMode: resolvedPromptMode, loop, timeouts, retry, confidence, severity, testFiles, mrFilter, findingScope, genericReview, evidence, boundary, split, archive, micro, retrieval, thinking, coverage, repoScan, languageRules };
}

/** 历史意见失效检查配置：statuses 枚举校验（INVALIDATED 恒非法）+ 裁决开关 */
function parseHistoryTips(value: unknown): HistoryTipsLimits {
  const obj = optionalObject(value, "limits.repoScan.historyTips", []);
  assertKnownKeys(obj, HISTORY_TIPS_KEYS, "limits.repoScan.historyTips", []);
  // INVALIDATED 不在 HISTORY_TIP_STATUSES 枚举里：写入会在 enumListOr 处
  // 以 ConfigError 拒绝（「must contain only PENDING, ACCEPTED, REJECTED」）——
  // 已失效的意见恒不参与检查由枚举本身保证。
  const statuses = enumListOr(
    obj.statuses,
    "limits.repoScan.historyTips.statuses",
    HISTORY_TIP_STATUSES,
    DEFAULT_HISTORY_TIP_STATUSES,
  );
  const semanticObj = optionalObject(
    obj.semanticVerdict,
    "limits.repoScan.historyTips.semanticVerdict",
    [],
  );
  assertKnownKeys(
    semanticObj,
    HISTORY_TIPS_SEMANTIC_KEYS,
    "limits.repoScan.historyTips.semanticVerdict",
    [],
  );
  return {
    statuses,
    semanticVerdict: {
      enabled: boolOr(
        semanticObj.enabled,
        "limits.repoScan.historyTips.semanticVerdict.enabled",
        DEFAULT_LIMITS.repoScan.historyTips.semanticVerdict.enabled,
      ),
    },
  };
}

/**
 * 关思考请求体映射：`{ 模型前缀: 请求体附加字段 }`，按最长前缀匹配。
 * 值必须是裸对象，避免把数组 / 标量混进请求体；用户配置整体替换缺省映射。
 */
function extrasMapOr(
  value: unknown,
  path: string,
  fallback: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
): Readonly<Record<string, Readonly<Record<string, unknown>>>> {
  if (value === undefined) {
    return fallback;
  }
  if (!isPlainObject(value)) {
    throw new ConfigError(`${CONFIG_FILE_NAME}: ${path} must be an object`);
  }
  const out: Record<string, Record<string, unknown>> = {};
  for (const [prefix, body] of Object.entries(value)) {
    if (prefix.trim() === "") {
      throw new ConfigError(`${CONFIG_FILE_NAME}: ${path} keys must be non-empty model prefixes`);
    }
    if (!isPlainObject(body)) {
      throw new ConfigError(`${CONFIG_FILE_NAME}: ${path}.${prefix} must be an object`);
    }
    out[prefix] = body;
  }
  return out;
}

/**
 * 缺省生效值（`reviewPriority` 已应用）：
 * - MR：precision = 单轮 / 证据 drop / 补漏关；
 * - 全仓：recall = 放宽提示词 / 3 轮 / Phase 5 补扫 / 补漏开 / 更高工具预算。
 *
 * 直接用 `DEFAULT_LIMITS` 的调用方拿到的是**未应用预设的基线**；需要生效缺省
 * 请用这两个常量，或走 `loadConfig`。
 */
export const DEFAULT_MR_LIMITS: Limits = parseLimits(undefined, []);
export const DEFAULT_REPO_LIMITS: Limits = parseRepoLimits(undefined, []);

/** 枚举字符串数组：去空白、去重、逐项校验；undefined = 用缺省值 */
function enumListOr<T extends string>(
  value: unknown,
  path: string,
  allowed: readonly T[],
  fallback: readonly T[],
): readonly T[] {
  if (value === undefined || value === null) {
    return fallback;
  }
  if (!Array.isArray(value)) {
    throw new ConfigError(`${CONFIG_FILE_NAME}: ${path} must be an array`);
  }
  const out: T[] = [];
  for (const item of value) {
    if (typeof item !== "string") {
      throw new ConfigError(`${CONFIG_FILE_NAME}: ${path} must contain strings`);
    }
    const trimmed = item.trim();
    if (!(allowed as readonly string[]).includes(trimmed)) {
      throw new ConfigError(
        `${CONFIG_FILE_NAME}: ${path} must contain only ${allowed.join(", ")}`,
      );
    }
    if (!out.includes(trimmed as T)) {
      out.push(trimmed as T);
    }
  }
  return out;
}
