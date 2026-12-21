import { lstat, readdir, readFile, realpath, rm } from "node:fs/promises";
import { isAbsolute, join, parse as parsePath, relative, resolve } from "node:path";

import { CONFIG_DIR_NAME, homeDirectory, type ResolvedConfig } from "../shared/config.js";
import {
  checkTaskId,
  PREFERRED_TASKS_ROOT,
  resolveTasksRoot,
  TASKS_DIR_NAME,
} from "../shared/tasks-dir.js";
import type { CleanCliArgs } from "./args.js";

/**
 * `review-pi clean`（ADR-0138）：tasks 目录清理。
 *
 * 纪律：
 * - **缺省 dry-run**，`--apply` 才删；
 * - 只处理根的直接子目录，且必须「看起来是任务目录」（有 `runs/` 或 `job.json`）；
 * - 不跟随符号链接；根 / 任务路径必须留在根内；
 * - `job.json` 状态为 `running` 的任务永不删除；
 * - 单条失败不中断，最后汇总并以非零退出码报告。
 *
 * 删除单位：
 * - 缺省 = 整个 `<root>/<taskId>/`；
 * - `--only-logs` = 只删 `session-*.json(l)`、`opencode/`、`opencode-trace/`，
 *   保留 `run.json` / `reviews_*.json` / `mcp.json` / `audit/`。
 */

export async function runCleanCommand(
  args: CleanCliArgs,
  config: ResolvedConfig,
): Promise<number> {
  const now = Date.now();
  const { roots, missing } = await resolveRoots(args, config);

  const errors: string[] = [];
  const warnings: string[] = [];
  const skipped: Array<{ readonly path: string; readonly reason: string }> = [];
  const tasksByRoot = new Map<string, TaskInfo[]>();
  for (const root of roots) {
    tasksByRoot.set(root, await scanRoot(root, args.onlyLogs === true, errors, warnings));
  }
  const allTasks = [...tasksByRoot.values()].flat();

  const selected: TaskInfo[] = [];
  if (args.tasks !== undefined && args.tasks.length > 0) {
    // 定向模式：先整体校验，避免删掉一部分后才发现某个 id 不存在。
    const found = new Set(allTasks.map((task) => task.taskId));
    const missingTaskIds = args.tasks.filter((id) => !found.has(id));
    if (missingTaskIds.length > 0) {
      throw new Error(
        `未找到任务：${missingTaskIds.join(", ")}（根：${roots.join(", ")}）`,
      );
    }
    const wanted = new Set(args.tasks);
    for (const task of allTasks) {
      if (!wanted.has(task.taskId)) {
        continue;
      }
      const reason = task.skipReason ?? (task.jobStatus === "running" ? "job-running" : undefined);
      if (reason !== undefined) {
        skipped.push({ path: task.path, reason });
      } else {
        selected.push(task);
      }
    }
  } else {
    // 批量模式：每个根独立排序；keep-latest 保护的是「所有合法任务目录」里最新的 N 个。
    for (const infos of tasksByRoot.values()) {
      const sorted = [...infos].sort(
        (a, b) => b.activityMs - a.activityMs || a.taskId.localeCompare(b.taskId),
      );
      const protectedPaths = new Set(
        sorted.slice(0, args.keepLatest ?? 0).map((task) => task.path),
      );
      for (const task of sorted) {
        if (protectedPaths.has(task.path)) {
          continue;
        }
        const reason =
          task.skipReason ?? (task.jobStatus === "running" ? "job-running" : undefined);
        if (reason !== undefined) {
          skipped.push({ path: task.path, reason });
          continue;
        }
        if (
          args.olderThanMs !== undefined &&
          now - task.activityMs <= args.olderThanMs
        ) {
          continue;
        }
        selected.push(task);
      }
    }
  }

  const plannedBytes = selected.reduce((total, task) => total + task.bytes, 0);
  const deleted: TaskInfo[] = [];
  if (args.apply) {
    for (const task of selected) {
      try {
        await deleteTask(task, args.onlyLogs === true);
        deleted.push(task);
      } catch (error) {
        errors.push(`${task.path}: ${messageOf(error)}`);
      }
    }
  }
  const freedBytes = deleted.reduce((total, task) => total + task.bytes, 0);

  const report: CleanReport = {
    mode: args.apply ? "apply" : "dry-run",
    onlyLogs: args.onlyLogs === true,
    roots,
    ...(missing.length > 0 ? { missingRoots: missing } : {}),
    candidates: selected.map((task) => toReportTask(task, now)),
    deleted: deleted.map((task) => toReportTask(task, now)),
    skipped,
    ...(errors.length > 0 ? { errors } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
    plannedBytes,
    freedBytes,
  };

  if (args.json === true) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    for (const warning of warnings) {
      process.stderr.write(`review-pi: ${warning}\n`);
    }
    for (const error of errors) {
      process.stderr.write(`review-pi: ${error}\n`);
    }
    printHuman(report, args.quiet === true);
  }
  return errors.length > 0 ? 1 : 0;
}

interface TaskInfo {
  readonly root: string;
  readonly taskId: string;
  readonly path: string;
  /** 最近活动时间（目录 / run.json / job.json / runs 与 audit 直接子项的最大 mtime） */
  readonly activityMs: number;
  /** 本次将释放的字节数（缺省 = 整个目录；--only-logs = 只算日志类产物） */
  readonly bytes: number;
  readonly jobStatus?: string;
  /** 扫描期就确定的安全跳过原因（如 cwd 位于任务目录内） */
  readonly skipReason?: string;
  /** `--only-logs` 的删除目标（扫描期算好，apply 时直接复用） */
  readonly logTargets?: readonly LogTarget[];
}

interface LogTarget {
  readonly path: string;
  readonly bytes: number;
  readonly recursive: boolean;
}

interface CleanReport {
  readonly mode: "apply" | "dry-run";
  readonly onlyLogs: boolean;
  readonly roots: readonly string[];
  readonly missingRoots?: readonly string[];
  readonly candidates: readonly ReportedTask[];
  readonly deleted: readonly ReportedTask[];
  readonly skipped: readonly { readonly path: string; readonly reason: string }[];
  readonly errors?: readonly string[];
  readonly warnings?: readonly string[];
  readonly plannedBytes: number;
  readonly freedBytes: number;
}

interface ReportedTask {
  readonly root: string;
  readonly taskId: string;
  readonly path: string;
  readonly ageDays: number;
  readonly bytes: number;
}

function toReportTask(task: TaskInfo, now: number): ReportedTask {
  return {
    root: task.root,
    taskId: task.taskId,
    path: task.path,
    ageDays: round1((now - task.activityMs) / 86_400_000),
    bytes: task.bytes,
  };
}

// ---------------------------------------------------------------------------
// 根解析
// ---------------------------------------------------------------------------

async function resolveRoots(
  args: CleanCliArgs,
  config: ResolvedConfig,
): Promise<{ readonly roots: string[]; readonly missing: string[] }> {
  const cwd = process.cwd();
  const realCwd = await realpath(cwd).catch(() => cwd);
  const home = homeDirectory({});
  const realHome = home === undefined ? undefined : await realpath(home).catch(() => home);

  const candidates: Array<{ readonly path: string; readonly explicit: boolean }> = [];
  if (args.roots !== undefined && args.roots.length > 0) {
    // 显式根替换默认根集合；--all-known 仍可在此基础上追加两个已知根。
    for (const raw of args.roots) {
      candidates.push({ path: resolve(cwd, raw), explicit: true });
    }
  } else {
    try {
      candidates.push({
        path: resolveTasksRoot({ configTasksDir: config.tasksDir }),
        explicit: false,
      });
    } catch (error) {
      throw new Error(
        `无法解析缺省 tasks 根：${messageOf(error)}；请用 --root <dir> 指定`,
      );
    }
  }
  if (args.allKnown === true) {
    candidates.push({ path: PREFERRED_TASKS_ROOT, explicit: false });
    if (home !== undefined) {
      candidates.push({ path: join(home, CONFIG_DIR_NAME, TASKS_DIR_NAME), explicit: false });
    }
  }

  const roots: string[] = [];
  const missing: string[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    let real: string;
    try {
      real = await realpath(candidate.path);
    } catch {
      if (candidate.explicit) {
        throw new Error(`--root ${JSON.stringify(candidate.path)} 不存在或不可访问`);
      }
      missing.push(candidate.path);
      continue;
    }
    const stat = await lstat(real).catch(() => undefined);
    if (stat === undefined || !stat.isDirectory()) {
      if (candidate.explicit) {
        throw new Error(`--root ${JSON.stringify(candidate.path)} 不是目录`);
      }
      missing.push(candidate.path);
      continue;
    }
    const guard = dangerousRootReason(real, realHome, realCwd);
    if (guard !== undefined) {
      throw new Error(`拒绝清理 ${real}：${guard}`);
    }
    const key = process.platform === "win32" ? real.toLowerCase() : real;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    roots.push(real);
  }
  if (roots.length === 0) {
    throw new Error("没有可用的 tasks 根（检查 --root / 配置 tasksDir / --all-known）");
  }
  return { roots, missing };
}

function dangerousRootReason(
  root: string,
  home: string | undefined,
  cwd: string,
): string | undefined {
  if (parsePath(root).root === root) {
    return "是文件系统根目录";
  }
  if (home !== undefined) {
    if (samePath(root, home)) {
      return "是用户主目录";
    }
    if (isWithin(root, home)) {
      return "是用户主目录的祖先目录";
    }
  }
  if (samePath(root, cwd)) {
    return "是当前工作目录";
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// 扫描与删除
// ---------------------------------------------------------------------------

async function scanRoot(
  root: string,
  onlyLogs: boolean,
  errors: string[],
  warnings: string[],
): Promise<TaskInfo[]> {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    errors.push(`${root}: 无法读取（${messageOf(error)}）`);
    return [];
  }
  const cwd = process.cwd();
  const realCwd = await realpath(cwd).catch(() => cwd);
  const tasks: TaskInfo[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) {
      continue;
    }
    const taskId = entry.name;
    if (!checkTaskId(taskId).ok) {
      continue;
    }
    const taskPath = join(root, taskId);
    const dirStat = await lstat(taskPath).catch(() => undefined);
    if (dirStat === undefined || !dirStat.isDirectory() || dirStat.isSymbolicLink()) {
      continue;
    }
    const runsStat = await lstat(join(taskPath, "runs")).catch(() => undefined);
    const jobStat = await lstat(join(taskPath, "job.json")).catch(() => undefined);
    const isTask =
      (runsStat?.isDirectory() ?? false) || (jobStat?.isFile() ?? false);
    if (!isTask) {
      continue;
    }
    const jobStatus = jobStat?.isFile() ? await readJobStatus(taskPath) : undefined;
    const activityMs = await taskActivityMs(taskPath, dirStat.mtimeMs);
    const skipReason = isWithin(taskPath, realCwd) ? "cwd-inside" : undefined;
    const logTargets = onlyLogs ? await collectLogTargets(taskPath, warnings) : undefined;
    const bytes = onlyLogs
      ? (logTargets ?? []).reduce((total, target) => total + target.bytes, 0)
      : await dirBytes(taskPath, warnings);
    tasks.push({
      root,
      taskId,
      path: taskPath,
      activityMs,
      bytes,
      ...(jobStatus !== undefined ? { jobStatus } : {}),
      ...(skipReason !== undefined ? { skipReason } : {}),
      ...(logTargets !== undefined ? { logTargets } : {}),
    });
  }
  return tasks;
}

async function taskActivityMs(taskPath: string, dirMtimeMs: number): Promise<number> {
  let max = dirMtimeMs;
  const bump = async (target: string): Promise<void> => {
    const stat = await lstat(target).catch(() => undefined);
    if (stat !== undefined) {
      max = Math.max(max, stat.mtimeMs);
    }
  };
  await bump(join(taskPath, "runs", "run.json"));
  await bump(join(taskPath, "job.json"));
  for (const sub of ["runs", "audit"]) {
    const entries = await readdir(join(taskPath, sub), { withFileTypes: true }).catch(
      () => undefined,
    );
    if (entries === undefined) {
      continue;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      await bump(join(taskPath, sub, entry.name));
    }
  }
  return max;
}

async function readJobStatus(taskPath: string): Promise<string | undefined> {
  try {
    const raw = await readFile(join(taskPath, "job.json"), "utf8");
    const parsed = JSON.parse(raw) as { status?: unknown };
    return typeof parsed.status === "string" ? parsed.status : undefined;
  } catch {
    return undefined;
  }
}

async function dirBytes(dir: string, warnings: string[]): Promise<number> {
  let total = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop() as string;
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch (error) {
      warnings.push(`${current}: 无法读取（${messageOf(error)}）`);
      continue;
    }
    for (const entry of entries) {
      const target = join(current, entry.name);
      if (entry.isSymbolicLink()) {
        continue;
      }
      if (entry.isDirectory()) {
        stack.push(target);
      } else if (entry.isFile()) {
        const stat = await lstat(target).catch(() => undefined);
        if (stat?.isFile()) {
          total += stat.size;
        }
      }
    }
  }
  return total;
}

/**
 * `--only-logs` 的删除目标：`runs/` 下（含分片）的 `session-*.json(l)` 与
 * `opencode/` / `opencode-trace/` 目录。`audit/`、`run.json`、`reviews_*.json`、
 * `mcp.json`、`review-pi.log` 一律保留。
 */
async function collectLogTargets(
  taskPath: string,
  warnings: string[],
): Promise<LogTarget[]> {
  const targets: LogTarget[] = [];
  const walk = async (dir: string): Promise<void> => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        continue;
      }
      const target = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "opencode" || entry.name === "opencode-trace") {
          targets.push({
            path: target,
            bytes: await dirBytes(target, warnings),
            recursive: true,
          });
        } else {
          await walk(target);
        }
      } else if (entry.isFile() && /^session-.*\.jsonl?$/.test(entry.name)) {
        const stat = await lstat(target).catch(() => undefined);
        if (stat?.isFile()) {
          targets.push({ path: target, bytes: stat.size, recursive: false });
        }
      }
    }
  };
  await walk(join(taskPath, "runs"));
  return targets;
}

async function deleteTask(task: TaskInfo, onlyLogs: boolean): Promise<void> {
  const stat = await lstat(task.path);
  if (stat.isSymbolicLink()) {
    throw new Error("拒绝删除符号链接");
  }
  if (!isWithin(task.root, task.path)) {
    throw new Error("任务路径不在根内");
  }
  if (!onlyLogs) {
    await rm(task.path, { recursive: true, force: false });
    return;
  }
  for (const target of task.logTargets ?? []) {
    const targetStat = await lstat(target.path).catch(() => undefined);
    if (targetStat === undefined) {
      continue;
    }
    if (targetStat.isSymbolicLink()) {
      throw new Error(`拒绝删除符号链接：${target.path}`);
    }
    await rm(target.path, { recursive: target.recursive, force: true });
  }
}

// ---------------------------------------------------------------------------
// 输出
// ---------------------------------------------------------------------------

function printHuman(report: CleanReport, quiet: boolean): void {
  const lines: string[] = [];
  const modeLabel = report.mode === "apply" ? "apply" : "dry-run";
  const deletedCount = report.deleted.length;
  const summary =
    report.mode === "apply"
      ? `${report.roots.length} 个根，${report.candidates.length} 个候选，已删 ${deletedCount} 个，释放 ${formatBytes(report.freedBytes)}`
      : `${report.roots.length} 个根，${report.candidates.length} 个候选，可释放 ${formatBytes(report.plannedBytes)}`;
  lines.push(`review-pi clean（${modeLabel}）：${summary}`);
  if (!quiet) {
    const listed =
      report.mode === "apply" ? report.deleted : report.candidates;
    for (const task of listed) {
      const label = report.mode === "apply" ? "deleted" : "delete";
      lines.push(
        `  [${label}] ${task.path}  ${formatAge(task.ageDays)}  ${formatBytes(task.bytes)}`,
      );
    }
    for (const skip of report.skipped) {
      lines.push(`  [skip] ${skip.path}  ${skip.reason}`);
    }
    if (report.missingRoots !== undefined) {
      lines.push(`  [skip-root] ${report.missingRoots.join(", ")}（不存在）`);
    }
  }
  if (report.mode === "dry-run" && report.candidates.length > 0) {
    lines.push("提示：加 --apply 才会真正删除");
  }
  process.stdout.write(`${lines.join("\n")}\n`);
}

function formatAge(days: number): string {
  return `${days.toFixed(1)}d`;
}

function formatBytes(bytes: number): string {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return unit === 0 ? `${String(value)} B` : `${value.toFixed(1)} ${units[unit] as string}`;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function samePath(left: string, right: string): boolean {
  return process.platform === "win32"
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

function isWithin(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
