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
  describe,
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
import {
  VERIFICATION_REASON_CODES,
  type VerificationReasonCode,
} from "../contracts/verification.js";

/** 配置文件里 archive 大小单位：MiB（1 MiB = 1,048,576 字节）；内部一律字节 */
const MIB = 1024 * 1024;

export interface TimeoutLimits {
  readonly skillPassMs: number;
  readonly skillBashMs: number;
  readonly ruleSkillExtractMs: number;
  readonly ripgrepMs: number;
  readonly probeHealthMs: number;
  readonly probeModelMs: number;
  readonly reviewTurnMs: number;
  /**
   * 流级空闲超时（毫秒）：响应头到达后，SSE 连续这么久没有新字节
   * 即 abort 并按流失败重放；0 = 关闭（ADR-0148）。
   */
  readonly reviewTurnIdleMs: number;
  readonly oneShotMs: number;
  /** MR 整体硬截止（毫秒） */
  readonly mrHardMs: number;
  /** 收尾预留（毫秒） */
  readonly mrWrapUpMs: number;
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
}

/**
 * 置信度过滤（ADR-0052；缺省值见 ADR-0157 修订 2026-12-26）：`confidence < min` 的
 * 检视意见不进入 `reviews_eval.json` 与 `mrReviewResult.reviewTips`。
 * 选择层生效的 MR diff 主路径（`priorityExperiment=phase6-refute-ranked` 且
 * `findingSelection.enabled`）由 findingSelection 执行该门并逐条审计，enforce 下
 * 同时移出 `reviews_all.json`；其余路径只在呈现层生效，英文 findings 不受影响。
 * 取值 0–1，缺省 0（= 不过滤）；`0.5` = 过滤 Low 档，`1` = 只保留满置信。
 */
export interface ConfidenceLimits {
  readonly min: number;
}

/**
 * 中文 tips / MCP 上报的严重级过滤：`severity` 低于 min 的检视意见不进入
 * `reviews_eval.json` 与 `mrReviewResult.reviewTips`。英文 findings / stdout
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
  /** 每片最多去重文件数；5 与每文件工具保底模型对齐 */
  readonly maxFilesPerShard: number;
  /**
   * lite 阶段档的每片最多去重文件数；0 = 跟随 maxFilesPerShard。
   * 缺省 10：lite 档每片看 10 个文件，配合 `toolBudget.lite.maxCalls=80`
   * 保持每文件 floor 2 / cap 6；仅当整份 MR 判定为 lite 时生效（ADR-0146）。
   */
  readonly maxFilesPerShardLite: number;
  /** 片数上限（成本护栏）：超过直接整次跳过 */
  readonly maxShards: number;
  /** 片数告警线：超过只告警，仍继续检视 */
  readonly maxShardsWarn: number;
  /** 每片附带的「其他文件变更摘要」字符上限 */
  readonly contextSummaryChars: number;
  /**
   * 同一 review 内同时执行的分片数（F-03）。默认 1 = 保持串行旧行为；
   * 仅在多片路径生效，单遍路径恒为 1。上限 8，避免把进程级并发放大成请求风暴。
   */
  readonly concurrency: number;
  /** 单波分片的耗时预估（毫秒），用于推算停止派发时间 */
  readonly shardEstimateMs: number;
}

/** 大 MR 整次跳过门（大 diff / lite / 工具预算方案 §4） */
export interface MrSkipLimits {
  /** files > 本值即跳过；null = 关闭文件数门 */
  readonly maxFiles: number | null;
  /** changedLines > 本值即跳过；null = 关闭变更行门 */
  readonly maxChangedLines: number | null;
}

/** lite 模式（方案 §6）：off = 从不；auto = 按文件数 / 行数触发；on = 所有 MR */
export type LiteMode = "off" | "auto" | "on";

export interface LiteLimits {
  readonly mode: LiteMode;
  /** dispatchFiles > minFiles 时触发（auto 模式） */
  readonly minFiles: number;
  /** changedLines > minChangedLines 时触发；0 = 不按行数触发 */
  readonly minChangedLines: number;
  /** lite 固定 1 轮；当前只接受 1 */
  readonly maxRounds: number;
}

export type ExplorationPlanMode = "phase3" | "off";
export type LitePlanMode = "deterministic" | "oneshot" | "off";
export type FileCoverageMode = "off" | "enforce";

/** 探索计划（方案 §7 / §8.6） */
export interface ExplorationLimits {
  /** full 模式的计划来源：phase3 = Phase 3 结构化输出；off = 只做预算约束 */
  readonly planMode: ExplorationPlanMode;
  /** 每片最多计划条目 */
  readonly maxPlanItems: number;
  /** lite 模式计划来源：确定性 diff 计划 / 额外一次小请求 / 关闭 */
  readonly litePlanMode: LitePlanMode;
  /**
   * 逐文件覆盖契约：off = 保持旧行为；enforce = Phase 5 注入本遍文件清单并要求
   * `fileCoverage` 回执，缺失时追问一次并留审计。当前默认 off，先实验验证。
   */
  readonly fileCoverage: FileCoverageMode;
}

export type ToolBudgetMode = "off" | "shadow" | "enforce";

/** 工具预算 profile：total = clamp(base + perFile × files, minCalls, maxCalls) */
export interface ToolBudgetProfileLimits {
  readonly base: number;
  readonly perFile: number;
  readonly minCalls: number;
  readonly maxCalls: number;
}

export interface ToolBudgetSinglePassLimits {
  readonly maxCalls: number;
}

/** review 工具名（disabledTools 只接受这些值） */
export const REVIEW_TOOL_NAMES = [
  "review.get_diff",
  "review.get_symbol",
  "review.get_file",
  "review.find_references",
  "review.get_call_chain",
  "review.search_code",
  "review.search_rule",
  "review.search_history",
] as const;
export type ReviewToolName = (typeof REVIEW_TOOL_NAMES)[number];

/** 每文件工具保底 / 上限 / 分池（方案 §8） */
export interface ToolBudgetLimits {
  /** 每文件至少多少次文件级读取；0 = 关闭保底 */
  readonly perFileFloor: number;
  /** lite / repo 单文件上限 */
  readonly perFileCap: number;
  /** full 分片 / 单遍单文件上限 */
  readonly perFileCapFull: number;
  /** Phase 6 预留比例（0–0.5） */
  readonly phase6ReserveRatio: number;
  /** 片外 1-hop 文件读取上限 */
  readonly externalFileCap: number;
  /** 允许的最大探索半径；1 = 只做 1-hop */
  readonly maxHopDepth: 1 | 2;
  /** lite 分片的拦截模式 */
  readonly mode: ToolBudgetMode;
  /** full 分片 / 单遍的拦截模式（建议先 shadow） */
  readonly modeFull: ToolBudgetMode;
  /** repo 组的拦截模式 */
  readonly modeRepo: ToolBudgetMode;
  /** 尝试上限 = total × attemptMultiplier */
  readonly attemptMultiplier: number;
  readonly lite: ToolBudgetProfileLimits;
  readonly repo: ToolBudgetProfileLimits;
  readonly fullShard: ToolBudgetProfileLimits;
  readonly singlePass: ToolBudgetSinglePassLimits;
  /** 不允许调用的工具名 */
  readonly disabledTools: readonly ReviewToolName[];
}

export interface ArchiveLimits {
  /**
   * 两个大小字段在**配置文件里**是 MiB 整数（O-01：`maxArchiveBytes: 200` =
   * 200 MiB），解析后在本接口及下游一律是字节。缺省 200 MiB / 400 MiB。
   */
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
 * - `maxReadCharsPerRun`：一次检视内 `get_file` 结果字符总量上限；
 * - `softMaxReadsPerFile`：同一路径读取达到次数时注入软收敛提示（不拦截读取；缺省 4，0 = 关闭）；
 * - `softCheckpointSearchCalls`：每阶段 `search_code` 次数达到后注入软检查点（缺省 8，0 = 关闭）；
 * - `softCheckpointToolCalls`：每阶段工具调用总数达到后注入软检查点（缺省 24，0 = 关闭）；
 * - `softCheckpointMaxPerPhase`：每阶段最多注入几次 checkpoint（缺省 1）。
 *
 * 只影响工具执行与提示注入，不改变 findings 语义；跳过与命中都进审计。
 */
export interface RetrievalLimits {
  readonly maxReadsPerFile: number;
  readonly maxConsecutiveEmptySearches: number;
  readonly maxReadCharsPerRun: number;
  readonly softMaxReadsPerFile: number;
  readonly softCheckpointSearchCalls: number;
  readonly softCheckpointToolCalls: number;
  readonly softCheckpointMaxPerPhase: number;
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
 * - `enabled = true`（缺省，2026-12-29 保守组合）= 补漏；`false` = 不补漏，行为与 F-01a 完全一致；
 * - `maxRequests` 是每个 pass 的请求硬上限，超出标 `not-reached(repair-cap)`；
 * - `maxChars` 是单个请求的 hunk 正文字符预算（文件头与提示词另计）；
 * - `maxHunksPerRequest` 是单个请求最多携带的 hunk 数；
 * - 2026-12-30 调大上限 8/24,000 → 12/36,000：官方 flash 三轮 198 个剩余
 *   not-reached 因 `coverage repair request cap` 跳过，集中在 6 个大任务；补漏
 *   请求成本远低于主检视，先覆盖这部分确定性缺口。
 *
 * 关思考不再挂在这里：统一由 `limits.thinking` 按调用类别控制（ADR-0131）。
 */
export interface CoverageRepairLimits {
  readonly enabled: boolean;
  /** 每个 pass 的请求硬上限；null = 无上限（按未覆盖 hunk 数装箱发送） */
  readonly maxRequests: number | null;
  readonly maxChars: number;
  readonly maxHunksPerRequest: number;
  /** 实验开关：补漏独立验证器是否允许调用工具查上下文（缺省 false，成本明显上升） */
  readonly verifyWithTools: boolean;
}

export interface CandidateCompletenessLimits {
  /** 实验开关：只对已有 main candidate 的高风险 hunk 补检兄弟缺陷（缺省 false）。 */
  readonly enabled: boolean;
  /** 每 pass/shard 的初始生成请求数；一 hunk 一请求，不含 verifier/tips/HTTP retry。 */
  readonly maxRequests: number;
  /** 完整初始 user message 字符上限。 */
  readonly maxChars: number;
  /** 同 hunk 全部已有 main candidates 的数量/序列化字符上限；超限跳过，不静默省略。 */
  readonly maxExistingCandidates: number;
  readonly maxExistingCandidateChars: number;
  /** 单次补检最多接受的独立缺陷数。 */
  readonly maxIssuesPerHunk: number;
}

export interface CoverageLimits {
  readonly repair: CoverageRepairLimits;
  readonly candidateCompleteness: CandidateCompletenessLimits;
}

/**
 * 可独立控制思考的调用类别：
 * - `agent`：Agent 流式会话（主检视六阶段循环 / Phase 6 独立核验会话 / 规则 Skill 会话），
 *   缺省 `"on"`（保持锁档 thinking enabled + reasoning_effort high）；设 `"off"` 关闭思考；
 * - 其余为一次性调用类别，缺省 `"off"`（smoke 探针不在内：thinking 探针需要模型默认开思考作基线）。
 */
export const THINKING_CATEGORIES = [
  "agent",
  "coverage-repair",
  "candidate-repair",
  "reply-repair",
  "summary",
  "history-verdict",
] as const;

export type ThinkingCategory = (typeof THINKING_CATEGORIES)[number];
export type ThinkingMode = "on" | "off";

/** 主 agent 思考档位（`omit` = 不传 reasoning_effort，沿用供应商默认档位）。 */
export const THINKING_EFFORTS = [
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "omit",
] as const;
export type ThinkingEffort = (typeof THINKING_EFFORTS)[number];
export type ThinkingEffortMap = Readonly<Record<string, ThinkingEffort>>;

/**
 * 按调用类别控制思维链（ADR-0131）。
 *
 * - 一次性调用：`categories[cat] = "off"` 时，该类别命中 `off` 映射的模型前缀
 *   会携带供应商关思考字段；`"on"` = 不干预（模型默认行为）。
 * - `off` 是按模型 id 前缀（/ 分段、最长匹配）的请求体映射；请求带 extras
 *   被 400/422 拒绝时，one-shot 层会摘掉 extras 重发一次。
 * - `agent` 不走 `off` 映射：`"on"`（缺省）时保持锁档
 *   `reasoningEffort: "high"`（`thinking:{type:"enabled"}`）；`"off"` 时
 *   `reviewStreamFn` 不发送 `reasoningEffort`，由 pi-ai 按模型兼容格式序列化
 *   关闭思考（deepseek: `thinking:{type:"disabled"}`）。
 * - `effort` 按模型前缀覆盖主 agent 的思考档位（`omit` = 不传
 *   `reasoning_effort`，同时保持 `thinking:{type:"enabled"}`，沿用供应商默认）；
 *   缺省 `{ "qwen3.8-27b": "omit" }`，未命中时保持既有 `"high"` 锁档。
 *   smoke 探测到当前档位被 400/422 拒绝时自动回写命中前缀。
 * - `coverage-repair` 同时覆盖补漏生成与补漏候选验证（两者共用同一 llm）。
 */
export interface ThinkingLimits {
  readonly categories: Readonly<Record<ThinkingCategory, ThinkingMode>>;
  readonly off: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly effort: ThinkingEffortMap;
}

/**
 * 全仓扫描（A2 慢模型）专用超时：P1–P3 用 fast 档，P4–P6 用 slow 档。
 *
 * `slowFromPhase` 用 **1-based** 阶段号（P4 = 4）；运行时把 0-based 的
 * `phaseIndex` 加 1 后比较。这样配置口径与六阶段编号一致，避免使用者
 * 在配置里写 0-based 的 3。
 */
export interface RepoScanTimeoutLimits {
  /** P1–P3 响应头等待 */
  readonly reviewTurnMs: number;
  /** P1–P3 body 静默 */
  readonly reviewTurnIdleMs: number;
  /** P4–P6 响应头等待 */
  readonly slowPhaseTurnMs: number;
  /** P4–P6 body 静默 */
  readonly slowPhaseIdleMs: number;
  /** 从第几阶段开始用 slow 档（1-based；P4 = 4） */
  readonly slowFromPhase: number;
  /** REPO 一次性调用总超时 */
  readonly oneShotMs: number;
}

/** 全仓扫描（A2 慢模型）专用重试参数。 */
export interface RepoScanRetryLimits {
  /** 流重放总预算（毫秒；0 = 不限） */
  readonly streamReplayBudgetMs: number;
  /** 请求级总尝试次数（含首次） */
  readonly reviewTurnAttempts: number;
  /** 流重放尝试次数（含首次） */
  readonly streamAttempts: number;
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
  readonly maxRounds: number;
  readonly groupConcurrency: number;
  readonly maxTotalTokens: number;
  readonly groupAttempts: number;
  /** 单组墙钟预算（毫秒；0 = 不限）：超预算后不再做组级重试，直接记 failed */
  readonly groupTimeBudgetMs: number;
  /**
   * 单组硬时限（毫秒；缺省 2,400,000 = 40 分钟；0 = 不限）：按组累计（含重试），
   * 到点中止在飞 Agent 流并记 failed，不重试；其他组照常继续，job 记 partial
   * （ADR-0148）。
   */
  readonly groupMaxMs: number;
  /** REPO 专用分阶段超时（A2）；PR 不读本块 */
  readonly timeouts: RepoScanTimeoutLimits;
  /** REPO 专用重试参数（A2）；PR 不读本块 */
  readonly retry: RepoScanRetryLimits;
  /**
   * REPO 单组检索最多读取的字符数（P4 上下文上限；0 = 不限）。
   * 缺省 120,000；慢模型实验可降到 60,000 控制 P4 上下文。
   */
  readonly retrievalMaxReadChars: number;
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
export interface LanguageRulesLimits {
  readonly mr: boolean;
  readonly repo: boolean;
}

/**
 * 会话亲和开关（ST-01）：按 PR / Repo 两维独立控制 `X-Session-Id`
 * 路由会话键的发送。PR 默认关、REPO 默认开（见 DEFAULT_LIMITS 注释）。
 */
export interface SessionArtifactsLimits {
  /** 旧 OpenCode 兼容会话（`runs/opencode/`） */
  readonly opencodeCompat: boolean;
  /** 旧 opencode-trace bundle（`runs/opencode-trace/`） */
  readonly opencodeTrace: boolean;
  /** cwd 隐藏索引 `.review-pi-session.json` */
  readonly cwdIndex: boolean;
  /** 旧独立原生转录 `session-*.json`（主/子/分片） */
  readonly legacyNativeTranscripts: boolean;
}

export interface SessionAffinityLimits {
  readonly mr: boolean;
  readonly repo: boolean;
}

/**
 * 检视优先级（ADR-0155）：生成侧提示词三档。只改变模型被要求产出什么；
 * 呈现侧过滤（confidence / severity / genericReview）仍独立生效。
 *
 * - precision：检视器独占定性权，只报确定缺陷（现行行为）；
 * - balanced：存疑设计后果也报、交由作者确认；
 * - recall：放宽类型 / 来源范围（MR）或类型 + 维护性（repo）。
 */
export type ReviewPriorityMode = "precision" | "balanced" | "recall";

export interface ReviewPriorityLimits {
  readonly mr: ReviewPriorityMode;
  readonly repo: ReviewPriorityMode;
}

/**
 * 检视优先级实验杠杆。combo-type-gate（RM-02）与 salience-1a / 1b、precision-confidence
 * （RQ-01）仅实验、不产品化；Phase 6 反驳核验一族（`phase6-*`）自 ADR-0157 起为产品能力：
 * - `phase6-refute` / `phase6-refute-ranked`：precision / balanced / recall 三档都生效；
 * - `phase6-refute-ranked-precision`：只在 precision 档生效（原产品缺省，ADR-0157 修订 2026-12-26）；
 * - `precision-broad-scope`（2026-12-28 实验，仅 MR + precision）：在 `phase6-refute-ranked-precision`
 *   的基础上把 P 档范围句放宽为允许测试/文档/注释/命名/格式/可维护性/设计改进建议，
 *   并在语言规则块中启用同步 OCR 的 C++ 清单与放宽后的 MR 前言；
 * - `precision-neutral-scope`（2026-12-28 产品缺省，仅 MR + precision）：只去掉禁止与硬门槛，
 *   不在提示词中正面列举或鼓励某一类建议；同样启用同步 OCR 的 C++ 清单，并保留阶段六与选择层。
 */
export type PriorityExperiment =
  | "none"
  | "combo-type-gate"
  | "salience-1a"
  | "salience-1b"
  | "precision-confidence"
  | "phase6-refute"
  | "phase6-refute-ranked"
  | "phase6-refute-ranked-precision"
  | "precision-broad-scope"
  | "precision-neutral-scope";

export interface FindingSelectionScoringLimits {
  readonly weights: {
    readonly salience: number;
    readonly confidence: number;
    readonly severity: number;
    readonly coreCategory: number;
    readonly ruleValue: number;
  };
  readonly severity: Readonly<Record<string, number>>;
  readonly coreCategoryBonus: Readonly<Record<string, number>>;
  readonly ruleValueDefault: number;
  readonly duplicatePenalty: number;
}

export type TrustTierMode = "off" | "shadow" | "enforce";

/**
 * 呈现层「高可信分层」实验开关（RQ-25 TODO-3）：只作用于中文 tips / MCP 上报
 * （`reviews_eval.json` / `reviews_submit.json`），不改 `reviews_all.json` / stdout。
 * 缺省 `mode="off"`，不改变任何默认行为；benchmark 配置保持 `confidence.min=0`。
 *
 * 高可信（high）条件（所有已启用的门同时满足，缺省对应离线验证的 H-Standard）：
 * - `confidence >= minConfidence`；
 * - `severity ∈ severities`（空数组 = 不限制）；
 * - `category ∉ excludeCategories`；
 * - `requireVerified=true` 时必须有 Phase 6 verdict 且 pass=true；Phase 6 未启用时
 *   本开关整体不生效（fail-open）；
 * - `allowedReasonCodes` 非空且存在 verdict 时，`reasonCode ∈ allowedReasonCodes`；
 * - 有效 salience（verdict.salience ?? finding.confidence）`>= minSalience`。
 *
 * `mode="shadow"` 只写审计不改变呈现集；`mode="enforce"` 在呈现层隐藏 standard 条目。
 * 证据接地结果只记录进审计（`evidence`），不参与高可信判定。
 */
export interface TrustTierLimits {
  readonly mode: TrustTierMode;
  readonly minConfidence: number;
  readonly severities: readonly ReviewSeverity[];
  readonly excludeCategories: readonly ReviewCategory[];
  readonly requireVerified: boolean;
  readonly allowedReasonCodes: readonly VerificationReasonCode[];
  readonly minSalience: number;
}

export interface FindingSelectionLimits {
  readonly enabled: boolean;
  readonly mode: "shadow" | "enforce";
  readonly shadowSelectedArtifact: string;
  readonly maxPerPr: number | null;
  readonly minSalience: number;
  readonly minSalienceByReasonCode: Readonly<Record<string, number>>;
  readonly dropReasonCodes: readonly string[];
  readonly scoring: FindingSelectionScoringLimits;
  readonly trustTier: TrustTierLimits;
}

export interface VerificationLimits {
  readonly contextMode: "clean-pack" | "history";
  /** 阶段六驳回策略：shadow=只记录不丢弃（默认，RQ-11 证据：驳回无区分度）；enforce=硬丢。 */
  readonly rejectPolicy: "shadow" | "enforce";
  readonly contextPackMaxChars: number;
  readonly confidenceScale: string;
  readonly confidenceCalibration: string;
  readonly deepConfidenceBelow: number;
  readonly highRiskCategories: readonly string[];
  readonly highRiskRulePrefixes: readonly string[];
  readonly toolBudgetPerCandidate: number;
  readonly toolBudgetPerCandidateHighRisk: number;
  readonly toolBudgetPerShardBase: number;
  readonly toolBudgetPerShardPerDeep: number;
  readonly toolBudgetMinPerShard: number;
  readonly toolBudgetMaxPerShard: number;
  readonly toolBudgetSizeBonus: {
    readonly small: number;
    readonly medium: number;
    readonly large: number;
  };
  readonly sizeSmallMaxFiles: number;
  readonly sizeMediumMaxFiles: number;
  readonly sizeLargeChangedLines: number;
  readonly toolBudgetPerPrBase: number;
  readonly toolBudgetPerPrPerDeep: number;
  readonly toolBudgetMaxPerPr: number;
  readonly shareLookupsAcrossCandidates: boolean;
}

/** 按路径取优先级：repo 用 repo 键；diff / 缺省用 mr 键。 */
export function reviewPriorityFor(
  reviewMode: "diff" | "repo" | undefined,
  limits: ReviewPriorityLimits,
): ReviewPriorityMode {
  return reviewMode === "repo" ? limits.repo : limits.mr;
}

/**
 * Phase 6 反驳核验是否作用于当前档位（ADR-0157 修订 2026-12-26）。
 * `phase6-refute-ranked-precision` 只在 precision 档生效；`phase6-refute` /
 * `phase6-refute-ranked` 对三档都生效。repo 扫描与 skill-only 的 bypass 由调用方判断。
 */
export function phase6RefuteAppliesTo(
  experiment: PriorityExperiment,
  priority: ReviewPriorityMode,
): boolean {
  switch (experiment) {
    case "phase6-refute":
    case "phase6-refute-ranked":
      return true;
    case "phase6-refute-ranked-precision":
    case "precision-broad-scope":
    case "precision-neutral-scope":
      return priority === "precision";
    default:
      return false;
  }
}

/** 确定性全局选择层是否作用于当前档位：带排序产物的 Phase 6 变体才会产生选择审计。 */
export function findingSelectionAppliesTo(
  experiment: PriorityExperiment,
  priority: ReviewPriorityMode,
): boolean {
  return (
    experiment === "phase6-refute-ranked" ||
    ((experiment === "phase6-refute-ranked-precision" ||
      experiment === "precision-broad-scope" ||
      experiment === "precision-neutral-scope") &&
      priority === "precision")
  );
}

/**
 * 通用检视建议类抑制（MR + repo）：只作用于通用检视 findings，规则 Skill 候选不走。
 *
 * 呈现层口径：命中的 finding 仍进 `reviews_all` / stdout 全量真源，只在中文
 * tips / MCP 上报中隐藏。
 *
 * - `rules` 是「severity × category」规则列表；命中任一规则即抑制；
 * - 单条规则内 `severities` 为空 = 该规则不生效；`categories` 为空 = 不限类别；
 * - 旧字段 `severities` / `categories` 仍被识别（装载期告警），等价于一条规则；
 * - 缺省 `[]`（不抑制，ADR-0140 修订 2026-12-26）；需要隐藏某类建议时显式配置。
 */
export interface GenericReviewSuppressRule {
  readonly severities: readonly ReviewSeverity[];
  readonly categories: readonly ReviewCategory[];
}

export interface GenericReviewLimits {
  readonly suppress: {
    readonly rules: readonly GenericReviewSuppressRule[];
  };
}

export interface Limits {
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
  readonly mrSkip: MrSkipLimits;
  readonly split: SplitLimits;
  readonly lite: LiteLimits;
  readonly exploration: ExplorationLimits;
  readonly toolBudget: ToolBudgetLimits;
  readonly archive: ArchiveLimits;
  readonly micro: MicroLimits;
  readonly retrieval: RetrievalLimits;
  readonly thinking: ThinkingLimits;
  readonly coverage: CoverageLimits;
  readonly repoScan: RepoScanLimits;
  readonly languageRules: LanguageRulesLimits;
  readonly sessionAffinity: SessionAffinityLimits;
  readonly sessionArtifacts: SessionArtifactsLimits;
  readonly reviewPriority: ReviewPriorityLimits;
  /** RM-02 / ADR-0157 实验杠杆；缺省 "none"。 */
  readonly priorityExperiment: PriorityExperiment;
  readonly findingSelection: FindingSelectionLimits;
  readonly verification: VerificationLimits;
}

export const DEFAULT_LIMITS: Limits = {
  loop: { maxRounds: 3, phase5Sweep: false, stageCompression: "off" },
  timeouts: {
    skillPassMs: 3_000_000,
    skillBashMs: 120_000,
    ruleSkillExtractMs: 30_000,
    ripgrepMs: 30_000,
    probeHealthMs: 15_000,
    probeModelMs: 120_000,
    reviewTurnMs: 180_000,
    reviewTurnIdleMs: 180_000,
    oneShotMs: 300_000,
    mrHardMs: 7_200_000,
    mrWrapUpMs: 600_000,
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
  // 2026-12-29：生产降噪默认 0 → 0.55（ADR-0157 修订）；2026-12-30 调整为 0.5：
  // 官方 DeepSeek flash 全量 139 三轮增量补判显示，0.55 把大量 0.50 档有效意见滤掉
  //（平均 P 33.1 / R 30.4 / B 31.7），不过滤为 P 31.3 / R 37.1 / B 34.0，0.5 阈值为
  // P 32.1 / R 34.8 / B 33.4。与下方 genericReview 的 P3 可读性/可维护抑制叠加；
  // 评测/召回口径可显式设回 0。
  confidence: { min: 0.5 },
  severity: { min: "P3" },
  testFiles: { skip: true },
  mrFilter: {
    excludeGlobs: ["**/*.lock", "**/fixtures/**", "**/*.snap"],
    includeRegex: [],
    excludeRegex: [],
  },
  findingScope: { enabled: true, contextLines: 10 },
  // 2026-12-29：生产降噪默认抑制 P3 可读性/可维护（ADR-0140 修订），与
  // confidence.min=0.5 叠加；仅呈现层隐藏（中文 tips / MCP），reviews_all 保留全量。
  genericReview: {
    suppress: {
      rules: [{ severities: ["P3"], categories: ["可读性", "可维护"] }],
    },
  },
  evidence: { mode: "warn", minMatchChars: 30 },
  boundary: { maxFiles: 10, maxDiffLines: 2_000, maxDiffChars: 1_000_000 },
  // 2026-12-30：大 MR 跳过门放宽 50/6000 → 200/60000，避免 53 文件类 PR 被整单跳过；
  // 200/60000 已在 AACR 全量 139 与官方 flash 三轮验证。
  mrSkip: { maxFiles: 200, maxChangedLines: 60_000 },
  split: {
    enabled: true,
    maxShardChars: 120_000,
    maxFilesPerShard: 5,
    maxFilesPerShardLite: 10,
    maxShards: 15,
    maxShardsWarn: 12,
    contextSummaryChars: 8_000,
    concurrency: 4,
    shardEstimateMs: 1_500_000,
  },
  lite: { mode: "auto", minFiles: 20, minChangedLines: 0, maxRounds: 1 },
  exploration: { planMode: "phase3", maxPlanItems: 6, litePlanMode: "deterministic", fileCoverage: "off" },
  toolBudget: {
    perFileFloor: 2,
    perFileCap: 6,
    perFileCapFull: 10,
    phase6ReserveRatio: 0.2,
    externalFileCap: 2,
    maxHopDepth: 1,
    mode: "enforce",
    modeFull: "shadow",
    modeRepo: "enforce",
    attemptMultiplier: 2,
    lite: { base: 10, perFile: 8, minCalls: 20, maxCalls: 80 },
    repo: { base: 8, perFile: 8, minCalls: 16, maxCalls: 40 },
    fullShard: { base: 24, perFile: 8, minCalls: 32, maxCalls: 64 },
    singlePass: { maxCalls: 100 },
    disabledTools: ["review.search_rule", "review.search_history"],
  },
  archive: {
    // 配置面单位是 MiB（整数），内部一律字节：200 MiB / 400 MiB。
    maxArchiveBytes: 200 * MIB,
    maxEntries: 2_000,
    maxTotalUncompressed: 400 * MIB,
    maxCompressionRatio: 100,
  },
  retrieval: {
    maxReadsPerFile: 0,
    maxConsecutiveEmptySearches: 0,
    maxReadCharsPerRun: 0,
    softMaxReadsPerFile: 4,
    softCheckpointSearchCalls: 8,
    softCheckpointToolCalls: 24,
    softCheckpointMaxPerPhase: 1,
    diffOnly: false,
  },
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
      enabled: true,
      maxRequests: null,
      maxChars: 36_000,
      maxHunksPerRequest: 12,
      verifyWithTools: false,
    },
    candidateCompleteness: {
      enabled: false,
      maxRequests: 4,
      maxChars: 24_000,
      maxExistingCandidates: 8,
      maxExistingCandidateChars: 6_000,
      maxIssuesPerHunk: 3,
    },
  },
  thinking: {
    categories: {
      agent: "on",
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
    effort: {
      "qwen3.8-27b": "omit",
    },
  },
  // 5 文件/组来自全仓实跑：单组超过 5 个文件后注意力下降。
  // 80k/组 ≈ 2,270 行、120k/文件 ≈ 3,400 行（按 35.2 B/行）：
  // 80–120k 的单文件按大文件例外单独成组，不再整文件跳过。
  // 工具预算统一由 limits.toolBudget.repo 决定（base 8 / perFile 8 / min 16 / max 40）。
  repoScan: {
    groupBy: "directory",
    maxFilesPerGroup: 5,
    maxGroupChars: 80_000,
    maxGroups: 500,
    maxFiles: 2_000,
    maxFileChars: 120_000,
    maxRounds: 1,
    groupConcurrency: 5,
    maxTotalTokens: 0,
    groupAttempts: 1,
    groupTimeBudgetMs: 1_800_000,
    groupMaxMs: 3_600_000,
    // A2：P1–P3 快档；P4–P6 慢档（660s ≈ 600s 首 token + 10% 余量）。
    // 阶段号 1-based：P4 = 4。PR 路径不读本块，仍走 limits.timeouts。
    timeouts: {
      reviewTurnMs: 90_000,
      reviewTurnIdleMs: 180_000,
      slowPhaseTurnMs: 660_000,
      slowPhaseIdleMs: 660_000,
      slowFromPhase: 4,
      oneShotMs: 660_000,
    },
    retry: {
      streamReplayBudgetMs: 1_800_000,
      reviewTurnAttempts: 2,
      streamAttempts: 2,
    },
    retrievalMaxReadChars: 120_000,
    includeTests: false,
    trackedOnly: true,
    historyTips: {
      statuses: ["PENDING"],
      semanticVerdict: { enabled: true },
    },
    includeRegex: [],
    excludeRegex: ["^\\."],
  },
  languageRules: { mr: true, repo: true },
  // ST-01：PR 默认关（生产用户网关多样，拒收风险保守处理）；
  // REPO 默认开（repo-review 模型资源占用大、亲和性差，为提效而加）
  sessionAffinity: { mr: false, repo: true },
  // 统一检视会话（session-<runId>.jsonl）始终生成；以下旧 session 产物默认关闭，
  // 避免与统一文件重复。需要旧格式 / OpenCode 导入时再显式打开。
  sessionArtifacts: {
    opencodeCompat: false,
    opencodeTrace: false,
    cwdIndex: false,
    legacyNativeTranscripts: false,
  },
  // 检视优先级（ADR-0155）：MR 缺省 precision（字节冻结现行行为），
  // repo 缺省 balanced。
  reviewPriority: { mr: "precision", repo: "balanced" },
  // MR diff 主路径默认：Phase 6 核验 + 选择层（enforce），且只对 precision 档启用
  // （2026-12-26，ADR-0157 修订：阶段六在 AACR 上对 balanced 档是回退，recall 档证据不一致）。
  // 2026-12-28 默认值改为 precision-neutral-scope：在阶段六+选择层之上启用 neutral P 档范围句
  // 与同步 OCR 的中文 C++ 清单（仅 MR precision）；旧行为可显式配置 phase6-refute-ranked-precision。
  // balanced / recall 需要阶段六时显式配置 "phase6-refute-ranked"。
  // 选择层缺省只做事实硬丢、置信度门与精确去重，不按原因码或 salience 阈值丢弃。
  priorityExperiment: "precision-neutral-scope",
  findingSelection: {
    enabled: true,
    mode: "enforce",
    shadowSelectedArtifact: "reviews_shadow_selected.json",
    maxPerPr: null,
    minSalience: 0.0,
    // 缺省空：按原因码拟合的 salience 阈值在独立生成上会丢命中，零损失的取值收益不足
    // 0.2 个 Balanced 点，且没有余量（ADR-0157 修订 2026-12-26）。
    minSalienceByReasonCode: {},
    dropReasonCodes: [],
    scoring: {
      weights: {
        salience: 0.4,
        confidence: 0.2,
        severity: 0.2,
        coreCategory: 0.1,
        ruleValue: 0.1,
      },
      severity: { P0: 1.0, P1: 0.8, P2: 0.2, P3: 0.0 },
      coreCategoryBonus: {
        安全: 1.0,
        可靠性: 1.0,
        性能: 1.0,
        可测试性: 0.5,
        可移植: 0.5,
        可维护: 0.0,
        可读性: 0.0,
      },
      ruleValueDefault: 0.5,
      duplicatePenalty: 0.2,
    },
    // RQ-25 TODO-3：呈现层高可信分层实验开关，缺省关闭（不改变默认输出）。
    trustTier: {
      mode: "off",
      minConfidence: 0.6,
      severities: ["P0", "P1", "P2"],
      excludeCategories: ["可读性", "可维护"],
      requireVerified: true,
      allowedReasonCodes: ["none"],
      minSalience: 0.0,
    },
  },
  verification: {
    contextMode: "clean-pack",
    rejectPolicy: "shadow",
    contextPackMaxChars: 64_000,
    confidenceScale: "legacy",
    confidenceCalibration: "identity",
    deepConfidenceBelow: 0.75,
    highRiskCategories: ["安全", "可靠性", "性能", "可移植"],
    highRiskRulePrefixes: [],
    toolBudgetPerCandidate: 2,
    toolBudgetPerCandidateHighRisk: 3,
    toolBudgetPerShardBase: 2,
    toolBudgetPerShardPerDeep: 1.5,
    toolBudgetMinPerShard: 4,
    toolBudgetMaxPerShard: 12,
    toolBudgetSizeBonus: { small: 0, medium: 4, large: 8 },
    sizeSmallMaxFiles: 5,
    sizeMediumMaxFiles: 15,
    sizeLargeChangedLines: 500,
    toolBudgetPerPrBase: 6,
    toolBudgetPerPrPerDeep: 2,
    toolBudgetMaxPerPr: 30,
    shareLookupsAcrossCandidates: true,
  },
};


const LIMITS_KEYS = ["loop", "timeouts", "retry", "confidence", "severity", "testFiles", "mrFilter", "findingScope", "genericReview", "evidence", "boundary", "mrSkip", "split", "lite", "exploration", "toolBudget", "archive", "micro", "retrieval", "thinking", "coverage", "repoScan", "languageRules", "sessionAffinity", "sessionArtifacts", "reviewPriority", "priorityExperiment", "findingSelection", "verification"] as const;
const LOOP_KEYS = ["maxRounds", "phase5Sweep", "stageCompression"] as const;
const TIMEOUT_KEYS = [
  "skillPassMs",
  "skillBashMs",
  "ruleSkillExtractMs",
  "ripgrepMs",
  "probeHealthMs",
  "probeModelMs",
  "reviewTurnMs",
  "reviewTurnIdleMs",
  "oneShotMs",
  "mrHardMs",
  "mrWrapUpMs",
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
const GENERIC_REVIEW_SUPPRESS_KEYS = ["rules", "severities", "categories"] as const;
const GENERIC_REVIEW_RULE_KEYS = ["severities", "categories"] as const;
const BOUNDARY_KEYS = ["maxFiles", "maxDiffLines", "maxDiffChars"] as const;
const EVIDENCE_KEYS = ["mode", "minMatchChars"] as const;

const SPLIT_KEYS = ["enabled", "maxShardChars", "maxFilesPerShard", "maxFilesPerShardLite", "maxShards", "maxShardsWarn", "contextSummaryChars", "concurrency", "shardEstimateMs"] as const;
const MR_SKIP_KEYS = ["maxFiles", "maxChangedLines"] as const;
const LITE_KEYS = ["mode", "minFiles", "minChangedLines", "maxRounds"] as const;
const EXPLORATION_KEYS = ["planMode", "maxPlanItems", "litePlanMode", "fileCoverage"] as const;
const TOOL_BUDGET_KEYS = [
  "perFileFloor",
  "perFileCap",
  "perFileCapFull",
  "phase6ReserveRatio",
  "externalFileCap",
  "maxHopDepth",
  "mode",
  "modeFull",
  "modeRepo",
  "attemptMultiplier",
  "lite",
  "repo",
  "fullShard",
  "singlePass",
  "disabledTools",
] as const;
const TOOL_BUDGET_PROFILE_KEYS = ["base", "perFile", "minCalls", "maxCalls"] as const;
const TOOL_BUDGET_SINGLE_PASS_KEYS = ["maxCalls"] as const;
const ARCHIVE_KEYS = ["maxArchiveBytes", "maxEntries", "maxTotalUncompressed", "maxCompressionRatio"] as const;
const RETRIEVAL_KEYS = [
  "maxReadsPerFile",
  "maxConsecutiveEmptySearches",
  "maxReadCharsPerRun",
  "softMaxReadsPerFile",
  "softCheckpointSearchCalls",
  "softCheckpointToolCalls",
  "softCheckpointMaxPerPhase",
  "diffOnly",
] as const;
const MICRO_KEYS = [
  "skillBashOutputChars",
  "queryEchoChars",
  "callChainHops",
  "toolNameChars",
  "argumentsSummaryChars",
  "progressDetailChars",
] as const;
const COVERAGE_KEYS = ["repair", "candidateCompleteness"] as const;
const COVERAGE_REPAIR_KEYS = [
  "enabled",
  "maxRequests",
  "maxChars",
  "maxHunksPerRequest",
  "verifyWithTools",
  // 兼容旧配置：读取时作为 limits.thinking.off 的回退，新配置不再写在这里。
  "thinkingOff",
] as const;
const CANDIDATE_COMPLETENESS_KEYS = [
  "enabled",
  "maxRequests",
  "maxChars",
  "maxExistingCandidates",
  "maxExistingCandidateChars",
  "maxIssuesPerHunk",
] as const;
const THINKING_KEYS = ["categories", "off", "effort"] as const;
const REPO_SCAN_KEYS = [
  "groupBy",
  "maxFilesPerGroup",
  "maxGroupChars",
  "maxGroups",
  "maxFiles",
  "maxFileChars",
  "maxRounds",
  "groupConcurrency",
  "maxTotalTokens",
  "groupAttempts",
  "groupTimeBudgetMs",
  "groupMaxMs",
  "timeouts",
  "retry",
  "retrievalMaxReadChars",
  "includeTests",
  "trackedOnly",
  "historyTips",
  "includeRegex",
  "excludeRegex",
] as const;
const REPO_SCAN_TIMEOUT_KEYS = [
  "reviewTurnMs",
  "reviewTurnIdleMs",
  "slowPhaseTurnMs",
  "slowPhaseIdleMs",
  "slowFromPhase",
  "oneShotMs",
] as const;
const REPO_SCAN_RETRY_KEYS = [
  "streamReplayBudgetMs",
  "reviewTurnAttempts",
  "streamAttempts",
] as const;
const HISTORY_TIPS_KEYS = ["statuses", "semanticVerdict"] as const;
const HISTORY_TIPS_SEMANTIC_KEYS = ["enabled"] as const;
const LANGUAGE_RULES_KEYS = ["mr", "repo"] as const;
const SESSION_AFFINITY_KEYS = ["mr", "repo"] as const;
const SESSION_ARTIFACTS_KEYS = ["opencodeCompat", "opencodeTrace", "cwdIndex", "legacyNativeTranscripts"] as const;
const REVIEW_PRIORITY_KEYS = ["mr", "repo"] as const;
const FINDING_SELECTION_KEYS = [
  "enabled",
  "mode",
  "shadowSelectedArtifact",
  "maxPerPr",
  "minSalience",
  "minSalienceByReasonCode",
  "dropReasonCodes",
  "scoring",
  "trustTier",
] as const;
const TRUST_TIER_KEYS = [
  "mode",
  "minConfidence",
  "severities",
  "excludeCategories",
  "requireVerified",
  "allowedReasonCodes",
  "minSalience",
] as const;
const FINDING_SELECTION_SCORING_KEYS = [
  "weights",
  "severity",
  "coreCategoryBonus",
  "ruleValueDefault",
  "duplicatePenalty",
] as const;
const FINDING_SELECTION_WEIGHT_KEYS = [
  "salience",
  "confidence",
  "severity",
  "coreCategory",
  "ruleValue",
] as const;
const VERIFICATION_KEYS = [
  "contextMode",
  "rejectPolicy",
  "contextPackMaxChars",
  "confidenceScale",
  "confidenceCalibration",
  "deepConfidenceBelow",
  "highRiskCategories",
  "highRiskRulePrefixes",
  "toolBudgetPerCandidate",
  "toolBudgetPerCandidateHighRisk",
  "toolBudgetPerShardBase",
  "toolBudgetPerShardPerDeep",
  "toolBudgetMinPerShard",
  "toolBudgetMaxPerShard",
  "toolBudgetSizeBonus",
  "sizeSmallMaxFiles",
  "sizeMediumMaxFiles",
  "sizeLargeChangedLines",
  "toolBudgetPerPrBase",
  "toolBudgetPerPrPerDeep",
  "toolBudgetMaxPerPr",
  "shareLookupsAcrossCandidates",
] as const;
const VERIFICATION_SIZE_BONUS_KEYS = ["small", "medium", "large"] as const;


export function parseLimits(raw: unknown, warnings: string[]): Limits {
  if (raw === undefined) {
    return DEFAULT_LIMITS;
  }
  const limits = asObject(raw, "limits", warnings);
  assertKnownKeys(limits, LIMITS_KEYS, "limits", warnings);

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
  const loop: LoopLimits = {
    maxRounds: intOr(loopObj.maxRounds, "limits.loop.maxRounds", 1, 20, DEFAULT_LIMITS.loop.maxRounds),
    phase5Sweep: boolOr(
      loopObj.phase5Sweep,
      "limits.loop.phase5Sweep",
      DEFAULT_LIMITS.loop.phase5Sweep,
    ),
    stageCompression: stageCompression ?? DEFAULT_LIMITS.loop.stageCompression,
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
    reviewTurnIdleMs: intOr(
      timeoutsObj.reviewTurnIdleMs,
      "limits.timeouts.reviewTurnIdleMs",
      0,
      3_600_000,
      DEFAULT_LIMITS.timeouts.reviewTurnIdleMs,
    ),
    oneShotMs: intOr(timeoutsObj.oneShotMs, "limits.timeouts.oneShotMs", 1_000, 3_600_000, DEFAULT_LIMITS.timeouts.oneShotMs),
    mrHardMs: intOr(timeoutsObj.mrHardMs, "limits.timeouts.mrHardMs", 1_000, 86_400_000, DEFAULT_LIMITS.timeouts.mrHardMs),
    mrWrapUpMs: intOr(timeoutsObj.mrWrapUpMs, "limits.timeouts.mrWrapUpMs", 1_000, 3_600_000, DEFAULT_LIMITS.timeouts.mrWrapUpMs),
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
  const rawRules = genericSuppressObj.rules;
  const legacySeverities = genericSuppressObj.severities;
  const legacyCategories = genericSuppressObj.categories;
  let genericRules: readonly GenericReviewSuppressRule[];
  if (rawRules !== undefined) {
    if (legacySeverities !== undefined || legacyCategories !== undefined) {
      warnings.push(
        "PiAgent.jsonc: limits.genericReview.suppress.severities/categories 已废弃并被 rules 覆盖",
      );
    }
    if (!Array.isArray(rawRules)) {
      throw new ConfigError(
        `${CONFIG_FILE_NAME}: limits.genericReview.suppress.rules must be an array`,
      );
    }
    genericRules = rawRules.map((raw, index) => {
      const path = `limits.genericReview.suppress.rules[${String(index)}]`;
      const obj = asObject(raw, path, warnings);
      assertKnownKeys(obj, GENERIC_REVIEW_RULE_KEYS, path, warnings);
      return {
        severities: enumListOr(obj.severities, `${path}.severities`, REVIEW_SEVERITIES, []),
        categories: enumListOr(obj.categories, `${path}.categories`, REVIEW_CATEGORIES, []),
      };
    });
  } else if (legacySeverities !== undefined || legacyCategories !== undefined) {
    warnings.push(
      "PiAgent.jsonc: limits.genericReview.suppress.severities/categories 已废弃，请改用 rules",
    );
    genericRules = [
      {
        severities: enumListOr(
          legacySeverities,
          "limits.genericReview.suppress.severities",
          REVIEW_SEVERITIES,
          [],
        ),
        categories: enumListOr(
          legacyCategories,
          "limits.genericReview.suppress.categories",
          REVIEW_CATEGORIES,
          [],
        ),
      },
    ];
  } else {
    genericRules = DEFAULT_LIMITS.genericReview.suppress.rules;
  }
  const genericReview: GenericReviewLimits = {
    suppress: { rules: genericRules },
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

  const mrSkipObj = optionalObject(limits.mrSkip, "limits.mrSkip", warnings);
  assertKnownKeys(mrSkipObj, MR_SKIP_KEYS, "limits.mrSkip", warnings);
  const mrSkip: MrSkipLimits = {
    maxFiles:
      mrSkipObj.maxFiles === null
        ? null
        : (optionalInt(mrSkipObj.maxFiles, "limits.mrSkip.maxFiles", {
            min: 1,
            max: 100_000,
            nullable: true,
          }) ?? DEFAULT_LIMITS.mrSkip.maxFiles),
    maxChangedLines:
      mrSkipObj.maxChangedLines === null
        ? null
        : (optionalInt(mrSkipObj.maxChangedLines, "limits.mrSkip.maxChangedLines", {
            min: 1,
            max: 1_000_000,
            nullable: true,
          }) ?? DEFAULT_LIMITS.mrSkip.maxChangedLines),
  };

  const splitObj = optionalObject(limits.split, "limits.split", warnings);
  assertKnownKeys(splitObj, SPLIT_KEYS, "limits.split", warnings);
  const maxShards = intOr(
    splitObj.maxShards,
    "limits.split.maxShards",
    1,
    64,
    DEFAULT_LIMITS.split.maxShards,
  );
  const maxShardsWarnFallback = Math.min(DEFAULT_LIMITS.split.maxShardsWarn, maxShards);
  const split: SplitLimits = {
    enabled: boolOr(splitObj.enabled, "limits.split.enabled", DEFAULT_LIMITS.split.enabled),
    maxShardChars: intOr(
      splitObj.maxShardChars,
      "limits.split.maxShardChars",
      10_000,
      100_000_000,
      DEFAULT_LIMITS.split.maxShardChars,
    ),
    maxFilesPerShard: intOr(
      splitObj.maxFilesPerShard,
      "limits.split.maxFilesPerShard",
      1,
      1_000,
      DEFAULT_LIMITS.split.maxFilesPerShard,
    ),
    maxFilesPerShardLite: intOr(
      splitObj.maxFilesPerShardLite,
      "limits.split.maxFilesPerShardLite",
      0,
      1_000,
      DEFAULT_LIMITS.split.maxFilesPerShardLite,
    ),
    maxShards,
    maxShardsWarn: intOr(
      splitObj.maxShardsWarn,
      "limits.split.maxShardsWarn",
      1,
      maxShards,
      maxShardsWarnFallback,
    ),
    contextSummaryChars: intOr(
      splitObj.contextSummaryChars,
      "limits.split.contextSummaryChars",
      1_000,
      64_000,
      DEFAULT_LIMITS.split.contextSummaryChars,
    ),
    concurrency: intOr(
      splitObj.concurrency,
      "limits.split.concurrency",
      1,
      8,
      DEFAULT_LIMITS.split.concurrency,
    ),
    shardEstimateMs: intOr(
      splitObj.shardEstimateMs,
      "limits.split.shardEstimateMs",
      1_000,
      3_600_000,
      DEFAULT_LIMITS.split.shardEstimateMs,
    ),
  };

  const liteObj = optionalObject(limits.lite, "limits.lite", warnings);
  assertKnownKeys(liteObj, LITE_KEYS, "limits.lite", warnings);
  const liteMode = liteObj.mode;
  if (liteMode !== undefined && liteMode !== "off" && liteMode !== "auto" && liteMode !== "on") {
    throw new ConfigError(`${CONFIG_FILE_NAME}: limits.lite.mode must be "off", "auto" or "on"`);
  }
  if (liteObj.maxRounds !== undefined && liteObj.maxRounds !== 1) {
    throw new ConfigError(`${CONFIG_FILE_NAME}: limits.lite.maxRounds must be 1 (fixed for lite)`);
  }
  const lite: LiteLimits = {
    mode: (liteMode as LiteMode | undefined) ?? DEFAULT_LIMITS.lite.mode,
    minFiles: intOr(liteObj.minFiles, "limits.lite.minFiles", 1, 100_000, DEFAULT_LIMITS.lite.minFiles),
    minChangedLines: intOr(
      liteObj.minChangedLines,
      "limits.lite.minChangedLines",
      0,
      1_000_000,
      DEFAULT_LIMITS.lite.minChangedLines,
    ),
    maxRounds: 1,
  };

  const explorationObj = optionalObject(limits.exploration, "limits.exploration", warnings);
  assertKnownKeys(explorationObj, EXPLORATION_KEYS, "limits.exploration", warnings);
  const planMode = explorationObj.planMode;
  if (planMode !== undefined && planMode !== "phase3" && planMode !== "off") {
    throw new ConfigError(`${CONFIG_FILE_NAME}: limits.exploration.planMode must be "phase3" or "off"`);
  }
  const litePlanMode = explorationObj.litePlanMode;
  if (
    litePlanMode !== undefined &&
    litePlanMode !== "deterministic" &&
    litePlanMode !== "oneshot" &&
    litePlanMode !== "off"
  ) {
    throw new ConfigError(
      `${CONFIG_FILE_NAME}: limits.exploration.litePlanMode must be "deterministic", "oneshot" or "off"`,
    );
  }
  const fileCoverage = explorationObj.fileCoverage;
  if (fileCoverage !== undefined && fileCoverage !== "off" && fileCoverage !== "enforce") {
    throw new ConfigError(
      `${CONFIG_FILE_NAME}: limits.exploration.fileCoverage must be "off" or "enforce"`,
    );
  }
  const exploration: ExplorationLimits = {
    planMode: (planMode as ExplorationPlanMode | undefined) ?? DEFAULT_LIMITS.exploration.planMode,
    maxPlanItems: intOr(
      explorationObj.maxPlanItems,
      "limits.exploration.maxPlanItems",
      1,
      50,
      DEFAULT_LIMITS.exploration.maxPlanItems,
    ),
    litePlanMode:
      (litePlanMode as LitePlanMode | undefined) ?? DEFAULT_LIMITS.exploration.litePlanMode,
    fileCoverage:
      (fileCoverage as FileCoverageMode | undefined) ?? DEFAULT_LIMITS.exploration.fileCoverage,
  };

  const toolBudgetObj = optionalObject(limits.toolBudget, "limits.toolBudget", warnings);
  assertKnownKeys(toolBudgetObj, TOOL_BUDGET_KEYS, "limits.toolBudget", warnings);
  const toolBudget = parseToolBudget(toolBudgetObj, warnings);

  const archiveObj = optionalObject(limits.archive, "limits.archive", warnings);
  assertKnownKeys(archiveObj, ARCHIVE_KEYS, "limits.archive", warnings);
  const archive: ArchiveLimits = {
    // 两个大小键的配置单位是 MiB；范围收紧到 M 量级，旧字节值（如 8388608）
    // 会越界 fail fast，避免被静默当成 8,388,608 MiB。
    maxArchiveBytes: mibOr(
      archiveObj.maxArchiveBytes,
      "limits.archive.maxArchiveBytes",
      1,
      4_096,
      200,
    ),
    maxEntries: intOr(archiveObj.maxEntries, "limits.archive.maxEntries", 1, 100_000, DEFAULT_LIMITS.archive.maxEntries),
    maxTotalUncompressed: mibOr(
      archiveObj.maxTotalUncompressed,
      "limits.archive.maxTotalUncompressed",
      1,
      65_536,
      400,
    ),
    maxCompressionRatio: intOr(archiveObj.maxCompressionRatio, "limits.archive.maxCompressionRatio", 1, 10_000, DEFAULT_LIMITS.archive.maxCompressionRatio),
  };

  const retrievalObj = optionalObject(limits.retrieval, "limits.retrieval", warnings);
  assertKnownKeys(retrievalObj, RETRIEVAL_KEYS, "limits.retrieval", warnings);
  const retrieval: RetrievalLimits = {
    maxReadsPerFile: intOr(retrievalObj.maxReadsPerFile, "limits.retrieval.maxReadsPerFile", 0, 100, DEFAULT_LIMITS.retrieval.maxReadsPerFile),
    maxConsecutiveEmptySearches: intOr(retrievalObj.maxConsecutiveEmptySearches, "limits.retrieval.maxConsecutiveEmptySearches", 0, 100, DEFAULT_LIMITS.retrieval.maxConsecutiveEmptySearches),
    maxReadCharsPerRun: intOr(retrievalObj.maxReadCharsPerRun, "limits.retrieval.maxReadCharsPerRun", 0, 100_000_000, DEFAULT_LIMITS.retrieval.maxReadCharsPerRun),
    softMaxReadsPerFile: intOr(retrievalObj.softMaxReadsPerFile, "limits.retrieval.softMaxReadsPerFile", 0, 100, DEFAULT_LIMITS.retrieval.softMaxReadsPerFile),
    softCheckpointSearchCalls: intOr(retrievalObj.softCheckpointSearchCalls, "limits.retrieval.softCheckpointSearchCalls", 0, 1000, DEFAULT_LIMITS.retrieval.softCheckpointSearchCalls),
    softCheckpointToolCalls: intOr(retrievalObj.softCheckpointToolCalls, "limits.retrieval.softCheckpointToolCalls", 0, 1000, DEFAULT_LIMITS.retrieval.softCheckpointToolCalls),
    softCheckpointMaxPerPhase: intOr(retrievalObj.softCheckpointMaxPerPhase, "limits.retrieval.softCheckpointMaxPerPhase", 1, 10, DEFAULT_LIMITS.retrieval.softCheckpointMaxPerPhase),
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
  const completenessObj = optionalObject(
    coverageObj.candidateCompleteness,
    "limits.coverage.candidateCompleteness",
    warnings,
  );
  assertKnownKeys(
    completenessObj,
    CANDIDATE_COMPLETENESS_KEYS,
    "limits.coverage.candidateCompleteness",
    warnings,
  );
  const coverage: CoverageLimits = {
    repair: {
      enabled: boolOr(
        repairObj.enabled,
        "limits.coverage.repair.enabled",
        DEFAULT_LIMITS.coverage.repair.enabled,
      ),
      maxRequests:
        repairObj.maxRequests === null
          ? null
          : intOr(
              repairObj.maxRequests,
              "limits.coverage.repair.maxRequests",
              0,
              64,
              DEFAULT_LIMITS.coverage.repair.maxRequests ?? 12,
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
      verifyWithTools: boolOr(
        repairObj.verifyWithTools,
        "limits.coverage.repair.verifyWithTools",
        DEFAULT_LIMITS.coverage.repair.verifyWithTools,
      ),
    },
    candidateCompleteness: {
      enabled: boolOr(
        completenessObj.enabled,
        "limits.coverage.candidateCompleteness.enabled",
        DEFAULT_LIMITS.coverage.candidateCompleteness.enabled,
      ),
      maxRequests: intOr(
        completenessObj.maxRequests,
        "limits.coverage.candidateCompleteness.maxRequests",
        0,
        64,
        DEFAULT_LIMITS.coverage.candidateCompleteness.maxRequests,
      ),
      maxChars: intOr(
        completenessObj.maxChars,
        "limits.coverage.candidateCompleteness.maxChars",
        1_000,
        500_000,
        DEFAULT_LIMITS.coverage.candidateCompleteness.maxChars,
      ),
      maxExistingCandidates: intOr(
        completenessObj.maxExistingCandidates,
        "limits.coverage.candidateCompleteness.maxExistingCandidates",
        1,
        50,
        DEFAULT_LIMITS.coverage.candidateCompleteness.maxExistingCandidates,
      ),
      maxExistingCandidateChars: intOr(
        completenessObj.maxExistingCandidateChars,
        "limits.coverage.candidateCompleteness.maxExistingCandidateChars",
        200,
        100_000,
        DEFAULT_LIMITS.coverage.candidateCompleteness.maxExistingCandidateChars,
      ),
      maxIssuesPerHunk: intOr(
        completenessObj.maxIssuesPerHunk,
        "limits.coverage.candidateCompleteness.maxIssuesPerHunk",
        1,
        8,
        DEFAULT_LIMITS.coverage.candidateCompleteness.maxIssuesPerHunk,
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
  const thinkingEffort = effortMapOr(
    thinkingObj.effort,
    "limits.thinking.effort",
    DEFAULT_LIMITS.thinking.effort,
  );
  const thinking: ThinkingLimits = { categories, off: thinkingOff, effort: thinkingEffort };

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
  const repoTimeoutsObj = optionalObject(
    repoScanObj.timeouts,
    "limits.repoScan.timeouts",
    warnings,
  );
  assertKnownKeys(repoTimeoutsObj, REPO_SCAN_TIMEOUT_KEYS, "limits.repoScan.timeouts", warnings);
  const repoRetryObj = optionalObject(
    repoScanObj.retry,
    "limits.repoScan.retry",
    warnings,
  );
  assertKnownKeys(repoRetryObj, REPO_SCAN_RETRY_KEYS, "limits.repoScan.retry", warnings);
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
      16,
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
    groupMaxMs: intOr(
      repoScanObj.groupMaxMs,
      "limits.repoScan.groupMaxMs",
      0,
      86_400_000,
      DEFAULT_LIMITS.repoScan.groupMaxMs,
    ),
    timeouts: {
      reviewTurnMs: intOr(
        repoTimeoutsObj.reviewTurnMs,
        "limits.repoScan.timeouts.reviewTurnMs",
        1_000,
        3_600_000,
        DEFAULT_LIMITS.repoScan.timeouts.reviewTurnMs,
      ),
      reviewTurnIdleMs: intOr(
        repoTimeoutsObj.reviewTurnIdleMs,
        "limits.repoScan.timeouts.reviewTurnIdleMs",
        1_000,
        3_600_000,
        DEFAULT_LIMITS.repoScan.timeouts.reviewTurnIdleMs,
      ),
      slowPhaseTurnMs: intOr(
        repoTimeoutsObj.slowPhaseTurnMs,
        "limits.repoScan.timeouts.slowPhaseTurnMs",
        1_000,
        3_600_000,
        DEFAULT_LIMITS.repoScan.timeouts.slowPhaseTurnMs,
      ),
      slowPhaseIdleMs: intOr(
        repoTimeoutsObj.slowPhaseIdleMs,
        "limits.repoScan.timeouts.slowPhaseIdleMs",
        1_000,
        3_600_000,
        DEFAULT_LIMITS.repoScan.timeouts.slowPhaseIdleMs,
      ),
      slowFromPhase: intOr(
        repoTimeoutsObj.slowFromPhase,
        "limits.repoScan.timeouts.slowFromPhase",
        1,
        6,
        DEFAULT_LIMITS.repoScan.timeouts.slowFromPhase,
      ),
      oneShotMs: intOr(
        repoTimeoutsObj.oneShotMs,
        "limits.repoScan.timeouts.oneShotMs",
        1_000,
        3_600_000,
        DEFAULT_LIMITS.repoScan.timeouts.oneShotMs,
      ),
    },
    retry: {
      streamReplayBudgetMs: intOr(
        repoRetryObj.streamReplayBudgetMs,
        "limits.repoScan.retry.streamReplayBudgetMs",
        0,
        3_600_000,
        DEFAULT_LIMITS.repoScan.retry.streamReplayBudgetMs,
      ),
      reviewTurnAttempts: intOr(
        repoRetryObj.reviewTurnAttempts,
        "limits.repoScan.retry.reviewTurnAttempts",
        1,
        10,
        DEFAULT_LIMITS.repoScan.retry.reviewTurnAttempts,
      ),
      streamAttempts: intOr(
        repoRetryObj.streamAttempts,
        "limits.repoScan.retry.streamAttempts",
        1,
        100,
        DEFAULT_LIMITS.repoScan.retry.streamAttempts,
      ),
    },
    retrievalMaxReadChars: intOr(
      repoScanObj.retrievalMaxReadChars,
      "limits.repoScan.retrievalMaxReadChars",
      0,
      10_000_000,
      DEFAULT_LIMITS.repoScan.retrievalMaxReadChars,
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
  };

  const sessionAffinityObj = optionalObject(
    limits.sessionAffinity,
    "limits.sessionAffinity",
    warnings,
  );
  assertKnownKeys(sessionAffinityObj, SESSION_AFFINITY_KEYS, "limits.sessionAffinity", warnings);
  const sessionAffinity: SessionAffinityLimits = {
    mr: boolOr(
      sessionAffinityObj.mr,
      "limits.sessionAffinity.mr",
      DEFAULT_LIMITS.sessionAffinity.mr,
    ),
    repo: boolOr(
      sessionAffinityObj.repo,
      "limits.sessionAffinity.repo",
      DEFAULT_LIMITS.sessionAffinity.repo,
    ),
  };

  const sessionArtifactsObj = optionalObject(
    limits.sessionArtifacts,
    "limits.sessionArtifacts",
    warnings,
  );
  assertKnownKeys(sessionArtifactsObj, SESSION_ARTIFACTS_KEYS, "limits.sessionArtifacts", warnings);
  const sessionArtifacts: SessionArtifactsLimits = {
    opencodeCompat: boolOr(
      sessionArtifactsObj.opencodeCompat,
      "limits.sessionArtifacts.opencodeCompat",
      DEFAULT_LIMITS.sessionArtifacts.opencodeCompat,
    ),
    opencodeTrace: boolOr(
      sessionArtifactsObj.opencodeTrace,
      "limits.sessionArtifacts.opencodeTrace",
      DEFAULT_LIMITS.sessionArtifacts.opencodeTrace,
    ),
    cwdIndex: boolOr(
      sessionArtifactsObj.cwdIndex,
      "limits.sessionArtifacts.cwdIndex",
      DEFAULT_LIMITS.sessionArtifacts.cwdIndex,
    ),
    legacyNativeTranscripts: boolOr(
      sessionArtifactsObj.legacyNativeTranscripts,
      "limits.sessionArtifacts.legacyNativeTranscripts",
      DEFAULT_LIMITS.sessionArtifacts.legacyNativeTranscripts,
    ),
  };

  const reviewPriorityObj = optionalObject(
    limits.reviewPriority,
    "limits.reviewPriority",
    warnings,
  );
  assertKnownKeys(reviewPriorityObj, REVIEW_PRIORITY_KEYS, "limits.reviewPriority", warnings);
  const reviewPriorityMode = (
    value: unknown,
    path: string,
    fallback: ReviewPriorityMode,
  ): ReviewPriorityMode => {
    if (value === undefined) {
      return fallback;
    }
    if (value === "precision" || value === "balanced" || value === "recall") {
      return value;
    }
    throw new ConfigError(
      `${CONFIG_FILE_NAME}: ${path} must be "precision", "balanced" or "recall" (got ${describe(value)})`,
    );
  };
  const reviewPriority: ReviewPriorityLimits = {
    mr: reviewPriorityMode(
      reviewPriorityObj.mr,
      "limits.reviewPriority.mr",
      DEFAULT_LIMITS.reviewPriority.mr,
    ),
    repo: reviewPriorityMode(
      reviewPriorityObj.repo,
      "limits.reviewPriority.repo",
      DEFAULT_LIMITS.reviewPriority.repo,
    ),
  };

  // 实验杠杆：不进模板/示例；只接受显式实验值。
  const priorityExperimentRaw = limits.priorityExperiment;
  if (
    priorityExperimentRaw !== undefined &&
    priorityExperimentRaw !== "none" &&
    priorityExperimentRaw !== "combo-type-gate" &&
    priorityExperimentRaw !== "salience-1a" &&
    priorityExperimentRaw !== "salience-1b" &&
    priorityExperimentRaw !== "precision-confidence" &&
    priorityExperimentRaw !== "phase6-refute" &&
    priorityExperimentRaw !== "phase6-refute-ranked" &&
    priorityExperimentRaw !== "phase6-refute-ranked-precision" &&
    priorityExperimentRaw !== "precision-broad-scope" &&
    priorityExperimentRaw !== "precision-neutral-scope"
  ) {
    throw new ConfigError(
      `${CONFIG_FILE_NAME}: limits.priorityExperiment must be "none", "combo-type-gate", "salience-1a", "salience-1b", "precision-confidence", "phase6-refute", "phase6-refute-ranked", "phase6-refute-ranked-precision", "precision-broad-scope" or "precision-neutral-scope" (got ${describe(priorityExperimentRaw)})`,
    );
  }
  const priorityExperiment: PriorityExperiment =
    priorityExperimentRaw === undefined
      ? DEFAULT_LIMITS.priorityExperiment
      : priorityExperimentRaw;

  const findingSelectionObj = optionalObject(
    limits.findingSelection,
    "limits.findingSelection",
    warnings,
  );
  assertKnownKeys(findingSelectionObj, FINDING_SELECTION_KEYS, "limits.findingSelection", warnings);
  const selectionModeRaw = findingSelectionObj.mode;
  if (selectionModeRaw !== undefined && selectionModeRaw !== "shadow" && selectionModeRaw !== "enforce") {
    throw new ConfigError(
      `${CONFIG_FILE_NAME}: limits.findingSelection.mode must be "shadow" or "enforce"`,
    );
  }
  const maxPerPrRaw = findingSelectionObj.maxPerPr;
  const maxPerPr =
    maxPerPrRaw === undefined
      ? DEFAULT_LIMITS.findingSelection.maxPerPr
      : maxPerPrRaw === null
        ? null
        : intOr(maxPerPrRaw, "limits.findingSelection.maxPerPr", 1, 10_000, 0);
  const dropReasonCodesRaw = findingSelectionObj.dropReasonCodes;
  if (dropReasonCodesRaw !== undefined && !Array.isArray(dropReasonCodesRaw)) {
    throw new ConfigError(`${CONFIG_FILE_NAME}: limits.findingSelection.dropReasonCodes must be an array`);
  }
  const dropReasonCodes =
    dropReasonCodesRaw === undefined
      ? DEFAULT_LIMITS.findingSelection.dropReasonCodes
      : (dropReasonCodesRaw as unknown[]).map(String);
  const minSalienceByReasonCodeObj = optionalObject(
    findingSelectionObj.minSalienceByReasonCode,
    "limits.findingSelection.minSalienceByReasonCode",
    warnings,
  );
  const minSalienceByReasonCode: Record<string, number> = {
    ...DEFAULT_LIMITS.findingSelection.minSalienceByReasonCode,
  };
  for (const [reasonCode, rawThreshold] of Object.entries(minSalienceByReasonCodeObj)) {
    if (!(VERIFICATION_REASON_CODES as readonly string[]).includes(reasonCode)) {
      throw new ConfigError(
        `${CONFIG_FILE_NAME}: limits.findingSelection.minSalienceByReasonCode.${reasonCode} ` +
          `must be one of ${VERIFICATION_REASON_CODES.join(", ")}`,
      );
    }
    minSalienceByReasonCode[reasonCode] = numberOr(
      rawThreshold,
      `limits.findingSelection.minSalienceByReasonCode.${reasonCode}`,
      0,
      1,
      0,
    );
  }
  const scoringObj = optionalObject(
    findingSelectionObj.scoring,
    "limits.findingSelection.scoring",
    warnings,
  );
  assertKnownKeys(
    scoringObj,
    FINDING_SELECTION_SCORING_KEYS,
    "limits.findingSelection.scoring",
    warnings,
  );
  const weightsObj = optionalObject(
    scoringObj.weights,
    "limits.findingSelection.scoring.weights",
    warnings,
  );
  assertKnownKeys(
    weightsObj,
    FINDING_SELECTION_WEIGHT_KEYS,
    "limits.findingSelection.scoring.weights",
    warnings,
  );
  const defaultWeights = DEFAULT_LIMITS.findingSelection.scoring.weights;
  const weights: FindingSelectionScoringLimits["weights"] = {
    salience: numberOr(weightsObj.salience, "limits.findingSelection.scoring.weights.salience", 0, 1, defaultWeights.salience),
    confidence: numberOr(weightsObj.confidence, "limits.findingSelection.scoring.weights.confidence", 0, 1, defaultWeights.confidence),
    severity: numberOr(weightsObj.severity, "limits.findingSelection.scoring.weights.severity", 0, 1, defaultWeights.severity),
    coreCategory: numberOr(weightsObj.coreCategory, "limits.findingSelection.scoring.weights.coreCategory", 0, 1, defaultWeights.coreCategory),
    ruleValue: numberOr(weightsObj.ruleValue, "limits.findingSelection.scoring.weights.ruleValue", 0, 1, defaultWeights.ruleValue),
  };
  const trustTierObj = optionalObject(
    findingSelectionObj.trustTier,
    "limits.findingSelection.trustTier",
    warnings,
  );
  assertKnownKeys(
    trustTierObj,
    TRUST_TIER_KEYS,
    "limits.findingSelection.trustTier",
    warnings,
  );
  const trustTierModeRaw = trustTierObj.mode;
  if (
    trustTierModeRaw !== undefined &&
    trustTierModeRaw !== "off" &&
    trustTierModeRaw !== "shadow" &&
    trustTierModeRaw !== "enforce"
  ) {
    throw new ConfigError(
      `${CONFIG_FILE_NAME}: limits.findingSelection.trustTier.mode must be "off", "shadow" or "enforce"`,
    );
  }
  const trustTierDefaults = DEFAULT_LIMITS.findingSelection.trustTier;
  const trustTier: TrustTierLimits = {
    mode: (trustTierModeRaw as TrustTierMode | undefined) ?? trustTierDefaults.mode,
    minConfidence: numberOr(
      trustTierObj.minConfidence,
      "limits.findingSelection.trustTier.minConfidence",
      0,
      1,
      trustTierDefaults.minConfidence,
    ),
    severities: enumListOr(
      trustTierObj.severities,
      "limits.findingSelection.trustTier.severities",
      REVIEW_SEVERITIES,
      trustTierDefaults.severities,
    ),
    excludeCategories: enumListOr(
      trustTierObj.excludeCategories,
      "limits.findingSelection.trustTier.excludeCategories",
      REVIEW_CATEGORIES,
      trustTierDefaults.excludeCategories,
    ),
    requireVerified: boolOr(
      trustTierObj.requireVerified,
      "limits.findingSelection.trustTier.requireVerified",
      trustTierDefaults.requireVerified,
    ),
    allowedReasonCodes: enumListOr(
      trustTierObj.allowedReasonCodes,
      "limits.findingSelection.trustTier.allowedReasonCodes",
      VERIFICATION_REASON_CODES,
      trustTierDefaults.allowedReasonCodes,
    ),
    minSalience: numberOr(
      trustTierObj.minSalience,
      "limits.findingSelection.trustTier.minSalience",
      0,
      1,
      trustTierDefaults.minSalience,
    ),
  };
  const findingSelection: FindingSelectionLimits = {
    enabled: boolOr(findingSelectionObj.enabled, "limits.findingSelection.enabled", DEFAULT_LIMITS.findingSelection.enabled),
    mode: (selectionModeRaw as "shadow" | "enforce" | undefined) ?? DEFAULT_LIMITS.findingSelection.mode,
    shadowSelectedArtifact:
      typeof findingSelectionObj.shadowSelectedArtifact === "string" &&
      findingSelectionObj.shadowSelectedArtifact.trim() !== ""
        ? findingSelectionObj.shadowSelectedArtifact.trim()
        : DEFAULT_LIMITS.findingSelection.shadowSelectedArtifact,
    maxPerPr,
    minSalience: numberOr(
      findingSelectionObj.minSalience,
      "limits.findingSelection.minSalience",
      0,
      1,
      DEFAULT_LIMITS.findingSelection.minSalience,
    ),
    minSalienceByReasonCode,
    dropReasonCodes,
    scoring: {
      weights,
      severity: numberRecordOr(
        optionalObject(scoringObj.severity, "limits.findingSelection.scoring.severity", warnings),
        "limits.findingSelection.scoring.severity",
        DEFAULT_LIMITS.findingSelection.scoring.severity,
        warnings,
      ),
      coreCategoryBonus: numberRecordOr(
        optionalObject(
          scoringObj.coreCategoryBonus,
          "limits.findingSelection.scoring.coreCategoryBonus",
          warnings,
        ),
        "limits.findingSelection.scoring.coreCategoryBonus",
        DEFAULT_LIMITS.findingSelection.scoring.coreCategoryBonus,
        warnings,
      ),
      ruleValueDefault: numberOr(
        scoringObj.ruleValueDefault,
        "limits.findingSelection.scoring.ruleValueDefault",
        0,
        1,
        DEFAULT_LIMITS.findingSelection.scoring.ruleValueDefault,
      ),
      duplicatePenalty: numberOr(
        scoringObj.duplicatePenalty,
        "limits.findingSelection.scoring.duplicatePenalty",
        0,
        1,
        DEFAULT_LIMITS.findingSelection.scoring.duplicatePenalty,
      ),
    },
    trustTier,
  };

  const verificationObj = optionalObject(limits.verification, "limits.verification", warnings);
  assertKnownKeys(verificationObj, VERIFICATION_KEYS, "limits.verification", warnings);
  const contextModeRaw = verificationObj.contextMode;
  if (contextModeRaw !== undefined && contextModeRaw !== "clean-pack" && contextModeRaw !== "history") {
    throw new ConfigError(
      `${CONFIG_FILE_NAME}: limits.verification.contextMode must be "clean-pack" or "history"`,
    );
  }
  const sizeBonusObj = optionalObject(
    verificationObj.toolBudgetSizeBonus,
    "limits.verification.toolBudgetSizeBonus",
    warnings,
  );
  assertKnownKeys(
    sizeBonusObj,
    VERIFICATION_SIZE_BONUS_KEYS,
    "limits.verification.toolBudgetSizeBonus",
    warnings,
  );
  const defaultVerification = DEFAULT_LIMITS.verification;
  const rejectPolicyRaw = verificationObj.rejectPolicy;
  if (
    rejectPolicyRaw !== undefined &&
    rejectPolicyRaw !== "shadow" &&
    rejectPolicyRaw !== "enforce"
  ) {
    throw new ConfigError(
      `${CONFIG_FILE_NAME}: limits.verification.rejectPolicy must be "shadow" or "enforce" (got ${describe(rejectPolicyRaw)})`,
    );
  }
  const verification: VerificationLimits = {
    contextMode: (contextModeRaw as "clean-pack" | "history" | undefined) ?? defaultVerification.contextMode,
    rejectPolicy: (rejectPolicyRaw as "shadow" | "enforce" | undefined) ?? defaultVerification.rejectPolicy,
    contextPackMaxChars: intOr(
      verificationObj.contextPackMaxChars,
      "limits.verification.contextPackMaxChars",
      1000,
      200_000,
      defaultVerification.contextPackMaxChars,
    ),
    confidenceScale:
      typeof verificationObj.confidenceScale === "string" && verificationObj.confidenceScale.trim() !== ""
        ? verificationObj.confidenceScale.trim()
        : defaultVerification.confidenceScale,
    confidenceCalibration:
      typeof verificationObj.confidenceCalibration === "string" && verificationObj.confidenceCalibration.trim() !== ""
        ? verificationObj.confidenceCalibration.trim()
        : defaultVerification.confidenceCalibration,
    deepConfidenceBelow: numberOr(
      verificationObj.deepConfidenceBelow,
      "limits.verification.deepConfidenceBelow",
      0,
      1,
      defaultVerification.deepConfidenceBelow,
    ),
    highRiskCategories: stringListOr(
      verificationObj.highRiskCategories,
      "limits.verification.highRiskCategories",
      defaultVerification.highRiskCategories,
    ),
    highRiskRulePrefixes: stringListOr(
      verificationObj.highRiskRulePrefixes,
      "limits.verification.highRiskRulePrefixes",
      defaultVerification.highRiskRulePrefixes,
    ),
    toolBudgetPerCandidate: intOr(verificationObj.toolBudgetPerCandidate, "limits.verification.toolBudgetPerCandidate", 0, 20, defaultVerification.toolBudgetPerCandidate),
    toolBudgetPerCandidateHighRisk: intOr(verificationObj.toolBudgetPerCandidateHighRisk, "limits.verification.toolBudgetPerCandidateHighRisk", 0, 20, defaultVerification.toolBudgetPerCandidateHighRisk),
    toolBudgetPerShardBase: intOr(verificationObj.toolBudgetPerShardBase, "limits.verification.toolBudgetPerShardBase", 0, 100, defaultVerification.toolBudgetPerShardBase),
    toolBudgetPerShardPerDeep: numberOr(verificationObj.toolBudgetPerShardPerDeep, "limits.verification.toolBudgetPerShardPerDeep", 0, 20, defaultVerification.toolBudgetPerShardPerDeep),
    toolBudgetMinPerShard: intOr(verificationObj.toolBudgetMinPerShard, "limits.verification.toolBudgetMinPerShard", 0, 100, defaultVerification.toolBudgetMinPerShard),
    toolBudgetMaxPerShard: intOr(verificationObj.toolBudgetMaxPerShard, "limits.verification.toolBudgetMaxPerShard", 0, 100, defaultVerification.toolBudgetMaxPerShard),
    toolBudgetSizeBonus: {
      small: intOr(sizeBonusObj.small, "limits.verification.toolBudgetSizeBonus.small", 0, 100, defaultVerification.toolBudgetSizeBonus.small),
      medium: intOr(sizeBonusObj.medium, "limits.verification.toolBudgetSizeBonus.medium", 0, 100, defaultVerification.toolBudgetSizeBonus.medium),
      large: intOr(sizeBonusObj.large, "limits.verification.toolBudgetSizeBonus.large", 0, 100, defaultVerification.toolBudgetSizeBonus.large),
    },
    sizeSmallMaxFiles: intOr(verificationObj.sizeSmallMaxFiles, "limits.verification.sizeSmallMaxFiles", 1, 10_000, defaultVerification.sizeSmallMaxFiles),
    sizeMediumMaxFiles: intOr(verificationObj.sizeMediumMaxFiles, "limits.verification.sizeMediumMaxFiles", 1, 10_000, defaultVerification.sizeMediumMaxFiles),
    sizeLargeChangedLines: intOr(verificationObj.sizeLargeChangedLines, "limits.verification.sizeLargeChangedLines", 1, 1_000_000, defaultVerification.sizeLargeChangedLines),
    toolBudgetPerPrBase: intOr(verificationObj.toolBudgetPerPrBase, "limits.verification.toolBudgetPerPrBase", 0, 100, defaultVerification.toolBudgetPerPrBase),
    toolBudgetPerPrPerDeep: numberOr(verificationObj.toolBudgetPerPrPerDeep, "limits.verification.toolBudgetPerPrPerDeep", 0, 20, defaultVerification.toolBudgetPerPrPerDeep),
    toolBudgetMaxPerPr: intOr(verificationObj.toolBudgetMaxPerPr, "limits.verification.toolBudgetMaxPerPr", 0, 200, defaultVerification.toolBudgetMaxPerPr),
    shareLookupsAcrossCandidates: boolOr(
      verificationObj.shareLookupsAcrossCandidates,
      "limits.verification.shareLookupsAcrossCandidates",
      defaultVerification.shareLookupsAcrossCandidates,
    ),
  };


  if (
    timeouts.mrHardMs <=
    timeouts.mrWrapUpMs + split.shardEstimateMs
  ) {
    throw new ConfigError(
      `${CONFIG_FILE_NAME}: limits.timeouts.mrHardMs（${String(timeouts.mrHardMs)}）` +
        `必须大于 limits.timeouts.mrWrapUpMs + limits.split.shardEstimateMs` +
        `（${String(timeouts.mrWrapUpMs)} + ${String(split.shardEstimateMs)} = ` +
        `${String(timeouts.mrWrapUpMs + split.shardEstimateMs)}）`,
    );
  }

  return { loop, timeouts, retry, confidence, severity, testFiles, mrFilter, findingScope, genericReview, evidence, boundary, mrSkip, split, lite, exploration, toolBudget, archive, micro, retrieval, thinking, coverage, repoScan, languageRules, sessionAffinity, sessionArtifacts, reviewPriority, priorityExperiment, findingSelection, verification };
}

function stringListOr(value: unknown, path: string, fallback: readonly string[]): readonly string[] {
  if (value === undefined) {
    return fallback;
  }
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw new ConfigError(`${CONFIG_FILE_NAME}: ${path} must be an array of strings`);
  }
  return value.map((item) => String(item).trim()).filter((item) => item.length > 0);
}

function numberRecordOr(
  obj: Record<string, unknown>,
  path: string,
  fallback: Readonly<Record<string, number>>,
  warnings: string[],
): Readonly<Record<string, number>> {
  if (obj === undefined) {
    return fallback;
  }
  assertKnownKeys(obj, Object.keys({ ...fallback, ...obj }), path, warnings);
  const out: Record<string, number> = { ...fallback };
  for (const [key, value] of Object.entries(obj)) {
    out[key] = numberOr(value, `${path}.${key}`, 0, 1, fallback[key] ?? 0);
  }
  return out;
}

/**
 * 配置里的 MiB 整数 → 内部字节（O-01）：缺省值按 MiB 给出，解析成功一律
 * 乘 1,048,576。越界 / 非整数 fail fast，错误里写明单位与旧字节值的迁移口径。
 */
function mibOr(
  value: unknown,
  path: string,
  min: number,
  max: number,
  fallbackMiB: number,
): number {
  if (value === undefined) {
    return fallbackMiB * MIB;
  }
  if (typeof value !== "number" || !Number.isInteger(value)) {
    throw new ConfigError(
      `${CONFIG_FILE_NAME}: ${path} must be an integer number of MiB ` +
        `(got ${describe(value)}); the unit is MiB (1 = 1 MiB)`,
    );
  }
  if (value < min || value > max) {
    throw new ConfigError(
      `${CONFIG_FILE_NAME}: ${path} must be in ${String(min)}…${String(max)} MiB ` +
        `(got ${String(value)}); the unit is MiB (1 = 1 MiB) — ` +
        `legacy byte values must be divided by 1048576`,
    );
  }
  return value * MIB;
}

/** 工具预算块（方案 §8）：profile 公式 + 分池比例 + 模式 + 禁用工具 */
function parseToolBudget(
  obj: Record<string, unknown>,
  warnings: string[],
): ToolBudgetLimits {
  const maxHopDepth = obj.maxHopDepth;
  if (maxHopDepth !== undefined && maxHopDepth !== 1 && maxHopDepth !== 2) {
    throw new ConfigError(`${CONFIG_FILE_NAME}: limits.toolBudget.maxHopDepth must be 1 or 2`);
  }
  return {
    perFileFloor: intOr(
      obj.perFileFloor,
      "limits.toolBudget.perFileFloor",
      0,
      100,
      DEFAULT_LIMITS.toolBudget.perFileFloor,
    ),
    perFileCap: intOr(
      obj.perFileCap,
      "limits.toolBudget.perFileCap",
      1,
      1_000,
      DEFAULT_LIMITS.toolBudget.perFileCap,
    ),
    perFileCapFull: intOr(
      obj.perFileCapFull,
      "limits.toolBudget.perFileCapFull",
      1,
      1_000,
      DEFAULT_LIMITS.toolBudget.perFileCapFull,
    ),
    phase6ReserveRatio: numberOr(
      obj.phase6ReserveRatio,
      "limits.toolBudget.phase6ReserveRatio",
      0,
      0.5,
      DEFAULT_LIMITS.toolBudget.phase6ReserveRatio,
    ),
    externalFileCap: intOr(
      obj.externalFileCap,
      "limits.toolBudget.externalFileCap",
      0,
      100,
      DEFAULT_LIMITS.toolBudget.externalFileCap,
    ),
    maxHopDepth: (maxHopDepth as 1 | 2 | undefined) ?? DEFAULT_LIMITS.toolBudget.maxHopDepth,
    mode: toolBudgetModeOr(
      obj.mode,
      "limits.toolBudget.mode",
      DEFAULT_LIMITS.toolBudget.mode,
    ),
    modeFull: toolBudgetModeOr(
      obj.modeFull,
      "limits.toolBudget.modeFull",
      DEFAULT_LIMITS.toolBudget.modeFull,
    ),
    modeRepo: toolBudgetModeOr(
      obj.modeRepo,
      "limits.toolBudget.modeRepo",
      DEFAULT_LIMITS.toolBudget.modeRepo,
    ),
    attemptMultiplier: intOr(
      obj.attemptMultiplier,
      "limits.toolBudget.attemptMultiplier",
      1,
      100,
      DEFAULT_LIMITS.toolBudget.attemptMultiplier,
    ),
    lite: parseToolBudgetProfile(
      obj.lite,
      "limits.toolBudget.lite",
      DEFAULT_LIMITS.toolBudget.lite,
      warnings,
    ),
    repo: parseToolBudgetProfile(
      obj.repo,
      "limits.toolBudget.repo",
      DEFAULT_LIMITS.toolBudget.repo,
      warnings,
    ),
    fullShard: parseToolBudgetProfile(
      obj.fullShard,
      "limits.toolBudget.fullShard",
      DEFAULT_LIMITS.toolBudget.fullShard,
      warnings,
    ),
    singlePass: parseSinglePassBudget(obj.singlePass, warnings),
    disabledTools: parseDisabledTools(obj.disabledTools, warnings),
  };
}

function toolBudgetModeOr(
  value: unknown,
  path: string,
  fallback: ToolBudgetMode,
): ToolBudgetMode {
  if (value === undefined) {
    return fallback;
  }
  if (value === "off" || value === "shadow" || value === "enforce") {
    return value;
  }
  throw new ConfigError(`${CONFIG_FILE_NAME}: ${path} must be "off", "shadow" or "enforce"`);
}

function parseToolBudgetProfile(
  value: unknown,
  path: string,
  fallback: ToolBudgetProfileLimits,
  warnings: string[],
): ToolBudgetProfileLimits {
  const obj = optionalObject(value, path, warnings);
  assertKnownKeys(obj, TOOL_BUDGET_PROFILE_KEYS, path, warnings);
  const base = intOr(obj.base, `${path}.base`, 0, 10_000, fallback.base);
  const perFile = intOr(obj.perFile, `${path}.perFile`, 0, 10_000, fallback.perFile);
  const minCalls = intOr(obj.minCalls, `${path}.minCalls`, 0, 100_000, fallback.minCalls);
  const maxCalls = intOr(obj.maxCalls, `${path}.maxCalls`, 0, 100_000, fallback.maxCalls);
  if (minCalls > maxCalls) {
    throw new ConfigError(
      `${CONFIG_FILE_NAME}: ${path}.minCalls (${String(minCalls)}) must be <= ${path}.maxCalls (${String(maxCalls)})`,
    );
  }
  return { base, perFile, minCalls, maxCalls };
}

function parseSinglePassBudget(
  value: unknown,
  warnings: string[],
): ToolBudgetSinglePassLimits {
  const path = "limits.toolBudget.singlePass";
  const obj = optionalObject(value, path, warnings);
  assertKnownKeys(obj, TOOL_BUDGET_SINGLE_PASS_KEYS, path, warnings);
  return {
    maxCalls: intOr(
      obj.maxCalls,
      `${path}.maxCalls`,
      1,
      100_000,
      DEFAULT_LIMITS.toolBudget.singlePass.maxCalls,
    ),
  };
}

function parseDisabledTools(
  value: unknown,
  warnings: string[],
): readonly ReviewToolName[] {
  void warnings;
  if (value === undefined || value === null) {
    return DEFAULT_LIMITS.toolBudget.disabledTools;
  }
  if (!Array.isArray(value)) {
    throw new ConfigError(
      `${CONFIG_FILE_NAME}: limits.toolBudget.disabledTools must be an array of tool names`,
    );
  }
  const tools: ReviewToolName[] = [];
  const known = REVIEW_TOOL_NAMES as readonly string[];
  value.forEach((entry, index) => {
    if (typeof entry !== "string" || !known.includes(entry)) {
      throw new ConfigError(
        `${CONFIG_FILE_NAME}: limits.toolBudget.disabledTools[${String(index)}] must be one of ` +
          `${REVIEW_TOOL_NAMES.join(", ")} (got ${JSON.stringify(entry)})`,
      );
    }
    if (!tools.includes(entry as ReviewToolName)) {
      tools.push(entry as ReviewToolName);
    }
  });
  return tools;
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
function effortMapOr(
  value: unknown,
  path: string,
  fallback: ThinkingEffortMap,
): ThinkingEffortMap {
  if (value === undefined) {
    return fallback;
  }
  if (!isPlainObject(value)) {
    throw new ConfigError(`${CONFIG_FILE_NAME}: ${path} must be an object`);
  }
  const out: Record<string, ThinkingEffort> = {};
  for (const [prefix, raw] of Object.entries(value)) {
    if (prefix.trim() === "") {
      throw new ConfigError(`${CONFIG_FILE_NAME}: ${path} keys must be non-empty model prefixes`);
    }
    if (typeof raw !== "string" || !(THINKING_EFFORTS as readonly string[]).includes(raw.trim())) {
      throw new ConfigError(
        `${CONFIG_FILE_NAME}: ${path}.${prefix} must be one of ${THINKING_EFFORTS.join(", ")}`,
      );
    }
    out[prefix] = raw.trim() as ThinkingEffort;
  }
  return out;
}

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
