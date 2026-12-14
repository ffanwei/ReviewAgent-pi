import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";

import type { StageClock } from "../cli/stage-clock.js";
import type { RunRecord } from "../run/run-record.js";
import { buildMrRunStats, buildRepoRunStats } from "./run-stats.js";
import { createUsageLedger } from "./usage-ledger.js";

// B-01 统计投影：失败路径与分片 runs[] 的口径（纯函数，零网络 / 零文件）。

const BASE = Date.parse("2026-12-12T01:00:00.000Z");

function clock(overrides: Partial<StageClock> = {}): StageClock {
  return {
    commandStartedAt: BASE,
    runStartedAt: BASE + 100,
    auditEndedAt: BASE + 1_000,
    auditMs: 900,
    reportMs: 0,
    tipsMs: 0,
    summaryMs: 0,
    settleMs: 0,
    phaseSpans: [],
    skillSpans: [],
    skillStartedAt: undefined,
    ...overrides,
  };
}

test("failed：异常退出也产出统计，使用已发生的账本与阶段时间", () => {
  const ledger = createUsageLedger();
  ledger.record({
    scope: "pass#1",
    source: "agent",
    modelId: "m",
    usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 300 },
    attempts: 1,
    phase: "Deep Reasoning",
    round: 1,
  });

  const stats = buildMrRunStats({
    taskId: "t1",
    status: "failed",
    exitCode: 1,
    modelId: "m",
    baseUrl: "https://gateway.example/v1",
    ledger,
    stageClock: clock(),
    now: BASE + 2_000,
    runsRoot: "/tasks/t1/runs",
  });

  expect(stats.status).toBe("failed");
  expect(stats.exitCode).toBe(1);
  expect(stats.requests.calls).toBe(1);
  expect(stats.tokens.input.uncached).toBe(100);
  expect(stats.runs).toHaveLength(1);
  expect(stats.runs[0]).toMatchObject({
    kind: "single",
    status: "failed",
    usage: { calls: 1, input: 400, output: 20, cacheRead: 300 },
  });
  expect(stats.runs[0]?.durationMs).toBe(1_900);
});

test("分片 runs[]：按账本 shard 取 calls / attempts，runDir 为 shards/sNN/run-…", () => {
  const attempt = "run-20261212_010000_000";
  const shards = [1, 2].map((index) => ({
    index,
    runId: `run${String(index)}`,
    files: 1,
    chars: 10,
    complete: true,
    truncated: false,
    usage: {
      inputTokens: index === 1 ? 100 : 200,
      outputTokens: index === 1 ? 10 : 20,
      cacheReadTokens: index === 1 ? 1_000 : 2_000,
    },
    rounds: 1,
    toolCalls: index === 1 ? 2 : 3,
    transcriptFile: `shards/s0${String(index)}/${attempt}/session-run${String(index)}.json`,
    auditFile: `shards/s0${String(index)}/${attempt}/run${String(index)}.json`,
  }));
  const record = {
    baseline: {
      findings: [],
      usage: { inputTokens: 300, outputTokens: 30, cacheReadTokens: 3_000 },
      rounds: 1,
      toolCalls: 5,
      audit: { toolCallLog: [], skillPassLog: [] },
    },
    shards,
  } as unknown as RunRecord;

  const ledger = createUsageLedger();
  ledger.record({
    scope: "pass#1",
    source: "agent",
    modelId: "m",
    usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 1_000 },
    attempts: 2,
    phase: "Deep Reasoning",
    round: 1,
    shard: 1,
  });
  ledger.record({
    scope: "pass#2",
    source: "agent",
    modelId: "m",
    usage: { inputTokens: 200, outputTokens: 20, cacheReadTokens: 2_000 },
    attempts: 1,
    phase: "Deep Reasoning",
    round: 1,
    shard: 2,
  });
  // 一次性调用没有 shard：不能算进任何一片
  ledger.record({
    scope: "task#1",
    source: "summary",
    modelId: "m",
    usage: { inputTokens: 50, outputTokens: 5 },
    attempts: 1,
  });

  const stats = buildMrRunStats({
    taskId: "t1",
    status: "ok",
    exitCode: 0,
    modelId: "m",
    baseUrl: "https://gateway.example/v1",
    ledger,
    stageClock: clock({
      phaseSpans: [
        {
          round: 1,
          index: 1,
          phase: "Change Understanding",
          start: BASE + 100,
          endedAt: BASE + 400,
          shardIndex: 1,
        },
        {
          round: 1,
          index: 1,
          phase: "Change Understanding",
          start: BASE + 150,
          endedAt: BASE + 900,
          shardIndex: 2,
        },
      ],
    }),
    record,
    reviewed: {
      record,
      runId: "run1",
      modelCalls: 3,
      skillBashCalls: 0,
      timings: {
        auditStartedAt: BASE + 100,
        auditEndedAt: BASE + 1_000,
        interPassReportMs: 0,
        reportCallbacksMs: 0,
        phaseSpans: [],
      },
      shardToolNames: { 1: { get_file: 2 }, 2: { search_code: 1 } },
    } as unknown as Parameters<typeof buildMrRunStats>[0]["reviewed"],
    now: BASE + 2_000,
    runsRoot: "/tasks/t1/runs",
  });

  expect(stats.runs).toHaveLength(2);
  expect(stats.runs[0]).toMatchObject({
    kind: "shard",
    shard: 1,
    attempt,
    status: "ok",
    usage: { calls: 1, input: 1_100, output: 10, cacheRead: 1_000 },
    requests: { calls: 1, attempts: 2 },
    tools: { totalCalls: 2 },
    recordPath: "runs/run.json",
    auditPath: `audit/shards/s01/${attempt}/run1.json`,
  });
  expect(stats.runs[0]?.runDir).toBe(`runs/shards/s01/${attempt}`);
  expect(stats.runs[1]).toMatchObject({
    shard: 2,
    usage: { calls: 1, input: 2_200, output: 20, cacheRead: 2_000 },
    requests: { calls: 1, attempts: 1 },
  });
  // 任务级仍是含一次性调用
  expect(stats.requests.calls).toBe(3);
  // 分片聚合审计 toolCallLog 为空：byName 来自 run 层逐片计数
  expect(stats.tools.byName).toEqual({ get_file: 2, search_code: 1 });
});

test("全仓：组级工具 / 拒绝计数聚合，Agent 与一次性按来源切分", () => {
  const usage = { inputTokens: 1_000, outputTokens: 100, cacheReadTokens: 500 };
  const bucket = (input: number, output: number, cacheRead: number, calls: number) => ({
    calls,
    usage: { inputTokens: input, outputTokens: output, cacheReadTokens: cacheRead },
    missingUsageCalls: 0,
  });
  const summary = {
    calls: 6,
    attempts: 7,
    missingUsageCalls: 0,
    usage,
    bySource: {
      agent: bucket(600, 60, 300, 3),
      skill: bucket(200, 20, 100, 1),
      summary: bucket(200, 20, 100, 1),
      "candidate-repair": bucket(0, 0, 0, 1),
    },
    byModel: { m: bucket(1_000, 100, 500, 6) },
  };
  const result = {
    groups: [
      {
        index: 1,
        key: "group-1",
        status: "reviewed",
        findingsCount: 2,
        recordPath: "runs/g001-group-1/runs/run.json",
        auditPath: "runs/g001-group-1/audit/run.json",
      },
    ],
    findings: [],
    usage,
    usageLedger: summary,
  } as unknown as Parameters<typeof buildRepoRunStats>[0]["result"];
  const job = {
    status: "completed",
    groups: [
      {
        index: 1,
        key: "group-1",
        files: ["a.ts"],
        diffChars: 10,
        status: "done",
        attempts: 1,
        startedAt: "2026-12-12T01:00:00.000Z",
        finishedAt: "2026-12-12T01:00:10.000Z",
        usage,
        usageLedger: { calls: 5, attempts: 6, missingUsageCalls: 0 },
        findingsCount: 2,
      },
    ],
  } as unknown as Parameters<typeof buildRepoRunStats>[0]["job"];
  const groupStats = new Map([
    [
      1,
      {
        toolCalls: 3,
        skillToolCalls: 2,
        skillBashCalls: 1,
        byName: { get_file: 2, search_code: 1 },
        rejectedByStage: { NO_EVIDENCE: 1, SCHEMA_INVALID: 2 },
      },
    ],
  ]);

  const stats = buildRepoRunStats({
    taskId: "repo-t1",
    status: "ok",
    exitCode: 0,
    modelId: "m",
    baseUrl: "https://gateway.example/v1",
    result,
    job,
    groupStats,
    startedAt: BASE,
    now: BASE + 10_000,
    outDir: "/out",
  });

  expect(stats.tools).toEqual({
    totalCalls: 5,
    main: 3,
    skill: 2,
    skillBash: 1,
    byName: { get_file: 2, search_code: 1 },
  });
  expect(stats.findings.rejectedByStage).toMatchObject({
    SCHEMA_INVALID: 2,
    NO_EVIDENCE: 1,
    OUT_OF_SCOPE: 0,
  });
  expect(stats.usage.agent).toMatchObject({ calls: 4, input: 1_200, output: 80 });
  expect(stats.usage.oneShot).toMatchObject({ calls: 2, input: 300, output: 20 });
  // tokens 仍是全量（含一次性）
  expect(stats.tokens.input.uncached).toBe(1_000);
  expect(stats.runs[0]).toMatchObject({
    kind: "group",
    attempt: 1,
    status: "done",
    durationMs: 10_000,
    requests: { calls: 5, attempts: 6 },
    tools: { totalCalls: 5, main: 3, skill: 2, skillBash: 1 },
    findings: 2,
  });
});

test("全仓：阶段 / Skill 明细按组落盘，bySkill 合并同名 Skill 用量", () => {
  const usage = { inputTokens: 100, outputTokens: 10, cacheReadTokens: 50 };
  const summary = {
    calls: 2,
    attempts: 2,
    missingUsageCalls: 0,
    usage,
    bySource: { skill: { calls: 2, usage, missingUsageCalls: 0 } },
    byModel: { m: { calls: 2, usage, missingUsageCalls: 0 } },
  };
  const result = {
    groups: [{ index: 1, key: "group-1", status: "reviewed", findingsCount: 1 }],
    findings: [],
    usage,
    usageLedger: summary,
  } as unknown as Parameters<typeof buildRepoRunStats>[0]["result"];
  const job = {
    status: "completed",
    groups: [
      {
        index: 1,
        key: "group-1",
        files: ["a.ts"],
        diffChars: 10,
        status: "done",
        attempts: 1,
        startedAt: "2026-12-12T01:00:00.000Z",
        finishedAt: "2026-12-12T01:00:04.000Z",
        usage,
      },
    ],
  } as unknown as Parameters<typeof buildRepoRunStats>[0]["job"];
  const groupStats = new Map([
    [
      1,
      {
        toolCalls: 0,
        skillToolCalls: 2,
        skillBashCalls: 0,
        byName: {},
        rejectedByStage: {},
        phases: [
          {
            round: 1,
            index: 1,
            phase: "Code Understanding",
            startedAt: BASE,
            endedAt: BASE + 4_000,
          },
        ],
        skills: [
          {
            name: "general-code-review",
            kind: "rule" as const,
            round: 1,
            status: "ok",
            durationMs: 2_000,
            requestCount: 3,
            toolCallCount: 2,
            candidateCount: 1,
          },
        ],
        bySkill: [
          { name: "general-code-review", kind: "rule" as const, calls: 2, usage },
        ],
      },
    ],
  ]);

  const stats = buildRepoRunStats({
    taskId: "repo-t1",
    status: "ok",
    exitCode: 0,
    modelId: "m",
    baseUrl: "https://gateway.example/v1",
    result,
    job,
    groupStats,
    startedAt: BASE,
    now: BASE + 4_000,
    outDir: "/out",
  });

  expect(stats.duration.phases).toHaveLength(1);
  expect(stats.duration.phases[0]).toMatchObject({
    group: "group-1",
    phase: "Code Understanding",
    durationMs: 4_000,
    shareOfAudit: 1,
  });
  expect(stats.duration.skills[0]).toMatchObject({
    group: "group-1",
    name: "general-code-review",
    kind: "rule",
    candidateCount: 1,
    requestCount: 3,
    toolCallCount: 2,
    durationMs: 2_000,
    shareOfTotal: 0.5,
  });
  expect(stats.usage.bySkill[0]).toMatchObject({
    name: "general-code-review",
    kind: "rule",
    calls: 2,
    input: 150,
    output: 10,
  });
});

test("runs[] 路径统一相对 <task>：每个 runDir / recordPath / auditPath 都能解析到真实文件", () => {
  const task = mkdtempSync(path.join(tmpdir(), "run-stats-paths-"));
  try {
    const baseUsage = { inputTokens: 10, outputTokens: 2 };
    const write = (rel: string): string => {
      const full = path.join(task, ...rel.split("/"));
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, "{}\n", "utf8");
      return full;
    };
    const expectResolvable = (
      entry: { readonly runDir?: string; readonly recordPath?: string; readonly auditPath?: string },
      root: string,
    ): void => {
      for (const rel of [entry.runDir, entry.recordPath, entry.auditPath]) {
        expect(rel, JSON.stringify(entry)).toBeDefined();
        expect(existsSync(path.join(root, ...(rel as string).split("/"))), rel).toBe(true);
      }
    };

    // MR 单遍
    const singleRunId = "20261212_010000_000";
    write("runs/run.json");
    write(`audit/${singleRunId}.json`);
    const singleRecord = {
      layoutVersion: 2,
      source: "mr",
      caseId: "t1",
      rep: 1,
      model: "m",
      verifier: "off",
      completedAt: "2026-12-12T01:00:10.000Z",
      baseline: {
        findings: [],
        usage: baseUsage,
        rounds: 1,
        toolCalls: 0,
        auditPath: path.join(task, "audit", `${singleRunId}.json`),
        audit: { toolCallLog: [], skillPassLog: [] },
      },
      effective: null,
      verifierPass: null,
    } as unknown as RunRecord;
    const singleStats = buildMrRunStats({
      taskId: "t1",
      status: "ok",
      exitCode: 0,
      modelId: "m",
      baseUrl: "https://gateway.example/v1",
      stageClock: clock(),
      record: singleRecord,
      now: BASE + 2_000,
      runsRoot: path.join(task, "runs"),
    });
    expectResolvable(singleStats.runs[0] ?? {}, task);

    // MR 分片
    const entry = "run-20261212_010000_000";
    write("runs/run.json");
    write(`runs/shards/s01/${entry}/session-run1.json`);
    write(`audit/shards/s01/${entry}/run1.json`);
    const shardRecord = {
      ...singleRecord,
      shards: [
        {
          index: 1,
          runId: "run1",
          files: 1,
          chars: 10,
          complete: true,
          truncated: false,
          usage: baseUsage,
          rounds: 1,
          toolCalls: 0,
          transcriptFile: `shards/s01/${entry}/session-run1.json`,
          auditFile: `shards/s01/${entry}/run1.json`,
        },
      ],
    } as unknown as RunRecord;
    const shardStats = buildMrRunStats({
      taskId: "t1",
      status: "ok",
      exitCode: 0,
      modelId: "m",
      baseUrl: "https://gateway.example/v1",
      stageClock: clock(),
      record: shardRecord,
      now: BASE + 2_000,
      runsRoot: path.join(task, "runs"),
    });
    expectResolvable(shardStats.runs[0] ?? {}, task);

    // Repo 组（第 2 次尝试胜出）
    const slug = "g001-group-1";
    const groupRecord = write(`runs/groups/${slug}/attempt-02/run.json`);
    const groupRunId = "20261212_010100_000";
    const groupAudit = write(`audit/groups/${slug}/attempt-02/${groupRunId}.json`);
    const repoStats = buildRepoRunStats({
      taskId: "repo-t1",
      status: "ok",
      exitCode: 0,
      modelId: "m",
      baseUrl: "https://gateway.example/v1",
      result: {
        groups: [
          {
            index: 1,
            key: "group-1",
            status: "reviewed",
            findingsCount: 0,
            recordPath: groupRecord,
            auditPath: groupAudit,
          },
        ],
        findings: [],
        usage: baseUsage,
      } as unknown as Parameters<typeof buildRepoRunStats>[0]["result"],
      job: {
        status: "completed",
        groups: [
          {
            index: 1,
            key: "group-1",
            files: ["a.ts"],
            diffChars: 10,
            status: "done",
            attempts: 2,
            currentAttempt: 2,
          },
        ],
      } as unknown as Parameters<typeof buildRepoRunStats>[0]["job"],
      startedAt: BASE,
      now: BASE + 10_000,
      outDir: task,
    });
    expect(repoStats.runs[0]?.attempt).toBe(2);
    expect(repoStats.runs[0]?.runDir).toBe(`runs/groups/${slug}/attempt-02`);
    expectResolvable(repoStats.runs[0] ?? {}, task);
  } finally {
    rmSync(task, { recursive: true, force: true });
  }
});
