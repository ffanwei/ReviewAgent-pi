import {
  closeSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import path from "node:path";

/**
 * 统一检视会话记录（Unified Review Session, URS）：一次逻辑检视调用一个
 * `runs/session-<aggRunId>.jsonl` 文件，逐事件一行、自包含、可追加。
 *
 * 本模块只负责「事件模型 + 原子/追加文件写入 + 进程级 sink」，不承担具体
 * 语义采集；采集点通过 `sessionEmit` / `sessionStartSpan` /
 * `sessionAddTranscript` 写入。没有安装 sink 时全部为空操作（测试 / 内核直调
 * 零行为变化）。
 */

export const SESSION_RECORD_SCHEMA_VERSION = 1;
export const SESSION_RECORD_KIND = "review-session";
export const SESSION_RECORD_EXTENSION = ".jsonl";

export interface SessionRecordMetaBase {
  readonly kind: typeof SESSION_RECORD_KIND;
  readonly schemaVersion: typeof SESSION_RECORD_SCHEMA_VERSION;
  readonly generatedBy?: Readonly<Record<string, unknown>>;
  readonly taskId?: string;
  readonly caseId?: string;
  readonly source?: "mr" | "repo-scan" | string;
  readonly command?: string;
  readonly repo?: Readonly<Record<string, unknown>>;
  readonly model?: Readonly<Record<string, unknown>>;
  readonly config?: Readonly<Record<string, unknown>>;
  readonly startedAt?: number;
  readonly [key: string]: unknown;
}

export interface SessionEventFields {
  readonly sessionId?: string | null | undefined;
  readonly parentSessionId?: string | null | undefined;
  readonly site?: string | undefined;
  readonly skill?: string | undefined;
  readonly round?: number | undefined;
  readonly phase?: string | undefined;
  readonly shard?: number | undefined;
  readonly group?: string | undefined;
  readonly attempt?: number | undefined;
  readonly slot?: number | undefined;
  readonly requestId?: number | undefined;
  readonly requestKey?: string | undefined;
  readonly attemptNo?: number | undefined;
  readonly replay?: number | undefined;
  readonly overflowRetry?: number | undefined;
  readonly spanId?: string | undefined;
  readonly parentSpanId?: string | undefined;
  readonly candidateId?: string | undefined;
  readonly findingId?: string | undefined;
  readonly path?: string | undefined;
  readonly ts?: number | undefined;
  readonly [key: string]: unknown;
}

export interface SessionSink {
  /** 追加一条会话头（info 为 OpenCode 风格超集 + 扩展字段）。 */
  addSession(info: object, extras?: Readonly<Record<string, unknown>>): void;
  /** 把一份原生转录的消息逐条写成 `message` 事件（messageId 稳定）。 */
  addTranscript(
    content: {
      readonly info: object;
      readonly messages: readonly unknown[];
    },
    extras?: Readonly<Record<string, unknown>>,
  ): void;
  /** 写一条事件；返回 eventId。 */
  emit(kind: string, payload?: unknown, fields?: SessionEventFields): string;
  /** 写 span.start，返回 spanId。 */
  startSpan(
    name: string,
    fields?: SessionEventFields,
    payload?: unknown,
  ): string;
  /** 写 span.end；不存在的 spanId 会被忽略。 */
  endSpan(spanId: string, extra?: Readonly<Record<string, unknown>>): void;
  /** 首次模型请求确定 runId 后调用；文件命名 / 元信息首行在此落盘。 */
  attachRunId(runId: string, extraMeta?: Readonly<Record<string, unknown>>): void;
  hasRunId(): boolean;
  runId(): string | undefined;
  /** 统一文件绝对路径（尚未 attachRunId 时为 undefined）。 */
  filePath(): string | undefined;
  /** 相对 runs 目录的 POSIX 文件名（尚未 attachRunId 时为 undefined）。 */
  sessionFile(): string | undefined;
  /** 收尾：写 snapshot + run.end，关闭文件。 */
  finalize(options: SessionFinalizeOptions): string | undefined;
}

export interface SessionFinalizeOptions {
  readonly runId?: string;
  readonly status: "succeeded" | "failed" | "skipped" | "aborted";
  readonly error?: unknown;
  readonly snapshot?: unknown;
  readonly finishedAt?: number;
  readonly totals?: unknown;
  readonly extraMeta?: Readonly<Record<string, unknown>>;
}

export interface UnifiedSessionCollectorOptions {
  /** 正式文件落盘的 runs 目录（`<tasks>/<taskId>/runs`）。 */
  readonly runsDir: string;
  readonly meta: SessionRecordMetaBase;
  readonly now?: () => number;
  /** 临时文件名（未 attachRunId 前缓冲；缺省内存缓冲，不落临时文件）。 */
  readonly writeImmediately?: boolean;
}

interface BufferedLine {
  readonly text: string;
}

const pad6 = (value: number): string => String(value).padStart(6, "0");

function stringifyError(error: unknown): { name: string; message: string; stack?: string } {
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      ...(error.stack !== undefined ? { stack: error.stack } : {}),
    };
  }
  return { name: "Error", message: String(error) };
}

/**
 * 统一检视会话收集器：在 attachRunId 之前把事件缓冲在内存；首次请求确定
 * runId 后创建 `runs/session-<runId>.jsonl`（meta 首行 + 回放缓冲事件），
 * 之后每条事件同步追加（`writeSync`），进程崩溃也保留已完成部分。
 */
export class UnifiedSessionCollector implements SessionSink {
  private readonly runsDir: string;
  private readonly baseMeta: SessionRecordMetaBase;
  private readonly now: () => number;
  private readonly buffered: BufferedLine[] = [];
  private readonly spans = new Map<
    string,
    { readonly name: string; readonly startedAt: number; readonly fields: SessionEventFields }
  >();
  // meta 首行固定占用 seq=0 / ev-000000，事件与尾行从 1 开始，保证全文件严格递增且不撞号。
  private seq = 1;
  private spanSeq = 0;
  private fd: number | null = null;
  private attachedRunId: string | undefined;
  private attachedPath: string | undefined;
  private closed = false;

  constructor(options: UnifiedSessionCollectorOptions) {
    this.runsDir = path.resolve(options.runsDir);
    this.baseMeta = options.meta;
    this.now = options.now ?? Date.now;
  }

  runId(): string | undefined {
    return this.attachedRunId;
  }

  hasRunId(): boolean {
    return this.attachedRunId !== undefined;
  }

  filePath(): string | undefined {
    return this.attachedPath;
  }

  sessionFile(): string | undefined {
    return this.attachedPath === undefined ? undefined : path.basename(this.attachedPath);
  }

  attachRunId(runId: string, extraMeta?: Readonly<Record<string, unknown>>): void {
    if (this.closed || this.attachedRunId !== undefined) {
      return;
    }
    if (runId.trim() === "") {
      return;
    }
    mkdirSync(this.runsDir, { recursive: true });
    const target = path.join(this.runsDir, `session-${runId}${SESSION_RECORD_EXTENSION}`);
    const temp = `${target}.${String(process.pid)}.tmp`;
    let fd: number;
    try {
      fd = openSync(temp, "w");
    } catch {
      return;
    }
    const metaLine = this.buildMetaLine(runId, extraMeta);
    try {
      writeSync(fd, `${JSON.stringify(metaLine)}\n`, null, "utf8");
      for (const line of this.buffered) {
        writeSync(fd, line.text, null, "utf8");
      }
      this.buffered.length = 0;
      closeSync(fd);
      renameSync(temp, target);
      fd = openSync(target, "a");
    } catch {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
      rmSync(temp, { force: true });
      return;
    }
    this.attachedRunId = runId;
    this.attachedPath = target;
    this.fd = fd;
  }

  private buildMetaLine(
    runId: string,
    extraMeta?: Readonly<Record<string, unknown>>,
  ): Record<string, unknown> {
    const ts = this.baseMeta.startedAt ?? this.now();
    return {
      type: "meta",
      seq: 0,
      eventId: "ev-000000",
      ts,
      ...this.baseMeta,
      ...(extraMeta ?? {}),
      runId,
    };
  }

  private nextSeq(): number {
    const seq = this.seq;
    this.seq += 1;
    return seq;
  }

  private writeRaw(line: Record<string, unknown>): void {
    const text = `${JSON.stringify(line)}\n`;
    if (this.fd !== null) {
      try {
        writeSync(this.fd, text, null, "utf8");
      } catch {
        // 落盘失败不改变检视结果；后续事件仍尝试写入。
      }
      return;
    }
    if (!this.closed) {
      this.buffered.push({ text });
    }
  }

  private emitLine(
    type: "event" | "session" | "snapshot" | "run.end",
    fields: Record<string, unknown>,
  ): string {
    const seq = this.nextSeq();
    const eventId = `ev-${pad6(seq)}`;
    const ts = typeof fields["ts"] === "number" ? fields["ts"] : this.now();
    const line = {
      type,
      seq,
      eventId,
      ts,
      ...fields,
    };
    this.writeRaw(line);
    return eventId;
  }

  addSession(
    info: object,
    extras?: Readonly<Record<string, unknown>>,
  ): void {
    const infoObj = info as Record<string, unknown>;
    this.emitLine("session", {
      ...(extras ?? {}),
      info: infoObj,
      ts:
        typeof (infoObj["time"] as { created?: unknown } | undefined)?.created === "number"
          ? (infoObj["time"] as { created: number }).created
          : this.now(),
    });
  }

  addTranscript(
    content: {
      readonly info: object;
      readonly messages: readonly unknown[];
    },
    extras?: Readonly<Record<string, unknown>>,
  ): void {
    const info = content.info as Record<string, unknown>;
    const sessionId = String(info["id"] ?? "");
    this.addSession(info, extras);
    const parentSessionId =
      typeof extras?.["parentSessionId"] === "string"
        ? (extras["parentSessionId"] as string)
        : undefined;
    content.messages.forEach((message, index) => {
      const obj = message as Record<string, unknown>;
      const responseId = typeof obj["responseId"] === "string" ? obj["responseId"] : undefined;
      const messageId = responseId ?? `msg-${sessionId}-${String(index)}`;
      const ts =
        typeof obj["timestamp"] === "number"
          ? (obj["timestamp"] as number)
          : this.now();
      this.emitLine("event", {
        kind: "message",
        sessionId,
        ...(parentSessionId !== undefined ? { parentSessionId } : {}),
        ...extras,
        messageId,
        messageIndex: index,
        message: obj,
        ts,
      });
    });
  }

  emit(kind: string, payload?: unknown, fields?: SessionEventFields): string {
    const { ts: fieldTs, ...rest } = fields ?? {};
    return this.emitLine("event", {
      kind,
      ...rest,
      ...(payload !== undefined ? { payload } : {}),
      ...(fieldTs !== undefined ? { ts: fieldTs } : {}),
    });
  }

  startSpan(
    name: string,
    fields?: SessionEventFields,
    payload?: unknown,
  ): string {
    this.spanSeq += 1;
    const spanId = `sp-${pad6(this.spanSeq)}`;
    const ts = fields?.ts ?? this.now();
    const { ts: _ignored, ...rest } = fields ?? {};
    this.spans.set(spanId, {
      name,
      startedAt: ts,
      fields: rest,
    });
    this.emitLine("event", {
      kind: "span.start",
      ...rest,
      spanId,
      name,
      ...(payload !== undefined ? { payload } : {}),
      ts,
    });
    return spanId;
  }

  endSpan(spanId: string, extra?: Readonly<Record<string, unknown>>): void {
    const span = this.spans.get(spanId);
    const ts = this.now();
    this.spans.delete(spanId);
    if (span === undefined) {
      this.emitLine("event", {
        kind: "span.end",
        spanId,
        ...(extra ?? {}),
        ts,
      });
      return;
    }
    const { ts: extraTs, ...restExtra } = extra ?? {};
    this.emitLine("event", {
      kind: "span.end",
      ...span.fields,
      ...restExtra,
      spanId,
      name: span.name,
      startedAt: span.startedAt,
      durationMs: Math.max(0, ts - span.startedAt),
      ...(extraTs !== undefined ? { ts: extraTs } : {}),
      ts: extraTs ?? ts,
    });
  }

  finalize(options: SessionFinalizeOptions): string | undefined {
    if (this.closed) {
      return this.attachedPath;
    }
    if (!this.hasRunId() && options.runId !== undefined) {
      this.attachRunId(options.runId, options.extraMeta);
    }
    if (!this.hasRunId()) {
      this.closed = true;
      return undefined;
    }
    if (options.snapshot !== undefined) {
      const seq = this.nextSeq();
      this.writeRaw({
        type: "snapshot",
        seq,
        eventId: `ev-${pad6(seq)}`,
        ts: this.now(),
        ...(typeof options.snapshot === "object" && options.snapshot !== null
          ? (options.snapshot as Record<string, unknown>)
          : { value: options.snapshot }),
      });
    }
    const finishedAt = options.finishedAt ?? this.now();
    const seq = this.nextSeq();
    this.writeRaw({
      type: "run.end",
      seq,
      eventId: `ev-${pad6(seq)}`,
      ts: finishedAt,
      runId: this.attachedRunId,
      status: options.status,
      ...(options.error !== undefined ? { error: stringifyError(options.error) } : {}),
      ...(options.totals !== undefined ? { totals: options.totals } : {}),
    });
    this.closed = true;
    if (this.fd !== null) {
      try {
        closeSync(this.fd);
      } catch {
        // ignore
      }
      this.fd = null;
    }
    return this.attachedPath;
  }
}

// ---------------------------------------------------------------------------
// 进程级 sink（与 request-timeline / one-shot lifecycle 同形：缺省 null = 空操作）
// ---------------------------------------------------------------------------

let activeSink: SessionSink | null = null;

export function setSessionRecordSink(sink: SessionSink | null): void {
  activeSink = sink;
}

export function getSessionRecordSink(): SessionSink | null {
  return activeSink;
}

export function sessionEmit(
  kind: string,
  payload?: unknown,
  fields?: SessionEventFields,
): string | undefined {
  return activeSink?.emit(kind, payload, fields);
}

export function sessionAddSession(
  info: object,
  extras?: Readonly<Record<string, unknown>>,
): void {
  activeSink?.addSession(info, extras);
}

export function sessionAddTranscript(
  content: {
    readonly info: object;
    readonly messages: readonly unknown[];
  },
  extras?: Readonly<Record<string, unknown>>,
): void {
  activeSink?.addTranscript(content, extras);
}

export function sessionStartSpan(
  name: string,
  fields?: SessionEventFields,
  payload?: unknown,
): string | undefined {
  return activeSink?.startSpan(name, fields, payload);
}

export function sessionEndSpan(
  spanId: string | undefined,
  extra?: Readonly<Record<string, unknown>>,
): void {
  if (spanId !== undefined) {
    activeSink?.endSpan(spanId, extra);
  }
}

export function sessionAttachRunId(
  runId: string,
  extraMeta?: Readonly<Record<string, unknown>>,
): void {
  activeSink?.attachRunId(runId, extraMeta);
}

/** 测试 / 清理辅助：当前 sink 的 sessionFile（无 sink 返回 undefined）。 */
export function activeSessionFile(): string | undefined {
  return activeSink?.sessionFile();
}

/** 生成 runId 格式的时间戳（与 buildRunId 同形，供跳过路径复用）。 */
export function sessionRunIdFromDate(date: Date): string {
  const [day, rest] = date.toISOString().split("T");
  const [time, ms] = (rest ?? "").replace("Z", "").split(".");
  return `${(day ?? "").replace(/-/g, "")}_${(time ?? "").replace(/:/g, "")}_${ms ?? "000"}`;
}
