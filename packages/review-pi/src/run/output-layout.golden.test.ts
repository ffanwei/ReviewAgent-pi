import type { FetchFunction } from "@earendil-works/pi-ai";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, expect, test } from "vitest";

import { fakeFetch, type FakeReply } from "../provider/fake-fetch.js";
import { runRepoSpike } from "../repo-spike/run.js";
import type { RepoSpikeOptions } from "../repo-spike/types.js";
import { DEFAULT_LIMITS, type SplitLimits } from "../shared/config.js";
import { DEFAULT_REVIEW_RUNTIME, type ReviewRuntime } from "../shared/review-runtime.js";
import { repoFixturePath } from "../testing/repos.js";
import { VUL4J_1_ISSUE } from "../testing/vul4j1-script.js";
import { runReview } from "./review-run.js";

/**
 * 输出布局 golden tree（ADR-0152）。
 *
 * - 用当前实现锁定 MR 单遍 / 分片的事实布局（回归基线）；
 * - 用 `test.fails` 标出 Repo 目标布局，Phase 2 改为普通断言。
 *
 * Phase 1 的任务级意见文件由 CLI 交付层写，不在这棵内核树里（见下方注释）。
 */

const dirs: string[] = [];

function tempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const ZERO = { promptTokens: 0, completionTokens: 0, cacheReadTokens: 0 } as const;

/** 一轮零工具：六相位各一条回复（stageCompression 固定 off） */
function sixPhase(): FakeReply[] {
  return [
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: '{"candidates":[]}', usage: ZERO },
    { text: '{"verdicts":[],"complete":true}', usage: ZERO },
  ];
}

/** 一个 `diff --git` 文件块（内容带唯一标记，便于分片隔离） */
function fileBlock(name: string, marker: string): string {
  return [
    `diff --git a/${name} b/${name}`,
    `--- a/${name}`,
    `+++ b/${name}`,
    "@@ -1,2 +1,3 @@",
    " line one",
    `+// ${marker}`,
    " line two",
  ].join("\n");
}

const ALPHA = "src/main/java/com/example/Alpha.java";
const BETA = "src/main/java/com/example/Beta.java";
const ONE_FILE_DIFF = fileBlock(ALPHA, "ALPHA");
const TWO_FILE_DIFF = `${fileBlock(ALPHA, "ALPHA")}\n${fileBlock(BETA, "BETA")}`;

function runtime(overrides: Partial<SplitLimits> = {}): ReviewRuntime {
  return {
    ...DEFAULT_REVIEW_RUNTIME,
    limits: {
      ...DEFAULT_LIMITS,
      sessionArtifacts: {
        opencodeCompat: true,
        opencodeTrace: true,
        cwdIndex: true,
        legacyNativeTranscripts: true,
      },
      // golden tree 只关心落点，不关心重试：固定单次尝试。
      retry: { ...DEFAULT_LIMITS.retry, maxAttempts: 1, reviewTurnAttempts: 1 },
      split: { ...DEFAULT_LIMITS.split, ...overrides },
      // 候选与 diff hunk 不保证精确重合；布局测试关闭区域过滤。
      findingScope: { enabled: false, contextLines: 10 },
    },
  };
}

function mrInput(
  runsRoot: string,
  diff: string,
  fetch: FetchFunction,
  overrides: Partial<SplitLimits> = {},
): Parameters<typeof runReview>[0] {
  return {
    caseId: "GOLDEN-MR",
    repoPath: repoFixturePath("sample"),
    diff,
    issueDescription: VUL4J_1_ISSUE,
    apiKey: "offline-test",
    fetch,
    runsRoot,
    rep: 1,
    runtime: runtime(overrides),
    ruleSkillLoader: async () => [],
  };
}

test("MR 单遍：任务级 runs/ + audit/ 当前布局", async () => {
  const runsRoot = tempDir("review-pi-golden-mr-");
  const script = fakeFetch(sixPhase());
  const run = await runReview(mrInput(runsRoot, ONE_FILE_DIFF, script.fetch));

  const runsDir = path.join(runsRoot, "runs");
  expect(existsSync(path.join(runsDir, "run.json"))).toBe(true);
  expect(existsSync(path.join(runsDir, "reviews_all.json"))).toBe(true);
  expect(existsSync(run.recordPath)).toBe(true);
  expect(existsSync(run.reviewsPath)).toBe(true);
  expect(run.auditPath.startsWith(path.join(runsRoot, "audit"))).toBe(true);
  expect(existsSync(run.auditPath)).toBe(true);

  const sessions = readdirSync(runsDir).filter((name) => name.startsWith("session-"));
  expect(sessions).toHaveLength(1);
  expect(existsSync(path.join(runsDir, "opencode", sessions[0] ?? ""))).toBe(true);

  // 内核不写任务级意见文件：`reviews_submit` / `reviews_eval` 由 CLI 交付层
  // （`deliverReviewRun`）从上报集投影落盘（ADR-0152）。
  expect(existsSync(path.join(runsDir, "reviews_submit.json"))).toBe(false);
  expect(existsSync(path.join(runsDir, "reviews_eval.json"))).toBe(false);
});

test("MR 分片：runs/shards/sNN/run-<ts> + audit 镜像", async () => {
  const runsRoot = tempDir("review-pi-golden-shard-");
  const script = fakeFetch([...sixPhase(), ...sixPhase()]);
  const run = await runReview(
    mrInput(runsRoot, TWO_FILE_DIFF, script.fetch, {
      enabled: true,
      maxShardChars: Math.max(fileBlock(ALPHA, "ALPHA").length, fileBlock(BETA, "BETA").length) + 1,
      maxShards: 4,
      concurrency: 1,
    }),
  );

  expect(run.record.shards?.map((shard) => shard.index)).toEqual([1, 2]);
  const shardsRoot = path.join(runsRoot, "runs", "shards");
  expect(readdirSync(shardsRoot).sort()).toEqual(["s01", "s02"]);

  for (const shard of ["s01", "s02"]) {
    const entries = readdirSync(path.join(shardsRoot, shard));
    expect(entries).toHaveLength(1);
    const entry = entries[0] ?? "";
    expect(entry).toMatch(/^run-\d{8}_\d{6}_\d{3}$/);
    const shardDir = path.join(shardsRoot, shard, entry);
    expect(readdirSync(shardDir).some((name) => name.startsWith("session-"))).toBe(true);
    expect(
      readdirSync(path.join(runsRoot, "audit", "shards", shard, entry)).some((name) =>
        name.endsWith(".json"),
      ),
    ).toBe(true);
  }
  // 不变量：路径里不再出现 runs/runs。
  expect(existsSync(path.join(runsRoot, "runs", "runs"))).toBe(false);

  const persisted = JSON.parse(readFileSync(path.join(runsRoot, "runs", "run.json"), "utf8")) as {
    shards: { transcriptFile: string; auditFile: string }[];
  };
  for (const shard of persisted.shards) {
    expect(shard.transcriptFile).toMatch(/^shards\/s\d{2}\/run-[^/]+\//);
    expect(shard.auditFile).toMatch(/^shards\/s\d{2}\/run-[^/]+\//);
    expect(existsSync(path.join(runsRoot, "runs", shard.transcriptFile))).toBe(true);
    expect(existsSync(path.join(runsRoot, "audit", shard.auditFile))).toBe(true);
  }
});

// Phase 1 的任务级意见文件由 CLI 交付 / 上报层写（`deliverReviewRun`、
// `reportShardFindings`、`reportFullRepoBatch`），内核 golden 树不含它们；
// 形状 / MCP 关闭仍产出 / 落盘分别由 `cli/submit-document.test.ts`、
// `cli/shard-report.test.ts`、`cli/full-repo-report.test.ts`、
// `cli/delivery.test.ts` 覆盖。

/** 临时仓库：两个可检视文件，`groupBy: none` + 1 文件/组 → 2 组 */
function repoFixture(): string {
  const root = tempDir("review-pi-golden-repo-");
  for (const [rel, text] of [
    ["src/a.ts", "export const a = 1;\n"],
    ["src/b.ts", "export const b = 2;\n"],
  ] as const) {
    const full = path.join(root, ...rel.split("/"));
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
  return root;
}

function repoOptions(root: string, outDir: string): RepoSpikeOptions {
  return {
    repoPath: root,
    outDir,
    groupBy: "none",
    maxFilesPerGroup: 1,
    maxGroupChars: 80_000,
    maxGroups: 500,
    maxFiles: 20,
    maxFileChars: 120_000,
    maxRounds: 1,
    groupConcurrency: 1,
    includeTests: false,
    dryRun: false,
  };
}

test("Repo 组布局：runs/groups/<slug>/attempt-01 + audit 镜像", async () => {
  const root = repoFixture();
  const outDir = tempDir("review-pi-golden-repo-out-");
  const script = fakeFetch([...sixPhase(), ...sixPhase()]);

  const code = await runRepoSpike(repoOptions(root, outDir), {
    apiKey: "test-key",
    baseUrl: "http://example.invalid",
    fetch: script.fetch,
    now: () => new Date("2026-12-14T00:00:00.000Z"),
  });
  expect(code).toBe(0);

  const groupsRoot = path.join(outDir, "runs", "groups");
  const slugs = readdirSync(groupsRoot).filter((name) => /^g\d{3}-/.test(name));
  expect(slugs).toHaveLength(2);
  for (const slug of slugs) {
    const attemptDir = path.join(groupsRoot, slug, "attempt-01");
    expect(readdirSync(path.join(groupsRoot, slug))).toEqual(["attempt-01"]);
    expect(existsSync(path.join(attemptDir, "run.json"))).toBe(true);
    // 组目录不落意见副本（ADR-0152）：任务级一份是唯一真源。
    expect(existsSync(path.join(attemptDir, "reviews_all.json"))).toBe(false);
    expect(existsSync(path.join(attemptDir, "request-timeline.jsonl"))).toBe(true);
    expect(readdirSync(attemptDir).some((name) => name.startsWith("session-"))).toBe(true);
    const auditDir = path.join(outDir, "audit", "groups", slug, "attempt-01");
    expect(readdirSync(auditDir).some((name) => name.endsWith(".json"))).toBe(true);
  }
  expect(existsSync(path.join(outDir, "runs", "runs"))).toBe(false);

  // 任务级记录 + 聚合审计 + 全量意见（带组来源）。
  const runRecord = JSON.parse(readFileSync(path.join(outDir, "runs", "run.json"), "utf8")) as {
    source: string;
    groups: { index: number; slug: string; attempt: number; recordFile?: string }[];
  };
  expect(runRecord.source).toBe("repo-scan");
  expect(runRecord.groups).toHaveLength(2);
  expect(runRecord.groups.map((group) => group.slug).sort()).toEqual([...slugs].sort());
  for (const group of runRecord.groups) {
    expect(group.attempt).toBe(1);
    expect(group.recordFile).toBe(`groups/${group.slug}/attempt-01/run.json`);
    expect(existsSync(path.join(outDir, "runs", group.recordFile ?? ""))).toBe(true);
  }
  const audits = readdirSync(path.join(outDir, "audit")).filter((name) => name.endsWith(".json"));
  expect(audits).toHaveLength(1);
  const aggregateAudit = JSON.parse(
    readFileSync(path.join(outDir, "audit", audits[0] ?? ""), "utf8"),
  ) as { groups?: { slug: string }[] };
  expect(aggregateAudit.groups?.map((group) => group.slug).sort()).toEqual([...slugs].sort());

  const reviews = JSON.parse(
    readFileSync(path.join(outDir, "runs", "reviews_all.json"), "utf8"),
  ) as { findings: unknown[] };
  expect(Array.isArray(reviews.findings)).toBe(true);

  // review-stats.runs[] 路径统一相对 <task> 且可解析（ADR-0152 Phase 5）。
  const stats = JSON.parse(
    readFileSync(path.join(outDir, "runs", "review-stats.json"), "utf8"),
  ) as { runs: { kind: string; attempt?: number; runDir?: string; recordPath?: string; auditPath?: string }[] };
  expect(stats.runs).toHaveLength(2);
  for (const entry of stats.runs) {
    expect(entry.kind).toBe("group");
    expect(entry.attempt).toBe(1);
    expect(entry.runDir).toMatch(/^runs\/groups\/g\d{3}-[^/]+\/attempt-01$/);
    for (const relative of [entry.runDir, entry.recordPath, entry.auditPath]) {
      expect(relative, JSON.stringify(entry)).toBeDefined();
      expect(
        existsSync(path.join(outDir, ...(relative as string).split("/"))),
        relative,
      ).toBe(true);
    }
  }
});
