import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, expect, test } from "vitest";

import type { Finding } from "../contracts/finding.js";
import type { LlmUsage } from "../contracts/llm.js";
import { findingMergeKey } from "../run/findings-merge.js";
import { createUsageLedger } from "../observability/usage-ledger.js";
import type { RepoSnapshotSideRecord } from "../run/repo-side.js";
import type { ReviewRunResult } from "../run/review-run.js";
import {
  deliverReviewRun,
  deliverSkip,
  finalizeDelivery,
  type DeliveryClock,
  type DeliveryEventsPort,
  type DeliveryInput,
  type DeliveryOneShotPort,
  type DeliveryTaskPort,
} from "./delivery.js";
import type { ProgressSummary } from "./progress-render.js";
import type { SemanticTipEntry } from "./report-payload.js";
import {
  REVIEWS_EVAL_FILENAME,
  REVIEWS_SUBMIT_FILENAME,
  SubmitCollector,
} from "./submit-document.js";
import { REVIEWS_TIPS_ZH_FILENAME } from "./reviews-tips-zh.js";
import { DIFF_TOO_LARGE_SUMMARY_MARKDOWN } from "./review-summary.js";

// 交付 module（ADR-0081 / 0086）：fake task/events + 临时目录锁顺序、失败语义与产物。
// 进程字节由 bin.process.test.ts 把守；这里只测 interface。

const USAGE: LlmUsage = { inputTokens: 10, outputTokens: 5 };
const SEMANTIC: SemanticTipEntry = {
  review: "r",
  suggestion: "s",
  category: "安全",
  subcategory: "x",
  source: "common-reviewer",
  ruleId: "",
};

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: "F001",
    severity: "P1",
    category: "安全",
    file: "src/a.ts",
    line: 1,
    title: "未校验的输入",
    description: "用户输入未校验即被使用。",
    evidence: ["src/a.ts:1 handle(input);"],
    rule: "",
    confidence: 0.9,
    tips: {
      review: "[缺陷类型] 未校验的输入。影响评估：注入风险。",
      suggestion: "[重构思路] 白名单校验。代码示例：`validate(input);`",
      subcategory: "输入校验",
    },
    ...overrides,
  };
}

function runResult(findings: readonly Finding[], reviewsPath: string): ReviewRunResult {
  return {
    runId: "run-1",
    record: {
      source: "mr",
      caseId: "case-1",
      rep: 1,
      model: "m",
      verifier: "off",
      completedAt: "2026-11-14T00:00:00.000Z",
      baseline: {
        findings,
        usage: USAGE,
        rounds: 1,
        toolCalls: 0,
        audit: {
          toolCallLog: [],
          phaseLog: [],
          rejections: [],
          truncated: false,
          truncationReasons: [],
          ruleSkill: [{ source: "x", digest: "d", name: "r" }],
        },
        auditPath: "audit.json",
      },
      effective: null,
      verifierPass: null,
    },
    recordPath: "run.json",
    auditPath: "audit.json",
    transcriptPath: "session.json",
    transcriptPaths: ["session.json"],
    reviewsPath,
    usageLedger: createUsageLedger(),
    ledgerHitCount: 0,
    modelCalls: 1,
    skillBashCalls: 0,
  };
}

function fakeTask(options: {
  readonly calls: string[];
  readonly failing?: ReadonlySet<string>;
  readonly started?: boolean;
  readonly summaryOk?: boolean;
  readonly onSave?: () => void;
}): DeliveryTaskPort {
  return {
    get started() {
      return options.started ?? true;
    },
    async reportFile(args) {
      options.calls.push(`report:${args.filePath}`);
      return (options.failing?.has(args.filePath) ?? false)
        ? { ok: false, reason: "boom" }
        : { ok: true };
    },
    async saveSummary(_args, saveOptions) {
      options.onSave?.();
      options.calls.push("summary");
      const waitedMs = saveOptions?.settleBefore === false ? 0 : 5_000;
      return options.summaryOk === false
        ? { ok: false, reason: "boom", waitedMs }
        : { ok: true, waitedMs };
    },
    async finish() {
      options.calls.push("finish");
      return { ok: true, waitedMs: 5_000 };
    },
  };
}

function fakeEvents(calls: string[]): DeliveryEventsPort {
  return {
    async flush() {
      calls.push("flush");
      return { sent: 1, failed: 0, dropped: 0, batches: 1 };
    },
    async close() {
      calls.push("close");
    },
  };
}

async function makeInput(options: {
  readonly findings?: readonly Finding[];
  readonly businessOn?: boolean;
  readonly coverageFiles?: readonly string[];
  readonly reportedFiles?: readonly string[];
  readonly submitted?: ReadonlySet<string>;
  readonly failingFiles?: ReadonlySet<string>;
  readonly semantic?: ReadonlyMap<string, SemanticTipEntry>;
  readonly oneShot?: DeliveryOneShotPort;
  readonly progress?: { finish(summary: ProgressSummary): void };
  readonly reviewsPath?: string;
  readonly cwd?: string;
  readonly repoSnapshotSide?: RepoSnapshotSideRecord;
  readonly opinions?: { readonly collector: SubmitCollector };
} = {}): Promise<{
  readonly input: DeliveryInput;
  readonly dir: string;
  readonly calls: string[];
  readonly logs: string[];
}> {
  const dir = await mkdtemp(join(tmpdir(), "review-delivery-"));
  dirs.push(dir);
  const calls: string[] = [];
  const logs: string[] = [];
  let tick = 0;
  const clock: DeliveryClock = {
    now: () => tick++,
    sleep: async () => undefined,
  };
  const task =
    options.businessOn === false
      ? undefined
      : fakeTask({
          calls,
          ...(options.failingFiles !== undefined ? { failing: options.failingFiles } : {}),
        });
  const input: DeliveryInput = {
    run: {
      ...runResult(options.findings ?? [], options.reviewsPath ?? join(dir, "reviews_all.json")),
      ...(options.repoSnapshotSide !== undefined
        ? { repoSnapshotSide: options.repoSnapshotSide }
        : {}),
    },
    identity: { caseId: "case-1", taskId: "task-1", cwd: options.cwd ?? dir },
    paths: { tasksRoot: dir, runsRoot: dir },
    repoPath: dir,
    coverageFiles: options.coverageFiles ?? [],
    model: { modelId: "m", baseUrl: "https://example.test" },
    limits: { confidenceMin: 0.5, severityMin: "P3" },
    mcp: {
      ...(task !== undefined ? { task } : {}),
      submittedFindingKeys: options.submitted ?? new Set(),
      reportedFiles: [...(options.reportedFiles ?? [])],
      flushTimeoutMs: 1_000,
    },
    tips: {
      semanticByMergeKey: new Map(options.semantic ?? []),
      uncoveredReasonByMergeKey: new Map(),
    },
    ...(options.opinions !== undefined ? { opinions: options.opinions } : {}),
    timing: { startedAt: 0 },
    ports: {
      oneShot: options.oneShot ?? {
        async generateSummary() {
          return { markdown: "# summary" };
        },
      },
      clock,
      log: (line) => logs.push(line),
      ...(options.progress !== undefined ? { progress: options.progress } : {}),
    },
  };
  return { input, dir, calls, logs };
}

test("正常路径：覆盖补报 → 进度收尾 → 总结，返回 stdout 文档与产物", async () => {
  const item = finding();
  const finished: ProgressSummary[] = [];
  const { input, dir, calls } = await makeInput({
    findings: [item],
    coverageFiles: ["src/a.ts", "src/b.ts"],
    submitted: new Set([findingMergeKey(item)]),
    semantic: new Map([[findingMergeKey(item), SEMANTIC]]),
    progress: { finish: (summary) => finished.push(summary) },
  });

  const outcome = await deliverReviewRun(input);

  expect(calls).toEqual(["report:src/a.ts", "report:src/b.ts", "summary"]);
  expect(outcome.timings.settleMs).toBe(5_000);
  expect(finished).toHaveLength(1);
  expect(finished[0]?.modelCalls).toBe(1);
  expect(outcome.deferredFailure).toBeUndefined();
  expect(JSON.parse(outcome.stdoutDocument)).toMatchObject({ ok: true, caseId: "case-1" });

  const tips = JSON.parse(await readFile(join(dir, "reviews_eval.json"), "utf8")) as unknown[];
  expect(tips).toHaveLength(1);
  const copy = JSON.parse(await readFile(join(dir, "review-result.json"), "utf8")) as unknown[];
  expect(copy).toEqual(tips);

  const index = JSON.parse(await readFile(join(dir, ".review-pi-session.json"), "utf8")) as {
    readonly taskId: string;
    readonly runId: string;
  };
  expect(index.taskId).toBe("task-1");
  expect(index.runId).toBe("run-1");
});

test("平台未收到：tips 仍保留全量意见，并逐条打 stderr 标记（ADR-0106）", async () => {
  const sent = finding({ id: "F001", line: 1 });
  const missed = finding({ id: "F002", line: 1, title: "同一行的另一条规则意见" });
  const { input, dir, logs } = await makeInput({
    findings: [sent, missed],
    submitted: new Set([findingMergeKey(sent)]),
    semantic: new Map([
      [findingMergeKey(sent), SEMANTIC],
      [findingMergeKey(missed), SEMANTIC],
    ]),
  });

  await deliverReviewRun(input);

  const tips = JSON.parse(await readFile(join(dir, "reviews_eval.json"), "utf8")) as {
    readonly reviewTips: readonly { readonly id?: string }[];
  }[];
  expect(tips.flatMap((file) => file.reviewTips.map((tip) => tip.id))).toEqual([
    "F001",
    "F002",
  ]);
  expect(logs.some((line) => line.includes("平台未收到 1 条中文意见"))).toBe(true);
  expect(
    logs.some((line) =>
      line.includes("平台未收到（tips 仍保留）：src/a.ts:1 (F002)"),
    ),
  ).toBe(true);
});

test("仓库快照侧别：base / mixed 打一行 stderr 提醒，head 静默", async () => {
  const base = await makeInput({
    repoSnapshotSide: {
      side: "base",
      headVotes: 0,
      baseVotes: 3,
      filesChecked: 2,
      filesSkipped: 0,
      filesWithoutHunks: 0,
    },
  });
  await deliverReviewRun(base.input);
  expect(base.logs.some((line) => line.includes("仓库快照") && line.includes("base"))).toBe(true);

  const head = await makeInput({
    repoSnapshotSide: {
      side: "head",
      headVotes: 3,
      baseVotes: 0,
      filesChecked: 2,
      filesSkipped: 0,
      filesWithoutHunks: 0,
    },
  });
  await deliverReviewRun(head.input);
  expect(head.logs.some((line) => line.includes("仓库快照"))).toBe(false);
});

test("tips 落盘失败：返回 deferredFailure，总结仍发送", async () => {
  const item = finding();
  const dir = await mkdtemp(join(tmpdir(), "review-delivery-blocked-"));
  dirs.push(dir);
  const blocker = join(dir, "blocker");
  await writeFile(blocker, "x");

  const { input, calls, logs } = await makeInput({
    findings: [item],
    submitted: new Set([findingMergeKey(item)]),
    semantic: new Map([[findingMergeKey(item), SEMANTIC]]),
    reviewsPath: join(blocker, "reviews_all.json"),
  });

  const outcome = await deliverReviewRun(input);

  expect(outcome.deferredFailure).toBeInstanceOf(Error);
  expect(calls).toContain("summary");
  expect(logs.some((line) => line.includes("中文产物落盘失败"))).toBe(true);
});

test("业务关闭：零 MCP 调用，仍产 tips（直接取自 Finding.tips）", async () => {
  const { input, dir, calls } = await makeInput({
    findings: [finding()],
    businessOn: false,
  });

  await deliverReviewRun(input);

  expect(calls).toEqual([]);
  const tips = JSON.parse(await readFile(join(dir, "reviews_eval.json"), "utf8")) as unknown[];
  expect(tips).toHaveLength(1);
});

test("全部被置信度过滤：tips 产 []", async () => {
  const { input, dir, logs } = await makeInput({
    findings: [finding({ confidence: 0.1 })],
    businessOn: false,
  });

  await deliverReviewRun(input);

  const tips = JSON.parse(await readFile(join(dir, "reviews_eval.json"), "utf8")) as unknown[];
  expect(tips).toEqual([]);
  expect(logs.some((line) => line.includes("置信度过滤丢弃 1 条"))).toBe(true);
});

test("覆盖补报只报差集；单文件失败只留痕不抛", async () => {
  const { input, calls, logs } = await makeInput({
    coverageFiles: ["a.ts", "b.ts", "c.ts"],
    reportedFiles: ["a.ts"],
    failingFiles: new Set(["b.ts"]),
  });

  await deliverReviewRun(input);

  expect(calls).toEqual(["report:b.ts", "report:c.ts", "summary"]);
  expect(logs.some((line) => line.includes("b.ts 失败（boom）"))).toBe(true);
});

test("session 索引写失败：只留痕，仍返回 stdout 文档", async () => {
  const dir = await mkdtemp(join(tmpdir(), "review-delivery-nocwd-"));
  dirs.push(dir);
  const blocker = join(dir, "blocker");
  await writeFile(blocker, "x");

  const { input, logs } = await makeInput({ cwd: join(blocker, "missing") });

  const outcome = await deliverReviewRun(input);

  expect(outcome.stdoutDocument.length).toBeGreaterThan(0);
  expect(logs.some((line) => line.includes("session 索引写入失败"))).toBe(true);
});

test("finalize：task.finish → events.flush → close，settleMs 来自 facade", async () => {
  const calls: string[] = [];
  const dir = await mkdtemp(join(tmpdir(), "review-finalize-"));
  dirs.push(dir);

  const outcome = await finalizeDelivery({
    taskId: "task-1",
    runsRoot: dir,
    task: fakeTask({ calls }),
    events: fakeEvents(calls),
    flushEnabled: true,
    flushTimeoutMs: 1_000,
    log: (line) => calls.push(`log:${line.trim()}`),
    clock: { now: () => 0, sleep: async () => undefined },
  });

  expect(calls).toEqual([
    "finish",
    "flush",
    "log:review-pi: MCP 上报 sent 1 / failed 0 / dropped 0",
    "close",
  ]);
  expect(outcome.settleMs).toBe(5_000);
});

test("finalize：业务关闭仍 flush/close 事件通道", async () => {
  const calls: string[] = [];
  const dir = await mkdtemp(join(tmpdir(), "review-finalize-events-"));
  dirs.push(dir);

  await finalizeDelivery({
    taskId: "task-1",
    runsRoot: dir,
    events: fakeEvents(calls),
    flushEnabled: true,
    flushTimeoutMs: 1_000,
    log: () => undefined,
    clock: { now: () => 0, sleep: async () => undefined },
  });

  expect(calls).toEqual(["flush", "close"]);
});

function skipTask(options: {
  readonly calls: string[];
  readonly started?: boolean;
  readonly summaryOk?: boolean;
}): DeliveryTaskPort {
  return fakeTask(options);
}

test("deliverSkip：业务开启时按文件逐个上报（每个文件一次）再发固定总结", async () => {
  const calls: string[] = [];
  const summaries: string[] = [];

  const outcome = await deliverSkip({
    identity: { caseId: "case-1", taskId: "task-1" },
    skip: { reason: "diff-too-large", message: "msg", diffLength: 100, maxChars: 10 },
    files: ["a.ts", "b.ts", "c.ts"],
    task: skipTask({ calls }),
    reportedFiles: [],
    log: () => undefined,
  });

  expect(calls).toEqual(["report:a.ts", "report:b.ts", "report:c.ts", "summary"]);
  expect(JSON.parse(outcome.stdoutDocument)).toEqual({
    ok: true,
    caseId: "case-1",
    skipped: "diff-too-large",
    findings: [],
  });
});

test("deliverSkip：业务关闭时零 MCP 调用，仍产 stdout 文档", async () => {
  const outcome = await deliverSkip({
    identity: { caseId: "case-1", taskId: "task-1" },
    skip: { reason: "no-reviewable-files", message: "msg", droppedFiles: 1, droppedChars: 5 },
    task: undefined,
    reportedFiles: [],
    log: () => undefined,
  });

  expect(JSON.parse(outcome.stdoutDocument)).toEqual({
    ok: true,
    caseId: "case-1",
    skipped: "no-reviewable-files",
    findings: [],
  });
});

test("deliverSkip：没有变更文件时仍发固定总结", async () => {
  const calls: string[] = [];

  await deliverSkip({
    identity: { caseId: "case-1", taskId: "task-1" },
    skip: { reason: "no-reviewable-files", message: "msg", droppedFiles: 2, droppedChars: 9 },
    task: skipTask({ calls }),
    reportedFiles: [],
    log: () => undefined,
  });

  expect(calls).toEqual(["summary"]);
});

test("deliverSkip：startTask 未发出时零 MCP 调用", async () => {
  const calls: string[] = [];

  await deliverSkip({
    identity: { caseId: "case-1", taskId: "task-1" },
    skip: { reason: "diff-too-large", message: "msg", diffLength: 100, maxChars: 10 },
    files: ["a.ts"],
    task: skipTask({ calls, started: false }),
    reportedFiles: [],
    log: () => undefined,
  });

  expect(calls).toEqual([]);
});

test("deliverSkip：summary 失败只留痕", async () => {
  const calls: string[] = [];
  const logs: string[] = [];

  await deliverSkip({
    identity: { caseId: "case-1", taskId: "task-1" },
    skip: { reason: "diff-too-large", message: "msg", diffLength: 100, maxChars: 10 },
    task: skipTask({ calls, summaryOk: false }),
    reportedFiles: [],
    log: (line) => logs.push(line),
  });

  expect(logs.some((line) => line.includes("MCP saveReviewSummary 失败（boom）"))).toBe(true);
});

test("diff-too-large 仍用固定文案", async () => {
  const calls: string[] = [];
  const summaries: string[] = [];
  const task: DeliveryTaskPort = {
    ...fakeTask({ calls }),
    async saveSummary(args) {
      summaries.push(args.markdownContent);
      return { ok: true, waitedMs: 0 };
    },
  };

  await deliverSkip({
    identity: { caseId: "case-1", taskId: "task-1" },
    skip: { reason: "diff-too-large", message: "msg", diffLength: 100, maxChars: 10 },
    task,
    reportedFiles: [],
    log: () => undefined,
  });

  expect(summaries).toEqual([DIFF_TOO_LARGE_SUMMARY_MARKDOWN]);
});

test("deliverSkip：无可检视文件用四节结构，不谎报未发现缺陷（ADR-0103）", async () => {
  const summaries: string[] = [];
  const task: DeliveryTaskPort = {
    ...fakeTask({ calls: [] }),
    async saveSummary(args) {
      summaries.push(args.markdownContent);
      return { ok: true, waitedMs: 0 };
    },
  };

  await deliverSkip({
    identity: { caseId: "case-1", taskId: "task-1" },
    skip: { reason: "no-reviewable-files", message: "msg", droppedFiles: 2, droppedChars: 9 },
    metrics: {
      changedFiles: 3,
      changedHunks: 4,
      changedLines: 20,
      modelCalls: 0,
      inputTokens: 0,
    },
    task,
    reportedFiles: [],
    log: () => undefined,
  });

  const markdown = summaries[0] ?? "";
  expect(markdown).toContain("## 检视总览");
  expect(markdown).toContain("| 变更规模 | 3 个文件 / 4 个 hunk（20 行变更） |");
  expect(markdown).toContain("| 预算使用 | 0 次调用 |");
  expect(markdown).toContain("| 资源加载 | 约 0 tokens |");
  expect(markdown).toContain("无可检视文件，跳过检视。");
  expect(markdown).not.toContain("未发现缺陷");
  expect(markdown).toContain("—（未检视任何文件，不作星级评价）");
  expect(markdown).not.toContain("### 高优先级意见速览");
});

test("意见文件（ADR-0152）：submit 记实际投递，eval 保留无 code 条目", async () => {
  const collector = new SubmitCollector({
    mode: "mr",
    taskId: "task-1",
    transport: { kind: "mcp", enabled: true },
    filters: { confidenceMin: 0.5, severityMin: "P3", genericReview: true },
  });
  // 模拟“源码行不可读”：平台收到该文件的空 tips，条目不进 submit。
  collector.recordFile({
    filePath: "src/a.ts",
    shard: 1,
    reviewTips: [],
    ok: true,
    reason: null,
  });
  collector.recordExcluded({
    findingId: "F001",
    filePath: "src/a.ts",
    lineNum: 1,
    reason: "code-unreadable",
  });
  const item = finding();
  const { input, dir } = await makeInput({
    findings: [item],
    submitted: new Set([findingMergeKey(item)]),
    semantic: new Map([[findingMergeKey(item), SEMANTIC]]),
    opinions: { collector },
  });

  const outcome = await deliverReviewRun(input);

  expect(outcome.deferredFailure).toBeUndefined();
  const submit = JSON.parse(
    await readFile(join(dir, REVIEWS_SUBMIT_FILENAME), "utf8"),
  ) as {
    files: { filePath: string; shard: number; reviewTips: unknown[]; ok: boolean }[];
    summary: unknown;
    excluded: unknown[];
  };
  expect(submit.files).toMatchObject([
    { filePath: "src/a.ts", shard: 1, reviewTips: [], ok: true },
  ]);
  expect(submit.summary).toEqual({ files: 1, tips: 0, filesFailed: 0 });
  expect(submit.excluded).toEqual([
    { findingId: "F001", filePath: "src/a.ts", lineNum: 1, reason: "code-unreadable" },
  ]);

  const evalText = await readFile(join(dir, REVIEWS_EVAL_FILENAME), "utf8");
  const evalDoc = JSON.parse(evalText) as {
    filePath: string;
    reviewTips: { code: string }[];
  }[];
  expect(evalDoc).toHaveLength(1);
  expect(evalDoc[0]?.filePath).toBe("src/a.ts");
  expect(evalDoc[0]?.reviewTips[0]).toMatchObject({ code: "" });
  expect(evalDoc[0]?.reviewTips[0]).not.toHaveProperty("mergeKey");

  // Phase 6：旧名别名停写。
  await expect(readFile(join(dir, REVIEWS_TIPS_ZH_FILENAME), "utf8")).rejects.toThrow(/ENOENT/);
  expect(await readFile(join(dir, "review-result.json"), "utf8")).toBe(evalText);
});
