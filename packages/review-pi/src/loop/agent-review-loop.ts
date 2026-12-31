import { Agent } from "@earendil-works/pi-agent-core";
import type { AgentMessage, StreamFn } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, FetchFunction } from "@earendil-works/pi-ai";
import type { Finding } from "../contracts/finding.js";
import type { LedgerEntry } from "../contracts/ledger.js";
import type {
  VerificationAudit,
  VerificationDepth,
  VerificationMetadata,
  VerificationVerdictRecord,
} from "../contracts/verification.js";
import {
  buildVerificationPack,
  computeVerificationDepth,
  computeVerificationToolBudget,
  metadataFromVerdict,
  shouldWarnVerificationBudget,
} from "../finding/selection.js";
import type { LlmMessage, LlmUsage } from "../contracts/llm.js";
import { buildRunId } from "../audit/audit-writer.js";
import { sessionAttachRunId, sessionEmit } from "../observability/session-record.js";
import { NO_OP_PROGRESS_SINK, type RunProgressSink } from "../contracts/progress.js";
import type {
  CandidateNormalizationRecord,
  CandidateRejection,
  CandidateRejectionCounts,
  ExplorationCoverageAudit,
  ExplorationCoverageItem,
  ExplorationDirection,
  ExplorationPlanAudit,
  ExplorationPlanItem,
  ExplorationPlanItemAudit,
  FileCoverageAudit,
  FileCoverageItem,
  GenericReviewSuppressionRecord,
  PhaseParseFailure,
  PhaseRecord,
  RetrievalCheckpointRecord,
  RejectionStage,
  RuleSkillPassRecord,
  RunAudit,
  SkillAttribution,
  SkillOnlyAuditRecord,
  ToolCallRecord,
  WireRequest,
} from "../contracts/run.js";
import type { AgentTranscriptCapture } from "../export/transcript.js";
import { applyCandidateGate, type EvidenceGateOptions } from "../gate/candidate-gate.js";
import type { TimelineShard } from "../observability/request-timeline.js";
import { normalizeCandidates } from "../gate/candidate-normalize.js";
import { mergeSkillCandidates, type SkillCandidateBatch } from "../gate/candidate-merge.js";
import type { DiffScope } from "../gate/diff-scope.js";
import { validateFinding } from "../finding/finding-schema.js";
import { findingContentKey } from "../finding/finding-key.js";
import { REVIEW_MODEL_ID, assistantText, captureWire, reviewModelOf, reviewStreamFn } from "../provider/pi-client.js";
import { reviewTurnStreamOptions } from "../provider/review-turn-policy.js";
import { piUsageToLlmUsage } from "../provider/usage-map.js";
import { thinkingExtrasFor } from "../provider/thinking-extras.js";
import { createDetachedUsageScope, type UsageScope } from "../observability/usage-ledger.js";
import { DEFAULT_REVIEW_RUNTIME, type ReviewRuntime } from "../shared/review-runtime.js";
import type { GenericReviewLimits } from "../shared/config-limits.js";
import { phase6RefuteAppliesTo, reviewPriorityFor } from "../shared/config-limits.js";
import {
  filterGenericSuggestions,
  mergeGenericReviewSuppressions,
} from "../shared/generic-review-policy.js";
import { classifyCacheBreaks } from "./cache-break.js";
import {
  MAX_TOOL_CALLS,
  TOOL_BUDGET_EXHAUSTED_SUMMARY,
  TRUNCATION_MODEL_LENGTH,
  TRUNCATION_TOOL_BUDGET,
} from "./constants.js";
import { parseCandidatesReply, parseVerificationReply, type VerificationVerdict } from "../shared/parse.js";
import { MAX_SALVAGE_INPUT_CHARS, salvageCandidatesReply, salvageVerificationReply } from "./json-salvage.js";
import {
  CANDIDATES_PHASE_INDEX,
  PHASE_COUNT,
  PHASE_ORDER,
  SCAN_PHASE_ORDER,
  SKILL_ONLY_VERIFICATION_INSTRUCTION,
  buildRefutePhase6Instruction,
  buildStageInstruction,
} from "./phases.js";
import { createRequestProgress } from "../shared/request-progress.js";
import type { CandidateRepairFn } from "./candidate-repair.js";
import {
  applyTipsFormatRepair,
  type TipsFormatRepairFn,
} from "./tips-repair.js";
import { mergeTipsFormatAudits } from "./tips-sections.js";
import { fromWireToolName } from "../tools/registry.js";
import { buildAgentTools } from "../tools/tool-adapter.js";
import { summarizeDetailLine } from "../tools/tool-progress.js";
import type { ReviewToolkit } from "../tools/toolkit.js";
import type { RuleSkill } from "../knowledge/rule-skill.js";
import { runSkillPass, type SkillPassTranscript } from "../knowledge/skill-pass.js";
import { buildSkillCandidatesBrief } from "../knowledge/skill-pass-brief.js";
import { completeOneShot, extractJsonObject } from "../provider/one-shot-llm.js";
import { parseUnifiedDiff } from "../diff/parse.js";
import {
  ToolBudget,
  type ToolBudgetCall,
  type ToolBudgetDenyReason,
} from "./tool-budget.js";

// agentLoop 钩子驱动循环（#6 P3a）：六阶段 + 工具子循环跑在
// pi-agent-core Agent 上，三个预定缝承载 review 语义——
//
// - shouldStopAfterTurn = review 状态机：工具轮恒继续（t-series 真源：预算
//   耗尽也 recall，相位只在文本回复时完结，无 force-complete）；文本轮完结
//   当前阶段（解析 + PhaseRecord 留痕），经 agent.followUp 注入下一阶段指令
//   或下一轮 phase-1 指令；complete / 轮次上界即停；
// - transformContext 不设（恒等透传）：消息前缀 append-only，Zone A/B/C
//   稳定前缀由内核时序直接保证；
// - state.tools = 八工具 AgentTool（name = wire 下划线名直达 wire function.name；
//   prepareArguments 剥未知键对齐 DSH 容忍语义——pi-ai 严格校验缝的方言对冲）。
//
// 工具预算与审计在 execute 包装层：成功执行计数跨轮不重置（失败也计入），
// 超出即返回 "Error: tool call budget exhausted"（= 审计 resultSummary =
// wire tool 消息 content，t-series 真源字节）；truncationReasons 单列
// TOOL_BUDGET_EXHAUSTED 但不翻转 truncated（截断语义只归模型输出上界）。
//
// 轮次上限（ADR-0046）：来自 `limits.loop.maxRounds`（缺省 3）。到最后一轮时
// **强制 complete**——模型说还要再审也不开新轮，本轮产出即最终结果；不产生
// `MAX_ROUNDS_REACHED` 截断（轮次上限是成本线，不是失败）。
//
// 规则 Skill（ADR-0014）：Phase 5 文本回合收尾后、Phase 6 指令注入前，顺序跑
// 各 skill 的独立检视会话（`knowledge/skill-pass.ts`）。skill 回合不进
// `phaseLog`（两者并列），候选在候选门之前跨 skill 去重，Phase 6 一次裁定。

/** 短窗口阶段回复修复注入缝（测试确定性；缺省走 completeOneShot）。 */
export type PhaseReplyRepairFn = (input: {
  readonly raw: string;
  readonly phase: string;
}) => Promise<string | undefined>;

export interface AgentReviewLoopInputs {
  readonly systemPrompt: string;
  /** 输入语义（缺省 `diff`）：repo 模式用 scan 阶段指令与阶段名。 */
  readonly reviewMode?: "diff" | "repo";
  /** lite 阶段档：从 Phase 5 开始、固定 1 轮；缺省 false = 六阶段。 */
  readonly lite?: boolean;
  /** lite 触发原因（审计用；只进 audit，不进 wire） */
  readonly liteTrigger?: string;
  /**
   * Skill-only 检视模式（ADR-0153）：不运行通用 Phase 1–5 候选生成——Skill
   * 会话种子 = 初始上下文消息，之后只跑一次 Skill 口径 Phase 6 证据核验
   * （无候选时跳过）。固定 1 轮。缺省 false = 现状（六阶段 + Skill 叠加）。
   */
  readonly skillOnly?: boolean;
  /**
   * lite 确定性探索计划（R-30）：由 run 层从本片 diff 生成，Phase 5 注入；
   * 缺省 undefined = 没有计划（只做候选择）。
   */
  readonly litePlan?: readonly ExplorationPlanItem[];
  /**
   * 路由会话键（ST-01）：由 run 层按检视单元生成（`limits.sessionAffinity`
   * 开启时）；在场时主会话与 Skill 会话的每个请求都带
   * `X-Session-Id: reviewagent-<uuid4>` 头，one-shot 修复调用同键。缺席 =
   * 不发头（零行为变化）。
   */
  readonly routingSessionId?: string;
  /** 初始上下文消息（MR 消息等 run 级组装，由调用方决定） */
  readonly initialContextMessages: readonly LlmMessage[];
  /** 本遍原始 diff（ADR-0157 VerificationPack 的候选文件 hunk 来源） */
  readonly mrDiff?: string;
  /** 八工具执行面（含 Ledger；唯一形态恒传 ledgerMode "enabled" 的 toolkit） */
  readonly toolkit: ReviewToolkit;
  /**
   * 每文件工具预算（大 diff 方案 §8）：由 run 层按片 / 组派生。
   * 缺省 undefined = 直调内核 / 测试，沿用 `maxToolCalls` 老路径。
   */
  readonly toolBudget?: ToolBudget;
  readonly apiKey: string;
  /** 网关 base URL 覆盖（配置 `reviewer.baseUrl`；缺省官方接入点） */
  readonly baseUrl?: string;
  /** 模型 id 覆盖（缺省钉住的评审模型） */
  readonly modelId?: string;
  /** 传输层注入；离线测试恒注入 fake 适配器 */
  readonly fetch?: FetchFunction;
  /**
   * 外部取消信号（ADR-0148）：触发后调 `agent.abort()`，主会话与 Skill 会话
   * 的在飞流式请求随之停下。缺省 = 不取消（内核直调 / 测试零行为变化）。
   */
  readonly abortSignal?: AbortSignal;
  /**
   * 检视运行时（ADR-0025）：输出预算 / 模型元数据 / 微限（进度与入参摘要）
   * / skill 会话超时。缺省 = 今天的缺省行为（测试与直调形态）。
   */
  readonly runtime?: ReviewRuntime;
  /** 审计投影 ledger 键（唯一形态恒投影）；缺省不投影（测试夹具用） */
  readonly includeLedgerAudit?: boolean;
  /**
   * skill 检视会话（ADR-0014）：Phase 5 文本回合结束后、Phase 6
   * 指令注入之前顺序执行。缺省 = 无 skill 会话（N=0 时主链逐字节不变）。
   */
  readonly skillPass?: SkillPassRequest;
  /**
   * 有界一次性候选修复（P1）：确定性归一化后仍 schema 非法的候选，在 Phase 6
   * 裁决前发起至多一次模型修复。缺省 = 不修复（现有测试 / 直调零漂移）。
   */
  readonly candidateRepair?: CandidateRepairFn;
  /**
   * tips 四段式格式的一次有界短修复：确定性修复后仍缺小节时，至多调用一次。
   * 缺省 = 只做确定性修复（内核直调 / 单测零漂移）。
   */
  readonly tipsFormatRepair?: TipsFormatRepairFn;
  /** 短窗口 Phase 5/6 回复修复；缺省使用真实 one-shot 调用。 */
  readonly phaseReplyRepair?: PhaseReplyRepairFn;
  /**
   * 非 diff 区域过滤（`limits.findingScope`）：由 run 层按本遍 diff 构建。
   * 缺省 undefined = 不过滤（内核直调 / 单测零漂移）。
   */
  readonly scope?: DiffScope;
  /**
   * 证据接地（F-04）：缺省 undefined = 不核对（零行为变化）。
   */
  readonly evidenceGrounding?: EvidenceGateOptions;
  /**
   * 通用检视建议类抑制（`limits.genericReview`）：缺省 undefined = 不过滤
   * （内核直调 / 单测零漂移）。只过滤主会话候选；skill 候选在之后追加，天然豁免。
   */
  readonly genericReview?: GenericReviewLimits;
  /**
   * 运行进度投影（ADR-0016）：缺省不注入 = 零输出、零行为变化。事件只投影既有
   * 留痕（阶段推进 / 请求首尾 / 工具首尾 / skill 会话首尾），不改 wire 字节、
   * 不进审计、不影响退出码。
   */
  readonly onProgress?: RunProgressSink;
  /**
   * 阶段附加段（Phase 5/6 等）：返回 undefined / 纯空白 = 不追加。
   * 只改阶段 user 消息文本，不改阶段语义、wire 工具面或 Finding schema；
   * 与测试文件提示、skill 候选清单同序追加在基础指令之后。
   */
  readonly phaseBrief?: (index: number) => string | undefined;
  /**
   * 分片标签（ADR-0076 请求时间线）：多片路径由 run 层传入，单片路径缺席。
   * 只进时间线行，不进审计 / wire 字节。
   */
  readonly shard?: TimelineShard;
  /** 统一检视会话：Repo 组 slug / attempt（缺省缺席） */
  readonly sessionGroup?: string;
  readonly sessionAttempt?: number;
  /**
   * 用量账本作用域（ADR-0066 收敛）：本 pass 的 Agent / Skill / 一次性调用
   * 统一写这里；缺席 = 直调内核 / 测试，自动建一个独立作用域。
   */
  readonly usageScope?: UsageScope;
}

/** skill 会话接线（由 run 层提供 pack 与 toolkit 工厂） */
export interface SkillPassRequest {
  /**
   * 已装载的流程/规则 Skill（执行顺序：流程在前、规则在后；降级包不跑会话）。
   * 车道由 `RuleSkill.lane` 区分。
   */
  readonly skills: readonly RuleSkill[];
  /**
   * 按 Phase-5 ledger 快照分叉八工具 toolkit。每个 skill 调用一次：skill 之间
   * 互不可见，且 skill 会话的读取不会污染主账本。`skill` 供实现方注入
   * `skillPackRoot`（review.get_file 的包内回退根）。
   */
  readonly toolkitFor: (
    seedLedgerSnapshot: readonly LedgerEntry[],
    skill: RuleSkill,
  ) => ReviewToolkit;
  /**
   * 本次 diff 命中 skill / 文档：skill 会话的通用输出契约改用模态中性证据口径。
   * 缺省 = 代码口径（既有 trace 逐字节不变）。
   */
  readonly docMode?: boolean;
  /**
   * Skill-only 检视模式（ADR-0153）：Skill 会话改走 `review.submit_candidates`
   * 提交契约（候选 + 逐文件覆盖证明）、隐藏 `review.get_diff`、适配重试措辞
   * 引导走工具。缺省 = 默认文本契约（字节不变）。
   */
  readonly skillOnly?: boolean;
  /**
   * 本片仓库相对路径集合（skill-only 覆盖证明的分母；非 skill-only 忽略）。
   */
  readonly shardFiles?: readonly string[];
}

export interface AgentReviewLoopOutcome {
  readonly findings: readonly Finding[];
  /**
   * 呈现层 findings：全量 findings 去掉通用检视建议类抑制命中的条目。
   * `reviews_all.json` / stdout 用全量；中文 tips / MCP 上报用这一份。
   */
  readonly presentationFindings: readonly Finding[];
  /** 被呈现层抑制的 finding id（`reviews_all` 仍保留）；review-pass 据此重算路径修复后的内容键 */
  readonly suppressedFindingIds: readonly string[];
  /** 累计 usage：主会话 + skill 会话（skill 的真实成本不隐藏，ADR-0014 负后果一节已明示） */
  readonly usage: LlmUsage;
  readonly rounds: number;
  /**
   * 工具调用总数：主会话 + skill 会话。`audit.toolCallLog` 只记主会话的逐项
   * 记录（skill 会话属非测量档），skill 的调用数按会话计在
   * `skillPassLog[].toolCallCount`——两个口径不互斥，各自单一。
   */
  readonly toolCalls: number;
  /**
   * 实际执行的工具调用按名计数（不含预算 / 计划 / 检索跳过的 attempt）。
   * 只进运行统计，不进审计；`toolCallLog` 含 attempt，二者不互斥。
   */
  readonly toolNameCounts?: Readonly<Record<string, number>>;
  /**
   * 规则 Skill 会话里的 `bash` 调用数（合计）。指标口径 `toolCalls` 不含 bash
   * （ADR-0014），收尾总结行单独报它；不进审计。
   */
  readonly skillBashCalls: number;
  /**
   * Context Ledger 命中总数（主会话 + skill 会话）：重复读取返回
   * "Already loaded: ctx#NNN" 引用的次数。收尾摘要用的观测值，不进审计。
   */
  readonly ledgerHitCount: number;
  /** 验证 complete 信号（= !truncated） */
  readonly complete: boolean;
  readonly audit: RunAudit;
  /** Agent 侧现场（检视转录原料，ADR-0013）：messages 快照 + 首次模型请求时刻 + 模型身份 */
  readonly transcript: AgentTranscriptCapture;
  /** 每轮 × 每 skill 的执行留痕（无 skill 会话时为空数组） */
  readonly skillPassLog: readonly RuleSkillPassRecord[];
  /**
   * Skill 来源表（ADR-0133 / ADR-0144）：内容键 → 归属（`skillName` /
   * `ruleSkillName`）。只含**存活**的 skill 候选；主会话候选不入表。无 skill
   * 会话时为空 Map。
   */
  readonly skillByMergeKey: ReadonlyMap<string, SkillAttribution>;
  /** 每个 skill 会话的独立转录原料（写盘在 run 层） */
  readonly skillTranscripts: readonly SkillPassTranscript[];
  /** ADR-0157：与 findings 同序的内部验证元数据（仅反驳式实验启用时在场） */
  readonly verificationByFinding?: readonly (VerificationMetadata | undefined)[];
}

/** 深解析阶段（0-based 指令下标）：候选与裁决的解析点 */
const VERIFICATION_PHASE_INDEX = 5;
/** Phase 5/6 解析失败时，同一会话内最多追加一次请求 */
const MAX_PHASE_PARSE_RETRIES = 1;
/** 离线 salvage 后仍失败时，短窗口 LLM 修复的 run 级上限 */
const MAX_SHORT_REPAIRS_PER_RUN = 2;

/** 有界候选修复（P1 步骤 3）：整个 run 最多 2 次修复流程（每次至多 1 次解析重发），单次最多 8 条候选 */
const MAX_REPAIR_CALLS_PER_RUN = 2;
const MAX_REPAIR_CANDIDATES_PER_CALL = 8;
/** tips 格式短修复：整个 run 至多一次（确定性修复不占这个额度） */
const MAX_TIPS_FORMAT_REPAIR_CALLS_PER_RUN = 1;

export async function runAgentReviewLoop(
  inputs: AgentReviewLoopInputs,
): Promise<AgentReviewLoopOutcome> {
  // 审计累积面（run 内顺序单写；产出时整体冻结为 readonly 投影）
  const requests: WireRequest[] = [];
  const toolCallLog: ToolCallRecord[] = [];
  const phaseLog: PhaseRecord[] = [];
  const rejections: CandidateRejection[] = [];
  const findings: Finding[] = [];
  const truncationReasons: string[] = [];
  // 用量账本作用域（ADR-0066）：本 pass 的 Agent / Skill / 一次性调用统一写这里；
  // 直调内核 / 测试没有上层账本时自动建独立作用域，audit.usage 仍从账本派生。
  const usageScope = inputs.usageScope ?? createDetachedUsageScope("loop");
  let executedToolCalls = 0;
  let attemptedToolCalls = 0;
  /** 实际执行的工具调用按名计数（B-01；不含跳过 attempt） */
  const executedToolNameCounts: Record<string, number> = {};
  let round = 1;
  // lite 从 Phase 5（0-based 4）开始；full 从 Phase 1 开始。
  // skill-only（ADR-0153）不跑主会话阶段：phaseIndex 只在 Skill 口径 Phase 6 前置位。
  let phaseIndex = inputs.lite === true ? CANDIDATES_PHASE_INDEX : 0;
  let phaseRequestCount = 0;
  let phaseSkippedToolCalls = 0;
  let phaseParseRetries = 0;
  let shortRepairCalls = 0;
  let roundCandidates: readonly unknown[] = [];
  let roundVerdicts: ReadonlyMap<string, VerificationVerdict> = new Map();
  let roundComplete = false;
  let roundRepairAttempted = false;
  // ADR-0157 反驳式核验的轮内状态
  let phase1Summary = "";
  let roundRiskClass: string | undefined;
  let roundRiskReason: string | undefined;
  let phase4Notes: string | undefined;
  let phase4ToolFacts = "";
  let roundVerificationDepths: ReadonlyMap<string, VerificationDepth> | undefined;
  let roundContextTruncated = false;
  let roundBudgetExhausted = false;
  let roundVerifierToolBudget = 0;
  let roundVerifierToolCalls = 0;
  let roundVerificationAudited = false;
  let verificationCandidates = 0;
  let verificationLight = 0;
  let verificationDeep = 0;
  let verificationToolCalls = 0;
  let verificationToolBudget = 0;
  let verificationContextTruncated = false;
  let verificationBudgetExhausted = false;
  /** 逐候选裁决明细（ADR-0157 诊断持久化；与计数同时落审计）。 */
  const verificationVerdicts: VerificationVerdictRecord[] = [];
  /** 与 findings 同序的内部验证元数据（仅反驳式实验启用时填充） */
  const verificationByFinding: (VerificationMetadata | undefined)[] = [];
  // Phase 5 六项镜头二次扫描（limits.loop.phase5Sweep）：主候选产出后再发一次
  // 补漏请求，新增候选按 (file, line, category) 与主候选合并，主候选永不被丢弃。
  let phase5SweepState: "idle" | "requested" | "completed" = "idle";
  let phase5SweepCandidates: readonly unknown[] = [];
  let emittedIds: ReadonlySet<string> = new Set();
  let emittedContentKeys: ReadonlySet<string> = new Set();
  let emittedRootKeys: ReadonlySet<string> = new Set();
  const candidateNormalizations: CandidateNormalizationRecord[] = [];
  let tipsFormatAudit: RunAudit["tipsFormat"];
  let tipsFormatRepairCalls = 0;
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
  let repairCalls = 0;
  let truncated = false;
  let complete = false;
  // 规则 Skill 会话留痕（与 phaseLog 并列，不混入相位记录）
  const skillPassLog: RuleSkillPassRecord[] = [];
  const skillTranscripts: SkillPassTranscript[] = [];
  let skillToolCalls = 0;
  let skillBashCalls = 0;
  let skillLedgerHits = 0;
  // skill-only（ADR-0153）：最早 Skill 请求时刻（firstRequestAt 的兜底来源）
  // 与 Phase 6 verifyFallback 标记。
  let earliestSkillRequestAt: Date | undefined;
  let skillOnlyVerifyFallback = false;
  let genericReviewSuppression: GenericReviewSuppressionRecord | undefined;
  let suppressedCandidates: ReadonlySet<unknown> = new Set();
  let suppressedCandidateIds: ReadonlySet<string> = new Set();
  const suppressedFindingIds = new Set<string>();
  let roundSkillBatches: readonly SkillCandidateBatch[] = [];
  /**
   * 规则 Skill 来源表（ADR-0133）：内容键 → skill 显示名（传入路径最后一层）。
   * 在 skill 候选归并处按构造打标，不依赖模型抄写的候选 id；MCP 上报据此
   * 给「skill 发现的问题」带上 skillName。主会话候选不入表。
   */
  const skillByMergeKey = new Map<string, SkillAttribution>();
  // 首次模型请求时刻（唯一新增内核仪器；不是逐请求/逐工具耗时）
  let firstRequestAt: Date | undefined;
  // 进度投影（ADR-0016）：只读既有留痕，缺省 sink = 空函数（零行为变化）
  const emitProgress = inputs.onProgress ?? NO_OP_PROGRESS_SINK;
  const requestProgress = createRequestProgress(emitProgress);
  const runtime = inputs.runtime ?? DEFAULT_REVIEW_RUNTIME;
  // 检视优先级（ADR-0155）：按路径取档；precision 恒回原阶段指令。
  // skill-only 不参与三档（优先链 skillOnly > lite > 三档）：固定 precision，
  // skill-only 的阶段指令字节与三档合入前完全一致。
  const reviewPriority =
    inputs.skillOnly === true
      ? "precision"
      : reviewPriorityFor(inputs.reviewMode, runtime.limits.reviewPriority);
  // ADR-0157：仅 MR diff 默认主路径（含 rule-skill 候选）启用；repo / skill-only bypass。
  // 是否作用于当前档位由 priorityExperiment 决定：缺省只对 precision 档启用（修订 2026-12-26）。
  const priorityExperiment = runtime.limits.priorityExperiment;
  const refuteEnabled =
    inputs.reviewMode !== "repo" &&
    inputs.skillOnly !== true &&
    phase6RefuteAppliesTo(priorityExperiment, reviewPriority);
  const verifierLimits = runtime.limits.verification;
  const refuteCleanPack = refuteEnabled && verifierLimits.contextMode === "clean-pack";
  // 轮次上限（ADR-0046）：配置驱动；最后一轮强制 complete（见 advancePhase）
  // lite 固定 1 轮（大 diff 方案 §6），不因 complete=false 续轮。
  // skill-only 固定 1 轮（ADR-0153：没有通用轮次可言）。
  const maxRounds =
    inputs.lite === true || inputs.skillOnly === true ? 1 : runtime.limits.loop.maxRounds;
  const maxToolCalls = runtime.maxToolCalls ?? MAX_TOOL_CALLS;
  const maxToolAttempts = runtime.maxToolAttempts ?? Number.POSITIVE_INFINITY;
  // 阶段压缩（ADR-0113）：compact = Phase 1+2 合并为一次请求、Phase 3 无额外
  // 上下文需求时跳过 Phase 4。缺省 off，路径与历史逐请求一致。
  const compactStages = runtime.limits.loop.stageCompression === "compact";
  // Phase 3 的 neededContext：null = 未解析/不可用 → fail-open，不跳过 Phase 4。
  let phase3NeededContext: readonly string[] | null = null;
  // 结构化探索计划（R-29 / R-30）：null = 没有有效计划 → 不设计划门。
  let phase3Plan: readonly ExplorationPlanItem[] | null =
    inputs.lite === true && inputs.litePlan !== undefined ? inputs.litePlan : null;
  let explorationPlanSource: "phase3" | "lite-deterministic" =
    inputs.lite === true && inputs.litePlan !== undefined ? "lite-deterministic" : "phase3";
  let planDeniedCalls = 0;
  let planUnplannedCalls = 0;
  const planExecutions = new Map<number, number>();
  const planBudgetDenied = new Set<number>();
  const planDisabledDenied = new Set<number>();
  let explorationPlanAudit: ExplorationPlanAudit | undefined;
  let explorationCoverageItems: readonly ExplorationCoverageItem[] | undefined;
  let explorationCoverageAudit: ExplorationCoverageAudit | undefined;
  let coverageRetryRequested = false;
  // 逐文件覆盖契约（limits.exploration.fileCoverage=enforce）：本遍 diff 生成
  // 确定性文件清单；Phase 5 必须为每个文件返回一条 fileCoverage 回执。
  const fileCoverageEnabled =
    runtime.limits.exploration.fileCoverage === "enforce" &&
    inputs.reviewMode !== "repo" &&
    inputs.skillOnly !== true;
  const fileCoverageChecklist = fileCoverageEnabled
    ? buildFileCoverageChecklist(inputs.mrDiff, inputs.litePlan)
    : [];
  const fileCoverageExpected = new Set(fileCoverageChecklist.map((item) => item.file));
  let fileCoverageItemsByFile = new Map<string, FileCoverageItem>();
  const fileCoverageUnknownFiles = new Set<string>();
  const fileCoverageDuplicateFiles = new Set<string>();
  let fileCoverageInvalidEntries = 0;
  let fileCoverageInitialMissing: readonly string[] | undefined;
  let fileCoverageRetryRequested = false;
  let fileCoverageAudit: FileCoverageAudit | undefined;
  let phase1RiskClass: string | undefined;
  // DISP 微限（ADR-0025）：进度行只在开进度时有意义；缺省值与历史行为一致
  const progressLimits = {
    argumentsSummaryChars: runtime.limits.micro.argumentsSummaryChars,
    progressDetailChars: runtime.limits.micro.progressDetailChars,
  };

  // 检索预算（F-08b）：工具层确定性护栏；上限全 0 = 关闭（默认）。
  const retrievalLimits = runtime.limits.retrieval;
  const retrievalState = {
    readsByPath: new Map<string, number>(),
    reads: 0,
    readSkips: 0,
    searchSkips: 0,
    emptySearches: 0,
    consecutiveEmptySearches: 0,
    readChars: 0,
  };
  const softRetrievalEnabled =
    retrievalLimits.softMaxReadsPerFile > 0 ||
    retrievalLimits.softCheckpointSearchCalls > 0 ||
    retrievalLimits.softCheckpointToolCalls > 0;
  const checkpointState = {
    phaseToolCalls: 0,
    phaseSearchCalls: 0,
    phaseCheckpoints: 0,
    rereadPaths: new Map<string, number>(),
    rereadHinted: new Set<string>(),
    records: [] as RetrievalCheckpointRecord[],
  };
  let enqueueSteer: (message: AgentMessage) => void = () => {
    throw new Error("internal error: steer enqueue invoked before agent construction");
  };
  const retrievalEnabled =
    retrievalLimits.maxReadsPerFile > 0 ||
    retrievalLimits.maxConsecutiveEmptySearches > 0 ||
    retrievalLimits.maxReadCharsPerRun > 0 ||
    softRetrievalEnabled;

  function filePathFromToolArguments(argumentsJson: string): string | undefined {
    try {
      const parsed = JSON.parse(argumentsJson) as { path?: unknown };
      return typeof parsed.path === "string" && parsed.path.length > 0 ? parsed.path : undefined;
    } catch {
      return undefined;
    }
  }

  function evidenceCheckpointMessage(
    kind: "evidence-search" | "evidence-tools",
    searchCalls: number,
    toolCalls: number,
  ): string {
    const reason =
      kind === "evidence-search"
        ? `本阶段已执行 ${String(searchCalls)} 次 search_code`
        : `本阶段已执行 ${String(toolCalls)} 次工具调用`;
    return [
      `证据检查点：${reason}（工具调用共 ${String(toolCalls)} 次，search_code 共 ${String(searchCalls)} 次）。`,
      "请停止扩大检索范围，优先基于当前上下文中已有证据推进本阶段；如已有足够证据，直接输出本阶段要求的 JSON。",
      "只有为核实某个具体候选或补齐明确缺口时才继续调用工具，不要重复已经执行过的搜索或读取。",
    ].join("\n");
  }

  function rereadCheckpointMessage(path: string, count: number): string {
    return [
      `证据检查点：review.get_file 已累计读取 "${path}" ${String(count)} 次。`,
      "请优先复用上下文中已经返回的内容推进；如仍需更多上下文，只请求尚未读到的具体行区间，",
      "不要再次整文件读取或重复相同区间。",
    ].join("\n");
  }

  function noteRetrievalCheckpointProgress(
    call: { readonly name: string; readonly argumentsJson: string },
    succeeded: boolean,
  ): void {
    if (!softRetrievalEnabled) {
      return;
    }
    checkpointState.phaseToolCalls += 1;
    if (call.name === "review.search_code") {
      checkpointState.phaseSearchCalls += 1;
    }
    const hints: string[] = [];
    if (
      checkpointState.phaseCheckpoints < retrievalLimits.softCheckpointMaxPerPhase &&
      ((retrievalLimits.softCheckpointSearchCalls > 0 &&
        checkpointState.phaseSearchCalls >= retrievalLimits.softCheckpointSearchCalls) ||
        (retrievalLimits.softCheckpointToolCalls > 0 &&
          checkpointState.phaseToolCalls >= retrievalLimits.softCheckpointToolCalls))
    ) {
      const kind =
        retrievalLimits.softCheckpointSearchCalls > 0 &&
        checkpointState.phaseSearchCalls >= retrievalLimits.softCheckpointSearchCalls
          ? "evidence-search"
          : "evidence-tools";
      checkpointState.phaseCheckpoints += 1;
      checkpointState.records.push({
        kind,
        phase: phaseNameOf(phaseIndex, inputs.reviewMode),
        count:
          kind === "evidence-search"
            ? checkpointState.phaseSearchCalls
            : checkpointState.phaseToolCalls,
        toolCalls: checkpointState.phaseToolCalls,
        searchCalls: checkpointState.phaseSearchCalls,
      });
      hints.push(
        evidenceCheckpointMessage(
          kind,
          checkpointState.phaseSearchCalls,
          checkpointState.phaseToolCalls,
        ),
      );
    }
    if (
      succeeded &&
      retrievalLimits.softMaxReadsPerFile > 0 &&
      call.name === "review.get_file"
    ) {
      const path = filePathFromToolArguments(call.argumentsJson);
      if (path !== undefined) {
        const count = (checkpointState.rereadPaths.get(path) ?? 0) + 1;
        checkpointState.rereadPaths.set(path, count);
        if (
          count >= retrievalLimits.softMaxReadsPerFile &&
          !checkpointState.rereadHinted.has(path)
        ) {
          checkpointState.rereadHinted.add(path);
          checkpointState.records.push({
            kind: "reread",
            phase: phaseNameOf(phaseIndex, inputs.reviewMode),
            path,
            count,
          });
          hints.push(rereadCheckpointMessage(path, count));
        }
      }
    }
    if (hints.length > 0) {
      enqueueSteer({
        role: "user",
        content: hints.join("\n\n"),
        timestamp: Date.now(),
      });
    }
  }

  /** 返回 undefined = 放行；否则为回给模型的跳过文本（并计数）。 */
  function retrievalSkip(call: { readonly name: string; readonly argumentsJson: string }): string | undefined {
    if (!retrievalEnabled) {
      return undefined;
    }
    if (call.name === "review.get_file") {
      let path = "";
      try {
        const args = JSON.parse(call.argumentsJson) as { path?: unknown };
        path = typeof args.path === "string" ? args.path : "";
      } catch {
        return undefined;
      }
      if (path === "") {
        return undefined;
      }
      const count = retrievalState.readsByPath.get(path) ?? 0;
      if (retrievalLimits.maxReadsPerFile > 0 && count >= retrievalLimits.maxReadsPerFile) {
        retrievalState.readSkips += 1;
        return `Retrieval budget: review.get_file for "${path}" already read ${String(count)} time(s) (limit ${String(retrievalLimits.maxReadsPerFile)}). Use the content already returned, or proceed with current evidence.`;
      }
      if (
        retrievalLimits.maxReadCharsPerRun > 0 &&
        retrievalState.readChars >= retrievalLimits.maxReadCharsPerRun
      ) {
        retrievalState.readSkips += 1;
        return `Retrieval budget: total get_file content limit (${String(retrievalLimits.maxReadCharsPerRun)} chars) reached. Proceed with current evidence.`;
      }
      retrievalState.readsByPath.set(path, count + 1);
      retrievalState.reads += 1;
      return undefined;
    }
    if (call.name === "review.search_code") {
      if (
        retrievalLimits.maxConsecutiveEmptySearches > 0 &&
        retrievalState.consecutiveEmptySearches >= retrievalLimits.maxConsecutiveEmptySearches
      ) {
        retrievalState.searchSkips += 1;
        return `Retrieval budget: ${String(retrievalState.consecutiveEmptySearches)} consecutive searches returned no matches. Stop searching and proceed with current evidence.`;
      }
    }
    return undefined;
  }

  function noteRetrievalResult(call: { readonly name: string }, result: string): void {
    if (!retrievalEnabled) {
      return;
    }
    if (call.name === "review.get_file") {
      retrievalState.readChars += result.length;
      return;
    }
    if (call.name === "review.search_code") {
      if (result.includes(": no matches.")) {
        retrievalState.emptySearches += 1;
        retrievalState.consecutiveEmptySearches += 1;
      } else {
        retrievalState.consecutiveEmptySearches = 0;
      }
    }
  }

  const agentTools = buildAgentTools(inputs.toolkit, {
    beforeExecute: (call) => {
      if (
        (inputs.lite === true || inputs.skillOnly === true) &&
        call.name === "review.get_diff"
      ) {
        if (phase3Plan !== null) {
          planUnplannedCalls += 1;
        }
        const text =
          inputs.skillOnly === true
            ? "Tool budget: review.get_diff is disabled in skill-only mode. Use the diff already in the initial message."
            : "Tool budget: review.get_diff is disabled in lite mode. Use the diff already in the initial message.";
        toolCallLog.push({
          name: call.name,
          argumentsJson: call.argumentsJson,
          resultSummary: text,
        });
        return { kind: "skip", text };
      }
      if (
        phase3Plan !== null &&
        (inputs.lite === true || runtime.limits.exploration.planMode === "phase3") &&
        (phaseIndex === 3 || (inputs.lite === true && phaseIndex === CANDIDATES_PHASE_INDEX))
      ) {
        const planIndex = matchExplorationPlanItem(call, phase3Plan);
        if (planIndex === undefined) {
          if (inputs.lite === true) {
            // lite 允许计划外 1-hop，不拒绝，只计入 unplanned 供审计。
            planUnplannedCalls += 1;
          } else {
            planDeniedCalls += 1;
            const text =
              "Tool call is not in the Phase 3 exploration plan. Use a planned query or proceed with current evidence.";
            toolCallLog.push({
              name: call.name,
              argumentsJson: call.argumentsJson,
              resultSummary: text,
            });
            return { kind: "skip", text };
          }
        }
      }
      if (inputs.toolBudget !== undefined) {
        const skippedByRetrieval = retrievalSkip(call);
        if (skippedByRetrieval !== undefined) {
          toolCallLog.push({
            name: call.name,
            argumentsJson: call.argumentsJson,
            resultSummary: skippedByRetrieval,
          });
          return { kind: "skip", text: skippedByRetrieval };
        }
        const budgetCall = toBudgetCall(call, phaseIndex + 1, inputs.toolBudget);
        const decision = inputs.toolBudget.admit(budgetCall);
        if (!decision.allowed) {
          phaseSkippedToolCalls += 1;
          appendReason(truncationReasons, TRUNCATION_TOOL_BUDGET);
          if (phaseIndex === 3 && phase3Plan !== null) {
            const planIndex = matchExplorationPlanItem(call, phase3Plan);
            if (planIndex !== undefined) {
              if (decision.reason === "disabled") {
                planDisabledDenied.add(planIndex);
              } else {
                planBudgetDenied.add(planIndex);
              }
            }
          }
          const text = budgetDeniedText(decision.reason ?? "total", inputs.toolBudget.snapshot());
          toolCallLog.push({
            name: call.name,
            argumentsJson: call.argumentsJson,
            resultSummary: text,
          });
          return { kind: "skip", text };
        }
        // 预算路：total / attempts 由 ToolBudget 判定；老上限不再叠加。
        attemptedToolCalls += 1;
        executedToolCalls += 1;
        executedToolNameCounts[call.name] = (executedToolNameCounts[call.name] ?? 0) + 1;
        return { kind: "run" };
      }
      if (attemptedToolCalls >= maxToolAttempts) {
        phaseSkippedToolCalls += 1;
        appendReason(truncationReasons, TRUNCATION_TOOL_BUDGET);
        toolCallLog.push({
          name: call.name,
          argumentsJson: call.argumentsJson,
          resultSummary: TOOL_BUDGET_EXHAUSTED_SUMMARY,
        });
        return { kind: "skip", text: TOOL_BUDGET_EXHAUSTED_SUMMARY };
      }
      attemptedToolCalls += 1;
      if (executedToolCalls >= maxToolCalls) {
        phaseSkippedToolCalls += 1;
        appendReason(truncationReasons, TRUNCATION_TOOL_BUDGET);
        toolCallLog.push({
          name: call.name,
          argumentsJson: call.argumentsJson,
          resultSummary: TOOL_BUDGET_EXHAUSTED_SUMMARY,
        });
        return { kind: "skip", text: TOOL_BUDGET_EXHAUSTED_SUMMARY };
      }
      const skippedByRetrieval = retrievalSkip(call);
      if (skippedByRetrieval !== undefined) {
        toolCallLog.push({
          name: call.name,
          argumentsJson: call.argumentsJson,
          resultSummary: skippedByRetrieval,
        });
        return { kind: "skip", text: skippedByRetrieval };
      }
      // 预算预约同步于检查（批内调用序即预约序）；失败不退还（防失败死循环）
      executedToolCalls += 1;
      executedToolNameCounts[call.name] = (executedToolNameCounts[call.name] ?? 0) + 1;
      return { kind: "run" };
    },
    onResult: (call, result) => {
      noteRetrievalCheckpointProgress(call, true);
      if (refuteEnabled && phaseIndex === 3 && phase4ToolFacts.length < 16_000) {
        const snippet =
          result.length > 4_000 ? `${result.slice(0, 4_000)}\n…[truncated]` : result;
        phase4ToolFacts += `${phase4ToolFacts.length > 0 ? "\n" : ""}[${call.name}] ${call.argumentsJson}\n${snippet}`;
      }
      if (phase3Plan !== null) {
        const planIndex = matchExplorationPlanItem(call, phase3Plan);
        if (planIndex !== undefined) {
          planExecutions.set(planIndex, (planExecutions.get(planIndex) ?? 0) + 1);
        }
      }
      if (inputs.toolBudget !== undefined) {
        inputs.toolBudget.record(toBudgetCall(call, phaseIndex + 1, inputs.toolBudget));
      }
      noteRetrievalResult(call, result);
      toolCallLog.push({
        name: call.name,
        argumentsJson: call.argumentsJson,
        resultSummary: result,
      });
    },
    onError: (call, text) => {
      noteRetrievalCheckpointProgress(call, false);
      // t-series 真源字节：失败前缀 "Error: " 由适配器统一产出。
      toolCallLog.push({
        name: call.name,
        argumentsJson: call.argumentsJson,
        resultSummary: text,
      });
    },
    // 进度包装（ADR-0016）：名用点分审计名；成功/失败判据与 skill 会话同源
    progress: { emit: emitProgress, limits: progressLimits },
  });

  const streamFn: StreamFn = reviewStreamFn({
    apiKey: inputs.apiKey,
    ...(inputs.fetch !== undefined ? { fetch: inputs.fetch } : {}),
    maxOutputTokens: runtime.maxOutputTokens,
    ...(runtime.contextWindow !== undefined ? { contextWindow: runtime.contextWindow } : {}),
    ...(inputs.routingSessionId !== undefined
      ? { routingSessionId: inputs.routingSessionId }
      : {}),
    ...reviewTurnStreamOptions(runtime, {
      phase: () => phaseIndex + 1,
      modelId: inputs.modelId ?? REVIEW_MODEL_ID,
    }),
    // ADR-0076：请求时间线作用域（阶段 / 轮次在请求发出时求值）
    timeline: {
      scope: () => ({
        site: "main",
        ...(inputs.shard !== undefined ? { shard: inputs.shard } : {}),
        round,
        phase: phaseNameOf(phaseIndex, inputs.reviewMode),
        phaseIndex: phaseIndex + 1,
        ...(inputs.routingSessionId !== undefined
          ? { routingSessionId: inputs.routingSessionId }
          : {}),
      }),
    },
  });

  // followUp 注入缝：shouldStopAfterTurn 闭包引用 agent，先落占位再绑定
  // （只在 agent.prompt 运行期被调用，绑定必然先于首调）
  let enqueueFollowUp: (message: AgentMessage) => void = () => {
    throw new Error("internal error: follow-up enqueue invoked before agent construction");
  };

  const model = reviewModelOf(inputs.modelId, inputs.baseUrl);
  const agent = new Agent({
    initialState: {
      systemPrompt: inputs.systemPrompt,
      model,
      messages: inputs.initialContextMessages.map(toUserMessage),
      tools: agentTools,
    },
    streamFn,
    // DSH 工具批为严格批序执行（审计记录顺序 = 批内顺序）；parallel 模式按完成序落账
    toolExecution: "sequential",
    onPayload: (payload) => {
      if (firstRequestAt === undefined) {
        firstRequestAt = new Date();
        if (
          (inputs.shard === undefined && inputs.reviewMode !== "repo") ||
          inputs.shard?.index === 1
        ) {
          sessionAttachRunId(buildRunId(firstRequestAt));
        }
      }
      const wire = auditWireCapture(payload);
      requests.push(wire);
      const requestId = requests.length;
      const sessionId = `session-${buildRunId(firstRequestAt)}`;
      sessionEmit(
        "llm.request",
        {
          model: wire.model,
          effort: wire.effort,
          messages: wire.messages,
          tools: wire.tools,
          wireBody: wire.wireBody,
        },
        {
          sessionId,
          site: "main",
          requestId,
          requestKey: `${sessionId}:r${requestId}`,
          round,
          phase: phaseNameOf(phaseIndex, inputs.reviewMode),
          ...(inputs.shard !== undefined ? { shard: inputs.shard.index } : {}),
          ...(inputs.sessionGroup !== undefined ? { group: inputs.sessionGroup } : {}),
          ...(inputs.sessionAttempt !== undefined ? { attempt: inputs.sessionAttempt } : {}),
        },
      );
      phaseRequestCount += 1;
      requestProgress.start();
    },
    shouldStopAfterTurn: (context): boolean | Promise<boolean> => {
      const message = context.message;
      const turnUsage = piUsageToLlmUsage(message.usage);
      usageScope.ledger.record({
        scope: usageScope.id,
        source: "agent",
        modelId: model.id,
        usage: turnUsage,
        attempts: 1,
        phase: phaseNameOf(phaseIndex, inputs.reviewMode),
        round,
        ...(inputs.shard !== undefined ? { shard: inputs.shard.index } : {}),
      });
      requestProgress.end(turnUsage);
      const sessionId = `session-${buildRunId(firstRequestAt!)}`;
      const requestId = requests.length;
      sessionEmit(
        "llm.response",
        {
          messageId: message.responseId ?? null,
          finish: message.stopReason,
          ...(message.errorMessage !== undefined ? { errorMessage: message.errorMessage } : {}),
          usage: turnUsage,
          contentBlocks: message.content.length,
        },
        {
          sessionId,
          site: "main",
          requestId,
          requestKey: `${sessionId}:r${requestId}`,
          round,
          phase: phaseNameOf(phaseIndex, inputs.reviewMode),
          ...(inputs.shard !== undefined ? { shard: inputs.shard.index } : {}),
          ...(inputs.sessionGroup !== undefined ? { group: inputs.sessionGroup } : {}),
          ...(inputs.sessionAttempt !== undefined ? { attempt: inputs.sessionAttempt } : {}),
        },
      );
      // 输出撞上 max_tokens 上界（思维链含在预算内时尤易发生）：不翻转控制流
      // （相位推进与 DSH 一致），但必须留痕——否则截断静默成"审 0 条"。
      if (message.stopReason === "length") {
        truncated = true;
        appendReason(truncationReasons, TRUNCATION_MODEL_LENGTH);
      }
      if (message.content.some((block) => block.type === "toolCall")) {
        return false;
      }
      return advancePhase(assistantText(message), enqueueFollowUp, context.context.messages);
    },
  });
  enqueueFollowUp = (message) => {
    agent.followUp(message);
  };
  enqueueSteer = (message) => {
    agent.steer(message);
  };

  // 外部取消（ADR-0148）：repo 组硬时限到点时 abort 在飞回合，避免组结果
  // 已记 failed、底层流却继续占用进程。监听器只活在本次 prompt 期间。
  const removeAbortListener = bindAgentAbort(inputs.abortSignal, agent);
  try {
    if (inputs.skillOnly === true) {
      // Skill-only 执行链（ADR-0153）：主会话不发 Phase 1–5 请求；
      // Skill 会话以初始上下文为种子；之后只跑一次 Skill 口径 Phase 6。
      await runSkillOnlyFlow();
    } else {
      emitPhase(phaseIndex);
      if (isSignalAborted(inputs.abortSignal)) {
        throw new Error(abortMessage(inputs.abortSignal));
      }
      await agent.prompt(phaseMessage(phaseIndex));
    }
  } finally {
    removeAbortListener();
  }
  if (isSignalAborted(inputs.abortSignal)) {
    throw new Error(abortMessage(inputs.abortSignal));
  }

  // pi-ai 对 provider 错误不 reject（resolve 出 stopReason "error" 的消息后
  // agent 即止）：缝必须显式拦截，错误永不静默成一次"成功" run。
  // skill-only 的 Phase 6 provider 错误已在 runSkillOnlyFlow 里按 verifyFallback
  // 处理（ADR-0153 决策 5），不在这里重复升级。
  if (inputs.skillOnly !== true) {
    const failed = agent.state.messages.find(
      (message: AgentMessage): message is AssistantMessage =>
        message.role === "assistant" && message.stopReason === "error",
    );
    if (failed !== undefined) {
      throw new Error(
        `检视回合失败：${failed.errorMessage ?? "provider 返回 error 停因"}`,
      );
    }
  }

  const audit: RunAudit = {
    requests,
    toolCallLog,
    phaseLog,
    ...(inputs.lite === true
      ? {
          lite: {
            enabled: true as const,
            ...(inputs.liteTrigger !== undefined ? { trigger: inputs.liteTrigger } : {}),
            skippedPhases: [1, 2, 3, 4],
            phaseProfile: "lite" as const,
            maxRounds: 1,
          },
        }
      : {}),
    ...(inputs.skillOnly === true ? { skillOnly: skillOnlyAuditRecord() } : {}),
    ...(inputs.toolBudget !== undefined
      ? { toolBudget: inputs.toolBudget.snapshot() }
      : {}),
    ...(explorationPlanAudit !== undefined
      ? { explorationPlan: explorationPlanAudit }
      : {}),
    ...(explorationCoverageAudit !== undefined
      ? { explorationCoverage: explorationCoverageAudit }
      : {}),
    ...(fileCoverageAudit !== undefined ? { fileCoverage: fileCoverageAudit } : {}),
    rejections,
    cacheBreaks: classifyCacheBreaks(requests),
    truncated,
    truncationReasons,
    ...(refuteEnabled
      ? {
          verification: {
            contextMode: verifierLimits.contextMode,
            rejectPolicy: verifierLimits.rejectPolicy,
            contextTruncated: verificationContextTruncated,
            budgetExhausted: verificationBudgetExhausted,
            candidates: verificationCandidates,
            light: verificationLight,
            deep: verificationDeep,
            toolBudget: verificationToolBudget,
            toolCalls: verificationToolCalls,
            verdicts: verificationVerdicts,
          } satisfies VerificationAudit,
        }
      : {}),
    ...(inputs.includeLedgerAudit ? { ledger: inputs.toolkit.ledger.snapshot() } : {}),
    ...(inputs.skillPass !== undefined ? { skillPassLog } : {}),
    ...(candidateNormalizations.length > 0 ? { candidateNormalizations } : {}),
    ...(tipsFormatAudit !== undefined ? { tipsFormat: tipsFormatAudit } : {}),
    ...(totalRejections(rejectionCounts) > 0 ? { rejectionCounts } : {}),
    ...(genericReviewSuppression !== undefined ? { genericReview: genericReviewSuppression } : {}),
    ...(inputs.evidenceGrounding !== undefined && evidenceGroundingCounts.checked > 0
      ? {
          evidenceGrounding: {
            mode: inputs.evidenceGrounding.mode,
            ...evidenceGroundingCounts,
          },
        }
      : {}),
    ...(retrievalEnabled
      ? {
          retrievalBudget: {
            ...retrievalLimits,
            reads: retrievalState.reads,
            readSkips: retrievalState.readSkips,
            searchSkips: retrievalState.searchSkips,
            emptySearches: retrievalState.emptySearches,
            readChars: retrievalState.readChars,
            ...(checkpointState.records.length > 0
              ? { checkpoints: [...checkpointState.records] }
              : {}),
          },
        }
      : {}),
  };
  if (firstRequestAt === undefined) {
    if (inputs.skillOnly === true) {
      // runId / firstRequestAt 取最早 Skill 请求（ADR-0153 §6.2）；
      // 走到这里仍为空 = 没有任何模型请求发生过（全部 Skill 会话失败且无请求）
      if (earliestSkillRequestAt === undefined) {
        throw new Error("skill-only 运行没有发出任何模型请求（全部 Skill 会话失败）");
      }
      firstRequestAt = earliestSkillRequestAt;
    } else {
      throw new Error("internal error: agent review loop finished without a model request");
    }
  }
  const transcript: AgentTranscriptCapture = {
    messages: [...agent.state.messages],
    firstRequestAt,
    model: { id: model.id, baseUrl: model.baseUrl },
  };
  // Agent 本体账：主会话 + Skill 会话 + 短窗口解析修复；全部来自同一 scope 的
  // 用量账本，调用方不再手工 addUsage（候选修复 / 覆盖补漏属一次性账，不进这里）。
  const usage = usageScope.ledger.aggregate({
    scope: usageScope.id,
    sources: ["agent", "skill", "reply-repair"],
  }).usage;
  const presentationFindings = findings.filter(
    (finding) => !suppressedFindingIds.has(finding.id),
  );
  return {
    findings,
    presentationFindings,
    suppressedFindingIds: [...suppressedFindingIds],
    usage,
    rounds: round,
    toolCalls: executedToolCalls + skillToolCalls,
    toolNameCounts: executedToolNameCounts,
    skillBashCalls,
    ledgerHitCount: inputs.toolkit.ledger.hitCount() + skillLedgerHits,
    // 截断优先：输出撞上界（MODEL_MAX_TOKENS_REACHED）时即使裁决 complete 也不可宣称完整
    complete: complete && !truncated,
    audit,
    transcript,
    skillPassLog,
    skillByMergeKey,
    skillTranscripts,
    ...(refuteEnabled ? { verificationByFinding } : {}),
  };

  /** 文本轮收尾当前阶段并推进；返回值即 shouldStopAfterTurn 的停止判定 */
  async function advancePhase(
    replyText: string,
    followUp: (message: AgentMessage) => void,
    seedMessages: readonly AgentMessage[],
  ): Promise<boolean> {
    let parsed = parsePhaseReply(replyText);
    let recovery: PhaseRecord["parseRecovery"];
    // 第 1 层：离线 salvage（0 token）。只修 JSON 语法，严格验收；有损恢复直接拒绝。
    if (parsed.parseFailure !== undefined && parsed.parseFailure.kind !== "truncated") {
      const salvaged = salvagePhaseReply(replyText);
      if (salvaged !== undefined) {
        parsed = parsePhaseReply(salvaged);
        if (parsed.parseFailure === undefined) {
          recovery = "offline";
        }
      }
    }
    // 第 2 层：同会话短提示重试一次；不重发阶段指令、不重跑工具检索。
    if (
      parsed.parseFailure !== undefined &&
      parsed.parseFailure.kind !== "truncated" &&
      phaseParseRetries < MAX_PHASE_PARSE_RETRIES
    ) {
      phaseParseRetries += 1;
      followUp(parseRetryMessage(phaseIndex, parsed.note));
      return false;
    }
    // 第 3 层：短窗口 LLM 修复（只发畸形回复 + schema，不带会话/diff）。
    if (
      parsed.parseFailure !== undefined &&
      parsed.parseFailure.kind !== "truncated" &&
      shortRepairCalls < MAX_SHORT_REPAIRS_PER_RUN &&
      replyText.length <= MAX_SALVAGE_INPUT_CHARS
    ) {
      shortRepairCalls += 1;
      const repaired = await shortRepairReply(replyText);
      if (repaired !== undefined) {
        parsed = parsePhaseReply(repaired);
        if (parsed.parseFailure === undefined) {
          recovery = "short-llm";
        }
      }
    }
    const recoverySource =
      recovery ??
      (phaseParseRetries > 0 && parsed.parseFailure === undefined ? "retry" : undefined);
    const notes: string[] = [];
    if (phaseSkippedToolCalls > 0) {
      notes.push(`跳过 ${String(phaseSkippedToolCalls)} 次工具调用：预算耗尽`);
    }
    if (parsed.note !== undefined) {
      notes.push(parsed.note);
    }
    // skill-only Phase 6 兜底（ADR-0153 决策 5）：恢复链走完仍拿不到 verdict →
    // 确定性接受全部存活候选（已有裁决——含显式 pass:false——保留），不静默丢。
    if (
      inputs.skillOnly === true &&
      phaseIndex === VERIFICATION_PHASE_INDEX &&
      parsed.parseFailure !== undefined
    ) {
      skillOnlyVerifyFallback = true;
      roundVerdicts = syntheticPassVerdicts(roundCandidates, roundVerdicts);
      roundComplete = true;
      notes.push("Phase 6 无裁决，回落确定性接受全部存活候选（verifyFallback）");
    }
    const isSweepReply =
      phaseIndex === CANDIDATES_PHASE_INDEX && phase5SweepState === "requested";
    const isCoverageRetryReply =
      phaseIndex === CANDIDATES_PHASE_INDEX &&
      ((inputs.lite === true && coverageRetryRequested) || fileCoverageRetryRequested);
    if (isSweepReply) {
      // 二次扫描不新增 PhaseRecord：请求数与备注并入本轮的 Deep Reasoning 记录。
      const previous = phaseLog.at(-1);
      if (previous !== undefined) {
        phaseLog[phaseLog.length - 1] = {
          ...previous,
          requestCount: phaseRequestCount,
          ...(parsed.parseFailure !== undefined ? { parseFailure: parsed.parseFailure } : {}),
          ...(notes.length > 0
            ? {
                note: [previous.note, ...notes]
                  .filter((part): part is string => part !== undefined && part.length > 0)
                  .join("; "),
              }
            : {}),
        };
      }
    } else if (isCoverageRetryReply) {
      // coverage 补全不新增 PhaseRecord：请求数并入首轮 Deep Reasoning。
      const previous = phaseLog.at(-1);
      if (previous !== undefined) {
        phaseLog[phaseLog.length - 1] = {
          ...previous,
          requestCount: phaseRequestCount,
          note: [
            previous.note,
            ...notes,
            fileCoverageEnabled
              ? "fileCoverage 缺失，已补全一次"
              : "explorationCoverage 缺失，已补全一次",
          ]
            .filter((part): part is string => part !== undefined && part.length > 0)
            .join("; "),
        };
      }
    } else {
      phaseLog.push({
        round,
        phase: phaseNameOf(phaseIndex, inputs.reviewMode),
        requestCount: phaseRequestCount,
        ...(notes.length > 0 ? { note: notes.join("; ") } : {}),
        ...(parsed.parseFailure !== undefined ? { parseFailure: parsed.parseFailure } : {}),
        ...(recoverySource !== undefined || parsed.parseFailure !== undefined
          ? {
              ...(phaseParseRetries > 0 ? { parseRetries: phaseParseRetries } : {}),
              parseRecovered: parsed.parseFailure === undefined,
              ...(recoverySource !== undefined ? { parseRecovery: recoverySource } : {}),
            }
          : {}),
      });
    }

    if (isSweepReply) {
      if (parsed.parseFailure === undefined) {
        const merged = mergeSkillCandidates({
          primary: roundCandidates,
          batches: [{ skill: "phase5-sweep", candidates: phase5SweepCandidates }],
        });
        const mergedCount = merged.mergedCounts[0] ?? 0;
        const added = phase5SweepCandidates.length - mergedCount;
        roundCandidates = merged.candidates;
        phase5SweepCandidates = [];
        phase5SweepState = "completed";
        const previous = phaseLog.at(-1);
        if (previous !== undefined) {
          phaseLog[phaseLog.length - 1] = {
            ...previous,
            note: [
              previous.note,
              `六项镜头二次扫描新增 ${String(added)} 条（合并重复 ${String(mergedCount)} 条）`,
            ]
              .filter((part): part is string => part !== undefined && part.length > 0)
              .join("; "),
          };
        }
      } else {
        // 扫描回复最终仍不可解析：不再卡住阶段机，按无新增继续。
        phase5SweepCandidates = [];
        phase5SweepState = "completed";
      }
    }

    // Phase 5 之后、Phase 6 指令之前：顺序跑 skill 检视会话（ADR-0014）。
    // 执行顺序 = 装载顺序（流程 Skill 在前、规则 Skill 在后，ADR-0144）；
    // 种子 = 主会话此刻的 messages 快照；每个 skill 分叉自己的 history 与 ledger。
    if (phaseIndex === CANDIDATES_PHASE_INDEX) {
      if (fileCoverageEnabled) {
        const missing = fileCoverageChecklist
          .map((item) => item.file)
          .filter((file) => !fileCoverageItemsByFile.has(file));
        if (!fileCoverageRetryRequested && missing.length > 0) {
          fileCoverageInitialMissing = missing;
          fileCoverageRetryRequested = true;
          followUp(fileCoverageRetryMessage(missing));
          return false;
        }
        finalizeFileCoverage();
      } else if (inputs.lite === true) {
        if (
          phase3Plan !== null &&
          !coverageRetryRequested &&
          (explorationCoverageItems === undefined || explorationCoverageItems.length === 0)
        ) {
          coverageRetryRequested = true;
          followUp(explorationCoverageRetryMessage());
          return false;
        }
        finalizeExplorationPlan();
        finalizeExplorationCoverage();
      }
      if (runtime.limits.loop.phase5Sweep && phase5SweepState === "idle") {
        phase5SweepState = "requested";
        followUp(phase5SweepMessage());
        return false;
      }
      collectGenericReviewSuppression();
      await runRoundSkillPasses(seedMessages);
      if (refuteCleanPack) {
        await runIndependentVerificationRound();
        return completeVerificationAndAdvance(followUp);
      }
    }

    // Phase 4 收尾：把计划条目的执行 / 跳过结果固化进审计（R-29）。
    if (phaseIndex === 3) {
      finalizeExplorationPlan();
    }

    if (phaseIndex < PHASE_COUNT - 1) {
      let next = phaseIndex + 1;
      if (compactStages && phaseIndex === 0) {
        recordSkippedPhase(
          1,
          `阶段压缩：Phase 2 并入 Phase 1${phase1RiskClass !== undefined ? `（riskClass=${phase1RiskClass}）` : ""}`,
        );
        next = 2;
      }
      if (
        compactStages &&
        phaseIndex === 2 &&
        phase3NeededContext !== null &&
        phase3NeededContext.length === 0
      ) {
        recordSkippedPhase(3, "阶段压缩：Phase 3 无额外上下文需求，跳过 Phase 4");
        finalizeExplorationPlan();
        next = 4;
      }
      phaseIndex = next;
      resetPhaseCounters();
      emitPhase(phaseIndex);
      followUp(phaseMessage(phaseIndex));
      return false;
    }

    // Evidence Verification 收尾：有界修复 → 候选拦截链 → 轮次决策
    return completeVerificationAndAdvance(followUp);
  }

  /** Evidence Verification 收尾：finalize → complete / maxRounds → 下一轮或停止。 */
  async function completeVerificationAndAdvance(
    followUp: (message: AgentMessage) => void,
  ): Promise<boolean> {
    await finalizeRound();
    if (complete) {
      return true;
    }
    // 最后一轮强制 complete（ADR-0046）：不再开新轮，本轮产出即最终结果。
    // 这是成本线而不是失败，不置 truncated、不写 MAX_ROUNDS_REACHED。
    if (round >= maxRounds) {
      complete = true;
      return true;
    }
    round += 1;
    phaseIndex = inputs.lite === true ? CANDIDATES_PHASE_INDEX : 0;
    resetPhaseCounters();
    phase3NeededContext = null;
    phase3Plan = null;
    explorationPlanSource = "phase3";
    planDeniedCalls = 0;
    planUnplannedCalls = 0;
    planExecutions.clear();
    planBudgetDenied.clear();
    planDisabledDenied.clear();
    explorationCoverageItems = undefined;
    explorationCoverageAudit = undefined;
    coverageRetryRequested = false;
    fileCoverageItemsByFile = new Map();
    fileCoverageUnknownFiles.clear();
    fileCoverageDuplicateFiles.clear();
    fileCoverageInvalidEntries = 0;
    fileCoverageInitialMissing = undefined;
    fileCoverageRetryRequested = false;
    fileCoverageAudit = undefined;
    phase1RiskClass = undefined;
    roundCandidates = [];
    phase5SweepState = "idle";
    phase5SweepCandidates = [];
    roundVerdicts = new Map();
    roundComplete = false;
    roundSkillBatches = [];
    resetRoundVerificationState();
    emitPhase(phaseIndex);
    followUp(phaseMessage(phaseIndex));
    return false;
  }

  /** 清空轮内验证状态（ADR-0157）。 */
  function resetRoundVerificationState(): void {
    roundRepairAttempted = false;
    phase1Summary = "";
    roundRiskClass = undefined;
    roundRiskReason = undefined;
    phase4Notes = undefined;
    phase4ToolFacts = "";
    roundVerificationDepths = undefined;
    roundContextTruncated = false;
    roundBudgetExhausted = false;
    roundVerifierToolBudget = 0;
    roundVerifierToolCalls = 0;
    roundVerificationAudited = false;
  }

  /**
   * 一轮的收口（从 advancePhase 抽出，ADR-0153）：有界候选修复 → 候选拦截链 →
   * tips 格式修复 → findings 落账。完成信号 `complete = roundComplete` 由调用方
   * 的轮次决策消费。skill-only 的空候选路径与 Phase 6 兜底路径直接调用本函数
   * （不经 advancePhase——那里需要一次模型回复作入口）。
   */
  async function finalizeRound(): Promise<void> {
    if (!roundRepairAttempted) {
      roundRepairAttempted = true;
      await maybeRepairInvalidCandidates();
    }
    if (refuteEnabled) {
      ensureRefuteDepths();
      roundVerdicts = normalizeRefuteVerdicts(roundCandidates, roundVerdicts);
      recordRoundVerificationAudit();
    }
    // 阶段六驳回策略：shadow（默认）只审计 verdict，不因 pass=false 硬丢候选；
    // 审计仍记录原始 pass/reasonCode；enforce 保持原硬丢行为。
    const gateVerdicts =
      refuteEnabled && verifierLimits.rejectPolicy === "shadow"
        ? new Map(
            [...roundVerdicts.entries()].map(([id, verdict]) => [
              id,
              verdict.pass ? verdict : { ...verdict, pass: true },
            ]),
          )
        : roundVerdicts;
    const gate = applyCandidateGate({
      candidates: roundCandidates,
      verdicts: gateVerdicts,
      emittedIds,
      emittedContentKeys,
      emittedRootKeys,
      round,
      ...(inputs.scope !== undefined ? { scope: inputs.scope } : {}),
      ...(inputs.evidenceGrounding !== undefined
        ? { evidence: inputs.evidenceGrounding }
        : {}),
    });
    const metadataForGate: (VerificationMetadata | undefined)[] = refuteEnabled
      ? gate.findings.map((_, index) => {
          const verdict = gate.acceptedVerdicts[index];
          if (verdict === undefined || verdict.synthetic === true) {
            return undefined;
          }
          const candidateId = gate.acceptedCandidateIds[index];
          const depth =
            (candidateId !== undefined
              ? roundVerificationDepths?.get(candidateId)
              : undefined) ?? "deep";
          return metadataFromVerdict(verdict, refuteEnabled ? depth : "deep");
        })
      : [];
    // tips 四段式格式：确定性修复 → 一次有界短修复；失败保留原文并留痕。
    // 放在候选门之后：只修最终会产出的 findings，不浪费在被拒候选上。
    const tipsRepair = inputs.tipsFormatRepair;
    const tipsFormat = await applyTipsFormatRepair({
      findings: gate.findings,
      round,
      ...(tipsRepair !== undefined && tipsFormatRepairCalls < MAX_TIPS_FORMAT_REPAIR_CALLS_PER_RUN
        ? {
            repair: async (request: Parameters<TipsFormatRepairFn>[0]) => {
              tipsFormatRepairCalls += 1;
              return tipsRepair(request);
            },
          }
        : {}),
    });
    tipsFormatAudit = mergeTipsFormatAudits(tipsFormatAudit, tipsFormat.audit);
    const gateFindings = tipsFormat.findings;
    if (gate.evidenceGrounding !== undefined) {
      for (const key of ["checked", "grounded", "unverified", "unverifiable", "dropped"] as const) {
        evidenceGroundingCounts[key] += gate.evidenceGrounding[key];
      }
    }
    findings.push(...gateFindings);
    if (refuteEnabled) {
      for (let index = 0; index < gateFindings.length; index += 1) {
        verificationByFinding.push(metadataForGate[index]);
      }
    }
    const suppressedFindings = gateFindings.filter((finding) =>
      suppressedCandidateIds.has(finding.id),
    );
    for (const finding of suppressedFindings) {
      suppressedFindingIds.add(finding.id);
    }
    genericReviewSuppression = mergeGenericReviewSuppressions(
      genericReviewSuppression,
      filterGenericSuggestions(suppressedFindings, inputs.genericReview).suppression,
    );
    rejections.push(...gate.rejections);
    for (const rejection of gate.rejections) {
      rejectionCounts[rejection.stage] += 1;
    }
    emittedIds = gate.emittedIds;
    emittedContentKeys = gate.emittedContentKeys;
    emittedRootKeys = gate.emittedRootKeys;
    complete = roundComplete;
  }

  /**
   * Skill-only 执行链（ADR-0153 决策 1/2/5）：
   * 1. 装载后无可用 Skill → fail fast（不回退通用检视）；
   * 2. Skill 会话以**初始上下文消息**为种子（不是 Phase 5 快照——主会话没跑过
   *    任何阶段，也没有 Phase 5 候选）；
   * 3. 全部 Skill 会话失败 → 报错（非零，不伪装成「成功 0 条」）；
   * 4. 无候选 → 跳过 Phase 6（不发请求）直接收口；
   * 5. 有候选 → 一次 Skill 口径 Phase 6（指令 = `SKILL_ONLY_VERIFICATION_INSTRUCTION`）；
   *    provider 错误 / 会话异常 → verifyFallback（确定性接受），显式 pass:false 保留；
   * 6. firstRequestAt 取最早 Skill 请求。
   */
  async function runSkillOnlyFlow(): Promise<void> {
    const usableSkills = inputs.skillPass?.skills.some(
      (skill) => skill.degradedReason === undefined && skill.name.length > 0,
    );
    if (usableSkills !== true) {
      throw new Error(
        "skill-only 运行没有可用的 Skill（未装载或全部降级）——按约定不回退通用检视",
      );
    }
    await runRoundSkillPasses(inputs.initialContextMessages.map(toUserMessage));
    if (isSignalAborted(inputs.abortSignal)) {
      throw new Error(abortMessage(inputs.abortSignal));
    }
    if (skillPassLog.length > 0 && skillPassLog.every((record) => record.status === "failed")) {
      const reasons = skillPassLog
        .map((record) => `${record.skill}: ${record.degradedReason ?? "unknown"}`)
        .join("; ");
      throw new Error(`skill-only 运行的全部 Skill 会话失败——${reasons}`);
    }
    for (const transcript of skillTranscripts) {
      const at = transcript.capture.firstRequestAt;
      if (earliestSkillRequestAt === undefined || at < earliestSkillRequestAt) {
        earliestSkillRequestAt = at;
      }
    }
    if (firstRequestAt === undefined && earliestSkillRequestAt !== undefined) {
      firstRequestAt = earliestSkillRequestAt;
    }
    if (roundCandidates.length === 0) {
      // 合法空结果：跳过 Phase 6，直接收口（audit.skillOnly 仍留痕）
      roundComplete = true;
      await finalizeRound();
      return;
    }
    phaseIndex = VERIFICATION_PHASE_INDEX;
    resetPhaseCounters();
    emitPhase(phaseIndex);
    let phase6Broken = false;
    try {
      await agent.prompt(phaseMessage(phaseIndex));
    } catch (error) {
      if (isSignalAborted(inputs.abortSignal)) {
        throw error;
      }
      phase6Broken = true;
    }
    if (!phase6Broken) {
      // provider 错误不 reject（pi-ai 语义）：显式扫描；Phase 6 按兜底处理
      phase6Broken =
        agent.state.messages.find(
          (message: AgentMessage): message is AssistantMessage =>
            message.role === "assistant" && message.stopReason === "error",
        ) !== undefined;
    }
    if (phase6Broken) {
      // verifyFallback（ADR-0153 决策 5）：确定性接受全部存活候选，不静默丢
      skillOnlyVerifyFallback = true;
      roundVerdicts = syntheticPassVerdicts(roundCandidates, roundVerdicts);
      roundComplete = true;
      phaseLog.push({
        round,
        phase: phaseNameOf(phaseIndex, inputs.reviewMode),
        requestCount: phaseRequestCount,
        note: "Phase 6 未能给出裁决（provider / 会话错误），已回落确定性接受（verifyFallback）",
      });
      await finalizeRound();
    }
    // 正常路径：Phase 6 回复经 shouldStopAfterTurn → advancePhase 完成解析与收口
  }

  /** 规范 Phase 6 裁决（ADR-0157）：低价值不硬丢、recall 保留来源语义、缺失默认 KEEP。 */
  function normalizeRefuteVerdicts(
    candidates: readonly unknown[],
    verdicts: ReadonlyMap<string, VerificationVerdict>,
  ): ReadonlyMap<string, VerificationVerdict> {
    const normalized = new Map<string, VerificationVerdict>();
    for (const [id, verdict] of verdicts) {
      const reasonCode = verdict.reasonCode ?? "none";
      const valueReason =
        reasonCode === "generic_advice" ||
        reasonCode === "style_nit" ||
        reasonCode === "low_salience" ||
        reasonCode === "duplicate_root_cause";
      if (
        !verdict.pass &&
        (valueReason || (reviewPriority === "recall" && reasonCode === "not_introduced"))
      ) {
        // 低价值不能误杀真实缺陷；recall 档不因 not_introduced 硬丢（ADR-0157）。
        normalized.set(id, { ...verdict, pass: true, coerced: true });
      } else {
        normalized.set(id, verdict);
      }
    }
    const positionalUsable = normalized.size === candidates.length;
    if (!positionalUsable) {
      const lowerKeys = new Set([...normalized.keys()].map((key) => key.toLowerCase()));
      candidates.forEach((candidate, index) => {
        const id = readCandidateId(candidate, round, index);
        if (!lowerKeys.has(id.toLowerCase())) {
          normalized.set(id, {
            pass: true,
            reason: "默认 KEEP：Phase 6 未提供该候选裁决",
            reasonCode: "none",
            synthetic: true,
          });
        }
      });
    }
    return normalized;
  }

  /** 历史对照 / 逐候选深度：缺省按候选字段与 riskClass 计算 L0 深度。 */
  function ensureRefuteDepths(): void {
    if (roundVerificationDepths !== undefined) {
      return;
    }
    const depths = new Map<string, VerificationDepth>();
    roundCandidates.forEach((candidate, index) => {
      const id = readCandidateId(candidate, round, index);
      depths.set(id, computeVerificationDepth(candidate, verifierLimits, roundRiskClass));
    });
    roundVerificationDepths = depths;
  }

  /** 每轮 Phase 6 收口时累计审计计数（只记一次）。 */
  function recordRoundVerificationAudit(): void {
    if (roundVerificationAudited) {
      return;
    }
    roundVerificationAudited = true;
    verificationCandidates += roundCandidates.length;
    let light = 0;
    roundCandidates.forEach((candidate, index) => {
      const id = readCandidateId(candidate, round, index);
      const depth = roundVerificationDepths?.get(id) ?? "deep";
      if (depth === "light") {
        light += 1;
      }
      const record =
        typeof candidate === "object" && candidate !== null && !Array.isArray(candidate)
          ? (candidate as Record<string, unknown>)
          : {};
      const verdict = roundVerdicts.get(id);
      const metadata = metadataFromVerdict(
        verdict ?? {
          pass: true,
          reason: "默认 KEEP：Phase 6 未提供该候选裁决",
          reasonCode: "none",
        },
        depth,
      );
      const confidence =
        typeof record.confidence === "number" && Number.isFinite(record.confidence)
          ? record.confidence
          : undefined;
      verificationVerdicts.push({
        id,
        round,
        ...(inputs.shard !== undefined ? { shard: inputs.shard.index } : {}),
        file: typeof record.file === "string" ? record.file : "",
        line: typeof record.line === "number" ? record.line : 0,
        title: typeof record.title === "string" ? record.title : "",
        severity: typeof record.severity === "string" ? record.severity : "",
        category: typeof record.category === "string" ? record.category : "",
        rule: typeof record.rule === "string" ? record.rule : "",
        ...(confidence !== undefined ? { confidence } : {}),
        pass: metadata.pass,
        reason: metadata.reason,
        reasonCode: metadata.reasonCode,
        counterEvidence: metadata.counterEvidence,
        ...(metadata.salience !== undefined ? { salience: metadata.salience } : {}),
        ...(metadata.duplicateOf !== undefined ? { duplicateOf: metadata.duplicateOf } : {}),
        verificationDepth: metadata.verificationDepth,
        ...(verdict?.coerced === true ? { coerced: true as const } : {}),
        ...(verdict?.synthetic === true ? { synthetic: true as const } : {}),
      });
    });
    verificationLight += light;
    verificationDeep += roundCandidates.length - light;
    verificationToolCalls += roundVerifierToolCalls;
    verificationToolBudget += roundVerifierToolBudget;
    if (roundContextTruncated) {
      verificationContextTruncated = true;
    }
    if (roundBudgetExhausted) {
      verificationBudgetExhausted = true;
    }
  }

  /** Phase 4 原始事实（工具结果优先，模型 notes 仅作低信任背景）。 */
  function composePhase4Facts(): string | undefined {
    const parts: string[] = [];
    if (phase4ToolFacts.trim().length > 0) {
      parts.push(phase4ToolFacts.trim());
    }
    if (phase4Notes !== undefined && phase4Notes.trim().length > 0) {
      parts.push(`[Phase 4 model notes (low trust background only)]\n${phase4Notes.trim()}`);
    }
    return parts.length > 0 ? parts.join("\n\n") : undefined;
  }

  /**
   * ADR-0157 独立验证会话（clean-pack）：
   * 每个 shard 每轮新建独立 Agent，种子只有 VerificationPack；复用同一 system prompt / 工具。
   */
  async function runIndependentVerificationRound(): Promise<void> {
    phaseIndex = VERIFICATION_PHASE_INDEX;
    resetPhaseCounters();
    emitPhase(phaseIndex);
    if (!roundRepairAttempted) {
      roundRepairAttempted = true;
      await maybeRepairInvalidCandidates();
    }
    if (roundCandidates.length === 0) {
      roundVerdicts = new Map();
      roundComplete = true;
      roundVerificationDepths = new Map();
      roundVerifierToolBudget = 0;
      recordRoundVerificationAudit();
      phaseLog.push({
        round,
        phase: phaseNameOf(phaseIndex, inputs.reviewMode),
        requestCount: phaseRequestCount,
        note: "无候选，跳过 Phase 6 验证",
      });
      return;
    }
    const phase4Facts = composePhase4Facts();
    const pack = buildVerificationPack({
      candidates: roundCandidates,
      diff: inputs.mrDiff ?? "",
      round,
      ...(phase1Summary.trim().length > 0 ? { prSummary: phase1Summary } : {}),
      ...(roundRiskClass !== undefined ? { riskClass: roundRiskClass } : {}),
      ...(roundRiskReason !== undefined ? { riskReason: roundRiskReason } : {}),
      ...(phase4Facts !== undefined ? { phase4Facts } : {}),
      reviewPriority,
      limits: verifierLimits,
    });
    roundVerificationDepths = pack.depthsById;
    roundContextTruncated = pack.contextTruncated;
    const diffStats = diffStatsOf(inputs.mrDiff ?? "");
    const verificationBudget = computeVerificationToolBudget({
      candidates: roundCandidates,
      depthsById: pack.depthsById,
      limits: verifierLimits,
      ...(roundRiskClass !== undefined ? { riskClass: roundRiskClass } : {}),
      round,
      files: diffStats.files,
      changedLines: diffStats.changedLines,
    });
    const effectiveBudget = verificationBudget.effectiveBudget;
    roundVerifierToolBudget = effectiveBudget;
    roundVerifierToolCalls = 0;
    roundBudgetExhausted = false;
    let verifierBudgetUsed = 0;
    let verifierSoftWarned = false;
    let steerVerifier: (message: AgentMessage) => void = () => undefined;
    const lookupCache = new Map<string, string>();

    const verifierTools = buildAgentTools(inputs.toolkit, {
      beforeExecute: (call) => {
        const skippedByRetrieval = retrievalSkip(call);
        if (skippedByRetrieval !== undefined) {
          toolCallLog.push({
            name: call.name,
            argumentsJson: call.argumentsJson,
            resultSummary: skippedByRetrieval,
          });
          return { kind: "skip", text: skippedByRetrieval };
        }
        const cacheKey = `${call.name}\0${call.argumentsJson}`;
        if (verifierLimits.shareLookupsAcrossCandidates && lookupCache.has(cacheKey)) {
          const text =
            "Already loaded: an identical lookup result is already in this verification session. Reuse it and proceed.";
          toolCallLog.push({
            name: call.name,
            argumentsJson: call.argumentsJson,
            resultSummary: text,
          });
          return { kind: "skip", text };
        }
        if (
          effectiveBudget > 0 &&
          !verifierSoftWarned &&
          shouldWarnVerificationBudget(verifierBudgetUsed, effectiveBudget)
        ) {
          verifierSoftWarned = true;
          const remaining = effectiveBudget - verifierBudgetUsed;
          steerVerifier({
            role: "user",
            content:
              `Verification tool budget notice: ${String(verifierBudgetUsed)}/${String(effectiveBudget)} calls used, ${String(remaining)} remaining. ` +
              "Stop expanding tool exploration; reuse VerificationPack and already-loaded lookups. " +
              "Output verdicts from current evidence and default KEEP when there is no concrete counter-evidence.",
            timestamp: Date.now(),
          });
        }
        if (verifierBudgetUsed >= effectiveBudget) {
          roundBudgetExhausted = true;
          const text =
            `Verification tool budget exhausted (${String(verifierBudgetUsed)}/${String(effectiveBudget)}). ` +
            "Stop tool exploration and output verdicts from current evidence; default KEEP when there is no concrete counter-evidence.";
          toolCallLog.push({
            name: call.name,
            argumentsJson: call.argumentsJson,
            resultSummary: text,
          });
          return { kind: "skip", text };
        }
        if (inputs.toolBudget !== undefined) {
          const budgetCall = toBudgetCall(call, phaseIndex + 1, inputs.toolBudget);
          const decision = inputs.toolBudget.admit(budgetCall);
          if (!decision.allowed) {
            roundBudgetExhausted = true;
            // Phase 6 验证器预算是独立验证会话的成本收口，不代表主检视 hunk 未覆盖；
            // 只记 verification.budgetExhausted，不向 run 级 truncationReasons 追加
            // TOOL_BUDGET_EXHAUSTED（否则会把该片剩余缺口误记为 budget）。
            const text = budgetDeniedText(decision.reason ?? "total", inputs.toolBudget.snapshot());
            toolCallLog.push({
              name: call.name,
              argumentsJson: call.argumentsJson,
              resultSummary: text,
            });
            return { kind: "skip", text };
          }
        }
        attemptedToolCalls += 1;
        executedToolCalls += 1;
        executedToolNameCounts[call.name] = (executedToolNameCounts[call.name] ?? 0) + 1;
        verifierBudgetUsed += 1;
        roundVerifierToolCalls += 1;
        return { kind: "run" };
      },
      onResult: (call, result) => {
        if (inputs.toolBudget !== undefined) {
          inputs.toolBudget.record(toBudgetCall(call, phaseIndex + 1, inputs.toolBudget));
        }
        noteRetrievalResult(call, result);
        toolCallLog.push({
          name: call.name,
          argumentsJson: call.argumentsJson,
          resultSummary: result,
        });
        if (verifierLimits.shareLookupsAcrossCandidates) {
          lookupCache.set(`${call.name}\0${call.argumentsJson}`, result);
        }
      },
      onError: (call, text) => {
        toolCallLog.push({
          name: call.name,
          argumentsJson: call.argumentsJson,
          resultSummary: text,
        });
      },
      progress: { emit: emitProgress, limits: progressLimits },
    });

    const verifierStreamFn: StreamFn = reviewStreamFn({
      apiKey: inputs.apiKey,
      ...(inputs.fetch !== undefined ? { fetch: inputs.fetch } : {}),
      maxOutputTokens: runtime.maxOutputTokens,
      ...(runtime.contextWindow !== undefined ? { contextWindow: runtime.contextWindow } : {}),
      ...(inputs.routingSessionId !== undefined
        ? { routingSessionId: inputs.routingSessionId }
        : {}),
      ...reviewTurnStreamOptions(runtime, {
        phase: () => 6,
        modelId: inputs.modelId ?? REVIEW_MODEL_ID,
      }),
      timeline: {
        scope: () => ({
          site: "main",
          ...(inputs.shard !== undefined ? { shard: inputs.shard } : {}),
          round,
          phase: phaseNameOf(phaseIndex, inputs.reviewMode),
          phaseIndex: phaseIndex + 1,
          ...(inputs.routingSessionId !== undefined
            ? { routingSessionId: inputs.routingSessionId }
            : {}),
        }),
      },
    });

    const verifier = new Agent({
      initialState: {
        systemPrompt: inputs.systemPrompt,
        model,
        messages: [],
        tools: verifierTools,
      },
      streamFn: verifierStreamFn,
      toolExecution: "sequential",
      onPayload: (payload) => {
        const wire = auditWireCapture(payload);
        requests.push(wire);
        const requestId = requests.length;
        const sessionId = `session-${buildRunId(firstRequestAt ?? new Date())}`;
        sessionEmit(
          "llm.request",
          {
            model: wire.model,
            effort: wire.effort,
            messages: wire.messages,
            tools: wire.tools,
            wireBody: wire.wireBody,
          },
          {
            sessionId,
            site: "main",
            requestId,
            requestKey: `${sessionId}:r${requestId}`,
            round,
            phase: phaseNameOf(phaseIndex, inputs.reviewMode),
            ...(inputs.shard !== undefined ? { shard: inputs.shard.index } : {}),
            ...(inputs.sessionGroup !== undefined ? { group: inputs.sessionGroup } : {}),
            ...(inputs.sessionAttempt !== undefined ? { attempt: inputs.sessionAttempt } : {}),
          },
        );
        phaseRequestCount += 1;
        requestProgress.start();
      },
      shouldStopAfterTurn: (context): boolean => {
        const turnUsage = piUsageToLlmUsage(context.message.usage);
        usageScope.ledger.record({
          scope: usageScope.id,
          source: "agent",
          modelId: model.id,
          usage: turnUsage,
          attempts: 1,
          phase: phaseNameOf(phaseIndex, inputs.reviewMode),
          round,
          ...(inputs.shard !== undefined ? { shard: inputs.shard.index } : {}),
        });
        requestProgress.end(turnUsage);
        const sessionId = `session-${buildRunId(firstRequestAt ?? new Date())}`;
        const requestId = requests.length;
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
            sessionId,
            site: "main",
            requestId,
            requestKey: `${sessionId}:r${requestId}`,
            round,
            phase: phaseNameOf(phaseIndex, inputs.reviewMode),
            ...(inputs.shard !== undefined ? { shard: inputs.shard.index } : {}),
            ...(inputs.sessionGroup !== undefined ? { group: inputs.sessionGroup } : {}),
            ...(inputs.sessionAttempt !== undefined ? { attempt: inputs.sessionAttempt } : {}),
          },
        );
        if (context.message.stopReason === "length") {
          truncated = true;
          appendReason(truncationReasons, TRUNCATION_MODEL_LENGTH);
        }
        return !context.message.content.some((block) => block.type === "toolCall");
      },
    });

    steerVerifier = (message) => verifier.steer(message);
    const instruction = buildRefutePhase6Instruction(reviewPriority);
    let promptMessage: AgentMessage = {
      role: "user",
      content: `${instruction}\n\nVerificationPack:\n${pack.packJson}`,
      timestamp: Date.now(),
    };
    let parsed: ReturnType<typeof parseVerificationReply> = {
      verdicts: new Map(),
      complete: false,
      failure: "empty",
    };
    let recovery: PhaseRecord["parseRecovery"];
    const notes: string[] = [];
    if (pack.contextTruncated) {
      notes.push("VerificationPack 超过上限已截断（contextTruncated=true）");
    }
    const removeVerifierAbort = bindAgentAbort(inputs.abortSignal, verifier);
    try {
      for (;;) {
        if (isSignalAborted(inputs.abortSignal)) {
          throw new Error(abortMessage(inputs.abortSignal));
        }
        await verifier.prompt(promptMessage);
        if (isSignalAborted(inputs.abortSignal)) {
          throw new Error(abortMessage(inputs.abortSignal));
        }
        const assistant = [...verifier.state.messages]
          .reverse()
          .find((message): message is AssistantMessage => message.role === "assistant");
        if (assistant !== undefined && assistant.stopReason === "error") {
          throw new Error(
            `检视回合失败：${assistant.errorMessage ?? "provider 返回 error 停因"}`,
          );
        }
        const replyText = assistant !== undefined ? assistantText(assistant) : "";
        let current = parseVerificationReply(replyText);
        if (current.failure !== undefined && current.failure !== "truncated") {
          const salvaged = salvageVerificationReply(replyText);
          if (salvaged !== undefined) {
            const reparsed = parseVerificationReply(
              JSON.stringify({ verdicts: salvaged.entries, complete: salvaged.complete }),
            );
            if (reparsed.failure === undefined) {
              current = reparsed;
              recovery = "offline";
            }
          }
        }
        if (
          current.failure !== undefined &&
          current.failure !== "truncated" &&
          phaseParseRetries < MAX_PHASE_PARSE_RETRIES
        ) {
          phaseParseRetries += 1;
          promptMessage = parseRetryMessage(VERIFICATION_PHASE_INDEX, current.note);
          continue;
        }
        if (
          current.failure !== undefined &&
          current.failure !== "truncated" &&
          shortRepairCalls < MAX_SHORT_REPAIRS_PER_RUN &&
          replyText.length <= MAX_SALVAGE_INPUT_CHARS
        ) {
          shortRepairCalls += 1;
          const repaired = await shortRepairReply(replyText);
          if (repaired !== undefined) {
            const reparsed = parseVerificationReply(repaired);
            if (reparsed.failure === undefined) {
              current = reparsed;
              recovery = recovery ?? "short-llm";
            }
          }
        }
        parsed = current;
        break;
      }
    } finally {
      removeVerifierAbort();
    }
    if (roundBudgetExhausted) {
      notes.push(
        `验证工具预算耗尽（${String(roundVerifierToolCalls)}/${String(effectiveBudget)}），未核验候选默认 KEEP`,
      );
    }
    if (parsed.note !== undefined) {
      notes.push(parsed.note);
    }
    if (parsed.failure !== undefined) {
      notes.push("Phase 6 反驳式核验未取得有效裁决，默认 KEEP 全部候选");
    }
    const recoverySource =
      recovery ??
      (phaseParseRetries > 0 && parsed.failure === undefined ? "retry" : undefined);
    phaseLog.push({
      round,
      phase: phaseNameOf(phaseIndex, inputs.reviewMode),
      requestCount: phaseRequestCount,
      ...(notes.length > 0 ? { note: notes.join("; ") } : {}),
      ...(parsed.failure !== undefined
        ? { parseFailure: { expected: "verdicts", kind: parsed.failure } }
        : {}),
      ...(recoverySource !== undefined || parsed.failure !== undefined
        ? {
            ...(phaseParseRetries > 0 ? { parseRetries: phaseParseRetries } : {}),
            parseRecovered: parsed.failure === undefined,
            ...(recoverySource !== undefined ? { parseRecovery: recoverySource } : {}),
          }
        : {}),
    });
    roundVerdicts = parsed.verdicts;
    // 无有效裁决时走默认 KEEP 兜底，不再放大为整轮重跑。
    roundComplete = parsed.failure !== undefined ? true : parsed.complete;
  }

  /** 确定性接受（ADR-0153 决策 5）：只补缺失裁决；已有裁决（含显式 pass:false）保留 */
  function syntheticPassVerdicts(
    candidates: readonly unknown[],
    existing: ReadonlyMap<string, VerificationVerdict>,
  ): ReadonlyMap<string, VerificationVerdict> {
    const merged = new Map(existing);
    candidates.forEach((candidate, index) => {
      const id = readCandidateId(candidate, round, index);
      if (!merged.has(id)) {
        merged.set(id, {
          pass: true,
          reason: "Phase 6 无裁决，确定性接受（skill-only verifyFallback）",
        });
      }
    });
    return merged;
  }

  /** skill-only 审计记录（ADR-0153 §6.2；每 Skill 的 submission/coverageMissing 在 skillPassLog） */
  function skillOnlyAuditRecord(): SkillOnlyAuditRecord {
    return {
      enabled: true,
      skippedPhases: [1, 2, 3, 4, 5],
      phaseProfile: "skill-only",
      maxRounds: 1,
      verify: "phase6",
      ...(skillOnlyVerifyFallback ? { verifyFallback: true } : {}),
      shardCount: inputs.shard?.total ?? 1,
      skillCount: skillPassLog.length,
    };
  }

  /**
   * 通用检视建议类抑制：在 Phase 5 候选归一完成后、skill 候选合并之前标记。
   *
   * 不在候选阶段丢弃——被抑制的 finding 仍进入全量真源 `reviews_all`；
   * 这里只记录命中集合，候选门之后按 id 分出 presentationFindings。
   * skill 合并时被抑制的主候选不参与去重（不进 primaryVisible），因此不会
   * 遮蔽用户规则 Skill 的候选。
   */
  function collectGenericReviewSuppression(): void {
    const filtered = filterGenericSuggestions(roundCandidates, inputs.genericReview);
    suppressedCandidates = new Set(filtered.suppressed);
    suppressedCandidateIds = new Set(
      filtered.suppressed
        .map((candidate) => candidateIdOf(candidate))
        .filter((id): id is string => id !== undefined),
    );
  }

  /** 归一化后的候选一定有 id；缺失时返回 undefined，不参与按 id 分账。 */
  function candidateIdOf(candidate: unknown): string | undefined {
    if (typeof candidate !== "object" || candidate === null) {
      return undefined;
    }
    const id = (candidate as { id?: unknown }).id;
    return typeof id === "string" && id.length > 0 ? id : undefined;
  }

  /**
   * 本轮 skill 检视会话（ADR-0014）：
   * 1. 每个 skill 一个独立 `Agent`，种子 = 主会话 Phase-5 末 messages 快照；
   * 2. 会话候选在候选门之前按同根因跨 skill 去重；
   * 3. 存活候选并入本轮候选流，Phase 6 一次裁定两批；
   * 4. 装载降级的包不跑会话；
   * 5. 流程 Skill 排在规则 Skill 之前（ADR-0144），同根因冲突时先执行者胜出。
   */
  async function runRoundSkillPasses(seedMessages: readonly AgentMessage[]): Promise<void> {
    const request = inputs.skillPass;
    if (request === undefined) {
      return;
    }
    const ledgerSnapshot = inputs.toolkit.ledger.snapshot();
    // 显示名按 skill 名预建：skill 会话记录只带 name，路径在 RuleSkill 上。
    // 流程与规则 Skill 允许同名（不同命名空间），键必须带车道。
    const displayNameBySkill = new Map<string, string>();
    const skillKey = (lane: "flow" | "rule", name: string): string => `${lane}\0${name}`;
    for (const skill of request.skills) {
      const display = skillDisplayNameOf(skill);
      if (display !== "") {
        displayNameBySkill.set(skillKey(skill.lane ?? "rule", skill.name), display);
      }
    }
    // 规则 Skill 意见的 `skillName` 取第一个流程 Skill（ADR-0144）；降级/空名
    // 的流程 Skill 没真正运行，不作为归属。
    const firstFlowSkillName = (() => {
      for (const skill of request.skills) {
        if (skill.lane === "flow" && skill.degradedReason === undefined && skill.name.length > 0) {
          const display = skillDisplayNameOf(skill);
          return display !== "" ? display : undefined;
        }
      }
      return undefined;
    })();
    const outcomes: Awaited<ReturnType<typeof runSkillPass>>[] = [];
    for (const skill of request.skills) {
      if (skill.degradedReason !== undefined || skill.name.length === 0) {
        continue;
      }
      const startedAt = Date.now();
      emitProgress({
        kind: "skill",
        state: "start",
        round,
        skill: skill.name,
        skillKind: skill.lane ?? "rule",
      });
      const outcome = await runSkillPass({
        round,
        skill,
        systemPrompt: inputs.systemPrompt,
        seedMessages,
        toolkit: request.toolkitFor(ledgerSnapshot, skill),
        apiKey: inputs.apiKey,
        ...(inputs.baseUrl !== undefined ? { baseUrl: inputs.baseUrl } : {}),
        ...(inputs.modelId !== undefined ? { modelId: inputs.modelId } : {}),
        ...(inputs.fetch !== undefined ? { fetch: inputs.fetch } : {}),
        runtime,
        ...(inputs.abortSignal !== undefined ? { abortSignal: inputs.abortSignal } : {}),
        onProgress: emitProgress,
        ...(request.docMode !== undefined ? { docMode: request.docMode } : {}),
        ...(request.skillOnly === true ? { skillOnly: true } : {}),
        ...(request.shardFiles !== undefined ? { shardFiles: request.shardFiles } : {}),
        // ST-01：Skill 会话与主会话共用 loop 输入上的同一个路由会话键（单源）
        ...(inputs.routingSessionId !== undefined
          ? { routingSessionId: inputs.routingSessionId }
          : {}),
        ...(inputs.shard !== undefined ? { shard: inputs.shard } : {}),
        ...(inputs.sessionGroup !== undefined ? { sessionGroup: inputs.sessionGroup } : {}),
        ...(inputs.sessionAttempt !== undefined ? { sessionAttempt: inputs.sessionAttempt } : {}),
      });
      emitProgress({
        kind: "skill",
        state: "end",
        round,
        skill: skill.name,
        skillKind: skill.lane ?? "rule",
        durationMs: Date.now() - startedAt,
        status: outcome.record.status,
        requestCount: outcome.record.requestCount,
        toolCallCount: outcome.record.toolCallCount,
        ...(outcome.record.degradedReason !== undefined
          ? {
              detail: summarizeDetailLine(
                outcome.record.degradedReason,
                runtime.limits.micro.progressDetailChars,
              ),
            }
          : {}),
      });
      outcomes.push(outcome);
    }
    if (outcomes.length === 0) {
      return;
    }

    const normalizedBatches = outcomes.map((outcome, index) => {
      const normalized = normalizeCandidates({
        candidates: outcome.candidates,
        round,
        idPrefix: `round-${String(round)}-skill-${String(index)}-candidate-`,
      });
      candidateNormalizations.push(...normalized.records);
      return {
        skill: outcome.record.skill,
        ...(outcome.record.kind !== undefined ? { lane: outcome.record.kind } : {}),
        candidates: normalized.candidates,
      };
    });
    // 与 normalizedBatches / survivingBatches 同序：归并只保留候选，不携带
    // 全部 skill 元数据（车道会保留），显示名在这里按批序对齐。
    const batchDisplayNames = outcomes.map(
      (outcome) =>
        displayNameBySkill.get(
          skillKey(outcome.record.kind ?? "rule", outcome.record.skill),
        ) ?? outcome.record.skill,
    );

    // 流程 Skill 优先（ADR-0144）：批次按执行顺序先占键——流程 Skill 在前、
    // 规则 Skill 在后；同车道内先执行者胜出，主候选重复最后被合并。被呈现层
    // 抑制的主候选不参与去重，追加到末尾；它们若存活，只进全量真源、不进
    // presentationFindings。
    const primaryVisible = roundCandidates.filter(
      (candidate) => !suppressedCandidates.has(candidate),
    );
    const primarySuppressed = roundCandidates.filter((candidate) =>
      suppressedCandidates.has(candidate),
    );
    const merged = mergeSkillCandidates({
      primary: primaryVisible,
      batches: normalizedBatches,
      priority: "skill",
    });
    roundCandidates = [...merged.candidates, ...primarySuppressed];
    roundSkillBatches = merged.survivingBatches;
    // 来源表（ADR-0133 / ADR-0144）：存活 skill 候选按内容键登记归属。
    // - 流程 Skill 发现的意见：skillName = 发现者；
    // - 规则 Skill 发现的意见：ruleSkillName = 规则 Skill，skillName = 第一个
    //   流程 Skill（没有流程 Skill 时缺席）；
    // - 通用主检视：不入表，两个字段都缺席。
    merged.survivingBatches.forEach((batch, index) => {
      const display = batchDisplayNames[index] ?? batch.skill;
      const lane = batch.lane ?? "rule";
      for (const candidate of batch.candidates) {
        const key = candidateContentKeyOf(candidate);
        if (key === undefined || skillByMergeKey.has(key)) {
          continue;
        }
        skillByMergeKey.set(
          key,
          lane === "flow"
            ? { skillName: display }
            : {
                ...(firstFlowSkillName !== undefined
                  ? { skillName: firstFlowSkillName }
                  : {}),
                ruleSkillName: display,
              },
        );
      }
    });
    outcomes.forEach((outcome, index) => {
      usageScope.ledger.record({
        scope: usageScope.id,
        source: "skill",
        modelId: model.id,
        usage: outcome.usage,
        attempts: 1,
        round,
        skill: outcome.record.skill,
        skillKind: outcome.record.kind ?? "rule",
        ...(inputs.shard !== undefined ? { shard: inputs.shard.index } : {}),
      });
      skillToolCalls += outcome.record.toolCallCount;
      skillBashCalls += outcome.bashCallCount;
      skillLedgerHits += outcome.ledgerHitCount;
      skillPassLog.push({ ...outcome.record, mergedCount: merged.mergedCounts[index] ?? 0 });
      if (outcome.transcript !== undefined) {
        skillTranscripts.push(outcome.transcript);
      }
    });
  }

  /**
   * 有界候选修复（P1 步骤 3）：只挑确定性归一化后仍 schema 非法的候选，
   * Phase 6 裁决前至多发起一次模型调用（整个 run 有调用上限）。
   * 修复结果重新过确定性归一化，并强制保留原 id（裁决对齐键）。
   */
  async function maybeRepairInvalidCandidates(): Promise<void> {
    const repair = inputs.candidateRepair;
    if (repair === undefined || repairCalls >= MAX_REPAIR_CALLS_PER_RUN) {
      return;
    }
    const invalidIndices: number[] = [];
    roundCandidates.forEach((candidate, index) => {
      if (validateFinding(candidate).length > 0) {
        invalidIndices.push(index);
      }
    });
    if (invalidIndices.length === 0) {
      return;
    }
    const selected = invalidIndices.slice(0, MAX_REPAIR_CANDIDATES_PER_CALL);
    repairCalls += 1;
    let repaired: readonly unknown[];
    try {
      repaired = await repair({
        round,
        candidates: selected.map((index) => roundCandidates[index]),
      });
    } catch {
      return;
    }
    if (repaired.length === 0) {
      return;
    }
    const next = [...roundCandidates];
    selected.forEach((slotValue, slot) => {
      const candidate = repaired[slot];
      if (candidate === undefined) {
        return;
      }
      const original = roundCandidates[slotValue];
      const originalId = readCandidateId(original, round, slotValue);
      const normalized = normalizeCandidates({
        candidates: [candidate],
        round,
        idPrefix: `round-${String(round)}-repaired-${String(slotValue)}-`,
      });
      let fixed = normalized.candidates[0];
      if (isRecord(fixed) && originalId !== "") {
        fixed = { ...fixed, id: originalId };
      }
      // 一次调用即一条 one-shot 记录：字段名 = 确定性修复字段 ∪ 与原候选的差异键。
      // 即使修复后的对象已完全合法（无需再归一化），调用本身也必须留痕。
      const fields = new Set(normalized.records.flatMap((record) => record.fields));
      if (isRecord(fixed)) {
        for (const key of changedFields(original, fixed)) {
          fields.add(key);
        }
      }
      candidateNormalizations.push({
        round,
        candidateId: originalId,
        fields: [...fields],
        source: "one-shot",
      });
      next[slotValue] = fixed;
    });
    roundCandidates = next;
  }

  /**
   * 阶段附带解析：
   * - Phase 1（compact）：取合并回复里的 riskClass（只写审计 note）；
   * - Phase 3：结构化 neededContext；缺失/非法 = fail-open（不启用计划门）。
   */
  function parsePhaseSupport(replyText: string): string | undefined {
    if (phaseIndex === 0) {
      const parsed = extractJsonObject(replyText);
      if (isRecord(parsed)) {
        if (refuteEnabled && typeof parsed.summary === "string") {
          phase1Summary = parsed.summary;
        }
        if (typeof parsed.riskClass === "string") {
          phase1RiskClass = parsed.riskClass;
          roundRiskClass = parsed.riskClass;
          if (refuteEnabled && typeof parsed.reason === "string") {
            roundRiskReason = parsed.reason;
          }
        }
      }
      if (!compactStages) {
        return undefined;
      }
      return undefined;
    }
    if (phaseIndex === 1) {
      if (refuteEnabled) {
        const parsed = extractJsonObject(replyText);
        if (isRecord(parsed)) {
          if (typeof parsed.riskClass === "string") {
            roundRiskClass = parsed.riskClass;
          }
          if (typeof parsed.reason === "string") {
            roundRiskReason = parsed.reason;
          }
        }
      }
      return undefined;
    }
    if (phaseIndex === 3) {
      if (refuteEnabled) {
        const parsed = extractJsonObject(replyText);
        if (isRecord(parsed) && typeof parsed.notes === "string") {
          phase4Notes = parsed.notes;
        }
      }
      return undefined;
    }
    if (phaseIndex !== 2) {
      return undefined;
    }
    const parsed = extractJsonObject(replyText);
    if (!isRecord(parsed) || !Array.isArray(parsed.neededContext)) {
      phase3Plan = null;
      phase3NeededContext = null;
      return undefined;
    }
    const maxItems = runtime.limits.exploration.maxPlanItems;
    const items: ExplorationPlanItem[] = [];
    let invalid = 0;
    for (const entry of parsed.neededContext.slice(0, maxItems)) {
      const item = parseExplorationPlanItem(entry);
      if (item === undefined) {
        invalid += 1;
      } else {
        items.push(item);
      }
    }
    if (items.length === 0 && parsed.neededContext.length > 0) {
      phase3Plan = null;
      phase3NeededContext = null;
      return "探索计划格式无效：neededContext 条目必须是结构化对象；Phase 4 不启用计划门";
    }
    phase3Plan = items;
    phase3NeededContext = items.map((item) =>
      [item.file, item.symbol, item.direction].filter((part) => part !== undefined).join(":"),
    );
    return invalid > 0 ? `探索计划忽略 ${String(invalid)} 条非法条目` : undefined;
  }

  function parsePhaseReply(replyText: string): {
    readonly note?: string;
    readonly parseFailure?: PhaseParseFailure;
  } {
    const supportNote = parsePhaseSupport(replyText);
    if (phaseIndex === CANDIDATES_PHASE_INDEX) {
      const parsed = parseCandidatesReply(replyText);
      const coverage = parseExplorationCoverage(replyText);
      if (coverage !== undefined && !fileCoverageEnabled) {
        explorationCoverageItems = coverage;
      }
      let fileCoverageReply: ParsedFileCoverageReply | undefined;
      if (fileCoverageEnabled) {
        const parsedCoverage = parseFileCoverageReply(replyText, fileCoverageExpected);
        if (parsedCoverage.present) {
          mergeFileCoverageReply(parsedCoverage);
          fileCoverageReply = parsedCoverage;
        }
      }
      const normalized = normalizeCandidates({ candidates: parsed.candidates, round });
      candidateNormalizations.push(...normalized.records);
      if (phase5SweepState === "requested") {
        phase5SweepCandidates = normalized.candidates;
      } else if (
        !((coverageRetryRequested || fileCoverageRetryRequested) && parsed.candidates.length === 0)
      ) {
        // coverage 补全回复可以只带覆盖结论；此时保留首轮候选。
        roundCandidates = normalized.candidates;
      }
      const coverageFieldPresent =
        fileCoverageEnabled ? fileCoverageReply !== undefined : coverage !== undefined;
      const coverageOnly =
        coverageFieldPresent &&
        parsed.candidates.length === 0 &&
        parsed.failure === "missing-key" &&
        (fileCoverageEnabled ? fileCoverageRetryRequested : inputs.lite === true);
      return {
        ...(parsed.note !== undefined && !coverageOnly ? { note: parsed.note } : {}),
        ...(parsed.failure !== undefined && !coverageOnly
          ? { parseFailure: { expected: "candidates", kind: parsed.failure } }
          : {}),
      };
    }
    if (phaseIndex === VERIFICATION_PHASE_INDEX) {
      const parsed = parseVerificationReply(replyText);
      roundVerdicts = parsed.verdicts;
      roundComplete = parsed.complete;
      return {
        ...(parsed.note !== undefined ? { note: parsed.note } : {}),
        ...(parsed.failure !== undefined
          ? { parseFailure: { expected: "verdicts", kind: parsed.failure } }
          : {}),
      };
    }
    if (phaseIndex === 2) {
      return supportNote !== undefined ? { note: supportNote } : {};
    }
    return {};
  }

  /** Phase 4 收口：计划条目 → executed / skipped（budget > disabled > not-called）。 */
  function finalizeExplorationPlan(): void {
    if (phase3Plan === null) {
      return;
    }
    const items: ExplorationPlanItemAudit[] = phase3Plan.map((item, index) => {
      const executions = planExecutions.get(index) ?? 0;
      if (executions > 0) {
        return { ...item, status: "executed" as const, executions };
      }
      const skipReason = runtime.limits.retrieval.diffOnly
        ? ("diff-only" as const)
        : planDisabledDenied.has(index)
          ? ("disabled" as const)
          : planBudgetDenied.has(index)
            ? ("budget" as const)
            : ("not-called" as const);
      return { ...item, status: "skipped" as const, executions: 0, skipReason };
    });
    explorationPlanAudit = {
      source: explorationPlanSource,
      planned: items.length,
      executed: items.filter((item) => item.status === "executed").length,
      unplanned: planDeniedCalls + planUnplannedCalls,
      mustReserve: items.filter((item) => item.priority === "must").length,
      mustSkipped: items.filter(
        (item) => item.priority === "must" && item.status === "skipped",
      ).length,
      denied: { plan: planDeniedCalls },
      items,
    };
  }

  /** lite Phase 5 收口：模型自报覆盖 → 计划文件缺失清单。 */
  function finalizeExplorationCoverage(): void {
    if (inputs.lite !== true) {
      return;
    }
    const expectedFiles = [
      ...new Set(
        (phase3Plan ?? [])
          .map((item) => item.file)
          .filter((file): file is string => file !== undefined),
      ),
    ];
    const items = explorationCoverageItems ?? [];
    const present = new Set(items.map((item) => item.file));
    explorationCoverageAudit = {
      source: "model",
      items,
      missingFiles: expectedFiles.filter((file) => !present.has(file)),
      retried: coverageRetryRequested,
    };
  }

  function mergeFileCoverageReply(reply: ParsedFileCoverageReply): void {
    if (!reply.present) {
      return;
    }
    for (const item of reply.items) {
      if (fileCoverageItemsByFile.has(item.file)) {
        fileCoverageDuplicateFiles.add(item.file);
        continue;
      }
      fileCoverageItemsByFile.set(item.file, item);
    }
    for (const file of reply.unknownFiles) {
      fileCoverageUnknownFiles.add(file);
    }
    for (const file of reply.duplicateFiles) {
      fileCoverageDuplicateFiles.add(file);
    }
    fileCoverageInvalidEntries += reply.invalidEntries;
  }

  function finalizeFileCoverage(): void {
    if (!fileCoverageEnabled) {
      return;
    }
    const items: FileCoverageItem[] = [];
    for (const item of fileCoverageChecklist) {
      const coverage = fileCoverageItemsByFile.get(item.file);
      if (coverage !== undefined) {
        items.push(coverage);
      }
    }
    const stillMissing = fileCoverageChecklist
      .map((item) => item.file)
      .filter((file) => !fileCoverageItemsByFile.has(file));
    fileCoverageAudit = {
      source: "model",
      items,
      missingFiles: fileCoverageInitialMissing ?? stillMissing,
      stillMissing,
      skipped: items.filter((item) => item.status === "skipped"),
      retried: fileCoverageRetryRequested,
      unknownFiles: [...fileCoverageUnknownFiles],
      duplicateFiles: [...fileCoverageDuplicateFiles],
      invalidEntries: fileCoverageInvalidEntries,
    };
  }

  function resetPhaseCounters(): void {
    phaseRequestCount = 0;
    phaseSkippedToolCalls = 0;
    phaseParseRetries = 0;
    checkpointState.phaseToolCalls = 0;
    checkpointState.phaseSearchCalls = 0;
    checkpointState.phaseCheckpoints = 0;
  }

  /** 被压缩跳过的阶段：保留阶段名与顺序，requestCount 记 0，原因写 note。 */
  function recordSkippedPhase(index: number, note: string): void {
    phaseLog.push({
      round,
      phase: phaseNameOf(index, inputs.reviewMode),
      requestCount: 0,
      note,
    });
  }

  /** 解析失败回灌：只补一条短提示，阶段指令与已检索证据仍在会话里。 */
  function parseRetryMessage(index: number, note: string | undefined): AgentMessage {
    const format =
      index === CANDIDATES_PHASE_INDEX
        ? '{"candidates":[<候选对象>]}'
        : refuteEnabled
          ? '{"verdicts":[{"id":"…","pass":true,"reason":"…","reasonCode":"none","counterEvidence":[],"salience":0.8,"duplicateOf":null}],"complete":true}'
          : '{"verdicts":[{"id":"…","pass":true,"reason":"…"}],"complete":true}';
    return {
      role: "user",
      content: [
        `上一次回复无法解析为本阶段要求的 JSON（${note ?? "解析失败"}）。`,
        "请只重新输出完整 JSON，不要解释，不要 Markdown 围栏。",
        `格式：${format}`,
      ].join("\n"),
      timestamp: Date.now(),
    };
  }

  /** 离线 salvage：把修复后的候选/裁决重新拼成阶段 JSON，走同一解析链。 */
  function salvagePhaseReply(text: string): string | undefined {
    if (phaseIndex === CANDIDATES_PHASE_INDEX) {
      const candidates = salvageCandidatesReply(text);
      return candidates === undefined ? undefined : JSON.stringify({ candidates });
    }
    if (phaseIndex === VERIFICATION_PHASE_INDEX) {
      const verdicts = salvageVerificationReply(text);
      return verdicts === undefined
        ? undefined
        : JSON.stringify({ verdicts: verdicts.entries, complete: verdicts.complete });
    }
    return undefined;
  }

  /** 短窗口 LLM 修复：只带畸形回复与 schema，不带会话/diff/工具证据。 */
  async function shortRepairReply(raw: string): Promise<string | undefined> {
    if (inputs.phaseReplyRepair !== undefined) {
      return inputs.phaseReplyRepair({ raw, phase: phaseNameOf(phaseIndex, inputs.reviewMode) });
    }
    const format =
      phaseIndex === CANDIDATES_PHASE_INDEX
        ? '{"candidates":[<候选对象>]}'
        : refuteEnabled
          ? '{"verdicts":[{"id":"…","pass":true,"reason":"…","reasonCode":"none","counterEvidence":[],"salience":0.8,"duplicateOf":null}],"complete":true}'
          : '{"verdicts":[{"id":"…","pass":true,"reason":"…"}],"complete":true}';
    const replyRepairExtras = thinkingExtrasFor(
      "reply-repair",
      model.id,
      runtime.limits.thinking,
    );
    const result = await completeOneShot({
      baseUrl: model.baseUrl,
      apiKey: inputs.apiKey,
      modelId: model.id,
      system:
        "你是 JSON 语法修复器。只修复 JSON 语法错误，不改变字段值、不增删候选。" +
        "只输出修复后的 JSON 对象，不要解释，不要 Markdown 围栏。",
      user: `阶段：${phaseNameOf(phaseIndex, inputs.reviewMode)}。
目标格式：${format}

待修复回复：
${raw}`,
      timeoutMs: runtime.limits.timeouts.oneShotMs,
      maxTokens: Math.min(runtime.maxOutputTokens ?? 16_000, 16_000),
      responseFormat: "json_object",
      purpose: "reply-repair",
      usageScope,
      ...(inputs.abortSignal !== undefined ? { signal: inputs.abortSignal } : {}),
      ...(replyRepairExtras !== undefined ? { wireExtras: replyRepairExtras } : {}),
      ...(inputs.fetch !== undefined ? { fetch: inputs.fetch } : {}),
      ...(inputs.routingSessionId !== undefined
        ? { sessionId: inputs.routingSessionId }
        : {}),
    });
    if (!result.ok) {
      return undefined;
    }
    // usage 由 one-shot 边界写账（source=reply-repair），这里不再手工累加；
    // audit.usage 在收尾时从同一 scope 的账本派生，避免双算。
    return result.text;
  }

  /** 阶段推进投影（ADR-0016）：入参 0-based，事件里给 1-based 序号（含轮次） */
  function emitPhase(index: number): void {
    emitProgress({
      kind: "phase",
      round,
      phase: phaseNameOf(index, inputs.reviewMode),
      index: index + 1,
      total: PHASE_COUNT,
    });
  }

  /**
   * 阶段消息 = `PHASE_INSTRUCTIONS[i]`（字节冻结）+ 可选附加段。
   *
   * 唯一的附加者是 Phase 6 的 skill 候选清单（ADR-0014：两批候选一次裁定），
   * 数据在 loop 侧，故由本模块直接拼装——ADR-0012 的 `phaseBrief` 注入缝已
   * 随该决策退役。无附加时逐字节不变（N=0 的形态）。
   */
  function phaseMessage(index: number): AgentMessage {
    const skillBrief =
      index === VERIFICATION_PHASE_INDEX
        ? buildSkillCandidatesBrief(
            roundSkillBatches,
            inputs.skillOnly === true ? { skillOnly: true } : {},
          )
        : undefined;
    // skill-only 的 Phase 6 用 Skill 口径指令（ADR-0153 决策 5）：不做通用
    // 「本次变更引入 / hunk 内」判据；默认路径的指令字节不变。
    // 三档（ADR-0155）只作用默认路径的 buildStageInstruction；skill-only 时
    // reviewPriority 已在取档处固定 precision，指令字节与合入前一致。
    const instruction =
      inputs.skillOnly === true && index === VERIFICATION_PHASE_INDEX
        ? SKILL_ONLY_VERIFICATION_INSTRUCTION
        : refuteEnabled && index === VERIFICATION_PHASE_INDEX
          ? buildRefutePhase6Instruction(reviewPriority)
          : buildStageInstruction(
              index,
              runtime.limits.testFiles.skip,
              runtime.limits.loop.stageCompression,
              inputs.reviewMode,
              reviewPriority,
              runtime.limits.priorityExperiment,
            );
    const strategyBrief = inputs.phaseBrief?.(index);
    const fileCoverageBrief =
      fileCoverageEnabled && index === CANDIDATES_PHASE_INDEX
        ? formatFileCoverageBrief(fileCoverageChecklist)
        : undefined;
    const content = [instruction, strategyBrief, skillBrief, fileCoverageBrief]
      .filter((part): part is string => part !== undefined && part.trim().length > 0)
      .join("\n\n");
    return {
      role: "user",
      content,
      // 相位推进时刻（ADR-0015：不再写 0——转录与 view 的消息时间以此为准；
      // timestamp 不进 wire，字节门不受影响）
      timestamp: Date.now(),
    };
  }

  /** lite Phase 5：缺失 explorationCoverage 时同一会话补一次，不重发候选。 */
  function explorationCoverageRetryMessage(): AgentMessage {
    return {
      role: "user",
      content:
        "上一次 Phase 5 回复缺少 explorationCoverage。请只补充覆盖结论，不要重复候选：\n" +
        '{"explorationCoverage":[{"file":"<本片文件>","status":"checked" | "skipped","reason":"<中文原因，skipped 必填>"}]}\n' +
        "本片每个文件恰好一条。",
      timestamp: Date.now(),
    };
  }

  /** 逐文件覆盖契约：缺失 fileCoverage 时同一会话补问一次，只补缺失文件。 */
  function fileCoverageRetryMessage(missingFiles: readonly string[]): AgentMessage {
    const budgetLine =
      inputs.toolBudget !== undefined
        ? (() => {
            const snapshot = inputs.toolBudget.snapshot();
            return `当前工具预算已用 ${String(snapshot.executed)} / ${String(snapshot.total)} 次。`;
          })()
        : "";
    return {
      role: "user",
      content: [
        "上一次 Phase 5 回复缺少以下文件的 fileCoverage 结论：",
        ...missingFiles.map((file) => `- ${file}`),
        `请只补充这些文件的覆盖结论，不要重复候选，直接输出 JSON。${budgetLine}`,
        '{"fileCoverage":[{"file":"<文件>","status":"reviewed" | "skipped","reason":"<中文原因，skipped 必填>"}]}',
        "每个缺失文件恰好一条。",
      ].join("\n"),
      timestamp: Date.now(),
    };
  }

  /**
   * Phase 5 六项镜头补漏扫描（`limits.loop.phase5Sweep`）。
   *
   * 独立请求而不是并入主 Phase 5 指令：实测把检查项塞进同一次生成会挤掉
   * 主候选（注意力置换）。这里只要求「新增」，已有候选原样保留。
   */
  function phase5SweepMessage(): AgentMessage {
    const existing = roundCandidates
      .map((candidate) => {
        if (!isRecord(candidate)) {
          return undefined;
        }
        const file = typeof candidate.file === "string" ? candidate.file : "";
        const line = typeof candidate.line === "number" ? candidate.line : 0;
        const title = typeof candidate.title === "string" ? candidate.title : "";
        return `${file}:${String(line)} ${title}`.trim();
      })
      .filter((line): line is string => line !== undefined && line.length > 0)
      .join("\n");
    const content = [
      "Phase 5 补漏扫描（六项缺陷镜头）。不要重复已有候选，只输出你新发现、且尚未列出的候选。",
      existing.length > 0 ? `已有候选：\n${existing}` : "已有候选：无",
      [
        "对每个新增/修改 hunk 依次检查：",
        "1. 空值/缺失键：新解引用、下标、字段访问是否可能为空或不存在；",
        "2. 边界/off-by-one：新增的分页、循环、切片、长度计算在 0、1、整除、超限时的行为；",
        "3. 类型/字节序/精度：新增的 cast、跨语言边界、格式化参数是否匹配；",
        "4. 错误路径：新增的异常/返回 null/日志分支是否丢失错误信息；",
        "5. 资源与生命周期：新增的句柄、内存、锁、连接是否所有分支都释放；",
        "6. 顺序/并发/幂等：新增的去重、集合遍历、异步改写是否破坏顺序或幂等。",
        "本次变更新写或重写的代码路径，即使旧代码已有 TODO 或已知缺口，也要把新实现中缺失的校验/分支视为本次引入的问题。",
      ].join("\n"),
      '只回一个 JSON 对象：{"candidates":[...]}；没有新增就回 {"candidates":[]}。多条候选必须是多个独立对象，每个对象只出现一次 id。',
    ].join("\n\n");
    return { role: "user", content, timestamp: Date.now() };
  }
}

/** LlmMessage → pi-ai UserMessage（`timestamp` 取构造时刻；不进 wire 序列化） */
function toUserMessage(message: LlmMessage): AgentMessage {
  if (message.role !== "user") {
    throw new Error(`initial context message must have role "user", got "${message.role}"`);
  }
  return { role: "user", content: message.content, timestamp: Date.now() };
}

function readCandidateId(candidate: unknown, round: number, index: number): string {
  if (isRecord(candidate)) {
    const id = candidate.id;
    if (typeof id === "string" && id.length > 0) {
      return id;
    }
  }
  return `round-${String(round)}-candidate-${String(index)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * 规则 Skill 显示名（ADR-0133）：**传入路径的最后一层目录名**。
 * zip 形态没有目录层，取压缩包文件名（含 `.zip`），与「路径最后一段」同口径。
 */
function skillDisplayNameOf(skill: { readonly source: { readonly path: string } }): string {
  const segments = skill.source.path
    .replace(/\\/g, "/")
    .split("/")
    .filter((segment) => segment.length > 0);
  return segments.at(-1) ?? "";
}

/** 存活 skill 候选的内容键（定位三字段在场才可入来源表）。 */
function candidateContentKeyOf(candidate: unknown): string | undefined {
  if (!isRecord(candidate)) {
    return undefined;
  }
  const { file, line, title } = candidate;
  if (typeof file !== "string" || typeof line !== "number" || typeof title !== "string") {
    return undefined;
  }
  return findingContentKey({ file, line, title });
}

/** 两个候选对象之间值有差异的顶层键（修复留痕用；不记录值本身） */
function changedFields(before: unknown, after: Record<string, unknown>): readonly string[] {
  const source = isRecord(before) ? before : {};
  const keys = new Set([...Object.keys(source), ...Object.keys(after)]);
  const changed: string[] = [];
  for (const key of keys) {
    if (JSON.stringify(source[key]) !== JSON.stringify(after[key])) {
      changed.push(key);
    }
  }
  return changed;
}

function totalRejections(counts: CandidateRejectionCounts): number {
  return Object.values(counts).reduce((total, value) => total + value, 0);
}

function phaseNameOf(
  phaseIndex: number,
  reviewMode: "diff" | "repo" = "diff",
): PhaseRecord["phase"] {
  const order = reviewMode === "repo" ? SCAN_PHASE_ORDER : PHASE_ORDER;
  const name = order[phaseIndex];
  if (name === undefined) {
    throw new Error(`missing phase name at index ${phaseIndex}`);
  }
  return name as PhaseRecord["phase"];
}

/**
 * 审计投影：wire 捕获（tools = wire 下划线名）→ DSH 审计口径（tools = 点分名，
 * 与 requests[].tools 真源同形态；wireBody 原文保持下划线形态不变）。
 */
function auditWireCapture(payload: unknown): WireRequest {
  const wire = captureWire(payload);
  return {
    ...wire,
    tools: wire.tools.map((tool) => ({ ...tool, name: fromWireToolName(tool.name) })),
  };
}

function appendReason(reasons: string[], reason: string): void {
  if (!reasons.includes(reason)) {
    reasons.push(reason);
  }
}

const EXPLORATION_DIRECTIONS: ReadonlySet<string> = new Set([
  "file",
  "definition",
  "references",
  "callers",
  "callees",
  "search",
]);

/** 单条 neededContext 的结构校验；非法条目返回 undefined（由调用方计数）。 */
function parseExplorationPlanItem(value: unknown): ExplorationPlanItem | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const direction = typeof value.direction === "string" ? value.direction : "";
  if (!EXPLORATION_DIRECTIONS.has(direction)) {
    return undefined;
  }
  const priority = value.priority;
  if (priority !== "must" && priority !== "should") {
    return undefined;
  }
  const reason = typeof value.reason === "string" ? value.reason.trim() : "";
  if (reason === "") {
    return undefined;
  }
  const file = typeof value.file === "string" && value.file.trim() !== "" ? value.file.trim() : undefined;
  const symbol =
    typeof value.symbol === "string" && value.symbol.trim() !== "" ? value.symbol.trim() : undefined;
  if (file === undefined && symbol === undefined) {
    return undefined;
  }
  if (direction === "file" && file === undefined) {
    return undefined;
  }
  if (
    (direction === "definition" ||
      direction === "references" ||
      direction === "callers" ||
      direction === "callees") &&
    symbol === undefined
  ) {
    return undefined;
  }
  const hop = value.hop === 2 ? 2 : 1;
  return {
    ...(file !== undefined ? { file } : {}),
    ...(symbol !== undefined ? { symbol } : {}),
    direction: direction as ExplorationDirection,
    hop,
    reason,
    priority,
  };
}

function readToolArguments(argumentsJson: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(argumentsJson) as unknown;
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** lite Phase 5 的 explorationCoverage：缺失返回 undefined；空数组算已给出。 */
function parseExplorationCoverage(
  replyText: string,
): readonly ExplorationCoverageItem[] | undefined {
  const parsed = extractJsonObject(replyText);
  if (!isRecord(parsed) || !Array.isArray(parsed.explorationCoverage)) {
    return undefined;
  }
  const items: ExplorationCoverageItem[] = [];
  const seen = new Set<string>();
  for (const entry of parsed.explorationCoverage) {
    if (!isRecord(entry)) {
      continue;
    }
    const file = typeof entry.file === "string" ? entry.file.trim() : "";
    const status = entry.status;
    if (file === "" || seen.has(file) || (status !== "checked" && status !== "skipped")) {
      continue;
    }
    const reason = typeof entry.reason === "string" ? entry.reason.trim() : undefined;
    seen.add(file);
    items.push({
      file,
      status,
      ...(reason !== undefined && reason !== "" ? { reason } : {}),
    });
  }
  return items;
}

/** 本遍 diff 的逐文件清单（diff 顺序；删除/binary/无 hunk 不进分母，与覆盖账本一致）。 */
interface FileCoverageChecklistItem {
  readonly file: string;
  readonly hunks: number;
}

function buildFileCoverageChecklist(
  diff: string | undefined,
  litePlan?: readonly ExplorationPlanItem[],
): readonly FileCoverageChecklistItem[] {
  const byFile = new Map<string, number>();
  if (diff !== undefined && diff.trim() !== "") {
    for (const change of parseUnifiedDiff(diff).files) {
      if (
        change.path === "" ||
        change.kind === "deleted" ||
        change.binary ||
        change.hunks.length === 0
      ) {
        continue;
      }
      byFile.set(change.path, (byFile.get(change.path) ?? 0) + change.hunks.length);
    }
  }
  if (byFile.size === 0 && litePlan !== undefined) {
    for (const item of litePlan) {
      if (item.file !== undefined && item.file !== "" && !byFile.has(item.file)) {
        byFile.set(item.file, 0);
      }
    }
  }
  return [...byFile.entries()].map(([file, hunks]) => ({ file, hunks }));
}

function formatFileCoverageBrief(checklist: readonly FileCoverageChecklistItem[]): string {
  const lines = checklist.map((item, index) => {
    const suffix = item.hunks > 0 ? ` — ${String(item.hunks)} hunk(s)` : "";
    return `${String(index + 1)}. ${item.file}${suffix}`;
  });
  return [
    "## 本遍文件清单（必须逐个给出结论）",
    ...lines,
    'Phase 5 回复必须同时包含 fileCoverage：本遍每个文件恰好一条 {"file":"<文件>","status":"reviewed" | "skipped","reason":"<中文原因，skipped 必填>"}。',
    "只为本清单中的本片文件输出 fileCoverage；otherFilesSummary 或其他分片摘要中的文件由对应分片负责，不要写入 fileCoverage。",
    "reviewed 只表示该文件已检视，不改变 hunk 覆盖账本；没有意见的文件也必须列出。",
    "skipped 只用于确实不属于本遍检视范围或无法检视的文件，不要仅因路径像测试文件或测试基线就跳过。",
    "不要求按固定顺序调用工具，但每个文件都必须有结论。",
  ].join("\n");
}

interface ParsedFileCoverageReply {
  readonly present: boolean;
  readonly items: readonly FileCoverageItem[];
  readonly unknownFiles: readonly string[];
  readonly duplicateFiles: readonly string[];
  readonly invalidEntries: number;
}

/** 解析 Phase 5 的 fileCoverage（兼容 lite 旧字段 explorationCoverage / status=checked）。 */
function parseFileCoverageReply(
  replyText: string,
  expected: ReadonlySet<string>,
): ParsedFileCoverageReply {
  const empty: ParsedFileCoverageReply = {
    present: false,
    items: [],
    unknownFiles: [],
    duplicateFiles: [],
    invalidEntries: 0,
  };
  const parsed = extractJsonObject(replyText);
  if (!isRecord(parsed)) {
    return empty;
  }
  const raw = Array.isArray(parsed.fileCoverage)
    ? parsed.fileCoverage
    : Array.isArray(parsed.explorationCoverage)
      ? parsed.explorationCoverage
      : undefined;
  if (raw === undefined) {
    return "fileCoverage" in parsed || "explorationCoverage" in parsed
      ? { ...empty, present: true, invalidEntries: 1 }
      : empty;
  }
  const items: FileCoverageItem[] = [];
  const unknownFiles: string[] = [];
  const duplicateFiles: string[] = [];
  const seen = new Set<string>();
  let invalidEntries = 0;
  for (const entry of raw) {
    if (!isRecord(entry)) {
      invalidEntries += 1;
      continue;
    }
    const file = typeof entry.file === "string" ? entry.file.trim() : "";
    const rawStatus = entry.status;
    const status: FileCoverageItem["status"] | undefined =
      rawStatus === "reviewed" || rawStatus === "checked"
        ? "reviewed"
        : rawStatus === "skipped"
          ? "skipped"
          : undefined;
    if (file === "" || status === undefined) {
      invalidEntries += 1;
      continue;
    }
    const reason = typeof entry.reason === "string" ? entry.reason.trim() : undefined;
    if (status === "skipped" && (reason === undefined || reason === "")) {
      invalidEntries += 1;
      continue;
    }
    if (!expected.has(file)) {
      unknownFiles.push(file);
      continue;
    }
    if (seen.has(file)) {
      duplicateFiles.push(file);
      continue;
    }
    seen.add(file);
    items.push({
      file,
      status,
      ...(reason !== undefined && reason !== "" ? { reason } : {}),
    });
  }
  return {
    present: true,
    items,
    unknownFiles,
    duplicateFiles,
    invalidEntries,
  };
}

/** 工具调用是否命中某条计划；Phase 4 计划门与执行统计共用。 */
function matchExplorationPlanItem(
  call: { readonly name: string; readonly argumentsJson: string },
  plan: readonly ExplorationPlanItem[],
): number | undefined {
  const args = readToolArguments(call.argumentsJson);
  const path = typeof args.path === "string" ? args.path : "";
  const symbol = typeof args.symbol === "string" ? args.symbol : "";
  const query = typeof args.query === "string" ? args.query : "";
  for (const [index, item] of plan.entries()) {
    if (item.direction === "file") {
      if (call.name === "review.get_file" && item.file === path) {
        return index;
      }
      continue;
    }
    if (item.direction === "definition") {
      if (call.name === "review.get_symbol" && item.symbol === symbol) {
        return index;
      }
      continue;
    }
    if (item.direction === "references") {
      if (call.name === "review.find_references" && item.symbol === symbol) {
        return index;
      }
      continue;
    }
    if (item.direction === "callers" || item.direction === "callees") {
      if (call.name === "review.get_call_chain") {
        if (item.symbol === symbol) {
          return index;
        }
        if (item.symbol === undefined && item.file !== undefined && args.file === item.file) {
          return index;
        }
      }
      continue;
    }
    if (item.direction === "search" && call.name === "review.search_code") {
      if (item.symbol !== undefined && query.includes(item.symbol)) {
        return index;
      }
      if (item.file !== undefined && query.includes(item.file)) {
        return index;
      }
    }
  }
  return undefined;
}

/**
 * 工具调用 → 预算分类（方案 §8.2）：
 * - get_file：片内文件进文件级保底 / 上限，片外文件进 externalFileCap；
 * - get_call_chain：调用链，深度缺省 1（工具 schema 无 hops 参数）；
 * - 其余（get_diff / symbol / references / search）走共享池。
 */
function toBudgetCall(
  call: { readonly name: string; readonly argumentsJson: string },
  phase: number,
  budget: ToolBudget,
): ToolBudgetCall {
  if (call.name === "review.get_file") {
    let file: string | undefined;
    try {
      const args = JSON.parse(call.argumentsJson) as { path?: unknown };
      file = typeof args.path === "string" && args.path.length > 0 ? args.path : undefined;
    } catch {
      file = undefined;
    }
    if (file === undefined) {
      return { name: call.name, kind: "shared", phase };
    }
    return {
      name: call.name,
      kind: budget.isShardFile(file) ? "shardFile" : "externalFile",
      file,
      phase,
    };
  }
  if (call.name === "review.get_call_chain") {
    let hopDepth: 1 | 2 = 1;
    try {
      const args = JSON.parse(call.argumentsJson) as { hops?: unknown };
      if (args.hops === 2) {
        hopDepth = 2;
      }
    } catch {
      // 入参非法由工具层报错；预算按 1-hop 记
    }
    return { name: call.name, kind: "callChain", phase, hopDepth };
  }
  return { name: call.name, kind: "shared", phase };
}

/** diff 文件数 / 变更行数（ADR-0157 工具预算 sizeBonus 用；不含 +++/--- 头）。 */
function diffStatsOf(diff: string): { readonly files: number; readonly changedLines: number } {
  let files = 0;
  let changedLines = 0;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith("diff --git ")) {
      files += 1;
    } else if (
      (line.startsWith("+") && !line.startsWith("+++")) ||
      (line.startsWith("-") && !line.startsWith("---"))
    ) {
      changedLines += 1;
    }
  }
  return { files, changedLines };
}

/** 拒绝时回给模型的动态剩余（仅在拒绝路径出现，成功调用不追加）。 */
function budgetDeniedText(
  reason: ToolBudgetDenyReason,
  audit: ReturnType<ToolBudget["snapshot"]>,
): string {
  const unread =
    audit.unreadFiles.length > 0
      ? ` Unread files: ${audit.unreadFiles.slice(0, 8).join(", ")}${
          audit.unreadFiles.length > 8 ? " …" : ""
        }.`
      : "";
  return (
    `Tool budget denied (${reason}): ` +
    `total ${String(audit.executed)}/${String(audit.total)}, ` +
    `sharedPool ${String(audit.sharedUsed)}/${String(audit.sharedPool)}, ` +
    `phase6 ${String(audit.phase6Used)}/${String(audit.phase6Pool)}.` +
    `${unread} Proceed with the evidence you already have.`
  );
}

/**
 * 外部取消 → `agent.abort()`（ADR-0148）。返回解绑函数；signal 已取消时
 * 立即 abort。监听器只覆盖本次 prompt，不跨回合泄漏。
 */
function bindAgentAbort(signal: AbortSignal | undefined, agent: Agent): () => void {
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
