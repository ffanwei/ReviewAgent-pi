import { cp } from "node:fs/promises";
import { resolve } from "node:path";

import { loadConfig } from "../shared/config.js";
import { exportSessionHtml } from "../export/session-html.js";
import { exportSessions } from "../export/session-export.js";
import { TRACE_DIR, runsDirOf } from "../export/trace-export.js";
import type { ExportCliArgs } from "./args.js";

/**
 * `review-pi export`（ADR-0036）：不依赖配置、不需要 apiKey、不调用模型。
 * stdout 只输出一行路径（逗号 + 空格分隔，主会话在前），便于 shell 直接当作
 * 单个字符串消费。
 *
 * tasks 根（ADR-0137）：cwd 索引里已有绝对 `tasksDir`，常见路径完全不受影响；
 * 只有 `--taskId` 反推、且没有显式 `--tasks-dir` 时，才 best-effort 读取
 * 配置的 `tasksDir`（读失败 / 缺文件 = 按缺省根，绝不让 export 失败）。
 *
 * `--trace <dir>`（ADR-0074）：trace 已在 run 时默认落盘到 `<runs>/opencode-trace/`，
 * 这里只把它复制到 `<dir>`（供 zip 后喂给 opencode-trace-viewer import）。
 *
 * `--html`：把统一检视会话 JSONL 生成单文件 HTML 回放页（内嵌原始 JSONL），
 * 缺省写到 `runs/<taskId>_session.html`，`--path <dir>` 改为写到目标目录。
 *
 * 复制 / 生成失败、索引或任务缺失由导出模块抛人话错误，主缝统一 exit 1。
 */
export async function runExportCommand(args: ExportCliArgs): Promise<number> {
  // 只有 `--taskId` 反推才需要 tasks 根；索引路径全程零配置读取。
  const configTasksDir = args.taskId !== undefined ? readConfigTasksDir() : undefined;
  if (args.traceDir !== undefined) {
    return runTraceExport(args, configTasksDir);
  }
  if (args.html === true) {
    const result = await exportSessionHtml({
      cwd: process.cwd(),
      ...(args.taskId !== undefined ? { taskId: args.taskId } : {}),
      ...(args.tasksDir !== undefined ? { tasksDir: args.tasksDir } : {}),
      ...(configTasksDir !== undefined ? { configTasksDir } : {}),
      ...(args.destPath !== undefined ? { destPath: args.destPath } : {}),
    });
    process.stdout.write(`${result.output}\n`);
    return 0;
  }
  const result = await exportSessions({
    cwd: process.cwd(),
    ...(args.taskId !== undefined ? { taskId: args.taskId } : {}),
    ...(args.tasksDir !== undefined ? { tasksDir: args.tasksDir } : {}),
    ...(configTasksDir !== undefined ? { configTasksDir } : {}),
    ...(args.destPath !== undefined ? { destPath: args.destPath } : {}),
    ...(args.jsonl === true ? { requireUnified: true } : {}),
    ...(args.native !== undefined ? { native: args.native } : {}),
    ...(args.opencode !== undefined ? { opencode: args.opencode } : {}),
  });
  process.stdout.write(`${result.returned.join(", ")}\n`);
  return 0;
}

/**
 * best-effort 读取配置里的 tasks 根（ADR-0137）：export 的既有契约是
 * 「没有配置也能用」，因此任何装载错误都静默回落到缺省根，不改变退出码。
 */
function readConfigTasksDir(): string | undefined {
  try {
    return loadConfig({}).config.tasksDir ?? undefined;
  } catch {
    return undefined;
  }
}

/** `--trace <dir>`：复制 run 时已落盘的 `<runs>/opencode-trace/` 到目标目录 */
async function runTraceExport(
  args: ExportCliArgs,
  configTasksDir: string | undefined,
): Promise<number> {
  const { sources } = await exportSessions({
    cwd: process.cwd(),
    ...(args.taskId !== undefined ? { taskId: args.taskId } : {}),
    ...(args.tasksDir !== undefined ? { tasksDir: args.tasksDir } : {}),
    ...(configTasksDir !== undefined ? { configTasksDir } : {}),
    native: true,
  });
  const main = sources.find((file) => !file.includes("-skill-"));
  if (main === undefined) {
    throw new Error("没有主会话转录，无法定位 trace 目录");
  }
  const traceDir = resolve(runsDirOf(main), TRACE_DIR);
  const dest = resolve(args.traceDir!);
  await cp(traceDir, dest, { recursive: true });
  process.stdout.write(`${dest}\n`);
  return 0;
}