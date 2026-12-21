import { readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path, { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import type { InvalidatedTip } from "../mcp/task-tools.js";
import type { Finding } from "../contracts/finding.js";
import type { SkillAttribution } from "../contracts/run.js";
import {
  createFullRepoLifecycle,
  createMcpReporter,
  resolveReportConfig,
  type FullRepoLifecycle,
  type McpReporter,
} from "../mcp/index.js";
import { resolveTaskToolSettleMs } from "../mcp/task-lifecycle.js";
import { resolveReviewerEndpoint } from "../provider/reviewer-endpoint.js";
import { thinkingExtrasFor } from "../provider/thinking-extras.js";
import { runRepoSpike } from "../repo-spike/run.js";
import { runDirPath } from "../run/run-record.js";
import {
  SESSION_RECORD_KIND,
  SESSION_RECORD_SCHEMA_VERSION,
  UnifiedSessionCollector,
  sessionAttachRunId,
  sessionEmit,
  sessionRunIdFromDate,
  setSessionRecordSink,
} from "../observability/session-record.js";
import { writeRunTrace } from "../export/trace-export.js";
import {
  createHistoryInvalidationRunner,
  loadHistoryTips,
  type HistoryInvalidationRunner,
  type InvalidationSummary,
} from "../repo-spike/history-invalidation.js";
import type { RepoReviewedBatch } from "../repo-spike/types.js";
import { groupSlug } from "../repo-spike/output.js";
import type { ResolvedConfig } from "../shared/config.js";
import { modelIdForGateway } from "../shared/config-schema.js";
import { retryPolicyFor } from "../shared/llm-retry.js";
import { resolveTasksRoot, taskDirPath } from "../shared/tasks-dir.js";
import { REVIEW_PI_VERSION } from "../shared/version.js";
import type { RepoSpikeCliArgs } from "./args.js";
import { reportFullRepoBatch } from "./full-repo-report.js";
import { McpCallLog, writeMcpCallLog } from "./mcp-call-log.js";
import { describeReportFailure } from "./report-failure.js";
import { resolveRepoScanSettings } from "./repo-scan-settings.js";
import {
  SubmitCollector,
  remapSubmitFindingIds,
  writeOpinionFiles,
} from "./submit-document.js";
import { readCodeLines } from "./code-lines.js";
import { assembleUnifiedTips } from "./unified-tips.js";
import { findingMergeKey } from "../run/findings-merge.js";

/**
 * `repo-spike` 命令执行缝。
 *
 * - dry-run：不加载配置、不触模型，只做枚举/分组/合成 diff；
 * - 真跑：与 `review` 共用配置解析（reviewer 端点 + model.default），
 *   但运行入口是独立的 `runRepoSpike`，不进入 `prepareReview` 的准入分支；
 * - MCP（ADR-0117）：复用同一 server 配置，按
 *   `fullRepoStartTask → fullRepoReportReviewResult（每批） →
 *   fullRepoFilerCurrentTips → fullRepoEndTask` 上报。
 */
export async function runRepoSpikeCommand(
  args: RepoSpikeCliArgs,
  config?: ResolvedConfig,
): Promise<number> {
  const log = (line: string): void => {
    process.stderr.write(`${line}\n`);
  };
  const onProgress =
    args.progress === false
      ? undefined
      : (line: string): void => {
          process.stderr.write(`${line}\n`);
        };

  // 落盘根（ADR-0033 / ADR-0137）：`--out` 只是显式覆盖；缺省
  // `<tasks 根>/<taskId>`，tasks 根 = `--tasks-dir` > 配置 tasksDir > 缺省根。
  const outDir =
    args.outDir !== undefined
      ? resolve(args.outDir)
      : taskDirPath(
          resolveTasksRoot({
            ...(args.tasksDir !== undefined ? { tasksDir: args.tasksDir } : {}),
            configTasksDir: config?.tasksDir ?? null,
          }),
          args.taskId,
        );
  // 非法正则已由参数层丢弃，这里逐条可见（零静默）。
  for (const item of args.ignoredPathFilterPatterns ?? []) {
    log(
      `review-pi: ${item.flag} ${JSON.stringify(item.pattern)} 不是合法正则，已忽略（${item.reason}）`,
    );
  }
  // `--model` 与 review 同策略（ADR-0093）：接受但忽略。
  if (args.ignoredModel !== undefined) {
    const passed =
      args.ignoredModel.raw !== undefined
        ? JSON.stringify(args.ignoredModel.raw)
        : "未带值";
    log(
      `review-pi: --model 已废弃并忽略（传入 ${passed}；全仓检视模型取配置文件 model.default）`,
    );
  }
  // 全仓扫描设置：CLI 显式旗标 > 配置 limits.repoScan > 内置缺省。
  const settings = resolveRepoScanSettings(args, config);
  const includeRegexes = settings.includeRegex.map((pattern) => new RegExp(pattern));
  const excludeRegexes = settings.excludeRegex.map((pattern) => new RegExp(pattern));

  const common = {
    repoPath: resolve(args.repo),
    outDir,
    groupBy: settings.groupBy,
    maxFilesPerGroup: settings.maxFilesPerGroup,
    maxGroupChars: settings.maxGroupChars,
    maxGroups: settings.maxGroups,
    maxFiles: settings.maxFiles,
    maxFileChars: settings.maxFileChars,
    maxRounds: settings.maxRounds,
    groupConcurrency: settings.groupConcurrency,
    maxTotalTokens: settings.maxTotalTokens,
    groupAttempts: settings.groupAttempts,
    groupTimeBudgetMs: settings.groupTimeBudgetMs,
    groupMaxMs: settings.groupMaxMs,
    resume: args.resume,
    allowConfigChange: args.allowConfigChange === true,
    includeTests: settings.includeTests,
    trackedOnly: settings.trackedOnly,
    dryRun: args.dryRun,
    ...(args.pathPrefix !== undefined ? { pathPrefix: args.pathPrefix } : {}),
    ...(args.files !== undefined ? { files: args.files } : {}),
    ...(includeRegexes.length > 0 ? { includeRegexes } : {}),
    ...(excludeRegexes.length > 0 ? { excludeRegexes } : {}),
    ...(args.ruleSkillZips !== undefined ? { ruleSkillZips: args.ruleSkillZips } : {}),
    ...(args.ruleSkillDirs !== undefined ? { ruleSkillDirs: args.ruleSkillDirs } : {}),
    ...(args.skillDirs !== undefined ? { skillDirs: args.skillDirs } : {}),
    ...(args.strictRuleSkill === true ? { strictRuleSkill: true } : {}),
    ...(onProgress !== undefined ? { onProgress } : {}),
  } as const;

  if (args.dryRun) {
    return runRepoSpike(common, { now: () => new Date() });
  }

  if (config === undefined) {
    throw new Error("repo-review: missing user config (run `review-pi config init` or pass --config)");
  }
  const endpoint = resolveReviewerEndpoint(config);
  const rawModel = config.model.default.trim();
  const modelId =
    rawModel.length > 0
      ? modelIdForGateway(rawModel, config.reviewer.stripModelPrefix)
      : undefined;

  const sessionCollector = new UnifiedSessionCollector({
    runsDir: runDirPath(outDir),
    meta: {
      kind: SESSION_RECORD_KIND,
      schemaVersion: SESSION_RECORD_SCHEMA_VERSION,
      generatedBy: {
        name: "review-pi",
        version: REVIEW_PI_VERSION,
        node: process.version,
      },
      taskId: args.taskId,
      caseId: args.taskId,
      source: "repo-scan",
      command: "repo-review",
      repo: { path: common.repoPath, cwd: process.cwd() },
      model: { id: modelId, baseUrl: endpoint.baseUrl },
      config: { path: config.path, digest: config.digest },
      startedAt: Date.now(),
    },
  });
  setSessionRecordSink(sessionCollector);
  let repoSessionStatus: "succeeded" | "failed" | "skipped" = "failed";
  let repoSessionError: unknown;
  // MCP 业务上报（ADR-0117）：与 PR 共用 `mcp.report.server`；建连失败只降级，
  // 不影响检视。事件通道（`mcp.report.tool`）不接——全仓只调四个业务 tool。
  const reportConfig = resolveReportConfig(config);
  const repoTaskId = args.taskId;
  const taskToolsConfigured = reportConfig !== null && reportConfig.task;
  // 业务 tool 调用留痕（ADR-0134）：与 PR 同形，落到 `<out>/runs/mcp.json`。
  const mcpCallLog = new McpCallLog();
  let reporter: McpReporter | null = null;
  if (reportConfig !== null) {
    try {
      reporter = await createMcpReporter({
        config: reportConfig,
        clientVersion: REVIEW_PI_VERSION,
        onTaskCall: (trace) => {
          mcpCallLog.record(trace);
          sessionEmit(
            "mcp.call",
            { tool: trace.tool, arguments: trace.arguments },
            { site: "mcp", ts: trace.startedAt },
          );
          sessionEmit(
            "mcp.result",
            {
              tool: trace.tool,
              ok: trace.ok,
              ...(trace.reason !== undefined ? { reason: trace.reason } : {}),
              ...(trace.responseText !== undefined ? { responseText: trace.responseText } : {}),
              durationMs: trace.durationMs,
            },
            { site: "mcp", ts: trace.startedAt + trace.durationMs },
          );
        },
      });
    } catch (error) {
      log(`review-pi: MCP 上报不可用（${describeReportFailure(error)}），继续检视`);
    }
  }
  if (reporter !== null && reporter.handshake === "stateless") {
    log(
      "review-pi: MCP 服务端未接受 initialize，已改为无状态直调（与 Postman 单发同形），继续检视",
    );
  }

  const taskToolsOn = reporter !== null && taskToolsConfigured;
  // 任务级 submit 采集（ADR-0152）：与 MCP 开关独立——关闭时仍记「本应上报」
  // 的集合（transport: none），让测评视图稳定存在。
  const submitCollector = new SubmitCollector({
    mode: "repo",
    taskId: repoTaskId,
    transport: taskToolsOn ? { kind: "mcp", enabled: true } : { kind: "none" },
    filters: {
      confidenceMin: config.limits.confidence.min,
      severityMin: config.limits.severity.min,
      genericReview: true,
    },
  });
  let repoRunId: string | undefined;
  /** 本次进程检视过的组的 genericReview 抑制键（任务级 eval 与 PR 同口径） */
  const suppressedMergeKeys = new Set<string>();
  /** Skill 归属：submit / eval 的 tip 可选键（ADR-0144） */
  const evalSkillByMergeKey = new Map<string, SkillAttribution>();
  let lifecycle: FullRepoLifecycle | undefined;
  /** 按批次串行上报 currentTips（组可能并发完成；MCP 调用保持单链） */
  let batchReportChain: Promise<void> = Promise.resolve();
  // 历史意见失效检查（R-21）：只在 MCP task 上报可用时启用——判定结果的唯一
  // 消费者是 currentTips 上报（按批 + 收尾补发），没有目的地不烧裁决 token。建连层判定：
  // reporter null（未配置 / 建连失败）→ 跳过；无状态降级不算无效。
  let invalidation: HistoryInvalidationRunner | undefined;
  if (taskToolsOn && reporter !== null) {
    lifecycle = createFullRepoLifecycle({
      tasks: reporter.fullRepo,
      taskId: repoTaskId,
      settleMs: resolveTaskToolSettleMs(process.env),
      now: () => Date.now(),
      sleep: (ms) => delay(ms),
      log,
    });
    invalidation = await prepareHistoryInvalidation({
      config,
      repoPath: common.repoPath,
      outDir,
      modelId,
      baseUrl: endpoint.baseUrl,
      apiKey: endpoint.apiKey,
      log,
    });
    const started = await lifecycle.start();
    if (!started.ok) {
      log(`review-pi: MCP fullRepoStartTask 失败（${started.reason}），继续检视`);
    }
  } else {
    await noteSkippedInvalidation(common.repoPath, log);
  }
  const repoLifecycle = lifecycle;
  const runner = invalidation;
  const onGroupReviewed = async (batch: RepoReviewedBatch): Promise<void> => {
    repoRunId ??= batch.runId;
    for (const key of batch.suppressedMergeKeys ?? []) {
      suppressedMergeKeys.add(key);
    }
    for (const [key, attribution] of batch.skillByMergeKey ?? []) {
      if (!evalSkillByMergeKey.has(key)) {
        evalSkillByMergeKey.set(key, attribution);
      }
    }
    // 先上报（平台可见优先），再随组入队判定：矩阵同步定案、LLM 候选进
    // 队列异步跑（不阻塞该 worker 取下一组）。
    await reportFullRepoBatch({
      taskId: repoTaskId,
      repoPath: common.repoPath,
      batch,
      lifecycle: repoLifecycle ?? null,
      group: {
        slug: groupSlug(batch.index, batch.key),
        ...(batch.attempt !== undefined ? { attempt: batch.attempt } : {}),
      },
      confidenceMin: config.limits.confidence.min,
      severityMin: config.limits.severity.min,
      submit: submitCollector,
      log,
    });
    if (runner !== undefined && repoLifecycle !== undefined) {
      const handle = runner.enqueueBatch(batch);
      // 本批裁决跑完后上报本批新增失效；串行链保证 MCP currentTips 不并发。
      batchReportChain = batchReportChain
        .then(async () => {
          const tips = await handle.done;
          if (tips.length === 0) {
            return;
          }
          const reported = await repoLifecycle.reportCurrentTips({
            invalidatedTips: tips,
          });
          if (reported.ok) {
            handle.markReported(tips);
          } else {
            log(
              `review-pi: MCP fullRepoFilerCurrentTips（批次 ${String(batch.index)}）失败` +
                `（${reported.reason}），收尾补发\n`,
            );
          }
        })
        .catch((error: unknown) => {
          const message = error instanceof Error ? error.message : String(error);
          log(`review-pi: 历史意见批次上报异常（${message}），收尾补发\n`);
        });
    }
  };

  let invalidatedTips: readonly InvalidatedTip[] = [];
  try {
    const exitCode = await runRepoSpike(common, {
      apiKey: endpoint.apiKey,
      baseUrl: endpoint.baseUrl,
      ...(modelId !== undefined ? { modelId } : {}),
      fetch: globalThis.fetch,
      now: () => new Date(),
      languageRules: config.limits.languageRules,
      genericReview: config.limits.genericReview,
      toolBudget: config.limits.toolBudget,
      // ST-01：会话亲和按用户配置（repo 维默认开）
      sessionAffinity: config.limits.sessionAffinity,
      sessionArtifacts: config.limits.sessionArtifacts,
      repoScanTimeouts: settings.timeouts,
      repoScanRetry: settings.retry,
      repoScanRetrievalMaxReadChars: settings.retrievalMaxReadChars,
      onGroupReviewed,
    });
    repoSessionStatus = "succeeded";
    // 任务级意见文件（ADR-0152）：
    // - submit = 本次实际逐文件投递结果；
    // - eval = 本地过滤口径（genericReview + 置信度 + 严重级），code 不可读
    //   仍保留（`code: ""`）。写失败只留一行，不改变组结果与退出码。
    try {
      const result = await readRepoReviewResult(outDir);
      const submitDoc = remapSubmitFindingIds(
        submitCollector.build({
          runId: repoRunId ?? "",
          generatedAt: new Date(),
        }),
        result.findings,
      );
      // 任务级 findings 用 `repo-review-result.json` 的合并 id；只排除本次
      // 已知的 genericReview 抑制项（续跑组没有抑制键，保持原样）。
      const evalFindings = result.findings.filter(
        (finding) => !suppressedMergeKeys.has(findingMergeKey(finding)),
      );
      const codeByFinding = await readCodeLines(common.repoPath, evalFindings);
      const evalDoc = assembleUnifiedTips({
        mergedFindings: evalFindings,
        semanticByMergeKey: new Map(),
        codeByFinding,
        minConfidence: config.limits.confidence.min,
        minSeverity: config.limits.severity.min,
        skillByMergeKey: evalSkillByMergeKey,
      }).tips;
      await writeOpinionFiles(runDirPath(outDir), submitDoc, evalDoc);
    } catch (error) {
      log(
        `review-pi: 意见文件写入失败（${describeReportFailure(error)}），不影响检视结果`,
      );
    }
    // opencode-trace（ADR-0074 / ADR-0152）：与 MR 同形，落在任务级
    // `<out>/runs/opencode-trace/`；源路径来自任务级 `run.json.groups[]`。
    if (config.limits.sessionArtifacts.opencodeTrace) {
      try {
        const artifacts = await readTaskTraceArtifacts(outDir);
        if (artifacts.length > 0) {
          await writeRunTrace(runDirPath(outDir), artifacts);
        }
      } catch (error) {
        log(
          `review-pi: opencode-trace 写入失败（${describeReportFailure(error)}），不影响检视结果`,
        );
      }
    }
    if (invalidation !== undefined) {
      // 先让每批的 currentTips 落定，再收尾汇总：已上报的批次不再补发，
      // 失败批次与 end-sweep（文件已删除 / 续跑补判）由收尾统一兜底。
      await batchReportChain;
      // 判定结果映射成 InvalidatedTip（repo-spike 层不知道 MCP，CLI 单点映射）；
      // 摘要写进 repo-review-result.json（读改写原子覆盖）。
      const outcome = await invalidation.finalize(await readRepoReviewResult(outDir));
      invalidatedTips = outcome.report.map((item) => ({
        tipsId: item.tipsId,
        reason: item.reason,
      }));
      await writeHistoryTipsSummary(outDir, outcome.summary, log);
    }
    return exitCode;
  } finally {
    await batchReportChain;
    if (lifecycle !== undefined) {
      if (invalidatedTips.length > 0) {
        const tips = await lifecycle.reportCurrentTips({ invalidatedTips });
        if (!tips.ok) {
          log(`review-pi: MCP fullRepoFilerCurrentTips 失败（${tips.reason}），继续收尾`);
        }
      }
      const done = await lifecycle.finish();
      if (!done.ok) {
        log(`review-pi: MCP fullRepoEndTask 失败（${done.reason}）`);
      }
    }
    // 业务调用留痕（ADR-0134）：终态调用之后写，四个工具的结果都在内存里。
    if (taskToolsOn && mcpCallLog.size > 0) {
      try {
        await writeMcpCallLog(runDirPath(outDir), mcpCallLog.document(repoTaskId));
      } catch (error) {
        log(
          `review-pi: mcp.json 写入失败（${describeReportFailure(error)}），不影响检视结果`,
        );
      }
    }
    await reporter?.close().catch(() => undefined);
    try {
      if (!sessionCollector.hasRunId()) {
        sessionAttachRunId(repoRunId ?? sessionRunIdFromDate(new Date()));
      }
      const snapshot = await readJsonFile(path.join(outDir, "repo-review-result.json"));
      sessionCollector.finalize({
        status: repoSessionStatus,
        ...(repoSessionError !== undefined ? { error: repoSessionError } : {}),
        snapshot: snapshot ?? {},
        finishedAt: Date.now(),
      });
    } catch (error) {
      log(
        `review-pi: 统一检视会话收尾失败（${error instanceof Error ? error.message : String(error)}），继续`,
      );
    } finally {
      setSessionRecordSink(null);
    }
  }
}

async function readJsonFile(pathValue: string): Promise<unknown | undefined> {
  try {
    return JSON.parse(await readFile(pathValue, "utf8")) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * MCP 未启用时的留痕：历史文件存在才打一行（不存在 = 功能静默关闭，零噪声）。
 * 判定结果的唯一消费者是 currentTips 上报——没有目的地不烧裁决 token。
 */
async function noteSkippedInvalidation(
  repoPath: string,
  log: (line: string) => void,
): Promise<void> {
  try {
    await stat(path.join(repoPath, ".aireview", "history_review_tips.json"));
    log("review-pi: MCP 未启用，跳过历史意见失效检查\n");
  } catch {
    // 文件不存在：功能静默关闭
  }
}

/** 历史意见失效检查装配：文件在 + 条目非空才建 runner；坏文件一行留痕 */
async function prepareHistoryInvalidation(input: {
  readonly config: ResolvedConfig;
  readonly repoPath: string;
  readonly outDir: string;
  readonly modelId: string | undefined;
  readonly baseUrl: string;
  readonly apiKey: string | null;
  readonly log: (line: string) => void;
}): Promise<HistoryInvalidationRunner | undefined> {
  const limits = input.config.limits.repoScan.historyTips;
  const load = await loadHistoryTips({ repoPath: input.repoPath, limits, log: input.log });
  if (load === null || load.entries.length === 0) {
    return undefined;
  }
  if (input.apiKey === null || input.modelId === undefined) {
    input.log("review-pi: 历史意见失效检查跳过（模型端点不可用）\n");
    return undefined;
  }
  const historyThinking = thinkingExtrasFor(
    "history-verdict",
    input.modelId,
    input.config.limits.thinking,
  );
  return createHistoryInvalidationRunner({
    repoPath: input.repoPath,
    outDir: input.outDir,
    limits,
    load,
    genericReview: input.config.limits.genericReview,
    llm: {
      baseUrl: input.baseUrl,
      apiKey: input.apiKey,
      modelId: input.modelId,
      timeoutMs: input.config.limits.repoScan.timeouts.oneShotMs,
      retry: retryPolicyFor(input.config.limits.retry, "oneShot"),
      fetch: globalThis.fetch,
      ...(historyThinking !== undefined ? { wireExtras: historyThinking } : {}),
    },
    log: input.log,
  });
}

/** 读任务级 `run.json.groups[]` → trace 需要的转录 / 审计绝对路径对 */
async function readTaskTraceArtifacts(
  outDir: string,
): Promise<readonly { readonly transcriptPath: string; readonly auditPath: string }[]> {
  const runsDir = runDirPath(outDir);
  const raw = await readFile(path.join(runsDir, "run.json"), "utf8");
  const record = JSON.parse(raw) as { groups?: unknown };
  if (!Array.isArray(record.groups)) {
    return [];
  }
  const auditRoot = path.join(outDir, "audit");
  return record.groups.flatMap((group) => {
    if (typeof group !== "object" || group === null) {
      return [];
    }
    const entry = group as Record<string, unknown>;
    const transcriptFile = entry["transcriptFile"];
    const auditFile = entry["auditFile"];
    if (typeof transcriptFile !== "string" || typeof auditFile !== "string") {
      return [];
    }
    return [
      {
        transcriptPath: path.resolve(runsDir, transcriptFile),
        auditPath: path.resolve(auditRoot, auditFile),
      },
    ];
  });
}

/** 读 run 层写好的 repo-review-result.json（收尾 sweep 的覆盖门 + findings） */
async function readRepoReviewResult(outDir: string): Promise<{
  readonly coverage: { readonly files: readonly { path: string; state: string }[] };
  readonly findings: readonly Finding[];
}> {
  try {
    const raw = await readFile(path.join(outDir, "repo-review-result.json"), "utf8");
    const parsed = JSON.parse(raw) as {
      coverage?: { files?: { path?: unknown; state?: unknown }[] };
      findings?: unknown;
    };
    const files = Array.isArray(parsed.coverage?.files)
      ? parsed.coverage.files.flatMap((file) =>
          typeof file?.path === "string" && typeof file?.state === "string"
            ? [{ path: file.path, state: file.state }]
            : [],
        )
      : [];
    const findings = Array.isArray(parsed.findings) ? (parsed.findings as readonly Finding[]) : [];
    return { coverage: { files }, findings };
  } catch {
    // 结果文件缺失 / 损坏：覆盖门全闭（保守保留），不阻断收尾
    return { coverage: { files: [] }, findings: [] };
  }
}

/** 把失效检查摘要写进 repo-review-result.json（读改写 + 原子覆盖） */
async function writeHistoryTipsSummary(
  outDir: string,
  summary: InvalidationSummary,
  log: (line: string) => void,
): Promise<void> {
  const target = path.join(outDir, "repo-review-result.json");
  try {
    const raw = await readFile(target, "utf8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    parsed.historyTips = summary;
    const dir = path.dirname(target);
    const tmp = path.join(dir, `.repo-review-result.${process.pid}.${Date.now()}.tmp`);
    await writeFile(tmp, `${JSON.stringify(parsed, null, 2)}\n`, "utf8");
    try {
      await rename(tmp, target);
    } catch {
      await rm(target, { force: true });
      await rename(tmp, target);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log(`review-pi: 历史意见摘要写入 repo-review-result.json 失败（${message}）\n`);
  }
}
