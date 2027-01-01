import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { CoverageLedger } from "../contracts/coverage.js";
import type { Finding } from "../contracts/finding.js";
import type { LedgerEntry } from "../contracts/ledger.js";
import type { LlmUsage } from "../contracts/llm.js";
import type {
  CacheBreakRecord,
  CandidateNormalizationRecord,
  CandidateRejection,
  CandidateRejectionCounts,
  CoverageRepairAudit,
  GenericReviewSuppressionRecord,
  GroupAuditRecord,
  LiteAuditRecord,
  RetrievalBudgetAudit,
  MrBoundaryRecord,
  MrFilterRecord,
  ModelFallbackRecord,
  PhaseRecord,
  RuleSkillAudit,
  RuleSkillPassRecord,
  RunAudit,
  SeverityFilterRecord,
  ShardAuditRecord,
  ShardTruncationRecord,
  SkillOnlyAuditRecord,
  SkillReviewRecord,
  TipsFormatAudit,
  TipsFilterRecord,
  ToolCallRecord,
  WireRequest,
} from "../contracts/run.js";
import type { ConfigSnapshot } from "../shared/config.js";
import type { UsageLedgerSummary } from "../observability/usage-ledger.js";

// 审计投影（测量常量面）：AuditFileContent 字段集与键序和 DSH 线审计文件
// 逐键一致（t-series 审计为地面真源，src/audit/audit-writer.test.ts 断言）。
// requests[] = onPayload 序列化点捕获（WireRequest：model/effort/messages/
// tools/wireBody），承载全部请求的可重放字节。

/**
 * 审计文件内容 = RunAudit + usage + findings + run 元数据。
 * 每次运行的请求字节（requests 数组即可重放的完整请求）、工具调用、usage
 * 记账、最终 Finding 全量落盘。
 */
export interface AuditFileContent {
  readonly runId: string;
  readonly caseId: string;
  readonly model: string;
  readonly effort: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly durationMs: number;
  readonly rounds: number;
  readonly toolCalls: number;
  readonly truncated: boolean;
  readonly truncationReasons: readonly string[];
  readonly usage: LlmUsage;
  readonly findings: readonly Finding[];
  readonly phaseLog: readonly PhaseRecord[];
  readonly rejections: readonly CandidateRejection[];
  /** 相邻请求前缀分歧的 Cache Break 原因分类（与 rejections/phaseLog 同级留痕） */
  readonly cacheBreaks: readonly CacheBreakRecord[];
  readonly requests: readonly WireRequest[];
  readonly toolCallLog: readonly ToolCallRecord[];
  /** Context Ledger 快照（恒投影；零工具调用为空数组） */
  readonly ledger?: readonly LedgerEntry[];
  /**
   * MR 边界护栏降级留痕（#12：度量值 + 降级决策；界内缺省省键）。
   * 键序纪律：pi 线新增可选尾键，只加在 AuditFileContent 尾部
   * （同 ledger 先例）。
   */
  readonly mrBoundary?: MrBoundaryRecord;
  /**
   * 输入预过滤留痕（大 diff 第一期）：无剔除时缺席（零静默：剔了必有账）。
   * 键序紧跟 mrBoundary，不扰动既有前缀键的相对顺序。
   */
  readonly mrFilter?: MrFilterRecord;
  /** 规则 Skill 装载留痕（恒为数组，N=0 ⇒ 空数组） */
  readonly ruleSkill?: readonly RuleSkillAudit[];
  /** 流程 Skill 装载留痕（ADR-0144）：只在传了 --skill 时出现 */
  readonly flowSkill?: readonly RuleSkillAudit[];
  /** skill 会话执行留痕（round × skill） */
  readonly skillPassLog?: readonly RuleSkillPassRecord[];
  /**
   * 分片留痕（ADR-0039）：只在分片模式出现；单片路径整键缺席（零漂移）。
   * 紧接 skillPassLog，config 仍是最后一个可选尾键。
   */
  readonly shards?: readonly ShardAuditRecord[];
  /**
   * 全仓组索引（ADR-0152）：只在 Repo 任务级审计出现（组内审计仍完整）。
   * 键序紧跟 shards，MR 审计零漂移。
   */
  readonly groups?: readonly GroupAuditRecord[];
  /** lite 阶段档留痕：只在 lite 模式出现 */
  readonly lite?: LiteAuditRecord;
  /** Skill-only 检视模式留痕（ADR-0153）：只在 `--skill-only` 出现 */
  readonly skillOnly?: SkillOnlyAuditRecord;
  /**
   * 单文件块超预算截取留痕（ADR-0070）：只在真有截取时在场（零漂移）。
   * 紧接 shards，config 仍是最后一个可选尾键。
   */
  readonly shardTruncation?: readonly ShardTruncationRecord[];
  /**
   * 中文 tips 置信度过滤留痕（ADR-0052）：阈值来自 `limits.confidence.min`；
   * 配置缺席（内核直调 / 测试）时整键省略。紧接 shards，config 仍是最后可选尾键。
   */
  readonly tipsFilter?: TipsFilterRecord;
  /**
   * 中文 tips / MCP 上报严重级过滤留痕：阈值来自 `limits.severity.min`；
   * 配置缺席（内核直调 / 测试）时整键省略。紧接 tipsFilter。
   */
  readonly severityFilter?: SeverityFilterRecord;
  /** 通用检视建议类抑制留痕：未配置 / 未丢弃时省键 */
  readonly genericReview?: GenericReviewSuppressionRecord;
  /** 候选字段归一化留痕（P1）：只在真有修复时在场 */
  readonly candidateNormalizations?: readonly CandidateNormalizationRecord[];
  /** tips 四段式格式修复留痕：只在真有修复 / 未修复时在场 */
  readonly tipsFormat?: TipsFormatAudit;
  /** 候选拦截链阶段计数（P1）：只在有拦截时在场 */
  readonly rejectionCounts?: CandidateRejectionCounts;
  /** Skill 包检视留痕：只在本次 diff 命中 skill 根时在场（缺省省键） */
  readonly skillReview?: SkillReviewRecord;
  /**
   * 覆盖账本（F-01a）：文件 × hunk 三态；只在 pass 携带时出现。
   * 键序在 config / modelFallback 之前，保持 modelFallback 为最后一个可选键。
   */
  readonly coverage?: CoverageLedger;
  /**
   * 覆盖缺口补漏（F-01b）：只在启用补漏时出现；缺省省键。
   * 键序紧接 coverage，config / modelFallback 仍在尾部。
   */
  readonly coverageRepair?: CoverageRepairAudit;
  /** 检索预算计数（F-08b）：只在配置了上限时出现 */
  readonly retrievalBudget?: RetrievalBudgetAudit;
  /**
   * 本 pass 的 LLM 调用账本摘要（source / model 聚合）：只在真有调用时出现。
   * 键序在 config / modelFallback 之前，保持 modelFallback 为最后一个可选键。
   */
  readonly usageLedger?: UsageLedgerSummary;
  /** Phase 6 反驳式核验审计（ADR-0157；仅实验启用时在场） */
  readonly verification?: import("../contracts/verification.js").VerificationAudit;
  /** 确定性全局选择审计（ADR-0157；仅实验启用时在场） */
  readonly findingSelection?: import("../contracts/verification.js").FindingSelectionAudit;
  /** 呈现层高可信分层审计（RQ-25 TODO-3；仅 trustTier.mode != off 时在场） */
  readonly trustTier?: import("../contracts/verification.js").TrustTierAudit;
  /**
   * 生效配置快照（ADR-0025）：全量非秘密生效值 + 来源 + digest；秘密只记
   * `set|missing`。只进审计文件（stdout 键集不变）。直调内核（测试/嵌入）可缺省。
   */
  readonly config?: ConfigSnapshot;
  /**
   * 模型替换留痕（ADR-0080）：只在 `--model` 因 model-not-found 降级到
   * `model.default` 时在场；无替换整键缺席（零字节漂移）。恒为最后一个可选键。
   */
  readonly modelFallback?: ModelFallbackRecord;
}

/**
 * runId = 本次 run **首次模型请求时刻**（UTC，毫秒精度），形如
 * `20261031_101010_123`（日期 / 时间 / 毫秒三段用下划线分隔，不含点号）。
 *
 * 单点同时供给审计文件名（`<out>/audit/<runId>.json`）、转录文件名中段
 * （`session-<runId>[-skill-...].json`）与转录/导出的 `runId` 字段，
 * 三者可互推。`caseId` 只作为数据字段保留，不进入任何路径或文件名。
 */
export function buildRunId(firstRequestAt: Date): string {
  const [date, rest] = firstRequestAt.toISOString().split("T");
  const [time, ms] = (rest ?? "").replace("Z", "").split(".");
  return `${(date ?? "").replace(/-/g, "")}_${(time ?? "").replace(/:/g, "")}_${ms ?? "000"}`;
}

export function buildAuditFileContent(args: {
  readonly runId: string;
  readonly caseId: string;
  readonly model: string;
  readonly effort: string;
  readonly startedAt: Date;
  readonly finishedAt: Date;
  readonly rounds: number;
  readonly toolCalls: number;
  readonly usage: LlmUsage;
  readonly findings: readonly Finding[];
  readonly audit: RunAudit;
  readonly ledger?: readonly LedgerEntry[];
  readonly mrBoundary?: MrBoundaryRecord;
  readonly mrFilter?: MrFilterRecord;
  readonly config?: ConfigSnapshot;
}): AuditFileContent {
  return {
    runId: args.runId,
    caseId: args.caseId,
    model: args.model,
    effort: args.effort,
    startedAt: args.startedAt.toISOString(),
    finishedAt: args.finishedAt.toISOString(),
    durationMs: args.finishedAt.getTime() - args.startedAt.getTime(),
    rounds: args.rounds,
    toolCalls: args.toolCalls,
    truncated: args.audit.truncated,
    truncationReasons: args.audit.truncationReasons,
    usage: args.usage,
    findings: args.findings,
    phaseLog: args.audit.phaseLog,
    rejections: args.audit.rejections,
    cacheBreaks: args.audit.cacheBreaks,
    requests: args.audit.requests,
    toolCallLog: args.audit.toolCallLog,
    ...(args.ledger !== undefined ? { ledger: args.ledger } : {}),
    ...(args.mrBoundary !== undefined ? { mrBoundary: args.mrBoundary } : {}),
    ...(args.mrFilter !== undefined ? { mrFilter: args.mrFilter } : {}),
    ...(args.audit.ruleSkill !== undefined ? { ruleSkill: args.audit.ruleSkill } : {}),
    ...(args.audit.flowSkill !== undefined ? { flowSkill: args.audit.flowSkill } : {}),
    ...(args.audit.skillPassLog !== undefined ? { skillPassLog: args.audit.skillPassLog } : {}),
    ...(args.audit.shards !== undefined ? { shards: args.audit.shards } : {}),
    ...(args.audit.groups !== undefined ? { groups: args.audit.groups } : {}),
    ...(args.audit.lite !== undefined ? { lite: args.audit.lite } : {}),
    ...(args.audit.skillOnly !== undefined ? { skillOnly: args.audit.skillOnly } : {}),
    ...(args.audit.toolBudget !== undefined ? { toolBudget: args.audit.toolBudget } : {}),
    ...(args.audit.explorationPlan !== undefined
      ? { explorationPlan: args.audit.explorationPlan }
      : {}),
    ...(args.audit.explorationCoverage !== undefined
      ? { explorationCoverage: args.audit.explorationCoverage }
      : {}),
    ...(args.audit.fileCoverage !== undefined
      ? { fileCoverage: args.audit.fileCoverage }
      : {}),
    ...(args.audit.timeBudget !== undefined ? { timeBudget: args.audit.timeBudget } : {}),
    ...(args.audit.shardTruncation !== undefined
      ? { shardTruncation: args.audit.shardTruncation }
      : {}),
    ...(args.audit.tipsFilter !== undefined ? { tipsFilter: args.audit.tipsFilter } : {}),
    ...(args.audit.severityFilter !== undefined ? { severityFilter: args.audit.severityFilter } : {}),
    ...(args.audit.genericReview !== undefined ? { genericReview: args.audit.genericReview } : {}),
    ...(args.audit.candidateNormalizations !== undefined
      ? { candidateNormalizations: args.audit.candidateNormalizations }
      : {}),
    ...(args.audit.tipsFormat !== undefined ? { tipsFormat: args.audit.tipsFormat } : {}),
    ...(args.audit.rejectionCounts !== undefined
      ? { rejectionCounts: args.audit.rejectionCounts }
      : {}),
    ...(args.audit.evidenceGrounding !== undefined
      ? { evidenceGrounding: args.audit.evidenceGrounding }
      : {}),
    ...(args.audit.skillReview !== undefined ? { skillReview: args.audit.skillReview } : {}),
    ...(args.audit.coverage !== undefined ? { coverage: args.audit.coverage } : {}),
    ...(args.audit.coverageRepair !== undefined
      ? { coverageRepair: args.audit.coverageRepair }
      : {}),
    ...(args.audit.candidateCompleteness !== undefined
      ? { candidateCompleteness: args.audit.candidateCompleteness }
      : {}),
    ...(args.audit.retrievalBudget !== undefined
      ? { retrievalBudget: args.audit.retrievalBudget }
      : {}),
    ...(args.audit.usageLedger !== undefined ? { usageLedger: args.audit.usageLedger } : {}),
    ...(args.audit.verification !== undefined
      ? { verification: args.audit.verification }
      : {}),
    ...(args.audit.findingSelection !== undefined
      ? { findingSelection: args.audit.findingSelection }
      : {}),
    ...(args.audit.trustTier !== undefined ? { trustTier: args.audit.trustTier } : {}),
    ...(args.config !== undefined ? { config: args.config } : {}),
    // 模型替换留痕（ADR-0080）：无替换整键缺席（零字节漂移）
    ...(args.audit.modelFallback !== undefined
      ? { modelFallback: args.audit.modelFallback }
      : {}),
  };
}

/** 写审计文件（<auditDir>/<runId>.json），返回绝对路径；失败显式抛错 */
export async function writeAuditFile(auditDir: string, content: AuditFileContent): Promise<string> {
  const dir = path.resolve(auditDir);
  try {
    await mkdir(dir, { recursive: true });
    const filePath = path.join(dir, `${content.runId}.json`);
    await writeFile(filePath, `${JSON.stringify(content, null, 2)}\n`, "utf8");
    return filePath;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`failed to persist audit file for run ${content.runId}: ${message}`, { cause: error });
  }
}
