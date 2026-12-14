// 运行统计（B-01）：一次运行的耗时 / token / 请求 / 工具 / 成本 / findings 快照。
// 纪律：纯只读投影 + 新增文件；不改 stdout / MCP / run.json / 审计字节。
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { calculateCost } from "@earendil-works/pi-ai";

import type { Finding } from "../contracts/finding.js";
import type { LlmUsage } from "../contracts/llm.js";
import type { RunRecord } from "../run/run-record.js";
import type { ReviewRunResult } from "../run/review-run.js";
import type { RepoJobManifest } from "../repo-spike/job.js";
import { attemptDirName, groupSlug } from "../repo-spike/output.js";
import type { RepoSpikeResult } from "../repo-spike/types.js";
import { reviewModelOf } from "../provider/pi-client.js";
import { llmUsageToPiUsage } from "../provider/usage-map.js";
import {
  AGENT_USAGE_SOURCES,
  ONE_SHOT_USAGE_SOURCES,
  summarizeUsage,
  type UsageAggregate,
  type UsageBucketSummary,
  type UsageLedger,
  type UsageLedgerSummary,
  type UsageSource,
} from "./usage-ledger.js";
import { buildStageBreakdown, type StageClock } from "../cli/stage-clock.js";
import { REVIEW_PI_VERSION } from "../shared/version.js";

export const RUN_STATS_FILENAME = "review-stats.json";

const STAGE_KEYS = [
  "startupMs",
  "auditMs",
  "reportMs",
  "tipsMs",
  "summaryMs",
  "settleMs",
  "otherMs",
] as const;

const REJECTION_STAGES = [
  "SCHEMA_INVALID",
  "NO_EVIDENCE",
  "EVIDENCE_UNGROUNDED",
  "VERIFICATION_FAILED",
  "OUT_OF_SCOPE",
  "DUPLICATE_ID",
] as const;

type StageKey = (typeof STAGE_KEYS)[number];

export interface RunStatsUsage {
  readonly calls: number;
  readonly attempts?: number;
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly total: number;
  readonly cacheHitRate: number;
  readonly missingUsageCalls?: number;
}

export interface RunStats {
  readonly schemaVersion: 1;
  readonly generatedAt: string;
  readonly taskId: string;
  readonly command: "review" | "repo-review";
  readonly mode: "mr" | "repo";
  readonly status: "ok" | "partial" | "skipped" | "failed";
  readonly exitCode: number;
  readonly version: string;
  readonly skipReason?: string;
  readonly model: {
    readonly review: string;
    readonly oneShot: readonly string[];
  };
  readonly duration: {
    readonly totalMs: number;
    readonly stages: Readonly<Record<StageKey, number>>;
    readonly phases: readonly {
      readonly shard: number | null;
      /** 全仓模式：组 key（MR 模式无此字段） */
      readonly group?: string;
      readonly round: number;
      readonly index: number;
      readonly phase: string;
      readonly startedAt: string;
      readonly endedAt: string;
      readonly durationMs: number;
      readonly shareOfAudit: number;
    }[];
    readonly skills: readonly {
      readonly name: string;
      readonly kind: "rule" | "flow";
      readonly round: number;
      readonly shard: number | null;
      /** 全仓模式：组 key（MR 模式无此字段） */
      readonly group?: string;
      readonly status?: string;
      readonly durationMs: number;
      readonly requestCount?: number;
      readonly toolCallCount?: number;
      readonly candidateCount?: number;
      readonly shareOfTotal: number;
    }[];
  };
  readonly requests: {
    readonly calls: number;
    readonly attempts: number;
    readonly missingUsageCalls: number;
  };
  readonly tokens: {
    readonly input: {
      readonly uncached: number;
      readonly cacheRead: number;
      readonly cacheWrite: number;
      readonly total: number;
    };
    readonly output: number;
    readonly total: number;
    readonly cacheHitRate: number;
  };
  readonly usage: {
    readonly agent: RunStatsUsage;
    readonly oneShot: RunStatsUsage;
    readonly bySource: Readonly<Record<string, RunStatsUsage>>;
    readonly byModel: Readonly<Record<string, RunStatsUsage>>;
    readonly bySkill: readonly (RunStatsUsage & {
      readonly name: string;
      readonly kind: "rule" | "flow";
    })[];
  };
  readonly tools: {
    readonly totalCalls: number;
    readonly main: number;
    readonly skill: number;
    readonly skillBash: number;
    readonly byName: Readonly<Record<string, number>>;
  };
  readonly findings: {
    readonly count: number;
    readonly presentationCount?: number;
    readonly bySeverity: Readonly<Record<"P0" | "P1" | "P2" | "P3", number>>;
    readonly byCategory: Readonly<Record<string, number>>;
    readonly rejectedByStage: Readonly<Record<string, number>>;
  };
  readonly cost: {
    readonly currency: "USD";
    readonly total: number;
    readonly breakdown: {
      readonly input: number;
      readonly output: number;
      readonly cacheRead: number;
      readonly cacheWrite: number;
    };
    readonly pricingSource: string;
  };
  readonly runs: readonly {
    readonly runId?: string;
    readonly kind: "single" | "shard" | "group";
    /**
     * MR 分片：执行实例目录名 `run-<entryTs>`（同一次 CLI 调用所有片共享）；
     * Repo 组：1-based 重试序号（`attempt-<NN>` 的 NN）。
     */
    readonly attempt?: string | number;
    readonly shard?: number;
    readonly group?: string;
    readonly status: string;
    readonly startedAt?: string;
    readonly finishedAt?: string;
    readonly durationMs?: number;
    readonly usage?: RunStatsUsage;
    readonly requests?: { readonly calls: number; readonly attempts: number };
    readonly tools?: {
      readonly totalCalls: number;
      readonly main: number;
      readonly skill: number;
      readonly skillBash: number;
    };
    readonly findings?: number;
    /** 单元执行目录，相对 `<task>`（MR：`runs` / `runs/shards/sNN/run-…`；Repo：`runs/groups/<slug>/attempt-<NN>`） */
    readonly runDir?: string;
    /** 记录文件，相对 `<task>`（MR 任务级 `runs/run.json`；Repo 组内 run.json） */
    readonly recordPath?: string;
    /** 审计文件，相对 `<task>`（两种模式都是 `audit/…`） */
    readonly auditPath?: string;
    readonly failureReason?: string;
  }[];
}

export interface MrRunStatsInput {
  readonly taskId: string;
  /** failed = 检视开始后异常退出（结果可能只有部分时间 / 用量） */
  readonly status: "ok" | "partial" | "skipped" | "failed";
  readonly exitCode: number;
  readonly modelId: string;
  readonly baseUrl: string;
  readonly ledger?: UsageLedger;
  readonly stageClock: StageClock;
  readonly record?: RunRecord;
  readonly reviewed?: ReviewRunResult;
  readonly skillBashCalls?: number;
  readonly skipReason?: string;
  readonly now: number;
  readonly runsRoot: string;
}

export interface RepoRunStatsInput {
  readonly taskId: string;
  readonly status: "ok" | "partial" | "skipped" | "failed";
  readonly exitCode: number;
  readonly modelId?: string;
  readonly baseUrl?: string;
  readonly result: RepoSpikeResult;
  readonly job: RepoJobManifest;
  readonly startedAt: number;
  readonly now: number;
  readonly outDir: string;
  /**
   * 组级工具 / 拒绝明细（run.ts 在组执行后收集；只进 stats，
   * 不进 repo-review-result.json / job.json）。
   */
  readonly groupStats?: ReadonlyMap<number, RepoGroupStats>;
}

/** 一个全仓组的工具与拒绝计数（缺失 = 未执行 / 失败组） */
export interface RepoGroupStats {
  /** 主会话工具数（`record.baseline.toolCalls`，不含 Skill） */
  readonly toolCalls: number;
  readonly skillToolCalls: number;
  readonly skillBashCalls: number;
  readonly byName: Readonly<Record<string, number>>;
  readonly rejectedByStage: Readonly<Record<string, number>>;
  /** 组内六阶段真实起止（`ReviewRunResult.timings.phaseSpans`；resume 组缺席） */
  readonly phases?: readonly RepoGroupPhase[];
  /** 组内 Skill 耗时与计数（进度事件；resume 组缺席） */
  readonly skills?: readonly RepoGroupSkill[];
  /** 组内 Skill 用量（`UsageLedger` 中带 skill 名的条目；resume 组缺席） */
  readonly bySkill?: readonly RepoGroupSkillUsage[];
}

export interface RepoGroupPhase {
  readonly round: number;
  readonly index: number;
  readonly phase: string;
  readonly startedAt: number;
  readonly endedAt: number;
}

export interface RepoGroupSkill {
  readonly name: string;
  readonly kind: "rule" | "flow";
  readonly round: number;
  readonly status?: string;
  readonly durationMs: number;
  readonly requestCount?: number;
  readonly toolCallCount?: number;
  readonly candidateCount?: number;
}

export interface RepoGroupSkillUsage {
  readonly name: string;
  readonly kind: "rule" | "flow";
  readonly calls: number;
  readonly usage: LlmUsage;
}

export function buildMrRunStats(input: MrRunStatsInput): RunStats {
  const ledger = input.ledger;
  const aggregate = ledger?.aggregate();
  const usage = aggregate?.usage ?? zeroUsage();
  const summary = ledger !== undefined ? summarizeUsage(ledger) : undefined;
  const record = input.record;
  const findings = record?.baseline.findings ?? [];
  const audit = record?.baseline.audit;
  const skillBash = input.skillBashCalls ?? 0;
  const mainTools = record?.baseline.toolCalls ?? audit?.toolCallLog?.length ?? 0;
  const skillTools = (audit?.skillPassLog ?? []).reduce(
    (sum, entry) => sum + entry.toolCallCount,
    0,
  );
  // 分片聚合审计的 toolCallLog 为空；优先用 run 层逐片计数（B-01）。
  const toolNames =
    input.reviewed?.shardToolNames !== undefined
      ? mergeToolNameCounts(Object.values(input.reviewed.shardToolNames))
      : (input.reviewed?.toolNameCounts ?? toolNameCounts(audit?.toolCallLog));
  const stages = stageDurations(input.stageClock, input.now);
  const phases = phaseEntries(input.stageClock, stages.auditMs);
  const skills = skillEntries(input.stageClock, audit, stages.totalMs, ledger);
  const cost = costOfAggregate(aggregate, input.baseUrl);
  const status = input.status;
  // 单遍 runs[] 只算 Agent（主会话 + skill）；一次性调用按任务级汇总，不混进 runs。
  const agentAggregate = ledger?.aggregate({ sources: ["agent", "skill"] });
  const agentUsage = agentAggregate?.usage ?? usage;
  const singleCalls = input.reviewed?.modelCalls ?? agentAggregate?.calls ?? 0;
  // 路径口径（ADR-0152 Phase 5）：runs[] 的 runDir / recordPath / auditPath
  // 统一相对 `<task>`；MR 的输入仍是 `<task>/runs`，任务根取父目录。
  const taskDir = path.dirname(path.resolve(input.runsRoot));
  const runs =
    status === "skipped"
      ? []
      : record?.shards !== undefined
        ? record.shards.map((shard) =>
            shardRunEntry(shard, input.stageClock, input.now, ledger),
          )
        : [singleRunEntry(input, record, agentUsage, mainTools + skillTools, singleCalls, taskDir)];

  return {
    schemaVersion: 1,
    generatedAt: new Date(input.now).toISOString(),
    taskId: input.taskId,
    command: "review",
    mode: "mr",
    status,
    exitCode: input.exitCode,
    ...(input.skipReason !== undefined ? { skipReason: input.skipReason } : {}),
    version: REVIEW_PI_VERSION,
    model: {
      review: input.modelId,
      oneShot: oneShotModels(ledger),
    },
    duration: {
      totalMs: stages.totalMs,
      stages: stages.stages,
      phases,
      skills,
    },
    requests: {
      calls: aggregate?.calls ?? 0,
      attempts: aggregate?.attempts ?? 0,
      missingUsageCalls: aggregate?.missingUsageCalls ?? 0,
    },
    tokens: tokenStats(usage),
    usage: {
      agent: usageStats(partition(aggregate, ["agent", "skill"])),
      oneShot: usageStats(partition(aggregate, ONE_SHOT_SOURCES)),
      bySource: recordOf(summary?.bySource ?? {}, bucketStats),
      byModel: recordOf(summary?.byModel ?? {}, bucketStats),
      bySkill: skillUsage(ledger),
    },
    tools: {
      totalCalls: mainTools + skillTools,
      main: mainTools,
      skill: skillTools,
      skillBash,
      byName: toolNames,
    },
    findings: {
      ...findingStats(findings),
      ...(input.reviewed?.presentationFindings !== undefined
        ? { presentationCount: input.reviewed.presentationFindings.length }
        : {}),
      rejectedByStage: rejectionCounts(audit?.rejectionCounts),
    },
    cost,
    runs,
  };
}

export function buildRepoRunStats(input: RepoRunStatsInput): RunStats {
  const { result, job } = input;
  const summary = result.usageLedger;
  const usage = result.usage;
  const stages: Record<StageKey, number> = {
    startupMs: 0,
    auditMs: Math.max(0, input.now - input.startedAt),
    reportMs: 0,
    tipsMs: 0,
    summaryMs: 0,
    settleMs: 0,
    otherMs: 0,
  };
  const status =
    input.status === "failed"
      ? "failed"
      : input.status === "partial" || job.status === "partial"
        ? "partial"
        : input.status;
  const cost =
    summary !== undefined
      ? costOfSummary(summary, input.baseUrl ?? "")
      : costOfSingleModel(input.modelId, usage, input.baseUrl ?? "");
  const runs = job.groups.map((group) => {
    const outcome = result.groups.find((entry) => entry.index === group.index);
    const detail = input.groupStats?.get(group.index);
    // Repo 组的 attempt 是胜出尝试序号（1-based）；未执行组（0）省键。
    const attempt = group.currentAttempt ?? group.attempts;
    const attemptRunDir =
      attempt > 0
        ? path.posix.join(
            "runs",
            "groups",
            groupSlug(group.index, group.key),
            attemptDirName(attempt),
          )
        : undefined;
    const startedAt = group.startedAt;
    const finishedAt = group.finishedAt;
    const durationMs =
      startedAt !== undefined && finishedAt !== undefined
        ? Math.max(0, Date.parse(finishedAt) - Date.parse(startedAt))
        : undefined;
    return {
      ...(group.runId !== undefined ? { runId: group.runId } : {}),
      kind: "group" as const,
      group: group.key,
      ...(attempt > 0 ? { attempt } : {}),
      status: group.status,
      ...(startedAt !== undefined ? { startedAt } : {}),
      ...(finishedAt !== undefined ? { finishedAt } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(group.usage !== undefined
        ? { usage: usageStatsFrom(group.usage, group.usageLedger?.calls ?? 0) }
        : {}),
      ...(group.usageLedger !== undefined
        ? {
            requests: {
              calls: group.usageLedger.calls,
              attempts: group.usageLedger.attempts,
            },
          }
        : {}),
      ...(detail !== undefined
        ? {
            tools: {
              totalCalls: detail.toolCalls + detail.skillToolCalls,
              main: detail.toolCalls,
              skill: detail.skillToolCalls,
              skillBash: detail.skillBashCalls,
            },
          }
        : {}),
      ...(group.findingsCount !== undefined ? { findings: group.findingsCount } : {}),
      ...(attemptRunDir !== undefined ? { runDir: attemptRunDir } : {}),
      ...(outcome?.recordPath !== undefined
        ? { recordPath: relativePosix(input.outDir, outcome.recordPath) }
        : {}),
      ...(outcome?.auditPath !== undefined
        ? { auditPath: relativePosix(input.outDir, outcome.auditPath) }
        : {}),
      ...(outcome?.failureReason !== undefined
        ? { failureReason: outcome.failureReason }
        : {}),
    };
  });
  const modelIds = summary !== undefined ? Object.keys(summary.byModel) : [];
  const reviewModel = input.modelId ?? modelIds[0] ?? "unknown";
  // 组级工具 / 拒绝计数（run.ts 收集）；失败组没有记录，按 0 计。
  let mainToolCalls = 0;
  let skillToolCalls = 0;
  let skillBashCalls = 0;
  const byName: Record<string, number> = {};
  const rejectedTotals: Record<string, number> = {};
  for (const detail of input.groupStats?.values() ?? []) {
    mainToolCalls += detail.toolCalls;
    skillToolCalls += detail.skillToolCalls;
    skillBashCalls += detail.skillBashCalls;
    for (const [name, count] of Object.entries(detail.byName)) {
      byName[name] = (byName[name] ?? 0) + count;
    }
    for (const [stage, count] of Object.entries(detail.rejectedByStage)) {
      rejectedTotals[stage] = (rejectedTotals[stage] ?? 0) + count;
    }
  }
  // Agent / 一次性按账本来源切分；没有账本摘要时退回全量用量（口径同 0.7.3）。
  const agentBucket = summary !== undefined ? sumSources(summary, AGENT_USAGE_SOURCES) : undefined;
  const oneShotBucket =
    summary !== undefined ? sumSources(summary, ONE_SHOT_USAGE_SOURCES) : undefined;
  // 组内阶段 / Skill 明细（来自 run.ts 收集的 timings / 进度事件；resume 组缺席）。
  const totalMs = stages.auditMs;
  const phases = job.groups.flatMap((group) =>
    (input.groupStats?.get(group.index)?.phases ?? []).map((phase) => {
      const durationMs = Math.max(0, phase.endedAt - phase.startedAt);
      return {
        shard: null,
        group: group.key,
        round: phase.round,
        index: phase.index,
        phase: phase.phase,
        startedAt: new Date(phase.startedAt).toISOString(),
        endedAt: new Date(phase.endedAt).toISOString(),
        durationMs,
        shareOfAudit: totalMs > 0 ? round(durationMs / totalMs) : 0,
      };
    }),
  );
  const skills = job.groups.flatMap((group) =>
    (input.groupStats?.get(group.index)?.skills ?? []).map((skill) => ({
      name: skill.name,
      kind: skill.kind,
      round: skill.round,
      shard: null,
      group: group.key,
      ...(skill.status !== undefined ? { status: skill.status } : {}),
      durationMs: skill.durationMs,
      ...(skill.requestCount !== undefined ? { requestCount: skill.requestCount } : {}),
      ...(skill.toolCallCount !== undefined ? { toolCallCount: skill.toolCallCount } : {}),
      ...(skill.candidateCount !== undefined ? { candidateCount: skill.candidateCount } : {}),
      shareOfTotal: totalMs > 0 ? round(skill.durationMs / totalMs) : 0,
    })),
  );
  const skillUsageByName = new Map<
    string,
    { name: string; kind: "rule" | "flow"; calls: number; usage: LlmUsage }
  >();
  for (const detail of input.groupStats?.values() ?? []) {
    for (const entry of detail.bySkill ?? []) {
      const key = `${entry.kind}\u0000${entry.name}`;
      const existing = skillUsageByName.get(key);
      skillUsageByName.set(key, {
        name: entry.name,
        kind: entry.kind,
        calls: (existing?.calls ?? 0) + entry.calls,
        usage: existing === undefined ? entry.usage : addUsage(existing.usage, entry.usage),
      });
    }
  }
  const bySkill = [...skillUsageByName.values()].map((entry) => ({
    ...usageStatsFrom(entry.usage, entry.calls),
    name: entry.name,
    kind: entry.kind,
  }));
  return {
    schemaVersion: 1,
    generatedAt: new Date(input.now).toISOString(),
    taskId: input.taskId,
    command: "repo-review",
    mode: "repo",
    status,
    exitCode: input.exitCode,
    version: REVIEW_PI_VERSION,
    model: {
      review: reviewModel,
      oneShot: modelIds.filter((model) => model !== reviewModel),
    },
    duration: {
      totalMs: stages.auditMs,
      stages,
      phases,
      skills,
    },
    requests: {
      calls: summary?.calls ?? 0,
      attempts: summary?.attempts ?? 0,
      missingUsageCalls: summary?.missingUsageCalls ?? 0,
    },
    tokens: tokenStats(usage),
    usage: {
      agent: agentBucket !== undefined ? bucketStats(agentBucket) : usageStatsFrom(result.usage),
      oneShot: oneShotBucket !== undefined ? bucketStats(oneShotBucket) : zeroStats(),
      bySource: recordOf(summary?.bySource ?? {}, bucketStats),
      byModel: recordOf(summary?.byModel ?? {}, bucketStats),
      bySkill,
    },
    tools: {
      totalCalls: mainToolCalls + skillToolCalls,
      main: mainToolCalls,
      skill: skillToolCalls,
      skillBash: skillBashCalls,
      byName,
    },
    findings: {
      ...findingStats(result.findings),
      rejectedByStage: rejectionCounts(rejectedTotals),
    },
    cost,
    runs,
  };
}

export async function writeRunStatsFile(dir: string, stats: RunStats): Promise<string> {
  await mkdir(dir, { recursive: true });
  const target = path.join(dir, RUN_STATS_FILENAME);
  const temp = path.join(dir, `.${RUN_STATS_FILENAME}.${String(process.pid)}.${String(Date.now())}.tmp`);
  await writeFile(temp, `${JSON.stringify(stats, null, 2)}\n`, "utf8");
  try {
    await rename(temp, target);
  } catch {
    await rm(target, { force: true });
    await rename(temp, target);
  }
  return target;
}

function stageDurations(clock: StageClock, now: number): { totalMs: number; stages: Record<StageKey, number>; auditMs: number } {
  const breakdown = buildStageBreakdown(clock, now);
  const stages = { ...emptyStages() };
  STAGE_KEYS.forEach((key, index) => {
    stages[key] = breakdown.stages[index]?.durationMs ?? 0;
  });
  return { totalMs: breakdown.totalMs, stages, auditMs: stages.auditMs };
}

function emptyStages(): Record<StageKey, number> {
  return {
    startupMs: 0,
    auditMs: 0,
    reportMs: 0,
    tipsMs: 0,
    summaryMs: 0,
    settleMs: 0,
    otherMs: 0,
  };
}

function phaseEntries(clock: StageClock, auditMs: number): RunStats["duration"]["phases"] {
  const auditEnd =
    clock.auditEndedAt ??
    (clock.runStartedAt ?? clock.commandStartedAt) + Math.max(0, clock.auditMs ?? 0);
  return clock.phaseSpans.map((span, index) => {
    const next = clock.phaseSpans[index + 1];
    const endedAt = span.endedAt ?? next?.start ?? auditEnd;
    const durationMs = Math.max(0, endedAt - span.start);
    return {
      shard: span.shardIndex ?? null,
      round: span.round,
      index: span.index,
      phase: span.phase,
      startedAt: new Date(span.start).toISOString(),
      endedAt: new Date(endedAt).toISOString(),
      durationMs,
      shareOfAudit: auditMs > 0 ? round(durationMs / auditMs) : 0,
    };
  });
}

function skillEntries(
  clock: StageClock,
  audit: RunRecord["baseline"]["audit"] | undefined,
  totalMs: number,
  ledger: UsageLedger | undefined,
): RunStats["duration"]["skills"] {
  const records = audit?.skillPassLog ?? [];
  const used = new Set<number>();
  return clock.skillSpans.map((span) => {
    const name = span.skill ?? span.label;
    const kind = span.skillKind ?? "rule";
    const index = records.findIndex(
      (record, position) =>
        !used.has(position) &&
        record.skill === name &&
        (record.kind ?? "rule") === kind &&
        (span.round === undefined || record.round === span.round),
    );
    if (index >= 0) {
      used.add(index);
    }
    const record = index >= 0 ? records[index] : undefined;
    return {
      name,
      kind,
      round: span.round ?? record?.round ?? 0,
      shard: span.shard ?? null,
      ...(record?.status !== undefined ? { status: record.status } : {}),
      durationMs: span.durationMs,
      ...(record?.requestCount !== undefined ? { requestCount: record.requestCount } : {}),
      ...(record?.toolCallCount !== undefined ? { toolCallCount: record.toolCallCount } : {}),
      ...(record?.candidateCount !== undefined ? { candidateCount: record.candidateCount } : {}),
      shareOfTotal: totalMs > 0 ? round(span.durationMs / totalMs) : 0,
    };
  });
}

function singleRunEntry(
  input: MrRunStatsInput,
  record: RunRecord | undefined,
  usage: LlmUsage,
  toolCalls: number,
  calls: number,
  taskDir: string,
): RunStats["runs"][number] {
  const timings = input.reviewed?.timings;
  const startedAt = timings?.auditStartedAt ?? input.stageClock.runStartedAt;
  const finishedAt = timings?.auditEndedAt ?? input.now;
  return {
    ...(input.reviewed?.runId !== undefined ? { runId: input.reviewed.runId } : {}),
    kind: "single",
    status: input.status,
    ...(startedAt !== undefined ? { startedAt: new Date(startedAt).toISOString() } : {}),
    finishedAt: new Date(finishedAt).toISOString(),
    ...(startedAt !== undefined ? { durationMs: Math.max(0, finishedAt - startedAt) } : {}),
    usage: usageStatsFrom(usage, calls),
    tools: { totalCalls: toolCalls, main: toolCalls, skill: 0, skillBash: input.skillBashCalls ?? 0 },
    ...(record !== undefined ? { findings: record.baseline.findings.length } : {}),
    runDir: "runs",
    ...(record !== undefined
      ? {
          recordPath: relativePosix(taskDir, path.join(input.runsRoot, "run.json")),
          auditPath: relativePosix(taskDir, record.baseline.auditPath),
        }
      : {}),
  };
}

function shardRunEntry(
  shard: NonNullable<RunRecord["shards"]>[number],
  clock: StageClock,
  now: number,
  ledger: UsageLedger | undefined,
): RunStats["runs"][number] {
  const spans = clock.phaseSpans.filter((span) => span.shardIndex === shard.index);
  const starts = spans.map((span) => span.start);
  const ends = spans.map((span, index) => span.endedAt ?? spans[index + 1]?.start ?? now);
  const startedAt = starts.length > 0 ? Math.min(...starts) : undefined;
  const finishedAt = ends.length > 0 ? Math.max(...ends) : undefined;
  // auditFile 相对 `<task>/audit`；片执行目录与它同构，映射到 `runs/` 下。
  const runDir = path.posix.join("runs", path.posix.dirname(shard.auditFile));
  const attempt = attemptOf(shard.auditFile);
  // 分片账本条目在写入时带 `shard`；据此拿到本片 calls / attempts（run 记录里没有请求数）。
  const aggregate = ledger?.aggregate({ shard: shard.index });
  const usage = aggregate !== undefined && aggregate.calls > 0 ? aggregate.usage : shard.usage;
  return {
    runId: shard.runId,
    kind: "shard",
    ...(attempt !== undefined ? { attempt } : {}),
    shard: shard.index,
    status: shard.complete ? (shard.truncated ? "partial" : "ok") : "failed",
    ...(startedAt !== undefined ? { startedAt: new Date(startedAt).toISOString() } : {}),
    ...(finishedAt !== undefined ? { finishedAt: new Date(finishedAt).toISOString() } : {}),
    ...(startedAt !== undefined && finishedAt !== undefined
      ? { durationMs: Math.max(0, finishedAt - startedAt) }
      : {}),
    usage: usageStatsFrom(usage, aggregate?.calls ?? 0),
    ...(aggregate !== undefined
      ? { requests: { calls: aggregate.calls, attempts: aggregate.attempts } }
      : {}),
    tools: { totalCalls: shard.toolCalls, main: shard.toolCalls, skill: 0, skillBash: 0 },
    runDir,
    // 分片没有自己的 run.json：分片记录在顶层 run.json 的 shards[] 里。
    recordPath: "runs/run.json",
    // 审计相对 `<task>`：`audit/shards/sNN/run-…/<runId>.json`。
    auditPath: path.posix.join("audit", shard.auditFile),
  };
}

function attemptOf(file: string): string | undefined {
  // ADR-0152：MR 执行实例目录为 `shards/sNN/run-<entryTs>/`。
  const current = /(?:^|\/)shards\/s\d+\/(run-[^/]+)\//.exec(file);
  if (current !== null) {
    return current[1];
  }
  // 旧布局只读兼容一个 minor：`shards/attempt-<ts>/sNN/`。
  return /(?:^|\/)shards\/(attempt-[^/]+)\/s\d+\//.exec(file)?.[1];
}

function tokenStats(usage: LlmUsage): RunStats["tokens"] {
  const cacheRead = usage.cacheReadTokens ?? 0;
  const cacheWrite = usage.cacheWriteTokens ?? 0;
  const inputTotal = usage.inputTokens + cacheRead + cacheWrite;
  return {
    input: {
      uncached: usage.inputTokens,
      cacheRead,
      cacheWrite,
      total: inputTotal,
    },
    output: usage.outputTokens,
    total: inputTotal + usage.outputTokens,
    cacheHitRate: inputTotal > 0 ? round(cacheRead / inputTotal) : 0,
  };
}

function usageStatsFrom(usage: LlmUsage, calls = 0): RunStatsUsage {
  const tokens = tokenStats(usage);
  return {
    calls,
    input: tokens.input.total,
    output: tokens.output,
    cacheRead: tokens.input.cacheRead,
    cacheWrite: tokens.input.cacheWrite,
    total: tokens.total,
    cacheHitRate: tokens.cacheHitRate,
  };
}

function usageStats(bucket: UsageAggregate): RunStatsUsage {
  const tokens = tokenStats(bucket.usage);
  return {
    calls: bucket.calls,
    attempts: bucket.attempts,
    input: tokens.input.total,
    output: tokens.output,
    cacheRead: tokens.input.cacheRead,
    cacheWrite: tokens.input.cacheWrite,
    total: tokens.total,
    cacheHitRate: tokens.cacheHitRate,
    missingUsageCalls: bucket.missingUsageCalls,
  };
}

/** 把摘要里的若干来源合并成一个桶（全仓 stats 的 Agent / 一次性切分用） */
function sumSources(
  summary: UsageLedgerSummary,
  sources: readonly UsageSource[],
): UsageBucketSummary | undefined {
  let merged: UsageBucketSummary | undefined;
  for (const source of sources) {
    const bucket = summary.bySource[source];
    if (bucket === undefined) {
      continue;
    }
    merged =
      merged === undefined
        ? {
            calls: bucket.calls,
            usage: bucket.usage,
            missingUsageCalls: bucket.missingUsageCalls,
          }
        : {
            calls: merged.calls + bucket.calls,
            usage: addUsage(merged.usage, bucket.usage),
            missingUsageCalls: merged.missingUsageCalls + bucket.missingUsageCalls,
          };
  }
  return merged;
}

function bucketStats(bucket: UsageBucketSummary): RunStatsUsage {
  const tokens = tokenStats(bucket.usage);
  return {
    calls: bucket.calls,
    input: tokens.input.total,
    output: tokens.output,
    cacheRead: tokens.input.cacheRead,
    cacheWrite: tokens.input.cacheWrite,
    total: tokens.total,
    cacheHitRate: tokens.cacheHitRate,
    missingUsageCalls: bucket.missingUsageCalls,
  };
}

function partition(aggregate: UsageAggregate | undefined, sources: readonly string[]): UsageAggregate {
  if (aggregate === undefined) {
    return zeroAggregate();
  }
  const allowed = new Set(sources);
  let usage = zeroUsage();
  let calls = 0;
  let attempts = 0;
  let missingUsageCalls = 0;
  for (const [source, bucket] of aggregate.bySource) {
    if (!allowed.has(source)) {
      continue;
    }
    usage = addUsage(usage, bucket.usage);
    calls += bucket.calls;
    attempts += bucket.attempts;
    missingUsageCalls += bucket.missingUsageCalls;
  }
  return {
    usage,
    calls,
    attempts,
    missingUsageCalls,
    bySource: new Map(),
    byModel: new Map(),
  };
}

const ONE_SHOT_SOURCES = [
  "reply-repair",
  "candidate-repair",
  "tips-format-repair",
  "coverage-repair",
  "finding-verification",
  "history-verdict",
  "tips",
  "summary",
  "other",
];

function skillUsage(ledger: UsageLedger | undefined): RunStats["usage"]["bySkill"] {
  if (ledger === undefined) {
    return [];
  }
  const groups = new Map<string, { name: string; kind: "rule" | "flow"; usage: LlmUsage; calls: number }>();
  for (const entry of ledger.snapshot()) {
    if (entry.replay === true || entry.source !== "skill") {
      continue;
    }
    const name = entry.skill ?? "(unknown)";
    const kind = entry.skillKind ?? "rule";
    const key = `${kind}\u0000${name}`;
    const group = groups.get(key) ?? { name, kind, usage: zeroUsage(), calls: 0 };
    group.usage = addUsage(group.usage, entry.usage ?? zeroUsage());
    group.calls += 1;
    groups.set(key, group);
  }
  return [...groups.values()]
    .sort((left, right) => right.calls - left.calls)
    .map((group) => ({
      name: group.name,
      kind: group.kind,
      ...usageStatsFrom(group.usage),
      calls: group.calls,
    }));
}

function oneShotModels(ledger: UsageLedger | undefined): string[] {
  if (ledger === undefined) {
    return [];
  }
  const allowed = new Set<string>(ONE_SHOT_SOURCES);
  const models = new Set<string>();
  for (const entry of ledger.snapshot()) {
    if (entry.replay === true || !allowed.has(entry.source)) {
      continue;
    }
    models.add(entry.modelId);
  }
  return [...models];
}

function toolNameCounts(log: readonly { readonly name: string }[] | undefined): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const entry of log ?? []) {
    counts[entry.name] = (counts[entry.name] ?? 0) + 1;
  }
  return counts;
}

/** 合并多片工具名计数（分片统计用） */
function mergeToolNameCounts(
  groups: readonly Readonly<Record<string, number>>[],
): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const group of groups) {
    for (const [name, count] of Object.entries(group)) {
      counts[name] = (counts[name] ?? 0) + count;
    }
  }
  return counts;
}

function findingStats(findings: readonly Finding[]): Omit<RunStats["findings"], "rejectedByStage"> {
  const bySeverity: Record<"P0" | "P1" | "P2" | "P3", number> = { P0: 0, P1: 0, P2: 0, P3: 0 };
  const byCategory: Record<string, number> = {};
  for (const finding of findings) {
    bySeverity[finding.severity] += 1;
    byCategory[finding.category] = (byCategory[finding.category] ?? 0) + 1;
  }
  return { count: findings.length, bySeverity, byCategory };
}

function rejectionCounts(counts: Readonly<Record<string, number>> | undefined): Record<string, number> {
  const result: Record<string, number> = {};
  for (const stage of REJECTION_STAGES) {
    result[stage] = counts?.[stage] ?? 0;
  }
  return result;
}

function recordOf<T, R>(input: Readonly<Record<string, T>>, map: (value: T) => R): Record<string, R> {
  const output: Record<string, R> = {};
  for (const [key, value] of Object.entries(input)) {
    output[key] = map(value);
  }
  return output;
}

function costOfAggregate(aggregate: UsageAggregate | undefined, baseUrl: string): RunStats["cost"] {
  const breakdown = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let total = 0;
  if (aggregate !== undefined) {
    for (const [modelId, bucket] of aggregate.byModel) {
      const cost = calculateCost(reviewModelOf(modelId, baseUrl), llmUsageToPiUsage(bucket.usage));
      total += cost.total;
      breakdown.input += cost.input;
      breakdown.output += cost.output;
      breakdown.cacheRead += cost.cacheRead;
      breakdown.cacheWrite += cost.cacheWrite;
    }
  }
  return {
    currency: "USD",
    total: round6(total),
    breakdown: {
      input: round6(breakdown.input),
      output: round6(breakdown.output),
      cacheRead: round6(breakdown.cacheRead),
      cacheWrite: round6(breakdown.cacheWrite),
    },
    pricingSource: "@earendil-works/pi-ai",
  };
}

function costOfSummary(summary: NonNullable<RepoSpikeResult["usageLedger"]>, baseUrl: string): RunStats["cost"] {
  const breakdown = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let total = 0;
  for (const [modelId, bucket] of Object.entries(summary.byModel)) {
    const cost = calculateCost(reviewModelOf(modelId, baseUrl), llmUsageToPiUsage(bucket.usage));
    total += cost.total;
    breakdown.input += cost.input;
    breakdown.output += cost.output;
    breakdown.cacheRead += cost.cacheRead;
    breakdown.cacheWrite += cost.cacheWrite;
  }
  return {
    currency: "USD",
    total: round6(total),
    breakdown: {
      input: round6(breakdown.input),
      output: round6(breakdown.output),
      cacheRead: round6(breakdown.cacheRead),
      cacheWrite: round6(breakdown.cacheWrite),
    },
    pricingSource: "@earendil-works/pi-ai",
  };
}

function costOfSingleModel(modelId: string | undefined, usage: LlmUsage, baseUrl: string): RunStats["cost"] {
  if (modelId === undefined || baseUrl === "") {
    return {
      currency: "USD",
      total: 0,
      breakdown: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      pricingSource: "@earendil-works/pi-ai",
    };
  }
  const cost = calculateCost(reviewModelOf(modelId, baseUrl), llmUsageToPiUsage(usage));
  return {
    currency: "USD",
    total: round6(cost.total),
    breakdown: {
      input: round6(cost.input),
      output: round6(cost.output),
      cacheRead: round6(cost.cacheRead),
      cacheWrite: round6(cost.cacheWrite),
    },
    pricingSource: "@earendil-works/pi-ai",
  };
}

function zeroUsage(): LlmUsage {
  return { inputTokens: 0, outputTokens: 0 };
}

function zeroAggregate(): UsageAggregate {
  return {
    usage: zeroUsage(),
    calls: 0,
    attempts: 0,
    missingUsageCalls: 0,
    bySource: new Map(),
    byModel: new Map(),
  };
}

function zeroStats(): RunStatsUsage {
  return {
    calls: 0,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    total: 0,
    cacheHitRate: 0,
  };
}

function addUsage(left: LlmUsage, right: LlmUsage): LlmUsage {
  const cacheRead = (left.cacheReadTokens ?? 0) + (right.cacheReadTokens ?? 0);
  const cacheWrite = (left.cacheWriteTokens ?? 0) + (right.cacheWriteTokens ?? 0);
  return {
    inputTokens: left.inputTokens + right.inputTokens,
    outputTokens: left.outputTokens + right.outputTokens,
    ...(cacheRead > 0 || left.cacheReadTokens !== undefined || right.cacheReadTokens !== undefined
      ? { cacheReadTokens: cacheRead }
      : {}),
    ...(cacheWrite > 0 || left.cacheWriteTokens !== undefined || right.cacheWriteTokens !== undefined
      ? { cacheWriteTokens: cacheWrite }
      : {}),
  };
}

function relativePosix(from: string, to: string): string {
  return path.relative(from, to).split(path.sep).join("/");
}

function round(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

function round6(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}
