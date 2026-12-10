import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { DEFAULT_CODEINTEL, type ResolvedConfig } from "../shared/config.js";
import { DEFAULT_LIMITS } from "../shared/config-limits.js";
import type { CleanCliArgs } from "./args.js";
import { runCleanCommand } from "./clean-command.js";

const DAY = 86_400_000;
const temps: string[] = [];
let stdoutChunks: string[];
let stderrChunks: string[];

beforeEach(() => {
  stdoutChunks = [];
  stderrChunks = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    stdoutChunks.push(String(chunk));
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
    stderrChunks.push(String(chunk));
    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of temps.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function config(tasksDir: string | null): ResolvedConfig {
  return {
    version: 1,
    reviewer: {
      apiKey: null,
      baseUrl: "http://example.invalid",
      maxOutputTokens: null,
      contextWindow: null,
      stripModelPrefix: false,
      modelFallback: "off",
    },
    model: { default: "test-model", presentation: null },
    tasksDir,
    codeintel: DEFAULT_CODEINTEL,
    limits: DEFAULT_LIMITS,
    mcp: null,
    path: "PiAgent.jsonc",
    exists: true,
    overridden: [],
    digest: "",
  };
}

function cleanArgs(overrides: Partial<CleanCliArgs> = {}): CleanCliArgs {
  return {
    apply: false,
    ...overrides,
  };
}

/** 造一个最小任务目录：runs/run.json + session + opencode + reviews + audit */
function makeTask(
  root: string,
  taskId: string,
  options: { readonly ageDays?: number; readonly jobStatus?: string } = {},
): string {
  const taskPath = join(root, taskId);
  mkdirSync(join(taskPath, "runs", "opencode"), { recursive: true });
  mkdirSync(join(taskPath, "audit"), { recursive: true });
  writeFileSync(join(taskPath, "runs", "run.json"), "{}", "utf8");
  writeFileSync(join(taskPath, "runs", "reviews_all.json"), "[]", "utf8");
  writeFileSync(join(taskPath, "runs", "session-20260101_000000_000.json"), "{}", "utf8");
  writeFileSync(join(taskPath, "runs", "opencode", "session-x.json"), "{}", "utf8");
  writeFileSync(join(taskPath, "audit", "20260101_000000_000.json"), "{}", "utf8");
  if (options.jobStatus !== undefined) {
    writeFileSync(
      join(taskPath, "job.json"),
      JSON.stringify({ status: options.jobStatus }),
      "utf8",
    );
  }
  if (options.ageDays !== undefined) {
    agePath(taskPath, options.ageDays);
  }
  return taskPath;
}

/** 递归把 mtime 拨到 N 天前（活动时间取目录 / run.json / job.json / runs / audit 子项的最大值） */
function agePath(target: string, days: number): void {
  const date = new Date(Date.now() - days * DAY);
  const walk = (current: string): void => {
    utimesSync(current, date, date);
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const child = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(child);
      } else {
        utimesSync(child, date, date);
      }
    }
  };
  walk(target);
}

function tasksRoot(): string {
  const root = makeTempDir("review-pi-clean-");
  return root;
}

describe("clean：dry-run 与批量模式", () => {
  test("缺省 dry-run 只打印计划，不删文件", async () => {
    const root = tasksRoot();
    makeTask(root, "old", { ageDays: 40 });
    const code = await runCleanCommand(
      cleanArgs({ olderThanMs: 30 * DAY }),
      config(root),
    );
    expect(code).toBe(0);
    expect(existsSync(join(root, "old"))).toBe(true);
    expect(stdoutChunks.join("")).toContain("dry-run");
    expect(stdoutChunks.join("")).toContain("--apply");
  });

  test("--apply + --older-than：只删超龄任务", async () => {
    const root = tasksRoot();
    makeTask(root, "old", { ageDays: 40 });
    makeTask(root, "recent", { ageDays: 1 });
    const code = await runCleanCommand(
      cleanArgs({ apply: true, olderThanMs: 30 * DAY }),
      config(root),
    );
    expect(code).toBe(0);
    expect(existsSync(join(root, "old"))).toBe(false);
    expect(existsSync(join(root, "recent"))).toBe(true);
  });

  test("--keep-latest 1：保留最新一个，即使它也很旧", async () => {
    const root = tasksRoot();
    makeTask(root, "newest", { ageDays: 40 });
    makeTask(root, "middle", { ageDays: 50 });
    makeTask(root, "oldest", { ageDays: 60 });
    const code = await runCleanCommand(
      cleanArgs({ apply: true, olderThanMs: 30 * DAY, keepLatest: 1 }),
      config(root),
    );
    expect(code).toBe(0);
    expect(existsSync(join(root, "newest"))).toBe(true);
    expect(existsSync(join(root, "middle"))).toBe(false);
    expect(existsSync(join(root, "oldest"))).toBe(false);
  });

  test("--older-than 与 --keep-latest 同时给 = AND", async () => {
    const root = tasksRoot();
    makeTask(root, "a", { ageDays: 10 });
    makeTask(root, "b", { ageDays: 40 });
    const code = await runCleanCommand(
      cleanArgs({ apply: true, olderThanMs: 30 * DAY, keepLatest: 2 }),
      config(root),
    );
    expect(code).toBe(0);
    // b 虽然超龄，但占用 keep-latest 2 的名额
    expect(existsSync(join(root, "a"))).toBe(true);
    expect(existsSync(join(root, "b"))).toBe(true);
  });

  test("job.json status=running：永不删除，记为 skip", async () => {
    const root = tasksRoot();
    makeTask(root, "running", { ageDays: 40, jobStatus: "running" });
    const code = await runCleanCommand(
      cleanArgs({ apply: true, olderThanMs: 30 * DAY, json: true }),
      config(root),
    );
    expect(code).toBe(0);
    expect(existsSync(join(root, "running"))).toBe(true);
    const report = JSON.parse(stdoutChunks.join("")) as {
      skipped: Array<{ reason: string }>;
    };
    expect(report.skipped.some((entry) => entry.reason === "job-running")).toBe(true);
  });

  test("不是任务目录的普通子目录不删", async () => {
    const root = tasksRoot();
    mkdirSync(join(root, "not-a-task"), { recursive: true });
    writeFileSync(join(root, "not-a-task", "note.txt"), "x", "utf8");
    const code = await runCleanCommand(
      cleanArgs({ apply: true, olderThanMs: 0 }),
      config(root),
    );
    expect(code).toBe(0);
    expect(existsSync(join(root, "not-a-task", "note.txt"))).toBe(true);
  });
});

describe("clean：定向模式与 --only-logs", () => {
  test("--task 只删指定任务；未找到的任务整体报错且不删任何东西", async () => {
    const root = tasksRoot();
    makeTask(root, "a", { ageDays: 1 });
    makeTask(root, "b", { ageDays: 1 });
    const code = await runCleanCommand(
      cleanArgs({ apply: true, tasks: ["a"] }),
      config(root),
    );
    expect(code).toBe(0);
    expect(existsSync(join(root, "a"))).toBe(false);
    expect(existsSync(join(root, "b"))).toBe(true);

    makeTask(root, "c", { ageDays: 1 });
    await expect(
      runCleanCommand(cleanArgs({ apply: true, tasks: ["c", "missing"] }), config(root)),
    ).rejects.toThrow(/未找到任务/);
    expect(existsSync(join(root, "c"))).toBe(true);
  });

  test("--only-logs：删 session / opencode，保留 run.json / reviews / audit", async () => {
    const root = tasksRoot();
    const taskPath = makeTask(root, "a", { ageDays: 1 });
    const code = await runCleanCommand(
      cleanArgs({ apply: true, olderThanMs: 0, onlyLogs: true }),
      config(root),
    );
    expect(code).toBe(0);
    expect(existsSync(join(taskPath, "runs", "session-20260101_000000_000.json"))).toBe(false);
    expect(existsSync(join(taskPath, "runs", "opencode"))).toBe(false);
    expect(existsSync(join(taskPath, "runs", "run.json"))).toBe(true);
    expect(existsSync(join(taskPath, "runs", "reviews_all.json"))).toBe(true);
    expect(existsSync(join(taskPath, "audit", "20260101_000000_000.json"))).toBe(true);
  });

  test("符号链接任务目录不跟随、不删除", async () => {
    const root = tasksRoot();
    const outside = makeTempDir("review-pi-clean-outside-");
    makeTask(outside, "target", { ageDays: 40 });
    try {
      symlinkSync(join(outside, "target"), join(root, "linked"), "junction");
    } catch {
      return; // Windows 无 junction 权限时跳过该断言
    }
    const code = await runCleanCommand(
      cleanArgs({ apply: true, olderThanMs: 0 }),
      config(root),
    );
    expect(code).toBe(0);
    expect(existsSync(join(outside, "target", "runs", "run.json"))).toBe(true);
  });
});

describe("clean：根与输出", () => {
  test("显式 --root 不存在 / 是 cwd 时拒绝", async () => {
    await expect(
      runCleanCommand(cleanArgs({ olderThanMs: 0, roots: [join(tasksRoot(), "missing")] }), config(null)),
    ).rejects.toThrow(/不存在或不可访问/);
    await expect(
      runCleanCommand(cleanArgs({ olderThanMs: 0, roots: [process.cwd()] }), config(null)),
    ).rejects.toThrow(/当前工作目录/);
  });

  test("--json 输出机器可读报告", async () => {
    const root = tasksRoot();
    makeTask(root, "a", { ageDays: 40 });
    const code = await runCleanCommand(
      cleanArgs({ olderThanMs: 30 * DAY, json: true }),
      config(root),
    );
    expect(code).toBe(0);
    const report = JSON.parse(stdoutChunks.join("")) as {
      mode: string;
      roots: string[];
      candidates: Array<{ taskId: string; ageDays: number }>;
      deleted: unknown[];
      plannedBytes: number;
    };
    expect(report.mode).toBe("dry-run");
    expect(report.roots).toHaveLength(1);
    expect(report.candidates[0]?.taskId).toBe("a");
    expect(report.candidates[0]?.ageDays).toBeGreaterThan(30);
    expect(report.deleted).toEqual([]);
    expect(report.plannedBytes).toBeGreaterThan(0);
    expect(stderrChunks).toEqual([]);
  });
});
