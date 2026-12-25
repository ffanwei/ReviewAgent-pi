import { expect, test } from "vitest";
import { fakeFetch, type FakeReply } from "../provider/fake-fetch.js";
import { repoFixturePath } from "../testing/repos.js";
import { DEFAULT_REVIEW_RUNTIME, type ReviewRuntime } from "../shared/review-runtime.js";
import { buildReviewToolkit } from "../tools/toolkit.js";
import type { LlmMessage } from "../contracts/llm.js";
import { runAgentReviewLoop } from "./agent-review-loop.js";

const INITIAL: readonly LlmMessage[] = [{ role: "user", content: "mr message" }];
const DIFF = [
  "diff --git a/src/main/java/Foo.java b/src/main/java/Foo.java",
  "--- a/src/main/java/Foo.java",
  "+++ b/src/main/java/Foo.java",
  "@@ -1,3 +1,3 @@",
  "-old",
  "+new",
  " context",
].join("\n");

const CANDIDATE = {
  id: "F001",
  severity: "P2",
  category: "可维护",
  file: "src/main/java/Foo.java",
  line: 10,
  title: "辅助方法未被任何调用方引用",
  description: "变更后该方法仍保留但无调用方，维护成本增加。",
  evidence: ["src/main/java/Foo.java:10 private void helper()"],
  rule: "MAINT-001",
  confidence: 0.8,
  tips: {
    review: "#### [问题描述]\n\n方法无引用。\n\n#### [影响评估]\n\n增加维护成本。",
    suggestion: "#### [重构思路]\n\n删除未使用方法。\n\n#### [修改示例]\n\n不适用：删除即可。",
    subcategory: "死代码",
  },
};

function reply(text: string, index: number): FakeReply {
  return {
    text,
    usage: { promptTokens: (index + 1) * 10, completionTokens: 2, cacheReadTokens: 0 },
  };
}

function refuteRuntime(): ReviewRuntime {
  return {
    ...DEFAULT_REVIEW_RUNTIME,
    limits: {
      ...DEFAULT_REVIEW_RUNTIME.limits,
      loop: { ...DEFAULT_REVIEW_RUNTIME.limits.loop, maxRounds: 1, phase5Sweep: false, stageCompression: "off" },
      retry: { ...DEFAULT_REVIEW_RUNTIME.limits.retry, streamAttempts: 1 },
      priorityExperiment: "phase6-refute-ranked",
      findingSelection: { ...DEFAULT_REVIEW_RUNTIME.limits.findingSelection, enabled: true, mode: "shadow" },
    },
  };
}

function scriptFor(verdict: unknown): readonly FakeReply[] {
  return [
    reply('{"summary":"变更摘要"}', 0),
    reply('{"riskClass":"Low","reason":"低风险"}', 1),
    reply('{"neededContext":[],"reason":"无"}', 2),
    reply('{"notes":"已获取的上下文"}', 3),
    reply(JSON.stringify({ candidates: [CANDIDATE] }), 4),
    reply(JSON.stringify({ verdicts: [verdict], complete: true }), 5),
  ];
}

async function runWith(verdict: unknown) {
  const script = fakeFetch(scriptFor(verdict));
  const toolkit = buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF });
  return runAgentReviewLoop({
    systemPrompt: "refute-test system prompt",
    initialContextMessages: INITIAL,
    mrDiff: DIFF,
    toolkit,
    apiKey: "test-key",
    fetch: script.fetch,
    runtime: refuteRuntime(),
  });
}

test("phase6-refute clean-pack：独立验证会话产出新裁决字段与内部元数据", async () => {
  const outcome = await runWith({
    id: "F001",
    pass: true,
    reason: "证据可复核",
    reasonCode: "none",
    counterEvidence: [],
    salience: 0.82,
    duplicateOf: null,
  });
  expect(outcome.findings).toHaveLength(1);
  const meta = outcome.verificationByFinding?.[0];
  expect(meta?.pass).toBe(true);
  expect(meta?.reasonCode).toBe("none");
  expect(meta?.salience).toBe(0.82);
  expect(meta?.verificationDepth).toBe("light");
  expect(outcome.audit.verification).toMatchObject({
    contextMode: "clean-pack",
    candidates: 1,
    light: 1,
    deep: 0,
  });
  expect(outcome.audit.verification?.verdicts).toEqual([
    expect.objectContaining({
      id: "F001",
      file: "src/main/java/Foo.java",
      line: 10,
      title: "辅助方法未被任何调用方引用",
      severity: "P2",
      category: "可维护",
      rule: "MAINT-001",
      confidence: 0.8,
      pass: true,
      reason: "证据可复核",
      reasonCode: "none",
      counterEvidence: [],
      salience: 0.82,
      verificationDepth: "light",
    }),
  ]);
  expect(outcome.audit.phaseLog).toHaveLength(6);
  expect(outcome.audit.phaseLog[5]?.phase).toBe("Evidence Verification");
  expect(outcome.audit.requests).toHaveLength(6);
});

test("phase6-refute：低价值不得用 pass=false 误杀；reasonCode/salience 保留供选择层", async () => {
  const outcome = await runWith({
    id: "F001",
    pass: false,
    reason: "价值偏低",
    reasonCode: "low_salience",
    counterEvidence: [],
    salience: 0.2,
    duplicateOf: null,
  });
  expect(outcome.findings).toHaveLength(1);
  const meta = outcome.verificationByFinding?.[0];
  expect(meta?.pass).toBe(true);
  expect(meta?.reasonCode).toBe("low_salience");
  expect(meta?.salience).toBe(0.2);
  expect(outcome.audit.verification?.verdicts?.[0]).toMatchObject({
    id: "F001",
    pass: true,
    coerced: true,
    reasonCode: "low_salience",
    salience: 0.2,
  });
});

test("phase6-refute：缺失裁决默认 KEEP 且不生成已验证元数据（unverified）", async () => {
  const script = fakeFetch([
    reply('{"summary":"变更摘要"}', 0),
    reply('{"riskClass":"Low","reason":"低风险"}', 1),
    reply('{"neededContext":[],"reason":"无"}', 2),
    reply('{"notes":"已获取的上下文"}', 3),
    reply(JSON.stringify({ candidates: [CANDIDATE] }), 4),
    reply(JSON.stringify({ verdicts: [], complete: true }), 5),
  ]);
  const toolkit = buildReviewToolkit({ repoPath: repoFixturePath("sample"), diff: DIFF });
  const outcome = await runAgentReviewLoop({
    systemPrompt: "refute-test system prompt",
    initialContextMessages: INITIAL,
    mrDiff: DIFF,
    toolkit,
    apiKey: "test-key",
    fetch: script.fetch,
    runtime: refuteRuntime(),
  });
  expect(outcome.findings).toHaveLength(1);
  expect(outcome.verificationByFinding?.[0]).toBeUndefined();
  expect(outcome.audit.verification?.verdicts).toEqual([
    expect.objectContaining({
      id: "F001",
      pass: true,
      reasonCode: "none",
      synthetic: true,
    }),
  ]);
});
