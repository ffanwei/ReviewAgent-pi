import { randomUUID } from "node:crypto";

import type {
  McpReportBatch,
  McpReportEnvelope,
  McpReportEvent,
  McpReportStats,
} from "../contracts/mcp-report.js";
import type { TaskCallResult, TaskCallTrace } from "../contracts/mcp-task.js";
import type { RunProgressEvent, RunProgressSink } from "../contracts/progress.js";
import { createMcpClient, MCP_CLIENT_NAME } from "./client.js";
import type { ReportConfig } from "./config.js";
import { createLegacySseTransport } from "./legacy-sse-transport.js";
import { ProtocolError } from "./protocol.js";
import {
  MCP_FULL_REPO_TOOL_NAMES,
  MCP_TASK_TOOL_NAMES,
  type AgentReviewTip,
  type FullRepoCurrentTipsArgs,
  type MrReviewResultArgs,
  type SaveReviewSummaryArgs,
  type TaskIdArgs,
} from "./task-tools.js";
import { createHttpTransport, type Transport } from "./transport.js";

// 业务调用留痕类型已下沉到 contracts/（ADR-0037 零耦合：核心层可用而不 import
// src/mcp/**）；这里保留同名 re-export，`mcp/index.ts` 的对外出口不变。
export type { TaskCallResult, TaskCallTrace } from "../contracts/mcp-task.js";

/**
 * 上报投递（ADR-0037 决策 5）。
 *
 * 语义：
 * - `sink` 只入队：O(1)、绝不做 I/O、绝不抛错（内部错误一律吞掉）；
 * - 单 writer FIFO：`seq` 在入队时分配，批量按 `(streamId, seq)` 幂等；
 * - 批量：满 `batch.maxEvents` 或距首条超 `batch.maxDelayMs` 即发；
 * - 背压：队列上限 `queue.maxEvents`，溢出**丢最旧**并计入 `dropped`；
 * - 重试：单批最多 3 次尝试（退避 100 / 400 ms），耗尽计入 `failed`；
 * - `flush` 尽力排空，超时返回当前统计；`close` 之后 `sink` 静默丢弃。
 *
 * **永不改变退出码**：这里没有一处向外抛错，调用方（CLI）也不需要检查返回值。
 */

export interface CreateMcpReporterOptions {
  readonly config: ReportConfig;
  /** `clientInfo.version`（CLI 传产品版本） */
  readonly clientVersion: string;
  /**
   * 业务 tool 调用留痕（同步、旁路）：每个业务调用结束（含重试）后回调一次，
   * 带输入 / 输出 / 起止时间。回调抛错被吞掉——留痕绝不改变上报结果。
   */
  readonly onTaskCall?: (trace: TaskCallTrace) => void;
  /** 时钟注入（测试确定性） */
  readonly now?: () => number;
  /** 传输注入（测试用假 server / 假 transport；缺省 HTTP） */
  readonly transport?: Transport;
  /** 上报流 id 注入（测试确定性；缺省 randomUUID） */
  readonly streamId?: string;
}

/**
 * 一次业务调用的完整留痕（`onTaskCall` 回调）：CLI 据此写 `mcp.json`。
 * 与 `TaskCallResult` 的区别：多带输入、时间与服务端原始回包，只用于留痕。
 */
// TaskCallResult / TaskCallTrace 已移至 contracts/mcp-task.ts（零耦合），
// 类型本身仍从本模块 re-export（见文件头 import 后的 export type）。

export interface McpReporter {
  /** 上报流标识：run 结束前 `runId` 不可知，流键只能由 reporter 分配 */
  readonly streamId: string;
  /**
   * 握手结果：`stateless` = 服务端不认 `initialize`（或配置 `handshake: "off"`），
   * 已降级为无状态直调——CLI 据此打一行 stderr 说明，不影响任何调用面。
   */
  readonly handshake: "initialized" | "stateless";
  /** 直接传给 `runReview({ onProgress })`；永不抛错 */
  readonly sink: RunProgressSink;
  /**
   * 业务 tool 面（ADR-0045）：**共 3 次尝试（2 次重试）**，仅传输 / 超时 /
   * HTTP 5xx 类失败重试（ADR-0050）；失败只回 `{ok:false}`，绝不抛错、
   * 绝不改退出码。与批量事件通道共用握手与连接，但**不进队列**——业务调用
   * 要立刻知道结果，且不可被背压丢最旧。
   */
  readonly task: {
    startTask(args: TaskIdArgs): Promise<TaskCallResult>;
    endTask(args: TaskIdArgs): Promise<TaskCallResult>;
    /** 跳过检视的终态上报；跳过路径用它替代 `endTask`（ADR-0132） */
    mrReviewSkip(args: TaskIdArgs): Promise<TaskCallResult>;
    saveReviewSummary(args: SaveReviewSummaryArgs): Promise<TaskCallResult>;
    reportFileResult(args: MrReviewResultArgs): Promise<TaskCallResult>;
  };
  /**
   * 全仓检视的业务 tool 面（ADR-0117）：与 PR 的 `task` 共用同一连接、重试与
   * 留痕，只是 tool 名与调用序列不同（无总结，收尾改为历史意见失效清单）。
   */
  readonly fullRepo: {
    startTask(args: TaskIdArgs): Promise<TaskCallResult>;
    endTask(args: TaskIdArgs): Promise<TaskCallResult>;
    reportFileResult(args: MrReviewResultArgs): Promise<TaskCallResult>;
    reportCurrentTips(args: FullRepoCurrentTipsArgs): Promise<TaskCallResult>;
  };
  /** 等队列排空（最多 `timeoutMs`，缺省配置值）；超时返回当前统计，不抛错 */
  flush(timeoutMs?: number): Promise<McpReportStats>;
  /** 排空 + 取消在飞请求 + 关闭传输；幂等 */
  close(): Promise<void>;
}

/** 两条 loop 共用的退避序列：3 次尝试 → 两次等待（100 / 400ms） */
export const RETRY_BACKOFF_MS = [100, 400] as const;
/** 业务 tool 与事件批量：共 3 次尝试（2 次重试），仅瞬时失败重试（ADR-0050） */
export const MCP_MAX_ATTEMPTS = 3;

/**
 * 临时兼容（ADR-0151）：生产 MCP server 目前只认 `skillName`。
 * 规则 Skill 名回填到 `skillName`，并丢弃 `ruleSkillName`；流程 / 主会话不变。
 * 只改出站报文，不改内部归属表 / tips `source` / reviews_all。
 */
export function withLegacySkillName(args: MrReviewResultArgs): MrReviewResultArgs {
  return {
    ...args,
    reviewTips: args.reviewTips.map((tip): AgentReviewTip => {
      const { skillName, ruleSkillName, ...rest } = tip;
      const legacyName = ruleSkillName ?? skillName;
      return {
        ...rest,
        ...(legacyName !== undefined ? { skillName: legacyName } : {}),
      };
    }),
  };
}

export async function createMcpReporter(options: CreateMcpReporterOptions): Promise<McpReporter> {
  const { config } = options;
  const now = options.now ?? Date.now;
  const streamId = options.streamId ?? randomUUID();
  const abort = new AbortController();
  // 传输按服务端形态选择（ADR-0037 后续修订）：Streamable HTTP（默认）或
  // 老式 HTTP+SSE（响应从 SSE 流回来，Transport 接口同形，上层零感知）。
  const transport =
    options.transport ??
    (config.server.transport === "http-sse"
      ? createLegacySseTransport({
          url: config.server.url,
          headers: config.server.headers,
          timeoutMs: config.server.timeoutMs,
        })
      : createHttpTransport({
          url: config.server.url,
          headers: config.server.headers,
          timeoutMs: config.server.timeoutMs,
        }));
  const client = createMcpClient(transport, {
    clientName: MCP_CLIENT_NAME,
    clientVersion: options.clientVersion,
    handshake: config.server.handshake,
  });

  // 握手一次（策略见 `McpHandshakeMode`）：`auto` 下降级为无状态直调，
  // `required` 下失败 = 建 reporter 失败（CLI 降级为「不建 sink」）
  let session;
  try {
    session = await client.initialize(combineSignal(abort.signal, config.server.timeoutMs));
  } catch (error) {
    await transport.close().catch(() => undefined);
    throw error;
  }

  let seq = 0;
  let sent = 0;
  let failed = 0;
  let dropped = 0;
  let batches = 0;
  /** sink 已停止接收（close 之后）——不影响排空在途/队内事件 */
  let sinkClosed = false;
  let closing = false;
  let running = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const queue: McpReportEnvelope[] = [];

  function stats(): McpReportStats {
    return { sent, failed, dropped, batches };
  }

  function clearTimer(): void {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  }

  function enqueue(event: McpReportEvent): void {
    const envelope: McpReportEnvelope = {
      schemaVersion: 1,
      streamId,
      seq: seq + 1,
      at: new Date(now()).toISOString(),
      event,
    };
    seq += 1;
    queue.push(envelope);
    if (queue.length > config.queue.maxEvents) {
      const overflow = queue.length - config.queue.maxEvents;
      queue.splice(0, overflow);
      dropped += overflow;
    }
    schedule();
  }

  function schedule(): void {
    if (closing || queue.length === 0) {
      return;
    }
    if (queue.length >= config.batch.maxEvents) {
      void drain();
      return;
    }
    if (timer === undefined) {
      timer = setTimeout(() => {
        timer = undefined;
        void drain();
      }, config.batch.maxDelayMs);
      // 定时器不保活进程：run 结束后由 flush/close 收尾
      timer.unref?.();
    }
  }

  async function drain(): Promise<void> {
    if (running) {
      return;
    }
    running = true;
    clearTimer();
    try {
      while (queue.length > 0) {
        const batch = queue.splice(0, config.batch.maxEvents);
        await sendBatch(batch);
      }
    } finally {
      running = false;
      if (queue.length > 0) {
        schedule();
      }
    }
  }

  async function sendBatch(events: readonly McpReportEnvelope[]): Promise<void> {
    // 事件通道关闭（tool 缺席）时队列恒空、drain 不会被触发——这里只是类型层
    // 的防御性收口：万一有事件混进队列，直接清掉计 dropped，不发。
    if (config.tool === null) {
      dropped += events.length;
      return;
    }
    // run.end 是「这段流水是否完整」的唯一依据：在真正发送前用最终计数覆盖
    // 入队时的快照（入队那一刻还不知道这次入队自身引起的丢弃）
    const finalized = events.map((envelope) =>
      envelope.event.type === "run.end"
        ? {
            ...envelope,
            event: { ...envelope.event, dropped, failed },
          }
        : envelope,
    );
    const args: McpReportBatch = { schemaVersion: 1, streamId, events: finalized };
    for (let attempt = 0; attempt < MCP_MAX_ATTEMPTS; attempt += 1) {
      if (attempt > 0) {
        await sleep(RETRY_BACKOFF_MS[attempt - 1] ?? 0);
      }
      batches += 1;
      try {
        const result = await client.callTool(
          config.tool,
          args,
          combineSignal(abort.signal, config.server.timeoutMs),
        );
        if (!result.isError) {
          sent += events.length;
          return;
        }
      } catch {
        // 网络 / 协议 / 服务端错误一律按「本批失败」计，接着退避重试
      }
    }
    failed += events.length;
  }

  const sink: RunProgressSink = (event: RunProgressEvent) => {
    try {
      if (sinkClosed || config.tool === null) {
        // tool 缺席 = 事件通道关闭（ADR-0045 后默认形态）：静默丢弃，
        // 批量 / 背压 / 重试机制全部不启动
        return;
      }
      const mapped = toReportEvent(event, stats(), config.findings);
      if (mapped === null || !config.include.has(mapped.type)) {
        return;
      }
      enqueue(mapped);
    } catch {
      // 上报层任何内部错误都不许冒到主链（ADR-0016 三条纪律）
    }
  };

  async function flush(timeoutMs: number = config.flushTimeoutMs): Promise<McpReportStats> {
    const deadline = now() + Math.max(0, timeoutMs);
    void drain();
    while (queue.length > 0 || running) {
      const remaining = deadline - now();
      if (remaining <= 0) {
        break;
      }
      await sleep(Math.min(25, remaining), true);
    }
    return stats();
  }

  // 业务 tool 调用（ADR-0045 决策 3，ADR-0050 修订）：共 3 次尝试（2 次重试），
  // **仅传输 / 超时 / HTTP 5xx 类失败**重试——这些是瞬时故障，重试有意义；
  // JSON-RPC server-error（tool 不存在、参数非法）与 `isError: true` 的
  // 业务拒绝重试也不会变好，直接放弃。旁路纪律不变：绝不抛错、绝不改退出码。
  async function callTaskTool(name: string, args: unknown): Promise<TaskCallResult> {
    const startedAt = now();
    let responseText: string | undefined;
    let outcome: TaskCallResult;
    if (closing || sinkClosed) {
      outcome = { ok: false, reason: "reporter closed" };
    } else {
      let reason = "unknown error";
      outcome = { ok: false, reason };
      for (let attempt = 0; attempt < MCP_MAX_ATTEMPTS; attempt += 1) {
        if (attempt > 0) {
          await sleep(RETRY_BACKOFF_MS[attempt - 1] ?? 0);
        }
        try {
          const result = await client.callTool(
            name,
            args,
            combineSignal(abort.signal, config.server.timeoutMs),
          );
          responseText = result.text;
          if (result.isError) {
            outcome = { ok: false, reason: `server error: ${truncate(result.text)}` };
            break;
          }
          outcome = { ok: true };
          break;
        } catch (error) {
          reason = truncate(error instanceof Error ? error.message : String(error));
          if (!isRetryableTaskFailure(error) || attempt === MCP_MAX_ATTEMPTS - 1) {
            outcome = { ok: false, reason };
            break;
          }
        }
      }
    }
    // 留痕回调是旁路：自身抛错也不许影响业务调用结果。
    try {
      options.onTaskCall?.({
        tool: name,
        arguments: args,
        startedAt,
        durationMs: Math.max(0, now() - startedAt),
        ok: outcome.ok,
        ...(outcome.ok ? {} : { reason: outcome.reason }),
        ...(responseText !== undefined ? { responseText } : {}),
      });
    } catch {
      // 留痕失败静默：磁盘 / 序列化问题不进检视结果
    }
    return outcome;
  }

  const task = {
    startTask: (args: TaskIdArgs) => callTaskTool(MCP_TASK_TOOL_NAMES.startTask, args),
    endTask: (args: TaskIdArgs) => callTaskTool(MCP_TASK_TOOL_NAMES.endTask, args),
    mrReviewSkip: (args: TaskIdArgs) =>
      callTaskTool(MCP_TASK_TOOL_NAMES.mrReviewSkip, args),
    saveReviewSummary: (args: SaveReviewSummaryArgs) =>
      callTaskTool(MCP_TASK_TOOL_NAMES.saveReviewSummary, args),
    reportFileResult: (args: MrReviewResultArgs) =>
      callTaskTool(
        MCP_TASK_TOOL_NAMES.mrReviewResult,
        config.legacySkillNameOnly ? withLegacySkillName(args) : args,
      ),
  };

  const fullRepo = {
    startTask: (args: TaskIdArgs) => callTaskTool(MCP_FULL_REPO_TOOL_NAMES.startTask, args),
    endTask: (args: TaskIdArgs) => callTaskTool(MCP_FULL_REPO_TOOL_NAMES.endTask, args),
    reportFileResult: (args: MrReviewResultArgs) =>
      callTaskTool(
        MCP_FULL_REPO_TOOL_NAMES.reportFile,
        config.legacySkillNameOnly ? withLegacySkillName(args) : args,
      ),
    reportCurrentTips: (args: FullRepoCurrentTipsArgs) =>
      callTaskTool(MCP_FULL_REPO_TOOL_NAMES.currentTips, args),
  };

  return {
    streamId,
    handshake: session.handshake,
    sink,
    task,
    fullRepo,
    flush,
    async close() {
      if (closing) {
        return;
      }
      closing = true;
      sinkClosed = true;
      clearTimer();
      try {
        // 已经显式 flush 过时这里是空转；否则给最后一次机会，但不二次等满整预算
        await flush(Math.min(config.flushTimeoutMs, 1_000));
      } catch {
        // 收尾失败不改变任何结果
      }
      abort.abort();
      await client.close().catch(() => undefined);
    },
  };
}

/**
 * 内部进度事件 → 出站事件（**字段白名单**）。
 *
 * 明确剔除：工具入参摘要 / 失败详情（可能含代码或路径）、finding 正文、
 * 任何本地绝对路径。返回 null = 该事件不上报（未知 kind / 未来新增的内部事件）。
 */
function toReportEvent(
  event: RunProgressEvent,
  stats: McpReportStats,
  findingsMode: "none" | "summary",
): McpReportEvent | null {
  switch (event.kind) {
    case "run":
      if (event.state === "start") {
        return {
          type: "run.start",
          caseId: event.caseId,
          model: event.model,
          startedAt: event.startedAt,
          ...(event.shards !== undefined ? { shards: event.shards } : {}),
        };
      }
      return {
        type: "run.end",
        status: event.status,
        durationMs: event.durationMs,
        // 上报层自身的完整性计数：核心不知道，也不该知道
        dropped: stats.dropped,
        failed: stats.failed,
        ...(event.runId !== undefined ? { runId: event.runId } : {}),
        ...(event.usage !== undefined ? { usage: event.usage } : {}),
        ...(event.truncated !== undefined ? { truncated: event.truncated } : {}),
        ...(event.findings !== undefined && findingsMode === "summary"
          ? { findings: event.findings }
          : {}),
        ...(event.shards !== undefined ? { shards: event.shards } : {}),
      };
    case "phase":
      return {
        type: "phase",
        round: event.round,
        phase: event.phase,
        // v1：phaseKey 恒等于阶段名；消费方按它判断语义，不按 index
        phaseKey: event.phase,
        index: event.index,
        total: event.total,
        ...(event.shard !== undefined ? { shard: event.shard } : {}),
      };
    case "request":
      return event.state === "start"
        ? {
            type: "request.start",
            requestId: event.requestId,
            ...(event.shard !== undefined ? { shard: event.shard } : {}),
          }
        : {
            type: "request.end",
            requestId: event.requestId,
            durationMs: event.durationMs,
            usage: event.usage,
            ...(event.shard !== undefined ? { shard: event.shard } : {}),
          };
    case "tool":
      return event.state === "start"
        ? {
            type: "tool.start",
            name: event.name,
            ...(event.shard !== undefined ? { shard: event.shard } : {}),
          }
        : {
            type: "tool.end",
            name: event.name,
            durationMs: event.durationMs,
            ok: event.ok,
            resultChars: event.resultChars,
            resultLines: event.resultLines,
            ...(event.shard !== undefined ? { shard: event.shard } : {}),
          };
    case "skill":
      return event.state === "start"
        ? {
            type: "skill.start",
            round: event.round,
            skill: event.skill,
            ...(event.shard !== undefined ? { shard: event.shard } : {}),
          }
        : {
            type: "skill.end",
            round: event.round,
            skill: event.skill,
            status: event.status,
            requestCount: event.requestCount,
            toolCallCount: event.toolCallCount,
            durationMs: event.durationMs,
            ...(event.shard !== undefined ? { shard: event.shard } : {}),
          };
    default:
      return null;
  }
}

/**
 * 业务 tool 是否值得重试（ADR-0050）：只认瞬时故障。
 *
 * - `transport`：DNS / 拒绝连接 / 超时 / 连接中断（`transport.ts` 把
 *   `TimeoutError` / `AbortError` 也归到这一类）；
 * - `http-status` 且 5xx：服务端自身故障；
 * - 其余一律不重试：`server-error`（JSON-RPC 业务错误，如 tool 不存在）、
 *   `no-response` / `invalid-*` / `bad-tool-result` 等确定性失败重试不会变好。
 */
function isRetryableTaskFailure(error: unknown): boolean {
  if (!(error instanceof ProtocolError)) {
    return false;
  }
  if (error.code === "transport") {
    return true;
  }
  return error.code === "http-status" && error.status !== undefined && error.status >= 500;
}

function combineSignal(signal: AbortSignal, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return typeof AbortSignal.any === "function" ? AbortSignal.any([signal, timeout]) : timeout;
}

function sleep(ms: number, keepAlive = false): Promise<void> {
  return new Promise((resolve) => {
    const handle = setTimeout(resolve, ms);
    // flush 的轮询必须保活（调用方 await 期间进程不能退出）；
    // 重试退避用 unref，避免拖住收尾
    if (!keepAlive) {
      handle.unref?.();
    }
  });
}

/** 失败原因截断：不把服务端长消息灌进 stderr 日志（与 describeReportFailure 同档） */
function truncate(text: string, max = 160): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}
