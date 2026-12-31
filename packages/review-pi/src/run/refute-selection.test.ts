import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, expect, test } from "vitest";
import type { Finding } from "../contracts/finding.js";
import { fakeFetch, type FakeReply } from "../provider/fake-fetch.js";
import { goldenFixture } from "../testing/golden.js";
import { repoFixturePath } from "../testing/repos.js";
import type { PriorityExperiment } from "../shared/config-limits.js";
import { DEFAULT_REVIEW_RUNTIME, type ReviewRuntime } from "../shared/review-runtime.js";
import { runReview } from "./review-run.js";

const tempDirs: string[] = [];
afterAll(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const DIFF_FILE = "src/main/java/com/alibaba/fastjson/serializer/ObjectArrayCodec.java";

function candidate(overrides: Partial<Finding> & { readonly id: string; readonly line: number; readonly title: string }): unknown {
  const overrideEvidence = overrides.evidence;
  return {
    severity: "P2",
    category: "可维护",
    file: DIFF_FILE,
    description: "该变更引入可疑逻辑，需要确认。",
    evidence:
      overrideEvidence ??
      [`${DIFF_FILE}:${String(overrides.line)} parser.parseArray(componentClass, array, fieldName);`],
    rule: "MAINT-001",
    confidence: 0.8,
    tips: {
      review: "#### [问题描述]\n\n可疑逻辑。\n\n#### [影响评估]\n\n可能影响行为。",
      suggestion: "#### [重构思路]\n\n确认参数。\n\n#### [修改示例]\n\n不适用：人工确认。",
      subcategory: "逻辑错误",
    },
    ...overrides,
  };
}

const CANDIDATES = [
  candidate({ id: "F001", line: 177, title: "parseArray 参数改为 componentClass 可能导致行为变化" }),
  candidate({
    id: "F002",
    line: 179,
    title: "返回值强转可能引入运行时异常风险",
    rule: "REL-001",
    evidence: [`${DIFF_FILE}:179 return (T) toObjectArray(parser, componentClass, array);`],
  }),
];

function reply(text: string): FakeReply {
  return { text, usage: { promptTokens: 10, completionTokens: 2, cacheReadTokens: 0 } };
}

function script(): FakeReply[] {
  return [
    reply('{"summary":"修改 parseArray 参数"}'),
    reply('{"riskClass":"Low","reason":"低风险"}'),
    reply('{"neededContext":[],"reason":"无"}'),
    reply('{"notes":"已获取的上下文"}'),
    reply(JSON.stringify({ candidates: CANDIDATES })),
    reply(
      JSON.stringify({
        verdicts: [
          {
            id: "F001",
            pass: true,
            reason: "证据成立",
            reasonCode: "none",
            counterEvidence: [],
            salience: 0.8,
            duplicateOf: null,
          },
          {
            id: "F002",
            pass: true,
            reason: "属泛化建议",
            reasonCode: "generic_advice",
            counterEvidence: [],
            salience: 0.4,
            duplicateOf: null,
          },
        ],
        complete: true,
      }),
    ),
  ];
}

function runtime(mode: "shadow" | "enforce"): ReviewRuntime {
  return {
    ...DEFAULT_REVIEW_RUNTIME,
    limits: {
      ...DEFAULT_REVIEW_RUNTIME.limits,
      loop: { ...DEFAULT_REVIEW_RUNTIME.limits.loop, maxRounds: 1, phase5Sweep: false, stageCompression: "off" },
      retry: { ...DEFAULT_REVIEW_RUNTIME.limits.retry, streamAttempts: 1 },
      priorityExperiment: "phase6-refute-ranked",
      findingSelection: {
        ...DEFAULT_REVIEW_RUNTIME.limits.findingSelection,
        enabled: true,
        mode,
        dropReasonCodes: ["generic_advice", "style_nit"],
      },
    },
  };
}

test("review-run + phase6-refute-ranked shadow：正式输出不变，另落 reviews_shadow_selected.json 与选择审计", async () => {
  const runsRoot = mkdtempSync(path.join(tmpdir(), "review-pi-refute-shadow-"));
  tempDirs.push(runsRoot);
  const scripted = fakeFetch(script());
  const result = await runReview({
    runtime: runtime("shadow"),
    caseId: "REFUTE-SHADOW",
    repoPath: repoFixturePath("sample"),
    diff: goldenFixture("vul4j-1.diff"),
    issueDescription: "test",
    apiKey: "offline-test",
    fetch: scripted.fetch,
    runsRoot,
    rep: 1,
    ruleSkillLoader: async () => [],
  });
  const exports = JSON.parse(readFileSync(result.reviewsPath, "utf8")) as { findings: Finding[] };
  const shadowPath = path.join(runsRoot, "runs", "reviews_shadow_selected.json");
  const shadow = JSON.parse(readFileSync(shadowPath, "utf8")) as { findings: Finding[] };
  const auditDoc = JSON.parse(readFileSync(result.auditPath, "utf8")) as {
    findingSelection?: { mode?: string; dropped?: number };
    verification?: {
      contextMode?: string;
      verdicts?: { id: string; title: string; reasonCode: string; salience?: number }[];
    };
  };
  expect(exports.findings).toHaveLength(2);
  expect(shadow.findings).toHaveLength(1);
  expect(shadow.findings[0]?.title).toContain("parseArray");
  expect(auditDoc.findingSelection?.mode).toBe("shadow");
  expect(auditDoc.findingSelection?.dropped).toBe(1);
  expect(auditDoc.verification?.contextMode).toBe("clean-pack");
  expect(auditDoc.verification?.verdicts).toHaveLength(2);
  expect(auditDoc.verification?.verdicts?.[0]).toMatchObject({
    id: "F001",
    reasonCode: "none",
    salience: 0.8,
  });
  expect(auditDoc.verification?.verdicts?.[1]).toMatchObject({
    id: "F002",
    reasonCode: "generic_advice",
    salience: 0.4,
  });
});

// 与 F001 同文件邻近行：rule 与标题都不同，避免被候选门 DUPLICATE_ID（±5 行同 rule / 标题相似）拦下。
const LOW_CONFIDENCE = candidate({
  id: "F003",
  line: 177,
  title: "循环内反复创建临时数组带来额外分配开销",
  rule: "PERF-001",
  category: "性能",
  confidence: 0.45,
});

/** 含一条低置信候选（confidence 0.45，Phase 6 pass=true）的脚本。 */
function scriptWithLowConfidence(): FakeReply[] {
  const replies = script();
  replies[4] = reply(JSON.stringify({ candidates: [...CANDIDATES, LOW_CONFIDENCE] }));
  const verdicts = JSON.parse(replies[5]?.text ?? "{}") as { verdicts: unknown[] };
  replies[5] = reply(
    JSON.stringify({
      verdicts: [
        ...verdicts.verdicts,
        {
          id: "F003",
          pass: true,
          reason: "证据成立",
          reasonCode: "none",
          counterEvidence: [],
          salience: 0.7,
          duplicateOf: null,
        },
      ],
      complete: true,
    }),
  );
  return replies;
}

/** 置信度门专用运行时：不按原因码丢弃、不设 salience 阈值，只看 confidence.min。 */
function confidenceRuntime(mode: "shadow" | "enforce", min: number): ReviewRuntime {
  const base = runtime(mode);
  return {
    ...base,
    limits: {
      ...base.limits,
      confidence: { min },
      findingSelection: {
        ...base.limits.findingSelection,
        mode,
        dropReasonCodes: [],
        minSalienceByReasonCode: {},
      },
    },
  };
}

test("review-run + phase6-refute-ranked enforce + confidence.min：低置信意见由选择层移出 reviews_all 并逐条审计", async () => {
  const runsRoot = mkdtempSync(path.join(tmpdir(), "review-pi-refute-confidence-enforce-"));
  tempDirs.push(runsRoot);
  const scripted = fakeFetch(scriptWithLowConfidence());
  const result = await runReview({
    runtime: confidenceRuntime("enforce", 0.5),
    caseId: "REFUTE-CONFIDENCE-ENFORCE",
    repoPath: repoFixturePath("sample"),
    diff: goldenFixture("vul4j-1.diff"),
    issueDescription: "test",
    apiKey: "offline-test",
    fetch: scripted.fetch,
    runsRoot,
    rep: 1,
    ruleSkillLoader: async () => [],
  });
  const exports = JSON.parse(readFileSync(result.reviewsPath, "utf8")) as { findings: Finding[] };
  const auditDoc = JSON.parse(readFileSync(result.auditPath, "utf8")) as {
    findingSelection?: { dropped?: number; droppedItems: { title: string; reason: string }[] };
  };
  // 置信度门并入选择层：enforce 下低置信意见不再留在 reviews_all（此前只从 tips 过滤）。
  expect(exports.findings.map((finding) => finding.title)).toEqual([
    "parseArray 参数改为 componentClass 可能导致行为变化",
    "返回值强转可能引入运行时异常风险",
  ]);
  expect(auditDoc.findingSelection?.dropped).toBe(1);
  expect(auditDoc.findingSelection?.droppedItems?.[0]).toMatchObject({
    title: "循环内反复创建临时数组带来额外分配开销",
    reason: "min_confidence:0.450",
  });
});

test("review-run + phase6-refute-ranked shadow + confidence.min：正式输出不变，shadow selected 已剔除低置信意见", async () => {
  const runsRoot = mkdtempSync(path.join(tmpdir(), "review-pi-refute-confidence-shadow-"));
  tempDirs.push(runsRoot);
  const scripted = fakeFetch(scriptWithLowConfidence());
  const result = await runReview({
    runtime: confidenceRuntime("shadow", 0.5),
    caseId: "REFUTE-CONFIDENCE-SHADOW",
    repoPath: repoFixturePath("sample"),
    diff: goldenFixture("vul4j-1.diff"),
    issueDescription: "test",
    apiKey: "offline-test",
    fetch: scripted.fetch,
    runsRoot,
    rep: 1,
    ruleSkillLoader: async () => [],
  });
  const exports = JSON.parse(readFileSync(result.reviewsPath, "utf8")) as { findings: Finding[] };
  const shadow = JSON.parse(
    readFileSync(path.join(runsRoot, "runs", "reviews_shadow_selected.json"), "utf8"),
  ) as { findings: Finding[] };
  expect(exports.findings).toHaveLength(3);
  expect(shadow.findings).toHaveLength(2);
  expect(shadow.findings.map((finding) => finding.title)).not.toContain("循环内反复创建临时数组带来额外分配开销");
});

test("review-run 缺省 confidence.min=0.5：低置信意见由选择层移出 reviews_all（ADR-0157 修订 2026-12-30）", async () => {
  const runsRoot = mkdtempSync(path.join(tmpdir(), "review-pi-refute-confidence-default-"));
  tempDirs.push(runsRoot);
  const scripted = fakeFetch(scriptWithLowConfidence());
  const result = await runReview({
    runtime: confidenceRuntime("enforce", DEFAULT_REVIEW_RUNTIME.limits.confidence.min),
    caseId: "REFUTE-CONFIDENCE-DEFAULT",
    repoPath: repoFixturePath("sample"),
    diff: goldenFixture("vul4j-1.diff"),
    issueDescription: "test",
    apiKey: "offline-test",
    fetch: scripted.fetch,
    runsRoot,
    rep: 1,
    ruleSkillLoader: async () => [],
  });
  const exports = JSON.parse(readFileSync(result.reviewsPath, "utf8")) as { findings: Finding[] };
  const auditDoc = JSON.parse(readFileSync(result.auditPath, "utf8")) as {
    findingSelection?: { dropped?: number; droppedItems: { reason: string }[] };
  };
  expect(DEFAULT_REVIEW_RUNTIME.limits.confidence.min).toBe(0.5);
  expect(exports.findings).toHaveLength(2);
  expect(auditDoc.findingSelection?.dropped).toBe(1);
  expect(auditDoc.findingSelection?.droppedItems?.[0]?.reason).toBe("min_confidence:0.450");
});

type Tier = "precision" | "balanced" | "recall";

/** 指定档位与 priorityExperiment 的运行时；其余取产品缺省（单轮、不重试、六阶段不压缩）。 */
function tierRuntime(
  mr: Tier,
  experiment: PriorityExperiment = DEFAULT_REVIEW_RUNTIME.limits.priorityExperiment,
): ReviewRuntime {
  const base = DEFAULT_REVIEW_RUNTIME;
  return {
    ...base,
    limits: {
      ...base.limits,
      loop: { ...base.limits.loop, maxRounds: 1, phase5Sweep: false, stageCompression: "off" },
      retry: { ...base.limits.retry, streamAttempts: 1 },
      reviewPriority: { ...base.limits.reviewPriority, mr },
      priorityExperiment: experiment,
      findingSelection: { ...base.limits.findingSelection, dropReasonCodes: [] },
    },
  };
}

/** 未启用独立核验时，主会话内的原 Phase 6 消费这条裁决回复。 */
function inSessionVerdicts(): FakeReply {
  return reply(
    JSON.stringify({
      verdicts: [
        { id: "F001", pass: true, reason: "ok" },
        { id: "F002", pass: true, reason: "ok" },
      ],
      complete: true,
    }),
  );
}

async function runTier(caseId: string, mr: Tier, experiment?: PriorityExperiment) {
  const runsRoot = mkdtempSync(path.join(tmpdir(), "review-pi-refute-tier-"));
  tempDirs.push(runsRoot);
  const refuteOn = experiment !== undefined || mr === "precision";
  const scripted = fakeFetch(refuteOn ? script() : [...script().slice(0, 5), inSessionVerdicts()]);
  const result = await runReview({
    runtime: tierRuntime(mr, experiment),
    caseId,
    repoPath: repoFixturePath("sample"),
    diff: goldenFixture("vul4j-1.diff"),
    issueDescription: "test",
    apiKey: "offline-test",
    fetch: scripted.fetch,
    runsRoot,
    rep: 1,
    ruleSkillLoader: async () => [],
  });
  const audit = JSON.parse(readFileSync(result.auditPath, "utf8")) as {
    verification?: { verdicts?: unknown[] };
    findingSelection?: { mode?: string };
  };
  const exports = JSON.parse(readFileSync(result.reviewsPath, "utf8")) as { findings: Finding[] };
  return { requests: scripted.requests.length, audit, findings: exports.findings };
}

test("缺省 priorityExperiment（仅 precision 档）：precision 档走阶段六独立核验与选择层（ADR-0157 修订 2026-12-26）", async () => {
  const { audit } = await runTier("REFUTE-TIER-PRECISION", "precision");
  expect(audit.verification?.verdicts).toHaveLength(2);
  expect(audit.findingSelection?.mode).toBe("enforce");
});

test("缺省 priorityExperiment（仅 precision 档）：balanced / recall 档不启用阶段六独立核验与选择层", async () => {
  for (const mr of ["balanced", "recall"] as const) {
    const { requests, audit, findings } = await runTier(`REFUTE-TIER-OFF-${mr}`, mr);
    // 主会话六阶段各一次请求；没有独立核验会话，也没有选择审计。
    expect(requests, mr).toBe(6);
    expect("verification" in audit, mr).toBe(false);
    expect("findingSelection" in audit, mr).toBe(false);
    expect(findings).toHaveLength(2);
  }
});

test("显式 phase6-refute-ranked：balanced 档仍启用阶段六独立核验与选择层", async () => {
  const { audit } = await runTier("REFUTE-TIER-BALANCED-ON", "balanced", "phase6-refute-ranked");
  expect(audit.verification?.verdicts).toHaveLength(2);
  expect(audit.findingSelection?.mode).toBe("enforce");
});

test("review-run + phase6-refute-ranked enforce：选择结果成为 reviews_all 唯一输出", async () => {
  const runsRoot = mkdtempSync(path.join(tmpdir(), "review-pi-refute-enforce-"));
  tempDirs.push(runsRoot);
  const scripted = fakeFetch(script());
  const result = await runReview({
    runtime: runtime("enforce"),
    caseId: "REFUTE-ENFORCE",
    repoPath: repoFixturePath("sample"),
    diff: goldenFixture("vul4j-1.diff"),
    issueDescription: "test",
    apiKey: "offline-test",
    fetch: scripted.fetch,
    runsRoot,
    rep: 1,
    ruleSkillLoader: async () => [],
  });
  const exports = JSON.parse(readFileSync(result.reviewsPath, "utf8")) as { findings: Finding[] };
  expect(exports.findings).toHaveLength(1);
  expect(exports.findings[0]?.title).toContain("parseArray");
});
test("RQ-23 阶段六验证预算：软收敛提示在耗尽前注入，且不阻断裁决", async () => {
  const runsRoot = mkdtempSync(path.join(tmpdir(), "review-pi-refute-soft-budget-"));
  tempDirs.push(runsRoot);
  const baseReplies = script();
  const verifierToolReply: FakeReply = {
    toolCalls: [
      {
        id: "verify-call-1",
        name: "review_get_file",
        arguments: { path: DIFF_FILE },
      },
    ],
    usage: { promptTokens: 10, completionTokens: 2, cacheReadTokens: 0 },
  };
  const scripted = fakeFetch([...baseReplies.slice(0, 5), verifierToolReply, baseReplies[5]!]);
  const baseRuntime = runtime("enforce");
  const lowBudgetRuntime: ReviewRuntime = {
    ...baseRuntime,
    limits: {
      ...baseRuntime.limits,
      verification: {
        ...baseRuntime.limits.verification,
        toolBudgetPerCandidate: 0,
        toolBudgetPerCandidateHighRisk: 0,
        toolBudgetPerShardBase: 1,
        toolBudgetPerShardPerDeep: 0,
        toolBudgetMinPerShard: 1,
        toolBudgetMaxPerShard: 1,
        toolBudgetSizeBonus: { small: 0, medium: 0, large: 0 },
        toolBudgetPerPrBase: 1,
        toolBudgetPerPrPerDeep: 0,
        toolBudgetMaxPerPr: 1,
      },
    },
  };
  const result = await runReview({
    runtime: lowBudgetRuntime,
    caseId: "REFUTE-SOFT-BUDGET",
    repoPath: repoFixturePath("sample"),
    diff: goldenFixture("vul4j-1.diff"),
    issueDescription: "test",
    apiKey: "offline-test",
    fetch: scripted.fetch,
    runsRoot,
    rep: 1,
    ruleSkillLoader: async () => [],
  });
  const auditDoc = JSON.parse(readFileSync(result.auditPath, "utf8")) as {
    verification?: { toolBudget?: number; toolCalls?: number; budgetExhausted?: boolean };
    requests?: unknown[];
  };
  expect(auditDoc.verification?.toolBudget).toBe(1);
  expect(auditDoc.verification?.toolCalls).toBe(1);
  expect(auditDoc.verification?.budgetExhausted).toBe(false);
  expect(JSON.stringify(auditDoc.requests ?? [])).toContain("Verification tool budget notice");
});

