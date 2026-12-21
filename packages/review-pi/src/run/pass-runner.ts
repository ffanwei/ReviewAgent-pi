import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";

import type { FetchFunction } from "@earendil-works/pi-ai";

import { buildRunId } from "../audit/audit-writer.js";
import type { Finding } from "../contracts/finding.js";
import {
  type RunProgressSink,
  type ShardLabel,
} from "../contracts/progress.js";
import type {
  ModelFallbackRecord,
  MrFilterRecord,
  ReviewPhase,
  RuleSkillAudit,
  SkillAttribution,
} from "../contracts/run.js";
import { auditDirPath, runDirPath, type ExperimentSource } from "../run/run-record.js";
import { loadRuleSkills, type RuleSkill } from "../knowledge/rule-skill.js";
import type { RepoSnapshotFile } from "../loop/messages.js";
import { runWithLogScope, SCOPE_LOG_FILENAME, type RunLogScope } from "../observability/log-scope.js";
import { withRequestTimelineAppend, runWithRequestTimelineScope } from "../observability/request-timeline.js";
import { createUsageLedger, createUsageScope, type UsageLedger } from "../observability/usage-ledger.js";
import type { ConfigSnapshot } from "../shared/config.js";
import type { ReviewRuntime } from "../shared/review-runtime.js";
import { sessionEmit, sessionEndSpan, sessionStartSpan } from "../observability/session-record.js";
import type { MrBoundaryDecision } from "./mr-boundary-guard.js";
import { splitDiffIntoFileBlocks } from "./mr-input.js";
import type { RepoSnapshotSideRecord } from "./repo-side.js";
import { runReviewPass, type ReviewPassInput, type ReviewPassResult } from "./review-pass.js";
import type { ReviewRunInput, ReviewShardFindingsHook } from "./review-run.js";
import { composeShardInput, type Shard } from "./shard-planner.js";

/**
 * pass 装配（ADR-0039 / ADR-0080）：单遍与分片共用同一份 run 级上下文与
 * 每遍描述符。这一层只决定「哪些字段进本遍 `ReviewPassInput`」，不决定
 * 检视语义，也不改任何字节。
 *
 * 装配纪律（两条路径唯一的差异点）：
 * - run 级审计值（`config` / `modelFallback` / `mrFilter` / 真实 `boundary`）
 *   只在单遍或聚合审计出现；分片片内审计不带，`boundary` 传
 *   `{ degraded: false }` 占位。
 * - 单遍 = 目录落在 run 根、无片标签；分片 = `runs/shards/sNN/run-…`、
 *   进度事件带片标签。
 */

export interface ReviewRunContext {
  // 身份 / 传输
  readonly caseId: string;
  readonly repoPath: string;
  readonly issueDescription: string;
  /**
   * 输入语义（缺省 `diff`）：repo 模式用 scan 提示词与文件快照消息。
   * 缺省字段是为了让测试 / 旧调用方零改动。
   */
  readonly reviewMode?: "diff" | "repo";
  readonly fileSnapshot?: readonly RepoSnapshotFile[];
  /** lite 阶段档（run 级判定；缺省 false = 六阶段） */
  readonly lite?: boolean;
  readonly liteTrigger?: string;
  /** Skill-only 检视模式（ADR-0153；缺省 false = 现状） */
  readonly skillOnly?: boolean;
  /** 统一检视会话：Repo 组标识（slug，如 g001-native-src）与重试 attempt。 */
  readonly sessionGroup?: string;
  readonly sessionAttempt?: number;
  /** 数据源标识：MR = `mr`，全仓扫描 = `repo-scan`（缺省按 `mr` 处理）。 */
  readonly source?: ExperimentSource;
  readonly apiKey: string;
  readonly baseUrl?: string;
  readonly fetch: FetchFunction;
  readonly rep: number;

  // 已解析的运行档
  readonly runtime: ReviewRuntime;
  readonly modelId: string;

  // 路径与落盘
  readonly runsRoot: string;
  /** `runDirPath(runsRoot)`：单遍产物根，也是分片目录的基准 */
  readonly runsDir: string;
  /** `<runsRoot>/audit`：单遍审计根，也是分片审计的基准 */
  readonly auditRoot: string;
  readonly persistRecord: boolean;
  /**
   * 本遍是否落 `reviews_all.json`（ADR-0152）：MR 单遍 / Repo 单组直调为 true；
   * MR 分片片内与 Repo 组内为 false——任务级一份意见真源，单元目录不留副本。
   */
  readonly persistReviews: boolean;

  // run 级审计值（分片时只在聚合审计写一次）
  readonly boundary: MrBoundaryDecision;
  readonly mrFilter?: MrFilterRecord;
  /** 仓库快照侧别（旁路观测；不进审计，只透传到 ReviewRunResult） */
  readonly repoSnapshotSide?: RepoSnapshotSideRecord;
  readonly config?: ConfigSnapshot;
  readonly modelFallback?: ModelFallbackRecord;
  readonly tipsConfidenceMin?: number;
  readonly tipsSeverityMin?: Finding["severity"];

  // 规则/流程 Skill（装载一次，各遍共享；顺序 = 流程在前、规则在后）
  readonly ruleSkills: readonly RuleSkill[];
  readonly ruleSkillAudit: readonly RuleSkillAudit[];
  /** 流程 Skill 装载留痕（ADR-0144）；无流程 Skill 时缺席 */
  readonly flowSkillAudit?: readonly RuleSkillAudit[];

  // 执行缝
  readonly startedAt: Date;
  readonly emit: RunProgressSink;
  readonly onShardFindings?: ReviewShardFindingsHook;
  /**
   * 外部取消信号（ADR-0148 / ADR-0149）：透传到每一遍的 Agent 回合；
   * 缺省不取消。只影响运行期取消，不进审计 / RunRecord / wire 字节。
   */
  readonly abortSignal?: AbortSignal;
  /** 本 run 的用量账本：各遍建独立 scope，CLI / repo 汇总只读投影 */
  readonly usageLedger: UsageLedger;
}

/** `runReview` 已解析的缺省值与入口度量结果 */
export interface ResolvedRunSettings {
  readonly startedAt: Date;
  readonly runtime: ReviewRuntime;
  readonly modelId: string;
  readonly emit: RunProgressSink;
  readonly boundary: MrBoundaryDecision;
  readonly mrFilter?: MrFilterRecord;
  /** lite 阶段档（run 级判定；缺省 false） */
  readonly lite?: boolean;
  readonly liteTrigger?: string;
  /** 仓库快照侧别（旁路观测；不进审计，只透传） */
  readonly repoSnapshotSide?: RepoSnapshotSideRecord;
  /** 外部取消信号（ADR-0149）：MR 总硬截止 / 调用方取消；缺省不取消 */
  readonly abortSignal?: AbortSignal;
  /** 统一检视会话：Repo 组 / attempt（缺省缺席） */
  readonly sessionGroup?: string;
  readonly sessionAttempt?: number;
}

/**
 * 装配 run 级上下文。**在 `run.start` 之后调用**：规则包装载会写 stderr
 * 降级提示，必须保持既有的输出时序。
 */
export async function buildRunContext(
  input: ReviewRunInput,
  resolved: ResolvedRunSettings,
): Promise<ReviewRunContext> {
  const loaded = await loadRuleSkillSet(input, resolved.runtime);
  return {
    caseId: input.caseId,
    repoPath: input.repoPath,
    issueDescription: input.issueDescription,
    ...(input.reviewMode !== undefined ? { reviewMode: input.reviewMode } : {}),
    ...(input.fileSnapshot !== undefined ? { fileSnapshot: input.fileSnapshot } : {}),
    source: input.reviewMode === "repo" ? "repo-scan" : "mr",
    apiKey: input.apiKey,
    ...(input.baseUrl !== undefined ? { baseUrl: input.baseUrl } : {}),
    fetch: input.fetch,
    rep: input.rep,
    runtime: resolved.runtime,
    modelId: resolved.modelId,
    runsRoot: input.runsRoot,
    // 显式目录（ADR-0152）：MR 分片 / Repo 组传入；否则保持任务级 runs/audit。
    runsDir: input.runDir !== undefined ? path.resolve(input.runDir) : runDirPath(input.runsRoot),
    auditRoot: input.auditDir !== undefined ? path.resolve(input.auditDir) : auditDirPath(input.runsRoot),
    persistRecord: input.persistRecord !== false,
    persistReviews: input.persistReviews !== false,
    boundary: resolved.boundary,
    ...(resolved.mrFilter !== undefined ? { mrFilter: resolved.mrFilter } : {}),
    ...(resolved.lite === true ? { lite: true } : {}),
    ...(resolved.liteTrigger !== undefined ? { liteTrigger: resolved.liteTrigger } : {}),
    ...(input.skillOnly === true ? { skillOnly: true } : {}),
    ...(input.sessionGroup !== undefined ? { sessionGroup: input.sessionGroup } : {}),
    ...(input.sessionAttempt !== undefined ? { sessionAttempt: input.sessionAttempt } : {}),
    ...(resolved.repoSnapshotSide !== undefined
      ? { repoSnapshotSide: resolved.repoSnapshotSide }
      : {}),
    ...(input.config !== undefined ? { config: input.config } : {}),
    ...(input.modelFallback !== undefined ? { modelFallback: input.modelFallback } : {}),
    ...(input.tipsConfidenceMin !== undefined
      ? { tipsConfidenceMin: input.tipsConfidenceMin }
      : {}),
    ...(input.tipsSeverityMin !== undefined
      ? { tipsSeverityMin: input.tipsSeverityMin }
      : {}),
    ruleSkills: loaded.skills,
    ruleSkillAudit: loaded.ruleAudit,
    ...(loaded.flowAudit.length > 0 ? { flowSkillAudit: loaded.flowAudit } : {}),
    startedAt: resolved.startedAt,
    emit: resolved.emit,
    ...(resolved.abortSignal !== undefined
      ? { abortSignal: resolved.abortSignal }
      : input.abortSignal !== undefined
        ? { abortSignal: input.abortSignal }
        : {}),
    usageLedger: input.usageLedger ?? createUsageLedger(),
    ...(input.onShardFindings !== undefined
      ? { onShardFindings: input.onShardFindings }
      : {}),
  };
}

/** 每遍的执行形态：单遍只有 diff，分片带片与总数 */
export type PassDescriptor =
  | { readonly kind: "single"; readonly diff: string }
  | { readonly kind: "shard"; readonly shard: Shard; readonly total: number };

/**
 * 片级日志作用域（B-02）：分片在自己的 run 目录写独立 `review-pi.log`，
 * 顶层日志只留调度、汇总与跨片错误。单遍不设作用域——目录就是顶层，
 * 再设会出现「同一文件当作用域文件 truncate」。
 */
function passLogScope(descriptor: PassDescriptor, runDir: string): RunLogScope | undefined {
  if (descriptor.kind !== "shard") {
    return undefined;
  }
  return {
    label: `s${String(descriptor.shard.index)}/${String(descriptor.total)}`,
    file: path.join(runDir, SCOPE_LOG_FILENAME),
  };
}

function withPassLogScope<T>(descriptor: PassDescriptor, runDir: string, fn: () => T): T {
  const scope = passLogScope(descriptor, runDir);
  return scope === undefined ? fn() : runWithLogScope(scope, fn);
}

/** 装配结果：执行器直接用 `input`，回调侧用 `label` / `files` / `runDir` */
export interface BuiltPass {
  readonly input: ReviewPassInput;
  readonly label: ShardLabel;
  readonly files: readonly string[];
  /** 本遍产物目录（单遍 = run 根；分片 = `runs/shards/sNN/run-…`） */
  readonly runDir: string;
}

/** 一遍的执行结果：descriptor 保留片信息，聚合时据此收窄 */
export interface ExecutedPass {
  readonly descriptor: PassDescriptor;
  readonly pass: ReviewPassResult;
  readonly timing: PassTiming;
}

/** 一遍内一个 phase 的真实起止（绝对毫秒） */
export interface PassPhaseSpan {
  readonly round: number;
  readonly index: number;
  readonly phase: ReviewPhase;
  readonly startedAt: number;
  readonly endedAt: number;
}

/** 一遍的时间事实（ADR-0084）：只进 CLI 账本，不落审计 / 转录 */
export interface PassTiming {
  readonly phaseSpans: readonly PassPhaseSpan[];
  /** 本遍最后一个模型请求结束时刻 */
  readonly lastRequestEndAt: number;
  /** 本遍片级回调耗时（含最后一片之后的那次） */
  readonly reportCallbacksMs: number;
  /** 本遍回调且后面还有下一遍时计入（可从审计窗口扣除） */
  readonly interPassReportMs: number;
}

/** 执行器注入缝（测试注入假 pass / 假时钟；缺省真实现） */
export interface RunPassesOptions {
  readonly runPass?: (input: ReviewPassInput) => Promise<ReviewPassResult>;
  readonly now?: () => number;
  /**
   * 同一 review 内并行执行的分片上界（F-03）。缺省 1 = 串行旧行为；
   * 单遍路径即使传 >1 也只会跑 1 片。非法值按 1 处理。
   */
  readonly concurrency?: number;
  /**
   * 时间预算（R-31）：到了 `dispatchCutoffAt` 不再派发新片；到了 `abortAt`
   * 尽力中止在飞片。被跳过 / 中止的片通过 `onSkipped` 留痕，不进入返回值。
   */
  readonly timeBudget?: PassTimeBudget;
  readonly onSkipped?: (descriptor: PassDescriptor, reason: PassSkipReason) => void;
}

export type PassSkipReason = "not-started" | "aborted";

export interface PassTimeBudget {
  /** 停止派发新片的时刻（epoch ms） */
  readonly dispatchCutoffAt: number;
  /** 尽力中止在飞片的时刻（epoch ms） */
  readonly abortAt: number;
  readonly now: () => number;
}

const ABORTED = Symbol("pass-aborted");

/**
 * 执行一遍或多遍：串行、每遍结束后执行片级回调（含请求时间线续写），
 * 再推进下一遍的 `startedAt`。单遍 = 单元素 descriptors。
 *
 * `concurrency ≥ 2` 时切到有界并行（F-03）：固定 worker 池取片，
 * `ExecutedPass[]` 仍按 descriptor 顺序返回；片级回调按片序串行；
 * 失败时停止取新片、等待在飞片结束，再抛最低片号的错误。
 *
 * 同时采集每遍的真实时间事实：phase 起止由本遍 emit 观察得到，最后一段
 * 以本遍最后一个请求结束为界（fallback = pass.finishedAt），避免把片间
 * 报文时间算进上一片的 P6。
 */
export async function runPasses(
  context: ReviewRunContext,
  descriptors: readonly PassDescriptor[],
  options: RunPassesOptions = {},
): Promise<readonly ExecutedPass[]> {
  const runPass = options.runPass ?? runReviewPass;
  const now = options.now ?? Date.now;
  const concurrency = passConcurrency(options.concurrency, descriptors.length);
  if (concurrency === 1) {
    return runPassesSerial(context, descriptors, runPass, now, options);
  }
  return runPassesConcurrent(context, descriptors, runPass, now, concurrency, options);
}

function passConcurrency(value: number | undefined, total: number): number {
  if (value === undefined || !Number.isFinite(value)) {
    return 1;
  }
  const requested = Math.floor(value);
  if (requested < 2) {
    return 1;
  }
  return Math.min(requested, Math.max(total, 1));
}

function passSessionFields(
  context: ReviewRunContext,
  descriptor: PassDescriptor,
  slot: number,
): Record<string, unknown> {
  return {
    ...(descriptor.kind === "shard" ? { shard: descriptor.shard.index } : {}),
    ...(context.sessionGroup !== undefined ? { group: context.sessionGroup } : {}),
    ...(context.sessionAttempt !== undefined ? { attempt: context.sessionAttempt } : {}),
    slot,
  };
}

async function runPassesSerial(
  context: ReviewRunContext,
  descriptors: readonly PassDescriptor[],
  runPass: (input: ReviewPassInput) => Promise<ReviewPassResult>,
  now: () => number,
  options: RunPassesOptions,
): Promise<readonly ExecutedPass[]> {
  const executed: ExecutedPass[] = [];
  let startedAt = context.startedAt;
  for (const [index, descriptor] of descriptors.entries()) {
    const budget = options.timeBudget;
    if (budget !== undefined) {
      const nowMs = budget.now();
      if (nowMs >= budget.abortAt || nowMs >= budget.dispatchCutoffAt) {
        options.onSkipped?.(descriptor, "not-started");
        continue;
      }
    }
    const built = buildPass(context, descriptor, startedAt);
    const observer = observePassEmit(built.input.emit, now);
    const sessionFields = passSessionFields(context, descriptor, 1);
    const spanId = sessionStartSpan("pass", sessionFields, { kind: descriptor.kind, label: built.label });
    sessionEmit("pass.start", { kind: descriptor.kind, label: built.label }, { ...sessionFields, spanId });
    const passPromise = withPassLogScope(descriptor, built.runDir, () =>
      runPass({ ...built.input, emit: observer.emit }),
    );
    let pass: ReviewPassResult | typeof ABORTED;
    try {
      pass =
        budget === undefined
          ? await passPromise
          : await awaitWithAbort(passPromise, budget.abortAt, budget.now);
    } catch (error) {
      // 总硬截止 / 外部取消与片内报错可能同时发生：先判定取消，避免把
      // “已中止的在飞片”升级成整次失败（ADR-0149）。
      if (descriptor.kind === "shard" && context.abortSignal?.aborted === true) {
        options.onSkipped?.(descriptor, "aborted");
        startedAt = new Date(now());
        continue;
      }
      throw error;
    }
    if (pass === ABORTED) {
      options.onSkipped?.(descriptor, "aborted");
      startedAt = new Date(budget === undefined ? now() : budget.now());
      continue;
    }
    const observed = observer.finish(pass.finishedAt.getTime());
    sessionEmit(
      "pass.end",
      { kind: descriptor.kind, label: built.label, status: "ok", runId: pass.runId },
      { ...sessionFields, spanId },
    );
    sessionEndSpan(spanId, {
      status: "ok",
      durationMs: pass.finishedAt.getTime() - built.input.startedAt.getTime(),
    });

    // 片级上报缝（ADR-0045）：该片 findings 定型、下一片开始前（串行 await）。
    // 报文载荷生成是一次性模型调用，续写本片已关闭的时间线（ADR-0076）。
    const reportStartedAt = now();
    await withRequestTimelineAppend(built.runDir, () =>
      notifyShardFindings(
        context.onShardFindings,
        built.label,
        pass.presentationFindings,
        built.files,
        pass.skillByMergeKey,
      ),
    );
    const callbackMs = Math.max(0, now() - reportStartedAt);
    const hasNext = index < descriptors.length - 1;

    executed.push({
      descriptor,
      pass,
      timing: {
        phaseSpans: observed.phaseSpans,
        lastRequestEndAt: observed.lastRequestEndAt,
        reportCallbacksMs: callbackMs,
        interPassReportMs: hasNext ? callbackMs : 0,
      },
    });
    startedAt = pass.finishedAt;
  }
  return executed;
}

/**
 * 到 abortAt 时返回 ABORTED；底层 pass 仍可能在后台收尾，调用方丢弃其结果。
 * 先挂一个空 catch，避免超时胜出后底层 rejection 变成 unhandledRejection。
 */
async function awaitWithAbort<T>(
  promise: Promise<T>,
  abortAt: number,
  now: () => number,
): Promise<T | typeof ABORTED> {
  const remaining = abortAt - now();
  if (remaining <= 0) {
    void promise.catch(() => {});
    return ABORTED;
  }
  void promise.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof ABORTED>((resolve) => {
    timer = setTimeout(() => resolve(ABORTED), remaining);
    timer.unref?.();
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

async function runPassesConcurrent(
  context: ReviewRunContext,
  descriptors: readonly PassDescriptor[],
  runPass: (input: ReviewPassInput) => Promise<ReviewPassResult>,
  now: () => number,
  concurrency: number,
  options: RunPassesOptions,
): Promise<readonly ExecutedPass[]> {
  const total = descriptors.length;
  const passes: Array<ReviewPassResult | undefined> = new Array(total);
  const timings: Array<PassTiming | undefined> = new Array(total);
  const skipped = new Map<number, PassSkipReason>();
  const failures: Array<{ readonly index: number; readonly error: unknown }> = [];
  let nextIndex = 0;
  let failedIndex = Number.POSITIVE_INFINITY;
  let dispatchStopped = false;

  // 片级回调按片序串行：完成顺序可以乱，但对外副作用（平台上报 +
  // 时间线续写）必须与串行一致。回调排队但不阻塞 worker 取下一片。
  const pendingCallbacks = new Map<
    number,
    { readonly run: () => Promise<number>; readonly resolve: () => void }
  >();
  const callbackDone: Promise<void>[] = [];
  let nextCallback = 0;
  let callbackChain: Promise<void> = Promise.resolve();
  let callbackError: unknown;

  const drainCallbacks = async (): Promise<void> => {
    while (nextCallback < failedIndex && pendingCallbacks.has(nextCallback)) {
      const index = nextCallback;
      const entry = pendingCallbacks.get(index);
      pendingCallbacks.delete(index);
      if (entry !== undefined) {
        try {
          const callbackMs = await entry.run();
          const timing = timings[index];
          if (timing !== undefined) {
            timings[index] = { ...timing, reportCallbacksMs: callbackMs };
          }
        } catch (error) {
          if (callbackError === undefined) {
            callbackError = error;
          }
          if (index < failedIndex) {
            failedIndex = index;
          }
        } finally {
          entry.resolve();
        }
      }
      nextCallback += 1;
    }
    if (nextCallback >= failedIndex) {
      for (const [index, entry] of [...pendingCallbacks]) {
        if (index >= failedIndex) {
          pendingCallbacks.delete(index);
          entry.resolve();
        }
      }
    }
  };

  const enqueueCallback = (index: number, run: () => Promise<number>): void => {
    callbackDone.push(
      new Promise<void>((resolve) => {
        pendingCallbacks.set(index, { run, resolve });
      }),
    );
    scheduleDrain();
  };

  const scheduleDrain = (): void => {
    callbackChain = callbackChain.then(drainCallbacks).catch((error: unknown) => {
      if (callbackError === undefined) {
        callbackError = error;
      }
    });
  };

  const worker = async (slot: number): Promise<void> => {
    while (!dispatchStopped && failedIndex === Number.POSITIVE_INFINITY) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= total || index >= failedIndex) {
        return;
      }
      const descriptor = descriptors[index];
      if (descriptor === undefined) {
        return;
      }
      const budget = options.timeBudget;
      if (budget !== undefined) {
        const nowMs = budget.now();
        if (nowMs >= budget.abortAt || nowMs >= budget.dispatchCutoffAt) {
          dispatchStopped = true;
          return;
        }
      }
      const built = buildPass(context, descriptor, context.startedAt);
      const observer = observePassEmit(built.input.emit, now);
      const sessionFields = passSessionFields(context, descriptor, slot);
      const spanId = sessionStartSpan("pass", sessionFields, { kind: descriptor.kind, label: built.label });
      sessionEmit("pass.start", { kind: descriptor.kind, label: built.label }, { ...sessionFields, spanId });
      try {
        // 时间线 sink 是 AsyncLocalStorage 作用域内的单值：并发遍各写各的
        // `request-timeline.jsonl`，不会互相覆盖。
        // 日志作用域同理（B-02）：每片只写自己的 `review-pi.log`。
        const passPromise = runWithRequestTimelineScope(() =>
          withPassLogScope(descriptor, built.runDir, () =>
            runPass({ ...built.input, emit: observer.emit }),
          ),
        );
        const pass =
          budget === undefined
            ? await passPromise
            : await awaitWithAbort(passPromise, budget.abortAt, budget.now);
        if (pass === ABORTED) {
          skipped.set(index, "aborted");
          dispatchStopped = true;
          return;
        }
        const observed = observer.finish(pass.finishedAt.getTime());
        sessionEmit(
          "pass.end",
          { kind: descriptor.kind, label: built.label, status: "ok", runId: pass.runId },
          { ...sessionFields, spanId },
        );
        sessionEndSpan(spanId, {
          status: "ok",
          durationMs: pass.finishedAt.getTime() - built.input.startedAt.getTime(),
        });
        passes[index] = pass;
        timings[index] = {
          phaseSpans: observed.phaseSpans,
          lastRequestEndAt: observed.lastRequestEndAt,
          reportCallbacksMs: 0,
          // 并行没有「上一片回调」这个串行空档，统一记 0。
          interPassReportMs: 0,
        };
        enqueueCallback(index, () =>
          runWithRequestTimelineScope(async () => {
            const reportStartedAt = now();
            await withRequestTimelineAppend(built.runDir, () =>
              notifyShardFindings(
                context.onShardFindings,
                built.label,
                pass.presentationFindings,
                built.files,
                pass.skillByMergeKey,
              ),
            );
            return Math.max(0, now() - reportStartedAt);
          }),
        );
      } catch (error) {
        const aborted = descriptor.kind === "shard" && context.abortSignal?.aborted === true;
        sessionEmit(
          "pass.end",
          { kind: descriptor.kind, label: built.label, status: aborted ? "aborted" : "failed" },
          { ...sessionFields, spanId },
        );
        sessionEndSpan(spanId, {
          status: aborted ? "aborted" : "failed",
          ...(error instanceof Error ? { error: error.message } : {}),
        });
        // 总硬截止 / 外部取消：在飞片记 aborted，停止派发；不能把取消
        // 误记成片失败（ADR-0149）。
        if (descriptor.kind === "shard" && context.abortSignal?.aborted === true) {
          skipped.set(index, "aborted");
          dispatchStopped = true;
          return;
        }
        failures.push({ index, error });
        if (index < failedIndex) {
          failedIndex = index;
          // 失败后已排队的回调要按新边界唤醒（否则等待方永远挂住）。
          scheduleDrain();
        }
      }
    }
  };

  await Promise.all(
    Array.from({ length: concurrency }, (_, workerIndex) => worker(workerIndex + 1)),
  );
  await Promise.all(callbackDone);
  const failure = failures.reduce<{ readonly index: number; readonly error: unknown } | undefined>(
    (best, current) => (best === undefined || current.index < best.index ? current : best),
    undefined,
  );
  if (failure !== undefined) {
    throw failure.error;
  }
  if (callbackError !== undefined) {
    throw callbackError;
  }
  if (options.timeBudget !== undefined) {
    for (let index = 0; index < total; index += 1) {
      if (passes[index] === undefined && !skipped.has(index)) {
        skipped.set(index, "not-started");
      }
    }
    for (const [index, reason] of skipped) {
      const descriptor = descriptors[index];
      if (descriptor !== undefined) {
        options.onSkipped?.(descriptor, reason);
      }
    }
  }
  const executed: ExecutedPass[] = [];
  for (let index = 0; index < total; index += 1) {
    const pass = passes[index];
    const timing = timings[index];
    if (pass === undefined || timing === undefined) {
      continue;
    }
    const descriptor = descriptors[index];
    if (descriptor !== undefined) {
      executed.push({ descriptor, pass, timing });
    }
  }
  return executed;
}

/**
 * 包装一遍的 emit：记录 phase 起止与本遍最后请求结束。
 * 转发给消费者的字节不变；时间只进返回值。
 */
function observePassEmit(
  emit: RunProgressSink,
  now: () => number,
): {
  readonly emit: RunProgressSink;
  finish(fallbackEndedAt: number): {
    readonly phaseSpans: readonly PassPhaseSpan[];
    readonly lastRequestEndAt: number;
  };
} {
  const spans: PassPhaseSpan[] = [];
  let current: Omit<PassPhaseSpan, "endedAt"> | undefined;
  let lastRequestEndAt: number | undefined;
  const close = (endedAt: number): void => {
    if (current !== undefined) {
      spans.push({ ...current, endedAt: Math.max(current.startedAt, endedAt) });
      current = undefined;
    }
  };
  return {
    emit: (event) => {
      if (event.kind === "phase") {
        const at = now();
        close(at);
        current = {
          round: event.round,
          index: event.index,
          phase: event.phase,
          startedAt: at,
        };
      } else if (event.kind === "request" && event.state === "end") {
        lastRequestEndAt = now();
      }
      emit(event);
    },
    finish: (fallbackEndedAt) => {
      const endedAt = lastRequestEndAt ?? fallbackEndedAt;
      close(endedAt);
      return { phaseSpans: spans, lastRequestEndAt: endedAt };
    },
  };
}

async function notifyShardFindings(
  hook: ReviewShardFindingsHook | undefined,
  label: { readonly index: number; readonly total: number },
  findings: readonly Finding[],
  files: readonly string[],
  skillByMergeKey: ReadonlyMap<string, SkillAttribution>,
): Promise<void> {
  if (hook === undefined) {
    return;
  }
  try {
    await hook(label, findings, files, skillByMergeKey);
  } catch {
    // 旁路（ADR-0045 决策 3）：hook 自身负责 stderr 可见性；这里只保证不外溢
  }
}

/**
 * context + descriptor → `ReviewPassInput`。两条路径的差异**只在这里**：
 * 目录布局、片标签、emit 包装、以及 run 级审计值是否进入本遍。
 */
export function buildPass(
  context: ReviewRunContext,
  descriptor: PassDescriptor,
  startedAt: Date,
): BuiltPass {
  const common = {
    caseId: context.caseId,
    repoPath: context.repoPath,
    issueDescription: context.issueDescription,
    ...(context.reviewMode !== undefined ? { reviewMode: context.reviewMode } : {}),
    ...(context.fileSnapshot !== undefined ? { fileSnapshot: context.fileSnapshot } : {}),
    ...(context.lite === true ? { lite: true } : {}),
    ...(context.liteTrigger !== undefined ? { liteTrigger: context.liteTrigger } : {}),
    ...(context.skillOnly === true ? { skillOnly: true } : {}),
    ...(context.sessionGroup !== undefined ? { sessionGroup: context.sessionGroup } : {}),
    ...(context.sessionAttempt !== undefined ? { sessionAttempt: context.sessionAttempt } : {}),
    apiKey: context.apiKey,
    fetch: context.fetch,
    runtime: context.runtime,
    modelId: context.modelId,
    rep: context.rep,
    ...(context.baseUrl !== undefined ? { baseUrl: context.baseUrl } : {}),
    ruleSkills: context.ruleSkills,
    ruleSkillAudit: context.ruleSkillAudit,
    ...(context.flowSkillAudit !== undefined
      ? { flowSkillAudit: context.flowSkillAudit }
      : {}),
    startedAt,
    ...(context.abortSignal !== undefined ? { abortSignal: context.abortSignal } : {}),
    usageScope: createUsageScope(
      context.usageLedger,
      `pass-${context.caseId}-r${String(context.rep)}-${
        descriptor.kind === "single" ? "single" : `s${String(descriptor.shard.index)}`
      }`,
    ),
    ...(context.tipsConfidenceMin !== undefined
      ? { tipsConfidenceMin: context.tipsConfidenceMin }
      : {}),
    ...(context.tipsSeverityMin !== undefined
      ? { tipsSeverityMin: context.tipsSeverityMin }
      : {}),
    ...(context.repoSnapshotSide !== undefined
      ? { repoSnapshotSide: context.repoSnapshotSide }
      : {}),
  };

  if (descriptor.kind === "single") {
    const files = splitDiffIntoFileBlocks(descriptor.diff)
      .map((block) => block.path)
      .filter((filePath) => filePath !== "");
    return {
      input: {
        ...common,
        diff: descriptor.diff,
        initialDiff: descriptor.diff,
        runDir: context.runsDir,
        auditDir: context.auditRoot,
        persistReviews: context.persistReviews,
        // 单遍：run 级审计值进本遍审计
        boundary: context.boundary,
        ...(context.mrFilter !== undefined ? { mrFilter: context.mrFilter } : {}),
        ...(context.config !== undefined ? { config: context.config } : {}),
        ...(context.modelFallback !== undefined
          ? { modelFallback: context.modelFallback }
          : {}),
        emit: context.emit,
      },
      label: { index: 1, total: 1 },
      files,
      runDir: context.runsDir,
    };
  }

  const label: ShardLabel = {
    index: descriptor.shard.index,
    total: descriptor.total,
  };
  const dirName = shardDirName(descriptor.shard.index);
  // ADR-0152：单元在前、执行实例在后——`shards/sNN/run-<entryTs>/`。
  const entry = runEntryName(context.startedAt);
  const runDir = path.join(context.runsDir, "shards", dirName, entry);
  return {
    input: {
      ...common,
      diff: descriptor.shard.diff,
      initialDiff: composeShardInput(descriptor.shard),
      ...(descriptor.shard.truncated.length > 0
        ? { shardTruncation: descriptor.shard.truncated }
        : {}),
      runDir,
      auditDir: path.join(context.auditRoot, "shards", dirName, entry),
      // 片内不落意见副本（ADR-0152）：任务级聚合写唯一 reviews_all。
      persistReviews: false,
      // 全局边界 / 预过滤 / 配置只在聚合审计记一次：片内审计不带这三项
      boundary: { degraded: false },
      shard: label,
      emit: withShardLabel(context.emit, label),
    },
    label,
    files: descriptor.shard.files,
    runDir,
  };
}

/** 一次 CLI 调用的执行实例目录名（所有片共享；不是片重试序号） */
export function runEntryName(startedAt: Date): string {
  return `run-${buildRunId(startedAt)}`;
}

/** 片号两位化（与分片目录名 sNN 同形） */
export function shardDirName(index: number): string {
  return `s${String(index).padStart(2, "0")}`;
}

/** 片上标签：仅加在非 run 事件上（run.start/end 由外层独占） */
export function withShardLabel(
  emit: RunProgressSink,
  shard: ShardLabel,
): RunProgressSink {
  return (event) => emit(event.kind === "run" ? event : { ...event, shard });
}

async function loadRuleSkillSet(
  input: ReviewRunInput,
  runtime: ReviewRuntime,
): Promise<{
  readonly skills: readonly RuleSkill[];
  readonly ruleAudit: readonly RuleSkillAudit[];
  readonly flowAudit: readonly RuleSkillAudit[];
}> {
  const skills = await ruleSkillsOf(input, runtime);
  return {
    skills,
    ruleAudit: skills.filter((skill) => skill.lane !== "flow").map(toRuleSkillAudit),
    flowAudit: skills.filter((skill) => skill.lane === "flow").map(toRuleSkillAudit),
  };
}

/**
 * 规则 Skill 的缓存根。
 *
 * 默认仍在 `<runsRoot>/.cache/rule-skills`（ADR-0027/0032 的目录内形态）。
 * 但缓存目录下还会长出 `dir-<64位sha256>/scripts/...`，在 Windows 上很容易
 * 超过 MAX_PATH 260——子进程（python/node）打开包内相对脚本时会得到
 * ENOENT，即使文件实际存在。路径过长时回落到系统临时目录下的短根：
 * `os.tmpdir()/rp-rule-skills/<runHash>`；内容仍由 digest 去重。
 *
 * 阈值按平台上限留出包内路径余量：Windows 260、macOS 1024、Linux 4096。
 * 超过阈值才回落，正常短路径的目录布局与审计保持不变。
 */
const RULE_SKILL_CACHE_BUDGET: Partial<Record<NodeJS.Platform, number>> = {
  win32: 160,
  darwin: 800,
  linux: 3800,
};

export function ruleSkillCacheRoot(
  runsRoot: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const preferred = path.join(runsRoot, ".cache", "rule-skills");
  const budget = RULE_SKILL_CACHE_BUDGET[platform] ?? 3800;
  if (preferred.length <= budget) {
    return preferred;
  }
  const runHash = createHash("sha256")
    .update(path.resolve(runsRoot))
    .digest("hex")
    .slice(0, 12);
  return path.join(os.tmpdir(), "rp-rule-skills", runHash);
}

async function ruleSkillsOf(
  input: ReviewRunInput,
  runtime: ReviewRuntime,
): Promise<readonly RuleSkill[]> {
  const loadRuleSkillsFn = input.ruleSkillLoader ?? loadRuleSkills;
  const explicitZips =
    input.ruleSkillZips ?? (input.ruleSkillZip !== undefined ? [input.ruleSkillZip] : undefined);
  return loadRuleSkillsFn({
    repoPath: input.repoPath,
    cacheRoot: ruleSkillCacheRoot(input.runsRoot),
    ...(explicitZips !== undefined ? { explicitZipPaths: explicitZips } : {}),
    ...(input.ruleSkillDirs !== undefined ? { ruleSkillDirs: input.ruleSkillDirs } : {}),
    ...(input.skillDirs !== undefined ? { flowSkillDirs: input.skillDirs } : {}),
    ...(input.strictRuleSkill !== undefined ? { strict: input.strictRuleSkill } : {}),
    // ADR-0025：归档上限与解压超时来自配置快照（缺省 = 历史常量）
    limits: {
      ...runtime.limits.archive,
      timeoutMs: runtime.limits.timeouts.ruleSkillExtractMs,
    },
  });
}

/** 规则 Skill → 审计轻量项（与既有 AuditLight 形状同源） */
function toRuleSkillAudit(skill: RuleSkill): RuleSkillAudit {
  return {
    source: skill.source.path,
    // zip 形态省略（历史审计字节不变）；目录形态才标出来（ADR-0018）
    ...(skill.source.kind === "dir" ? { kind: skill.source.kind } : {}),
    digest: skill.digest,
    name: skill.name,
    ...(skill.degradedReason !== undefined ? { degradedReason: skill.degradedReason } : {}),
    ...(skill.diagnostics.length > 0
      ? {
          diagnostics: skill.diagnostics.map((diagnostic) => ({
            code: diagnostic.code,
            path: diagnostic.path,
          })),
        }
      : {}),
  };
}
