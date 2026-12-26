import path from "node:path";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

import type { FetchFunction } from "@earendil-works/pi-ai";

import type { RunProgressSink } from "../contracts/progress.js";
import type {
  GroupAuditRecord,
  RunAudit,
  RunResult,
  SkillAttribution,
} from "../contracts/run.js";
import { buildRunId, writeAuditFile } from "../audit/audit-writer.js";
import type { Finding } from "../contracts/finding.js";
import type { LlmUsage } from "../contracts/llm.js";
import { buildReviewsExport, writeReviewsAll } from "../export/reviews.js";
import {
  attachOrigins,
  attachSkillAttribution,
  type FindingOrigin,
} from "../export/reviews-attribution.js";
import { LOCKED_EFFORT_LABEL } from "../provider/pi-client.js";
import {
  buildRunRecord,
  runDirPath,
  writeRunRecordAt,
  type GroupRecord,
} from "../run/run-record.js";

import type {
  GenericReviewLimits,
  LanguageRulesLimits,
  RepoScanRetryLimits,
  RepoScanTimeoutLimits,
  SessionAffinityLimits,
  SessionArtifactsLimits,
  ToolBudgetLimits,
} from "../shared/config-limits.js";

import { addUsage, ZERO_USAGE } from "../provider/usage-map.js";
import { runWithLogScope, SCOPE_LOG_FILENAME } from "../observability/log-scope.js";
import { runWithRequestTimelineScope } from "../observability/request-timeline.js";
import {
  buildRepoRunStats,
  writeRunStatsFile,
  type RepoGroupPhase,
  type RepoGroupSkill,
  type RepoGroupSkillUsage,
  type RepoGroupStats,
} from "../observability/run-stats.js";
import {
  createUsageLedger,
  mergeUsageSummaries,
  summarizeUsage,
  type UsageLedgerSummary,
} from "../observability/usage-ledger.js";
import { findingMergeKey, mergeShardFindings } from "../run/findings-merge.js";
import { runReviewOutcome, type ReviewRunResult } from "../run/review-run.js";
import { activeSessionFile, sessionAttachRunId, sessionEmit } from "../observability/session-record.js";
import { buildRepoCoverage, coverageIsConsistent } from "./coverage.js";
import { enumerateRepoFiles } from "./enumerate.js";
import { groupRepoFiles } from "./group.js";
import {
  createJob,
  fingerprintConfig,
  fingerprintGroups,
  fingerprintPlan,
  fingerprintRuleSkills,
  isTransientError,
  jobPath,
  loadJob,
  readDoneGroup,
  usageTotal,
  validateJob,
  writeJob,
  type RepoJobAttemptRun,
  type RepoJobGroup,
  type RepoJobManifest,
} from "./job.js";
import {
  ensureDir,
  formatDuration,
  formatPlanSummary,
  formatProgressLine,
  formatResultSummary,
  groupAuditDir,
  groupRunDir,
  groupSlug,
  writeJsonFile,
} from "./output.js";
import { buildSpikeRuntime } from "./runtime.js";
import { synthesizeGroupDiff } from "./synthesize-diff.js";
import type {
  RepoReviewedBatch,
  RepoSpikeGroupOutcome,
  RepoSpikeOptions,
  RepoSpikePlan,
  RepoSpikeResult,
  SkippedFile,
  SyntheticGroup,
} from "./types.js";

export interface RepoSpikeDeps {
  readonly apiKey?: string;
  readonly baseUrl?: string;
  readonly modelId?: string;
  readonly fetch?: FetchFunction;
  readonly now?: () => Date;
  /**
   * 语言缺陷清单开关（ADR-0118）：来自配置 `limits.languageRules`。
   * 缺席 = 内置缺省（repo 关闭）。
   */
  readonly languageRules?: LanguageRulesLimits;
  /**
   * 通用检视建议类抑制：来自配置 `limits.genericReview`。
   * 缺席 = 内置缺省（不抑制；ADR-0140 修订 2026-12-26）。
   */
  readonly genericReview?: GenericReviewLimits;
  /**
   * 工具预算：来自配置 `limits.toolBudget`（repo 组用 `repo` profile）。
   * 缺席 = 内置缺省；repo 预算的唯一入口，不再读 `limits.repoScan`。
   */
  readonly toolBudget?: ToolBudgetLimits;
  /** REPO A2 分阶段超时；缺席 = 内置 A2 缺省。 */
  readonly repoScanTimeouts?: RepoScanTimeoutLimits;
  /** REPO A2 重试参数；缺席 = 内置 A2 缺省。 */
  readonly repoScanRetry?: RepoScanRetryLimits;
  /** REPO 单组检索字符上限；缺席 = 120,000。 */
  readonly repoScanRetrievalMaxReadChars?: number;
  /**
   * 会话亲和开关（ST-01）：来自配置 `limits.sessionAffinity`。
   * 缺席 = 内置缺省（repo 开 / mr 关）。
   */
  readonly sessionAffinity?: SessionAffinityLimits;
  /** session 产物开关：来自配置 `limits.sessionArtifacts`。 */
  readonly sessionArtifacts?: SessionArtifactsLimits;
  /**
   * 每批（组）检视完成后的上报缝（ADR-0117）：只在 `status=reviewed` 时、组结果
   * 已落 job 之后触发。回调抛错只留一行进度，绝不影响检视结果与退出码。
   * 续跑跳过的 done 组不会触发。
   */
  readonly onGroupReviewed?: (batch: RepoReviewedBatch) => Promise<void>;
}

const ISSUE_DESCRIPTION =
  "Full-repository review. The snapshot contains existing production source files. Find real, evidence-backed defects in the provided files; do not describe them as newly introduced changes.";

/** 一个组的结果（内部用） */
interface ReviewedGroup {
  readonly synthetic: SyntheticGroup;
  readonly result: ReviewRunResult;
}

/** 组记录里统计需要的字段（`ReviewRunResult.record` 与组 `run.json` 同形） */
interface GroupRecordStatsShape {
  readonly baseline: {
    readonly toolCalls?: number;
    readonly audit?: {
      readonly toolCallLog?: readonly { readonly name: string }[];
      readonly skillPassLog?: readonly {
        readonly skill: string;
        readonly kind?: "rule" | "flow";
        readonly round: number;
        readonly toolCallCount: number;
        readonly candidateCount: number;
      }[];
      readonly rejectionCounts?: Readonly<Record<string, number>>;
    };
  };
}

/** 组内 Skill 用量（账本里带 skill 名的条目；resume 组无法还原） */
function skillUsageOf(ledger: ReviewRunResult["usageLedger"]): RepoGroupSkillUsage[] {
  const byKey = new Map<string, RepoGroupSkillUsage>();
  for (const entry of ledger.snapshot()) {
    if (entry.source !== "skill" || entry.skill === undefined) {
      continue;
    }
    const kind = entry.skillKind ?? "rule";
    const key = `${kind}\u0000${entry.skill}`;
    const previous = byKey.get(key);
    byKey.set(key, {
      name: entry.skill,
      kind,
      calls: (previous?.calls ?? 0) + 1,
      usage: addUsage(previous?.usage ?? ZERO_USAGE, entry.usage ?? ZERO_USAGE),
    });
  }
  return [...byKey.values()];
}

/** 从组记录投影工具 / 拒绝 / 阶段 / Skill 计数（只给 B-01 stats，不进结果文件） */
function groupStatsOf(
  record: GroupRecordStatsShape,
  skillBashCalls = 0,
  extras: {
    readonly phases?: readonly RepoGroupPhase[];
    readonly skills?: readonly RepoGroupSkill[];
    readonly bySkill?: readonly RepoGroupSkillUsage[];
    readonly byName?: Readonly<Record<string, number>>;
  } = {},
): RepoGroupStats {
  const audit = record.baseline.audit;
  const loggedByName: Record<string, number> = {};
  for (const call of audit?.toolCallLog ?? []) {
    loggedByName[call.name] = (loggedByName[call.name] ?? 0) + 1;
  }
  // 优先用「实际执行」计数（toolCallLog 含预算 / 计划跳过的 attempt）。
  const byName = extras.byName ?? loggedByName;
  const candidates = new Map(
    (audit?.skillPassLog ?? []).map((entry) => [
      `${entry.kind ?? "rule"}\u0000${entry.skill}\u0000${String(entry.round)}`,
      entry.candidateCount,
    ]),
  );
  const skills = extras.skills?.map((skill) => {
    const candidateCount = candidates.get(
      `${skill.kind}\u0000${skill.name}\u0000${String(skill.round)}`,
    );
    return candidateCount !== undefined ? { ...skill, candidateCount } : skill;
  });
  return {
    toolCalls: record.baseline.toolCalls ?? 0,
    skillToolCalls: (audit?.skillPassLog ?? []).reduce(
      (sum, entry) => sum + entry.toolCallCount,
      0,
    ),
    skillBashCalls,
    byName,
    rejectedByStage: { ...(audit?.rejectionCounts ?? {}) },
    ...(extras.phases !== undefined ? { phases: extras.phases } : {}),
    ...(skills !== undefined ? { skills } : {}),
    ...(extras.bySkill !== undefined ? { bySkill: extras.bySkill } : {}),
  };
}

/** 续跑时从组 `run.json` 补回工具 / 拒绝计数（done 组不会重新检视） */
async function readGroupStats(
  outDir: string,
  group: {
    readonly index: number;
    readonly key: string;
    readonly attempts?: number;
    readonly currentAttempt?: number;
  },
): Promise<RepoGroupStats | undefined> {
  const attempt = group.currentAttempt ?? group.attempts ?? 1;
  const slug = groupSlug(group.index, group.key);
  // Phase 6：只认 ADR-0152 布局；旧 `runs/<slug>/runs/` 不再读取。
  try {
    const record = JSON.parse(
      await readFile(path.join(groupRunDir(outDir, slug, attempt), "run.json"), "utf8"),
    ) as GroupRecordStatsShape;
    return groupStatsOf(record);
  } catch {
    return undefined;
  }
}

/**
 * 执行一次 repo-spike：
 * 枚举 → 分组 → 每组合成「全新增」diff → 每组一次 `runReviewOutcome` → 合并产物。
 *
 * `dryRun = true` 时只做枚举/分组/合成 diff 并写 plan，不触模型、不需要配置。
 */
export async function runRepoSpike(
  options: RepoSpikeOptions,
  deps: RepoSpikeDeps = {},
): Promise<number> {
  const now = deps.now ?? (() => new Date());
  const statsStartedAt = Date.now();
  const progress = options.onProgress ?? (() => {});
  const outDir = path.resolve(options.outDir);
  const repoPath = path.resolve(options.repoPath);

  const enumerated = await enumerateRepoFiles({
    repoPath,
    maxFiles: options.maxFiles,
    maxFileChars: options.maxFileChars,
    trackedOnly: options.trackedOnly ?? true,
    ...(options.pathPrefix !== undefined ? { pathPrefix: options.pathPrefix } : {}),
    ...(options.files !== undefined ? { files: options.files } : {}),
    ...(options.includeRegexes !== undefined ? { includeRegexes: options.includeRegexes } : {}),
    ...(options.excludeRegexes !== undefined ? { excludeRegexes: options.excludeRegexes } : {}),
  });
  const plan = groupRepoFiles(enumerated.files, {
    groupBy: options.groupBy,
    maxFilesPerGroup: options.maxFilesPerGroup,
    maxGroupChars: options.maxGroupChars,
  });
  if (plan.groups.length > options.maxGroups) {
    throw new Error(
      `repo-review: group count ${String(plan.groups.length)} exceeds --max-groups ${String(
        options.maxGroups,
      )}; narrow --path or raise the guard explicitly`,
    );
  }

  progress(
    `[repo-review] discovered=${String(enumerated.discovered)} selected=${String(
      enumerated.files.length,
    )} groups=${String(plan.groups.length)} skipped=${String(
      enumerated.skipped.length + plan.skipped.length,
    )}`,
  );

  const syntheticGroups: SyntheticGroup[] = [];
  for (const group of plan.groups) {
    syntheticGroups.push(await synthesizeGroupDiff(group, { repoPath }));
  }

  if (options.dryRun) {
    const planDoc: RepoSpikePlan = {
      schemaVersion: 1,
      mode: "repo-review-plan",
      generatedAt: now().toISOString(),
      repoPath,
      outDir,
      groupBy: options.groupBy,
      files: {
        discovered: enumerated.discovered,
        selected: enumerated.files.length,
        skipped: countSkipped(enumerated.skipped, plan.skipped, syntheticGroups),
      },
      groups: syntheticGroups.map((synthetic) => ({
        index: synthetic.group.index,
        key: synthetic.group.key,
        files: synthetic.files,
        diffChars: synthetic.chars,
        ...(synthetic.group.soloLarge === true ? { soloLarge: true } : {}),
      })),
      skippedFiles: mergeSkipped(enumerated.skipped, plan.skipped, syntheticGroups),
    };
    await writeJsonFile(path.join(outDir, "repo-review-plan.json"), planDoc);
    // 兼容旧脚本：过渡期保留 repo-spike 文件名，内容与新产品名一致。
    await writeJsonFile(path.join(outDir, "repo-spike-plan.json"), planDoc);
    progress(formatPlanSummary(planDoc));
    return 0;
  }

  const apiKey = deps.apiKey;
  if (apiKey === undefined || apiKey.trim().length === 0) {
    throw new Error("repo-review: missing reviewer API key (run `review-pi config init` or pass --config)");
  }
  const fetchFn = deps.fetch ?? globalThis.fetch;
  const maxTotalTokens = Math.max(0, Math.floor(options.maxTotalTokens ?? 0));
  const groupAttempts = Math.max(1, Math.floor(options.groupAttempts ?? 1));
  const groupTimeBudgetMs = Math.max(0, Math.floor(options.groupTimeBudgetMs ?? 1_800_000));
  const groupMaxMs = Math.max(0, Math.floor(options.groupMaxMs ?? 3_600_000));

  const hashes = {
    snapshotHash: fingerprintGroups(syntheticGroups),
    planHash: fingerprintPlan(syntheticGroups),
    configHash: fingerprintConfig({
      ...(deps.modelId !== undefined ? { modelId: deps.modelId } : {}),
      ...(deps.baseUrl !== undefined ? { baseUrl: deps.baseUrl } : {}),
      maxRounds: options.maxRounds,
      includeTests: options.includeTests,
      groupBy: options.groupBy,
      ...(deps.toolBudget !== undefined ? { toolBudget: deps.toolBudget } : {}),
      ruleSkillsHash: await fingerprintRuleSkills(
        options.ruleSkillZips,
        options.ruleSkillDirs,
        options.skillDirs,
      ),
      strictRuleSkill: options.strictRuleSkill === true,
    }),
  };

  let job = options.resume === true ? await loadJob(outDir) : undefined;
  if (options.resume === true) {
    if (job === undefined) {
      throw new Error(`repo-review: cannot resume: ${jobPath(outDir)} not found`);
    }
    const validation = validateJob(job, hashes, {
      allowConfigChange: options.allowConfigChange === true,
    });
    if (validation.configChanged) {
      progress(
        "[repo-review] resume: config/model/rule skills changed; continuing with the new config (done groups keep recorded results)",
      );
    }
    // 放行配置变化后把基线改写成本次配置：否则下一次续跑会再次报同一差异。
    job = {
      ...job,
      layoutVersion: 2,
      configHash: hashes.configHash,
      maxTotalTokens,
      status: "running",
      updatedAt: now().toISOString(),
      ...(deps.modelId !== undefined ? { modelId: deps.modelId } : {}),
    };
  } else {
    job = createJob({
      outDir,
      repoPath,
      now: now(),
      ...(deps.modelId !== undefined ? { modelId: deps.modelId } : {}),
      maxTotalTokens,
      hashes,
      groups: syntheticGroups,
    });
  }
  if (job.groups.length !== syntheticGroups.length) {
    throw new Error("repo-review: job group count does not match the current plan");
  }

  const outcomes = new Array<RepoSpikeGroupOutcome | undefined>(syntheticGroups.length);
  /** B-01：组级工具 / 拒绝计数（fresh 组执行后收集；resume 组从 run.json 补回） */
  const groupStats = new Map<number, RepoGroupStats>();
  let spentTokens = 0;
  for (let index = 0; index < syntheticGroups.length; index += 1) {
    const group = job.groups[index];
    const synthetic = syntheticGroups[index];
    if (group === undefined || synthetic === undefined) {
      throw new Error("repo-review: internal job/plan mismatch");
    }
    if (options.resume === true && group.status === "done") {
      const done = await readDoneGroup(outDir, group);
      if (done !== undefined) {
        outcomes[index] = done;
        spentTokens += usageTotal(done.usage);
        const resumedStats = await readGroupStats(outDir, group);
        if (resumedStats !== undefined) {
          groupStats.set(index, resumedStats);
        }
        continue;
      }
      // run.json 缺失或损坏：退回 pending，重新检视。
      group.attempts = 0;
      delete group.currentAttempt;
      delete group.startedAt;
      delete group.finishedAt;
      delete group.runId;
      delete group.findingsCount;
      delete group.usage;
      delete group.error;
      delete group.failureReason;
      delete group.skipReason;
    }
    if (
      options.resume === true &&
      group.status === "skipped" &&
      group.skipReason !== "budget-exhausted"
    ) {
      outcomes[index] = skippedOutcome(synthetic, group.skipReason ?? "no-reviewable-files");
      continue;
    }
    // pending / running / failed / budget-skipped：本次重新派发。
    group.status = "pending";
    group.attempts = group.attempts ?? 0;
    delete group.startedAt;
    delete group.finishedAt;
    delete group.runId;
    delete group.findingsCount;
    delete group.usage;
    delete group.error;
    delete group.failureReason;
    delete group.skipReason;
  }
  job.spentTokens = spentTokens;

  let persistChain: Promise<void> = Promise.resolve();
  const persistJob = (): Promise<void> => {
    job.updatedAt = now().toISOString();
    const snapshot = job;
    persistChain = persistChain.then(() => writeJob(snapshot));
    return persistChain;
  };
  await persistJob();

  const runStartedAt = Date.now();
  const initialCompleted = outcomes.filter((outcome) => outcome !== undefined).length;
  const totalGroups = syntheticGroups.length;
  let finishedThisRun = 0;
  let activeCount = 0;
  const elapsedMs = (): number => Date.now() - runStartedAt;
  const etaMs = (): number | undefined => {
    const remaining = Math.max(0, syntheticGroups.length - initialCompleted - finishedThisRun);
    if (remaining === 0) {
      return 0;
    }
    if (finishedThisRun === 0) {
      return undefined;
    }
    return Math.round((elapsedMs() / finishedThisRun) * remaining);
  };
  const etaText = (): string =>
    etaMs() === undefined ? "eta=calculating" : `eta=${formatDuration(etaMs() ?? 0)}`;
  const tokenText = (): string =>
    maxTotalTokens > 0
      ? ` tokens=${String(job.spentTokens)}/${String(maxTotalTokens)}`
      : ` tokens=${String(job.spentTokens)}`;
  const progressSnapshot = () => ({
    completed: initialCompleted + finishedThisRun,
    total: totalGroups,
    active: activeCount,
    elapsedMs: elapsedMs(),
    etaMs: etaMs(),
    spentTokens: job.spentTokens,
    maxTotalTokens,
  });

  const executeGroup = async (index: number): Promise<RepoSpikeGroupOutcome> => {
    const synthetic = syntheticGroups[index];
    const jobGroup = job.groups[index];
    if (synthetic === undefined || jobGroup === undefined) {
      throw new Error("repo-review: internal job/plan mismatch");
    }
    if (synthetic.diff === "" || synthetic.files.length === 0) {
      const skipped = skippedOutcome(synthetic, "no-reviewable-files");
      jobGroup.status = "skipped";
      jobGroup.skipReason = skipped.skipReason;
      jobGroup.finishedAt = now().toISOString();
      return skipped;
    }

    const slug = groupSlug(synthetic.group.index, synthetic.group.key);
    const caseId = `repo-review-${slug}`;
    progress(
      `[repo-review] [${String(synthetic.group.index)}/${String(totalGroups)}] start ${synthetic.group.key} files=${String(synthetic.files.length)} chars=${String(synthetic.chars)} elapsed=${formatDuration(elapsedMs())} ${etaText()}`,
    );
    // 组级账本：同一组的所有重试 attempt 共用；失败 attempt 已产生的用量也
    // 留在账里（不能因为最后一次成功就把前几次的钱抹掉）。
    const groupLedger = createUsageLedger();
    const groupRuntime = buildSpikeRuntime(
      options.maxRounds,
      options.includeTests,
      deps.languageRules,
      deps.toolBudget,
      deps.genericReview,
      deps.repoScanTimeouts,
      deps.repoScanRetry,
      deps.repoScanRetrievalMaxReadChars,
      deps.sessionAffinity,
      deps.sessionArtifacts,
    );

    // 组墙钟预算：从本组第一次尝试开始计时；超预算后不再做组级重试。
    const groupStartedAt = now().getTime();
    const groupSessionFields = {
      group: slug,
      groupKey: synthetic.group.key,
      groupIndex: synthetic.group.index,
    };
    sessionEmit(
      "group.start",
      { key: synthetic.group.key, files: synthetic.files.length, chars: synthetic.chars },
      groupSessionFields,
    );
    for (let attempt = 0; attempt < groupAttempts; attempt += 1) {
      jobGroup.status = "running";
      jobGroup.attempts = (jobGroup.attempts ?? 0) + 1;
      jobGroup.currentAttempt = jobGroup.attempts;
      const attemptNo = jobGroup.attempts;
      const attemptSessionFields = { ...groupSessionFields, attempt: attemptNo };
      sessionEmit("attempt.start", { attempt: attemptNo }, attemptSessionFields);
      // ADR-0152：每次尝试独占目录，失败尝试不覆盖。
      const runDir = groupRunDir(outDir, slug, attemptNo);
      const auditDir = groupAuditDir(outDir, slug, attemptNo);
      await ensureDir(runDir);
      jobGroup.startedAt = jobGroup.startedAt ?? now().toISOString();
      delete jobGroup.finishedAt;
      delete jobGroup.error;
      delete jobGroup.failureReason;
      await persistJob();
      try {
        // 组硬时限按组累计（含重试），不是每次尝试重新计时：第一次尝试已用掉
        // 的时间会从后续尝试的余量里扣除（ADR-0148）。
        if (groupMaxMs > 0 && now().getTime() - groupStartedAt >= groupMaxMs) {
          throw new GroupTimeoutError(groupMaxMs);
        }
        const remainingGroupMs =
          groupMaxMs > 0 ? Math.max(1, groupMaxMs - (now().getTime() - groupStartedAt)) : 0;
        // 请求时间线 sink 是 AsyncLocalStorage 作用域内的单值（ADR-0076）：
        // repo 组并发走独立 worker 池，不在 runPasses 的 scope 里；每组各包
        // 一层，避免并发组互相覆盖 request-timeline.jsonl。
        // 组硬时限到点时 abort：主 / Skill Agent 会话的在飞流式请求真正停下
        // （ADR-0148）；底层收尾异常由 withGroupTimeout 已挂的 handler 吞掉。
        const groupAbort = new AbortController();
        // B-01：组内 Skill 耗时来自进度事件（run.json 的 skillPassLog 没有耗时）。
        const skillSpans: RepoGroupSkill[] = [];
        const onGroupProgress: RunProgressSink = (event) => {
          if (event.kind === "skill" && event.state === "end") {
            skillSpans.push({
              name: event.skill,
              kind: event.skillKind ?? "rule",
              round: event.round,
              status: event.status,
              durationMs: event.durationMs,
              requestCount: event.requestCount,
              toolCallCount: event.toolCallCount,
            });
          }
        };
        // 组级日志作用域（B-02）：本组检视过程写
        // `<out>/runs/groups/<slug>/attempt-<NN>/review-pi.log`，
        // 顶层 `<out>/runs/review-pi.log` 只留调度、组结果与失败原因。
        const outcome = await withGroupTimeout(
          runWithRequestTimelineScope(() =>
            runWithLogScope(
              {
                label: `group ${String(synthetic.group.index)}`,
                file: path.join(runDir, SCOPE_LOG_FILENAME),
              },
              () =>
                runReviewOutcome({
                  caseId,
                  repoPath,
                  diff: synthetic.diff,
                  reviewMode: "repo",
                  sessionGroup: slug,
                  sessionAttempt: attemptNo,
                  fileSnapshot: synthetic.snapshot,
                  issueDescription: ISSUE_DESCRIPTION,
                  apiKey,
                  ...(deps.baseUrl !== undefined ? { baseUrl: deps.baseUrl } : {}),
                  ...(deps.modelId !== undefined ? { modelId: deps.modelId } : {}),
                  runtime: groupRuntime,
                  fetch: fetchFn,
                  abortSignal: groupAbort.signal,
                  runsRoot: outDir,
                  runDir,
                  auditDir,
                  // 组目录不落意见副本（ADR-0152）：任务级一份是唯一真源。
                  persistReviews: false,
                  rep: 1,
                  usageLedger: groupLedger,
                  onProgress: onGroupProgress,
                  ...(options.ruleSkillZips !== undefined
                    ? { ruleSkillZips: options.ruleSkillZips }
                    : {}),
                  ...(options.ruleSkillDirs !== undefined
                    ? { ruleSkillDirs: options.ruleSkillDirs }
                    : {}),
                  ...(options.skillDirs !== undefined ? { skillDirs: options.skillDirs } : {}),
                  ...(options.strictRuleSkill === true ? { strictRuleSkill: true } : {}),
                }),
            ),
          ),
          remainingGroupMs,
          () => groupAbort.abort(new GroupTimeoutError(groupMaxMs)),
          groupMaxMs,
        );
        if (outcome.kind === "skipped") {
          sessionEmit("attempt.end", { attempt: attemptNo, status: "skipped" }, attemptSessionFields);
          sessionEmit("group.end", { status: "skipped", findings: 0 }, groupSessionFields);
          const skipped = withGroupUsage(
            skippedOutcome(synthetic, outcome.skip.reason),
            groupLedger,
          );
          appendAttemptRun(jobGroup, {
            attempt: attemptNo,
            status: "skipped",
            skipReason: skipped.skipReason ?? outcome.skip.reason,
          });
          jobGroup.status = "skipped";
          jobGroup.skipReason = skipped.skipReason;
          jobGroup.usage = skipped.usage;
          jobGroup.usageLedger = skipped.usageLedger;
          jobGroup.finishedAt = now().toISOString();
          return skipped;
        }
        const reviewed = {
          ...withGroupUsage(reviewedOutcome(synthetic, outcome.result), groupLedger),
          attempt: attemptNo,
        };
        sessionEmit(
          "attempt.end",
          { attempt: attemptNo, status: "done", runId: outcome.result.runId, findings: reviewed.findingsCount },
          attemptSessionFields,
        );
        sessionEmit(
          "group.end",
          { status: "done", findings: reviewed.findingsCount, attempts: attemptNo },
          groupSessionFields,
        );
        // B-01：从本组记录收集工具 / 拒绝 / 阶段 / Skill 明细（只在内存，不进结果文件）。
        // 键用 1-based 的组号（与 job group.index / stats runs[].group 对齐）。
        const timings = outcome.result.timings;
        groupStats.set(
          synthetic.group.index,
          groupStatsOf(outcome.result.record, outcome.result.skillBashCalls, {
            ...(timings !== undefined
              ? {
                  phases: timings.phaseSpans.map((span) => ({
                    round: span.round,
                    index: span.index,
                    phase: span.phase,
                    startedAt: span.startedAt,
                    endedAt: span.endedAt,
                  })),
                }
              : {}),
            skills: skillSpans,
            bySkill: skillUsageOf(outcome.result.usageLedger),
            ...(outcome.result.toolNameCounts !== undefined
              ? { byName: outcome.result.toolNameCounts }
              : {}),
          }),
        );
        // 路径修复留痕（ADR-0120）：group 级一行，CLI 与 review-pi.log 都可见。
        for (const repair of outcome.result.record.baseline.audit.pathRepairs ?? []) {
          progress(
            `[repo-review] group ${String(synthetic.group.index)} path repaired: ${repair.from} -> ${repair.to} (distance=${String(repair.distance)})`,
          );
        }
        jobGroup.status = "done";
        jobGroup.runId = reviewed.runId;
        jobGroup.findingsCount = reviewed.findingsCount;
        jobGroup.usage = reviewed.usage;
        jobGroup.usageLedger = reviewed.usageLedger;
        jobGroup.finishedAt = now().toISOString();
        appendAttemptRun(jobGroup, {
          attempt: attemptNo,
          status: "done",
          ...(reviewed.runId !== undefined ? { runId: reviewed.runId } : {}),
        });
        return reviewed;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        sessionEmit("attempt.end", { attempt: attemptNo, status: "failed", error: message }, attemptSessionFields);
        const timedOut = error instanceof GroupTimeoutError;
        const elapsed = now().getTime() - groupStartedAt;
        const withinBudget = groupTimeBudgetMs === 0 || elapsed < groupTimeBudgetMs;
        const canRetry =
          !timedOut && attempt + 1 < groupAttempts && withinBudget && isTransientError(error);
        appendAttemptRun(jobGroup, {
          attempt: attemptNo,
          status: "failed",
          error: message,
        });
        if (canRetry) {
          progress(`[repo-review] group ${String(synthetic.group.index)} transient failure, retrying: ${message}`);
          await delay(500 * (attempt + 1));
          continue;
        }
        if (timedOut) {
          progress(
            `[repo-review] group ${String(synthetic.group.index)} hard timeout (${String(groupMaxMs)}ms), marked failed: ${message}`,
          );
        }
        if (!withinBudget && isTransientError(error) && attempt + 1 < groupAttempts) {
          progress(
            `[repo-review] group ${String(synthetic.group.index)} time budget exhausted (${String(groupTimeBudgetMs)}ms), not retrying: ${message}`,
          );
        }
        progress(`[repo-review] group ${String(synthetic.group.index)} failed: ${message}`);
        jobGroup.status = "failed";
        jobGroup.error = message;
        if (timedOut) {
          jobGroup.failureReason = "timeout";
        }
        jobGroup.finishedAt = now().toISOString();
        const failed = withGroupUsage(
          {
            index: synthetic.group.index,
            key: synthetic.group.key,
            files: synthetic.files,
            diffChars: synthetic.chars,
            status: "failed",
            findingsCount: 0,
            error: message,
            ...(timedOut ? { failureReason: "timeout" as const } : {}),
          },
          groupLedger,
        );
        jobGroup.usage = failed.usage;
        jobGroup.usageLedger = failed.usageLedger;
        sessionEmit("group.end", { status: "failed", findings: 0, error: message }, groupSessionFields);
        return failed;
      }
    }
    throw new Error("repo-review: internal retry loop exhausted without a result");
  };

  const pending = syntheticGroups
    .map((_, index) => index)
    .filter((index) => outcomes[index] === undefined);
  let cursor = 0;
  let budgetStopped = false;
  const concurrency = Math.max(
    1,
    Math.min(Math.floor(options.groupConcurrency), Math.max(pending.length, 1)),
  );
  const worker = async (): Promise<void> => {
    while (true) {
      if (budgetStopped) {
        return;
      }
      if (maxTotalTokens > 0 && job.spentTokens >= maxTotalTokens) {
        budgetStopped = true;
        return;
      }
      const position = cursor;
      cursor += 1;
      const index = pending[position];
      if (index === undefined) {
        return;
      }
      activeCount += 1;
      const groupStartedAt = Date.now();
      let outcome: RepoSpikeGroupOutcome;
      try {
        outcome = await executeGroup(index);
      } finally {
        activeCount -= 1;
        finishedThisRun += 1;
      }
      outcomes[index] = outcome;
      job.spentTokens += usageTotal(outcome.usage);
      await persistJob();
      progress(
        `[repo-review] [${String(initialCompleted + finishedThisRun)}/${String(totalGroups)}] ${outcome.status} ${outcome.key} findings=${String(outcome.findingsCount)} group=${formatDuration(Date.now() - groupStartedAt)} elapsed=${formatDuration(elapsedMs())} ${etaText()}${tokenText()}`,
      );
      // 上报缝（ADR-0117）：只在本次进程真正检视完成的组触发；续跑 done 组已在
      // 上面跳过，不会重报。失败只留一行，不改变组状态与退出码。
      if (outcome.status === "reviewed" && deps.onGroupReviewed !== undefined) {
        try {
          const presentationFindings =
            outcome.presentationFindings ?? outcome.findings ?? [];
          const presentationKeys = new Set(
            presentationFindings.map((finding) => findingMergeKey(finding)),
          );
          const suppressedMergeKeys = (outcome.findings ?? [])
            .map((finding) => findingMergeKey(finding))
            .filter((key) => !presentationKeys.has(key));
          await deps.onGroupReviewed({
            index: outcome.index,
            key: outcome.key,
            files: outcome.files,
            findings: presentationFindings,
            ...(outcome.runId !== undefined ? { runId: outcome.runId } : {}),
            ...(outcome.attempt !== undefined ? { attempt: outcome.attempt } : {}),
            ...(suppressedMergeKeys.length > 0 ? { suppressedMergeKeys } : {}),
            ...(outcome.skillByMergeKey !== undefined && outcome.skillByMergeKey.size > 0
              ? { skillByMergeKey: outcome.skillByMergeKey }
              : {}),
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          progress(
            `[repo-review] group ${String(outcome.index)} report callback failed: ${message}`,
          );
        }
      }
      if (maxTotalTokens > 0 && job.spentTokens >= maxTotalTokens) {
        budgetStopped = true;
      }
    }
  };
  const heartbeat =
    pending.length > 0
      ? setInterval(() => {
          progress(formatProgressLine(progressSnapshot()));
        }, 30_000)
      : undefined;
  heartbeat?.unref?.();
  try {
    await Promise.all(Array.from({ length: concurrency }, () => worker()));
  } finally {
    if (heartbeat !== undefined) {
      clearInterval(heartbeat);
    }
  }

  for (let index = 0; index < syntheticGroups.length; index += 1) {
    if (outcomes[index] !== undefined) {
      continue;
    }
    const synthetic = syntheticGroups[index];
    const jobGroup = job.groups[index];
    if (synthetic === undefined || jobGroup === undefined) {
      throw new Error("repo-review: internal job/plan mismatch");
    }
    outcomes[index] = skippedOutcome(synthetic, "budget-exhausted");
    jobGroup.status = "skipped";
    jobGroup.skipReason = "budget-exhausted";
    jobGroup.finishedAt = now().toISOString();
  }

  const groupOutcomes = outcomes.filter(
    (outcome): outcome is RepoSpikeGroupOutcome => outcome !== undefined,
  );
  const reviewedCount = groupOutcomes.filter((outcome) => outcome.status === "reviewed").length;
  const failedCount = groupOutcomes.filter((outcome) => outcome.status === "failed").length;
  const budgetSkippedCount = job.groups.filter(
    (group) => group.status === "skipped" && group.skipReason === "budget-exhausted",
  ).length;
  const partial = failedCount > 0 || budgetSkippedCount > 0;
  job.status =
    failedCount > 0 && reviewedCount === 0 && budgetSkippedCount === 0
      ? "failed"
      : partial
        ? "partial"
        : "completed";
  await persistJob();

  const reviewed = groupOutcomes.filter(
    (outcome): outcome is RepoSpikeGroupOutcome & { status: "reviewed" } =>
      outcome.status === "reviewed",
  );
  const findings = mergeShardFindings(
    reviewed.map((outcome) => outcome.findings ?? []),
  );
  // 全组用量：reviewed / failed / skipped 都算（失败 attempt 的账不能丢）。
  const usage = groupOutcomes.reduce(
    (total, outcome) => addUsage(total, outcome.usage ?? ZERO_USAGE),
    ZERO_USAGE,
  );
  let usageLedger: UsageLedgerSummary | undefined;
  for (const outcome of groupOutcomes) {
    usageLedger = mergeUsageSummaries(usageLedger, outcome.usageLedger);
  }
  const coverage = buildRepoCoverage({
    selected: enumerated.files,
    groupedSkipped: plan.skipped,
    groups: syntheticGroups,
    outcomes: groupOutcomes,
  });
  if (!coverageIsConsistent(coverage)) {
    throw new Error("repo-review: coverage summary is inconsistent with selected files");
  }
  const skippedFiles = mergeSkipped(enumerated.skipped, plan.skipped, syntheticGroups);
  const errors = groupOutcomes
    .filter((outcome) => outcome.status === "failed" && outcome.error !== undefined)
    .map((outcome) => `${outcome.key}: ${outcome.error ?? ""}`);

  const result: RepoSpikeResult = {
    schemaVersion: 1,
    mode: "repo",
    generatedAt: now().toISOString(),
    repoPath,
    outDir,
    groupBy: options.groupBy,
    files: {
      discovered: enumerated.discovered,
      selected: enumerated.files.length,
      skipped: skippedFiles.length,
    },
    groups: groupOutcomes.map(
      ({
        findings: _findings,
        presentationFindings: _presentationFindings,
        skillByMergeKey: _skillByMergeKey,
        ...rest
      }) => rest,
    ),
    findings,
    usage,
    ...(usageLedger !== undefined ? { usageLedger } : {}),
    coverage,
    skippedFiles,
    errors,
  };
  const resultPath = path.join(outDir, "repo-review-result.json");
  await writeJsonFile(resultPath, result);

  // 任务级记录（ADR-0152）：`runs/run.json`（groups[] 索引）+
  // `audit/<aggRunId>.json`（聚合索引；正文在各组审计）。MR 已有同名对应物。
  await persistTaskLevelRecord({
    outDir,
    taskId: path.basename(outDir),
    model: deps.modelId ?? "",
    completedAt: now(),
    startedAt: new Date(statsStartedAt),
    job,
    groupOutcomes,
    findings,
    usage,
    reviewed,
  });

  progress(formatResultSummary(result));
  progress(`[repo-review] job: status=${job.status} path=${jobPath(outDir)}`);

  // 0 = 完成；2 = 部分完成（失败组 / 预算停止）；1 = 全部失败。
  const exitCode = job.status === "failed" ? 1 : job.status === "partial" ? 2 : 0;
  // B-01：运行统计（新增文件，旁路）。全仓目前只到组级明细；阶段 / skill
  // 拆分留给后续接入。
  try {
    await writeRunStatsFile(
      path.join(outDir, "runs"),
      buildRepoRunStats({
        taskId: path.basename(outDir),
        status: job.status === "completed" ? "ok" : job.status === "partial" ? "partial" : "failed",
        exitCode,
        ...(deps.modelId !== undefined ? { modelId: deps.modelId } : {}),
        ...(deps.baseUrl !== undefined ? { baseUrl: deps.baseUrl } : {}),
        result,
        job,
        groupStats,
        startedAt: statsStartedAt,
        now: now().getTime(),
        outDir,
      }),
    );
  } catch (error) {
    progress(
      `[repo-review] 运行统计写入失败（${error instanceof Error ? error.message : String(error)}），继续`,
    );
  }
  return exitCode;
}

/** 追加一次尝试留痕（失败尝试也保留，供 resume / 统计） */
function appendAttemptRun(group: RepoJobGroup, entry: RepoJobAttemptRun): void {
  group.attemptRuns = [...(group.attemptRuns ?? []), entry];
}

/**
 * 任务级 `runs/run.json` + `audit/<aggRunId>.json` + `runs/reviews_all.json`
 * （ADR-0152）。组目录不产意见副本；任务级意见每条带 `group` / `attempt` 来源。
 */
async function persistTaskLevelRecord(args: {
  readonly outDir: string;
  readonly taskId: string;
  readonly model: string;
  readonly completedAt: Date;
  readonly startedAt: Date;
  readonly job: RepoJobManifest;
  readonly groupOutcomes: readonly RepoSpikeGroupOutcome[];
  readonly findings: readonly Finding[];
  readonly usage: LlmUsage;
  readonly reviewed: readonly RepoSpikeGroupOutcome[];
}): Promise<void> {
  const runsDir = runDirPath(args.outDir);
  const auditRoot = path.join(args.outDir, "audit");
  const groupRecords: GroupRecord[] = [];
  const groupAudits: GroupAuditRecord[] = [];
  args.groupOutcomes.forEach((outcome, position) => {
    const jobGroup = args.job.groups[position];
    const attempt = jobGroup?.currentAttempt ?? jobGroup?.attempts ?? 0;
    const slug = groupSlug(outcome.index, outcome.key);
    const status = groupRecordStatus(outcome.status);
    const record: GroupRecord = {
      index: outcome.index,
      key: outcome.key,
      slug,
      attempt,
      ...(outcome.runId !== undefined ? { runId: outcome.runId } : {}),
      files: outcome.files.length,
      chars: outcome.diffChars,
      status,
      ...(outcome.usage !== undefined ? { usage: outcome.usage } : {}),
      ...(outcome.rounds !== undefined ? { rounds: outcome.rounds } : {}),
      ...(outcome.toolCalls !== undefined ? { toolCalls: outcome.toolCalls } : {}),
      ...(outcome.transcriptPath !== undefined && outcome.transcriptPath !== ""
        ? { transcriptFile: relativePosix(runsDir, outcome.transcriptPath) }
        : {}),
      ...(outcome.auditPath !== undefined
        ? { auditFile: relativePosix(auditRoot, outcome.auditPath) }
        : {}),
      ...(outcome.recordPath !== undefined
        ? { recordFile: relativePosix(runsDir, outcome.recordPath) }
        : {}),
      ...(outcome.error !== undefined ? { error: outcome.error } : {}),
      ...(outcome.skipReason !== undefined ? { skipReason: outcome.skipReason } : {}),
    };
    groupRecords.push(record);
    groupAudits.push({
      index: record.index,
      key: record.key,
      slug: record.slug,
      attempt: record.attempt,
      files: record.files,
      chars: record.chars,
      filePaths: outcome.files,
      ...(record.runId !== undefined ? { runId: record.runId } : {}),
      status: record.status,
      ...(record.usage !== undefined ? { usage: record.usage } : {}),
      ...(record.rounds !== undefined ? { rounds: record.rounds } : {}),
      ...(record.toolCalls !== undefined ? { toolCalls: record.toolCalls } : {}),
      ...(record.error !== undefined ? { error: record.error } : {}),
      ...(record.skipReason !== undefined ? { skipReason: record.skipReason } : {}),
    });
  });

  const aggRunId =
    args.groupOutcomes.find((outcome) => outcome.runId !== undefined)?.runId ??
    buildRunId(args.completedAt);
  sessionAttachRunId(aggRunId);
  const rounds = args.groupOutcomes.reduce((sum, outcome) => sum + (outcome.rounds ?? 0), 0);
  const toolCalls = args.groupOutcomes.reduce(
    (sum, outcome) => sum + (outcome.toolCalls ?? 0),
    0,
  );
  const aggAudit: RunAudit = {
    requests: [],
    toolCallLog: [],
    phaseLog: [],
    rejections: [],
    cacheBreaks: [],
    truncated: false,
    truncationReasons: [],
    groups: groupAudits,
  };
  const auditPath = await writeAuditFile(auditRoot, {
    runId: aggRunId,
    caseId: args.taskId,
    model: args.model,
    effort: LOCKED_EFFORT_LABEL,
    startedAt: args.startedAt.toISOString(),
    finishedAt: args.completedAt.toISOString(),
    durationMs: Math.max(0, args.completedAt.getTime() - args.startedAt.getTime()),
    rounds,
    toolCalls,
    truncated: false,
    truncationReasons: [],
    usage: args.usage,
    findings: args.findings,
    phaseLog: [],
    rejections: [],
    cacheBreaks: [],
    requests: [],
    toolCallLog: [],
    groups: groupAudits,
  });

  const result: RunResult = {
    caseId: args.taskId,
    model: args.model,
    findings: args.findings,
    usage: args.usage,
    rounds,
    toolCalls,
    audit: aggAudit,
    auditPath,
  };
  const sessionFile = activeSessionFile();
  const record = buildRunRecord({
    source: "repo-scan",
    caseId: args.taskId,
    rep: 1,
    model: args.model,
    completedAt: args.completedAt,
    result,
    ...(sessionFile !== undefined ? { sessionFile } : {}),
    groups: groupRecords,
  });
  await writeRunRecordAt(runsDir, record);

  // 任务级 `reviews_all.json`：合并后的全量 findings，每条带组 / 尝试来源。
  const attemptByIndex = new Map(groupRecords.map((group) => [group.index, group.attempt]));
  const originByMergeKey = new Map<string, FindingOrigin>();
  const skillByMergeKey = new Map<string, SkillAttribution>();
  for (const outcome of args.reviewed) {
    const origin: FindingOrigin = {
      group: groupSlug(outcome.index, outcome.key),
      attempt: attemptByIndex.get(outcome.index) ?? 0,
    };
    for (const finding of outcome.findings ?? []) {
      const key = findingMergeKey(finding);
      if (!originByMergeKey.has(key)) {
        originByMergeKey.set(key, origin);
      }
    }
    for (const [key, attribution] of outcome.skillByMergeKey ?? []) {
      if (!skillByMergeKey.has(key)) {
        skillByMergeKey.set(key, attribution);
      }
    }
  }
  const exported = attachOrigins(
    attachSkillAttribution(args.findings, skillByMergeKey),
    originByMergeKey,
  );
  await writeReviewsAll(runsDir, {
    generatedAt: args.completedAt.toISOString(),
    runId: aggRunId,
    source: "repo-scan",
    caseId: args.taskId,
    rep: 1,
    model: args.model,
    findings: exported,
  });
}

function groupRecordStatus(
  status: RepoSpikeGroupOutcome["status"],
): "done" | "failed" | "skipped" {
  return status === "reviewed" ? "done" : status;
}

/** 绝对路径 → 相对基准目录的 POSIX 路径（产物可搬迁） */
function relativePosix(baseDir: string, filePath: string): string {
  return path.relative(path.resolve(baseDir), path.resolve(filePath)).split(path.sep).join("/");
}

function skippedOutcome(
  synthetic: SyntheticGroup,
  reason: string,
): RepoSpikeGroupOutcome {
  return {
    index: synthetic.group.index,
    key: synthetic.group.key,
    files: synthetic.files,
    diffChars: synthetic.chars,
    status: "skipped",
    findingsCount: 0,
    skipReason: reason,
  };
}

/** 把组账本投影回 outcome：usage 含 Agent + 一次性 + 覆盖补漏 + 失败 attempt */
function withGroupUsage(
  outcome: RepoSpikeGroupOutcome,
  ledger: ReturnType<typeof createUsageLedger>,
): RepoSpikeGroupOutcome {
  const summary = summarizeUsage(ledger);
  if (summary.calls === 0) {
    return outcome;
  }
  return {
    ...outcome,
    usage: summary.usage,
    usageLedger: summary,
  };
}

function reviewedOutcome(
  synthetic: SyntheticGroup,
  result: ReviewRunResult,
): RepoSpikeGroupOutcome {
  return {
    index: synthetic.group.index,
    key: synthetic.group.key,
    files: synthetic.files,
    diffChars: synthetic.chars,
    status: "reviewed",
    findingsCount: result.record.baseline.findings.length,
    findings: result.record.baseline.findings,
    ...(result.presentationFindings !== undefined
      ? { presentationFindings: result.presentationFindings }
      : {}),
    ...(result.skillByMergeKey !== undefined && result.skillByMergeKey.size > 0
      ? { skillByMergeKey: result.skillByMergeKey }
      : {}),
    runId: result.runId,
    usage: result.record.baseline.usage,
    rounds: result.record.baseline.rounds,
    toolCalls: result.record.baseline.toolCalls,
    ...(result.coverage !== undefined ? { coverage: result.coverage } : {}),
    recordPath: result.recordPath,
    auditPath: result.auditPath,
    transcriptPath: result.transcriptPath,
  };
}

function countSkipped(
  enumerated: readonly SkippedFile[],
  grouping: readonly SkippedFile[],
  syntheticGroups: readonly SyntheticGroup[],
): number {
  return mergeSkipped(enumerated, grouping, syntheticGroups).length;
}

function mergeSkipped(
  enumerated: readonly SkippedFile[],
  grouping: readonly SkippedFile[],
  syntheticGroups: readonly SyntheticGroup[],
): readonly SkippedFile[] {
  const seen = new Set<string>();
  const out: SkippedFile[] = [];
  for (const item of [
    ...enumerated,
    ...grouping,
    ...syntheticGroups.flatMap((group) => group.skipped),
  ]) {
    const key = `${item.path}\u0000${item.reason}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(item);
    }
  }
  return out;
}

/** 单组硬时限错误：不重试，直接记 failed，job 记 partial。 */
class GroupTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`group timed out after ${String(timeoutMs)}ms`);
    this.name = "GroupTimeoutError";
  }
}

/**
 * 组级硬时限（ADR-0148）：到点先 `onTimeout()`（abort 在飞 Agent 流），再
 * reject；不再等待 runReviewOutcome 自然收尾。
 *
 * 底层 promise 收尾时由其自身异常/完成路径处理（已挂 then，不会产生
 * unhandled rejection）；abort 让流式请求尽快释放，避免组已记 failed 进程
 * 却还被旧连接占着。
 */
function withGroupTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  onTimeout?: () => void,
  /** 错误文案里的预算值（按组累计时 = 总预算，不是本次剩量） */
  reportedTimeoutMs: number = timeoutMs,
): Promise<T> {
  if (timeoutMs <= 0) {
    return promise;
  }
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      try {
        onTimeout?.();
      } finally {
        reject(new GroupTimeoutError(reportedTimeoutMs));
      }
    }, timeoutMs);
    (timer as { unref?: () => void }).unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
