import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";

import { runWithLogScope } from "../observability/log-scope.js";
import { REVIEW_PI_VERSION } from "../shared/version.js";
import { openRunLog, RUN_LOG_FILENAME, type RunLog } from "./run-log.js";

// 运行日志单测：stderr 镜像 + 仅日志详情 + close 恢复；全在临时目录，零网络。
// 注意：本文件会临时改写 process.stderr.write，afterEach 必须保证恢复。

const tempDirs: string[] = [];
let opened: RunLog | null = null;
const originalWrite = process.stderr.write;

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "review-pi-run-log-"));
  tempDirs.push(dir);
  return dir;
}

/** 把 stderr 换成本地收集器（避免测试输出噪音），返回收集到的文本 */
function silentStderr(): { readonly text: () => string } {
  const chunks: string[] = [];
  process.stderr.write = ((...args: unknown[]): boolean => {
    chunks.push(String(args[0]));
    return true;
  }) as typeof process.stderr.write;
  return { text: () => chunks.join("") };
}

afterEach(() => {
  opened?.close();
  opened = null;
  process.stderr.write = originalWrite;
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("stderr 全量镜像到 review-pi.log，detail 只落日志不上 stderr", () => {
  const dir = tempDir();
  const stderr = silentStderr();
  const log = openRunLog(dir, { taskId: "t-1" });
  opened = log;

  process.stderr.write("review-pi: 呈现投影降级（gateway 503）\n");
  log.detail("[uncaught]\nstack line\n");

  expect(log.path).toBe(join(dir, RUN_LOG_FILENAME));
  const text = readFileSync(log.path, "utf8");
  expect(text).toContain(`# version: ${REVIEW_PI_VERSION}`);
  expect(text).toContain("# taskId: t-1");
  expect(text).toContain("review-pi: 呈现投影降级（gateway 503）");
  expect(text).toContain("stack line");

  // stderr 仍拿到同一行（镜像不是截流）；detail 只进文件
  expect(stderr.text()).toContain("review-pi: 呈现投影降级（gateway 503）");
  expect(stderr.text()).not.toContain("[uncaught]");
  expect(text.match(/\[uncaught\]/g)).toHaveLength(1);
});

test("close 恢复打开前的 process.stderr.write 且可重复调用；关闭后的写入不再进日志", () => {
  const dir = tempDir();
  const silent = ((..._args: unknown[]): boolean => true) as typeof process.stderr.write;
  process.stderr.write = silent;
  const log = openRunLog(dir);
  opened = log;

  expect(process.stderr.write).not.toBe(silent);
  log.close();
  expect(process.stderr.write).toBe(silent);

  process.stderr.write("after-close\n");
  log.close();

  const text = readFileSync(log.path, "utf8");
  expect(text).not.toContain("after-close");
});

test("目录不存在时递归创建", () => {
  const dir = join(tempDir(), "nested", "runs");
  silentStderr();
  const log = openRunLog(dir);
  opened = log;
  log.detail("x\n");
  expect(readFileSync(log.path, "utf8")).toContain("x");
});

// ---- O-02：stderr 前缀（非 TTY 默认开启） ----

const PREFIX = /^\d{4}-\d{2}-\d{2}T\S+ \+\d+\.\d{3}s (INFO|WARN|ERROR) \[(?:task|s\d+\/\d+|group \d+|[^\]]+)\] /;
const PREFIX_ANY = /^\d{4}-\d{2}-\d{2}T\S+ \+\d+\.\d{3}s (INFO|WARN|ERROR) \[[^\]]+\] /;

test("非 TTY 默认给 stderr 行加前缀；文件侧同样带前缀但不重复", () => {
  const dir = tempDir();
  const stderr = silentStderr();
  const log = openRunLog(dir);
  opened = log;

  process.stderr.write("review-pi: hello\n");

  const line = stderr.text();
  expect(line).toMatch(PREFIX_ANY);
  expect(line).toContain("INFO [task] review-pi: hello");
  const file = readFileSync(log.path, "utf8");
  expect(file).toMatch(/^\d{4}-\d{2}-\d{2}T\S+ \+\d+\.\d{3}s INFO \[task\] review-pi: hello$/m);
  expect(file.match(/review-pi: hello/g)).toHaveLength(1);
});

test("显式 stderrPrefix=false：stderr 逐字节原样，文件仍带前缀", () => {
  const dir = tempDir();
  const stderr = silentStderr();
  const log = openRunLog(dir, { stderrPrefix: false });
  opened = log;

  process.stderr.write("plain line\n");

  expect(stderr.text()).toBe("plain line\n");
  expect(readFileSync(log.path, "utf8")).toMatch(/INFO \[task\] plain line/);
});

test("stderr 前缀：级别、作用域、已带 tag 的行不重复加", () => {
  const dir = tempDir();
  const stderr = silentStderr();
  const log = openRunLog(dir);
  opened = log;
  const shardFile = join(dir, "shards", "attempt-x", "s01", RUN_LOG_FILENAME);

  process.stderr.write("review-pi: 写入失败\n");
  runWithLogScope({ label: "s1/2", file: shardFile }, () => {
    process.stderr.write("plain shard line\n");
    process.stderr.write("[s1/2] tagged shard line\n");
  });

  const text = stderr.text();
  expect(text).toContain("ERROR [task] review-pi: 写入失败");
  expect(text).toContain("INFO [s1/2] plain shard line");
  expect(text).toContain("INFO [s1/2] tagged shard line");
  expect(text.match(/\[s1\/2\] tagged shard line/g)).toHaveLength(1);
});

test("stderr 前缀：多行 chunk 逐行加前缀，半行缓冲合并", () => {
  const dir = tempDir();
  const stderr = silentStderr();
  const log = openRunLog(dir);
  opened = log;

  process.stderr.write("line a\nline b\n");
  const lines = stderr.text().split("\n").filter((line) => line !== "");
  expect(lines).toHaveLength(2);
  expect(lines[0]).toMatch(PREFIX);
  expect(lines[0]).toContain("line a");
  expect(lines[1]).toMatch(PREFIX);
  expect(lines[1]).toContain("line b");

  // 半行：第一次不落 stderr，第二次补齐后只产生一条带前缀的完整行
  const before = stderr.text();
  process.stderr.write("partial ");
  expect(stderr.text()).toBe(before);
  process.stderr.write("line\n");
  const after = stderr.text().slice(before.length);
  expect(after).toMatch(PREFIX);
  expect(after).toContain("partial line");
});

test("stderr 前缀：TTY 的 \\r 状态行原样放行，不加前缀", () => {
  const dir = tempDir();
  const stderr = silentStderr();
  const log = openRunLog(dir, { stderrPrefix: true });
  opened = log;

  process.stderr.write("\r… req 1 2s · phase 1/6");
  process.stderr.write("\r          \r");

  expect(stderr.text()).toBe("\r… req 1 2s · phase 1/6\r          \r");
});

test("stderr 前缀：write 回调仍被调用", () => {
  const dir = tempDir();
  let called = 0;
  process.stderr.write = ((...args: unknown[]): boolean => {
    const callback =
      typeof args[1] === "function"
        ? (args[1] as () => void)
        : typeof args[2] === "function"
          ? (args[2] as () => void)
          : undefined;
    callback?.();
    return true;
  }) as typeof process.stderr.write;
  const log = openRunLog(dir);
  opened = log;

  process.stderr.write("with callback\n", () => {
    called += 1;
  });

  expect(called).toBe(1);
});

// ---- B-02：分片 / 分组日志分离 ----

test("作用域内的行只写分片日志；顶层日志保留作用域外的调度与汇总行", () => {
  const dir = tempDir();
  silentStderr();
  const log = openRunLog(dir);
  opened = log;
  const shardFile = join(dir, "shards", "attempt-20261212_000000_000", "s01", RUN_LOG_FILENAME);

  process.stderr.write("review-pi: 分片检视 2 片（单片上限 10000 字符）\n");
  runWithLogScope({ label: "s1/2", file: shardFile }, () => {
    process.stderr.write("[s1/2] ▶ phase 1/6 Change Understanding (round 1)\n");
    process.stderr.write("gateway 降级：呈现投影关闭\n");
  });
  process.stderr.write("[usage] 任务总计 | 模型调用 2 次\n");

  const main = readFileSync(log.path, "utf8");
  expect(main).toContain("review-pi: 分片检视 2 片");
  expect(main).toContain("[usage] 任务总计");
  expect(main).not.toContain("Change Understanding");
  expect(main).not.toContain("gateway 降级");

  const shard = readFileSync(shardFile, "utf8");
  expect(shard).toContain(`# version: ${REVIEW_PI_VERSION}`);
  expect(shard).toContain("# scope: s1/2");
  expect(shard).toContain("[s1/2] ▶ phase 1/6 Change Understanding");
  // 自身没有 tag 的行补当前作用域标签（不再是 [task]）
  expect(shard).toContain("[s1/2] gateway 降级");
  expect(shard).not.toContain("分片检视 2 片");
  expect(shard).not.toContain("[usage] 任务总计");
});

test("并发作用域各写各的文件，行不串线（含交错写入）", async () => {
  const dir = tempDir();
  silentStderr();
  const log = openRunLog(dir);
  opened = log;
  const shardA = join(dir, "shards", "attempt-x", "s01", RUN_LOG_FILENAME);
  const shardB = join(dir, "shards", "attempt-x", "s02", RUN_LOG_FILENAME);

  const writer = async (tag: string, lines: number): Promise<void> => {
    for (let index = 0; index < lines; index += 1) {
      process.stderr.write(`line ${tag} ${String(index)}\n`);
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
  };

  await Promise.all([
    runWithLogScope({ label: "s1/2", file: shardA }, () => writer("A", 5)),
    runWithLogScope({ label: "s2/2", file: shardB }, () => writer("B", 5)),
  ]);

  const textA = readFileSync(shardA, "utf8");
  const textB = readFileSync(shardB, "utf8");
  expect(textA).toContain("line A 4");
  expect(textA).not.toContain("line B");
  expect(textB).toContain("line B 4");
  expect(textB).not.toContain("line A");
  // 顶层日志只剩作用域外的内容（本例为空），没有片内行
  expect(readFileSync(log.path, "utf8")).not.toContain("line A");
});

test("进入作用域即建分片日志文件：没有输出也留下作用域头", () => {
  const dir = tempDir();
  silentStderr();
  const log = openRunLog(dir);
  opened = log;
  const shardFile = join(dir, "shards", "attempt-x", "s01", RUN_LOG_FILENAME);

  runWithLogScope({ label: "s1/2", file: shardFile }, () => undefined);

  const text = readFileSync(shardFile, "utf8");
  expect(text).toContain("# review-pi scope log");
  expect(text).toContain("# scope: s1/2");
  // 作用域头不进顶层日志
  expect(readFileSync(log.path, "utf8")).not.toContain("# scope: s1/2");
});

test("作用域文件打不开时回落到顶层日志（内容不丢）", () => {
  const dir = tempDir();
  silentStderr();
  const log = openRunLog(dir);
  opened = log;
  // 父路径是文件：mkdirSync 必失败，模拟作用域日志不可写
  writeFileSync(join(dir, "blocked"), "");

  runWithLogScope({ label: "s1/2", file: join(dir, "blocked", RUN_LOG_FILENAME) }, () => {
    process.stderr.write("shard detail line\n");
  });

  expect(readFileSync(log.path, "utf8")).toContain("shard detail line");
});
