/**
 * #7 review-pi CLI wrapper 主缝（进程内）：子命令分发 + 参数透传 + 结果
 * 呈现 only。本文件是胶水：解析（args.ts，已测）→ **配置装载一次**
 * （shared/config，已测；JSONC 用户级配置文件，ADR-0025）→ 命令执行 →
 * stdout/stderr 呈现 → 退出码。检视行为本体全部留在内核
 * （runReview / P1b 双探针）。
 *
 * 命令面：
 * - review：配置 fail fast（缺 reviewer.apiKey / 坏文件）→ 单形态检视
 *   （流程 / 规则 Skill；无 skill 照跑并在 stderr 提示）→ 审计/记录落盘（--out）→
 *   stdout 单 JSON 文档（render.ts，已测；恒英文，不做任何呈现翻译——ADR-0065）；
 * - smoke：双探针（网关健康 + 模型可达，gateway-probe.ts 已测）→ stdout
 *   人话报告；
 * - config：`init` 写缺省 JSONC / `show` 脱敏打印生效值（config-command.ts）。
 * - version：产品版本单行（`--json` 含 Node 与内核四包实际版本，ADR-0079；
 *   不加载配置）。
 *
 * 退出码契约（票面三态）：成功（含诚实截断——防御性失败不是运行失败）0 /
 * 其余中止或错误 1；截断信号由 stdout JSON 的 truncated=true 携带。
 * smoke 按诊断结论给码（通过 0 / 任何失败诊断 1）。退出一律走 exitGracefully
 * （exitCode + 自然排干）：
 * 立即 process.exit 在 Windows 上与 undici/AbortSignal 句柄清理竞态，
 * 退出码被吞成 0xC0000409。
 *
 * stdout 纪律：review 的 stdout 契约是单个 JSON 文档——配置诊断与一切
 * 告警走 stderr。配置（含秘密）只在启动时读一次进内存，请求期不重读、
 * 不回写 `process.env`；env 层（REVIEWER_* / DEEPSEEK_* / REVIEW_PI_*）
 * 已彻底关闭，key 绝不回显。
 *
 * 进程调用形态：review-pi review --repo <path>
 *   (--mr-diff <diff-file> | --mr-json <files-json>) --taskId <id>
 *   [--issue <text>] [--tasks-dir <dir>] [--model <id>（已废弃，忽略）] [--config <path>]
 *   [--rule-skill-zip <path>[,<path>…]]... [--rule-skill <dir>[,<dir>…]]...
 *   [--skill <dir>[,<dir>…]]...
 *   [--strict-rule-skill]
 *   [--no-progress]
 *   review-pi smoke [--model <id>] [--config <path>]
 *   review-pi config <init|show> [--config <path>] [--force] [--from-env <file>] [--json]
 *   review-pi version [--json]
 */

import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

import { calculateCost } from "@earendil-works/pi-ai";

import type { Finding } from "../contracts/finding.js";
import type { RunProgressSink } from "../contracts/progress.js";
import type { SkillAttribution } from "../contracts/run.js";
import { auditDirPath, runDirPath } from "../run/run-record.js";
import { LifecycleCollector } from "../export/lifecycle.js";
import {
  createRequestTimelineWriter,
  setRequestTimelineSink,
} from "../observability/request-timeline.js";
import {
  SESSION_RECORD_KIND,
  SESSION_RECORD_SCHEMA_VERSION,
  UnifiedSessionCollector,
  sessionAttachRunId,
  sessionEmit,
  sessionEndSpan,
  sessionRunIdFromDate,
  sessionStartSpan,
  setSessionRecordSink,
} from "../observability/session-record.js";
import { buildMrRunStats, writeRunStatsFile, type RunStats } from "../observability/run-stats.js";
import {
  createMcpReporter,
  resolveReportConfig,
  type McpReporter,
} from "../mcp/index.js";
import {
  createTaskLifecycle,
  resolveTaskToolSettleMs,
} from "../mcp/task-lifecycle.js";
import { formatSmokeDiagnostics, runSmokeProbes } from "../provider/gateway-probe.js";
import { reviewModelOf } from "../provider/pi-client.js";
import { resolveReviewerEndpoint } from "../provider/reviewer-endpoint.js";
import { thinkingExtrasFor } from "../provider/thinking-extras.js";
import { llmUsageToPiUsage } from "../provider/usage-map.js";
import { measureDiffScale } from "../run/mr-boundary-guard.js";
import { listChangedFilePaths } from "../run/mr-input.js";
import { runReviewOutcome, type ReviewRunOutcome, type ReviewRunResult } from "../run/review-run.js";
import { runExportCommand } from "./export-command.js";
import { runCleanCommand } from "./clean-command.js";
import { runRepoSpikeCommand } from "./repo-spike-command.js";
import {
  ConfigError,
  configSnapshot,
  homeDirectory,
  loadConfig,
  modelIdForGateway,
  type ResolvedConfig,
} from "../shared/config.js";
import { writeThinkingEffortMapping, writeThinkingOffMapping } from "../shared/config-write.js";
import { retryPolicyFor } from "../shared/llm-retry.js";
import { setOneShotLifecycleSink } from "../provider/one-shot-llm.js";
import { reviewRuntimeOf } from "../shared/review-runtime.js";
import { resolveTasksRoot, taskDirPath } from "../shared/tasks-dir.js";
import { REVIEW_PI_VERSION } from "../shared/version.js";
import { mrJsonToUnifiedDiff } from "../analysis/mr-json.js";
import {
  parseCliArgs,
  USAGE_TEXT,
  type RepoSpikeCliArgs,
  type ReviewCliArgs,
  type SmokeCliArgs,
} from "./args.js";
import { formatReviewArgs } from "./args-echo.js";
import { runConfigCommand } from "./config-command.js";
import { runVersionCommand } from "./version-command.js";
import { McpCallLog } from "./mcp-call-log.js";
import { openRunLog, type RunLog } from "./run-log.js";
import type { SemanticTipEntry } from "./report-payload.js";
import { reportShardFindings } from "./shard-report.js";
import { SubmitCollector } from "./submit-document.js";
import { buildReviewSummary } from "./review-summary.js";
import {
  deliverReviewRun,
  deliverSkip,
  finalizeDelivery,
  type DeliveryClock,
  type DeliveryEventsPort,
  type DeliveryOneShotPort,
} from "./delivery.js";
import { describeReportFailure } from "./report-failure.js";
import {
  createProgressRenderer,
  stageBreakdownLines,
  taskUsageLines,
  type ProgressRenderer,
  type TaskUsagePurposeLine,
} from "./progress-render.js";
import { buildStageBreakdown, type StageClock } from "./stage-clock.js";
import {
  createUsageLedger,
  createUsageScope,
  partitionUsage,
  type UsageLedger,
  type UsageSource,
} from "../observability/usage-ledger.js";

/**
 * 本次运行的运行日志（stderr 镜像 + 未捕获异常堆栈）。
 * review / repo-review / repo-spike 会打开；config / smoke / export 与
 * 打开失败的路径恒为 null。
 */
let activeRunLog: RunLog | null = null;

// 进程退出前恢复 stderr 并关闭日志 fd（写入本就是同步的，这里只做资源回收）。
process.once("exit", () => {
  activeRunLog?.close();
});

/** 执行一次 review 命令；返回进程退出码（完成 0——截断同为 0；错误经异常上抛 → 1） */
async function runReviewCommand(args: ReviewCliArgs, config: ResolvedConfig): Promise<number> {
  const stageClock: StageClock = {
    // 含 Node 冷启动：uptime 从进程创建算起，比「进入本函数」更接近用户感知的墙钟。
    commandStartedAt: Date.now() - Math.round(process.uptime() * 1000),
    reportMs: 0,
    tipsMs: 0,
    summaryMs: 0,
    settleMs: 0,
    phaseSpans: [],
    skillSpans: [],
    skillStartedAt: undefined,
  };
  // 整任务 LLM 账本（ADR-0066）：Agent / Skill / 一次性调用 / 覆盖补漏全部
  // 由 runReview 内统一写入 UsageLedger；收尾只做只读投影。
  // B-01：main 先建账本并传给 runReview——异常退出时也能拿到已发生的用量。
  const runUsageLedger = createUsageLedger();
  let taskUsageLedger: UsageLedger | undefined = runUsageLedger;
  // B-01：异常路径也要能写统计；成功路径由 statsSource 覆盖。
  let statsReviewed: ReviewRunResult | undefined;
  let statsFailure = false;
  // B-01：收尾统计快照。在 try 内落引用，finally 里等沉降结算后再写文件。
  let statsSource:
    | { readonly kind: "skipped"; readonly skipReason: string }
    | { readonly kind: "reviewed"; readonly reviewed: ReviewRunResult; readonly status: "ok" | "partial" }
    | undefined;
  // 缺值的规则包旗标（B 档：按未传处理，但不静默）：先喊一声再往下走，保证即使
  // 后面因别的错误早退，用户也能看到「规则包根本没装载」这个原因。
  for (const flag of args.emptyRuleSkillFlags ?? []) {
    process.stderr.write(`review-pi: ${flag} 缺少值，已忽略（本轮不装载该包）\n`);
  }
  // 范围正则空值（ADR-0078）：语义是「本次清空该维度」，必须可见（零静默）。
  for (const flag of args.emptyPathFilterFlags ?? []) {
    process.stderr.write(
      `review-pi: ${flag} 传入空值，已清空该维度（本次不按该维度筛选，配置默认不再生效）\n`,
    );
  }
  // 非法范围正则（ADR-0078 后续修订）：只忽略该条，不中断检视；必须可见。
  for (const item of args.ignoredPathFilterPatterns ?? []) {
    process.stderr.write(
      `review-pi: ${item.flag} ${JSON.stringify(item.pattern)} 不是合法正则，已忽略（${item.reason}）\n`,
    );
  }
  // 落盘根（ADR-0033 / ADR-0137）：`--tasks-dir` > 配置 tasksDir > 缺省根
  // （POSIX 且 /opt 可写时 /opt/review-pi/tasks，否则 ~/.PiAgent/tasks）+ 任务 id；
  // 其下仍是 runs/ + audit/ + .cache/（ADR-0032 的目录内形态不变）。
  const tasksRoot = resolveTasksRoot({
    ...(args.tasksDir !== undefined ? { tasksDir: args.tasksDir } : {}),
    configTasksDir: config.tasksDir,
  });
  const runsRoot = taskDirPath(tasksRoot, args.taskId);
  // 运行日志（与 session 转录同目录）：stderr 全量镜像 + 未捕获异常堆栈，
  // 生产环境拿不到 stderr 时仍可事后排障。旁路：打不开只警告，检视照跑。
  try {
    activeRunLog = openRunLog(runDirPath(runsRoot), { taskId: args.taskId });
  } catch (error) {
    process.stderr.write(
      `review-pi: 运行日志打开失败（${describeReportFailure(error)}），继续检视\n`,
    );
  }
  // 配置前置先检（fail fast 早于文件系统触碰；key 缺失抛人话错误）
  const endpoint = resolveReviewerEndpoint(config);
  // 检视模型单源（ADR-0093 阶段 1）：只取配置文件 model.default；显式性先检，
  // 再算网关 wire 字段（stripModelPrefix 剥前缀）。`--model` 的值不参与。
  requireExplicitModelDefault(config);
  const modelId = modelIdForGateway(config.model.default, config.reviewer.stripModelPrefix);
  // `--model` 已废弃：传了就必须可见（零静默）。值不生效，但原始值与生效值同屏。
  if (args.ignoredModel !== undefined) {
    const passed =
      args.ignoredModel.raw !== undefined ? JSON.stringify(args.ignoredModel.raw) : "未带值";
    process.stderr.write(
      `review-pi: --model 已废弃并忽略（传入 ${passed}；生效模型取配置文件 model.default "${modelId}"）\n`,
    );
  }

  const repoPath = resolve(args.repo);
  if (!(await stat(repoPath)).isDirectory()) {
    throw new Error(`--repo is not a directory: ${repoPath}`);
  }
  const mrPath = resolve(args.mr);
  const sessionConfigSnap = configSnapshot(config, { home: homeDirectory() });
  const sessionCollector = new UnifiedSessionCollector({
    runsDir: runDirPath(runsRoot),
    meta: {
      kind: SESSION_RECORD_KIND,
      schemaVersion: SESSION_RECORD_SCHEMA_VERSION,
      generatedBy: {
        name: "review-pi",
        version: REVIEW_PI_VERSION,
        node: process.version,
        os: process.platform,
      },
      taskId: args.taskId,
      caseId: args.caseId,
      source: "mr",
      command: "review",
      repo: { path: repoPath, cwd: process.cwd() },
      model: { id: modelId, baseUrl: endpoint.baseUrl },
      config: sessionConfigSnap as unknown as Record<string, unknown>,
      startedAt: stageClock.commandStartedAt,
    },
  });
  setSessionRecordSink(sessionCollector);
  let sessionStatus: "succeeded" | "failed" | "skipped" | "aborted" = "failed";
  let sessionError: unknown;

  // 传入参数回显（stderr，ADR-0043）：开跑前先报一遍本次生效参数——相对路径已按
  // cwd 解析，缺省值（model / config / tasks 根 / progress）已落成生效值并标注来源。
  // 打印点必须早于进度投影，否则事件行会把这一块打散；stdout 是单 JSON 文档契约，
  // 故这一路只走 stderr；只碰参数面，不含 apiKey / baseUrl 等秘密。
  process.stderr.write(
    `${formatReviewArgs(args, {
      repoPath,
      mrPath,
      taskId: args.taskId,
      tasksRoot,
      tasksDirSource:
        args.tasksDir !== undefined
          ? "flag"
          : config.tasksDir !== null
            ? "config"
            : "default",
      configPath: config.path,
      modelId,
      ...(args.ignoredModel !== undefined ? { ignoredModel: args.ignoredModel } : {}),
      configFromFlag: args.configPath !== undefined,
      progressOn: args.progress ?? true,
    })}\n`,
  );

  // MCP 上报（ADR-0037 事件面 + ADR-0045 业务面）：建连点在**读 diff 之前**
  // （ADR-0045 决策 2：`startTask` 的价值就是「远端先知道任务存在」，预检失败
  // 也要有始有终）。配置非法 = 装载期已 fail fast；建连 / 握手失败 = 降级
  // （不建 sink，照常检视）。上报是旁路：任何失败都不改变退出码，也不进审计。
  // 业务 tool 调用留痕（mcp.json）：四个业务调用的输入 / 输出 / 时间，与
  // `session-<ts>.json` 转录同目录（`<tasks 根>/<taskId>/runs/`）。旁路：
  // 写盘失败只落 stderr，不改退出码。
  const mcpCallLog = new McpCallLog();
  // 会话生命周期留痕（ADR-0073）：进程级按发生顺序收集 one-shot + MCP 四工具
  const lifecycleCollector = new LifecycleCollector();
  const reportConfig = resolveReportConfig(config);
  let reporter: McpReporter | null = null;
  if (reportConfig !== null) {
    try {
      reporter = await createMcpReporter({
        config: reportConfig,
        clientVersion: REVIEW_PI_VERSION,
        onTaskCall: (trace) => {
          mcpCallLog.record(trace);
          lifecycleCollector.recordTask(trace);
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
      process.stderr.write(
        `review-pi: MCP 上报不可用（${describeReportFailure(error)}），继续检视\n`,
      );
    }
  }
  const activeReporter = reporter;
  if (activeReporter !== null && activeReporter.handshake === "stateless") {
    process.stderr.write(
      `review-pi: MCP 服务端未接受 initialize，已改为无状态直调（与 Postman 单发同形），继续检视\n`,
    );
  }
  // 业务 tool（ADR-0045；重试口径见 ADR-0050）：旁路（失败只落 stderr 一行，
  // 不改退出码）。
  const taskToolsOn = activeReporter !== null && reportConfig !== null && reportConfig.task;
  // 业务 tool 之间的固定沉降间隔（ADR-0053）：临时措施，不是顺序契约。
  // 仅进程测试用专用 env 压缩为 0（见 docs/待优化维护清单.md）。
  const taskToolSettleMs = resolveTaskToolSettleMs(process.env);
  // 业务 tool 的生命周期 facade（ADR-0086）：start/result/summary/finish 的顺序
  // 与两段沉降都在这里，调用方只决定内容。
  const taskLifecycle =
    taskToolsOn && activeReporter !== null
      ? createTaskLifecycle({
          task: activeReporter.task,
          taskId: args.taskId,
          settleMs: taskToolSettleMs,
          now: () => Date.now(),
          sleep: (ms) => delay(ms),
          log: (line) => process.stderr.write(line),
        })
      : undefined;
  if (taskLifecycle !== undefined) {
    const outcome = await taskLifecycle.start();
    if (!outcome.ok) {
      process.stderr.write(
        `review-pi: MCP startTask 失败（${outcome.reason}），继续检视\n`,
      );
    }
  }
  // 模型前置探测与单边降级（ADR-0080）在 ADR-0093 阶段 1 失效：`--model` 的值
  // 不再参与，整次 run 只有一个来源（配置文件 model.default），故这里一次探测
  // 都不发、审计也不再出现 modelFallback 键。`reviewer.modelFallback` 键保留到
  // 阶段 2，装载期给废弃告警（见 config.ts）。
  // 片级上报编排（ADR-0045）：每片 findings 定型 → 报文调用 → 逐文件 mrReviewResult。
  // 运行时档（ADR-0045）：`model.presentation` 优先 + oneShotMs；重试次数
  // 来自 limits.retry 的 oneShot 路径（ADR-0051）。业务关闭时这一档也用于
  // 收尾的 tips 语义生成（ADR-0065）。
  const reportModelId = gatewayPresentationModelId(config, modelId);
  const reportThinking = thinkingExtrasFor("summary", reportModelId, config.limits.thinking);
  const reportRuntime = {
    apiKey: endpoint.apiKey,
    baseUrl: endpoint.baseUrl,
    modelId: reportModelId,
    timeoutMs: config.limits.timeouts.oneShotMs,
    retry: retryPolicyFor(config.limits.retry, "oneShot"),
    ...(reportThinking !== undefined ? { wireExtras: reportThinking } : {}),
  };
  // 事件通道的 flush/close 与业务生命周期分开（业务关闭时仍要跑）。
  const deliveryEvents: DeliveryEventsPort | undefined =
    activeReporter === null
      ? undefined
      : {
          flush: (timeoutMs) => activeReporter.flush(timeoutMs),
          close: () => activeReporter.close(),
        };
  const deliveryOneShot: DeliveryOneShotPort = {
    generateSummary: (input) => buildReviewSummary({ ...input, runtime: reportRuntime }),
  };
  const deliveryClock: DeliveryClock = {
    now: () => Date.now(),
    sleep: (ms) => delay(ms),
  };
  const reportedFiles: string[] = [];
  // 已成功上报的 finding（键 = 合并键；ADR-0057）：只有 `mrReviewResult` 调用
  // 成功、且该条 tip 真的进入报文，才登记。收尾总结据此裁剪口径——平台没收到
  // 的意见不进总结（否则总结与平台明细对不上账）。
  const submittedFindingKeys = new Set<string>();
  // 语义登记的并集（ADR-0045 统一 tips）：键 = 合并键；片间首见优先。
  // 聚合重编号（F001…）后 source/ruleId 无法从 merged finding 重推，必须在片级捕获。
  const semanticByMergeKey = new Map<string, SemanticTipEntry>();
  // 未覆盖原因（ADR-0045 诊断增强）：键 = 合并键；只用于 stderr 逐条留痕，
  // 不改变 tips 形态与退出码。片级 / 逐条失败在 `reportShardFindings` 写入。
  const uncoveredReasonByMergeKey = new Map<string, string>();
  // 业务 task reporter（`mcp.report.task=false` 时即使事件通道已连也不调业务 tool）。
  const taskReporter = taskToolsOn ? activeReporter : null;
  // 任务级 submit 采集（ADR-0152）：与 MCP 开关独立。MCP 关闭时仍走过滤 /
  // 组装，只把逐文件结果记成 `ok=false` / `reason=mcp-disabled`。
  const submitCollector = new SubmitCollector({
    mode: "mr",
    taskId: args.taskId,
    transport:
      taskReporter !== null
        ? { kind: "mcp", enabled: true }
        : { kind: "none" },
    filters: {
      confidenceMin: config.limits.confidence.min,
      severityMin: config.limits.severity.min,
      genericReview: true,
    },
  });
  const onShardFindings = async (
    label: { readonly index: number; readonly total: number },
    findings: readonly Finding[],
    files: readonly string[],
    skillByMergeKey: ReadonlyMap<string, SkillAttribution>,
  ) => {
    // 报文生成 + 逐文件上报都在这个回调里；单独计时，便于和审计拆账。
    const startedAt = Date.now();
    try {
      await reportShardFindings({
        label,
        findings,
        files,
        skillByMergeKey,
        taskId: args.taskId,
        repoPath,
        reporter: taskReporter,
        shard: label.index,
        submit: submitCollector,
        reportedFiles,
        submittedFindingKeys,
        semanticByMergeKey,
        uncoveredReasonByMergeKey,
        confidenceMin: config.limits.confidence.min,
        severityMin: config.limits.severity.min,
      });
    } finally {
      stageClock.reportMs += Date.now() - startedAt;
    }
  };

  // runReview 成功后回填，供 finally 收尾把生命周期步骤写进会话（ADR-0073）
  let lifecycleRun:
    | {
        readonly runId: string;
        readonly transcriptPaths: readonly string[];
        readonly artifacts: readonly {
          readonly transcriptPath: string;
          readonly auditPath: string;
        }[];
      }
    | undefined;
  // 收尾阶段（报文 / 总结）续写同一次 run 的顶层请求时间线（ADR-0076）
  let postPassTimeline: ReturnType<typeof createRequestTimelineWriter> | null = null;

  try {
    setOneShotLifecycleSink((event) => {
      lifecycleCollector.recordOneShot(event);
      const purpose = event.purpose ?? "one-shot";
      sessionEmit(
        "llm.request",
        {
          purpose,
          system: event.system,
          user: event.user,
          fullRequest: true,
        },
        { site: "one-shot", phase: purpose, ts: event.startedAt },
      );
      sessionEmit(
        "llm.response",
        {
          purpose,
          ...(event.response !== undefined ? { response: event.response } : {}),
          ...(event.error !== undefined ? { error: event.error } : {}),
          ...(event.usage !== undefined ? { usage: event.usage } : {}),
          durationMs: Math.max(0, Date.now() - event.startedAt),
        },
        { site: "one-shot", phase: purpose, ts: Date.now() },
      );
    });
    // 输入形态（ADR-0029）：JSON 在装载期补文件头转成统一 diff，之后与 --mr-diff 同一条路径
    const mrText = await readFile(mrPath, "utf8");
    const diff = args.mrFormat === "json" ? mrJsonToUnifiedDiff(mrText, "--mr-json") : mrText;
    // 变更文件全集（ADR-0068）：取**过滤前** diff——被预过滤剔除的文件也算变更过，
    // 收尾必须补一条空 tips 的 mrReviewResult（否则平台把「被过滤」读成「未检视」）。
    const changedFiles = listChangedFilePaths(diff);
    // 变更规模（收尾总结用）：hunk 数 / 变更行数 = 方法级统计的退化口径。
    // 与边界护栏共用同一解析器；不可度量的 diff 渲染成 "—"。
    const diffScale = measureDiffScale(diff);

    // 运行进度投影（ADR-0055，取代 ADR-0016 的 TTY 自动档）：缺省打印事件行；
    // `--no-progress` 显式静音（批跑收日志用）。静音时仍保留收尾摘要一行
    // （stderr，可 grep），不出现阶段/请求/工具事件行。
    const progress = startProgress(args, modelId);
    const progressToolSpans = new Map<string, string | undefined>();
    const progressSkillSpans = new Map<string, string | undefined>();
    const onProgress: RunProgressSink = (event) => {
      // 统一检视会话：把已有进度事件投影为事件/span（精确时间来自进度发射点）。
      const progressSessionId =
        sessionCollector.runId() !== undefined ? `session-${sessionCollector.runId()!}` : undefined;
      if (event.kind === "phase") {
        sessionEmit(
          "phase.start",
          { index: event.index, total: event.total },
          {
            sessionId: progressSessionId,
            round: event.round,
            phase: event.phase,
            ...(event.shard !== undefined ? { shard: event.shard.index } : {}),
          },
        );
      } else if (event.kind === "tool") {
        const key = `${event.shard?.index ?? 0}:${event.name}`;
        if (event.state === "start") {
          const spanId = sessionStartSpan(
            "tool",
            {
              sessionId: progressSessionId,
              ...(event.shard !== undefined ? { shard: event.shard.index } : {}),
            },
            { name: event.name },
          );
          progressToolSpans.set(key, spanId);
          sessionEmit(
            "tool.call",
            { name: event.name },
            {
              sessionId: progressSessionId,
              spanId,
              ...(event.shard !== undefined ? { shard: event.shard.index } : {}),
            },
          );
        } else {
          const spanId = progressToolSpans.get(key);
          progressToolSpans.delete(key);
          sessionEmit(
            "tool.result",
            {
              name: event.name,
              argumentsSummary: event.argumentsSummary,
              durationMs: event.durationMs,
              ok: event.ok,
              ...(event.detail !== undefined ? { detail: event.detail } : {}),
              resultChars: event.resultChars,
              resultLines: event.resultLines,
            },
            {
              sessionId: progressSessionId,
              spanId,
              ...(event.shard !== undefined ? { shard: event.shard.index } : {}),
            },
          );
          if (spanId !== undefined) {
            sessionEndSpan(spanId, { status: event.ok ? "ok" : "error" });
          }
        }
      } else if (event.kind === "skill") {
        const key = `${event.shard?.index ?? 0}:${event.skill}:${event.round}`;
        if (event.state === "start") {
          const spanId = sessionStartSpan(
            "skill",
            {
              sessionId: progressSessionId,
              ...(event.shard !== undefined ? { shard: event.shard.index } : {}),
              skill: event.skill,
              round: event.round,
            },
            { skill: event.skill, ...(event.skillKind !== undefined ? { skillKind: event.skillKind } : {}) },
          );
          progressSkillSpans.set(key, spanId);
          sessionEmit(
            "skill.start",
            { skill: event.skill, skillKind: event.skillKind, round: event.round },
            { sessionId: progressSessionId, spanId, skill: event.skill, round: event.round },
          );
        } else {
          const spanId = progressSkillSpans.get(key);
          progressSkillSpans.delete(key);
          sessionEmit(
            "skill.end",
            {
              skill: event.skill,
              skillKind: event.skillKind,
              round: event.round,
              durationMs: event.durationMs,
              status: event.status,
              requestCount: event.requestCount,
              toolCallCount: event.toolCallCount,
              ...(event.detail !== undefined ? { detail: event.detail } : {}),
            },
            { sessionId: progressSessionId, spanId, skill: event.skill, round: event.round },
          );
          if (spanId !== undefined) {
            sessionEndSpan(spanId, { status: event.status, durationMs: event.durationMs });
          }
        }
      }
      // 阶段账本打点（收尾打印用）：只读事件与时钟，不改变事件消费顺序。
      if (event.kind === "phase") {
        stageClock.phaseSpans.push({
          round: event.round,
          index: event.index,
          phase: event.phase,
          start: Date.now(),
          ...(event.shard !== undefined ? { shardIndex: event.shard.index } : {}),
        });
      } else if (event.kind === "request" && event.state === "end") {
        // 审计结束点 = 最后一次请求完成；报文生成（one-shot）不发射请求事件，
        // 所以这个点不会被 74s 的报文生成推后。
        stageClock.auditEndedAt = Date.now();
      } else if (event.kind === "skill" && event.state === "start") {
        stageClock.skillStartedAt = Date.now();
      } else if (event.kind === "skill" && event.state === "end") {
        const startedAt = stageClock.skillStartedAt;
        const shardLabel =
          event.shard !== undefined ? `s${String(event.shard.index)}/${String(event.shard.total)} ` : "";
        stageClock.skillSpans.push({
          label: `${event.skill}（${shardLabel}round ${String(event.round)}）`,
          durationMs: startedAt !== undefined ? Date.now() - startedAt : event.durationMs,
          skill: event.skill,
          ...(event.skillKind !== undefined ? { skillKind: event.skillKind } : {}),
          round: event.round,
          ...(event.shard !== undefined ? { shard: event.shard.index } : {}),
        });
        stageClock.skillStartedAt = undefined;
      }
      // 分片（ADR-0039 决策 8）：外层只发一次 run.start；这里报一行片数提示。
      // 单片路径事件不带 shards 键，本行零输出（零字节漂移）。
      if (event.kind === "run" && event.state === "start" && event.shards !== undefined) {
        process.stderr.write(
          `review-pi: 分片检视 ${String(event.shards.total)} 片` +
            `（单片上限 ${String(config.limits.split.maxShardChars)} 字符）\n`,
        );
        if (event.shards.total > config.limits.split.maxShardsWarn) {
          process.stderr.write(
            `review-pi: 分片数超过告警线 ${String(config.limits.split.maxShardsWarn)}；` +
              `继续检视，片数硬上限 ${String(config.limits.split.maxShards)}\n`,
          );
        }
      }
      progress?.onEvent(event);
      activeReporter?.sink(event);
    };
    // 检视范围正则的生效名单（ADR-0078）：CLI 出现即整体替换对应维度的配置；
    // include / exclude 各自独立。空数组 = 本次清空该维度。
    const includeFilter =
      args.includePatterns !== undefined
        ? { source: "cli" as const, patterns: args.includePatterns }
        : config.limits.mrFilter.includeRegex.length > 0
          ? { source: "config" as const, patterns: config.limits.mrFilter.includeRegex }
          : undefined;
    const excludeFilter =
      args.excludePatterns !== undefined
        ? { source: "cli" as const, patterns: args.excludePatterns }
        : config.limits.mrFilter.excludeRegex.length > 0
          ? { source: "config" as const, patterns: config.limits.mrFilter.excludeRegex }
          : undefined;
    const startedAt = Date.now();
    stageClock.runStartedAt = startedAt;
    let outcome: ReviewRunOutcome;
    try {
      outcome = await runReviewOutcome({
        caseId: args.caseId,
        repoPath,
        diff,
        issueDescription: args.issue,
        apiKey: endpoint.apiKey,
        baseUrl: endpoint.baseUrl,
        modelId,
        runtime: reviewRuntimeOf(config),
        config: sessionConfigSnap,
        tipsConfidenceMin: config.limits.confidence.min,
        tipsSeverityMin: config.limits.severity.min,
        fetch: globalThis.fetch,
        runsRoot,
        rep: 1,
        usageLedger: runUsageLedger,
        ...(args.ruleSkillZips !== undefined ? { ruleSkillZips: args.ruleSkillZips } : {}),
        ...(args.ruleSkillDirs !== undefined ? { ruleSkillDirs: args.ruleSkillDirs } : {}),
        ...(args.skillDirs !== undefined ? { skillDirs: args.skillDirs } : {}),
        ...(args.strictRuleSkill !== undefined ? { strictRuleSkill: args.strictRuleSkill } : {}),
        ...(args.skillOnly !== undefined ? { skillOnly: args.skillOnly } : {}),
        ...(includeFilter !== undefined || excludeFilter !== undefined
          ? {
              diffPathFilters: {
                ...(includeFilter !== undefined ? { include: includeFilter } : {}),
                ...(excludeFilter !== undefined ? { exclude: excludeFilter } : {}),
              },
            }
          : {}),
        onProgress,
        ...(onShardFindings !== undefined ? { onShardFindings } : {}),
      });
    } catch (error) {
      // 异常路径也要擦掉状态行：残影会把错误消息顶成半行
      progress?.dispose();
      stageClock.auditMs = Date.now() - startedAt;
      throw error;
    }
    // ADR-0083：预期内跳过以数据返回，交付收口到 deliverSkip。
    // 仍保证平台收到「至少一次空意见上报 + 固定总结」（有始有终）。
    if (outcome.kind === "skipped") {
      sessionStatus = "skipped";
      sessionAttachRunId(sessionRunIdFromDate(new Date(startedAt)));
      sessionEmit("skip", outcome.skip, { phase: "input" });
      progress?.dispose();
      stageClock.auditMs = Date.now() - startedAt;
      process.stderr.write(`review-pi: ${outcome.skip.message}（跳过检视）\n`);
      // ADR-0132：两条跳过路径（diff 超界 / 无可检视文件）的终态上报用
      // `mrReviewSkip` 替代 `endTask`；其余工具与顺序不变。标记须在
      // `finally → finalizeDelivery → finish()` 之前落下。
      taskLifecycle?.markSkipped();
      const delivered = await deliverSkip({
        identity: { caseId: args.caseId, taskId: args.taskId },
        skip: outcome.skip,
        ...(changedFiles.length > 0 ? { files: changedFiles } : {}),
        // ADR-0100：无文件可检视的总结与零意见同模板——变更规模取过滤前
        // diff（变更文件全集口径），预算 / 资源为 0。
        // 大 diff 跳过门（文件数 / 变更行 / 片数 / 纯删除）取过滤后的指标。
        ...(outcome.skip.reason !== "diff-too-large"
          ? {
              metrics: {
                changedFiles:
                  outcome.skip.reason === "no-reviewable-files"
                    ? (diffScale?.files ?? changedFiles.length)
                    : "metrics" in outcome.skip
                      ? (outcome.skip.metrics?.files ?? diffScale?.files ?? changedFiles.length)
                      : (diffScale?.files ?? changedFiles.length),
                changedHunks: diffScale?.hunks ?? null,
                changedLines:
                  outcome.skip.reason === "no-reviewable-files"
                    ? (diffScale?.changedLines ?? null)
                    : "metrics" in outcome.skip
                      ? (outcome.skip.metrics?.changedLines ??
                        diffScale?.changedLines ??
                        null)
                      : (diffScale?.changedLines ?? null),
                modelCalls: 0,
                inputTokens: 0,
              },
            }
          : {}),
        ...(taskLifecycle !== undefined ? { task: taskLifecycle } : {}),
        reportedFiles,
        opinions: { collector: submitCollector, dir: runDirPath(runsRoot) },
        log: (line) => process.stderr.write(line),
      });
      await writeStdout(delivered.stdoutDocument);
      statsSource = { kind: "skipped", skipReason: outcome.skip.reason };
      return 0;
    }
    const reviewed = outcome.result;
    statsReviewed = reviewed;
    taskUsageLedger = reviewed.usageLedger;
    // 请求时间线（ADR-0076）：pass 已写过单片 / 分片文件；收尾的报文与总结
    // 属于同一次 run，续写顶层文件（追加模式，保留 pass 已写的行）。
    const { record, runId, transcriptPaths } = reviewed;
    postPassTimeline = createRequestTimelineWriter(runDirPath(runsRoot), {
      mode: "a",
      runId,
    });
    setRequestTimelineSink((entry) => {
      postPassTimeline!.sink(entry);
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
          },
          {
            site: entry.site,
            requestId: entry.requestId,
            attemptNo: entry.attempt,
            replay: entry.replay,
            ...(entry.round !== undefined ? { round: entry.round } : {}),
            ...(entry.phase !== undefined ? { phase: entry.phase } : {}),
            ts: entry.sentAt,
          },
        );
      }
    });
    // ADR-0088：trace 消费写者记录的 转录/审计 对；单遍用 baseline 的记录路径，
    // 分片用 shards[]。不再从转录路径反推审计路径。
    const lifecycleArtifacts =
      record.shards === undefined
        ? [
            {
              transcriptPath:
                record.baseline.transcriptPath ??
                resolve(runDirPath(runsRoot), `session-${runId}.json`),
              auditPath: record.baseline.auditPath,
            },
          ]
        : record.shards.flatMap((shard) =>
            shard.transcriptFile === undefined
              ? []
              : [
                  {
                    transcriptPath: resolve(runDirPath(runsRoot), shard.transcriptFile),
                    // `ShardRecord.auditFile` 相对审计根（`<task>/audit`），不是 runs 根。
                    auditPath: resolve(auditDirPath(runsRoot), shard.auditFile),
                  },
                ],
          );
    lifecycleRun = { runId, transcriptPaths, artifacts: lifecycleArtifacts };
    stageClock.auditMs = (stageClock.auditEndedAt ?? Date.now()) - startedAt;
    // 收尾一次性调用（总结）继续写同一本任务账：scope 与 pass 分开，便于定位。
    const taskUsageScope = createUsageScope(reviewed.usageLedger, "task");
    const delivery = await deliverReviewRun({
      run: reviewed,
      usageScope: taskUsageScope,
      identity: { caseId: args.caseId, taskId: args.taskId, cwd: process.cwd() },
      paths: { tasksRoot, runsRoot },
      repoPath,
      coverageFiles: changedFiles,
      diffScale,
      model: { modelId, baseUrl: endpoint.baseUrl },
      limits: {
        confidenceMin: config.limits.confidence.min,
        severityMin: config.limits.severity.min,
        sessionArtifacts: config.limits.sessionArtifacts,
      },
      mcp: {
        ...(taskLifecycle !== undefined ? { task: taskLifecycle } : {}),
        ...(deliveryEvents !== undefined ? { events: deliveryEvents } : {}),
        submittedFindingKeys,
        reportedFiles,
        flushTimeoutMs: reportConfig?.flushTimeoutMs ?? 0,
      },
      tips: { semanticByMergeKey, uncoveredReasonByMergeKey },
      opinions: { collector: submitCollector },
      timing: { startedAt },
      ports: {
        oneShot: deliveryOneShot,
        clock: deliveryClock,
        log: (line) => process.stderr.write(line),
        ...(progress !== undefined
          ? { progress: { finish: (summary) => progress.finish(summary) } }
          : {}),
      },
    });
    // 分片路径（ADR-0084）：阶段时间事实由 run 层产出；单遍保持事件时钟，
    // 逐字节不变。审计窗口 = run 起点 → 最后一个请求结束，扣掉片间报文回调。
    if (reviewed.record.shards !== undefined && reviewed.timings !== undefined) {
      const timings = reviewed.timings;
      stageClock.phaseSpans.length = 0;
      for (const span of timings.phaseSpans) {
        stageClock.phaseSpans.push({
          round: span.round,
          index: span.index,
          phase: span.phase,
          start: span.startedAt,
          ...(span.shardIndex !== undefined ? { shardIndex: span.shardIndex } : {}),
          endedAt: span.endedAt,
        });
      }
      stageClock.auditMs = Math.max(
        0,
        timings.auditEndedAt - timings.auditStartedAt - timings.interPassReportMs,
      );
      stageClock.reportMs = timings.reportCallbacksMs;
    }
    stageClock.reportMs += delivery.timings.coverageMs;
    stageClock.tipsMs += delivery.timings.tipsMs;
    stageClock.summaryMs += delivery.timings.summaryMs;
    stageClock.settleMs += delivery.timings.settleMs;
    if (delivery.deferredFailure !== undefined) {
      throw delivery.deferredFailure;
    }

    await writeStdout(delivery.stdoutDocument);
    sessionStatus = "succeeded";
    const shardPartial =
      reviewed.record.shards?.some((shard) => !shard.complete || shard.truncated) ?? false;
    statsSource = {
      kind: "reviewed",
      reviewed,
      status: shardPartial ? "partial" : "ok",
    };
    // 截断 = 完成的一种（票面退出码契约：0 + truncated=true）
    return 0;
  } catch (error) {
    statsFailure = true;
    sessionStatus = error instanceof Error && error.name === "AbortError" ? "aborted" : "failed";
    sessionError = error;
    throw error;
  } finally {
    // 收尾（ADR-0081 第 9 步）：第二段沉降 → endTask → mcp.json → lifecycle →
    // trace → flush → close。所有路径都走这里（含 run 前失败），顺序不变。
    const finalized = await finalizeDelivery({
      taskId: args.taskId,
      runsRoot,
      ...(taskLifecycle !== undefined ? { task: taskLifecycle } : {}),
      ...(deliveryEvents !== undefined ? { events: deliveryEvents } : {}),
      flushEnabled: reportConfig !== null && reportConfig.tool !== null,
      flushTimeoutMs: reportConfig?.flushTimeoutMs ?? 0,
      ...(taskToolsOn && mcpCallLog.size > 0
        ? { mcpLog: { document: () => mcpCallLog.document(args.taskId) } }
        : {}),
      ...(lifecycleRun !== undefined
        ? {
            lifecycle: {
              runId: lifecycleRun.runId,
              transcriptPaths: lifecycleRun.transcriptPaths,
              artifacts: lifecycleRun.artifacts,
              events: lifecycleCollector.snapshot(),
              title: args.caseId,
            },
          }
        : {}),
      sessionArtifacts: config.limits.sessionArtifacts,
      log: (line) => process.stderr.write(line),
      clock: deliveryClock,
    });
    stageClock.settleMs += finalized.settleMs;
    try {
      // 阶段账本（最后一行输出）：doneLine 只算到「审计 + 报文」，这里补齐全进程
      // 的账——总结 / 两次沉降 / 落盘 / 事件 flush 都计入总墙钟。仅在进行过
      // runReview 时打印（更早的输入错误没有可解释的阶段结构）。
      if (stageClock.runStartedAt !== undefined) {
        for (const line of stageBreakdownLines(
          buildStageBreakdown(stageClock, Date.now(), {
            ...(args.skillOnly !== undefined ? { skillOnly: args.skillOnly } : {}),
          }),
        )) {
          process.stderr.write(`${line}\n`);
        }
        // 整任务 LLM 账本（ADR-0066）：Agent 内 + 一次性调用，只走 stderr（因此
        // 自动进 review-pi.log）；不改审计 / run.json / stdout。
        if (taskUsageLedger !== undefined) {
          for (const line of buildTaskUsageLines({
            ledger: taskUsageLedger,
            baseUrl: endpoint.baseUrl,
          })) {
            process.stderr.write(`${line}\n`);
          }
        }
      }
    } finally {
      setOneShotLifecycleSink(null);
      setRequestTimelineSink(null);
      postPassTimeline?.close();
    }
    // B-01：运行统计（新增文件，旁路）。放在沉降结算之后，总墙钟包含收尾。
    // 成功 / 跳过走 statsSource；检视已开始但异常退出时补一份 status=failed 的快照，
    // 保证「每次运行都写」——此时只有部分时间与已发生用量。
    const statsKind =
      statsSource ??
      (statsFailure && stageClock.runStartedAt !== undefined
        ? { kind: "failed" as const }
        : undefined);
    if (statsKind !== undefined) {
      try {
        let stats: RunStats;
        if (statsKind.kind === "skipped") {
          stats = buildMrRunStats({
            taskId: args.taskId,
            status: "skipped",
            exitCode: 0,
            modelId,
            baseUrl: endpoint.baseUrl,
            stageClock,
            skipReason: statsKind.skipReason,
            now: Date.now(),
            runsRoot: runDirPath(runsRoot),
          });
        } else if (statsKind.kind === "failed") {
          stats = buildMrRunStats({
            taskId: args.taskId,
            status: "failed",
            exitCode: 1,
            modelId,
            baseUrl: endpoint.baseUrl,
            ...(taskUsageLedger !== undefined ? { ledger: taskUsageLedger } : {}),
            stageClock,
            ...(statsReviewed !== undefined
              ? {
                  record: statsReviewed.record,
                  reviewed: statsReviewed,
                  skillBashCalls: statsReviewed.skillBashCalls,
                }
              : {}),
            now: Date.now(),
            runsRoot: runDirPath(runsRoot),
          });
        } else {
          stats = buildMrRunStats({
            taskId: args.taskId,
            status: statsKind.status,
            exitCode: 0,
            modelId,
            baseUrl: endpoint.baseUrl,
            ...(taskUsageLedger !== undefined ? { ledger: taskUsageLedger } : {}),
            stageClock,
            record: statsKind.reviewed.record,
            reviewed: statsKind.reviewed,
            skillBashCalls: statsKind.reviewed.skillBashCalls,
            now: Date.now(),
            runsRoot: runDirPath(runsRoot),
          });
        }
        await writeRunStatsFile(runDirPath(runsRoot), stats);
      } catch (error) {
        process.stderr.write(
          `review-pi: 运行统计写入失败（${describeReportFailure(error)}），继续\n`,
        );
      }
    }
    // 统一检视会话：snapshot + run.end；失败/跳过也保留已写入的 JSONL。
    try {
      const snapshot = await buildSessionSnapshot({
        runsDir: runDirPath(runsRoot),
        statsSource,
        status: sessionStatus,
        skipReason: statsSource?.kind === "skipped" ? statsSource.skipReason : undefined,
      });
      sessionCollector.finalize({
        status: sessionStatus === "succeeded" ? "succeeded" : sessionStatus,
        ...(sessionError !== undefined ? { error: sessionError } : {}),
        snapshot,
        finishedAt: Date.now(),
      });
    } catch (error) {
      process.stderr.write(
        `review-pi: 统一检视会话收尾失败（${describeReportFailure(error)}），继续\n`,
      );
    } finally {
      setSessionRecordSink(null);
    }
  }
}

async function readJsonFile(pathValue: string): Promise<unknown | undefined> {
  try {
    const raw = await readFile(pathValue, "utf8");
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

/** 构建统一会话的 snapshot 行（最终 findings/tips/coverage/usage/outputs）。 */
async function buildSessionSnapshot(input: {
  readonly runsDir: string;
  readonly statsSource:
    | { readonly kind: "skipped"; readonly skipReason: string }
    | { readonly kind: "reviewed"; readonly reviewed: ReviewRunResult; readonly status: "ok" | "partial" }
    | undefined;
  readonly status: string;
  readonly skipReason?: string | undefined;
}): Promise<Record<string, unknown>> {
  if (input.statsSource?.kind !== "reviewed") {
    return {
      status: input.status,
      ...(input.skipReason !== undefined ? { skipReason: input.skipReason } : {}),
    };
  }
  const { reviewed } = input.statsSource;
  const record = reviewed.record;
  const coverageFiles = reviewed.coverage?.files ?? [];
  const reviewsAll = await readJsonFile(resolve(input.runsDir, "reviews_all.json"));
  const reviewsEval = await readJsonFile(resolve(input.runsDir, "reviews_eval.json"));
  return {
    findings: record.baseline.findings,
    ...(reviewsAll !== undefined ? { reviewsAll } : {}),
    ...(reviewsEval !== undefined ? { reviewsEval } : {}),
    tips: reviewsEval ?? null,
    coverage: {
      files: coverageFiles,
      ...(record.baseline.audit.coverageSummary !== undefined
        ? { summary: record.baseline.audit.coverageSummary }
        : {}),
    },
    usage: record.baseline.usage,
    counts: {
      findings: record.baseline.findings.length,
      rounds: record.baseline.rounds,
      toolCalls: record.baseline.toolCalls,
      modelCalls: reviewed.modelCalls,
      skillCalls: reviewed.skillBashCalls,
    },
    files: coverageFiles,
    outputs: {
      runRecord: reviewed.recordPath ?? "",
      auditPath: reviewed.auditPath ?? "",
      reviewsPath: reviewed.reviewsPath ?? "",
      sessionFile: record.sessionFile ?? "",
    },
  };
}


/** 执行一次 smoke 命令：五探针 → stdout 人话报告；通过 0 / 失败诊断 1 */
async function runSmokeCommand(args: SmokeCliArgs, config: ResolvedConfig): Promise<number> {
  const endpoint = resolveReviewerEndpoint(config);
  // smoke 的 `--model` 是探针目标（合法覆盖，ADR-0093 阶段 1 保留）；
  // 未传时才要求配置显式给出 model.default（与 review 同一条单源纪律）。
  if (args.model === undefined) {
    requireExplicitModelDefault(config);
  }
  const modelId = modelIdForGateway(args.model ?? config.model.default, config.reviewer.stripModelPrefix);
  const probes = await runSmokeProbes({
    baseUrl: endpoint.baseUrl,
    apiKey: endpoint.apiKey,
    modelId,
    fetch: globalThis.fetch,
    healthTimeoutMs: config.limits.timeouts.probeHealthMs,
    modelTimeoutMs: config.limits.timeouts.probeModelMs,
    retry: retryPolicyFor(config.limits.retry, "smoke"),
    thinkingOff: config.limits.thinking.off,
    thinkingEffort: config.limits.thinking.effort,
  });
  let text = formatSmokeDiagnostics(probes);
  // 只有「实测推理消失」才回写；仅 HTTP 200 不算（Ark 会接受但不生效）。
  const selected = probes.thinking.selected;
  if (selected !== undefined && probes.thinking.thinkingObserved) {
    text += `\n${writeThinkingConfigLine(config.path, modelId, selected.extras)}\n`;
  }
  const selectedEffort = probes.reasoningEffort.selected;
  if (selectedEffort !== undefined) {
    text += `\n${writeThinkingEffortConfigLine(config.path, modelId, selectedEffort.effort)}\n`;
  }
  await writeStdout(`${text}\n`);
  return probes.ok ? 0 : 1;
}

/** thinking-off 回写结果 → 一行 stdout（不含配置内容 / 密钥） */
function writeThinkingConfigLine(
  configPath: string,
  modelId: string,
  extras: Readonly<Record<string, unknown>>,
): string {
  try {
    const result = writeThinkingOffMapping(configPath, modelId, extras);
    return result.changed
      ? `thinking-off config: wrote limits.thinking.off.${result.prefix} to ${configPath}`
      : `thinking-off config: limits.thinking.off.${result.prefix} already up to date`;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `thinking-off config: not written (${message})`;
  }
}

/** reasoning-effort 回写结果 → 一行 stdout（不含配置内容 / 密钥） */
function writeThinkingEffortConfigLine(
  configPath: string,
  modelId: string,
  effort: "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "omit",
): string {
  try {
    const result = writeThinkingEffortMapping(configPath, modelId, effort);
    return result.changed
      ? `reasoning-effort config: wrote limits.thinking.effort.${result.prefix} = ${result.effort} to ${configPath}`
      : `reasoning-effort config: limits.thinking.effort.${result.prefix} = ${result.effort} already up to date`;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `reasoning-effort config: not written (${message})`;
  }
}

/**
 * 检视模型单源（ADR-0093 阶段 1）：配置文件必须**显式**写出 model.default。
 * 文件缺失路径由 `requireApiKey` 先拦（apiKey 也只能来自文件），所以这里只判
 * 键是否真的出现（`overridden` = 文件里实际出现的扁平键）。`config init/show`
 * 等纯展示命令不经过本函数。
 */
function requireExplicitModelDefault(config: ResolvedConfig): void {
  if (!config.overridden.includes("model.default")) {
    throw new ConfigError(
      `${config.path}: model.default 必须在配置文件中显式给出（ADR-0093）——` +
        '补 "model": { "default": "<id>" }，或跑 review-pi config init 生成完整配置',
    );
  }
}

/**
 * 呈现档模型 id → 网关 wire 字段（`reviewer.stripModelPrefix` 同一开关管全部
 * 模型槽）：`model.presentation` 显式值优先，缺省跟随本次检视模型（已剥过）。
 */
function gatewayPresentationModelId(config: ResolvedConfig, reviewModelId: string): string {
  return config.model.presentation !== null
    ? modelIdForGateway(config.model.presentation, config.reviewer.stripModelPrefix)
    : reviewModelId;
}

/** stdout 整写（flush 后 resolve——退出前保证字节已落地） */
function writeStdout(text: string): Promise<void> {
  return new Promise<void>((flush) => process.stdout.write(text, () => flush()));
}

/**
 * 运行进度投影的开关与构造（ADR-0055）：缺省打印，`--no-progress` 显式静音。
 * 返回 undefined = 本 run 不显示任何进度事件行（收尾摘要仍恒打印）。
 */
function startProgress(args: ReviewCliArgs, modelId: string): ProgressRenderer | undefined {
  const isTty = process.stderr.isTTY === true;
  if (!(args.progress ?? true)) {
    return undefined;
  }
  process.stderr.write(`review-pi: ${args.caseId} · ${modelId} · progress on\n`);
  const renderer = createProgressRenderer({
    write: (text) => {
      process.stderr.write(text);
    },
    isTty,
  });
  renderer.start();
  return renderer;
}

/** 用量来源的展示顺序（Agent / Skill 是主会话，其余是一性调用分项） */
const USAGE_SOURCE_ORDER: readonly UsageSource[] = [
  "agent",
  "skill",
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

const USAGE_SOURCE_LABEL: Readonly<Record<UsageSource, string>> = {
  agent: "Agent",
  skill: "规则 Skill",
  "reply-repair": "解析修复",
  "candidate-repair": "候选修复",
  "tips-format-repair": "意见格式修复",
  "coverage-repair": "覆盖补漏",
  "finding-verification": "独立证伪",
  "history-verdict": "历史意见裁决",
  tips: "中文 tips",
  summary: "收尾总结",
  other: "其他",
};

const ONE_SHOT_SOURCES = USAGE_SOURCE_ORDER.filter(
  (source) => source !== "agent" && source !== "skill",
);

/**
 * 整任务 LLM 账本（ADR-0066）：**只读投影**用量账本，不再手工相加
 * `audit.usage + one-shot collector`。
 *
 * 口径：
 * - Agent = `source ∈ {agent, skill}`（主会话 + 规则 Skill）；
 * - 一次性 = 其余来源（解析修复 / 候选修复 / 覆盖补漏 / 总结 / …）；
 * - 总计 = 账本全部条目，一条调用只加一次（reply-repair 不再双算）；
 * - 成本按账本里的 `modelId` 分桶，避免 presentation 模型套检视模型单价。
 */
function buildTaskUsageLines(input: {
  readonly ledger: UsageLedger;
  readonly baseUrl: string;
}): string[] {
  const { agent, oneShot, total: all } = partitionUsage(input.ledger);
  if (all.calls <= 0) {
    return [];
  }
  let costUsd = 0;
  for (const [model, bucket] of all.byModel) {
    costUsd += calculateCost(
      reviewModelOf(model, input.baseUrl),
      llmUsageToPiUsage(bucket.usage),
    ).total;
  }
  const purposes: TaskUsagePurposeLine[] = [];
  for (const source of ONE_SHOT_SOURCES) {
    const bucket = input.ledger.aggregate({ sources: [source] });
    if (bucket.calls <= 0) {
      continue;
    }
    purposes.push({
      label: USAGE_SOURCE_LABEL[source],
      calls: bucket.calls,
      usage: bucket.usage,
      usageMissingCalls: bucket.missingUsageCalls,
    });
  }
  return taskUsageLines({
    agentCalls: agent.calls,
    agentUsage: agent.usage,
    oneShotCalls: oneShot.calls,
    oneShotUsage: oneShot.usage,
    oneShotMissingUsageCalls: oneShot.missingUsageCalls,
    purposes,
    costUsd,
  });
}

/** `.env.local` 残留提示（ADR-0025）：只 stat cwd 一个路径，不探测任何环境变量 */
function envLocalNoticeLine(): string {
  return (
    "review-pi: 已不再读取 .env.local（本版配置见 --config 或 ~/.PiAgent/PiAgent.jsonc）；" +
    "迁移：review-pi config init --from-env .env.local\n"
  );
}

/** 兜底强退上界（毫秒）：自然排干的正常路径毫秒级完成，此定时器不点火 */
const GRACEFUL_EXIT_FALLBACK_MS = 8_000;

/**
 * 优雅退出：置 exitCode 后等事件循环自然排干再退，而非立刻 process.exit。
 * 为什么：Windows 上立即 process.exit 与 undici socket teardown / 探针
 * AbortSignal 句柄清理竞态——libuv 断言 fail-fast 0xC0000409
 * （`Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), src\win\async.c`），
 * 退出码被吞成 3221226505（#7 进程烟测现场：smoke 双探针后立即退出必崩）。
 * 自然排干是因果解：循环空 = 在飞操作全部落定（undici keep-alive socket
 * 与 AbortSignal.timeout 均为 unref 句柄，不保活）。兜底强退定时器 unref：
 * 泄漏句柄时不无限挂起。与 DSH 线 src/process/graceful-exit.ts 同语义
 * （该线 #29 冒烟同断言；本线无协议宿主，无 stdin 停读面）。
 */
function exitGracefully(code: number): void {
  process.exitCode = code;
  setTimeout(() => process.exit(code), GRACEFUL_EXIT_FALLBACK_MS).unref();
}

/**
 * 全仓命令的运行日志（与 review 同布局：`<out>/runs/review-pi.log`）。
 *
 * 打开时机早于枚举 / 配置装载，确保开跑前的告警、进度、失败原因都进日志；
 * dry-run 也写（它同样是“执行过程”，只是不触模型）。日志是旁路：打不开只
 * 警告，检视照跑。
 */
function openRepoRunLog(args: RepoSpikeCliArgs, config?: ResolvedConfig): void {
  try {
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
    activeRunLog = openRunLog(runDirPath(outDir), { taskId: args.taskId });
  } catch (error) {
    process.stderr.write(
      `review-pi: 运行日志打开失败（${describeReportFailure(error)}），继续检视\n`,
    );
  }
}

function main(): void {
  const parsed = parseCliArgs(process.argv.slice(2));
  if (!parsed.ok) {
    process.stderr.write(`review-pi: ${parsed.message}\n${USAGE_TEXT}\n`, () => exitGracefully(1));
    return;
  }

  // 配置装载（ADR-0025）：**唯一落点**。读一次 → 不可变快照，之后只读；
  // 不做任何 env 覆盖、不回写 process.env。警告（未知键 / 钉死键 / 权限）
  // 走 stderr，不改退出码。
  //
  // version（ADR-0079）与 export（ADR-0036）例外：主流程不为它们装载配置。
  // export 的 tasks 根解析在命令内部 best-effort 读取配置（ADR-0137），不碰 key、
  // 不做 .env.local 探测——换机器 / CI 里没有配置文件也应能回答当前是哪个版本。
  if (parsed.command === "version") {
    const code = runVersionCommand(parsed.args);
    exitGracefully(code);
    return;
  }
  if (parsed.command === "export") {
    runExportCommand(parsed.args).then((code) => exitGracefully(code)).catch(reportErrorAndExit);
    return;
  }
  // 全仓命令：dry-run 不加载配置（纯文件系统命令），运行日志按缺省根先开；
  // 真跑则在配置装载后开日志——tasks 根可能来自配置 `tasksDir`（ADR-0137），
  // 日志必须与产物同目录。后续告警 / 进度 / 收尾的 stderr 都镜像到
  // `<out>/runs/review-pi.log`。
  const isRepoCommand = parsed.command === "repo-review" || parsed.command === "repo-spike";
  if (isRepoCommand && parsed.args.dryRun) {
    openRepoRunLog(parsed.args);
    runRepoSpikeCommand(parsed.args)
      .then((code) => exitGracefully(code))
      .catch(reportErrorAndExit);
    return;
  }

  let config: ResolvedConfig;
  let configWarnings: readonly string[] = [];
  let defaultConfigMissing = false;
  try {
    const loaded = loadConfig({
      ...(parsed.args.configPath !== undefined ? { configPath: parsed.args.configPath } : {}),
    });
    config = loaded.config;
    configWarnings = loaded.warnings;
    if (parsed.command !== "config" && parsed.args.configPath !== undefined && !config.exists) {
      throw new ConfigError(`--config 指定的文件不存在（${config.path}）`);
    }
    // 缺省路径缺席不是错误（ADR-0025 允许全缺省直跑），但要让人知道"你现在跑的是
    // 内置缺省、而不是配置文件"——否则分发包首跑会在几十秒后才因缺 apiKey 才暴露。
    defaultConfigMissing =
      parsed.command !== "config" && parsed.args.configPath === undefined && !config.exists;
  } catch (error) {
    reportErrorAndExit(error);
    return;
  }

  // 全仓真跑：配置已装载，此时才知道最终 tasks 根（配置 tasksDir 可能覆盖缺省根）。
  if (isRepoCommand) {
    openRepoRunLog(parsed.args, config);
  }
  // 配置告警放在运行日志打开之后，保证也进 `<out>/runs/review-pi.log`。
  for (const warning of configWarnings) {
    process.stderr.write(`review-pi: ${warning}\n`);
  }
  if (defaultConfigMissing) {
    process.stderr.write(
      `review-pi: 未找到用户级配置文件 ${config.path}（按内置缺省运行；先跑 review-pi config init 生成）\n`,
    );
  }

  // `.env.local` 残留提示：只 stat cwd 一个路径（保持「全禁 env」的字面纪律）
  if (parsed.command !== "config" && existsSync(resolve(".env.local"))) {
    process.stderr.write(envLocalNoticeLine());
  }

  let command: Promise<number>;
  if (parsed.command === "config") {
    command = Promise.resolve().then(() => runConfigCommand(parsed.args));
  } else if (parsed.command === "smoke") {
    command = runSmokeCommand(parsed.args, config);
  } else if (parsed.command === "repo-spike" || parsed.command === "repo-review") {
    command = runRepoSpikeCommand(parsed.args, config);
  } else if (parsed.command === "clean") {
    command = runCleanCommand(parsed.args, config);
  } else {
    command = runReviewCommand(parsed.args, config);
  }
  command.then((code) => exitGracefully(code)).catch(reportErrorAndExit);
}

/** 命令异常 → stderr 人话 + exit 1（不落堆栈：输入/环境错误是预期路径） */
function reportErrorAndExit(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`review-pi: ${message}\n`, () => exitGracefully(1));
  // 完整堆栈只进运行日志（stderr 仍是一行人话；stdout 契约不变）。
  // 生产上把 `<tasks 根>/<taskId>/runs/review-pi.log` 发回来即可定位。
  if (activeRunLog !== null) {
    const detail =
      error instanceof Error && error.stack !== undefined ? error.stack : message;
    activeRunLog.detail(`\n[uncaught ${new Date().toISOString()}]\n${detail}\n`);
  }
}

main();
