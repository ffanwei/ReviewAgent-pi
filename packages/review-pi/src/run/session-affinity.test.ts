import { expect, test } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll } from "vitest";
import type { FetchFunction } from "@earendil-works/pi-ai";
import { sseBody, type FakeReply } from "../provider/fake-fetch.js";
import { completeOneShot } from "../provider/one-shot-llm.js";
import { DEFAULT_REVIEW_RUNTIME, type ReviewRuntime } from "../shared/review-runtime.js";
import { goldenFixture } from "../testing/golden.js";
import { repoFixturePath } from "../testing/repos.js";
import { VUL4J_1_ISSUE } from "../testing/vul4j1-script.js";
import { runAgentReviewLoop } from "../loop/agent-review-loop.js";
import { buildReviewToolkit } from "../tools/toolkit.js";
import type { LlmMessage } from "../contracts/llm.js";
import type { RuleSkill } from "../knowledge/rule-skill.js";
import { runReview } from "./review-run.js";

// 会话亲和（ST-01）：X-Session-Id 路由会话键的发送矩阵。
// - one-shot：sessionId 在场 → 头存在；缺席 → 无头（零行为变化）；
// - loop：routingSessionId 在场 → 主会话与 Skill 分叉的每个请求同键；
// - run（MR）：sessionAffinity.mr 默认关；开 → 全请求带 reviewagent-<uuid4>，
//   两次 run 各自新 id（检视单元边界生成）；
// - run（repo）：sessionAffinity.repo 默认开；
// - 审计字节零污染（WireRequest 冻结契约不含头）。

const tempDirs: string[] = [];
function tempRunsRoot(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "review-pi-affinity-"));
  tempDirs.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const ZERO = { promptTokens: 0, completionTokens: 0, cacheReadTokens: 0 } as const;

/** 记录请求头的 fake fetch（SSE 回复与 fake-fetch 同渲染器） */
function headerRecordingFetch(replies: readonly FakeReply[]): {
  readonly fetch: FetchFunction;
  readonly headers: () => Record<string, string>[];
} {
  const seen: Record<string, string>[] = [];
  let calls = 0;
  const fetch = (async (_input: unknown, init?: RequestInit) => {
    calls += 1;
    const entry: Record<string, string> = {};
    for (const [key, value] of new Headers(init?.headers).entries()) {
      entry[key] = value;
    }
    seen.push(entry);
    const reply = replies[calls - 1];
    if (reply === undefined) {
      throw new Error(`no scripted reply for request ${calls}`);
    }
    return new Response(sseBody(reply), {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  }) as FetchFunction;
  return { fetch, headers: () => seen.map((entry) => ({ ...entry })) };
}

const UUID_RE = /^reviewagent-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** 一轮零工具六相位语料（phase-5 空候选 / phase-6 complete） */
function sixPhaseNoToolCorpus(): FakeReply[] {
  return [
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: '{"candidates":[]}', usage: ZERO },
    { text: '{"verdicts":[],"complete":true}', usage: ZERO },
  ];
}

// ---- one-shot：头缝 ----

test("completeOneShot：sessionId 在场 → X-Session-Id 头；缺席 → 无头", async () => {
  const completion = (sessionId?: string) => {
    const rec = headerRecordingFetch([
      { text: '{"candidates":[]}', usage: ZERO },
    ]);
    return completeOneShot({
      baseUrl: "https://gw.example.com/v1",
      apiKey: "sk-test",
      modelId: "deepseek-v4-flash",
      system: "sys",
      user: "user",
      timeoutMs: 5_000,
      responseFormat: "json_object",
      ...(sessionId !== undefined ? { sessionId } : {}),
      fetch: rec.fetch,
    }).then(() => rec.headers());
  };

  const withId = await completion("reviewagent-fixed-key");
  expect(withId[0]?.["x-session-id"]).toBe("reviewagent-fixed-key");

  const withoutId = await completion(undefined);
  expect("x-session-id" in (withoutId[0] ?? {})).toBe(false);
});

// ---- loop：主会话与 Skill 分叉共用同一个路由会话键 ----

const SYSTEM = "affinity-test system prompt";
const INITIAL: readonly LlmMessage[] = [{ role: "user", content: "mr message" }];
const DIFF = ["--- a/Foo.java", "+++ b/Foo.java", "@@ -1,2 +1,2 @@", "-old", "+new"].join("\n");

const SKILL: RuleSkill = {
  name: "sample-rule",
  description: "Sample project rule skill",
  content: "Check every public method for a null guard.",
  filePath: "C:\\cache\\deadbeef\\sample-rule\\SKILL.md",
  digest: "deadbeef",
  source: { kind: "zip", path: ".review-rules/rules.zip" },
  diagnostics: [],
};

const SKILL_CANDIDATE = {
  id: "RULE-CHECK@sample-rule@src/main/java/Foo.java:20",
  severity: "P3",
  category: "MAINTAINABILITY",
  file: "src/main/java/Foo.java",
  line: 20,
  title: "Unused helper method",
  description: "The helper is never referenced after the change.",
  evidence: ["src/main/java/Foo.java:20 private void helper()"],
  rule: "sample-rule",
  confidence: 0.7,
} as const;

function affinityLoopCorpus(): FakeReply[] {
  return [
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: '{"candidates":[]}', usage: ZERO },
    // skill 会话（Phase 5 之后）
    { text: `{"candidates":[${JSON.stringify(SKILL_CANDIDATE)}]}`, usage: ZERO },
    // Phase 6
    {
      text: `{"verdicts":[{"id":"${SKILL_CANDIDATE.id}","pass":true,"reason":"ok"}],"complete":true}`,
      usage: ZERO,
    },
  ];
}

/** 六阶段手写脚本的运行时：stageCompression 显式 off */
function sixPhaseRuntime(): ReviewRuntime {
  return {
    ...DEFAULT_REVIEW_RUNTIME,
    limits: {
      ...DEFAULT_REVIEW_RUNTIME.limits, priorityExperiment: "none",
      coverage: { ...DEFAULT_REVIEW_RUNTIME.limits.coverage, repair: { ...DEFAULT_REVIEW_RUNTIME.limits.coverage.repair, enabled: false } },
      loop: { ...DEFAULT_REVIEW_RUNTIME.limits.loop, stageCompression: "off" },
    },
  };
}

test("loop：routingSessionId 在场 → 主会话与 Skill 分叉的每个请求同键", async () => {
  const rec = headerRecordingFetch(affinityLoopCorpus());
  await runAgentReviewLoop({
    systemPrompt: SYSTEM,
    initialContextMessages: INITIAL,
    toolkit: buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF }),
    apiKey: "test-key",
    fetch: rec.fetch,
    runtime: sixPhaseRuntime(),
    routingSessionId: "reviewagent-loop-key",
    skillPass: {
      skills: [SKILL],
      toolkitFor: () => buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF }),
    },
  });

  // 7 个请求（6 主会话 + 1 skill 会话）全部带同一个键
  expect(rec.headers()).toHaveLength(7);
  for (const header of rec.headers()) {
    expect(header["x-session-id"]).toBe("reviewagent-loop-key");
  }
});

test("loop：routingSessionId 缺席 → 任何请求都不带 X-Session-Id（零行为变化）", async () => {
  const rec = headerRecordingFetch(affinityLoopCorpus());
  await runAgentReviewLoop({
    systemPrompt: SYSTEM,
    initialContextMessages: INITIAL,
    toolkit: buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF }),
    apiKey: "test-key",
    fetch: rec.fetch,
    runtime: sixPhaseRuntime(),
    skillPass: {
      skills: [SKILL],
      toolkitFor: () => buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF }),
    },
  });
  for (const header of rec.headers()) {
    expect("x-session-id" in header).toBe(false);
  }
});

// ---- run 级：开关各维默认值与单元边界 ----

test("run（MR）：sessionAffinity.mr 默认关 → 不发头；开启 → 全请求带 reviewagent-<uuid4>，且逐 run 唯一", async () => {
  // 默认关
  const off = headerRecordingFetch(sixPhaseNoToolCorpus());
  await runReview({
    caseId: "AFF-MR-OFF",
    repoPath: repoFixturePath("sample"),
    diff: goldenFixture("vul4j-1.diff"),
    issueDescription: VUL4J_1_ISSUE,
    apiKey: "offline-test",
    fetch: off.fetch,
    runsRoot: tempRunsRoot(),
    rep: 1,
    runtime: sixPhaseRuntime(),
    ruleSkillLoader: async () => [],
  });
  expect(off.headers()).toHaveLength(6);
  for (const header of off.headers()) {
    expect("x-session-id" in header).toBe(false);
  }

  // 开启（mr = true）
  const runtime: ReviewRuntime = {
    ...DEFAULT_REVIEW_RUNTIME,
    limits: {
      ...DEFAULT_REVIEW_RUNTIME.limits, priorityExperiment: "none",
      coverage: { ...DEFAULT_REVIEW_RUNTIME.limits.coverage, repair: { ...DEFAULT_REVIEW_RUNTIME.limits.coverage.repair, enabled: false } },
      sessionAffinity: { mr: true, repo: false },
    },
  };
  const on1 = headerRecordingFetch(sixPhaseNoToolCorpus());
  const run1 = await runReview({
    caseId: "AFF-MR-ON-1",
    repoPath: repoFixturePath("sample"),
    diff: goldenFixture("vul4j-1.diff"),
    issueDescription: VUL4J_1_ISSUE,
    apiKey: "offline-test",
    fetch: on1.fetch,
    runsRoot: tempRunsRoot(),
    rep: 1,
    runtime,
    ruleSkillLoader: async () => [],
  });
  expect(on1.headers()).toHaveLength(6);
  const ids = new Set<string>();
  for (const header of on1.headers()) {
    const id = header["x-session-id"];
    expect(id, "X-Session-Id 形如 reviewagent-<uuid4>").toMatch(UUID_RE);
    ids.add(id ?? "");
  }
  // 同一检视单元内共用一个键
  expect(ids.size).toBe(1);
  // 审计字节零污染：WireRequest 不含头 / 会话键
  expect(readFileSync(run1.auditPath, "utf8")).not.toContain("reviewagent-");

  // 第二次 run → 新键（检视单元边界生成，不复用）
  const on2 = headerRecordingFetch(sixPhaseNoToolCorpus());
  await runReview({
    caseId: "AFF-MR-ON-2",
    repoPath: repoFixturePath("sample"),
    diff: goldenFixture("vul4j-1.diff"),
    issueDescription: VUL4J_1_ISSUE,
    apiKey: "offline-test",
    fetch: on2.fetch,
    runsRoot: tempRunsRoot(),
    rep: 1,
    runtime,
    ruleSkillLoader: async () => [],
  });
  const id2 = on2.headers()[0]?.["x-session-id"];
  expect(id2).toMatch(UUID_RE);
  expect([...ids][0]).not.toBe(id2);
});

test("run（repo）：sessionAffinity.repo 默认开 → 全请求带 reviewagent-<uuid4>", async () => {
  const repoPath = mkdtempSync(path.join(tmpdir(), "review-pi-affinity-repo-"));
  tempDirs.push(repoPath);
  mkdirSync(path.join(repoPath, "src"), { recursive: true });
  const content = "class A {\n    new();\n}\n";
  writeFileSync(path.join(repoPath, "src", "A.java"), content, "utf8");
  const diff = [
    "diff --git a/src/A.java b/src/A.java",
    "--- a/src/A.java",
    "+++ b/src/A.java",
    "@@ -1,3 +1,3 @@",
    " class A {",
    "-    old();",
    "+    new();",
    " }",
  ].join("\n");

  const rec = headerRecordingFetch(sixPhaseNoToolCorpus());
  await runReview({
    caseId: "AFF-REPO",
    repoPath,
    diff,
    issueDescription: "Repo session affinity default-on fixture.",
    apiKey: "offline-test",
    fetch: rec.fetch,
    runsRoot: tempRunsRoot(),
    rep: 1,
    runtime: sixPhaseRuntime(),
    reviewMode: "repo",
    fileSnapshot: [{ path: "src/A.java", content }],
    ruleSkillLoader: async () => [],
  });

  expect(rec.headers()).toHaveLength(6);
  const ids = new Set<string>();
  for (const header of rec.headers()) {
    const id = header["x-session-id"];
    expect(id).toMatch(UUID_RE);
    ids.add(id ?? "");
  }
  expect(ids.size).toBe(1);
});
