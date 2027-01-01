import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Finding } from "../contracts/finding.js";
import type { CoverageSummary } from "../contracts/coverage.js";
import type { LedgerEntry } from "../contracts/ledger.js";
import type { LlmUsage } from "../contracts/llm.js";
import type { UsageLedgerSummary } from "../observability/usage-ledger.js";
import type {
  CacheBreakRecord,
  CandidateCompletenessAudit,
  CandidateNormalizationRecord,
  CandidateRejection,
  CandidateRejectionCounts,
  CoverageRepairAudit,
  EvidenceGroundingAudit,
  GenericReviewSuppressionRecord,
  ModelFallbackRecord,
  PathRepairRecord,
  PhaseRecord,
  RuleSkillAudit,
  RuleSkillPassRecord,
  RetrievalBudgetAudit,
  RunAudit,
  RunResult,
  SeverityFilterRecord,
  TipsFilterRecord,
  ToolCallRecord,
} from "../contracts/run.js";
import { summarizeCoverage } from "./coverage-ledger.js";

// RunRecord 投影（测量常量面）：三级键序以 t-series 记录为地面真源
// （src/run/run-record.test.ts 断言）。落盘路径：
// `<runsRoot>/runs/run.json`（ADR-0032：无 case / rep / source 目录层，
// `caseId` 只作为数据字段保留）。
//
// 请求字节不重复落盘：审计文件（auditPath）承载全部请求的可重放字节，
// 本记录保留指标所需的最小审计面（toolCallLog / phaseLog / rejections 等）。

/** 数据源标识（MR = 一次 MR 触发一次检视；repo-scan = 全仓快照扫描） */
export type ExperimentSource = "mr" | "repo-scan";

/** 二遍 Verifier 开关（P1a 恒 off） */
export type VerifierMode = "off" | "on";

/** runReview 审计的轻量投影（不含 requests；重放字节以 auditPath 为准） */
export interface AuditLight {
  readonly toolCallLog: readonly ToolCallRecord[];
  readonly phaseLog: readonly PhaseRecord[];
  readonly rejections: readonly CandidateRejection[];
  /** Cache Break 原因分类（小体量留痕，空时省键） */
  readonly cacheBreaks?: readonly CacheBreakRecord[];
  readonly truncated: boolean;
  readonly truncationReasons: readonly string[];
  /** Context Ledger 快照（恒投影——零工具调用为空数组） */
  readonly ledger?: readonly LedgerEntry[];
  /** 规则 Skill 装载留痕（N=0 ⇒ 空数组） */
  readonly ruleSkill?: readonly RuleSkillAudit[];
  /** skill 会话执行留痕（round × skill） */
  readonly skillPassLog?: readonly RuleSkillPassRecord[];
  /** 中文 tips 置信度过滤留痕（ADR-0052）：配置缺席时省键 */
  readonly tipsFilter?: TipsFilterRecord;
  /** 中文 tips / MCP 上报严重级过滤留痕：配置缺席时省键 */
  readonly severityFilter?: SeverityFilterRecord;
  /** 通用检视建议类抑制留痕：未配置 / 未丢弃时省键 */
  readonly genericReview?: GenericReviewSuppressionRecord;
  /** 候选字段归一化留痕（P1）：只在真有修复时在场 */
  readonly candidateNormalizations?: readonly CandidateNormalizationRecord[];
  /** Finding 路径修复留痕（ADR-0120）：只在真有修复时在场 */
  readonly pathRepairs?: readonly PathRepairRecord[];
  /** 候选拦截链阶段计数（P1）：只在有拦截时在场 */
  readonly rejectionCounts?: CandidateRejectionCounts;
  /** 证据接地计数（F-04）：只在 mode 非 off 且检查过候选时在场 */
  readonly evidenceGrounding?: EvidenceGroundingAudit;
  /** 检索预算计数（F-08b）：只在配置了上限时出现 */
  readonly retrievalBudget?: RetrievalBudgetAudit;
  /** 覆盖缺口补漏（F-01b）：只在启用时在场 */
  readonly coverageRepair?: CoverageRepairAudit;
  /** RQ-27：兄弟缺陷补检，只在启用时在场 */
  readonly candidateCompleteness?: CandidateCompletenessAudit;
  /** 覆盖账本 JSON 汇总（F-01c）：只在 pass 携带 coverage 时在场 */
  readonly coverageSummary?: CoverageSummary;
  /** 用量账本摘要（ADR-0066）：按 source / model 聚合，审计与 run.json 同源 */
  readonly usageLedger?: UsageLedgerSummary;
}

/** RunResult 快照（audit 以轻量投影落盘） */
export interface RunSnapshot {
  readonly findings: readonly Finding[];
  readonly usage: LlmUsage;
  readonly rounds: number;
  readonly toolCalls: number;
  readonly audit: AuditLight;
  readonly auditPath: string;
  /**
   * 单遍主转录路径（绝对路径；ADR-0088）。分片路径缺席（`shards[]` 已有每片
   * 路径）；旧记录缺席——export 走 legacy shim，不猜文件。
   */
  readonly transcriptPath?: string;
  /**
   * 域外显式降级标注（#12 MR 边界护栏）：结果顶层字段（非审计字段），
   * 界内缺席省键（旧记录无此键——缺席兼容）。
   */
  readonly domainWarning?: string;
}

/** 分片记录（ADR-0039 决策 7）：只在分片模式出现；单片路径整键缺席 */
export interface ShardRecord {
  /** 1-based 片号 */
  readonly index: number;
  /** 该片首次模型请求时刻派生的 runId */
  readonly runId: string;
  /** 本片文件块数 */
  readonly files: number;
  /** 本片 diff 字符数 */
  readonly chars: number;
  readonly complete: boolean;
  readonly truncated: boolean;
  readonly usage: LlmUsage;
  readonly rounds: number;
  readonly toolCalls: number;
  /** 片内主转录：相对 `<runsRoot>/runs` 的 POSIX 路径（export 寻址用；旧产物关闭时缺席） */
  readonly transcriptFile?: string;
  /** 片内完整审计：相对 `<runsRoot>/audit` 的 POSIX 路径（不是 runs 根） */
  readonly auditFile: string;
  /** 全局边界护栏派生的降级文案（未降级省键） */
  readonly domainWarning?: string;
}

/**
 * 全仓组记录（ADR-0152）：任务级 `run.json.groups[]` 的条目。
 * 组内 `run.json` 仍是 `recordFile` 指向的运行记录；本条目只做任务级索引。
 */
export interface GroupRecord {
  readonly index: number;
  readonly key: string;
  /** 组目录 slug（`gNNN-<key>`） */
  readonly slug: string;
  /** 1-based 尝试序号（目录 `attempt-<NN>`） */
  readonly attempt: number;
  readonly runId?: string;
  readonly files: number;
  readonly chars: number;
  readonly status: "done" | "failed" | "skipped";
  readonly usage?: LlmUsage;
  readonly rounds?: number;
  readonly toolCalls?: number;
  /** 主转录：相对 `<task>/runs` 的 POSIX 路径 */
  readonly transcriptFile?: string;
  /** 完整审计：相对 `<task>/audit` 的 POSIX 路径 */
  readonly auditFile?: string;
  /** 组记录：相对 `<task>/runs` 的 POSIX 路径 */
  readonly recordFile?: string;
  readonly error?: string;
  readonly skipReason?: string;
}

/** 一次运行的持久化记录（断点续跑与报告重建的数据源） */
export interface RunRecord {
  /**
   * 产物布局版本（ADR-0152）：新运行恒写 2；旧记录无此键（读端不依赖）。
   * 2 = 任务级双树 + `runs/<kind>/<unit>/<execution>/`。
   */
  readonly layoutVersion?: 2;
  /** 统一检视会话文件（相对 `runs/` 的 POSIX 路径；ADR 统一会话入口） */
  readonly sessionFile?: string;
  readonly source: ExperimentSource;
  readonly caseId: string;
  readonly rep: number;
  readonly model: string;
  readonly verifier: VerifierMode;
  readonly completedAt: string;
  /** 基线（六阶段循环单遍自证）结果快照 */
  readonly baseline: RunSnapshot;
  /** P1a verifier off：复核档缺省 null */
  readonly effective: RunSnapshot | null;
  /** P1a verifier off：复核留痕缺省 null */
  readonly verifierPass: null;
  /** 分片留痕（ADR-0039）：多片时在场，单片/旧记录整键缺席 */
  readonly shards?: readonly ShardRecord[];
  /** 全仓组留痕（ADR-0152）：Repo 任务级记录在场；MR/旧记录整键缺席 */
  readonly groups?: readonly GroupRecord[];
  /**
   * 模型替换留痕（ADR-0080）：只在 `--model` 因 model-not-found 降级时在场；
   * `model` 字段已是生效值。无替换整键缺席（零字节漂移）。
   */
  readonly modelFallback?: ModelFallbackRecord;
}

/** RunResult → 轻量快照（去 requests；路径来自 RunResult.auditPath） */
export function toRunSnapshot(result: RunResult): RunSnapshot {
  return {
    findings: result.findings,
    usage: result.usage,
    rounds: result.rounds,
    toolCalls: result.toolCalls,
    audit: toAuditLight(result.audit),
    auditPath: result.auditPath ?? "",
    ...(result.transcriptPath !== undefined && result.transcriptPath !== ""
      ? { transcriptPath: result.transcriptPath }
      : {}),
    ...(result.domainWarning !== undefined ? { domainWarning: result.domainWarning } : {}),
  };
}

export function toAuditLight(audit: RunAudit): AuditLight {
  return {
    toolCallLog: audit.toolCallLog,
    phaseLog: audit.phaseLog,
    rejections: audit.rejections,
    ...(audit.cacheBreaks !== undefined && audit.cacheBreaks.length > 0
      ? { cacheBreaks: audit.cacheBreaks }
      : {}),
    truncated: audit.truncated,
    truncationReasons: audit.truncationReasons,
    ...(audit.ledger !== undefined ? { ledger: audit.ledger } : {}),
    ...(audit.ruleSkill !== undefined ? { ruleSkill: audit.ruleSkill } : {}),
    ...(audit.skillPassLog !== undefined ? { skillPassLog: audit.skillPassLog } : {}),
    ...(audit.tipsFilter !== undefined ? { tipsFilter: audit.tipsFilter } : {}),
    ...(audit.severityFilter !== undefined ? { severityFilter: audit.severityFilter } : {}),
    ...(audit.genericReview !== undefined ? { genericReview: audit.genericReview } : {}),
    ...(audit.candidateNormalizations !== undefined
      ? { candidateNormalizations: audit.candidateNormalizations }
      : {}),
    ...(audit.pathRepairs !== undefined ? { pathRepairs: audit.pathRepairs } : {}),
    ...(audit.rejectionCounts !== undefined ? { rejectionCounts: audit.rejectionCounts } : {}),
    ...(audit.evidenceGrounding !== undefined
      ? { evidenceGrounding: audit.evidenceGrounding }
      : {}),
    ...(audit.retrievalBudget !== undefined
      ? { retrievalBudget: audit.retrievalBudget }
      : {}),
    ...(audit.coverageRepair !== undefined ? { coverageRepair: audit.coverageRepair } : {}),
    ...(audit.candidateCompleteness !== undefined
      ? { candidateCompleteness: audit.candidateCompleteness }
      : {}),
    ...(audit.coverage !== undefined ? { coverageSummary: summarizeCoverage(audit.coverage) } : {}),
    ...(audit.usageLedger !== undefined ? { usageLedger: audit.usageLedger } : {}),
  };
}

/** 组装 baseline-only 记录（verifier off 档：effective / verifierPass 恒 null） */
export function buildRunRecord(args: {
  readonly source: ExperimentSource;
  readonly caseId: string;
  readonly rep: number;
  readonly model: string;
  readonly completedAt: Date;
  readonly result: RunResult;
  /** 分片留痕（ADR-0039）：只在多片时传入；缺席 = 单片零变更 */
  readonly shards?: readonly ShardRecord[];
  /** 全仓组留痕（ADR-0152）：Repo 任务级传入；缺席整键省略 */
  readonly groups?: readonly GroupRecord[];
  /** 模型替换留痕（ADR-0080）：只在真发生降级时传入；缺席整键省略 */
  readonly modelFallback?: ModelFallbackRecord;
  /** 统一检视会话文件（相对 runs/ 的 POSIX 路径） */
  readonly sessionFile?: string;
}): RunRecord {
  return {
    layoutVersion: 2,
    ...(args.sessionFile !== undefined ? { sessionFile: args.sessionFile } : {}),
    source: args.source,
    caseId: args.caseId,
    rep: args.rep,
    model: args.model,
    verifier: "off",
    completedAt: args.completedAt.toISOString(),
    baseline: toRunSnapshot(args.result),
    effective: null,
    verifierPass: null,
    ...(args.shards !== undefined ? { shards: args.shards } : {}),
    ...(args.groups !== undefined ? { groups: args.groups } : {}),
    ...(args.modelFallback !== undefined ? { modelFallback: args.modelFallback } : {}),
  };
}

/**
 * 运行输出目录：`<runsRoot>/runs`（ADR-0032）。
 * 运行记录（`run.json`）、检视转录（`session-*.json`）与检视意见导出
 * （`reviews_*.json`）共用此目录——单点定义防布局漂移。
 * 不再有 `<source>/<caseId>/rep-<N>` 层：一个 `--out` 就是一次 run 的输出。
 */
export function runDirPath(runsRoot: string): string {
  return path.join(runsRoot, "runs");
}

/** 审计输出目录：`<runsRoot>/audit`（与 `runs/` 并列，ADR-0032） */
export function auditDirPath(runsRoot: string): string {
  return path.join(runsRoot, "audit");
}

/** 记录文件路径：`<runsRoot>/runs/run.json` */
export function runRecordPath(runsRoot: string): string {
  return path.join(runDirPath(runsRoot), "run.json");
}

/** 显式 run 目录下的记录文件：`<runDir>/run.json`（Phase 2 显式目录） */
export function runRecordPathAt(runDir: string): string {
  return path.join(path.resolve(runDir), "run.json");
}

/** 落盘记录（mkdir 递归 + 2 空格缩进 + 尾随换行）；失败显式抛错 */
export async function writeRunRecord(runsRoot: string, record: RunRecord): Promise<string> {
  return writeRunRecordAt(runDirPath(runsRoot), record);
}

/**
 * 落盘到**显式 run 目录**（`<runDir>/run.json`）。MR 分片 / Repo 组用显式
 * `runDir` 时走这里，不再从 `runsRoot` 反推（ADR-0152）。
 */
export async function writeRunRecordAt(runDir: string, record: RunRecord): Promise<string> {
  const filePath = runRecordPathAt(runDir);
  try {
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, `${JSON.stringify(record, null, 2)}\n`, "utf8");
    return filePath;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `failed to persist run record ${record.source}/${record.caseId}/rep-${record.rep}: ${message}`,
      { cause: error },
    );
  }
}
