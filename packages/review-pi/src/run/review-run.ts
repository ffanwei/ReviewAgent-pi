import path from "node:path";
import type { FetchFunction } from "@earendil-works/pi-ai";
import { buildAuditFileContent, writeAuditFile } from "../audit/audit-writer.js";
import { activeSessionFile, sessionAttachRunId, sessionEmit } from "../observability/session-record.js";
import type { CoverageLedger } from "../contracts/coverage.js";
import type { Finding } from "../contracts/finding.js";
import type { LlmUsage } from "../contracts/llm.js";
import {
  NO_OP_PROGRESS_SINK,
  type RunProgressSink,
} from "../contracts/progress.js";
import type {
  CandidateNormalizationRecord,
  FileCoverageAudit,
  ModelFallbackRecord,
  MrFilterPatternSet,
  MrFilterRecord,
  PhaseRecord,
  RejectionStage,
  ReviewPhase,
  RuleSkillPassRecord,
  RunAudit,
  RunResult,
  ShardAuditRecord,
  ShardTruncationRecord,
  SkillAttribution,
  TimeBudgetAudit,
  TipsFormatAudit,
} from "../contracts/run.js";
import {
  buildRunRecord,
  writeRunRecordAt,
  type RunRecord,
  type ShardRecord,
} from "../run/run-record.js";
import { buildReviewsExport, writeReviewsEn, writeReviewsShadowSelected } from "../export/reviews.js";
import type { FindingSelectionAudit, VerificationAudit } from "../contracts/verification.js";
import { applyFindingSelection, mergeVerificationMetadataMaps } from "../finding/selection.js";
import {
  applyTrustTier,
  mergeEvidenceStatusByKey,
} from "../finding/trust-tier.js";
import {
  findingSelectionAppliesTo,
  phase6RefuteAppliesTo,
  reviewPriorityFor,
} from "../shared/config-limits.js";
import { attachOrigins, attachSkillAttribution, type FindingOrigin } from "../export/reviews-attribution.js";
import { loadRuleSkills } from "../knowledge/rule-skill.js";
import type { RepoSnapshotFile } from "../loop/messages.js";
import { mergeTipsFormatAudits } from "../loop/tips-sections.js";
import { LOCKED_EFFORT_LABEL, REVIEW_MODEL_ID } from "../provider/pi-client.js";
import { addUsage, ZERO_USAGE } from "../provider/usage-map.js";
import type { UsageLedger } from "../observability/usage-ledger.js";
import type { ConfigSnapshot, Limits, SplitLimits } from "../shared/config.js";
import { DEFAULT_REVIEW_RUNTIME, type ReviewRuntime } from "../shared/review-runtime.js";
import { summarizeSeverityFilter } from "../shared/severity-filter.js";
import { summarizeTipsFilter } from "../shared/tips-filter.js";
import { mergeGenericReviewSuppressions } from "../shared/generic-review-policy.js";
import { guardMrBoundary, type MrBoundaryDecision } from "./mr-boundary-guard.js";
import { measureDiffChangeMetrics, type DiffChangeMetrics } from "../diff/metrics.js";
import { diffTooLargeError, filterDiffForReview, listChangedFilePaths, MrDiffTooLargeError, NoReviewableFilesError, toMrFilterRecord } from "./mr-input.js";
import {
  detectRepoSnapshotSide,
  type RepoSnapshotSideRecord,
} from "./repo-side.js";
import { findingContentKey } from "../finding/finding-key.js";
import { findingMergeKey, mergeShardFindings } from "./findings-merge.js";
import { mergeCoverageLedgers } from "./coverage-ledger.js";
import {
  buildCoverageLedger,
  closeCoverage,
  truncatedRangesFromShardRecords,
} from "./coverage-ledger.js";
import { mergeCoverageRepairAudits } from "./coverage-repair.js";
import { mergeCandidateCompletenessAudits } from "./candidate-completeness.js";
import {
  buildRunContext,
  runPasses,
  type ExecutedPass,
  type ReviewRunContext,
} from "./pass-runner.js";
import {
  planShards,
  TooManyShardsError,
  type Shard,
  type ShardPlan,
} from "./shard-planner.js";

// 单案全链入口（ADR-0024：配置矩阵删除后只剩唯一形态）：
// MR 初始上下文 → pi-agent-core Agent 三钩子循环（八工具 + 轮次上界 + Ledger
// + 规则 Skill 会话）→ 审计投影落盘。
//
// 规则 Skill 是唯一形态（原 config F）：装载成功则用于候选阶段的规则检视；
// 装不到则照常检视（`ruleSkill: []`），由 CLI 在 stderr 提示一行。
//
// 大 diff 第二期（ADR-0039）：入口先做一次全局预过滤 / 体积门 / 边界度量，
// 再按 `diff --git` 文件块规划分片。≤ 单片预算或 `limits.split.enabled=false`
// 时走**与旧实现逐字节相同**的单遍路径；多片时串行跑每片完整六阶段，最后
// 合并 findings 并落聚合产物（全部片成功后才写）。
//
// fake 适配器与真适配器同缝：传输层经注入的 FetchFunction——离线开发/测试
// 注入 fakeFetch（canned SSE），真跑注入真 fetch + baseUrl（配置 reviewer.baseUrl），
// 其余链路完全一致。
// 审计留痕口径（#4 密钥纪律）：审计与 RunRecord 只含 model（实际请求的
// 模型 id）与接入行为产物，绝不含 API key。

export interface ReviewRunInput {
  readonly caseId: string;
  /** 本地 git 仓库快照路径（base = MR 前版本） */
  readonly repoPath: string;
  readonly diff: string;
  /**
   * 输入语义（缺省 `diff` = 现有 MR 行为，逐字节不变）。
   * `repo` = 全仓扫描：初始消息用文件快照、系统提示用 scan Zone A；
   * `diff` 仍作为工具 / 证据门的底稿（合成 diff 的行号 = 真实行号）。
   */
  readonly reviewMode?: "diff" | "repo";
  /** `repo` 模式的文件快照；在场时初始 user 消息不出现 diff 头。 */
  readonly fileSnapshot?: readonly RepoSnapshotFile[];
  readonly issueDescription: string;
  readonly apiKey: string;
  /** 网关 base URL（配置 `reviewer.baseUrl`；缺省官方 api.deepseek.com） */
  readonly baseUrl?: string;
  /** 模型 id（#45 自由 id；缺省钉住的评审模型） */
  readonly modelId?: string;
  /**
   * 检视运行时（ADR-0025）：limits / maxOutputTokens 的不可变子集。
   * 缺省 = `DEFAULT_REVIEW_RUNTIME`（今天的缺省行为；测试与内核直调形态）。
   */
  readonly runtime?: ReviewRuntime;
  /**
   * 生效配置快照（ADR-0025）：只写审计文件顶层 `config` 键（全量生效值 +
   * 来源 + digest；秘密只记 set/missing）。缺省 = 不写（直调内核/测试形态）。
   */
  readonly config?: ConfigSnapshot;
  /**
   * 模型替换留痕（ADR-0080）：CLI 在前置探测判定降级后传入；只写审计顶层
   * `modelFallback` 与 run.json 同名字段。缺省 = 无替换（整键缺席）。
   */
  readonly modelFallback?: ModelFallbackRecord;
  /**
   * 用量账本（ADR-0066 收敛）：调用方传入时所有 pass 共用同一账本，便于
   * CLI / repo 在 run 结束后做只读投影；缺席 = 本 run 自建一个。
   */
  readonly usageLedger?: UsageLedger;
  /** 传输层注入（离线 = fakeFetch；线上 = 真 fetch） */
  readonly fetch: FetchFunction;
  /** 运行留痕根目录（fixture 或真实 runs/）；布局 `<runsRoot>/{runs,audit}/` */
  readonly runsRoot: string;
  /**
   * 显式 run 产物目录（ADR-0152）：MR 分片 / Repo 组传入，单遍缺省
   * `<runsRoot>/runs`。传入时 `run.json`、转录、`reviews_all.json` 都落这里。
   */
  readonly runDir?: string;
  /**
   * 显式审计目录（ADR-0152）：与 `runDir` 成对；缺省 `<runsRoot>/audit`。
   */
  readonly auditDir?: string;
  readonly rep: number;
  /**
   * 记录落盘开关（#8 runner 执行缝）：缺省 true（内核自写 RunRecord——
   * CLI / e2e 直跑形态）；false = 执行缝模式——runner 是记录唯一写者，
   * 内核不落盘（recordPath 返回空串），审计照常落盘。
   */
  readonly persistRecord?: boolean;
  /**
   * 意见副本落盘开关（ADR-0152）：缺省 true（单遍 / 嵌入直调）。
   * Repo 组传 false——组目录不落 `reviews_all.json`，任务级一份是唯一真源。
   * MR 分片由 pass 装配层强制 false（聚合层写任务级）。
   */
  readonly persistReviews?: boolean;
  /** 起始时间戳（测试确定性钩子；缺省当前时间） */
  readonly startedAt?: Date;
  /** 时钟注入（R-31 时间预算测试；缺省 `Date.now`） */
  readonly now?: () => number;
  /**
   * 外部取消信号（ADR-0148 / ADR-0149）：触发后所有在飞 Agent 回合
   * （主会话 + Skill 会话）与 one-shot 调用都会停下。
   * 缺省 = 不取消（CLI / MR 行为不变）。
   */
  readonly abortSignal?: AbortSignal;
  /**
   * 测试 / 嵌入形状：MR deadline abort 后等待在飞 run 落定的宽限（毫秒）。
   * CLI 不传，缺省 5,000；repo 组不套用。
   */
  readonly deadlineAbortGraceMs?: number;
  /** 规则 Skill 显式 zip 路径（--rule-skill-zip；单数兼容入口） */
  readonly ruleSkillZip?: string;
  /** 规则 Skill 显式 zip 列表（--rule-skill-zip 可重复；顺序 = 执行顺序） */
  readonly ruleSkillZips?: readonly string[];
  /** 规则 Skill 显式**已解压目录**列表（--rule-skill；排在全部 zip 之后） */
  readonly ruleSkillDirs?: readonly string[];
  /** 流程 Skill 显式已解压目录列表（--skill，ADR-0144；排在全部规则 Skill 之前） */
  readonly skillDirs?: readonly string[];
  /** 规则 Skill 严格模式（--strict-rule-skill）：装载失败抛错而非降级 */
  readonly strictRuleSkill?: boolean;
  /**
   * Skill-only 检视模式（ADR-0153，`--skill-only`）：跳过通用 Phase 1–5 候选
   * 生成，只跑用户 Skill；lite 语义被压制（不生成 lite 计划 / lite 分片档）。
   * 缺省 false = 现状。
   */
  readonly skillOnly?: boolean;
  /** 统一检视会话：Repo 组标识（slug）与重试 attempt；MR / 直调缺省缺席。 */
  readonly sessionGroup?: string;
  readonly sessionAttempt?: number;
  /**
   * 检视范围正则（ADR-0078）：CLI 与配置在 main 侧已合并成「每个维度一条」。
   * 缺省 = 不筛（逐字节保持旧行为）。
   */
  readonly diffPathFilters?: {
    readonly include?: MrFilterPatternSet;
    readonly exclude?: MrFilterPatternSet;
  };
  /** 规则 Skill 装载器注入缝（测试注入假实现；缺省真装载器） */
  readonly ruleSkillLoader?: typeof loadRuleSkills;
  /**
   * 运行进度投影（ADR-0016）：CLI 注入；缺省不注入 = 零输出、零行为变化。
   * 事件只读既有留痕（阶段/请求/工具/skill 会话），不进审计、不改 wire 字节。
   */
  readonly onProgress?: RunProgressSink;
  /**
   * 片级检视结果回调（ADR-0045）：每片 pass 完成、该片 findings 定型后调用
   * 并 **await**（串行：上一片的回调完成才开始下一片）。单片路径 = 一次调用
   * （`{index:1, total:1}`）。第三个参数是该片 diff 触碰的文件清单（repo 相对
   * 路径）——让「没有问题」也能按文件上报。缺省不注入 = 零行为变化
   * （不进审计、不改 wire 字节）。
   *
   * 旁路纪律：这是上报缝，不是检视链的一环——实现方保证**绝不抛错**（自身
   * 负责 stderr 可见性）；本层仍防御性吞错，hook 失败绝不影响检视与退出码。
   */
  readonly onShardFindings?: ReviewShardFindingsHook;
  /**
   * 中文 tips 置信度过滤阈值（ADR-0052）：只用于在审计 / run.json 留痕
   * `tipsFilter`（阈值 + 被丢弃条数）；不改变检视结果与英文 findings。
   * 缺席 = 不留痕（内核直调 / 单测形态）；CLI 真跑恒传 `limits.confidence.min`。
   */
  readonly tipsConfidenceMin?: number;
  /**
   * 中文 tips / MCP 上报严重级过滤阈值：只用于在审计 / run.json 留痕
   * `severityFilter`（阈值 + 被丢弃条数）；不改变检视结果与英文 findings。
   * 缺席 = 不留痕（内核直调 / 单测形态）；CLI 真跑恒传 `limits.severity.min`。
   */
  readonly tipsSeverityMin?: Finding["severity"];
}

/**
 * 片级回调形状（ADR-0045）：label 与进度事件的分片标签同构（1-based）。
 * `files` = 该片 diff 触碰的文件（repo 相对路径，按 diff 出现顺序；单片路径
 * = 整份 diff 的文件）——供上报方对「没有意见的文件」也按文件调用。
 */
export type ReviewShardFindingsHook = (
  label: { readonly index: number; readonly total: number },
  findings: readonly Finding[],
  files: readonly string[],
  /**
   * Skill 来源表（ADR-0133 / ADR-0144）：内容键 → 归属（skillName /
   * ruleSkillName）。上报方据此给意见带对应字段；无 skill 时为空 Map。
   */
  skillByMergeKey: ReadonlyMap<string, SkillAttribution>,
) => Promise<void>;

export interface ReviewRunResult {
  /** run 标识（毫秒时间戳 + 用例；审计文件名同源；#7 CLI stdout 契约） */
  readonly runId: string;
  readonly record: RunRecord;
  readonly recordPath: string;
  readonly auditPath: string;
  /** 检视转录路径（ADR-0013）：走 pi Agent，每 run 独立留档 */
  readonly transcriptPath: string;
  /**
   * 全部分片的主转录（ADR-0039）：单遍路径恒为 1 条，与 `transcriptPath` 同值；
   * 分片路径按 `s01 → s02 → …` 顺序。
   */
  readonly transcriptPaths: readonly string[];
  /** 检视意见导出路径（ADR-0013）：`reviews_en.json` */
  readonly reviewsPath: string;
  /**
   * 呈现层 findings（genericReview 抑制命中项与 trustTier enforce 隐藏项已去掉）：
   * 中文 tips / MCP 上报使用；`reviews_all.json` / stdout 仍用 record 里的全量
   * findings。无呈现层过滤时缺席。
   */
  readonly presentationFindings?: readonly Finding[];
  /**
   * Skill 来源表（ADR-0133 / ADR-0144）：内容键 → 归属（skillName /
   * ruleSkillName）。键与 `findingMergeKey` 同源，跨分片重编号稳定；无 skill
   * 时为空 Map。
   */
  readonly skillByMergeKey?: ReadonlyMap<string, SkillAttribution>;
  /**
   * 收尾摘要用的观测值（**不进审计 / RunRecord 字节**）：
   * Context Ledger 命中次数（重复读取返回 "Already loaded" 引用的次数，
   * 主会话 + 规则 Skill 会话合计）。
   */
  readonly ledgerHitCount: number;
  /**
   * 模型调用总次数（主会话请求 + 规则 Skill 会话请求）。`requests` 只在审计
   * 文件里，轻量快照不带，所以这个数只能从返回值上取。
   */
  readonly modelCalls: number;
  /**
   * 本 run 的用量账本（ADR-0066）：Agent / Skill / 一次性调用 / 覆盖补漏
   * 全部按 pass scope 记在这里；CLI 与 repo 汇总只做只读投影，不再各自
   * 手工相加 audit.usage + coverageRepair.usage。
   */
  readonly usageLedger: UsageLedger;
  /** 规则 Skill 会话里的 `bash` 调用数（指标 `toolCalls` 不含它，摘要行单列） */
  readonly skillBashCalls: number;
  /**
   * 输入预过滤留痕（大 diff 第一期）：无剔除时缺席；CLI 据此在 stderr 报一行。
   * 与审计尾键 `mrFilter` 同源（同一投影，不另算）。
   */
  readonly mrFilter?: MrFilterRecord;
  /**
   * 单文件块超预算截取留痕（ADR-0070）：无截取时缺席；CLI 据此在 stderr 报一行。
   * 与审计尾键 `shardTruncation` 同源（同一投影，不另算）。
   */
  readonly shardTruncation?: readonly ShardTruncationRecord[];
  /**
   * 覆盖账本（F-01a）：单遍与分片聚合都携带；CLI 据此在 stderr 报一行。
   * 与审计尾键 `coverage` 同源（同一投影，不另算）。
   */
  readonly coverage?: CoverageLedger;
  /**
   * 分片时间预算留痕（R-31）：只有发生停派 / 中止时出现；与审计尾键同源。
   */
  readonly timeBudget?: TimeBudgetAudit;
  /**
   * 仓库快照侧别判定（旁路观测，**不进审计 / RunRecord / stdout 字节**）：
   * `head` = `--repo` 停在 diff 改后侧；`base` = 改前侧（`get_file` 会返回
   * 改前内容）；`mixed` / `unknown` 见 `run/repo-side.ts`。CLI 在非 head 侧
   * 打一行 stderr 提醒；base / mixed 还会把可执行提示注入初始 user 消息
   * （ADR-0109），head / unknown 的请求字节不变。
   */
  readonly repoSnapshotSide?: RepoSnapshotSideRecord;
  /**
   * 阶段时间事实（ADR-0084）：只进 CLI 账本，不进审计 / run.json / 转录。
   * 单遍也返回；当前 CLI 仅在分片 run 使用。
   */
  readonly timings?: ReviewTimings;
  /**
   * 分片工具名计数（B-01）：聚合审计的 `toolCallLog` 在分片路径为空，
   * 统计需要逐片计数；只进返回值，不进 `run.json` / 审计字节。
   */
  readonly shardToolNames?: Readonly<Record<number, Readonly<Record<string, number>>>>;
  /** 单遍实际执行的工具名计数（B-01；不进 run.json / 审计） */
  readonly toolNameCounts?: Readonly<Record<string, number>>;
}

/** 一个 phase 的真实起止（绝对毫秒；分片时带片号） */
export interface ReviewTimingPhaseSpan {
  readonly round: number;
  readonly index: number;
  readonly phase: ReviewPhase;
  readonly shardIndex?: number;
  readonly startedAt: number;
  readonly endedAt: number;
}

export interface ReviewTimings {
  /** run 起点（审计窗口起点） */
  readonly auditStartedAt: number;
  /** 最后一个模型请求结束（审计窗口终点） */
  readonly auditEndedAt: number;
  /** 两遍之间的片级回调耗时（单遍 = 0） */
  readonly interPassReportMs: number;
  /** 全部片级回调耗时（含最后一片之后的那次） */
  readonly reportCallbacksMs: number;
  readonly phaseSpans: readonly ReviewTimingPhaseSpan[];
}

/** 一次 run 的聚合结果（emit run.end 需要 usage / truncated / findings 摘要） */
interface ReviewOutcome {
  readonly result: ReviewRunResult;
  readonly runId: string;
  readonly usage: LlmUsage;
  readonly truncated: boolean;
  readonly findings: readonly Finding[];
}

/** 预期内的跳过结果（ADR-0075 / ADR-0078 / 大 diff 方案 §4）：数据，不是异常 */
export type ReviewSkip =
  | {
      readonly reason: "diff-too-large";
      readonly message: string;
      readonly diffLength: number;
      readonly maxChars: number;
    }
  | {
      readonly reason: "no-reviewable-files";
      readonly message: string;
      readonly droppedFiles: number;
      readonly droppedChars: number;
    }
  | {
      readonly reason: "too-many-files";
      readonly message: string;
      readonly maxFiles: number;
      readonly metrics: DiffChangeMetrics | null;
    }
  | {
      readonly reason: "too-many-changed-lines";
      readonly message: string;
      readonly maxChangedLines: number;
      readonly metrics: DiffChangeMetrics | null;
    }
  | {
      readonly reason: "too-many-shards";
      readonly message: string;
      readonly shards: number;
      readonly maxShards: number;
      readonly metrics: DiffChangeMetrics | null;
    }
  | {
      readonly reason: "all-files-deleted";
      readonly message: string;
      readonly metrics: DiffChangeMetrics | null;
    }
  | {
      readonly reason: "budget-exhausted";
      readonly message: string;
      readonly files: readonly string[];
      readonly shards: readonly number[];
      readonly totalShards: number;
    };

/** 分片全部因时间预算未完成：入口转成 `mrReviewSkip`（数据，不是异常）。 */
export class TimeBudgetExhaustedError extends Error {
  readonly skip: ReviewSkip;

  constructor(skip: Extract<ReviewSkip, { reason: "budget-exhausted" }>) {
    super(skip.message);
    this.name = "TimeBudgetExhaustedError";
    this.skip = skip;
  }
}

/** 一次入口调用的结果：完成检视，或预期内跳过 */
export type ReviewRunOutcome =
  | { readonly kind: "reviewed"; readonly result: ReviewRunResult }
  | { readonly kind: "skipped"; readonly skip: ReviewSkip };

/** 准入通过后的执行上下文（过滤 / 体积门 / 边界 / 分片计划都只算一次） */
interface PreparedReview {
  readonly kind: "ready";
  readonly startedAt: Date;
  readonly emit: RunProgressSink;
  readonly runtime: ReviewRuntime;
  readonly modelId: string;
  readonly diff: string;
  readonly boundary: MrBoundaryDecision;
  readonly mrFilter?: MrFilterRecord;
  /** lite 阶段档（整份 MR 判定一次，所有分片共用） */
  readonly lite: boolean;
  readonly liteTrigger?: string;
  readonly shards: readonly Shard[] | null;
  readonly shardTotal: number;
}

type PrepareReviewOutcome =
  | PreparedReview
  | { readonly kind: "skipped"; readonly skip: ReviewSkip };

/**
 * 入口准入（ADR-0075 / ADR-0078）：过滤、体积门、边界与分片计划。
 * 预期内的跳过**返回数据**；只有真正的异常才向外抛。
 */
function prepareReview(input: ReviewRunInput): PrepareReviewOutcome {
  const startedAt = input.startedAt ?? new Date();
  const emit = input.onProgress ?? NO_OP_PROGRESS_SINK;
  const runtime = input.runtime ?? DEFAULT_REVIEW_RUNTIME;
  const modelId = input.modelId ?? REVIEW_MODEL_ID;

  // Skill-only（ADR-0153）：v1 只覆盖 MR review；repo 模式显式拒绝（用法级
  // 错误，在任何模型请求 / 产物落盘之前抛出）。
  if (input.skillOnly === true && input.reviewMode === "repo") {
    throw new Error("--skill-only 暂不支持全仓检视（repo-review）；v1 只覆盖 MR review（ADR-0153）");
  }
  // Skill-only 的确定性口径覆写（ADR-0153 决策 2/4）：
  // - findingScope 默认关（配置显式写了 limits.findingScope 才尊重配置值）；
  // - coverage.repair 强制关（它是通用候选生成）。
  // 覆写后的 runtime 经 PreparedReview 一路下传，各层无需再感知。
  const effectiveRuntime =
    input.skillOnly === true ? skillOnlyRuntimeOf(runtime, input.config) : runtime;

  // 大 diff 第一期（内核入口唯一咽喉）：
  // 1) 预过滤噪声文件（lockfile / 生成物 / minified / 二进制），整块剔除、
  //    绝不切 hunk；2) 过滤后再过体积门（超限返回 skipped，不把注定失败的
  //    请求发给模型）。过滤清单经审计尾键 `mrFilter` 与 stderr 一行留痕。
  const sessionScopeFields = {
    ...(input.sessionGroup !== undefined ? { group: input.sessionGroup } : {}),
    ...(input.sessionAttempt !== undefined ? { attempt: input.sessionAttempt } : {}),
  };
  const filtered = filterDiffForReview(input.diff, {
    skipTestFiles: runtime.limits.testFiles.skip,
    excludeGlobs: runtime.limits.mrFilter.excludeGlobs,
    ...(input.diffPathFilters?.include !== undefined
      ? { includeFilter: input.diffPathFilters.include }
      : {}),
    ...(input.diffPathFilters?.exclude !== undefined
      ? { excludeFilter: input.diffPathFilters.exclude }
      : {}),
  });
  if (filtered.dropped.length > 0) {
    for (const dropped of filtered.dropped) {
      sessionEmit("filter.file", { reason: dropped.reason }, { path: dropped.path, ...sessionScopeFields });
    }
    sessionEmit(
      "filter.summary",
      {
        droppedFiles: filtered.dropped.length,
        droppedChars: filtered.droppedChars,
        ...(filtered.filters !== undefined ? { filters: filtered.filters } : {}),
      },
      sessionScopeFields,
    );
  }
  // ADR-0078：输入本来有文件块、但被范围规则全部剔除 → 跳过检视（CLI 上报空意见 +
  // 固定总结）。输入本身解析不出文件块时保持既有边界护栏行为，不在此拦截。
  const hadFileBlocks = listChangedFilePaths(input.diff).length > 0;
  if (hadFileBlocks && listChangedFilePaths(filtered.diff).length === 0) {
    const error = new NoReviewableFilesError(filtered.dropped.length, filtered.droppedChars);
    return {
      kind: "skipped",
      skip: {
        reason: "no-reviewable-files",
        message: error.message,
        droppedFiles: filtered.dropped.length,
        droppedChars: filtered.droppedChars,
      },
    };
  }
  const diff = filtered.diff;
  // 大 diff 跳过门（方案 §4）：纯删除 → 文件数 → 变更行数 → 片数。
  // 指标用过滤后的 diff；整文件删除计入 files、不计入 dispatchFiles。
  const changeMetrics = measureDiffChangeMetrics(diff);
  if (changeMetrics !== null) {
    if (changeMetrics.dispatchFiles === 0) {
      return {
        kind: "skipped",
        skip: {
          reason: "all-files-deleted",
          message:
            `全部 ${String(changeMetrics.files)} 个变更文件均为整文件删除，` +
            `没有可检视内容（整次跳过，不派发）。`,
          metrics: changeMetrics,
        },
      };
    }
    const { maxFiles, maxChangedLines } = runtime.limits.mrSkip;
    if (maxFiles !== null && changeMetrics.files > maxFiles) {
      return {
        kind: "skipped",
        skip: {
          reason: "too-many-files",
          message:
            `过滤后有 ${String(changeMetrics.files)} 个变更文件，` +
            `超过上限 ${String(maxFiles)}（整次跳过，不派发）。`,
          maxFiles,
          metrics: changeMetrics,
        },
      };
    }
    if (
      maxChangedLines !== null &&
      changeMetrics.changedLines !== null &&
      changeMetrics.changedLines > maxChangedLines
    ) {
      return {
        kind: "skipped",
        skip: {
          reason: "too-many-changed-lines",
          message:
            `变更行数 ${String(changeMetrics.changedLines)} 超过上限 ` +
            `${String(maxChangedLines)}（整次跳过，不派发）。`,
          maxChangedLines,
          metrics: changeMetrics,
        },
      };
    }
  }
  // lite 判定（方案 §6）：整份 MR 一次；所有分片共用同一阶段档。
  // skill-only 优先（ADR-0153 决策 1）：lite 语义整体压制——不生成 lite 计划、
  // 不用 lite 分片档（10 文件/片），分片回到 maxFilesPerShard（缺省 5）。
  const liteDecision =
    input.skillOnly === true
      ? { lite: false as const }
      : decideLite(runtime.limits.lite, changeMetrics);
  // F-02：分片优先于体积门。`split.enabled=true` 且 diff 需要分片时，
  // `maxDiffChars` 不再整条跳过；片数超过 `maxShards` 按整次跳过处理
  // （在发任何模型请求之前）。只有单遍路径仍按 `maxDiffChars` 拦截。
  let shards: readonly Shard[] | null;
  try {
    shards = planReviewShards(diff, runtime.limits.split, changeMetrics, liteDecision.lite);
  } catch (error) {
    if (error instanceof TooManyShardsError) {
      return {
        kind: "skipped",
        skip: {
          reason: "too-many-shards",
          message: error.message,
          shards: error.shards,
          maxShards: error.maxShards,
          metrics: changeMetrics,
        },
      };
    }
    throw error;
  }
  if (shards === null) {
    const maxChars = runtime.limits.boundary.maxDiffChars;
    const tooLarge = diffTooLargeError(diff, maxChars);
    if (tooLarge !== undefined) {
      return {
        kind: "skipped",
        skip: {
          reason: "diff-too-large",
          message: tooLarge.message,
          diffLength: tooLarge.diffLength,
          maxChars: tooLarge.maxChars,
        },
      };
    }
  }
  const mrFilter = toMrFilterRecord(filtered);
  // MR 边界护栏（#12）：度量对象是**过滤后**的 diff。分片模式下它是整份 MR
  // 的属性，只度量 / 记账一次（每片审计不重复记）。
  const boundary = guardMrBoundary(diff, runtime.limits.boundary);
  sessionEmit(
    "shard.plan",
    {
      mode: shards === null ? "single" : "sharded",
      shardTotal: shards === null ? 1 : shards.length,
      ...(shards !== null
        ? { shards: shards.map((shard) => ({ index: shard.index, files: shard.files.length, chars: shard.chars })) }
        : {}),
      lite: liteDecision.lite,
      ...(boundary.degraded ? { boundary: boundary.mrBoundary } : {}),
    },
    { phase: "input", ...sessionScopeFields },
  );
  return {
    kind: "ready",
    startedAt,
    emit,
    runtime: effectiveRuntime,
    modelId,
    diff,
    boundary,
    ...(mrFilter !== undefined ? { mrFilter } : {}),
    lite: liteDecision.lite,
    ...(liteDecision.trigger !== undefined ? { liteTrigger: liteDecision.trigger } : {}),
    shards,
    shardTotal: shards === null ? 1 : shards.length,
  };
}

/**
 * Skill-only 的确定性口径覆写（ADR-0153 决策 2/4）：
 * - `findingScope` 默认关——Skill 可报存量 / 整文件问题；只有配置文件**显式
 *   写了** `limits.findingScope`（overridden 留痕）才尊重配置值（配置可重开）；
 * - `coverage.repair` 强制关（它是通用候选生成）。
 * 其余 limits 原样透传（split / 工具 / bash 上限沿用现有配置，Q11）。
 */
function skillOnlyRuntimeOf(
  runtime: ReviewRuntime,
  config: ConfigSnapshot | undefined,
): ReviewRuntime {
  const explicitFindingScope =
    config?.overridden.includes("limits.findingScope") === true ||
    config?.overridden.includes("limits.findingScope.enabled") === true;
  return {
    ...runtime,
    limits: {
      ...runtime.limits,
      findingScope: explicitFindingScope
        ? runtime.limits.findingScope
        : { ...runtime.limits.findingScope, enabled: false },
      coverage: {
        ...runtime.limits.coverage,
        repair: { ...runtime.limits.coverage.repair, enabled: false },
      },
    },
  };
}

interface RunDeadline {
  readonly signal?: AbortSignal;
  /** MR 硬截止时刻（epoch ms）：只有真实 MR deadline 才有 */
  readonly hardDeadlineAt?: number;
  readonly budgetMs?: number;
  dispose(): void;
}

/** MR deadline abort 后等待单遍落定的缺省宽限（ADR-0150）。 */
const DEFAULT_DEADLINE_ABORT_GRACE_MS = 5_000;

class MrHardDeadlineError extends Error {
  constructor(budgetMs: number) {
    super(`MR hard deadline exceeded after ${String(budgetMs)}ms (mrHardMs - mrWrapUpMs)`);
    this.name = "MrHardDeadlineError";
  }
}

/**
 * MR 总硬截止（ADR-0149）：`mrHardMs - mrWrapUpMs` 后 abort。
 *
 * - repo 模式不套用（组级 `groupMaxMs` 才是全仓的墙）；
 * - 注入 `now` 的确定性测试沿用 `runPasses` 的预算时钟，不在这里再起真实
 *   定时器（否则固定的 `startedAt` 会让测试一启动就超时）；
 * - 定时器 unref，run 正常结束在 `finally` 清掉。
 */
function createMrDeadline(
  input: ReviewRunInput,
  runtime: ReviewRuntime,
  startedAt: Date,
): RunDeadline {
  if (input.reviewMode === "repo" || input.now !== undefined) {
    return {
      ...(input.abortSignal !== undefined ? { signal: input.abortSignal } : {}),
      dispose: () => undefined,
    };
  }
  const budgetMs = Math.max(
    0,
    runtime.limits.timeouts.mrHardMs - runtime.limits.timeouts.mrWrapUpMs,
  );
  if (budgetMs <= 0) {
    return {
      ...(input.abortSignal !== undefined ? { signal: input.abortSignal } : {}),
      dispose: () => undefined,
    };
  }
  const controller = new AbortController();
  // 与分片路径的 `abortAt` 同源（startedAt + mrHardMs − mrWrapUpMs），
  // 让取消和“停止派发”落在同一时刻；prepare 已消耗的时间也扣掉。
  const remainingMs = Math.max(0, startedAt.getTime() + budgetMs - Date.now());
  const timer =
    remainingMs <= 0
      ? undefined
      : setTimeout(() => {
          controller.abort(new MrHardDeadlineError(budgetMs));
        }, remainingMs);
  (timer as { unref?: () => void } | undefined)?.unref?.();
  if (remainingMs <= 0) {
    controller.abort(new MrHardDeadlineError(budgetMs));
  }
  const signal =
    input.abortSignal !== undefined
      ? AbortSignal.any([input.abortSignal, controller.signal])
      : controller.signal;
  return {
    signal,
    hardDeadlineAt: startedAt.getTime() + budgetMs,
    budgetMs,
    dispose: () => {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    },
  };
}

/**
 * 单遍外层 race（ADR-0150）：deadline 到点后最多等 `graceMs`；底层仍不落定
 * 就按硬截止失败返回。底层 promise 的 rejection 由 `waited` 吞掉，避免
 * race 胜出后产生 unhandled rejection。
 */
async function executeSinglePassWithDeadline(
  context: ReviewRunContext,
  diff: string,
  deadline: RunDeadline,
  graceMs: number,
): Promise<ReviewOutcome> {
  const pass = executeSinglePass(context, diff);
  if (deadline.hardDeadlineAt === undefined) {
    return pass;
  }
  const hardDeadlineAt = deadline.hardDeadlineAt;
  const budgetMs = deadline.budgetMs ?? 0;
  const waited = pass.then(
    (value) => ({ kind: "pass" as const, value }),
    (error: unknown) => ({ kind: "error" as const, error }),
  );
  const remainingMs = Math.max(0, hardDeadlineAt + graceMs - Date.now());
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<{ kind: "timeout" }>((resolve) => {
    timer = setTimeout(() => resolve({ kind: "timeout" }), remainingMs);
    (timer as { unref?: () => void }).unref?.();
  });
  try {
    const raced = await Promise.race([waited, timeout]);
    if (raced.kind === "timeout") {
      throw new MrHardDeadlineError(budgetMs);
    }
    if (raced.kind === "error") {
      throw raced.error;
    }
    // deadline 之后才返回的“成功”不算成功：硬截止已经生效。
    if (Date.now() >= hardDeadlineAt) {
      throw new MrHardDeadlineError(budgetMs);
    }
    return raced.value;
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

/** 执行已准入的 run：`run.start` / `run.end` 只在这里发 */
async function executeReview(
  input: ReviewRunInput,
  prepared: PreparedReview,
): Promise<ReviewRunResult> {
  const {
    startedAt,
    emit,
    runtime,
    modelId,
    diff,
    boundary,
    mrFilter,
    lite,
    liteTrigger,
    shards,
    shardTotal,
  } = prepared;
  // MR 总硬截止（ADR-0149）：单遍与分片共用。分片路径的 `runPasses` 还会在
  // 同一时刻停止派发；这里额外把 signal 传到 Agent / one-shot，确保在飞请求
  // 真正停下，而不是只丢弃 Promise。repo 模式由组级 `groupMaxMs` 管，不套用。
  const deadline = createMrDeadline(input, runtime, startedAt);
  emit({
    kind: "run",
    state: "start",
    caseId: input.caseId,
    model: modelId,
    startedAt: startedAt.toISOString(),
    ...(shards !== null ? { shards: { total: shardTotal } } : {}),
  });
  sessionEmit(
    "run.start",
    {
      caseId: input.caseId,
      model: modelId,
      startedAt: startedAt.toISOString(),
      ...(shards !== null ? { shardTotal } : {}),
      lite,
      ...(liteTrigger !== undefined ? { liteTrigger } : {}),
      ...(input.skillOnly === true ? { skillOnly: true } : {}),
    },
    {
      ...(input.sessionGroup !== undefined ? { group: input.sessionGroup } : {}),
      ...(input.sessionAttempt !== undefined ? { attempt: input.sessionAttempt } : {}),
    },
  );

  try {
    // 侧别判定在首遍之前（旁路观测，永不抛错）：模型看到什么内容取决于它，
    // 但判定本身不改请求字节、不改退出码，只进 ReviewRunResult 供 CLI 提醒。
    const repoSnapshotSide = await detectRepoSnapshotSide({
      repoPath: input.repoPath,
      diff: input.diff,
    });
    // 规则包装载在 `run.start` 之后、首遍之前：保持既有 stderr 时序。
    const context = await buildRunContext(input, {
      startedAt,
      runtime,
      modelId,
      emit,
      boundary,
      ...(mrFilter !== undefined ? { mrFilter } : {}),
      ...(lite ? { lite: true } : {}),
      ...(liteTrigger !== undefined ? { liteTrigger } : {}),
      repoSnapshotSide,
      ...(deadline.signal !== undefined ? { abortSignal: deadline.signal } : {}),
    });
    const outcome =
      shards === null
        ? await executeSinglePassWithDeadline(
            context,
            diff,
            deadline,
            input.deadlineAbortGraceMs ?? DEFAULT_DEADLINE_ABORT_GRACE_MS,
          )
        : await executeShardedPasses(context, shards, input.now);
    emit({
      kind: "run",
      state: "end",
      status: "ok",
      runId: outcome.runId,
      durationMs: Math.max(0, Date.now() - startedAt.getTime()),
      usage: outcome.usage,
      truncated: outcome.truncated,
      findings: summarizeFindings(outcome.findings),
      ...(shards !== null
        ? {
            shards: {
              total: shardTotal,
              ok: outcome.result.timeBudget?.completedShards ?? shardTotal,
              failed: 0,
            },
          }
        : {}),
    });
    return outcome.result;
  } catch (error) {
    if (error instanceof TimeBudgetExhaustedError) {
      // 零片完成是「预期内跳过」，不是进程失败：进度终点仍记 ok，
      // 由 runReviewOutcome 转成 mrReviewSkip。
      emit({
        kind: "run",
        state: "end",
        status: "ok",
        durationMs: Math.max(0, Date.now() - startedAt.getTime()),
        findings: { count: 0, bySeverity: { P0: 0, P1: 0, P2: 0, P3: 0 } },
        ...(shards !== null ? { shards: { total: shardTotal, ok: 0, failed: 0 } } : {}),
      });
      throw error;
    }
    emit({
      kind: "run",
      state: "end",
      status: "failed",
      durationMs: Math.max(0, Date.now() - startedAt.getTime()),
    });
    throw error;
  } finally {
    deadline.dispose();
  }
}

/**
 * 新入口（ADR-0083）：预期内的跳过以数据返回，CLI 不再靠 `catch` 分支。
 * 公开的 `runReview` 保持「跳过即抛错」的旧契约，作为兼容适配器。
 */
export async function runReviewOutcome(input: ReviewRunInput): Promise<ReviewRunOutcome> {
  const prepared = prepareReview(input);
  if (prepared.kind === "skipped") {
    return prepared;
  }
  try {
    return { kind: "reviewed", result: await executeReview(input, prepared) };
  } catch (error) {
    if (error instanceof TimeBudgetExhaustedError) {
      return { kind: "skipped", skip: error.skip };
    }
    throw error;
  }
}

function errorFromSkip(skip: ReviewSkip): Error {
  if (skip.reason === "diff-too-large") {
    return new MrDiffTooLargeError(skip.diffLength, skip.maxChars);
  }
  if (skip.reason === "no-reviewable-files") {
    return new NoReviewableFilesError(skip.droppedFiles, skip.droppedChars);
  }
  return new Error(skip.message);
}

/**
 * 单案全链入口：**先发 run 起点，再跑主体，成败都补 run 终点**（ADR-0037）。
 *
 * run 起止也是进度事件的投影（ADR-0016 三条纪律原样继承）：消费方（CLI 渲染 /
 * 上报）只看见既有留痕里已有的事实。`run.end` 的 `runId` 只在成功路径出现——
 * 它由首次模型请求时刻决定（ADR-0032），在首次请求之前失败时从未存在过。
 *
 * 分片模式（ADR-0039）：外层独占一次 `run.start` / `run.end`，并带 `shards`
 * 计数；片内事件带 `shard` 标签。单片路径整组事件不带分片字段（零字节漂移）。
 *
 * 本入口保持「预期内跳过即抛错」的公开契约（ADR-0075 / ADR-0078 的既有消费方）；
 * 需要把跳过当数据处理的调用方用 `runReviewOutcome`。
 */
export async function runReview(input: ReviewRunInput): Promise<ReviewRunResult> {
  const outcome = await runReviewOutcome(input);
  if (outcome.kind === "skipped") {
    throw errorFromSkip(outcome.skip);
  }
  return outcome.result;
}

/** 规划分片：关闭 / 未超预算时返回 null（单遍路径，零变更）。
 * lite=true 时优先使用 `maxFilesPerShardLite`（0 = 跟随 maxFilesPerShard）。 */
export function planReviewShards(
  diff: string,
  split: SplitLimits,
  metrics?: DiffChangeMetrics | null,
  lite = false,
): readonly Shard[] | null {
  if (!split.enabled) {
    return null;
  }
  // 触发条件双维度：字符超限，或可派发文件数超过每片上限。
  // 行数不可度量不影响文件维度；整文件删除已由 metrics 从 dispatchFiles 排除。
  const changeMetrics = metrics === undefined ? measureDiffChangeMetrics(diff) : metrics;
  const maxFilesPerShard =
    lite && split.maxFilesPerShardLite > 0
      ? split.maxFilesPerShardLite
      : split.maxFilesPerShard;
  const tooManyFiles =
    changeMetrics !== null && changeMetrics.dispatchFiles > maxFilesPerShard;
  if (diff.length <= split.maxShardChars && !tooManyFiles) {
    return null;
  }
  const plan: ShardPlan = planShards(diff, {
    maxShardChars: split.maxShardChars,
    maxFilesPerShard,
    maxShards: split.maxShards,
    contextSummaryChars: split.contextSummaryChars,
  });
  if (plan.shards.length > 1) {
    return plan.shards;
  }
  // 单块超预算（整份 diff 就是一个文件块）：唯一一片也是**截取片**，必须走
  // 分片路径，否则截取结果被丢弃、原始超预算 diff 会被整份发给模型（ADR-0070）。
  return plan.shards.some((shard) => shard.truncated.length > 0) ? plan.shards : null;
}

/** lite 判定（整份 MR 一次）：mode=on 恒开；auto 按 dispatchFiles / 变更行阈值 */
function decideLite(
  limits: Limits["lite"],
  metrics: DiffChangeMetrics | null,
): { readonly lite: boolean; readonly trigger?: string } {
  if (limits.mode === "on") {
    return { lite: true, trigger: "mode=on" };
  }
  if (limits.mode !== "auto" || metrics === null) {
    return { lite: false };
  }
  if (metrics.dispatchFiles > limits.minFiles) {
    return {
      lite: true,
      trigger: `dispatchFiles=${String(metrics.dispatchFiles)}>${String(limits.minFiles)}`,
    };
  }
  if (
    limits.minChangedLines > 0 &&
    metrics.changedLines !== null &&
    metrics.changedLines > limits.minChangedLines
  ) {
    return {
      lite: true,
      trigger: `changedLines=${String(metrics.changedLines)}>${String(limits.minChangedLines)}`,
    };
  }
  return { lite: false };
}

// ---------------------------------------------------------------------------
// 单遍路径（与 ADR-0039 之前的实现逐字节一致）
// ---------------------------------------------------------------------------

/**
 * 片级回调调度（ADR-0045）：旁路纪律的最后一道闸——实现方应自吞错误，这里
 * 仍防御性捕获（hook 抛错 = 实现方 bug），绝不把上报失败变成检视失败。
 */
/**
 * 单遍路径：pass 装配与执行。
 * 与分片路径共享 `runPasses`；结果构造（RunRecord / RunResult）仍由本函数独占。
 */
async function executeSinglePass(
  context: ReviewRunContext,
  diff: string,
): Promise<ReviewOutcome> {
  const executed = await runPasses(context, [{ kind: "single", diff }]);
  const first = executed[0];
  if (first === undefined) {
    throw new Error("internal: single pass produced no result");
  }
  const { pass, timing } = first;

  const result: RunResult = {
    caseId: context.caseId,
    model: context.modelId,
    findings: pass.findings,
    usage: pass.usage,
    rounds: pass.rounds,
    toolCalls: pass.toolCalls,
    audit: pass.audit,
    auditPath: pass.auditPath,
    // ADR-0088：单遍写者记录主转录路径；分片留给 shards[]。
    transcriptPath: pass.transcriptPath,
    // 域外显式降级标注（#12）：界内省键（边界内与无护栏时逐字节一致）
    ...(context.boundary.degraded ? { domainWarning: context.boundary.domainWarning } : {}),
  };
  const sessionFile = activeSessionFile();
  const record = buildRunRecord({
    source: context.source ?? "mr",
    caseId: context.caseId,
    rep: context.rep,
    model: context.modelId,
    completedAt: pass.finishedAt,
    result,
    ...(sessionFile !== undefined ? { sessionFile } : {}),
    ...(context.modelFallback !== undefined
      ? { modelFallback: context.modelFallback }
      : {}),
  });
  const recordPath = await persistRunRecord(context, record);
  return {
    result: {
      runId: pass.runId,
      record,
      recordPath,
      auditPath: pass.auditPath,
      transcriptPath: pass.transcriptPath,
      transcriptPaths: [pass.transcriptPath],
      reviewsPath: pass.reviewsPath,
      ...(pass.presentationFindings.length !== pass.findings.length
        ? { presentationFindings: pass.presentationFindings }
        : {}),
      skillByMergeKey: pass.skillByMergeKey,
      ledgerHitCount: pass.ledgerHitCount,
      modelCalls: pass.modelCalls,
      ...(pass.toolNameCounts !== undefined ? { toolNameCounts: pass.toolNameCounts } : {}),
      usageLedger: context.usageLedger,
      skillBashCalls: pass.skillBashCalls,
      ...(context.mrFilter !== undefined ? { mrFilter: context.mrFilter } : {}),
      ...(context.repoSnapshotSide !== undefined
        ? { repoSnapshotSide: context.repoSnapshotSide }
        : {}),
      coverage: pass.coverage,
      timings: {
        auditStartedAt: context.startedAt.getTime(),
        auditEndedAt: timing.lastRequestEndAt,
        interPassReportMs: timing.interPassReportMs,
        reportCallbacksMs: timing.reportCallbacksMs,
        phaseSpans: timing.phaseSpans,
      },
    },
    runId: pass.runId,
    usage: pass.usage,
    truncated: pass.audit.truncated,
    findings: pass.findings,
  };
}

/**
 * 分片路径（ADR-0039）：串行跑每片，片间执行上报回调，最后聚合。
 * 目录布局、片标签与 `startedAt` 递进由 `buildPass` 与这里共同保证。
 */
interface SkippedShard {
  readonly shard: Shard;
  readonly reason: "not-started" | "aborted";
}

interface ShardTimeBudget {
  readonly dispatchCutoffAt: number;
  readonly abortAt: number;
}

function shardTimeBudgetOf(context: ReviewRunContext): ShardTimeBudget {
  const startedAt = context.startedAt.getTime();
  const hardAt = startedAt + context.runtime.limits.timeouts.mrHardMs;
  const abortAt = hardAt - context.runtime.limits.timeouts.mrWrapUpMs;
  const dispatchCutoffAt = abortAt - context.runtime.limits.split.shardEstimateMs;
  return { dispatchCutoffAt, abortAt };
}

async function executeShardedPasses(
  context: ReviewRunContext,
  shards: readonly Shard[],
  nowInput?: () => number,
): Promise<ReviewOutcome> {
  const total = shards.length;
  const now = nowInput ?? Date.now;
  const budget = shardTimeBudgetOf(context);
  const skipped: SkippedShard[] = [];
  let dispatchStoppedAt: number | undefined;
  let abortedAt: number | undefined;
  const descriptors = shards.map((shard) => ({ kind: "shard" as const, shard, total }));
  const executed = await runPasses(context, descriptors, {
    concurrency: context.runtime.limits.split.concurrency,
    now,
    timeBudget: { ...budget, now },
    onSkipped: (descriptor, reason) => {
      if (descriptor.kind !== "shard") {
        return;
      }
      if (reason === "not-started") {
        dispatchStoppedAt ??= now();
      } else {
        abortedAt ??= now();
      }
      skipped.push({ shard: descriptor.shard, reason });
    },
  });
  if (executed.length === 0 && skipped.length > 0) {
    const files = [...new Set(skipped.flatMap((entry) => entry.shard.files))];
    throw new TimeBudgetExhaustedError({
      reason: "budget-exhausted",
      message:
        `时间预算已耗尽：0/${String(total)} 片完成，` +
        `${String(skipped.length)} 片未到达（停止派发 ${new Date(budget.dispatchCutoffAt).toISOString()}，` +
        `中止 ${new Date(budget.abortAt).toISOString()}）。整次跳过，不输出虚假结论。`,
      files,
      shards: skipped.map((entry) => entry.shard.index),
      totalShards: total,
    });
  }
  return aggregateShards(context, executed, skipped, {
    ...budget,
    ...(dispatchStoppedAt !== undefined ? { dispatchStoppedAt } : {}),
    ...(abortedAt !== undefined ? { abortedAt } : {}),
  });
}

async function aggregateShards(
  context: ReviewRunContext,
  executed: readonly ExecutedPass[],
  skipped: readonly SkippedShard[] = [],
  timeBudget?:
    | (ShardTimeBudget & {
        readonly dispatchStoppedAt?: number;
        readonly abortedAt?: number;
      })
    | undefined,
): Promise<ReviewOutcome> {
  let findings = mergeShardFindings(executed.map((entry) => entry.pass.findings));
  // 呈现层抑制（genericReview）：内容键跨片合并；reviews_all 仍用全量 findings。
  const suppressedFindingKeySet = new Set(
    executed.flatMap((entry) => entry.pass.suppressedFindingKeys),
  );
  // ADR-0157：分片合并后、reviews_all 前执行确定性全局选择（仅 MR diff 主路径）。
  const selectionPriority = reviewPriorityFor(
    context.reviewMode,
    context.runtime.limits.reviewPriority,
  );
  const verificationMetadata = mergeVerificationMetadataMaps(
    executed.map((entry) => entry.pass.verificationMetadata ?? new Map()),
    selectionPriority,
  );
  const selectionConfig = context.runtime.limits.findingSelection;
  const selectionActive =
    findingSelectionAppliesTo(context.runtime.limits.priorityExperiment, selectionPriority) &&
    selectionConfig.enabled &&
    context.reviewMode !== "repo" &&
    context.skillOnly !== true;
  let selectionAudit: FindingSelectionAudit | undefined;
  let shadowSelectedFindings: readonly Finding[] | undefined;
  if (selectionActive) {
    const selection = applyFindingSelection({
      findings,
      metadataByMergeKey: verificationMetadata,
      limits: selectionConfig,
      reviewPriority: selectionPriority,
      // 置信度门并入选择层（ADR-0157 修订 2026-12-26）：enforce 下同步移出 reviews_all。
      minConfidence: context.runtime.limits.confidence.min,
    });
    selectionAudit = selection.audit;
    if (selectionConfig.mode === "shadow") {
      shadowSelectedFindings = selection.selected;
    } else {
      findings = [...selection.selected];
    }
  }
  // RQ-25 TODO-3：呈现层高可信分层（shadow 只审计；enforce 隐藏 standard）。
  const trustTierConfig = selectionConfig.trustTier;
  const phase6Active =
    context.reviewMode !== "repo" &&
    context.skillOnly !== true &&
    phase6RefuteAppliesTo(context.runtime.limits.priorityExperiment, selectionPriority);
  const trustTierActive =
    trustTierConfig.mode !== "off" &&
    (!trustTierConfig.requireVerified || phase6Active);
  const evidenceStatusByKey = trustTierActive
    ? mergeEvidenceStatusByKey(executed.map((entry) => entry.pass.evidenceStatusByKey))
    : undefined;
  const trustTierEvaluation = trustTierActive
    ? applyTrustTier({
        findings,
        metadataByMergeKey: verificationMetadata,
        limits: trustTierConfig,
        ...(evidenceStatusByKey !== undefined ? { evidenceStatusByKey } : {}),
      })
    : undefined;
  const trustTierKeptKeySet =
    trustTierEvaluation !== undefined && trustTierConfig.mode === "enforce"
      ? new Set(trustTierEvaluation.kept.map((finding) => findingContentKey(finding)))
      : undefined;
  const presentationFindings = findings.filter(
    (finding) =>
      !suppressedFindingKeySet.has(findingContentKey(finding)) &&
      (trustTierKeptKeySet === undefined ||
        trustTierKeptKeySet.has(findingContentKey(finding))),
  );
  // 来源表按内容键合片（ADR-0133 / ADR-0144）：合并后的 id 已重编号，键不受影响。
  const skillByMergeKey = new Map<string, SkillAttribution>();
  for (const entry of executed) {
    for (const [key, display] of entry.pass.skillByMergeKey) {
      if (!skillByMergeKey.has(key)) {
        skillByMergeKey.set(key, display);
      }
    }
  }
  // 片来源（ADR-0152）：按片执行顺序 first-wins；任务级 reviews_all 每条带 shard。
  const originByMergeKey = new Map<string, FindingOrigin>();
  for (const entry of executed) {
    if (entry.descriptor.kind !== "shard") {
      continue;
    }
    const shard = entry.descriptor.shard.index;
    for (const finding of entry.pass.findings) {
      const key = findingMergeKey(finding);
      if (!originByMergeKey.has(key)) {
        originByMergeKey.set(key, { shard });
      }
    }
  }
  // 覆盖账本（F-01a）：各片账本合并；结果与片顺序无关。
  // 未到达片按本片 diff 补一份 not-reached(budget)，让覆盖分母完整。
  const skippedCoverage = skipped.map((entry) =>
    closeCoverage(
      buildCoverageLedger(
        entry.shard.diff,
        entry.shard.truncated.length > 0
          ? { truncated: truncatedRangesFromShardRecords(entry.shard.truncated) }
          : {},
      ),
      "budget",
    ),
  );
  const coverage = mergeCoverageLedgers([
    ...executed.map((entry) => entry.pass.coverage),
    ...skippedCoverage,
  ]);
  // 覆盖缺口补漏（F-01b）：各片补漏审计求和；未启用时整键不写。
  const coverageRepair = mergeCoverageRepairAudits(
    executed.flatMap((entry) =>
      entry.pass.audit.coverageRepair !== undefined ? [entry.pass.audit.coverageRepair] : [],
    ),
  );
  const candidateCompleteness = mergeCandidateCompletenessAudits(
    executed.flatMap((entry) =>
      entry.pass.audit.candidateCompleteness !== undefined
        ? [entry.pass.audit.candidateCompleteness]
        : [],
    ),
  );
  // 单文件超预算截取留痕（ADR-0070）：片序 → 块序，无截取时为空数组
  const shardTruncation = executed.flatMap((entry) =>
    entry.descriptor.kind === "shard" ? entry.descriptor.shard.truncated : [],
  );

  let usage = ZERO_USAGE;
  let toolCalls = 0;
  let rounds = 0;
  let truncated = false;
  let ledgerHitCount = 0;
  let modelCalls = 0;
  let skillBashCalls = 0;
  const truncationReasons: string[] = [];
  const seenReasons = new Set<string>();
  const skillPassLog: RuleSkillPassRecord[] = [];
  // 解析失败留痕（P1）：聚合审计不重复承载正文，但失败诊断要留下——
  // 否则分片路径的 stderr 提示无从取数（成功 run 仍为空数组，零漂移）。
  const phaseParseFailures: PhaseRecord[] = [];
  const candidateNormalizations: CandidateNormalizationRecord[] = [];
  let tipsFormat: TipsFormatAudit | undefined;
  const rejectionCounts: Record<RejectionStage, number> = {
    SCHEMA_INVALID: 0,
    NO_EVIDENCE: 0,
    EVIDENCE_UNGROUNDED: 0,
    VERIFICATION_FAILED: 0,
    OUT_OF_SCOPE: 0,
    DUPLICATE_ID: 0,
  };
  const evidenceGroundingCounts = {
    checked: 0,
    grounded: 0,
    unverified: 0,
    unverifiable: 0,
    dropped: 0,
  };
  let evidenceGroundingMode: "warn" | "drop" | undefined;
  let genericReview: RunAudit["genericReview"];
  let verificationAudit: VerificationAudit | undefined;
  let fileCoverage: FileCoverageAudit | undefined;

  for (const { pass } of executed) {
    usage = addUsage(usage, pass.usage);
    genericReview = mergeGenericReviewSuppressions(genericReview, pass.audit.genericReview);
    if (pass.audit.fileCoverage !== undefined) {
      const current = pass.audit.fileCoverage;
      fileCoverage =
        fileCoverage === undefined
          ? current
          : {
              source: "model",
              items: [...fileCoverage.items, ...current.items],
              missingFiles: [...fileCoverage.missingFiles, ...current.missingFiles],
              stillMissing: [...fileCoverage.stillMissing, ...current.stillMissing],
              skipped: [...fileCoverage.skipped, ...current.skipped],
              retried: fileCoverage.retried || current.retried,
              unknownFiles: [...fileCoverage.unknownFiles, ...current.unknownFiles],
              duplicateFiles: [...fileCoverage.duplicateFiles, ...current.duplicateFiles],
              invalidEntries: fileCoverage.invalidEntries + current.invalidEntries,
            };
    }
    toolCalls += pass.toolCalls;
    rounds = Math.max(rounds, pass.rounds);
    truncated = truncated || pass.audit.truncated;
    ledgerHitCount += pass.ledgerHitCount;
    modelCalls += pass.modelCalls;
    skillBashCalls += pass.skillBashCalls;
    for (const reason of pass.audit.truncationReasons) {
      if (!seenReasons.has(reason)) {
        seenReasons.add(reason);
        truncationReasons.push(reason);
      }
    }
    // 只聚合带解析失败的相位记录（诊断，不是正文）
    for (const phaseRecord of pass.audit.phaseLog) {
      if (phaseRecord.parseFailure !== undefined) {
        phaseParseFailures.push(phaseRecord);
      }
    }
    // 候选字段修复 / 拦截计数：片级诊断，聚合层保留（账目闭合）
    candidateNormalizations.push(...(pass.audit.candidateNormalizations ?? []));
    tipsFormat = mergeTipsFormatAudits(tipsFormat, pass.audit.tipsFormat);
    for (const [stage, count] of Object.entries(pass.audit.rejectionCounts ?? {})) {
      rejectionCounts[stage as RejectionStage] += count;
    }
    if (pass.audit.verification !== undefined) {
      const current = pass.audit.verification;
      verificationAudit =
        verificationAudit === undefined
          ? current
          : {
              contextMode: current.contextMode,
              contextTruncated:
                verificationAudit.contextTruncated || current.contextTruncated,
              budgetExhausted: verificationAudit.budgetExhausted || current.budgetExhausted,
              candidates: verificationAudit.candidates + current.candidates,
              light: verificationAudit.light + current.light,
              deep: verificationAudit.deep + current.deep,
              toolBudget: verificationAudit.toolBudget + current.toolBudget,
              toolCalls: verificationAudit.toolCalls + current.toolCalls,
              verdicts: [...verificationAudit.verdicts, ...current.verdicts],
            };
    }
    if (pass.audit.evidenceGrounding !== undefined) {
      evidenceGroundingMode = pass.audit.evidenceGrounding.mode;
      for (const key of ["checked", "grounded", "unverified", "unverifiable", "dropped"] as const) {
        evidenceGroundingCounts[key] += pass.audit.evidenceGrounding[key];
      }
    }
    // 聚合 skillPassLog：把片内 basename 重写成 runs 目录相对路径，
    // 这样 export / session 索引能直接寻址到 shards/sNN/run-… 下的转录
    const passRunDir = pass.transcriptPath !== "" ? path.dirname(pass.transcriptPath) : context.runsDir;
    for (const entry of pass.audit.skillPassLog ?? []) {
      skillPassLog.push({
        ...entry,
        ...(entry.transcriptFile !== undefined
          ? {
              transcriptFile: relativePosix(
                context.runsDir,
                path.join(passRunDir, entry.transcriptFile),
              ),
            }
          : {}),
      });
    }
  }

  if (skipped.length > 0) {
    truncated = true;
    if (!truncationReasons.includes("SHARD_NOT_REACHED")) {
      truncationReasons.push("SHARD_NOT_REACHED");
    }
  }
  const notReachedFiles = [...new Set(skipped.flatMap((entry) => entry.shard.files))];
  const timeBudgetAudit: TimeBudgetAudit | undefined =
    timeBudget === undefined || skipped.length === 0
      ? undefined
      : {
          dispatchCutoffAt: new Date(timeBudget.dispatchCutoffAt).toISOString(),
          abortAt: new Date(timeBudget.abortAt).toISOString(),
          ...(timeBudget.dispatchStoppedAt !== undefined
            ? { dispatchStoppedAt: new Date(timeBudget.dispatchStoppedAt).toISOString() }
            : {}),
          ...(timeBudget.abortedAt !== undefined
            ? { abortedAt: new Date(timeBudget.abortedAt).toISOString() }
            : {}),
          completedShards: executed.length,
          totalShards: executed.length + skipped.length,
          notReachedShards: skipped
            .filter((entry) => entry.reason === "not-started")
            .map((entry) => entry.shard.index),
          abortedShards: skipped
            .filter((entry) => entry.reason === "aborted")
            .map((entry) => entry.shard.index),
          notReachedFiles,
        };

  const finishedAt = executed.at(-1)?.pass.finishedAt ?? new Date();
  const aggRunId = executed[0]?.pass.runId;
  if (aggRunId === undefined) {
    // 防御：分片路径至少一片（planReviewShards 保证非空）
    throw new Error("internal: sharded review produced no shard results");
  }
  sessionAttachRunId(aggRunId);

  const timings: ReviewTimings = {
    auditStartedAt: context.startedAt.getTime(),
    auditEndedAt: Math.max(...executed.map((entry) => entry.timing.lastRequestEndAt)),
    interPassReportMs: executed.reduce(
      (sum, entry) => sum + entry.timing.interPassReportMs,
      0,
    ),
    reportCallbacksMs: executed.reduce(
      (sum, entry) => sum + entry.timing.reportCallbacksMs,
      0,
    ),
    phaseSpans: executed.flatMap((entry) => {
      if (entry.descriptor.kind !== "shard") {
        return entry.timing.phaseSpans;
      }
      const shardIndex = entry.descriptor.shard.index;
      return entry.timing.phaseSpans.map((span) => ({ ...span, shardIndex }));
    }),
  };

  // B-01：聚合审计的 toolCallLog 在分片路径为空；逐片统计「实际执行」的工具名。
  const shardToolNames: Record<number, Record<string, number>> = {};
  for (const entry of executed) {
    if (entry.descriptor.kind !== "shard") {
      continue;
    }
    const counts = (shardToolNames[entry.descriptor.shard.index] ??= {});
    for (const [name, count] of Object.entries(entry.pass.toolNameCounts ?? {})) {
      counts[name] = (counts[name] ?? 0) + count;
    }
  }
  const shardAudits: ShardAuditRecord[] = executed.map(({ descriptor, pass }) => {
    if (descriptor.kind !== "shard") {
      throw new Error("internal: aggregate saw a single-pass descriptor");
    }
    const shard = descriptor.shard;
    return {
      index: shard.index,
      files: shard.files.length,
      chars: shard.chars,
      filePaths: shard.files,
      runId: pass.runId,
      status: "ok",
      complete: pass.complete,
      truncated: pass.audit.truncated,
      ...(context.boundary.degraded ? { domainWarning: context.boundary.domainWarning } : {}),
      usage: pass.usage,
      rounds: pass.rounds,
      toolCalls: pass.toolCalls,
    };
  });
  for (const entry of skipped) {
    shardAudits.push({
      index: entry.shard.index,
      files: entry.shard.files.length,
      chars: entry.shard.chars,
      filePaths: entry.shard.files,
      runId: "",
      status: entry.reason === "aborted" ? "aborted" : "not-reached",
      complete: false,
      truncated: true,
      usage: ZERO_USAGE,
      rounds: 0,
      toolCalls: 0,
    });
  }
  shardAudits.sort((left, right) => left.index - right.index);

  const tipsFilter = summarizeTipsFilter(findings, context.tipsConfidenceMin);
  const severityFilter = summarizeSeverityFilter(findings, context.tipsSeverityMin);
  const audit: RunAudit = {
    // 聚合审计不重复承载正文（正文在各片审计里），只做账目；
    // 解析失败记录是诊断，聚合进来让单份审计也能解释「候选为什么丢了」。
    requests: [],
    toolCallLog: [],
    phaseLog: phaseParseFailures,
    rejections: [],
    cacheBreaks: [],
    truncated,
    truncationReasons,
    // 规则/流程 Skill 装载审计在聚合层记一次（ADR-0039 决策 4 / 7）
    ruleSkill: context.ruleSkillAudit,
    ...(context.flowSkillAudit !== undefined && context.flowSkillAudit.length > 0
      ? { flowSkill: context.flowSkillAudit }
      : {}),
    shards: shardAudits,
    coverage,
    ...(fileCoverage !== undefined ? { fileCoverage } : {}),
    ...(timeBudgetAudit !== undefined ? { timeBudget: timeBudgetAudit } : {}),
    ...(coverageRepair.enabled ? { coverageRepair } : {}),
    ...(candidateCompleteness !== undefined ? { candidateCompleteness } : {}),
    ...(shardTruncation.length > 0 ? { shardTruncation } : {}),
    ...(skillPassLog.length > 0 ? { skillPassLog } : {}),
    ...(tipsFilter !== undefined ? { tipsFilter } : {}),
    ...(severityFilter !== undefined ? { severityFilter } : {}),
    ...(verificationAudit !== undefined ? { verification: verificationAudit } : {}),
    ...(selectionAudit !== undefined ? { findingSelection: selectionAudit } : {}),
    ...(trustTierEvaluation !== undefined
      ? { trustTier: trustTierEvaluation.audit }
      : {}),
    ...(genericReview !== undefined ? { genericReview } : {}),
    ...(candidateNormalizations.length > 0 ? { candidateNormalizations } : {}),
    ...(tipsFormat !== undefined ? { tipsFormat } : {}),
    ...(Object.values(rejectionCounts).some((count) => count > 0) ? { rejectionCounts } : {}),
    ...(evidenceGroundingMode !== undefined && evidenceGroundingCounts.checked > 0
      ? { evidenceGrounding: { mode: evidenceGroundingMode, ...evidenceGroundingCounts } }
      : {}),
    // 模型替换留痕（ADR-0080）：聚合审计只记一次；无替换整键缺席
    ...(context.modelFallback !== undefined
      ? { modelFallback: context.modelFallback }
      : {}),
  };

  const auditContent = buildAuditFileContent({
    runId: aggRunId,
    caseId: context.caseId,
    model: context.modelId,
    effort: LOCKED_EFFORT_LABEL,
    startedAt: context.startedAt,
    finishedAt,
    rounds,
    toolCalls,
    usage,
    findings,
    audit,
    ...(context.boundary.degraded ? { mrBoundary: context.boundary.mrBoundary } : {}),
    ...(context.mrFilter !== undefined ? { mrFilter: context.mrFilter } : {}),
    ...(context.config !== undefined ? { config: context.config } : {}),
  });
  const auditPath = await writeAuditFile(context.auditRoot, auditContent);

  // 聚合 reviews_en.json（唯一对外真源）
  const reviewsPath = await writeReviewsEn(
    context.runsDir,
    buildReviewsExport({
      generatedAt: finishedAt,
      runId: aggRunId,
      source: context.source ?? "mr",
      caseId: context.caseId,
      rep: context.rep,
      model: context.modelId,
      // ADR-0145：只给 reviews_all 附加 skill 归属；findings / baseline 不变。
      // ADR-0152：再附加片来源（单遍路径不走这里，无 shard 键）。
      findings: attachOrigins(
        attachSkillAttribution(findings, skillByMergeKey),
        originByMergeKey,
      ),
    }),
  );
  if (shadowSelectedFindings !== undefined) {
    await writeReviewsShadowSelected(
      context.runsDir,
      selectionConfig.shadowSelectedArtifact,
      buildReviewsExport({
        generatedAt: finishedAt,
        runId: aggRunId,
        source: context.source ?? "mr",
        caseId: context.caseId,
        rep: context.rep,
        model: context.modelId,
        findings: attachOrigins(
          attachSkillAttribution(shadowSelectedFindings, skillByMergeKey),
          originByMergeKey,
        ),
      }),
    );
  }

  const result: RunResult = {
    caseId: context.caseId,
    model: context.modelId,
    findings,
    usage,
    rounds,
    toolCalls,
    audit,
    auditPath,
    ...(context.boundary.degraded ? { domainWarning: context.boundary.domainWarning } : {}),
  };
  const shardRecords: ShardRecord[] = executed.map(({ descriptor, pass }) => {
    if (descriptor.kind !== "shard") {
      throw new Error("internal: aggregate saw a single-pass descriptor");
    }
    const shard = descriptor.shard;
    return {
      index: shard.index,
      runId: pass.runId,
      files: shard.files.length,
      chars: shard.chars,
      complete: pass.complete,
      truncated: pass.audit.truncated,
      usage: pass.usage,
      rounds: pass.rounds,
      toolCalls: pass.toolCalls,
      ...(pass.transcriptPath !== ""
        ? { transcriptFile: relativePosix(context.runsDir, pass.transcriptPath) }
        : {}),
      auditFile: relativePosix(context.auditRoot, pass.auditPath),
      ...(context.boundary.degraded ? { domainWarning: context.boundary.domainWarning } : {}),
    };
  });
  const sessionFile = activeSessionFile();
  const record = buildRunRecord({
    source: context.source ?? "mr",
    caseId: context.caseId,
    rep: context.rep,
    model: context.modelId,
    completedAt: finishedAt,
    result,
    ...(sessionFile !== undefined ? { sessionFile } : {}),
    shards: shardRecords,
    ...(context.modelFallback !== undefined
      ? { modelFallback: context.modelFallback }
      : {}),
  });
  const recordPath = await persistRunRecord(context, record);

  return {
    result: {
      runId: aggRunId,
      record,
      recordPath,
      auditPath,
      transcriptPath: executed[0]?.pass.transcriptPath ?? "",
      transcriptPaths: executed.map((entry) => entry.pass.transcriptPath),
      reviewsPath,
      ...(presentationFindings.length !== findings.length ? { presentationFindings } : {}),
      ...(skillByMergeKey.size > 0 ? { skillByMergeKey } : {}),
      ledgerHitCount,
      modelCalls,
      usageLedger: context.usageLedger,
      skillBashCalls,
      ...(context.mrFilter !== undefined ? { mrFilter: context.mrFilter } : {}),
      ...(context.repoSnapshotSide !== undefined
        ? { repoSnapshotSide: context.repoSnapshotSide }
        : {}),
      ...(shardTruncation.length > 0 ? { shardTruncation } : {}),
      coverage,
      ...(timeBudgetAudit !== undefined ? { timeBudget: timeBudgetAudit } : {}),
      timings,
      ...(Object.keys(shardToolNames).length > 0 ? { shardToolNames } : {}),
    },
    runId: aggRunId,
    usage,
    truncated,
    findings,
  };
}

/** 绝对路径 → 相对基准目录的 POSIX 路径（产物可搬迁） */
function relativePosix(baseDir: string, filePath: string): string {
  return path.relative(path.resolve(baseDir), path.resolve(filePath)).split(path.sep).join("/");
}

/**
 * 记录落盘单点：persistRecord=false（执行缝模式）时内核不落盘、返回空串——
 * runner 是记录唯一写者，防双写与孤儿文件。
 */
function persistRunRecord(context: ReviewRunContext, record: RunRecord): Promise<string> {
  if (!context.persistRecord) {
    return Promise.resolve("");
  }
  // 显式 runDir（MR 分片 / Repo 组）直接写 `<runDir>/run.json`。
  return writeRunRecordAt(context.runsDir, record);
}

/**
 * findings 摘要（进度投影用）：只有条数与严重度分布。
 * 正文（title / description / evidence / 落点）**不进**进度事件——上报侧
 * 默认也只允许这一档，正文的出口永远只有 `reviews_en.json`（ADR-0037 决策 3）。
 */
function summarizeFindings(findings: readonly Finding[]): {
  readonly count: number;
  readonly bySeverity: Readonly<Record<"P0" | "P1" | "P2" | "P3", number>>;
} {
  const bySeverity: Record<"P0" | "P1" | "P2" | "P3", number> = { P0: 0, P1: 0, P2: 0, P3: 0 };
  for (const finding of findings) {
    bySeverity[finding.severity] += 1;
  }
  return { count: findings.length, bySeverity };
}
