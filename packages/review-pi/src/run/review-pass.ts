import { readFileSync, statSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { FetchFunction } from "@earendil-works/pi-ai";
import { buildAuditFileContent, buildRunId, writeAuditFile } from "../audit/audit-writer.js";
import { sessionAddTranscript, sessionAttachRunId, sessionEmit } from "../observability/session-record.js";
import type { CoverageLedger, NotReachedCause } from "../contracts/coverage.js";
import type { Finding } from "../contracts/finding.js";
import type { LedgerEntry } from "../contracts/ledger.js";
import type { LlmUsage } from "../contracts/llm.js";
import type { RunProgressSink } from "../contracts/progress.js";
import type {
  ModelFallbackRecord,
  MrFilterRecord,
  RuleSkillAudit,
  RuleSkillPassRecord,
  RunAudit,
  ShardTruncationRecord,
  SkillAttribution,
} from "../contracts/run.js";
import type {
  FindingSelectionAudit,
  VerificationMetadata,
} from "../contracts/verification.js";
import {
  applyFindingSelection,
  mergeVerificationMetadata,
} from "../finding/selection.js";
import { applyTrustTier } from "../finding/trust-tier.js";
import {
  buildReviewsExport,
  writeReviewsAll,
  writeReviewsShadowSelected,
} from "../export/reviews.js";
import { attachSkillAttribution } from "../export/reviews-attribution.js";
import { findingContentKey, findingMergeKey } from "../finding/finding-key.js";
import {
  buildOpenCodeSession,
  writeOpenCodeSession,
  type OpenCodeSubagentRef,
} from "../export/opencode-compat.js";
import { buildTranscript, transcriptStem, writeTranscript } from "../export/transcript.js";
import { buildDiffScope } from "../gate/diff-scope.js";
import {
  groundFindingEvidence,
  type EvidenceGroundingStatus,
} from "../gate/evidence-grounding.js";
import { parseUnifiedDiff } from "../diff/parse.js";
import type { RuleSkill } from "../knowledge/rule-skill.js";
import {
  buildLanguageRulesText,
  type LanguageRuleVariant,
} from "../knowledge/language-rules.js";
import type { SkillPassTranscript } from "../knowledge/skill-pass.js";
import { runAgentReviewLoop } from "../loop/agent-review-loop.js";
import { createCandidateRepair } from "../loop/candidate-repair.js";
import { createTipsFormatRepair } from "../loop/tips-repair.js";
import { mergeTipsFormatAudits } from "../loop/tips-sections.js";
import { TRUNCATION_MODEL_LENGTH, TRUNCATION_TOOL_BUDGET } from "../loop/constants.js";
import { buildInitialUserMessage, buildRepoInitialUserMessage, type RepoSnapshotFile } from "../loop/messages.js";
import {
  createRequestTimelineWriter,
  setRequestTimelineSink,
  type TimelineShard,
} from "../observability/request-timeline.js";
import { LOCKED_EFFORT_LABEL, reviewModelOf } from "../provider/pi-client.js";
import { thinkingExtrasFor } from "../provider/thinking-extras.js";
import type { ConfigSnapshot } from "../shared/config.js";
import type { ToolBudgetLimits } from "../shared/config-limits.js";
import {
  findingSelectionAppliesTo,
  phase6RefuteAppliesTo,
  reviewPriorityFor,
} from "../shared/config-limits.js";
import { retryPolicyFor } from "../shared/llm-retry.js";
import type { ReviewRuntime } from "../shared/review-runtime.js";
import { summarizeSeverityFilter } from "../shared/severity-filter.js";
import { summarizeTipsFilter } from "../shared/tips-filter.js";
import { mergeGenericReviewSuppressions } from "../shared/generic-review-policy.js";
import { buildReviewToolkit } from "../tools/toolkit.js";
import { createContextLedger } from "../tools/ledger.js";
import { ToolBudget } from "../loop/tool-budget.js";
import {
  backfillCandidates,
  buildCoverageLedger,
  closeCoverage,
  truncatedRangesFromShardRecords,
} from "./coverage-ledger.js";
import { systemPromptFor } from "../loop/system-prompt.js";
import { repairFilePaths } from "../finding/path-repair.js";
import { repairCoverageGaps } from "./coverage-repair.js";
import { runCandidateCompleteness } from "./candidate-completeness.js";
import { createDetachedUsageScope, summarizeUsage, type UsageScope } from "../observability/usage-ledger.js";
import type { MrBoundaryDecision } from "./mr-boundary-guard.js";
import { formatRepoSnapshotModelNote, type RepoSnapshotSideRecord } from "./repo-side.js";
import { listChangedFilePaths } from "./mr-input.js";
import {
  buildSkillPhase5Override,
  buildSkillPhase6VerificationNote,
  buildSkillReviewBrief,
  detectSkillReview,
  type SkillReviewProfile,
} from "./skill-review.js";
import { buildLiteExplorationPlan, formatLitePlanBrief } from "./lite-exploration-plan.js";

/**
 * 单遍检视执行（ADR-0039 实施拆分第 2 步）。
 *
 * 一次「完整六阶段 + 规则 Skill 会话 + 产物落盘」的执行单元：
 * - 单片路径：`runDir` / `auditDir` 就是 ADR-0032 原布局，逐字节同旧实现；
 * - 分片路径：调用方把 `runDir` / `auditDir` 指到 `shards/attempt-<…>/sNN`，
 *   每片独立 toolkit / ledger / 初始消息，规则 Skill 会话各跑一次；
 * - 本函数**不发** `run.start` / `run.end`（外层编排独占，ADR-0039 决策 9）。
 */

/**
 * lite 模式说明（只追加到 MR 系统提示；full 路径字节不变）。
 * 系统提示正文仍写「六阶段固定顺序」，这里明确 Phase 1–4 已跳过。
 */
const LITE_SYSTEM_PROMPT_NOTE = `## lite 模式

本次检视运行在 lite 模式：Phase 1–4 已跳过，直接从 Phase 5 开始。
系统不会提供变更摘要、风险分级、上下文决策或检索记录；请基于会话中的 diff 与确定性探索计划完成任务。
工具仍然可用，但受本片工具预算约束；Phase 6 只做证据核验，不发起新探索。
Phase 5 的 JSON 还要包含 explorationCoverage：本片每个文件恰好一条 {file,status,reason}。`;

const LITE_PHASE5_NOTE = `lite 模式：Phase 1–4 已跳过。请直接基于本片 diff 与确定性探索计划产出候选；计划是起点，不是白名单，可按 diff 证据做 1-hop 补充。`;

/**
 * Skill-only 模式说明（ADR-0153；只追加到 skill-only 的 MR 系统提示，
 * 默认路径字节不变）。通用六阶段正文仍在（Phase 6 还要用），这里明确：
 * 本次没有通用检视，主会话不做通用候选生成。
 */
const SKILL_ONLY_SYSTEM_PROMPT_NOTE = `## Skill-only 模式

本次运行没有通用检视：不会产出通用候选，也不提供变更摘要、风险分级、上下文决策或检索记录。
唯一规则来源是用户提供的 Skill；不要套用通用「只报本次变更引入/加重、不要报测试/文档/命名/格式/存量问题」的口径。
规则、范围、严重级、报告类别由各 Skill 的 SKILL.md 决定。
主会话只做一次证据核验（Phase 6）：只核验候选证据是否支撑结论，不以通用范围判据驳回。`;

export interface ReviewPassInput {
  readonly caseId: string;
  readonly repoPath: string;
  readonly issueDescription: string;
  /**
   * 输入语义（缺省 `diff`）：repo 模式用 scan 系统提示与文件快照消息。
   * 不改 `diff` 字段——它仍是工具 / 证据门的底稿。
   */
  readonly reviewMode?: "diff" | "repo";
  /** lite 阶段档：从 Phase 5 开始、固定 1 轮；缺省 false = 六阶段。 */
  readonly lite?: boolean;
  /** lite 触发原因（审计用；不进 wire 以外的任何契约） */
  readonly liteTrigger?: string;
  /**
   * Skill-only 检视模式（ADR-0153）：跳过通用 Phase 1–5 候选生成，Skill 会话
   * 以初始上下文为种子 + submit 契约；保留一次 Skill 口径 Phase 6。缺省 false。
   */
  readonly skillOnly?: boolean;
  /** 统一检视会话：Repo 组 slug / attempt（MR / 直调缺省缺席）。 */
  readonly sessionGroup?: string;
  readonly sessionAttempt?: number;
  /** repo 模式的文件快照；在场时初始消息不走 `buildInitialUserMessage`。 */
  readonly fileSnapshot?: readonly RepoSnapshotFile[];
  readonly apiKey: string;
  readonly fetch: FetchFunction;
  readonly runtime: ReviewRuntime;
  readonly modelId: string;
  readonly rep: number;
  readonly baseUrl?: string;
  /** 本遍用于工具与初始消息的 diff（分片 = 片内 diff） */
  readonly diff: string;
  /** 初始用户消息里的 diff 文本（分片 = 片内 diff + 其他文件摘要） */
  readonly initialDiff: string;
  /** 本片的截取明细（ADR-0070；单遍缺席） */
  readonly shardTruncation?: readonly ShardTruncationRecord[];
  /** 规则 / 流程 Skill（编排层只装载一次，各片共享；顺序 = 流程在前、规则在后） */
  readonly ruleSkills: readonly RuleSkill[];
  readonly ruleSkillAudit: readonly RuleSkillAudit[];
  /** 流程 Skill 装载留痕（ADR-0144）；无流程 Skill 时缺席 */
  readonly flowSkillAudit?: readonly RuleSkillAudit[];
  /** 本遍产物目录（转录 / reviews_all.json） */
  readonly runDir: string;
  /** 本遍审计目录（<auditDir>/<runId>.json） */
  readonly auditDir: string;
  /**
   * 是否落 `<runDir>/reviews_all.json`（ADR-0152）：缺省 true。
   * 分片片内 / Repo 组内传 false——意见真源只在任务级一份。
   */
  readonly persistReviews?: boolean;
  readonly startedAt: Date;
  /** 外部取消信号（ADR-0148 / ADR-0149）：触发后中止主 / Skill 回合与 one-shot；缺省不取消。 */
  readonly abortSignal?: AbortSignal;
  /** 边界护栏决策（分片时为全量 diff 的度量结果） */
  readonly boundary: MrBoundaryDecision;
  /** 输入预过滤留痕：只在单遍 / 聚合审计写一次（ADR-0039 验收 9） */
  readonly mrFilter?: MrFilterRecord;
  /** 生效配置快照：只在单遍 / 聚合审计写一次 */
  readonly config?: ConfigSnapshot;
  /**
   * 模型替换留痕（ADR-0080）：单遍路径由 CLI 传入并落审计；分片路径不传
   * （键只在聚合审计写一次，片内 `model` 已是生效值）。
   */
  readonly modelFallback?: ModelFallbackRecord;
  /**
   * 中文 tips 置信度过滤阈值（ADR-0052）：只在审计 / run.json 留痕用，不改
   * 检视行为；缺席 = 不写 `tipsFilter` 键。
   */
  readonly tipsConfidenceMin?: number;
  /**
   * 中文 tips / MCP 上报严重级过滤阈值：只在审计 / run.json 留痕用，不改
   * 检视行为；缺席 = 不写 `severityFilter` 键。
   */
  readonly tipsSeverityMin?: Finding["severity"];
  /**
   * 仓库快照侧别（ADR-0109）：base / mixed 时把可执行提示注入初始 user 消息；
   * head / unknown 不注入（正常路径请求字节不变）。
   */
  readonly repoSnapshotSide?: RepoSnapshotSideRecord;
  /** 分片标签（ADR-0076 请求时间线）：多片才在场，单片路径缺席 */
  readonly shard?: TimelineShard;
  /**
   * 用量账本作用域（ADR-0066）：本 pass 的 Agent / Skill / 一次性调用统一
   * 写这里；缺席 = 直调 / 测试，自动建独立作用域。
   */
  readonly usageScope?: UsageScope;
  readonly emit: RunProgressSink;
}

export interface ReviewPassResult {
  readonly runId: string;
  readonly startedAt: Date;
  readonly finishedAt: Date;
  readonly findings: readonly Finding[];
  /**
   * 呈现层 findings（全量去掉 genericReview 抑制命中项与 trustTier enforce
   * 隐藏项）：中文 tips / MCP 上报用；`reviews_all.json` 用全量 `findings`。
   */
  readonly presentationFindings: readonly Finding[];
  /** 被呈现层抑制的 finding 内容键：分片聚合后重新投影用 */
  readonly suppressedFindingKeys: readonly string[];
  /** Skill 来源表（ADR-0133 / ADR-0144）：内容键 → skill/ruleSkill 归属 */
  readonly skillByMergeKey: ReadonlyMap<string, SkillAttribution>;
  readonly usage: LlmUsage;
  readonly rounds: number;
  readonly toolCalls: number;
  /** 实际执行的工具调用按名计数（B-01；不含预算 / 计划跳过；不进审计） */
  readonly toolNameCounts?: Readonly<Record<string, number>>;
  readonly audit: RunAudit;
  /** 本遍覆盖账本（F-01a）：审计与分片聚合共用同一份 */
  readonly coverage: CoverageLedger;
  readonly complete: boolean;
  readonly transcriptPath: string;
  readonly reviewsPath: string;
  readonly auditPath: string;
  /** 收尾摘要观测值（不进审计字节） */
  readonly ledgerHitCount: number;
  readonly modelCalls: number;
  readonly skillBashCalls: number;
  /** 本遍 skill 会话转录的绝对路径（按 skillPassLog 顺序） */
  readonly skillTranscriptPaths: readonly string[];
  /** ADR-0157：路径修复后的内部验证元数据（分片聚合做全局选择用） */
  readonly verificationMetadata?: ReadonlyMap<string, VerificationMetadata>;
  /** RQ-25 TODO-3：trust tier 审计用的逐 finding 证据接地状态（仅开关启用时） */
  readonly evidenceStatusByKey?: ReadonlyMap<string, EvidenceGroundingStatus>;
}

export async function runReviewPass(input: ReviewPassInput): Promise<ReviewPassResult> {
  // 覆盖分母先于任何模型请求冻结（F-01a）：从本遍 diff 确定性派生；
  // 分片时把 ADR-0070 截取丢弃的 hunk 接回分母，标 not-reached(truncated)。
  const sessionScope = {
    ...(input.sessionGroup !== undefined ? { group: input.sessionGroup } : {}),
    ...(input.sessionAttempt !== undefined ? { attempt: input.sessionAttempt } : {}),
  };
  const coverage = buildCoverageLedger(
    input.diff,
    input.shardTruncation !== undefined
      ? { truncated: truncatedRangesFromShardRecords(input.shardTruncation) }
      : {},
  );
  // 请求时间线（ADR-0076）：本遍独占一份文件；同步追加，失败现场不受
  // 「产物写盘在 pass 之后」的全有或全无影响。目录必须先建好：直接调用
  // （内核直调 / 单测）时没有 CLI 的预建目录，否则时间线文件打开失败，
  // 失败现场会静默丢失。
  await mkdir(input.runDir, { recursive: true });
  const timeline = createRequestTimelineWriter(input.runDir);
  setRequestTimelineSink((entry) => {
    timeline.sink(entry);
    if (entry.kind === "attempt") {
      sessionEmit(
        "llm.attempt",
        {
          attempt: entry.attempt,
          sentAt: entry.sentAt,
          headersAt: entry.headersAt,
          status: entry.status,
          durationMs: entry.durationMs,
          error: entry.error,
          replay: entry.replay,
          ...(entry.overflowRetry !== undefined ? { overflowRetry: entry.overflowRetry } : {}),
        },
        {
          site: entry.site,
          ...(entry.skill !== undefined ? { skill: entry.skill } : {}),
          ...(entry.shard !== undefined ? { shard: entry.shard.index } : {}),
          ...sessionScope,
          ...(entry.round !== undefined ? { round: entry.round } : {}),
          ...(entry.phase !== undefined ? { phase: entry.phase } : {}),
          requestId: entry.requestId,
          attemptNo: entry.attempt,
          replay: entry.replay,
          ...(entry.overflowRetry !== undefined ? { overflowRetry: entry.overflowRetry } : {}),
          ts: entry.sentAt,
        },
      );
    }
  });
  const usageScope =
    input.usageScope ?? createDetachedUsageScope(`pass-${input.caseId}-r${String(input.rep)}`);
  try {
    return await executeReviewPass(input, coverage, usageScope);
  } catch (error) {
    // 失败路径：审计不会落盘，账本单独留一份失败现场；失败原因统一记为
    // flow-error，未回填的 hunk 不静默成「已审」。
    await persistCoverageSidecar(input.runDir, closeCoverage(coverage, "flow-error"));
    const summary = timeline.summary();
    if (summary !== null) {
      // 旁路：一行失败现场（同时被 review-pi.log 镜像）；不改退出码 / 不吞异常
      process.stderr.write(`review-pi: ${summary}\n`);
    }
    throw error;
  } finally {
    setRequestTimelineSink(null);
    timeline.close();
  }
}

/**
 * 本次 run 的未覆盖原因：输出截断 > 工具预算 > 轮次未完成 > 正常无信号。
 *
 * `budget` 只保留给真正的总量/共享池/阶段预算或旧 maxToolCalls 上限；
 * 仅由 per-file / external-file / hop 上限拒绝触发时落 `tool-cap`，避免一次
 * externalFileCap 拒绝就把整片未覆盖 hunk 误标成预算耗尽。
 */
export function coverageCauseFor(outcome: {
  readonly audit: RunAudit;
  readonly complete: boolean;
}): NotReachedCause {
  if (outcome.audit.truncationReasons.includes(TRUNCATION_MODEL_LENGTH)) {
    return "output-truncated";
  }
  if (outcome.audit.truncationReasons.includes(TRUNCATION_TOOL_BUDGET)) {
    const denied = outcome.audit.toolBudget?.denied;
    if (denied !== undefined) {
      const hardBudget =
        denied.total > 0 ||
        denied.sharedPool > 0 ||
        denied.phase6 > 0 ||
        denied.attempts > 0;
      const toolCap =
        denied.fileCap > 0 ||
        denied.externalFileCap > 0 ||
        denied.hopDepth > 0 ||
        denied.disabled > 0;
      if (!hardBudget && toolCap) {
        return "tool-cap";
      }
    }
    return "budget";
  }
  return outcome.complete ? "no-signal" : "round-cap";
}

/**
 * 证据接地的 head 侧文件读取器（F-04）：只读本遍 diff 里出现的路径，
 * 拒绝越界路径；单文件上限 2MB；读不到返回 null（调用方 fail-open）。
 */
function buildEvidenceFileReader(
  repoPath: string,
  diff: string,
): (file: string) => string | null {
  const paths = new Set(parseUnifiedDiff(diff).files.map((change) => change.path));
  const root = path.resolve(repoPath);
  const prefix = `${root}${path.sep}`;
  const cache = new Map<string, string | null>();
  return (file: string): string | null => {
    const normalized = file.replace(/\\/g, "/").replace(/^\.\//, "").trim();
    if (!paths.has(normalized)) {
      return null;
    }
    if (cache.has(normalized)) {
      return cache.get(normalized) ?? null;
    }
    const absolute = path.resolve(root, normalized);
    if (absolute !== root && !absolute.startsWith(prefix)) {
      cache.set(normalized, null);
      return null;
    }
    try {
      const stats = statSync(absolute);
      if (!stats.isFile() || stats.size > 2_000_000) {
        cache.set(normalized, null);
        return null;
      }
      const text = readFileSync(absolute, "utf8");
      cache.set(normalized, text);
      return text;
    } catch {
      cache.set(normalized, null);
      return null;
    }
  };
}

/** RQ-25 TODO-3：逐 finding 计算证据接地状态（仅 trust tier 审计用）。 */
function buildEvidenceStatusByKey(
  findings: readonly Finding[],
  readFile: (file: string) => string | null,
  minMatchChars: number,
): ReadonlyMap<string, EvidenceGroundingStatus> {
  const map = new Map<string, EvidenceGroundingStatus>();
  for (const finding of findings) {
    const key = findingContentKey(finding);
    if (map.has(key)) {
      continue;
    }
    const fileText = readFile(finding.file);
    const result = groundFindingEvidence(finding, fileText, minMatchChars, {
      file: finding.file,
      readFile,
    });
    map.set(key, result.status);
  }
  return map;
}

/** 失败路径的账本旁路落盘；任何失败都不覆盖原始错误 */
async function persistCoverageSidecar(
  runDir: string,
  coverage: CoverageLedger,
): Promise<void> {
  try {
    await mkdir(runDir, { recursive: true });
    await writeFile(
      path.join(runDir, "coverage.json"),
      `${JSON.stringify(coverage, null, 2)}\n`,
      "utf8",
    );
  } catch {
    // 旁路失败不改变检视失败的原因与退出码
  }
}

/** 审计里的引用核对事实：只记条数与被缺失项，不复制 manifest 正文 */
function skillReviewAuditFacts(profile: SkillReviewProfile): {
  readonly checkedReferences?: number;
  readonly missingReferences?: readonly string[];
} {
  const checks = profile.roots.flatMap((root) =>
    root.referenceCheck !== undefined ? [root.referenceCheck] : [],
  );
  if (checks.length === 0) {
    return {};
  }
  const checkedReferences = checks.reduce(
    (sum, check) => sum + check.verified.length + check.missing.length,
    0,
  );
  const missingReferences = checks.flatMap((check) =>
    check.missing.map((ref) => `${check.manifest}:${String(ref.line)} ${ref.target}`),
  );
  return {
    checkedReferences,
    ...(missingReferences.length > 0 ? { missingReferences } : {}),
  };
}

/** 预算档选择结果：profile 决定 total，cap 决定每文件上限，mode 决定是否拦截。 */
export interface ToolBudgetSelection {
  readonly profile: { readonly base: number; readonly perFile: number; readonly minCalls: number; readonly maxCalls: number };
  readonly mode: "off" | "shadow" | "enforce";
  readonly perFileCap: number;
}

/**
 * PR / repo 的预算档（方案 §8.1）：
 * - repo 组 → repo profile + modeRepo；
 * - PR lite → lite profile + mode；
 * - PR full 分片 → fullShard profile + modeFull；
 * - PR full 单遍 → singlePass.maxCalls（现有 100 次上限）+ modeFull。
 *
 * `runtime.maxToolCalls` 只对 repo 继续生效，作为用户配置的更低上界；
 * PR 分片此前没有 group 预算，统一按 profile 派生。
 */
export function selectToolBudgetProfile(args: {
  readonly reviewMode: "diff" | "repo";
  readonly lite: boolean;
  readonly sharded: boolean;
  readonly maxToolCalls?: number;
  readonly limits: ToolBudgetLimits;
}): ToolBudgetSelection {
  const limits = args.limits;
  if (args.reviewMode === "repo") {
    return {
      profile: {
        ...limits.repo,
        maxCalls: Math.min(limits.repo.maxCalls, args.maxToolCalls ?? limits.repo.maxCalls),
      },
      mode: limits.modeRepo,
      perFileCap: limits.perFileCap,
    };
  }
  if (args.lite) {
    return { profile: limits.lite, mode: limits.mode, perFileCap: limits.perFileCap };
  }
  if (args.sharded) {
    return { profile: limits.fullShard, mode: limits.modeFull, perFileCap: limits.perFileCapFull };
  }
  const total = Math.min(limits.singlePass.maxCalls, args.maxToolCalls ?? limits.singlePass.maxCalls);
  return {
    profile: { base: 0, perFile: 0, minCalls: total, maxCalls: total },
    mode: limits.modeFull,
    perFileCap: limits.perFileCapFull,
  };
}

/** 本遍预算文件集：repo 用送检快照，MR 用本遍 diff（分片即片内文件）。 */
export function toolBudgetFilesOf(input: ReviewPassInput): readonly string[] {
  if (input.reviewMode === "repo") {
    return input.fileSnapshot?.map((file) => file.path) ?? listChangedFilePaths(input.diff);
  }
  return listChangedFilePaths(input.diff);
}

/** 构造本遍工具预算；所有 PR / repo 路径恒有预算（mode=off 仍只观测）。 */
export function buildReviewToolBudget(input: ReviewPassInput): ToolBudget {
  const limits = input.runtime.limits.toolBudget;
  const selection = selectToolBudgetProfile({
    reviewMode: input.reviewMode === "repo" ? "repo" : "diff",
    lite: input.lite === true && input.reviewMode !== "repo",
    sharded: input.shard !== undefined,
    ...(input.runtime.maxToolCalls !== undefined
      ? { maxToolCalls: input.runtime.maxToolCalls }
      : {}),
    limits,
  });
  return new ToolBudget({
    files: toolBudgetFilesOf(input),
    profile: selection.profile,
    perFileFloor: limits.perFileFloor,
    perFileCapRequested: selection.perFileCap,
    phase6ReserveRatio: limits.phase6ReserveRatio,
    externalFileCap: limits.externalFileCap,
    maxHopDepth: limits.maxHopDepth,
    attemptMultiplier: limits.attemptMultiplier,
    mode: selection.mode,
    disabledTools: limits.disabledTools,
  });
}

/**
 * Phase 5 / Phase 6 起始的静态预算告知（只注入一次；成功调用不追加）。
 * 文件进度仍以 Phase 5 的 explorationCoverage 为准，这里只给可用池与未读提示。
 */
function toolBudgetBrief(budget: ToolBudget, index: number): string {
  const snapshot = budget.snapshot();
  if (index === 4) {
    const unread =
      snapshot.unreadFiles.length > 0
        ? `优先读未读文件：${snapshot.unreadFiles.slice(0, 8).join(", ")}${
            snapshot.unreadFiles.length > 8 ? " …" : ""
          }`
        : "本片文件都已有读取记录。";
    return `## 工具预算
本片总预算 ${String(snapshot.total)} 次，已用 ${String(snapshot.executed)} 次；每文件保底 ${String(snapshot.floorPerFile)} 次、上限 ${String(snapshot.perFileCap)} 次；共享池剩余 ${String(Math.max(0, snapshot.sharedPool - snapshot.sharedUsed))} 次。Phase 6 另预留 ${String(snapshot.phase6Pool)} 次，本阶段不可占用。
${unread}`;
  }
  if (index === 5) {
    return `## 工具预算（Phase 6）
Phase 6 专用预算剩余 ${String(Math.max(0, snapshot.phase6Pool - snapshot.phase6Used))} 次；片外文件每文件最多 ${String(budget.externalFileCap)} 次。只用于证据核验，不发起新探索。`;
  }
  return "";
}

async function executeReviewPass(
  input: ReviewPassInput,
  coverage: CoverageLedger,
  usageScope: UsageScope,
): Promise<ReviewPassResult> {
  // 路由会话键（ST-01）：每个检视单元生成一次（reviewagent-<uuid4>），
  // 单元内主会话 + Skill 分叉 + one-shot 共用；按 PR / Repo 两维开关。
  // PR 默认关（生产网关多样，保守）；REPO 默认开（亲和性差、为提效而加）。
  const sessionAffinityEnabled =
    input.reviewMode === "repo"
      ? input.runtime.limits.sessionAffinity.repo
      : input.runtime.limits.sessionAffinity.mr;
  const routingSessionId = sessionAffinityEnabled
    ? `reviewagent-${randomUUID()}`
    : undefined;
  // Zone A 按 (reviewMode × priority) 选档（ADR-0155）：precision 恒回 base
  // （逐字节不变）；repo / MR 的 balanced / recall 用各自变体。
  // skill-only 不参与三档（优先链 skillOnly > lite > 三档）：固定 precision
  // 档基座，skill-only 的提示词字节与三档合入前完全一致。
  // lite 只在 MR 路径启用：追加一段模式说明，不改选档后的正文（full 字节不变）。
  const priority =
    input.skillOnly === true
      ? "precision"
      : reviewPriorityFor(input.reviewMode, input.runtime.limits.reviewPriority);
  const baseSystemPrompt = systemPromptFor(
    input.reviewMode ?? "diff",
    priority,
    input.runtime.limits.priorityExperiment,
  );
  // RQ-25 TODO-3：呈现层高可信分层。requireVerified 且 Phase 6 未启用的路径
  // （repo / skill-only / 非 precision 档）整体不生效（fail-open）。
  const phase6Active =
    input.reviewMode !== "repo" &&
    input.skillOnly !== true &&
    phase6RefuteAppliesTo(input.runtime.limits.priorityExperiment, priority);
  const trustTierConfig = input.runtime.limits.findingSelection.trustTier;
  const trustTierActive =
    trustTierConfig.mode !== "off" &&
    (!trustTierConfig.requireVerified || phase6Active);
  // skill-only 优先于 lite（ADR-0153 决策 1）：lite 计划不生成、lite 注记不追加。
  const effectiveLite = input.lite === true && input.skillOnly !== true;
  const systemPrompt =
    input.skillOnly === true && input.reviewMode !== "repo"
      ? `${baseSystemPrompt}\n\n${SKILL_ONLY_SYSTEM_PROMPT_NOTE}`
      : effectiveLite && input.reviewMode !== "repo"
        ? `${baseSystemPrompt}\n\n${LITE_SYSTEM_PROMPT_NOTE}`
        : baseSystemPrompt;
  // Skill 包识别（确定性）：只在本次 diff 命中 skill 根时追加清单；
  // 未命中 = undefined，初始消息、阶段消息与位置门都与全代码路径逐字节一致。
  const skillReview = detectSkillReview(input.diff, input.repoPath);
  const ruleSkillLoaded = input.ruleSkills.some(
    (skill) => skill.degradedReason === undefined && skill.name.length > 0,
  );
  const skillBrief =
    skillReview === undefined
      ? undefined
      : buildSkillReviewBrief(skillReview, { ruleSkillLoaded });
  // 语言缺陷清单（ADR-0118）：只接在 Phase 5，按本次 pass 的文件集合选规则。
  // 关闭时返回 undefined，Phase 消息与既有字节完全一致。
  const languageRulesMode = input.reviewMode === "repo" ? "repo" : "mr";
  const languageRulesEnabled =
    input.reviewMode === "repo"
      ? input.runtime.limits.languageRules.repo
      : input.runtime.limits.languageRules.mr;
  const languageRuleFiles = languageRulesEnabled
    ? input.reviewMode === "repo"
      ? (input.fileSnapshot?.map((file) => file.path) ?? listChangedFilePaths(input.diff))
      : listChangedFilePaths(input.diff)
    : [];
  const languageRulesVariant: LanguageRuleVariant =
    input.reviewMode !== "repo" &&
    (input.runtime.limits.priorityExperiment === "precision-broad-scope" ||
      input.runtime.limits.priorityExperiment === "precision-neutral-scope")
      ? input.runtime.limits.priorityExperiment
      : "default";
  const languageRulesText = languageRulesEnabled
    ? buildLanguageRulesText(languageRuleFiles, languageRulesMode, languageRulesVariant)
    : undefined;
  // 工具预算（大 diff 方案 §8）：按本遍片 / 组与 lite / repo 档派生。
  // skill-only 按 non-lite 档（主会话只有 Phase 6，lite 档的 P5 语义不适用）。
  const toolBudget = buildReviewToolBudget({
    ...input,
    lite: input.lite === true && input.skillOnly !== true,
  });
  // lite 确定性计划（R-30）：从本片 diff 生成；`off` 不生成。
  // skill-only 不生成 lite 计划（ADR-0153：覆盖证明由 submit 工具承担）。
  const litePlan =
    effectiveLite &&
    input.reviewMode !== "repo" &&
    input.runtime.limits.exploration.litePlanMode !== "off"
      ? buildLiteExplorationPlan(
          input.diff,
          input.runtime.limits.exploration.maxPlanItems,
        )
      : undefined;
  // Phase 5/6 覆盖：放在生成 / 核验前最后一条 user 消息末尾，覆盖编码导向。
  const phaseBrief = (index: number): string | undefined => {
    const parts: string[] = [];
    if (skillReview !== undefined && index === 4) {
      parts.push(buildSkillPhase5Override(skillReview, { ruleSkillLoaded }));
    }
    if (skillReview !== undefined && index === 5) {
      parts.push(buildSkillPhase6VerificationNote());
    }
    if (index === 4 && languageRulesText !== undefined) {
      parts.push(languageRulesText);
    }
    if (input.lite === true && index === 4) {
      parts.push(LITE_PHASE5_NOTE);
    }
    if (
      index === 4 &&
      litePlan !== undefined &&
      input.runtime.limits.retrieval.diffOnly !== true
    ) {
      parts.push(formatLitePlanBrief(litePlan));
    }
    if ((index === 4 || index === 5) && toolBudget.mode !== "off") {
      parts.push(toolBudgetBrief(toolBudget, index));
    }
    return parts.length > 0 ? parts.join("\n\n") : undefined;
  };
  // ADR-0109：只有 --repo 停在 base / mixed 侧时才追加可执行提示；head 是大多数
  // 情况，保持初始消息逐字节不变。提示放在 extra section 末尾，模型最后看到。
  const extraSections = [
    skillBrief,
    formatRepoSnapshotModelNote(input.repoSnapshotSide),
  ].filter(
    (section): section is string => section !== undefined && section.trim().length > 0,
  );
  const initialContextMessages = [
    {
      role: "user" as const,
      content:
        input.fileSnapshot !== undefined
          ? buildRepoInitialUserMessage(
              input.caseId,
              input.issueDescription,
              input.fileSnapshot,
              extraSections.length > 0 ? extraSections.join("\n\n") : undefined,
            )
          : buildInitialUserMessage(
              input.caseId,
              input.issueDescription,
              input.initialDiff,
              extraSections.length > 0 ? extraSections.join("\n\n") : undefined,
            ),
    },
  ];

  const toolkit = buildReviewToolkit({
    repoPath: input.repoPath,
    diff: input.diff,
    runtime: input.runtime,
    ledgerMode: "enabled",
    diffOnly: input.runtime.limits.retrieval.diffOnly,
  });

  // skill 会话的八工具 toolkit：每个 skill 按 Phase-5 ledger 快照分叉一次
  // （skill 之间互不可见；skill 读取不污染主账本）。同时注入该 skill 的包根：
  // review.get_file 在仓库缺失时回退到 SKILL.md 所在目录。
  const skillToolkitFor = (seed: readonly LedgerEntry[], skill: RuleSkill) =>
    buildReviewToolkit({
      repoPath: input.repoPath,
      diff: input.diff,
      runtime: input.runtime,
      ledger: createContextLedger(seed),
      diffOnly: input.runtime.limits.retrieval.diffOnly,
      ...(skill.filePath.length > 0 ? { skillPackRoot: path.dirname(skill.filePath) } : {}),
    });

  const repairModel = reviewModelOf(input.modelId, input.baseUrl);
  // 非 diff 区域过滤（limits.findingScope，缺省开启）：以**本遍** diff 为准，
  // 分片模式即片内 diff；关闭时不构建 scope（候选链零介入）。
  const findingScope = input.runtime.limits.findingScope;
  const scope = findingScope.enabled
    ? buildDiffScope(input.diff, findingScope.contextLines, skillReview?.wholeFilePaths)
    : undefined;
  const evidenceLimits = input.runtime.limits.evidence;
  const evidenceSide = input.repoSnapshotSide?.side;
  const evidenceReadable =
    evidenceSide !== "base" && evidenceSide !== "mixed" && evidenceSide !== undefined
      ? true
      : evidenceSide === undefined;
  const evidenceFileReader =
    (evidenceLimits.mode !== "off" || trustTierActive) && evidenceReadable
      ? buildEvidenceFileReader(input.repoPath, input.diff)
      : () => null;
  const evidenceGrounding =
    evidenceLimits.mode === "off"
      ? undefined
      : {
          mode: evidenceLimits.mode,
          minMatchChars: evidenceLimits.minMatchChars,
          // base / mixed 侧读到的是改前文本：接地不可判定，统一 fail-open。
          fileText: evidenceFileReader,
        };
  const candidateRepairExtras = thinkingExtrasFor(
    "candidate-repair",
    input.modelId,
    input.runtime.limits.thinking,
  );
  const tipsFormatRepairExtras = thinkingExtrasFor(
    "reply-repair",
    input.modelId,
    input.runtime.limits.thinking,
  );
  const outcome = await runAgentReviewLoop({
    systemPrompt,
    ...(input.reviewMode !== undefined ? { reviewMode: input.reviewMode } : {}),
    ...(input.lite === true ? { lite: true } : {}),
    ...(input.liteTrigger !== undefined ? { liteTrigger: input.liteTrigger } : {}),
    ...(input.skillOnly === true ? { skillOnly: true } : {}),
    ...(routingSessionId !== undefined ? { routingSessionId } : {}),
    ...(litePlan !== undefined ? { litePlan: litePlan.items } : {}),
    initialContextMessages,
    mrDiff: input.diff,
    toolkit,
    toolBudget,
    apiKey: input.apiKey,
    runtime: input.runtime,
    genericReview: input.runtime.limits.genericReview,
    ...(input.baseUrl !== undefined ? { baseUrl: input.baseUrl } : {}),
    modelId: input.modelId,
    fetch: input.fetch,
    includeLedgerAudit: true,
    ...(input.abortSignal !== undefined ? { abortSignal: input.abortSignal } : {}),
    usageScope,
    onProgress: input.emit,
    ...(input.shard !== undefined ? { shard: input.shard } : {}),
    ...(input.sessionGroup !== undefined ? { sessionGroup: input.sessionGroup } : {}),
    ...(input.sessionAttempt !== undefined ? { sessionAttempt: input.sessionAttempt } : {}),
    ...(scope !== undefined ? { scope } : {}),
    ...(evidenceGrounding !== undefined ? { evidenceGrounding } : {}),
    ...(phaseBrief !== undefined ? { phaseBrief } : {}),
    // Phase 5 之后追加独立 skill 检视会话（Phase 5 消息不再被修改）；
    // skill-only 时会话以初始上下文为种子并走 submit 契约（ADR-0153）。
    skillPass: {
      skills: input.ruleSkills,
      toolkitFor: skillToolkitFor,
      ...(skillReview !== undefined ? { docMode: true } : {}),
      ...(input.skillOnly === true
        ? { skillOnly: true, shardFiles: toolBudgetFilesOf(input) }
        : {}),
    },
    // 有界候选修复（P1）：schema 仍非法的少数候选在 Phase 6 前至多修一次。
    // 复用核外一次性调用层（与报文同源重试 / 超时），不碰检视会话 wire 字节。
    candidateRepair: createCandidateRepair({
      baseUrl: repairModel.baseUrl,
      apiKey: input.apiKey,
      modelId: input.modelId,
      timeoutMs: input.runtime.limits.timeouts.oneShotMs,
      retry: retryPolicyFor(input.runtime.limits.retry, "oneShot"),
      usageScope,
      ...(input.abortSignal !== undefined ? { signal: input.abortSignal } : {}),
      ...(candidateRepairExtras !== undefined ? { wireExtras: candidateRepairExtras } : {}),
      ...(input.fetch !== undefined ? { fetch: input.fetch } : {}),
      ...(routingSessionId !== undefined ? { sessionId: routingSessionId } : {}),
    }),
    // tips 四段式格式：确定性修复后仍缺小节时，整个 run 至多一次短修复。
    tipsFormatRepair: createTipsFormatRepair({
      baseUrl: repairModel.baseUrl,
      apiKey: input.apiKey,
      modelId: input.modelId,
      timeoutMs: input.runtime.limits.timeouts.oneShotMs,
      retry: retryPolicyFor(input.runtime.limits.retry, "oneShot"),
      usageScope,
      ...(input.abortSignal !== undefined ? { signal: input.abortSignal } : {}),
      ...(tipsFormatRepairExtras !== undefined ? { wireExtras: tipsFormatRepairExtras } : {}),
      ...(input.fetch !== undefined ? { fetch: input.fetch } : {}),
      ...(routingSessionId !== undefined ? { sessionId: routingSessionId } : {}),
    }),
  });

  // Finding 路径修复（ADR-0120）：模型偶发把 file 写错几个字符，先按本遍
  // 已知文件全集（全仓 = 本组送检文件；MR = 本遍 diff）修正到真实路径，
  // 再回填覆盖账本 / 组装报文。修不准就保持原样，绝不跨文件猜。
  const knownFindingFiles =
    input.reviewMode === "repo"
      ? (input.fileSnapshot?.map((file) => file.path) ?? listChangedFilePaths(input.diff))
      : listChangedFilePaths(input.diff);
  const pathRepair = repairFilePaths(outcome.findings, knownFindingFiles);
  const outcomeFindings = pathRepair.items;
  // 路径修复后才算内容键：抑制集合按 id 回溯到修复后的全量 finding。
  const suppressedMainIds = new Set(outcome.suppressedFindingIds);
  const suppressedMainKeys = outcomeFindings
    .filter((finding) => suppressedMainIds.has(finding.id))
    .map((finding) => findingContentKey(finding));

  // 覆盖收口（F-01a）：finding 按新侧行号回填 candidate；F-01b 启用时再对
  // 仍未覆盖的 hunk 发独立补漏请求，补漏候选仍走同一候选门。
  // skill-only（ADR-0153）：本遍只有 Skill 候选，回填 source 记 "skill"；
  // coverage.repair 是通用候选生成，强制关闭（运行级 runtime 已改写，这里兜底）。
  const mainCoverage = backfillCandidates(
    coverage,
    outcomeFindings,
    input.skillOnly === true ? "skill" : "main",
  );
  const repairLimits = input.runtime.limits.coverage.repair;
  const priorityRepairFiles =
    outcome.audit.fileCoverage !== undefined
      ? [
          ...new Set([
            ...outcome.audit.fileCoverage.stillMissing,
            ...outcome.audit.fileCoverage.skipped.map((item) => item.file),
          ]),
        ]
      : [];
  const repair =
    input.skillOnly !== true && repairLimits.enabled
      ? await repairCoverageGaps({
          diff: input.diff,
          ledger: mainCoverage,
          findings: outcomeFindings,
          limits: repairLimits,
          ...(priorityRepairFiles.length > 0 ? { priorityFiles: priorityRepairFiles } : {}),
          thinking: input.runtime.limits.thinking,
          genericReview: input.runtime.limits.genericReview,
          ...(scope !== undefined ? { scope } : {}),
          toolkit,
          repoPath: input.repoPath,
          llm: {
            baseUrl: repairModel.baseUrl,
            apiKey: input.apiKey,
            modelId: input.modelId,
            timeoutMs: input.runtime.limits.timeouts.oneShotMs,
            retry: retryPolicyFor(input.runtime.limits.retry, "oneShot"),
            usageScope,
            ...(input.abortSignal !== undefined ? { signal: input.abortSignal } : {}),
            ...(input.fetch !== undefined ? { fetch: input.fetch } : {}),
            ...(routingSessionId !== undefined ? { sessionId: routingSessionId } : {}),
          },
        })
      : undefined;
  const preCompletenessFindings =
    repair === undefined ? outcomeFindings : [...outcomeFindings, ...repair.findings];
  // RQ-27：资格只读 repair 前 mainCoverage；repair 仅参与最终确定性防撞。
  const candidateCompleteness =
    input.skillOnly !== true &&
    input.reviewMode !== "repo" &&
    input.runtime.limits.coverage.candidateCompleteness.enabled
      ? await runCandidateCompleteness({
          diff: input.diff,
          ledger: repair?.ledger ?? mainCoverage,
          mainFindings: outcomeFindings,
          dedupFindings: preCompletenessFindings,
          limits: input.runtime.limits.coverage.candidateCompleteness,
          thinking: input.runtime.limits.thinking,
          ...(scope !== undefined ? { scope } : {}),
          genericReview: input.runtime.limits.genericReview,
          ...(input.shard !== undefined ? { shard: input.shard.index } : {}),
          llm: {
            baseUrl: repairModel.baseUrl,
            apiKey: input.apiKey,
            modelId: input.modelId,
            timeoutMs: input.runtime.limits.timeouts.oneShotMs,
            retry: retryPolicyFor(input.runtime.limits.retry, "oneShot"),
            usageScope,
            ...(input.abortSignal !== undefined ? { signal: input.abortSignal } : {}),
            ...(input.fetch !== undefined ? { fetch: input.fetch } : {}),
            ...(routingSessionId !== undefined ? { sessionId: routingSessionId } : {}),
          },
        })
      : undefined;
  const findings =
    candidateCompleteness === undefined
      ? preCompletenessFindings
      : [...preCompletenessFindings, ...candidateCompleteness.findings];
  const suppressedFindingKeys = [
    ...new Set([
      ...suppressedMainKeys,
      ...(repair?.suppressedFindingKeys ?? []),
      ...(candidateCompleteness?.suppressedFindingKeys ?? []),
    ]),
  ];
  // ADR-0157：内部验证元数据按路径修复后的 findingMergeKey 关联；覆盖补漏未核验 -> 无元数据（fail-open KEEP）。
  const reviewPriorityForSelection = reviewPriorityFor(input.reviewMode, input.runtime.limits.reviewPriority);
  const verificationMetadata = new Map<string, VerificationMetadata>();
  if (outcome.verificationByFinding !== undefined) {
    outcomeFindings.forEach((finding, index) => {
      const metadata = outcome.verificationByFinding?.[index];
      if (metadata === undefined) {
        return;
      }
      const key = findingMergeKey(finding);
      const existing = verificationMetadata.get(key);
      verificationMetadata.set(
        key,
        existing === undefined
          ? metadata
          : (mergeVerificationMetadata([existing, metadata], reviewPriorityForSelection) ?? metadata),
      );
    });
  }
  // 全局确定性选择层：仅 MR diff 主路径、单遍/聚合写者（persistReviews !== false）。
  // 分片片内不执行，聚合层再跑；repo / skill-only bypass。
  const selectionConfig = input.runtime.limits.findingSelection;
  const selectionActive =
    findingSelectionAppliesTo(
      input.runtime.limits.priorityExperiment,
      reviewPriorityForSelection,
    ) &&
    selectionConfig.enabled &&
    input.reviewMode !== "repo" &&
    input.skillOnly !== true &&
    input.persistReviews !== false;
  let officialFindings: readonly Finding[] = findings;
  let selectionAudit: FindingSelectionAudit | undefined;
  let shadowSelectedFindings: readonly Finding[] | undefined;
  if (selectionActive) {
    const selection = applyFindingSelection({
      findings,
      metadataByMergeKey: verificationMetadata,
      limits: selectionConfig,
      reviewPriority: reviewPriorityForSelection,
      // 置信度门并入选择层（ADR-0157 修订 2026-12-26）：enforce 下同步移出 reviews_all。
      minConfidence: input.runtime.limits.confidence.min,
    });
    selectionAudit = selection.audit;
    if (selectionConfig.mode === "shadow") {
      shadowSelectedFindings = selection.selected;
    } else {
      officialFindings = selection.selected;
    }
  }
  const suppressedKeySet = new Set(suppressedFindingKeys);
  // RQ-25 TODO-3：trust tier 在呈现层之前评估；shadow 只审计，enforce 隐藏 standard。
  const evidenceStatusByKey = trustTierActive
    ? buildEvidenceStatusByKey(
        officialFindings,
        evidenceFileReader,
        evidenceLimits.minMatchChars,
      )
    : undefined;
  const trustTierEvaluation = trustTierActive
    ? applyTrustTier({
        findings: officialFindings,
        metadataByMergeKey: verificationMetadata,
        limits: trustTierConfig,
        ...(evidenceStatusByKey !== undefined ? { evidenceStatusByKey } : {}),
      })
    : undefined;
  const trustTierKeptKeySet =
    trustTierEvaluation !== undefined && trustTierConfig.mode === "enforce"
      ? new Set(trustTierEvaluation.kept.map((finding) => findingContentKey(finding)))
      : undefined;
  const presentationFindings = officialFindings.filter(
    (finding) =>
      !suppressedKeySet.has(findingContentKey(finding)) &&
      (trustTierKeptKeySet === undefined ||
        trustTierKeptKeySet.has(findingContentKey(finding))),
  );
  const genericReview = mergeGenericReviewSuppressions(
    mergeGenericReviewSuppressions(outcome.audit.genericReview, repair?.genericReview),
    candidateCompleteness?.genericReview,
  );
  // repair/CC 是一次性调用：成本记各自 audit.usage 与 one-shot 账本，
  // 不并入主会话 usage（避免与 one-shot 汇总重复计数）。
  const usage = outcome.usage;
  const closedCoverage = closeCoverage(
    candidateCompleteness?.ledger ?? repair?.ledger ?? mainCoverage,
    coverageCauseFor(outcome),
  );

  // 审计投影
  const finishedAt = new Date();
  // runId = 首次模型请求时刻（ADR-0032）：审计文件名、转录文件名与
  // `info.runId` 共用同一值，caseId 不再进入任何路径/文件名。
  const runId = buildRunId(outcome.transcript.firstRequestAt);
  if (input.shard === undefined && input.reviewMode !== "repo") {
    sessionAttachRunId(runId);
  }
  // skill 会话独立转录（ADR-0014 决策 13）：先落盘，再把 basename 回填到
  // skillPassLog（主转录/审计据此引用）
  const persisted = await persistSkillTranscripts({
    caseId: input.caseId,
    repoPath: input.repoPath,
    runId,
    finishedAt,
    runDir: input.runDir,
    systemPrompt,
    records: outcome.skillPassLog,
    transcripts: outcome.skillTranscripts,
    legacyNative: input.runtime.limits.sessionArtifacts.legacyNativeTranscripts,
    opencodeCompat: input.runtime.limits.sessionArtifacts.opencodeCompat,
    ...(input.shard !== undefined ? { shard: input.shard } : {}),
    ...(input.sessionGroup !== undefined ? { group: input.sessionGroup } : {}),
    ...(input.sessionAttempt !== undefined ? { attempt: input.sessionAttempt } : {}),
  });
  const tipsFilter = summarizeTipsFilter(officialFindings, input.tipsConfidenceMin);
  const severityFilter = summarizeSeverityFilter(officialFindings, input.tipsSeverityMin);
  const usageLedger = summarizeUsage(usageScope.ledger, { scope: usageScope.id });
  const tipsFormat = mergeTipsFormatAudits(
    mergeTipsFormatAudits(outcome.audit.tipsFormat, repair?.audit.tipsFormat),
    candidateCompleteness?.audit.tipsFormat,
  );
  const audit: RunAudit = {
    ...outcome.audit,
    coverage: closedCoverage,
    ...(repair !== undefined ? { coverageRepair: repair.audit } : {}),
    ...(candidateCompleteness !== undefined
      ? { candidateCompleteness: candidateCompleteness.audit }
      : {}),
    ...(tipsFormat !== undefined ? { tipsFormat } : {}),
    ruleSkill: input.ruleSkillAudit,
    ...(input.flowSkillAudit !== undefined && input.flowSkillAudit.length > 0
      ? { flowSkill: input.flowSkillAudit }
      : {}),
    ...(outcome.audit.skillPassLog !== undefined ? { skillPassLog: persisted.records } : {}),
    ...(tipsFilter !== undefined ? { tipsFilter } : {}),
    ...(severityFilter !== undefined ? { severityFilter } : {}),
    ...(selectionAudit !== undefined ? { findingSelection: selectionAudit } : {}),
    ...(trustTierEvaluation !== undefined
      ? { trustTier: trustTierEvaluation.audit }
      : {}),
    ...(genericReview !== undefined ? { genericReview } : {}),
    ...(pathRepair.repairs.length > 0 ? { pathRepairs: pathRepair.repairs } : {}),
    ...(skillReview !== undefined
      ? {
          skillReview: {
            roots: skillReview.roots.map((root) => root.root),
            docFiles: skillReview.docFiles,
            wholeFilePaths: skillReview.wholeFilePaths,
            ...skillReviewAuditFacts(skillReview),
          },
        }
      : {}),
    ...(input.modelFallback !== undefined ? { modelFallback: input.modelFallback } : {}),
    ...(usageLedger.calls > 0 ? { usageLedger } : {}),
  };
  emitAuditEvents(audit, {
    sessionId: transcriptStem(runId),
    ...(input.shard !== undefined ? { shard: input.shard.index } : {}),
    ...(input.sessionGroup !== undefined ? { group: input.sessionGroup } : {}),
    ...(input.sessionAttempt !== undefined ? { attempt: input.sessionAttempt } : {}),
  });
  const auditContent = buildAuditFileContent({
    runId,
    caseId: input.caseId,
    model: input.modelId,
    effort: LOCKED_EFFORT_LABEL,
    startedAt: input.startedAt,
    finishedAt,
    rounds: outcome.rounds,
    toolCalls: outcome.toolCalls,
    usage,
    findings: officialFindings,
    audit,
    // Ledger 快照经 outcome.audit 透传（恒投影——含空数组形态）
    ...(outcome.audit.ledger !== undefined ? { ledger: outcome.audit.ledger } : {}),
    // 护栏降级留痕（#12）：界内省键（缺席省键纪律——审计键序只在尾部扩展）
    ...(input.boundary.degraded ? { mrBoundary: input.boundary.mrBoundary } : {}),
    // 输入预过滤留痕（大 diff 第一期）：无剔除省键
    ...(input.mrFilter !== undefined ? { mrFilter: input.mrFilter } : {}),
    // 生效配置快照（ADR-0025）：只进审计文件，stdout 键集不变
    ...(input.config !== undefined ? { config: input.config } : {}),
  });
  const auditPath = await writeAuditFile(input.auditDir, auditContent);
  // 检视转录：agent.state.messages 原样 + 合成 system；每 run 独立留档。
  // OpenCode 兼容会话（ADR-0072）与原生转录同 run 落盘：父会话在末尾追加
  // 指向各 skill 子会话的 `subagent` 工具 part。
  const transcriptPath = await persistTranscript({
    caseId: input.caseId,
    repoPath: input.repoPath,
    runId,
    finishedAt,
    runDir: input.runDir,
    systemPrompt,
    capture: outcome.transcript,
    complete: outcome.complete,
    truncated: outcome.audit.truncated,
    subagents: persisted.subagents,
    legacyNative: input.runtime.limits.sessionArtifacts.legacyNativeTranscripts,
    opencodeCompat: input.runtime.limits.sessionArtifacts.opencodeCompat,
    ...(input.shard !== undefined ? { shard: input.shard } : {}),
    ...(input.sessionGroup !== undefined ? { group: input.sessionGroup } : {}),
    ...(input.sessionAttempt !== undefined ? { attempt: input.sessionAttempt } : {}),
  });
  // 检视意见导出（ADR-0152）：单元目录不再落副本；返回空串表示由任务级写者负责。
  const reviewsPath =
    input.persistReviews === false
      ? ""
      : await persistReviewsEn({
          caseId: input.caseId,
          rep: input.rep,
          source: input.reviewMode === "repo" ? "repo-scan" : "mr",
          runId,
          modelId: input.modelId,
          finishedAt,
          runDir: input.runDir,
          findings: officialFindings,
          skillByMergeKey: outcome.skillByMergeKey,
        });
  if (shadowSelectedFindings !== undefined) {
    await writeReviewsShadowSelected(
      input.runDir,
      selectionConfig.shadowSelectedArtifact,
      buildReviewsExport({
        generatedAt: finishedAt,
        runId,
        source: input.reviewMode === "repo" ? "repo-scan" : "mr",
        caseId: input.caseId,
        rep: input.rep,
        model: input.modelId,
        findings: attachSkillAttribution(shadowSelectedFindings, outcome.skillByMergeKey),
      }),
    );
  }

  return {
    runId,
    startedAt: input.startedAt,
    finishedAt,
    findings: officialFindings,
    presentationFindings,
    suppressedFindingKeys,
    skillByMergeKey: outcome.skillByMergeKey,
    usage,
    rounds: outcome.rounds,
    toolCalls: outcome.toolCalls,
    ...(outcome.toolNameCounts !== undefined ? { toolNameCounts: outcome.toolNameCounts } : {}),
    audit,
    coverage: closedCoverage,
    complete: outcome.complete,
    transcriptPath,
    reviewsPath,
    auditPath,
    ledgerHitCount: outcome.ledgerHitCount,
    modelCalls:
      outcome.audit.requests.length +
      outcome.skillPassLog.reduce((sum, entry) => sum + entry.requestCount, 0),
    skillBashCalls: outcome.skillBashCalls,
    skillTranscriptPaths: persisted.paths,
    ...(verificationMetadata.size > 0 ? { verificationMetadata } : {}),
    ...(evidenceStatusByKey !== undefined ? { evidenceStatusByKey } : {}),
  };
}

/**
 * skill 会话转录落盘（ADR-0014 决策 13）：每个会话一份，文件名后缀
 * `-skill-<name>-r<round>`（同名 skill 重复时追加序号），返回已回填
 * `transcriptFile`（basename）的 skillPassLog 与绝对路径。
 */
async function persistSkillTranscripts(args: {
  readonly caseId: string;
  readonly repoPath: string;
  readonly runId: string;
  readonly finishedAt: Date;
  readonly runDir: string;
  readonly systemPrompt: string;
  readonly records: readonly RuleSkillPassRecord[];
  readonly transcripts: readonly SkillPassTranscript[];
  readonly legacyNative: boolean;
  readonly opencodeCompat: boolean;
  readonly shard?: { readonly index: number; readonly total: number };
  readonly group?: string;
  readonly attempt?: number;
}): Promise<{
  readonly records: readonly RuleSkillPassRecord[];
  readonly paths: readonly string[];
  readonly subagents: readonly OpenCodeSubagentRef[];
}> {
  if (args.transcripts.length === 0) {
    return { records: args.records, paths: [], subagents: [] };
  }
  const suffixes = uniqueTranscriptSuffixes(args.records);
  const enriched = [...args.records];
  const paths: string[] = [];
  const subagents: OpenCodeSubagentRef[] = [];
  // 转录是记录的按序子集（没发出过请求的失败会话没有转录）：从上次命中之后
  // 继续找 (round, skill) 相同的记录，命中即回填 basename。
  let searchFrom = 0;
  for (const transcript of args.transcripts) {
    const index = enriched.findIndex(
      (record, position) =>
        position >= searchFrom &&
        record.round === transcript.round &&
        record.skill === transcript.skill,
    );
    if (index < 0) {
      continue;
    }
    searchFrom = index + 1;
    const content = buildTranscript({
      runId: args.runId,
      caseId: args.caseId,
      repoPath: args.repoPath,
      systemPrompt: args.systemPrompt,
      capture: transcript.capture,
      complete: transcript.complete,
      truncated: transcript.truncated,
      finishedAt: args.finishedAt,
      idSuffix: suffixes[index] ?? defaultTranscriptSuffix(transcript),
    });
    sessionAddTranscript(content, {
      parentSessionId: transcriptStem(args.runId),
      site: "skill",
      skill: transcript.skill,
      round: transcript.round,
      ...(args.shard !== undefined ? { shard: args.shard.index } : {}),
      ...(args.group !== undefined ? { group: args.group } : {}),
      ...(args.attempt !== undefined ? { attempt: args.attempt } : {}),
    });
    if (args.legacyNative) {
      const filePath = await writeTranscript(args.runDir, content);
      paths.push(filePath);
      const record = enriched[index];
      if (record !== undefined) {
        enriched[index] = { ...record, transcriptFile: path.basename(filePath) };
      }
    }
    if (args.opencodeCompat) {
      // OpenCode 兼容子会话（ADR-0072）：只写增量（丢弃种子前缀），parentID 指向
      // 同 run 的主会话；sessionId 与原生 `info.id` 同值、稳定且全局唯一。
      const compat = buildOpenCodeSession({
        info: content.info,
        systemPrompt: args.systemPrompt,
        messages: transcript.capture.messages,
        parentID: transcriptStem(args.runId),
        seedCount: transcript.seedCount,
      });
      await writeOpenCodeSession(args.runDir, compat);
      subagents.push({ sessionID: compat.info.id, description: `${transcript.skill} (round ${transcript.round})` });
    }
  }
  return { records: enriched, paths, subagents };
}

/** 每个 skill pass 的稳定文件名后缀（同名 skill 重复时追加 -2、-3…） */
function uniqueTranscriptSuffixes(records: readonly RuleSkillPassRecord[]): readonly string[] {
  const seen = new Map<string, number>();
  return records.map((record) => {
    const base = defaultTranscriptSuffix({ round: record.round, skill: record.skill });
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    return count === 1 ? base : `${base}-${count}`;
  });
}

function defaultTranscriptSuffix(target: { readonly round: number; readonly skill: string }): string {
  const safe = target.skill.replace(/[^A-Za-z0-9_-]/g, "_");
  return `-skill-${safe}-r${target.round}`;
}

/** 检视转录落盘：`<runDir>/session-<runId>[-suffix].json` + OpenCode 兼容版（ADR-0072）；失败抛错 */
async function persistTranscript(args: {
  readonly caseId: string;
  readonly repoPath: string;
  readonly runId: string;
  readonly finishedAt: Date;
  readonly runDir: string;
  readonly systemPrompt: string;
  readonly capture: Parameters<typeof buildTranscript>[0]["capture"];
  readonly complete: boolean;
  readonly truncated: boolean;
  /** 指向本 run 各 skill 子会话的 `subagent` 工具 part（追加到末条 assistant） */
  readonly subagents: readonly OpenCodeSubagentRef[];
  readonly legacyNative: boolean;
  readonly opencodeCompat: boolean;
  readonly shard?: { readonly index: number; readonly total: number };
  readonly group?: string;
  readonly attempt?: number;
}): Promise<string> {
  const content = buildTranscript({
    runId: args.runId,
    caseId: args.caseId,
    repoPath: args.repoPath,
    systemPrompt: args.systemPrompt,
    capture: args.capture,
    complete: args.complete,
    truncated: args.truncated,
    finishedAt: args.finishedAt,
  });
  sessionAddTranscript(content, {
    parentSessionId: null,
    site: "main",
    ...(args.shard !== undefined ? { shard: args.shard.index } : {}),
    ...(args.group !== undefined ? { group: args.group } : {}),
    ...(args.attempt !== undefined ? { attempt: args.attempt } : {}),
  });
  if (args.opencodeCompat) {
    // OpenCode 兼容主会话（ADR-0072）：原生真源不动，另写 `<runDir>/opencode/`。
    // 父会话无 `seedCount`（全量），`subagents` 让 viewer 能点进各子会话。
    const compat = buildOpenCodeSession({
      info: content.info,
      systemPrompt: args.systemPrompt,
      messages: args.capture.messages,
      ...(args.subagents.length > 0 ? { subagents: args.subagents } : {}),
    });
    await writeOpenCodeSession(args.runDir, compat);
  }
  if (!args.legacyNative) {
    return "";
  }
  return writeTranscript(args.runDir, content);
}

/** 把审计中的过滤/门禁/预算事实投影为统一会话事件（统一文件数据流）。 */
function emitAuditEvents(
  audit: RunAudit,
  base: {
    readonly sessionId: string;
    readonly shard?: number;
    readonly group?: string;
    readonly attempt?: number;
  },
): void {
  const fields = {
    sessionId: base.sessionId,
    ...(base.shard !== undefined ? { shard: base.shard } : {}),
    ...(base.group !== undefined ? { group: base.group } : {}),
    ...(base.attempt !== undefined ? { attempt: base.attempt } : {}),
  };
  for (const rejection of audit.rejections) {
    sessionEmit(
      "candidate.reject",
      { stage: rejection.stage, reason: rejection.reason },
      { ...fields, candidateId: rejection.candidateId },
    );
  }
  for (const record of audit.candidateNormalizations ?? []) {
    sessionEmit(
      "candidate.normalize",
      { round: record.round, fields: record.fields, source: record.source },
      { ...fields, candidateId: record.candidateId, round: record.round },
    );
  }
  for (const repair of audit.pathRepairs ?? []) {
    sessionEmit("path.repair", repair, { ...fields, path: repair.to });
  }
  if (audit.genericReview !== undefined) {
    sessionEmit("generic.suppress", audit.genericReview, fields);
  }
  if (audit.tipsFilter !== undefined) {
    sessionEmit("tips.filter", audit.tipsFilter, fields);
  }
  if (audit.severityFilter !== undefined) {
    sessionEmit("severity.filter", audit.severityFilter, fields);
  }
  if (audit.evidenceGrounding !== undefined) {
    sessionEmit("evidence.check", audit.evidenceGrounding, fields);
  }
  if (audit.coverage !== undefined) {
    sessionEmit("coverage.update", audit.coverage, fields);
  }
  if (audit.coverageRepair !== undefined && audit.coverageRepair.enabled) {
    sessionEmit("coverage.repair", audit.coverageRepair, fields);
  }
  if (audit.retrievalBudget !== undefined) {
    const budget = audit.retrievalBudget;
    if (budget.readSkips > 0 || budget.searchSkips > 0) {
      sessionEmit("budget.skip", budget, fields);
    }
  }
  if (audit.toolBudget !== undefined) {
    const denied = audit.toolBudget.denied;
    if (Object.values(denied).some((count) => count > 0)) {
      sessionEmit("budget.skip", { toolBudget: audit.toolBudget }, fields);
    }
  }
  for (const skill of audit.skillPassLog ?? []) {
    if (skill.mergedCount > 0 || skill.status !== "ok") {
      sessionEmit("skill.merge", skill, {
        ...fields,
        skill: skill.skill,
        round: skill.round,
      });
    }
  }
  if (audit.modelFallback !== undefined) {
    sessionEmit("model.fallback", audit.modelFallback, fields);
  }
  for (const truncation of audit.shardTruncation ?? []) {
    sessionEmit("shard.truncate", truncation, { ...fields, path: truncation.path });
  }
}

/** 检视意见导出落盘：`<runDir>/reviews_all.json`；失败抛错 */
async function persistReviewsEn(args: {
  readonly caseId: string;
  readonly rep: number;
  readonly runId: string;
  readonly modelId: string;
  readonly finishedAt: Date;
  readonly runDir: string;
  readonly source: string;
  readonly findings: readonly Finding[];
  /** skill 来源表（ADR-0145）：只用于 reviews_all 导出附加键，不改 Finding */
  readonly skillByMergeKey?: ReadonlyMap<string, SkillAttribution>;
}): Promise<string> {
  const envelope = buildReviewsExport({
    generatedAt: args.finishedAt,
    runId: args.runId,
    source: args.source,
    caseId: args.caseId,
    rep: args.rep,
    model: args.modelId,
    findings: attachSkillAttribution(args.findings, args.skillByMergeKey),
  });
  return writeReviewsAll(args.runDir, envelope);
}
