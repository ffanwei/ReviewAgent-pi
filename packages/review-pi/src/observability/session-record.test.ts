import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import {
  SESSION_RECORD_KIND,
  SESSION_RECORD_SCHEMA_VERSION,
  UnifiedSessionCollector,
} from "./session-record.js";

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "review-pi-session-record-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function parseLines(file: string): Record<string, unknown>[] {
  return readFileSync(file, "utf8")
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

describe("UnifiedSessionCollector", () => {
  test("attachRunId 前缓冲，attach 后首行 meta + 回放事件 + 追加事件", () => {
    const runsDir = tempDir();
    const collector = new UnifiedSessionCollector({
      runsDir,
      meta: {
        kind: SESSION_RECORD_KIND,
        schemaVersion: SESSION_RECORD_SCHEMA_VERSION,
        taskId: "task-1",
        caseId: "CASE-1",
        source: "mr",
        startedAt: 1000,
      },
      now: (() => {
        let t = 2000;
        return () => (t += 1);
      })(),
    });
    collector.emit("run.start", { caseId: "CASE-1" });
    collector.addTranscript(
      {
        info: { id: "session-run-1", time: { created: 1000, updated: 1100 } },
        messages: [{ role: "system", content: "SYS" }],
      },
      { site: "main", parentSessionId: null },
    );
    expect(existsSync(path.join(runsDir, "session-run-1.jsonl"))).toBe(false);

    collector.attachRunId("run-1");
    const span = collector.startSpan("pass", { shard: 1, slot: 2 }, { label: "s1" });
    collector.endSpan(span, { status: "ok" });
    const file = collector.finalize({
      status: "succeeded",
      snapshot: { findings: [] },
    });
    expect(file).toBe(path.join(runsDir, "session-run-1.jsonl"));
    expect(collector.sessionFile()).toBe("session-run-1.jsonl");

    const lines = parseLines(file!);
    expect(lines[0]).toMatchObject({
      type: "meta",
      schemaVersion: 1,
      runId: "run-1",
      taskId: "task-1",
      caseId: "CASE-1",
    });
    expect(lines[1]).toMatchObject({ type: "event", kind: "run.start" });
    expect(lines[2]).toMatchObject({ type: "session", info: { id: "session-run-1" } });
    expect(lines[3]).toMatchObject({
      type: "event",
      kind: "message",
      messageId: "msg-session-run-1-0",
      message: { role: "system", content: "SYS" },
    });
    const start = lines.find((line) => line.kind === "span.start");
    const end = lines.find((line) => line.kind === "span.end");
    expect(start).toMatchObject({ spanId: "sp-000001", name: "pass", shard: 1, slot: 2 });
    expect(end).toMatchObject({ spanId: "sp-000001", status: "ok" });
    expect(typeof end?.durationMs).toBe("number");
    expect(lines.at(-2)).toMatchObject({ type: "snapshot", findings: [] });
    expect(lines.at(-1)).toMatchObject({
      type: "run.end",
      runId: "run-1",
      status: "succeeded",
    });
    // 全局严格递增且 eventId 不重复（meta 占 seq=0 / ev-000000，首条事件从 1 开始）
    const seqs = lines.map((line) => line.seq as number);
    expect(seqs).toEqual(Array.from({ length: lines.length }, (_, index) => index));
    expect(new Set(lines.map((line) => line.eventId)).size).toBe(lines.length);
  });

  test("首个模型请求前失败（无 runId）不产生文件", () => {
    const runsDir = tempDir();
    const collector = new UnifiedSessionCollector({
      runsDir,
      meta: { kind: SESSION_RECORD_KIND, schemaVersion: SESSION_RECORD_SCHEMA_VERSION },
    });
    collector.emit("run.start", {});
    expect(collector.finalize({ status: "failed", error: new Error("boom") })).toBeUndefined();
    expect(readdirSync(runsDir).filter((name) => name.endsWith(".jsonl"))).toEqual([]);
  });

  test("finalize 可指定 runId（跳过路径）并写入失败信息", () => {
    const runsDir = tempDir();
    const collector = new UnifiedSessionCollector({
      runsDir,
      meta: { kind: SESSION_RECORD_KIND, schemaVersion: SESSION_RECORD_SCHEMA_VERSION },
    });
    collector.emit("skip", { reason: "no-reviewable-files" });
    const file = collector.finalize({
      runId: "20261219_000000_000",
      status: "skipped",
      snapshot: { status: "skipped" },
      error: new Error("nope"),
    });
    expect(file).toBe(path.join(runsDir, "session-20261219_000000_000.jsonl"));
    const lines = parseLines(file!);
    expect(lines[0]).toMatchObject({ type: "meta", runId: "20261219_000000_000" });
    expect(lines.at(-1)).toMatchObject({
      type: "run.end",
      status: "skipped",
      error: { name: "Error", message: "nope" },
    });
  });
});
