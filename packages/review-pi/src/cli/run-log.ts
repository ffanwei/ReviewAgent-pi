import { closeSync, mkdirSync, openSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";

import { currentLogScope, SCOPE_LOG_FILENAME, setScopeLogOpener, type RunLogScope } from "../observability/log-scope.js";
import { REVIEW_PI_VERSION } from "../shared/version.js";

/**
 * 运行日志（`review-pi.log`）：把 CLI 的 stderr 全量镜像到
 * `<tasks 根>/<taskId>/runs/`——与 `session-<runId>.json` 转录同目录，
 * 生产环境拿不到 stderr 时仍可事后看清「哪一步失败、原因是什么」。
 *
 * 纪律：
 * - **旁路**：日志打开 / 写入失败绝不影响检视与退出码；
 * - 日志头写产品版本（ADR-0079）：拿回 `review-pi.log` 即知装的是哪一版；
 * - stderr 全量镜像（进度、告警、降级原因都在里面），镜像本身不改原文；
 * - **文件侧**每行加 `时间戳 + 相对耗时 + 级别 + 作用域`（B-02）：并行分片的
 *   行序不再只能靠肉眼猜；**stderr 侧非 TTY 同样加前缀**（O-02 方案 B：
 *   生产 / CI 被管道采集时可直接排序、过滤；TTY 保持原样，交互体验不变）；
 * - **分片 / 分组日志分离**（B-02）：当执行器用 `runWithLogScope` 包住一片 /
 *   一组时，作用域内的行只写该作用域自己的 `review-pi.log`（分片在
 *   `runs/shards/sNN/run-…/`、全仓组在 `runs/groups/<slug>/attempt-<NN>/`），顶层日志保留
 *   调度、汇总、跨片错误与收尾账本；作用域文件打不开时回落到顶层日志，
 *   保证内容不丢；
 * - 另提供 `detail()`：只落日志、不上 stderr——未捕获异常的完整堆栈走这里；
 * - 同步写（`writeSync`）：进程异常退出 / `exitGracefully` 时已落盘，无需刷缓冲；
 * - 每次 run 截断重写（文件名固定，内容对应当前这次运行）。
 */

/** 日志文件名（与 session 转录同目录：`<tasks 根>/<taskId>/runs/`） */
export const RUN_LOG_FILENAME = SCOPE_LOG_FILENAME;

/** 同时保持打开的作用域日志句柄上限（超出的按最久未写关闭，下次追加打开） */
const MAX_OPEN_SCOPE_FILES = 16;

export interface RunLogOptions {
  /** 写入日志头的任务 id（缺省不写该行） */
  readonly taskId?: string;
  /** 时钟注入（测试用；缺省 `new Date()`） */
  readonly now?: () => Date;
  /**
   * stderr 事件行前缀（O-02，方案 B）：`<ISO> +Xs LEVEL [scope] 原文`。
   *
   * 缺省按 TTY 自动判定：**非 TTY 开启**（生产 / CI / 被 Java 管道采集），
   * TTY 关闭（保持交互终端的 `\r` 状态行与原有观感）。测试可显式覆盖。
   */
  readonly stderrPrefix?: boolean;
}

export interface RunLog {
  /** 日志文件的绝对路径 */
  readonly path: string;
  /** 只写日志、不上 stderr（未捕获异常的堆栈等详情） */
  detail(text: string): void;
  /** 关闭日志：恢复 `process.stderr.write` 并释放文件描述符（可重复调用） */
  close(): void;
}

/**
 * 打开运行日志并挂上 stderr 镜像。目录不存在时递归创建。
 * 打开失败直接抛错，由调用方降级为「不写日志、继续检视」。
 */
export function openRunLog(dir: string, options: RunLogOptions = {}): RunLog {
  mkdirSync(dir, { recursive: true });
  const filePath = join(dir, RUN_LOG_FILENAME);
  const fd = openSync(filePath, "w");
  const now = options.now ?? (() => new Date());
  const startedAt = now();
  writeSync(
    fd,
    [
      "# review-pi run log",
      `# version: ${REVIEW_PI_VERSION}`,
      `# startedAt: ${startedAt.toISOString()}`,
      ...(options.taskId !== undefined ? [`# taskId: ${options.taskId}`] : []),
      "",
    ].join("\n"),
  );

  const rawWrite = process.stderr.write;
  let closed = false;
  let pending = "";
  // stderr 侧独立缓冲（O-02）：不能与文件侧 pending 共用，否则 detail() 的
  // 堆栈半行会与 stderr 的半行串在一起。
  const stderrPrefix = options.stderrPrefix ?? process.stderr.isTTY !== true;
  let stderrPending = "";
  const stderrCallbacks: Array<() => void> = [];

  /** 已写过的作用域文件（首次 truncate，之后 append——保留同 attempt 的重试过程） */
  const writtenScopeFiles = new Set<string>();
  /** 打开失败的作用域文件：不再重试，内容回落到顶层日志 */
  const failedScopeFiles = new Set<string>();
  /** 作用域文件句柄（Map 插入序当 LRU；重复写入时删了重插） */
  const scopeHandles = new Map<string, number>();

  /** 文件侧单行前缀：时间戳 + 相对耗时 + 级别 + 作用域 */
  function prefixLine(line: string, scope: RunLogScope | undefined): string {
    if (line.length === 0) {
      return "";
    }
    const at = now();
    const elapsed = Math.max(0, at.getTime() - startedAt.getTime());
    const level = levelOf(line);
    const tag = scopeTagOf(line, scope);
    return `${at.toISOString()} +${(elapsed / 1000).toFixed(3)}s ${level} ${tag}${line}`;
  }

  /** 作用域文件首次打开时写头（与顶层日志同样的版本信息 + 作用域标签） */
  function scopeHeader(scope: RunLogScope): string {
    return [
      "# review-pi scope log",
      `# version: ${REVIEW_PI_VERSION}`,
      `# scope: ${scope.label}`,
      `# startedAt: ${now().toISOString()}`,
      "",
    ].join("\n");
  }

  function evictScopeHandles(): void {
    while (scopeHandles.size > MAX_OPEN_SCOPE_FILES) {
      const oldest = scopeHandles.keys().next();
      if (oldest.done === true) {
        return;
      }
      const handle = scopeHandles.get(oldest.value);
      scopeHandles.delete(oldest.value);
      if (handle !== undefined) {
        try {
          closeSync(handle);
        } catch {
          // 旁路：关闭失败不影响后续写入
        }
      }
    }
  }

  /** 取作用域文件句柄（懒打开）；打不开返回 undefined，由调用方回落到顶层日志 */
  function scopeHandle(scope: RunLogScope): number | undefined {
    if (failedScopeFiles.has(scope.file)) {
      return undefined;
    }
    const existing = scopeHandles.get(scope.file);
    if (existing !== undefined) {
      // 刷新 LRU：删了重插
      scopeHandles.delete(scope.file);
      scopeHandles.set(scope.file, existing);
      return existing;
    }
    try {
      mkdirSync(dirname(scope.file), { recursive: true });
      const first = !writtenScopeFiles.has(scope.file);
      const handle = openSync(scope.file, first ? "w" : "a");
      writtenScopeFiles.add(scope.file);
      if (first) {
        try {
          writeSync(handle, scopeHeader(scope));
        } catch {
          // 头写失败不算打开失败：正文仍可写
        }
      }
      scopeHandles.set(scope.file, handle);
      evictScopeHandles();
      return handle;
    } catch {
      failedScopeFiles.add(scope.file);
      return undefined;
    }
  }

  /** 写一行到作用域文件；成功返回 true，失败返回 false（调用方写顶层日志） */
  function writeScopeLine(text: string, scope: RunLogScope): boolean {
    const handle = scopeHandle(scope);
    if (handle === undefined) {
      return false;
    }
    try {
      writeSync(handle, `${text}\n`);
      return true;
    } catch {
      scopeHandles.delete(scope.file);
      try {
        closeSync(handle);
      } catch {
        // 旁路
      }
      failedScopeFiles.add(scope.file);
      return false;
    }
  }

  /** 按当前异步作用域决定落点：作用域内只写分片 / 分组日志，否则写顶层日志 */
  function emitLine(line: string): void {
    const scope = currentLogScope();
    const text = prefixLine(line, scope);
    if (scope !== undefined && writeScopeLine(text, scope)) {
      return;
    }
    writeSync(fd, `${text}\n`);
  }

  /** 把一段可能不完整的文本按行加前缀后写入；未换行部分留到下一次 */
  function writePrefixed(text: string): void {
    const body = pending + text;
    const lines = body.split("\n");
    pending = lines.pop() ?? "";
    for (const line of lines) {
      emitLine(line);
    }
  }

  /** `write(text, encoding?, callback?)` 里的回调（Node 两种签名都支持） */
  function callbackOf(args: readonly unknown[]): (() => void) | undefined {
    const candidate = args.length >= 3 ? args[2] : args[1];
    return typeof candidate === "function" ? (candidate as () => void) : undefined;
  }

  /**
   * O-02：stderr 侧按行加前缀后写原流。与文件侧独立缓冲；TTY 的 `\r`
   * 状态行（不含换行的重绘）原样放行，避免破坏终端。
   */
  function writeStderrPrefixed(text: string, args: unknown[]): boolean {
    if (text.startsWith("\r") && !text.includes("\n")) {
      return (rawWrite as (...inner: unknown[]) => boolean).apply(process.stderr, args);
    }
    stderrPending += text;
    const lines = stderrPending.split("\n");
    stderrPending = lines.pop() ?? "";
    const callback = callbackOf(args);
    if (lines.length === 0) {
      if (callback !== undefined) {
        stderrCallbacks.push(callback);
      }
      return true;
    }
    const scope = currentLogScope();
    const out = lines
      .map((line) => {
        const clean = line.endsWith("\r") ? line.slice(0, -1) : line;
        return `${prefixLine(clean, scope)}\n`;
      })
      .join("");
    const stored = stderrCallbacks.splice(0);
    const done = (): void => {
      for (const pendingCallback of stored) {
        pendingCallback();
      }
      callback?.();
    };
    return (rawWrite as (...inner: unknown[]) => boolean).call(process.stderr, out, done);
  }

  const tee = ((...args: unknown[]): boolean => {
    const chunk = args[0];
    let text: string | undefined;
    if (!closed) {
      try {
        if (typeof chunk === "string") {
          text = chunk;
        } else if (chunk instanceof Uint8Array) {
          text = Buffer.from(chunk).toString("utf8");
        }
      } catch {
        // 日志是旁路：解码失败按原样透传
      }
      if (text !== undefined) {
        try {
          writePrefixed(text);
        } catch {
          // 日志是旁路：写失败绝不影响正常 stderr 输出
        }
        if (stderrPrefix) {
          try {
            return writeStderrPrefixed(text, args);
          } catch {
            // 前缀失败时回落到原样透传，保证 stderr 不丢
          }
        }
      }
    }
    return (rawWrite as (...inner: unknown[]) => boolean).apply(process.stderr, args);
  }) as typeof process.stderr.write;

  process.stderr.write = tee;
  // 进入分片 / 分组作用域时预打开对应日志文件（B-02）：即使该片没有任何
  // stderr 输出，也留下带作用域标签的日志头，证明「这片跑过」。
  const releaseScopeOpener = setScopeLogOpener((scope) => {
    scopeHandle(scope);
  });

  return {
    path: filePath,
    detail(text: string): void {
      if (closed) {
        return;
      }
      try {
        writePrefixed(text);
      } catch {
        // 同上：旁路
      }
    },
    close(): void {
      if (closed) {
        return;
      }
      closed = true;
      releaseScopeOpener();
      if (pending.length > 0) {
        try {
          emitLine(pending);
        } catch {
          // 旁路
        }
        pending = "";
      }
      if (stderrPending.length > 0) {
        try {
          const scope = currentLogScope();
          const clean = stderrPending.endsWith("\r")
            ? stderrPending.slice(0, -1)
            : stderrPending;
          (rawWrite as (...inner: unknown[]) => boolean).call(
            process.stderr,
            prefixLine(clean, scope),
          );
        } catch {
          // 旁路
        }
        stderrPending = "";
      }
      for (const pendingCallback of stderrCallbacks.splice(0)) {
        try {
          pendingCallback();
        } catch {
          // 旁路：回调失败不影响关闭
        }
      }
      for (const handle of scopeHandles.values()) {
        try {
          closeSync(handle);
        } catch {
          // 旁路
        }
      }
      scopeHandles.clear();
      if (process.stderr.write === tee) {
        process.stderr.write = rawWrite;
      }
      try {
        closeSync(fd);
      } catch {
        // 旁路
      }
    },
  };
}

function levelOf(line: string): "ERROR" | "WARN" | "INFO" {
  if (/失败|错误|异常|超时|timeout|error|failed|fatal/i.test(line)) {
    return "ERROR";
  }
  if (/告警|警告|降级|warn/i.test(line)) {
    return "WARN";
  }
  return "INFO";
}

/**
 * 作用域：已有 `[sN/M]` / `[skill:name]` / `[repo-review]` 前缀的行直接沿用；
 * 其余普通行补当前作用域标签（分片 `[s1/2]`、全仓组 `[group 3]`），
 * 作用域外补 `[task]`。只加在文件侧，stderr 原样。
 */
function scopeTagOf(line: string, scope: RunLogScope | undefined): string {
  if (
    /^\[s\d+\/\d+\]/.test(line) ||
    /^\[skill:[^\]]+\]/.test(line) ||
    /^\[repo-review\]/.test(line)
  ) {
    return "";
  }
  return scope === undefined ? "[task] " : `[${scope.label}] `;
}
