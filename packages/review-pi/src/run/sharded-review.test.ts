import type { FetchFunction } from "@earendil-works/pi-ai";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, expect, test } from "vitest";
import type { RunProgressEvent } from "../contracts/progress.js";
import { fakeFetch, sseBody, type FakeReply, type FakeUsage } from "../provider/fake-fetch.js";
import { DEFAULT_LIMITS, type FindingScopeLimits, type SplitLimits } from "../shared/config.js";
import { DEFAULT_REVIEW_RUNTIME, type ReviewRuntime } from "../shared/review-runtime.js";
import { repoFixturePath } from "../testing/repos.js";
import { VUL4J_1_ISSUE } from "../testing/vul4j1-script.js";
import { runReview } from "./review-run.js";

/**
 * 大 MR 第二期编排层（ADR-0039）：
 * - 单 shard 零变更硬门（`split.enabled=false` / diff ≤ maxShardChars）；
 * - 预检错误（超片数）零模型请求；单块超预算改为按整 hunk 截取（ADR-0070）；
 * - 分片执行：每片输入只含本片 diff + 其他文件摘要，`review.get_diff` 只返回本片；
 * - findings 确定性合并、账目闭合、无部分结果；
 * - 进度事件只发一次 run.start/end 并带 shards 计数，片内事件带 shard 标签。
 */

const tempDirs: string[] = [];

function tempRunsRoot(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "review-pi-shards-"));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** 每个请求固定 usage：input = prompt − cacheRead（fake 帧口径） */
const USAGE: FakeUsage = { promptTokens: 30, completionTokens: 2, cacheReadTokens: 10 };
const ZERO_REPLY: FakeReply = { text: "ok", usage: USAGE };

/** 六相位零工具脚本（一轮 = 6 请求） */
function sixPhaseNoTool(): FakeReply[] {
  return [
    ZERO_REPLY,
    ZERO_REPLY,
    ZERO_REPLY,
    ZERO_REPLY,
    { text: '{"candidates":[]}', usage: USAGE },
    { text: '{"verdicts":[],"complete":true}', usage: USAGE },
  ];
}

/** 六相位脚本，Phase 5 产出候选、Phase 6 全部放行 */
function sixPhaseWithCandidate(candidate: Record<string, unknown>): FakeReply[] {
  return sixPhaseWithCandidates([candidate]);
}

/** 六相位脚本：Phase 5 产出多个候选，Phase 6 全部放行 */
function sixPhaseWithCandidates(candidates: readonly Record<string, unknown>[]): FakeReply[] {
  return [
    ZERO_REPLY,
    ZERO_REPLY,
    ZERO_REPLY,
    ZERO_REPLY,
    { text: JSON.stringify({ candidates }), usage: USAGE },
    {
      text: JSON.stringify({
        verdicts: candidates.map((candidate) => ({
          id: candidate.id,
          pass: true,
          reason: "evidence supports",
        })),
        complete: true,
      }),
      usage: USAGE,
    },
  ];
}

/** 一个 `diff --git` 文件块（内容带唯一标记，便于断言分片隔离） */
function fileBlock(name: string, marker: string): string {
  const lines = [
    `diff --git a/${name} b/${name}`,
    `--- a/${name}`,
    `+++ b/${name}`,
    "@@ -1,3 +1,3 @@",
    `-old ${marker}`,
    `+new ${marker}`,
    `+more ${marker} context`,
  ];
  for (let index = 0; index < 12; index += 1) {
    lines.push(`+padding ${marker} line ${String(index)}`);
  }
  return lines.join("\n");
}

const BLOCK_A = fileBlock("src/main/java/com/example/Alpha.java", "ALPHA-MARKER");
const BLOCK_B = fileBlock("src/main/java/com/example/Beta.java", "BETA-MARKER");
const TWO_FILE_DIFF = `${BLOCK_A}\n${BLOCK_B}`;

/** 同文件两个 hunk（用于「超预算按整 hunk 截取」用例：第二个 hunk 应被丢弃） */
function twoHunkBlock(name: string, marker: string): string {
  const tail = [
    "@@ -100,2 +100,2 @@",
    `-old tail ${marker}`,
    `+new tail ${marker}`,
  ];
  for (let index = 0; index < 12; index += 1) {
    tail.push(`+tail padding ${marker} line ${String(index)}`);
  }
  return [fileBlock(name, marker), ...tail].join("\n");
}

function splitRuntime(
  overrides: Partial<SplitLimits>,
  findingScope: FindingScopeLimits = DEFAULT_LIMITS.findingScope,
): ReviewRuntime {
  return {
    ...DEFAULT_REVIEW_RUNTIME,
    limits: {
      ...DEFAULT_LIMITS, priorityExperiment: "none",
      coverage: { ...DEFAULT_LIMITS.coverage, repair: { ...DEFAULT_LIMITS.coverage.repair, enabled: false } },
      sessionArtifacts: {
        opencodeCompat: true,
        opencodeTrace: true,
        cwdIndex: true,
        legacyNativeTranscripts: true,
      },
      // 分片用例只关心「哪一片、发了几次」，不关心重试：固定单次尝试，
      // 否则失败片的请求会被重试放大（ADR-0051 的行为另有专测覆盖）。
      retry: { ...DEFAULT_LIMITS.retry, maxAttempts: 1, reviewTurnAttempts: 1 },
      split: { ...DEFAULT_LIMITS.split, ...overrides },
      findingScope,
    },
  };
}

function baseInput(
  runsRoot: string,
  diff: string,
  runtime: ReviewRuntime,
  fetch: Parameters<typeof runReview>[0]["fetch"],
  emit?: (event: RunProgressEvent) => void,
): Parameters<typeof runReview>[0] {
  return {
    caseId: "SPLIT-1",
    repoPath: repoFixturePath("sample"),
    diff,
    issueDescription: VUL4J_1_ISSUE,
    apiKey: "offline-test",
    fetch,
    runsRoot,
    rep: 1,
    runtime,
    ruleSkillLoader: async () => [],
    ...(emit !== undefined ? { onProgress: emit } : {}),
  };
}

function candidate(
  id: string,
  file: string,
  line: number,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    severity: "P2",
    category: "BUG",
    file,
    line,
    title: "Missing null guard on a public method",
    description: "A public method dereferences its argument without a null guard.",
    evidence: [`${file}:${line} public int getBase() {`],
    rule: "NULL-001",
    confidence: 0.7,
    ...overrides,
  };
}

/** 读分片审计（run.json.shards[].auditFile 是 audit 根相对 POSIX 路径） */
function readShardAudit(runsRoot: string, auditFile: string): Record<string, unknown> {
  return JSON.parse(readFileSync(path.join(runsRoot, "audit", auditFile), "utf8")) as Record<
    string,
    unknown
  >;
}

test("单 shard 零变更：split.enabled=false 时大 diff 仍走单遍，事件/审计/记录无分片键", async () => {
  const runsRoot = tempRunsRoot();
  const events: RunProgressEvent[] = [];
  const script = fakeFetch(sixPhaseNoTool());
  const runtime = splitRuntime({ enabled: false, maxShardChars: 200 });

  const run = await runReview(
    baseInput(runsRoot, TWO_FILE_DIFF, runtime, script.fetch, (event) => events.push(event)),
  );

  expect(script.requests).toHaveLength(6);
  expect(run.transcriptPaths).toHaveLength(1);
  expect(run.record.shards).toBeUndefined();
  expect(events.filter((event) => event.kind === "run")).toHaveLength(2);
  expect(
    events.some(
      (event) =>
        (event.kind === "run" && event.shards !== undefined) ||
        (event.kind !== "run" && event.shard !== undefined),
    ),
  ).toBe(false);
  const audit = JSON.parse(readFileSync(run.auditPath, "utf8")) as Record<string, unknown>;
  expect(audit.shards).toBeUndefined();
  expect(audit.requests).toHaveLength(6);
});

test("单 shard 零变更：diff ≤ maxShardChars 时即使 enabled 也走单遍", async () => {
  const runsRoot = tempRunsRoot();
  const script = fakeFetch(sixPhaseNoTool());
  const runtime = splitRuntime({ enabled: true, maxShardChars: TWO_FILE_DIFF.length + 10 });

  const run = await runReview(baseInput(runsRoot, TWO_FILE_DIFF, runtime, script.fetch));

  expect(script.requests).toHaveLength(6);
  expect(run.record.shards).toBeUndefined();
  expect(run.recordPath).toBe(path.join(runsRoot, "runs", "run.json"));
  expect(run.transcriptPath).toBe(path.join(runsRoot, "runs", `session-${run.runId}.json`));
});

test("预检错误零模型请求：超片数不发请求、不落任何产物", async () => {
  const tooManyRuns = tempRunsRoot();
  const tooManyScript = fakeFetch(sixPhaseNoTool());
  const tooManyRuntime = splitRuntime({
    enabled: true,
    maxShardChars: Math.max(BLOCK_A.length, BLOCK_B.length) + 1,
    maxShards: 1,
  });
  await expect(
    runReview(baseInput(tooManyRuns, TWO_FILE_DIFF, tooManyRuntime, tooManyScript.fetch)),
  ).rejects.toThrow(/超过上限/);
  expect(tooManyScript.requests).toHaveLength(0);
  expect(existsSync(path.join(tooManyRuns, "runs", "run.json"))).toBe(false);
});

test("单块超预算不再报错：按整 hunk 截取后照常检视（单片也走分片路径）", async () => {
  const runsRoot = tempRunsRoot();
  const events: RunProgressEvent[] = [];
  const diff = twoHunkBlock("src/main/java/com/example/Huge.java", "HUGE-MARKER");
  const lines = diff.split("\n");
  const firstHunk = lines.findIndex((line) => line.startsWith("@@ "));
  const secondHunk = lines.findIndex((line, index) => index > firstHunk && line.startsWith("@@ "));
  const keptPrefix = lines.slice(0, secondHunk).join("\n");

  const script = fakeFetch(sixPhaseNoTool());
  const runtime = splitRuntime({ enabled: true, maxShardChars: keptPrefix.length });
  const run = await runReview(
    baseInput(runsRoot, diff, runtime, script.fetch, (event) => events.push(event)),
  );

  // 截取后照常跑完六阶段（不抛错、零模型请求从未发生）
  expect(script.requests).toHaveLength(6);
  expect(run.shardTruncation).toHaveLength(1);
  const record = run.shardTruncation?.[0];
  expect(record?.path).toBe("src/main/java/com/example/Huge.java");
  expect(record?.hunks).toBe(2);
  expect(record?.keptHunks).toBe(1);
  expect(record?.droppedHunks).toBe(1);
  expect(record?.dropped).toEqual([
    { index: 2, old: { start: 100, count: 2 }, new: { start: 100, count: 2 } },
  ]);
  expect(record?.keptChars).toBe(keptPrefix.length);
  expect(record?.originalChars).toBe(diff.length);

  const audit = JSON.parse(readFileSync(run.auditPath, "utf8")) as Record<string, unknown>;
  expect(audit.shardTruncation).toEqual([record]);
  // 覆盖账本：保留 hunk 1 + 截取丢弃 hunk 2 都进分母，后者标 truncated
  const coverage = audit.coverage as {
    counts: {
      hunks: number;
      notReached: number;
      byCause: Record<string, number>;
    };
  };
  expect(coverage.counts.hunks).toBe(2);
  expect(coverage.counts.notReached).toBe(2);
  expect(coverage.counts.byCause.truncated).toBe(1);
  const startEvent = events.find((event) => event.kind === "run" && event.state === "start");
  expect(startEvent !== undefined && startEvent.kind === "run" ? startEvent.shards : undefined).toEqual({
    total: 1,
  });
  expect(run.record.shards).toHaveLength(1);
});

test("分片执行：每片输入只含本片 diff + 其他文件摘要，review.get_diff 只返回本片", async () => {
  const runsRoot = tempRunsRoot();
  const runtime = splitRuntime({
    enabled: true,
    maxShardChars: Math.max(BLOCK_A.length, BLOCK_B.length) + 1,
    maxShards: 4,
    concurrency: 1,
  });
  // 第 1 片：Phase 3 内一次 review.get_diff（+1 请求）
  const shardOne: FakeReply[] = [
    ZERO_REPLY,
    ZERO_REPLY,
    { text: "check diff", toolCalls: [{ id: "call-diff-1", name: "review_get_diff", arguments: {} }], usage: USAGE },
    ZERO_REPLY,
    ZERO_REPLY,
    { text: '{"candidates":[]}', usage: USAGE },
    { text: '{"verdicts":[],"complete":true}', usage: USAGE },
  ];
  const script = fakeFetch([...shardOne, ...sixPhaseNoTool()]);

  const run = await runReview(baseInput(runsRoot, TWO_FILE_DIFF, runtime, script.fetch));

  expect(script.requests).toHaveLength(13);
  expect(run.record.shards).toHaveLength(2);
  const [first, second] = run.record.shards ?? [];
  expect(first?.index).toBe(1);
  expect(second?.index).toBe(2);
  expect(first?.files).toBe(1);
  expect(second?.files).toBe(1);
  expect(first?.chars).toBe(BLOCK_A.length);
  expect(second?.chars).toBe(BLOCK_B.length);

  const auditOne = readShardAudit(runsRoot, first?.auditFile as string);
  const auditTwo = readShardAudit(runsRoot, second?.auditFile as string);
  const requestOne = (auditOne.requests as { wireBody: string; messages: { content: string }[] }[])[0];
  const initialOne = JSON.parse(requestOne?.wireBody as string).messages[1].content as string;
  const requestTwo = (auditTwo.requests as { wireBody: string; messages: { content: string }[] }[])[0];
  const initialTwo = JSON.parse(requestTwo?.wireBody as string).messages[1].content as string;

  // 片 1 有 A 的正文，B 只出现在「其他文件摘要」里（路径，不含正文）
  expect(initialOne).toContain("ALPHA-MARKER");
  expect(initialOne).not.toContain("BETA-MARKER");
  expect(initialOne).toContain("Other files changed in this MR");
  expect(initialOne).toContain("src/main/java/com/example/Beta.java");
  // 片 2 反之
  expect(initialTwo).toContain("BETA-MARKER");
  expect(initialTwo).not.toContain("ALPHA-MARKER");
  expect(initialTwo).toContain("src/main/java/com/example/Alpha.java");

  // review.get_diff 工具结果 = 本片 diff（只含 A）
  const toolLog = auditOne.toolCallLog as { name: string; resultSummary: string }[];
  expect(toolLog).toHaveLength(1);
  expect(toolLog[0]?.name).toBe("review.get_diff");
  expect(toolLog[0]?.resultSummary).toContain("ALPHA-MARKER");
  expect(toolLog[0]?.resultSummary).not.toContain("BETA-MARKER");
});

test("分片 findings 合并 + 账目闭合 + run.json.shards 可寻址", async () => {
  const runsRoot = tempRunsRoot();
  const runtime = splitRuntime(
    {
      enabled: true,
      maxShardChars: Math.max(BLOCK_A.length, BLOCK_B.length) + 1,
      maxShards: 4,
      // 本用例用一份顺序脚本（第 1 片的回复在前）：必须串行执行，否则两片
      // 抢同一条脚本回复会让「哪片产出哪条候选」变成竞态。
      concurrency: 1,
    },
    // 本用例专门验证「跨片同位置候选合并」：第 2 片故意重报第 1 片的文件，
    // 默认的非 diff 区域过滤会（正确地）把它挡在片外，故这里关闭过滤。
    { enabled: false, contextLines: 10 },
  );
  const alpha = "src/main/java/com/example/Alpha.java";
  const beta = "src/main/java/com/example/Beta.java";
  const shardOneCandidate = candidate("F001", alpha, 11, { severity: "P2", confidence: 0.6 });
  const mergedCandidate = candidate("F001", alpha, 11, {
    severity: "P1",
    confidence: 0.9,
    description: "A public method dereferences its argument without a null guard (confirmed).",
    evidence: [`${alpha}:11 public int getBase() {`, `${alpha}:12 a second line`],
  });
  const extraCandidate = candidate("F002", beta, 5, {
    title: "Unused import left behind",
    severity: "P3",
    rule: "STYLE-001",
  });
  const script = fakeFetch([
    ...sixPhaseWithCandidate(shardOneCandidate),
    ...sixPhaseWithCandidates([mergedCandidate, extraCandidate]),
  ]);

  const events: RunProgressEvent[] = [];
  const run = await runReview(
    baseInput(runsRoot, TWO_FILE_DIFF, runtime, script.fetch, (event) => events.push(event)),
  );

  // 请求数：2 片 × 6 相位（候选在同一相位内产出，不额外请求）
  expect(script.requests).toHaveLength(12);
  const shards = run.record.shards ?? [];
  expect(shards.map((shard) => shard.index)).toEqual([1, 2]);

  // findings：同 (file, line, title) 跨片合并；不同落点保留并按文件顺序编号
  const findings = run.record.baseline.findings;
  expect(findings.map((finding) => finding.id)).toEqual(["F001", "F002"]);
  expect(findings[0]?.line).toBe(11);
  expect(findings[0]?.severity).toBe("P1");
  expect(findings[0]?.confidence).toBe(0.9);
  expect(findings[0]?.evidence).toEqual([
    `${alpha}:11 public int getBase() {`,
    `${alpha}:12 a second line`,
  ]);
  expect(findings[1]?.file).toBe(beta);

  // 账目闭合：usage = 各片之和，rounds = 最大，toolCalls 求和
  expect(run.record.baseline.usage).toEqual({
    inputTokens: 12 * 20,
    outputTokens: 12 * 2,
    cacheReadTokens: 12 * 10,
  });
  expect(run.record.baseline.rounds).toBe(1);
  let usageFromShards = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
  let toolCallsFromShards = 0;
  for (const shard of shards) {
    usageFromShards = {
      inputTokens: usageFromShards.inputTokens + shard.usage.inputTokens,
      outputTokens: usageFromShards.outputTokens + shard.usage.outputTokens,
      cacheReadTokens: usageFromShards.cacheReadTokens + (shard.usage.cacheReadTokens ?? 0),
    };
    toolCallsFromShards += shard.toolCalls;
  }
  expect(usageFromShards).toEqual(run.record.baseline.usage);
  expect(toolCallsFromShards).toBe(run.record.baseline.toolCalls);

  // 聚合审计：正文为空（正文在各片），shards[] 记全量
  const audit = JSON.parse(readFileSync(run.auditPath, "utf8")) as Record<string, unknown>;
  expect(audit.requests).toEqual([]);
  expect(audit.toolCallLog).toEqual([]);
  const shardAudits = audit.shards as { index: number; status: string; filePaths: string[] }[];
  expect(shardAudits.map((entry) => entry.index)).toEqual([1, 2]);
  expect(shardAudits.every((entry) => entry.status === "ok")).toBe(true);
  expect(shardAudits[0]?.filePaths).toEqual([alpha]);

  // 聚合 run.json 落盘；片内转录/审计可寻址且文件存在
  const recordPath = path.join(runsRoot, "runs", "run.json");
  expect(run.recordPath).toBe(recordPath);
  const persisted = JSON.parse(readFileSync(recordPath, "utf8")) as {
    shards: { transcriptFile: string; auditFile: string }[];
  };
  expect(persisted.shards).toHaveLength(2);
  for (const shard of persisted.shards) {
    expect(existsSync(path.join(runsRoot, "runs", shard.transcriptFile))).toBe(true);
    expect(existsSync(path.join(runsRoot, "audit", shard.auditFile))).toBe(true);
  }
  expect(run.transcriptPaths).toHaveLength(2);
  expect(run.transcriptPaths.every((file) => file.includes(`${path.sep}shards${path.sep}`))).toBe(
    true,
  );
  // 聚合 reviews_all.json 只有一份，findings 与记录同源；每条带片来源（ADR-0152）
  const reviews = JSON.parse(readFileSync(run.reviewsPath, "utf8")) as {
    findings: { id: string; shard?: number }[];
  };
  expect(reviews.findings.map((finding) => finding.id)).toEqual(["F001", "F002"]);
  expect(reviews.findings.map((finding) => finding.shard)).toEqual([1, 2]);

  // 进度：一次 run.start（shards.total=2）+ 一次 run.end（ok=2/failed=0）；片内事件带标签
  const runEvents = events.filter((event) => event.kind === "run");
  expect(runEvents).toHaveLength(2);
  const start = runEvents[0];
  expect(start?.kind === "run" && start.state === "start" ? start.shards : undefined).toEqual({
    total: 2,
  });
  const end = runEvents[1];
  expect(end?.kind === "run" && end.state === "end" ? end.shards : undefined).toEqual({
    total: 2,
    ok: 2,
    failed: 0,
  });
  const nonRun = events.filter((event) => event.kind !== "run");
  expect(nonRun.length).toBeGreaterThan(0);
  expect(nonRun.every((event) => event.shard !== undefined)).toBe(true);
  expect(new Set(nonRun.map((event) => event.shard?.index))).toEqual(new Set([1, 2]));
});

test("第二片失败：退出抛错、不写聚合产物，已完成的片产物保留（无部分结果）", async () => {
  const runsRoot = tempRunsRoot();
  const runtime = splitRuntime({
    enabled: true,
    maxShardChars: Math.max(BLOCK_A.length, BLOCK_B.length) + 1,
    maxShards: 4,
    concurrency: 1,
  });
  // 只够第 1 片（6 请求），第 2 片第一个请求就耗尽脚本 → 抛错
  const script = fakeFetch(sixPhaseNoTool());
  const events: RunProgressEvent[] = [];

  await expect(
    runReview(
      baseInput(runsRoot, TWO_FILE_DIFF, runtime, script.fetch, (event) => events.push(event)),
    ),
  ).rejects.toThrow(/检视回合失败/);
  expect(script.requests).toHaveLength(7);

  // 聚合产物一律不写
  expect(existsSync(path.join(runsRoot, "runs", "run.json"))).toBe(false);
  expect(existsSync(path.join(runsRoot, "runs", "reviews_all.json"))).toBe(false);
  // 第 1 片的产物保留（shards/s01/run-…/ 里应有转录）
  const shardsDir = path.join(runsRoot, "runs", "shards");
  const shardNames = existsSync(shardsDir) ? readdirSync(shardsDir) : [];
  expect(shardNames.sort()).toEqual(["s01", "s02"]);
  const s01Entries = readdirSync(path.join(shardsDir, "s01"));
  expect(s01Entries).toHaveLength(1);
  const shardOneDir = path.join(shardsDir, "s01", s01Entries[0] as string);
  expect(existsSync(shardOneDir)).toBe(true);
  const files = readdirSync(shardOneDir);
  expect(files.some((file) => file.startsWith("session-"))).toBe(true);
  // 片内不落意见副本（ADR-0152）：意见只在任务级一份。
  expect(files).not.toContain("reviews_all.json");

  // 进度：run.start 带片数、run.end 为 failed
  const runEvents = events.filter((event) => event.kind === "run");
  expect(runEvents).toHaveLength(2);
  expect(
    runEvents[0]?.kind === "run" && runEvents[0].state === "start"
      ? runEvents[0].shards
      : undefined,
  ).toEqual({ total: 2 });
  expect(
    runEvents[1]?.kind === "run" && runEvents[1].state === "end"
      ? runEvents[1].status
      : undefined,
  ).toBe("failed");
});

// ---- 片级上报回调（ADR-0045：onShardFindings） ----

test("单片路径：hook 恰好一次，label {index:1,total:1}，findings 即该片定型结果，files = 整份 diff 的文件", async () => {
  const runsRoot = tempRunsRoot();
  const runtime = splitRuntime({ enabled: false, maxShardChars: 200 });
  const script = fakeFetch(
    sixPhaseWithCandidate(candidate("C1", "src/main/java/com/example/Alpha.java", 3)),
  );
  const seen: { label: { index: number; total: number }; findings: unknown[]; files: string[] }[] = [];

  const run = await runReview({
    ...baseInput(runsRoot, BLOCK_A, runtime, script.fetch),
    onShardFindings: async (label, findings, files) => {
      seen.push({ label, findings: [...findings], files: [...files] });
    },
  });

  expect(seen).toHaveLength(1);
  expect(seen[0]?.label).toEqual({ index: 1, total: 1 });
  expect(seen[0]?.findings).toEqual(run.record.baseline.findings);
  // 第三参数 = 单片路径的整份 diff 文件清单（供「没有意见也按文件上报」）
  expect(seen[0]?.files).toEqual(["src/main/java/com/example/Alpha.java"]);
  // 不注入任何上报语义：请求面与产物面不受影响（6 请求、聚合产物在位）
  expect(script.requests).toHaveLength(6);
  expect(run.record.baseline.findings).toHaveLength(1);
});

test("分片路径：每片一次、label 带片号、串行 await（上一片回调完成才开下一片）", async () => {
  const runsRoot = tempRunsRoot();
  const runtime = splitRuntime({
    enabled: true,
    maxShardChars: Math.max(BLOCK_A.length, BLOCK_B.length) + 1,
    maxShards: 4,
    concurrency: 1,
  });
  // 第 1 片产 1 条候选（文件 A），第 2 片产 1 条候选（文件 B）
  const script = fakeFetch([
    ...sixPhaseWithCandidate(candidate("C1", "src/main/java/com/example/Alpha.java", 3)),
    ...sixPhaseWithCandidate(candidate("C2", "src/main/java/com/example/Beta.java", 5)),
  ]);
  const order: string[] = [];
  const labels: { index: number; total: number }[] = [];
  const filesByShard: string[][] = [];

  await runReview({
    ...baseInput(runsRoot, TWO_FILE_DIFF, runtime, script.fetch),
    onShardFindings: async (label, findings, files) => {
      labels.push({ ...label });
      filesByShard.push([...files]);
      order.push(`s${String(label.index)}:start(${String(findings.length)})`);
      // 让第 1 片的回调慢一拍：若 run 层不等它，s2 的 start 会插到 s1:end 之前
      if (label.index === 1) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      order.push(`s${String(label.index)}:end`);
    },
  });

  expect(labels).toEqual([
    { index: 1, total: 2 },
    { index: 2, total: 2 },
  ]);
  // 每片只带自己的文件（不重复上报别片的文件）
  expect(filesByShard).toEqual([
    ["src/main/java/com/example/Alpha.java"],
    ["src/main/java/com/example/Beta.java"],
  ]);
  expect(order).toEqual(["s1:start(1)", "s1:end", "s2:start(1)", "s2:end"]);
});

test("hook 抛错 = 实现方 bug：run 层吞掉，检视照常成功（旁路纪律）", async () => {
  const runsRoot = tempRunsRoot();
  const runtime = splitRuntime({ enabled: false, maxShardChars: 200 });
  const script = fakeFetch(sixPhaseNoTool());

  const run = await runReview({
    ...baseInput(runsRoot, BLOCK_A, runtime, script.fetch),
    onShardFindings: async () => {
      throw new Error("reporting blew up");
    },
  });

  expect(run.record.baseline.findings).toEqual([]);
  expect(script.requests).toHaveLength(6);
});

/**
 * F-03：按请求体里的片内标记分派回复（fakeFetch 是位置队列，并行下顺序会交错）。
 * 两片各 6 个相位；第 5 相位给本片候选，第 6 相位放行。
 */
function shardAwareFetch(alpha: string, beta: string): FetchFunction {
  const counts = new Map<string, number>();
  const candidates: Record<string, Record<string, unknown>> = {
    A: candidate("F001", alpha, 11),
    B: candidate("F001", beta, 5, {
      title: "Unused import left behind",
      rule: "STYLE-001",
    }),
  };
  return async (_input, init) => {
    const raw = init?.body;
    const body = typeof raw === "string" ? raw : JSON.stringify(raw ?? "");
    const key = body.includes("ALPHA-MARKER") ? "A" : "B";
    const call = (counts.get(key) ?? 0) + 1;
    counts.set(key, call);
    const reply: FakeReply =
      call === 5
        ? { text: JSON.stringify({ candidates: [candidates[key]] }), usage: USAGE }
        : call === 6
          ? {
              text: JSON.stringify({
                verdicts: [{ id: "F001", pass: true, reason: "evidence supports" }],
                complete: true,
              }),
              usage: USAGE,
            }
          : ZERO_REPLY;
    return new Response(sseBody(reply), {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  };
}

test("F-03 并行分片：findings / usage 与串行一致，片级时间线不串写", async () => {
  const alpha = "src/main/java/com/example/Alpha.java";
  const beta = "src/main/java/com/example/Beta.java";
  const runtime = splitRuntime({
    enabled: true,
    maxShardChars: Math.max(BLOCK_A.length, BLOCK_B.length) + 1,
    maxShards: 4,
  });
  const parallelRuntime: ReviewRuntime = {
    ...runtime,
    limits: {
      ...runtime.limits,
      split: { ...runtime.limits.split, concurrency: 2 },
    },
  };

  const serialRoot = tempRunsRoot();
  const serial = await runReview(
    baseInput(serialRoot, TWO_FILE_DIFF, runtime, shardAwareFetch(alpha, beta)),
  );
  const parallelRoot = tempRunsRoot();
  const parallel = await runReview(
    baseInput(parallelRoot, TWO_FILE_DIFF, parallelRuntime, shardAwareFetch(alpha, beta)),
  );

  const findingsOf = (run: typeof serial) =>
    run.record.baseline.findings.map((finding) => ({
      file: finding.file,
      line: finding.line,
      title: finding.title,
      severity: finding.severity,
      confidence: finding.confidence,
      evidence: finding.evidence,
    }));
  expect(findingsOf(parallel)).toEqual(findingsOf(serial));
  expect(parallel.record.baseline.usage).toEqual(serial.record.baseline.usage);
  expect(parallel.record.shards?.length).toBe(2);

  // 每片各写各的请求时间线：先建 runDir 后开文件；并行不应翻倍/串写。
  const timelineLines = (root: string, run: typeof serial): number[] =>
    (run.record.shards ?? []).map((shard) => {
      const file = path.join(
        root,
        "runs",
        path.dirname(shard.transcriptFile ?? ""),
        "request-timeline.jsonl",
      );
      return readFileSync(file, "utf8")
        .split(/\r?\n/)
        .filter((line) => line.trim() !== "").length;
    });
  const serialLines = timelineLines(serialRoot, serial);
  expect(serialLines.every((count) => count > 0)).toBe(true);
  expect(timelineLines(parallelRoot, parallel)).toEqual(serialLines);
});

test("F-04 warn：证据接地计数进审计，且不丢候选", async () => {
  const runsRoot = tempRunsRoot();
  const alpha = "src/main/java/com/example/Alpha.java";
  const runtime: ReviewRuntime = {
    ...splitRuntime({ enabled: false, maxShardChars: 200 }),
    limits: {
      ...DEFAULT_LIMITS, priorityExperiment: "none",
      coverage: { ...DEFAULT_LIMITS.coverage, repair: { ...DEFAULT_LIMITS.coverage.repair, enabled: false } },
      evidence: { mode: "warn", minMatchChars: 10 },
      retry: { ...DEFAULT_LIMITS.retry, maxAttempts: 1, reviewTurnAttempts: 1 },
    },
  };
  const candidateWithCode = candidate("F001", alpha, 11, {
    evidence: [`${alpha}:11 — public int getBase() {`],
  });
  const run = await runReview(
    baseInput(runsRoot, BLOCK_A, runtime, fakeFetch(sixPhaseWithCandidate(candidateWithCode)).fetch),
  );
  const audit = JSON.parse(readFileSync(run.auditPath, "utf8")) as {
    evidenceGrounding?: Record<string, number | string>;
  };
  expect(audit.evidenceGrounding).toMatchObject({
    mode: "warn",
    checked: 1,
    grounded: 1,
    unverified: 0,
    unverifiable: 0,
    dropped: 0,
  });
  expect(run.record.baseline.findings).toHaveLength(1);
});

function riskBlock(name: string, marker: string): string {
  return `${fileBlock(name, marker)}\n+if (ready) update();`;
}

const RISK_A = riskBlock("src/main/java/com/example/Alpha.java", "ALPHA-MARKER");
const RISK_B = riskBlock("src/main/java/com/example/Beta.java", "BETA-MARKER");
const RISK_DIFF = `${RISK_A}\n${RISK_B}`;

function completenessRuntime(enabled: boolean): ReviewRuntime {
  const base = splitRuntime({
    enabled: true,
    maxShardChars: Math.max(RISK_A.length, RISK_B.length) + 1,
    maxShards: 4,
    concurrency: 1,
  });
  return {
    ...base,
    limits: {
      ...base.limits,
      coverage: {
        ...base.limits.coverage,
        candidateCompleteness: { ...base.limits.coverage.candidateCompleteness, enabled },
      },
    },
  };
}

function completenessShardFetch() {
  const counts = new Map<string, number>();
  let totalCalls = 0;
  const fetch: FetchFunction = async (_input, init) => {
    totalCalls += 1;
    const body = String(init?.body ?? "");
    const key = body.includes("ALPHA-MARKER") ? "A" : "B";
    const call = (counts.get(key) ?? 0) + 1;
    counts.set(key, call);
    const file = key === "A"
      ? "src/main/java/com/example/Alpha.java"
      : "src/main/java/com/example/Beta.java";
    if (call <= 6) {
      const reply: FakeReply = call === 5
        ? { text: JSON.stringify({ candidates: [candidate("C1", file, 3)] }), usage: USAGE }
        : call === 6
          ? { text: JSON.stringify({ verdicts: [{ id: "C1", pass: true, reason: "ok" }], complete: true }), usage: USAGE }
          : ZERO_REPLY;
      return new Response(sseBody(reply), { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    const parsed = JSON.parse(body) as { messages: { role: string; content: string }[] };
    const user = parsed.messages.at(-1)?.content ?? "";
    let text: string;
    if (call === 7) {
      const existingId = /"id"\s*:\s*"([^"]+)"/.exec(user)?.[1];
      if (existingId === undefined) throw new Error("CC request missing existing id");
      text = JSON.stringify({
        kind: "additional-independent-issues",
        hunk: 1,
        issues: [{
          rootCauseDifference: `CC ${key} independent failure`,
          comparedTo: [existingId],
          candidate: {
            id: "CC-TMP",
            severity: "P1",
            category: "可靠性",
            file,
            line: 2,
            title: `CC ${key} unique defect`,
            description: "independent CC failure",
            evidence: [`${file}:2 new code`],
            rule: `CC-${key}`,
            confidence: 0.8,
            tips: {
              review: "#### [问题描述]\n\nCC\n\n#### [影响评估]\n\nfailure",
              suggestion: "#### [重构思路]\n\nfix\n\n#### [修改示例]\n\nhandle it",
              subcategory: "逻辑错误",
            },
          },
        }],
      });
    } else if (call === 8) {
      const id = /"id"\s*:\s*"(CC-[^"]+)"/.exec(user)?.[1];
      if (id === undefined) throw new Error(`CC verifier missing id: ${user}`);
      text = JSON.stringify({ verdicts: [{ id, pass: true, reason: "independent" }] });
    } else {
      throw new Error(`unexpected CC call ${String(call)}`);
    }
    return new Response(JSON.stringify({
      choices: [{ message: { role: "assistant", content: text } }],
      usage: { prompt_tokens: 30, completion_tokens: 2, prompt_cache_hit_tokens: 10 },
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  return { fetch, calls: () => totalCalls };
}

test("RQ-27 多分片集成：默认 off 零漂移，on 聚合 findings/coverage/audit/usage", async () => {
  const offFetch = completenessShardFetch();
  const off = await runReview(baseInput(tempRunsRoot(), RISK_DIFF, completenessRuntime(false), offFetch.fetch));
  expect(off.record.baseline.findings).toHaveLength(2);
  expect(off.record.baseline.audit.candidateCompleteness).toBeUndefined();
  expect(offFetch.calls()).toBe(12);
  const offAudit = JSON.parse(readFileSync(off.auditPath, "utf8")) as Record<string, unknown>;
  expect(offAudit.candidateCompleteness).toBeUndefined();

  const onFetch = completenessShardFetch();
  const on = await runReview(baseInput(tempRunsRoot(), RISK_DIFF, completenessRuntime(true), onFetch.fetch));
  expect(onFetch.calls()).toBe(16);
  expect(on.record.baseline.findings).toHaveLength(4);
  expect(on.record.baseline.findings.filter((finding) => finding.title.startsWith("CC "))).toHaveLength(2);
  expect(on.record.baseline.audit.candidateCompleteness).toMatchObject({
    requests: 2,
    candidates: 2,
    acceptedFindings: 2,
  });
  const audit = JSON.parse(readFileSync(on.auditPath, "utf8")) as any;
  expect(audit.candidateCompleteness).toMatchObject({
    enabled: true,
    candidateHunks: 2,
    eligibleHunks: 2,
    hunksSent: 2,
    requests: 2,
    acceptedFindings: 2,
  });
  expect(audit.candidateCompleteness.candidatesAudit.map((item: { id: string }) => item.id)).toEqual([
    "CC-S01-001", "CC-S02-001",
  ]);
  expect(audit.candidateCompleteness.hunks.map((item: { outcome: string }) => item.outcome)).toEqual(["accepted", "accepted"]);
  const ccHunks = audit.coverage.files.flatMap((file: any) => file.hunks)
    .filter((hunk: any) => (hunk.sources ?? []).includes("candidate-completeness"));
  expect(ccHunks).toHaveLength(2);
  expect(audit.candidateCompleteness.usage).toEqual({ inputTokens: 80, outputTokens: 8, cacheReadTokens: 40 });
  expect(on.record.baseline.usage).toEqual({ inputTokens: 240, outputTokens: 24, cacheReadTokens: 120 });
  expect(on.usageLedger.aggregate().usage).toEqual({ inputTokens: 320, outputTokens: 32, cacheReadTokens: 160 });
});
