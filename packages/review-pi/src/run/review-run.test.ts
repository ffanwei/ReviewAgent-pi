import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, expect, test } from "vitest";
import type { RuleSkill } from "../knowledge/rule-skill.js";
import { buildSkillCandidatesBrief } from "../knowledge/skill-pass-brief.js";
import { PHASE_INSTRUCTIONS, buildPhaseInstruction } from "../loop/phases.js";
import { fakeFetch, type FakeReply } from "../provider/fake-fetch.js";
import { GATEWAY_MAX_TOKENS } from "../provider/pi-client.js";
import { configSnapshot, loadConfig } from "../shared/config.js";
import { DEFAULT_REVIEW_RUNTIME, type ReviewRuntime } from "../shared/review-runtime.js";
import { goldenFixture } from "../testing/golden.js";
import { repoFixturePath } from "../testing/repos.js";
import { VUL4J_1_ISSUE } from "../testing/vul4j1-script.js";
import { SYSTEM_PROMPT } from "../loop/system-prompt.js";
import { runReview } from "./review-run.js";
import { NoReviewableFilesError } from "./mr-input.js";

// 单案全链（离线 fake 适配器形态）：唯一形态 = 工具驱动 + Context Ledger +
// 规则 Skill（ADR-0024 删除配置矩阵后）。
//
// 组装（Zone A + MR + Phase-1）→ pi-ai 序列化 → fake 适配器 → findings 解析 →
// 候选拦截 → 审计投影（AuditFileContent + RunRecord）。
//
// 全链只观测 RunRecord / 审计文件的外部行为（不窥探内核内部状态）。

const tempDirs: string[] = [];

function tempRunsRoot(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "review-pi-e2e-"));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** fake 脚本零 usage（usage 只进记账，零值即「脚本不带 usage 语义」） */
const ZERO = { promptTokens: 0, completionTokens: 0, cacheReadTokens: 0 } as const;

/**
 * 关闭非 diff 区域过滤：这些用例只测 skill 会话 / 候选合并，不测位置范围；
 * 夹具里的候选故意落在 golden diff 之外。默认开启的过滤另有专测覆盖。
 */

/** 六阶段手写脚本的运行时：显式钉 off（默认已切 compact，ADR-0113）。 */
function sixPhaseRuntime(): ReviewRuntime {
  return {
    ...DEFAULT_REVIEW_RUNTIME,
    limits: {
      ...DEFAULT_REVIEW_RUNTIME.limits,
      loop: { ...DEFAULT_REVIEW_RUNTIME.limits.loop, stageCompression: "off" },
    },
  };
}

function runtimeWithoutScope(): ReviewRuntime {
  return {
    ...DEFAULT_REVIEW_RUNTIME,
    limits: {
      ...DEFAULT_REVIEW_RUNTIME.limits,
      // 本文件按六阶段手写脚本；默认运行时已切 compact（ADR-0113），显式钉 off。
      loop: { ...DEFAULT_REVIEW_RUNTIME.limits.loop, stageCompression: "off" },
      findingScope: { enabled: false, contextLines: 10 },
    },
  };
}

/** 一轮零工具回复脚本：六相位各一文本回复（phase-5 空候选 / phase-6 complete） */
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

/** 审计文件请求投影（wireBody 解析 + requests[].tools 点分名） */
function readAudit(auditPath: string): {
  requests: { wireBody: string; tools?: { name: string }[] }[];
  [extra: string]: unknown;
} {
  return JSON.parse(readFileSync(auditPath, "utf8")) as {
    requests: { wireBody: string; tools?: { name: string }[] }[];
    [extra: string]: unknown;
  };
}

/** 空语料下的可见工具 wire 名序（REVIEW_TOOL_ORDER 下划线形态） */
const WIRE_TOOL_NAMES = [
  "review_get_diff",
  "review_get_symbol",
  "review_get_file",
  "review_find_references",
  "review_get_call_chain",
  "review_search_code",
];
/** 审计投影 tools 点分名序（fromWireToolName：仅首个下划线转点分） */
const DOTTED_TOOL_NAMES = [
  "review.get_diff",
  "review.get_symbol",
  "review.get_file",
  "review.find_references",
  "review.get_call_chain",
  "review.search_code",
];

/** 无规则包时的审计顶层键序（ledger 恒投影、ruleSkill/skillPassLog 恒为数组） */
const AUDIT_KEYS = [
  "runId",
  "caseId",
  "model",
  "effort",
  "startedAt",
  "finishedAt",
  "durationMs",
  "rounds",
  "toolCalls",
  "truncated",
  "truncationReasons",
  "usage",
  "findings",
  "phaseLog",
  "rejections",
  "cacheBreaks",
  "requests",
  "toolCallLog",
  "ledger",
  "ruleSkill",
  "skillPassLog",
  "coverage",
];

test("全链零工具：req0 = ZoneA+MR+Phase-1 + 可见工具面；产物布局与审计键序", async () => {
  const script = fakeFetch(sixPhaseNoToolCorpus());
  const runsRoot = tempRunsRoot();
  const { record, recordPath, auditPath, runId, transcriptPath, reviewsPath } = await runReview({
    caseId: "VUL4J-1",
    repoPath: repoFixturePath("sample"),
    diff: goldenFixture("vul4j-1.diff"),
    issueDescription: VUL4J_1_ISSUE,
    apiKey: "offline-test",
    fetch: script.fetch,
    runsRoot,
    rep: 1,
    runtime: sixPhaseRuntime(),
    ruleSkillLoader: async () => [],
  });

  // 六相位各一请求（零工具）
  expect(script.requests).toHaveLength(6);

  // runId = 首次模型请求时刻（ADR-0032），审计文件名同源同值
  expect(runId).toMatch(/^\d{8}_\d{6}_\d{3}$/);
  expect(path.basename(auditPath)).toBe(`${runId}.json`);

  // 落盘布局：一个 out = 一次 run（无 case / rep 层）
  expect(recordPath).toBe(path.join(runsRoot, "runs", "run.json"));
  expect(path.dirname(auditPath)).toBe(path.join(runsRoot, "audit"));
  expect(path.dirname(transcriptPath)).toBe(path.dirname(recordPath));
  expect(path.basename(transcriptPath)).toBe(`session-${runId}.json`);
  expect(reviewsPath).toBe(path.join(path.dirname(recordPath), "reviews_all.json"));

  // RunRecord：单形态记录面
  expect(record.source).toBe("mr");
  expect(record.model).toBe("deepseek-v4-flash");
  expect(record.verifier).toBe("off");
  expect(Number.isNaN(Date.parse(record.completedAt))).toBe(false);
  expect(record.effective).toBeNull();
  expect(record.verifierPass).toBeNull();
  expect(record.baseline.findings).toEqual([]);
  expect(record.baseline.rounds).toBe(1);
  expect(record.baseline.toolCalls).toBe(0);
  expect(record.baseline.audit.truncated).toBe(false);
  expect(record.baseline.audit.truncationReasons).toEqual([]);
  expect(record.baseline.audit.ledger).toEqual([]);
  expect(record.baseline.auditPath).toBe(auditPath);

  // 审计文件：顶层键序 + 请求面 + 恒投影的 ledger
  const audit = readAudit(auditPath);
  expect(Object.keys(audit)).toEqual(AUDIT_KEYS);
  expect(audit.ledger).toEqual([]);
  expect(audit.ruleSkill).toEqual([]);
  expect(audit.skillPassLog).toEqual([]);
  // 覆盖账本（F-01a）：vul4j-1 单文件单 hunk，零工具零候选 → not-reached(no-signal)
  const coverage = audit.coverage as {
    counts: {
      hunks: number;
      candidate: number;
      noIssue: number;
      notReached: number;
      byCause: Record<string, number>;
    };
  };
  expect(coverage).toMatchObject({
    counts: { hunks: 1, candidate: 0, noIssue: 0, notReached: 1 },
  });
  expect(coverage.counts.byCause["no-signal"]).toBe(1);
  expect(audit.truncated).toBe(false);
  expect(audit.effort).toBe("default");
  expect(audit.requests).toHaveLength(6);

  // req0：system + MR user + Phase-1 user，工具面为 6 个可见工具（tool_choice 缺席为 pi 方言）
  const req0 = JSON.parse(audit.requests[0].wireBody) as {
    messages: { role: string; content: string }[];
    tools?: { function: { name: string } }[];
    [extra: string]: unknown;
  };
  expect(req0.messages.map((message) => message.role)).toEqual(["system", "user", "user"]);
  expect(req0.messages[0]).toEqual({ role: "system", content: SYSTEM_PROMPT });
  expect(req0.messages[1].content).toContain("Merge request under review.");
  expect(req0.messages[1].content).toContain("Case ID: VUL4J-1");
  expect(req0.messages[1].content).toContain(goldenFixture("vul4j-1.diff"));
  expect(req0.messages[2]).toEqual({ role: "user", content: PHASE_INSTRUCTIONS[0] });
  expect(req0.tools?.map((tool) => tool.function.name)).toEqual(WIRE_TOOL_NAMES);
  expect("tool_choice" in req0).toBe(false);
  expect(audit.requests[0].tools?.map((tool) => tool.name)).toEqual(DOTTED_TOOL_NAMES);

  // append-only：每请求 = 上一请求 + assistant 回复 + 下一相位指令
  const requests = audit.requests.map(
    (request) => JSON.parse(request.wireBody).messages as { role: string; content: string }[],
  );
  const scriptedTexts = sixPhaseNoToolCorpus().map((reply) => reply.text);
  for (let index = 1; index < requests.length; index++) {
    expect(requests[index].slice(0, -2)).toEqual(requests[index - 1]);
    expect(requests[index].at(-2)).toEqual({
      role: "assistant",
      content: scriptedTexts[index - 1],
      reasoning_content: "",
    });
    expect(requests[index].at(-1)).toEqual({
      role: "user",
      content: buildPhaseInstruction(index, false),
    });
  }
}, 120_000);

test("Zone A 跨 MR 字节稳定：不同 case / 仓库 / diff，system 逐字节不变", async () => {
  const first = await runReview({
    caseId: "VUL4J-1",
    repoPath: repoFixturePath("sample"),
    diff: goldenFixture("vul4j-1.diff"),
    issueDescription: VUL4J_1_ISSUE,
    apiKey: "offline-test",
    fetch: fakeFetch(sixPhaseNoToolCorpus()).fetch,
    runsRoot: tempRunsRoot(),
    rep: 1,
    ruleSkillLoader: async () => [],
  });
  const betaDiff = [
    "diff --git a/src/main/java/com/example/Beta.java b/src/main/java/com/example/Beta.java",
    "--- a/src/main/java/com/example/Beta.java",
    "+++ b/src/main/java/com/example/Beta.java",
    "@@ -5,4 +5,4 @@",
    " context",
    "+changed",
  ].join("\n");
  const second = await runReview({
    caseId: "SAMPLE-2",
    repoPath: repoFixturePath("sample"),
    diff: betaDiff,
    issueDescription: "Another MR under review.",
    apiKey: "offline-test",
    fetch: fakeFetch(sixPhaseNoToolCorpus()).fetch,
    runsRoot: tempRunsRoot(),
    rep: 1,
    ruleSkillLoader: async () => [],
  });
  const firstAudit = readAudit(first.auditPath);
  const secondAudit = readAudit(second.auditPath);
  const firstSystem = (JSON.parse(firstAudit.requests[0].wireBody) as { messages: unknown[] }).messages[0];
  const secondSystem = (JSON.parse(secondAudit.requests[0].wireBody) as { messages: unknown[] }).messages[0];
  expect(secondSystem).toEqual(firstSystem);
  expect(firstSystem).toEqual({
    role: "system",
    content: SYSTEM_PROMPT,
  });
}, 120_000);

test("工具轮：review.get_diff 执行记账 + recall 请求（工具结果进上下文）", async () => {
  const diff = goldenFixture("vul4j-1.diff");
  const script = fakeFetch([
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    {
      text: "Let me check the diff first.",
      toolCalls: [{ id: "call-diff-1", name: "review_get_diff", arguments: {} }],
      usage: ZERO,
    },
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: '{"candidates":[]}', usage: ZERO },
    { text: '{"verdicts":[],"complete":true}', usage: ZERO },
  ]);
  const runsRoot = tempRunsRoot();
  const { record, auditPath } = await runReview({
    caseId: "VUL4J-1",
    repoPath: repoFixturePath("sample"),
    diff,
    issueDescription: VUL4J_1_ISSUE,
    apiKey: "offline-test",
    fetch: script.fetch,
    runsRoot,
    rep: 1,
    ruleSkillLoader: async () => [],
  });

  // 7 请求：六相位 + 1 次工具 recall；工具记账 1 条（真 toolkit 执行 get_diff）
  expect(script.requests).toHaveLength(7);
  expect(record.baseline.toolCalls).toBe(1);
  expect(record.baseline.audit.toolCallLog).toEqual([
    {
      name: "review.get_diff",
      argumentsJson: "{}",
      resultSummary: ["MR unified diff:", ...diff.split("\n")].join("\n"),
    },
  ]);
  // 工具轮后 Ledger 有登记（恒投影，不再省略该键）
  expect((record.baseline.audit.ledger ?? []).length).toBe(1);

  // recall 请求 = 上一请求 + assistant（伴随文本 + tool_calls）+ tool 应答
  const audit = readAudit(auditPath);
  const requests = audit.requests.map(
    (request) => JSON.parse(request.wireBody).messages as Record<string, unknown>[],
  );
  const toolTurn = requests[3];
  expect(toolTurn.slice(0, requests[2].length)).toEqual(requests[2]);
  const assistant = toolTurn[requests[2].length];
  expect(assistant).toMatchObject({
    role: "assistant",
    content: "Let me check the diff first.",
    tool_calls: [
      {
        id: "call-diff-1",
        type: "function",
        function: { name: "review_get_diff", arguments: "{}" },
      },
    ],
  });
  expect(toolTurn[requests[2].length + 1]).toMatchObject({
    role: "tool",
    tool_call_id: "call-diff-1",
    content: ["MR unified diff:", ...diff.split("\n")].join("\n"),
  });
}, 120_000);

test("轮次上限：phase-6 恒 complete:false → 默认 3 轮后强制 complete，正常返回、不截断", async () => {
  const replies: FakeReply[] = [];
  for (let round = 0; round < 3; round++) {
    replies.push(
      { text: "ok", usage: ZERO },
      { text: "ok", usage: ZERO },
      { text: "ok", usage: ZERO },
      { text: "ok", usage: ZERO },
      { text: '{"candidates":[]}', usage: ZERO },
      { text: '{"verdicts":[],"complete":false}', usage: ZERO },
    );
  }
  const script = fakeFetch(replies);
  const runsRoot = tempRunsRoot();
  const { record, auditPath } = await runReview({
    caseId: "VUL4J-1",
    repoPath: repoFixturePath("sample"),
    diff: goldenFixture("vul4j-1.diff"),
    issueDescription: VUL4J_1_ISSUE,
    apiKey: "offline-test",
    fetch: script.fetch,
    runsRoot,
    rep: 1,
    ruleSkillLoader: async () => [],
  });

  // 3 轮 × 6 相位各一请求；最后一轮强制 complete（ADR-0046），不是截断
  expect(script.requests).toHaveLength(18);
  expect(record.baseline.rounds).toBe(3);
  expect(record.baseline.audit.truncated).toBe(false);
  expect(record.baseline.audit.truncationReasons).toEqual([]);
  expect(record.baseline.toolCalls).toBe(0);
  const audit = readAudit(auditPath);
  expect(audit.truncated).toBe(false);
  expect(audit.truncationReasons).toEqual([]);
  // phaseLog：3 轮 × 6 相位全留痕
  expect(record.baseline.audit.phaseLog).toHaveLength(18);
}, 180_000);

// ---- 规则 Skill（原 config F；ADR-0024 后为唯一形态的一部分） ----
//
// 请求序：主 Phase 1–5 → skill 会话（CLI 顺序，各一条独立 Agent）→ 主 Phase 6。
// Phase 1–5 与无规则包时逐字节相同（Phase 5 消息不再被修改）；Phase 6 的差异
// 只有尾部追加的 skill 候选清单。

const RULE_FILE = "src/main/java/com/example/Alpha.java";
const OK_REPLY: FakeReply = { text: "ok", usage: ZERO };

/** skill 候选（id 形态 = RULE-CHECK@<skill>@<file>:<line>；证据齐备可过拦截链） */
function skillCandidate(
  skill: string,
  line: number,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: `RULE-CHECK@${skill}@${RULE_FILE}:${line}`,
    severity: "P2",
    category: "可靠性",
    file: RULE_FILE,
    line,
    title: "公共方法缺少空指针防护",
    description: "一个公共方法对入参解引用前未做空判（按项目规则）。",
    evidence: [`${RULE_FILE}:${line} public int getBase() {`],
    rule: skill,
    confidence: 0.8,
    tips: {
      review: "[缺陷类型] 入参未判空即解引用。影响评估：传入 null 时抛 NullPointerException。",
      suggestion: "[重构思路] 解引用前判空。代码示例：`if (arg == null) { throw new IllegalArgumentException(); }`",
      subcategory: "空指针安全",
    },
    ...overrides,
  };
}

function candidatesReply(candidates: readonly unknown[]): FakeReply {
  return { text: JSON.stringify({ candidates }), usage: ZERO };
}

function allPassVerdicts(ids: readonly string[]): FakeReply {
  return {
    text: JSON.stringify({
      verdicts: ids.map((id) => ({ id, pass: true, reason: "evidence supports" })),
      complete: true,
    }),
    usage: ZERO,
  };
}

/** 假装载器产物：filePath 是宿主绝对路径（skill 会话按真实路径给 bash cwd） */
function skillPack(name: string, overrides: Partial<RuleSkill> = {}): RuleSkill {
  return {
    name,
    description: `Sample project rule skill ${name}`,
    content: `Check every public method for a null guard (${name}).`,
    filePath: `C:\\host\\cache\\deadbeef\\${name}\\SKILL.md`,
    digest: `digest-${name}`,
    source: { kind: "zip", path: `.review-rules/${name}.zip` },
    diagnostics: [],
    ...overrides,
  };
}

const SAMPLE_RULE_SKILL = skillPack("sample-rule", {
  digest: "deadbeef",
  source: { kind: "zip", path: ".review-rules/rules.zip" },
});

/** skill 会话转录（skillPassLog.transcriptFile → run 输出目录内 basename） */
function readSkillTranscript(run: { transcriptPath: string }, file: string): Record<string, unknown> {
  const dir = path.dirname(run.transcriptPath);
  return JSON.parse(readFileSync(path.join(dir, file), "utf8")) as Record<string, unknown>;
}

test("规则 Skill：Phase 1–5 与无规则包逐字节相同，Phase 6 追加候选清单，会话独立转录", async () => {
  const baselineScript = fakeFetch(sixPhaseNoToolCorpus());
  const baselineRun = await runReview({
    caseId: "VUL4J-1",
    repoPath: repoFixturePath("sample"),
    diff: goldenFixture("vul4j-1.diff"),
    issueDescription: VUL4J_1_ISSUE,
    apiKey: "offline-test",
    fetch: baselineScript.fetch,
    runsRoot: tempRunsRoot(),
    rep: 1,
    runtime: sixPhaseRuntime(),
    ruleSkillLoader: async () => [],
  });

  const candidate = skillCandidate("sample-rule", 11, {
    description:
      "A public method dereferences its argument without a null guard " +
      "(rule file: C:\\host\\cache\\deadbeef\\sample-rule\\rules\\01-null-dereference.md).",
  });
  // Phase 6 里应是净化后的同一条（skill 会话读真实路径，主会话请求不出现宿主绝对路径）
  const sanitizedCandidate = skillCandidate("sample-rule", 11, {
    description:
      "A public method dereferences its argument without a null guard " +
      "(rule file: <rule-skill>\\rules\\01-null-dereference.md).",
  });
  const script = fakeFetch([
    OK_REPLY,
    OK_REPLY,
    OK_REPLY,
    OK_REPLY,
    candidatesReply([]),
    // ↓ skill 会话（Phase 5 之后）
    candidatesReply([candidate]),
    // ↓ 主会话 Phase 6（一次裁定主候选 + skill 候选）
    allPassVerdicts([candidate.id as string]),
  ]);
  const run = await runReview({
    caseId: "VUL4J-1",
    repoPath: repoFixturePath("sample"),
    diff: goldenFixture("vul4j-1.diff"),
    issueDescription: VUL4J_1_ISSUE,
    apiKey: "offline-test",
    fetch: script.fetch,
    runsRoot: tempRunsRoot(),
    rep: 1,
    runtime: runtimeWithoutScope(),
    ruleSkillLoader: async () => [SAMPLE_RULE_SKILL],
  });

  expect(baselineScript.requests).toHaveLength(6);
  // skill 会话是非测量档：其 wire 请求不进主审计 requests[]（独立转录是它的记录）
  expect(script.requests).toHaveLength(7);
  const baselineAudit = readAudit(baselineRun.auditPath);
  const audit = readAudit(run.auditPath);
  expect(audit.requests).toHaveLength(6);

  // Phase 1–5（下标 0–4）逐字节不变——Phase 5 消息不再被修改（ADR-0014 决策 2）
  for (const index of [0, 1, 2, 3, 4]) {
    expect(JSON.parse(audit.requests[index].wireBody), `request ${index}`).toEqual(
      JSON.parse(baselineAudit.requests[index].wireBody),
    );
  }

  const baselineReq6 = JSON.parse(baselineAudit.requests[5].wireBody) as {
    messages: { role: string; content: string }[];
  };
  const req6 = JSON.parse(audit.requests[5].wireBody) as { messages: { role: string; content: string }[] };

  // Phase 6：历史（含 Phase 5 回复）逐字节相同，只有尾部追加候选清单
  expect(req6.messages.slice(0, -1)).toEqual(baselineReq6.messages.slice(0, -1));
  const brief = buildSkillCandidatesBrief([{ skill: "sample-rule", candidates: [sanitizedCandidate] }]);
  const phase6 = req6.messages.at(-1) as { role: string; content: string };
  expect(phase6.content).toBe(`${PHASE_INSTRUCTIONS[5]}\n\n${brief}`);
  expect(phase6.content).toContain('<skill name="sample-rule">');
  expect(phase6.content).toContain(candidate.id as string);
  // 验收 6：skill 会话可以有真实 pack 路径，但主会话请求不能有——skill 候选
  // 里的 pack 根在并入候选流前已换成占位符（原始措辞留在 skill 转录里）
  expect(phase6.content).not.toContain("C:\\host");
  expect(phase6.content).toContain("<rule-skill>");
  expect(audit.requests[5].wireBody as string).not.toContain("C:\\host");

  // 装载留痕 = 数组（每包一条）；执行留痕 = round × skill
  expect(audit.ruleSkill).toEqual([
    { source: ".review-rules/rules.zip", digest: "deadbeef", name: "sample-rule" },
  ]);
  expect(run.record.baseline.audit.ruleSkill).toEqual(audit.ruleSkill);
  expect(baselineAudit.ruleSkill).toEqual([]);
  expect(baselineAudit.skillPassLog).toEqual([]);

  const passLog = audit.skillPassLog as Record<string, unknown>[];
  expect(passLog).toHaveLength(1);
  expect(passLog[0]).toMatchObject({
    round: 1,
    skill: "sample-rule",
    status: "ok",
    requestCount: 1,
    toolCallCount: 0,
    candidateCount: 1,
    mergedCount: 0,
    ruleIds: ["sample-rule"],
  });

  // 独立转录：basename 引用 + 落盘文件存在 + 内容含 skill 首条 user 消息
  const transcriptFile = passLog[0]?.transcriptFile as string;
  expect(transcriptFile).toMatch(/-skill-sample-rule-r1\.json$/);
  const transcript = readSkillTranscript(run, transcriptFile);
  const info = transcript.info as { id: string; runId: string };
  expect(info.id.endsWith("-skill-sample-rule-r1")).toBe(true);
  expect(info.runId).toBe(run.runId);
  expect("configId" in info).toBe(false);
  const messages = transcript.messages as { role: string; content: unknown }[];
  expect(messages[0]?.role).toBe("system");
  // 倒数第二条 = skill 会话首条 user 消息（种子之后），最后一条 = 会话回复
  const invocationMessage = messages.at(-2) as {
    role: string;
    content: { type: string; text?: string }[];
  };
  expect(invocationMessage.role).toBe("user");
  const invocationText = invocationMessage.content.map((block) => block.text ?? "").join("");
  expect(invocationText).toContain('<skill name="sample-rule"');
  expect(invocationText).toContain("规则 Skill 检视遍（本会话）");
  expect(messages.at(-1)?.role).toBe("assistant");

  // skill 候选走同一拦截链（rule = skill 名），无规则包时无 findings
  expect(run.record.baseline.findings.map((finding) => finding.id)).toEqual([candidate.id]);
  expect(run.record.baseline.findings[0]?.rule).toBe("sample-rule");
  expect(baselineRun.record.baseline.findings).toEqual([]);
}, 120_000);

test("--rule-skill 目录形态：入参透传装载器，审计标 kind = dir（ADR-0018）", async () => {
  const dirSkill = skillPack("dir-rule", {
    digest: "dir-digest",
    source: { kind: "dir", path: "packs/general-code-review" },
  });
  const script = fakeFetch([
    OK_REPLY,
    OK_REPLY,
    OK_REPLY,
    OK_REPLY,
    candidatesReply([]),
    // ↓ skill 会话（Phase 5 之后，无候选）
    candidatesReply([]),
    // ↓ 主会话 Phase 6（无存活候选）
    allPassVerdicts([]),
  ]);
  const run = await runReview({
    caseId: "VUL4J-1",
    repoPath: repoFixturePath("sample"),
    diff: goldenFixture("vul4j-1.diff"),
    issueDescription: VUL4J_1_ISSUE,
    apiKey: "offline-test",
    fetch: script.fetch,
    runsRoot: tempRunsRoot(),
    rep: 1,
    ruleSkillDirs: ["packs/general-code-review"],
    ruleSkillLoader: async (options) => {
      expect(options.ruleSkillDirs).toEqual(["packs/general-code-review"]);
      return [dirSkill];
    },
  });

  const audit = readAudit(run.auditPath);
  expect(audit.ruleSkill).toEqual([
    { source: "packs/general-code-review", kind: "dir", digest: "dir-digest", name: "dir-rule" },
  ]);
  expect(run.record.baseline.audit.ruleSkill).toEqual(audit.ruleSkill);
}, 120_000);

test("多 skill：按 CLI 顺序执行，跨 skill 同 (file,line,category) 后者计入 mergedCount", async () => {
  const alpha = skillPack("alpha");
  const beta = skillPack("beta");
  const duplicate = skillCandidate("beta", 11);
  const extra = skillCandidate("beta", 20);
  const alphaCandidate = skillCandidate("alpha", 11);

  const script = fakeFetch([
    OK_REPLY,
    OK_REPLY,
    OK_REPLY,
    OK_REPLY,
    candidatesReply([]),
    // ↓ alpha 会话
    candidatesReply([alphaCandidate]),
    // ↓ beta 会话（第一条与 alpha 同 (file,line,category) —— 被合并）
    candidatesReply([duplicate, extra]),
    // ↓ 主 Phase 6
    allPassVerdicts([alphaCandidate.id as string, extra.id as string]),
  ]);
  const run = await runReview({
    caseId: "VUL4J-1",
    repoPath: repoFixturePath("sample"),
    diff: goldenFixture("vul4j-1.diff"),
    issueDescription: VUL4J_1_ISSUE,
    apiKey: "offline-test",
    fetch: script.fetch,
    runsRoot: tempRunsRoot(),
    rep: 1,
    runtime: runtimeWithoutScope(),
    // CLI 顺序：zip 传入序就是执行序（不排序）
    ruleSkillZips: ["b-beta.zip", "a-alpha.zip"],
    ruleSkillLoader: async (options) => {
      expect(options.explicitZipPaths).toEqual(["b-beta.zip", "a-alpha.zip"]);
      return [alpha, beta];
    },
  });

  expect(script.requests).toHaveLength(8);
  const audit = readAudit(run.auditPath);
  // 主审计 requests[] 只含主会话（5 相位 + Phase 6）
  expect(audit.requests).toHaveLength(6);
  expect(audit.ruleSkill).toEqual([
    { source: ".review-rules/alpha.zip", digest: "digest-alpha", name: "alpha" },
    { source: ".review-rules/beta.zip", digest: "digest-beta", name: "beta" },
  ]);

  const passLog = audit.skillPassLog as Record<string, unknown>[];
  expect(passLog.map((record) => record.skill)).toEqual(["alpha", "beta"]);
  expect(passLog.map((record) => record.mergedCount)).toEqual([0, 1]);
  expect(passLog.map((record) => record.candidateCount)).toEqual([1, 2]);
  // 账目闭合：candidateCount − mergedCount = 实际并入数
  const merged = passLog.reduce(
    (sum, record) => sum + (record.candidateCount as number) - (record.mergedCount as number),
    0,
  );
  expect(merged).toBe(2);

  // Phase 6 清单只列存活候选：alpha 的 + beta 的 extra（重复项不出现在清单里）
  const req6 = JSON.parse(audit.requests[5].wireBody) as { messages: { content: string }[] };
  const phase6 = req6.messages.at(-1)?.content ?? "";
  expect(phase6).toContain(`<skill name="alpha">`);
  expect(phase6).toContain(`<skill name="beta">`);
  expect(phase6).toContain(extra.id as string);
  expect(phase6).not.toContain(duplicate.id as string);

  // 每个 skill 会话各一份独立转录
  expect(passLog.map((record) => String(record.transcriptFile))).toEqual([
    expect.stringMatching(/-skill-alpha-r1\.json$/),
    expect.stringMatching(/-skill-beta-r1\.json$/),
  ]);

  // findings = alpha 候选 + beta 的 extra（顺序 = CLI 顺序）
  expect(run.record.baseline.findings.map((finding) => finding.id)).toEqual([alphaCandidate.id, extra.id]);
}, 120_000);

test("skill 会话解析失败：status=failed/parse，Phase 6 无候选清单，主路径照常", async () => {
  const baselineScript = fakeFetch(sixPhaseNoToolCorpus());
  const baselineRun = await runReview({
    caseId: "VUL4J-1",
    repoPath: repoFixturePath("sample"),
    diff: goldenFixture("vul4j-1.diff"),
    issueDescription: VUL4J_1_ISSUE,
    apiKey: "offline-test",
    fetch: baselineScript.fetch,
    runsRoot: tempRunsRoot(),
    rep: 1,
    runtime: sixPhaseRuntime(),
    ruleSkillLoader: async () => [],
  });

  const script = fakeFetch([
    OK_REPLY,
    OK_REPLY,
    OK_REPLY,
    OK_REPLY,
    candidatesReply([]),
    { text: "not a JSON reply at all", usage: ZERO }, // skill 会话产出不可解析
    { text: "still not the candidate JSON", usage: ZERO }, // ADR-0108：同会话重试仍失败
    allPassVerdicts([]),
  ]);
  const run = await runReview({
    caseId: "VUL4J-1",
    repoPath: repoFixturePath("sample"),
    diff: goldenFixture("vul4j-1.diff"),
    issueDescription: VUL4J_1_ISSUE,
    apiKey: "offline-test",
    fetch: script.fetch,
    runsRoot: tempRunsRoot(),
    rep: 1,
    runtime: sixPhaseRuntime(),
    ruleSkillLoader: async () => [SAMPLE_RULE_SKILL],
  });

  const baselineAudit = readAudit(baselineRun.auditPath);
  const audit = readAudit(run.auditPath);
  const passLog = audit.skillPassLog as Record<string, unknown>[];
  expect(passLog).toHaveLength(1);
  expect(passLog[0]).toMatchObject({
    round: 1,
    skill: "sample-rule",
    status: "failed",
    failureStage: "parse",
    candidateCount: 0,
    mergedCount: 0,
  });
  expect(String(passLog[0]?.degradedReason)).toContain("JSON");

  // 零候选 ⇒ Phase 6 消息逐字节相同（不追加候选清单段）；主审计全 6 条一致
  for (const index of [0, 1, 2, 3, 4, 5]) {
    expect(JSON.parse(audit.requests[index].wireBody), `request ${index}`).toEqual(
      JSON.parse(baselineAudit.requests[index].wireBody),
    );
  }
  expect(run.record.baseline.findings).toEqual([]);
}, 120_000);

test("N=0（无规则包）：照常检视，ruleSkill / skillPassLog 恒为空数组", async () => {
  const script = fakeFetch(sixPhaseNoToolCorpus());
  const run = await runReview({
    caseId: "VUL4J-1",
    repoPath: repoFixturePath("sample"),
    diff: goldenFixture("vul4j-1.diff"),
    issueDescription: VUL4J_1_ISSUE,
    apiKey: "offline-test",
    fetch: script.fetch,
    runsRoot: tempRunsRoot(),
    rep: 1,
    ruleSkillLoader: async () => [],
  });

  expect(script.requests).toHaveLength(6);
  const audit = readAudit(run.auditPath);
  expect(audit.ruleSkill).toEqual([]);
  expect(audit.skillPassLog).toEqual([]);
  expect(run.record.baseline.findings).toEqual([]);
}, 120_000);

test("装载降级：不跑会话，主路径字节不变（ruleSkill[] 带 degradedReason）", async () => {
  const degradedSkill: RuleSkill = {
    name: "",
    description: "",
    content: "",
    filePath: "",
    digest: "",
    source: { kind: "zip", path: ".review-rules" },
    diagnostics: [],
    degradedReason: "no rule-skill archive found (.review-rules/ is missing)",
  };
  const baselineScript = fakeFetch(sixPhaseNoToolCorpus());
  const baselineRun = await runReview({
    caseId: "VUL4J-1",
    repoPath: repoFixturePath("sample"),
    diff: goldenFixture("vul4j-1.diff"),
    issueDescription: VUL4J_1_ISSUE,
    apiKey: "offline-test",
    fetch: baselineScript.fetch,
    runsRoot: tempRunsRoot(),
    rep: 1,
    runtime: sixPhaseRuntime(),
    ruleSkillLoader: async () => [],
  });
  const script = fakeFetch(sixPhaseNoToolCorpus());
  const run = await runReview({
    caseId: "VUL4J-1",
    repoPath: repoFixturePath("sample"),
    diff: goldenFixture("vul4j-1.diff"),
    issueDescription: VUL4J_1_ISSUE,
    apiKey: "offline-test",
    fetch: script.fetch,
    runsRoot: tempRunsRoot(),
    rep: 1,
    runtime: sixPhaseRuntime(),
    ruleSkillLoader: async () => [degradedSkill],
  });

  const baselineAudit = readAudit(baselineRun.auditPath);
  const audit = readAudit(run.auditPath);
  // 全六条请求逐字节相同（降级包不跑会话 → 不产生任何字节差）
  for (let index = 0; index < 6; index++) {
    expect(JSON.parse(audit.requests[index].wireBody)).toEqual(JSON.parse(baselineAudit.requests[index].wireBody));
  }
  expect(audit.ruleSkill).toEqual([
    {
      source: ".review-rules",
      digest: "",
      name: "",
      degradedReason: "no rule-skill archive found (.review-rules/ is missing)",
    },
  ]);
  expect(audit.skillPassLog).toEqual([]);
}, 120_000);

test("persistRecord=false（#8 runner 执行缝）：记录不落盘、recordPath 空串；审计照常落盘", async () => {
  const script = fakeFetch(sixPhaseNoToolCorpus());
  const runsRoot = tempRunsRoot();
  const { record, recordPath, auditPath } = await runReview({
    caseId: "VUL4J-1",
    repoPath: repoFixturePath("sample"),
    diff: goldenFixture("vul4j-1.diff"),
    issueDescription: VUL4J_1_ISSUE,
    apiKey: "offline-test",
    fetch: script.fetch,
    runsRoot,
    rep: 1,
    persistRecord: false,
    ruleSkillLoader: async () => [],
  });

  // 记录不落盘：runner 是记录唯一写者（执行缝纪律）；recordPath 空串 = 未持久化
  expect(recordPath).toBe("");
  expect(existsSync(path.join(runsRoot, "runs", "mr", "VUL4J-1", "rep-1.json"))).toBe(false);

  // 审计照常落盘（重放字节是内核职责）；内存 record 完整返回（auditPath 同源）
  expect(existsSync(auditPath)).toBe(true);
  expect(record.baseline.auditPath).toBe(auditPath);
}, 120_000);

// ---- 网关注入透传（#4）：baseUrl/modelId 贯穿传输层与审计/RunRecord ----

// ---- 生效配置快照（ADR-0025）：审计顶层 config 键、秘密只记 set/missing ----

test("审计 config 快照：全量生效值 + 来源 + digest；秘密只记 set；stdout 键集不变", async () => {
  const loaded = loadConfig({ env: { HOME: "/nonexistent-home-for-test" }, platform: "linux" }).config;
  const script = fakeFetch(sixPhaseNoToolCorpus());
  const snapshot = configSnapshot(loaded);
  const { auditPath, record } = await runReview({
    caseId: "SAMPLE-CFG",
    repoPath: repoFixturePath("sample"),
    diff: [
      "diff --git a/src/main/java/com/example/Beta.java b/src/main/java/com/example/Beta.java",
      "--- a/src/main/java/com/example/Beta.java",
      "+++ b/src/main/java/com/example/Beta.java",
      "@@ -5,4 +5,4 @@",
      " context",
      "+changed",
    ].join("\n"),
    issueDescription: "Config snapshot MR under review.",
    apiKey: "sentinel-key",
    fetch: script.fetch,
    runsRoot: tempRunsRoot(),
    rep: 1,
    ruleSkillLoader: async () => [],
    config: snapshot,
  });

  const audit = JSON.parse(readFileSync(auditPath, "utf8")) as {
    config?: {
      path: string;
      version: number;
      digest: string;
      values: Record<string, unknown>;
      overridden: string[];
      secret: Record<string, string>;
    };
  };
  expect(audit.config).toBeDefined();
  expect(Object.keys(audit.config ?? {})).toEqual([
    "path",
    "version",
    "digest",
    "values",
    "overridden",
    "secret",
  ]);
  expect(audit.config?.digest).toMatch(/^[0-9a-f]{12}$/);
  expect(audit.config?.digest).toBe(loaded.digest);
  expect(audit.config?.values["reviewer.baseUrl"]).toBe("https://api.deepseek.com");
  expect(audit.config?.values["limits.boundary.maxFiles"]).toBe(10);
  expect(audit.config?.overridden).toEqual([]);
  expect(audit.config?.secret).toEqual({ "reviewer.apiKey": "missing" });
  // 秘密值绝不进审计（快照本身也不含 key）
  expect(JSON.stringify(audit.config)).not.toContain("sentinel-key");
  // RunRecord（stdout 呈现面的同源记录）不含 config 键——stdout 键集不变
  expect(JSON.stringify(record)).not.toContain('"config"');
}, 120_000);

test.skipIf(!existsSync(repoFixturePath("sample")))(
  "网关注入透传：baseUrl/modelId 贯穿请求 URL、wireBody 与审计/RunRecord model 字段",
  async () => {
    const GATEWAY_URL = "https://gw.example.com/v1";
    const script = fakeFetch(sixPhaseNoToolCorpus());
    const { record, auditPath } = await runReview({
      caseId: "SAMPLE-GW",
      repoPath: repoFixturePath("sample"),
      diff: [
        "diff --git a/src/main/java/com/example/Beta.java b/src/main/java/com/example/Beta.java",
        "--- a/src/main/java/com/example/Beta.java",
        "+++ b/src/main/java/com/example/Beta.java",
        "@@ -5,4 +5,4 @@",
        " context",
        "+changed",
      ].join("\n"),
      issueDescription: "Gateway passthrough MR under review.",
      apiKey: "sentinel-key",
      baseUrl: GATEWAY_URL,
      modelId: "custom-gateway-model",
      fetch: script.fetch,
      runsRoot: tempRunsRoot(),
      rep: 1,
      ruleSkillLoader: async () => [],
    });

    // 传输层：六回合全部命中网关端点（${baseUrl}/chat/completions）
    expect(script.requests).toHaveLength(6);
    for (const request of script.requests) {
      expect(request.url).toBe(`${GATEWAY_URL}/chat/completions`);
    }

    // 审计与 RunRecord 只含 model（实际请求的 id），不含 baseUrl/key
    expect(record.model).toBe("custom-gateway-model");
    const audit = JSON.parse(readFileSync(auditPath, "utf8")) as {
      model: string;
      requests: { wireBody: string }[];
    };
    expect(audit.model).toBe("custom-gateway-model");
    for (const request of audit.requests) {
      const wire = JSON.parse(request.wireBody) as { model: string; max_tokens?: number };
      expect(wire.model).toBe("custom-gateway-model");
      // 网关档显式输出预算（官方直连不发 max_tokens，见 pi-client.maxTokensFor）
      expect(wire.max_tokens).toBe(GATEWAY_MAX_TOKENS);
    }
  },
  300_000,
);

test("limits.testFiles.skip：默认包含测试文件，开启后整块剔除", async () => {
  const diff = [
    [
      "diff --git a/src/main/java/com/example/Alpha.java b/src/main/java/com/example/Alpha.java",
      "--- a/src/main/java/com/example/Alpha.java",
      "+++ b/src/main/java/com/example/Alpha.java",
      "@@ -1,2 +1,3 @@",
      " class Alpha {",
      "+  int value;",
      " }",
    ].join("\n"),
    [
      "diff --git a/src/test/java/com/example/AlphaTest.java b/src/test/java/com/example/AlphaTest.java",
      "--- a/src/test/java/com/example/AlphaTest.java",
      "+++ b/src/test/java/com/example/AlphaTest.java",
      "@@ -1,2 +1,3 @@",
      " class AlphaTest {",
      "+  void coversValue() {}",
      " }",
    ].join("\n"),
  ].join("\n");

  const base = {
    caseId: "TEST-FILE-SKIP",
    repoPath: repoFixturePath("sample"),
    diff,
    issueDescription: "Test file filtering MR under review.",
    apiKey: "offline-test",
    rep: 1,
    ruleSkillLoader: async () => [],
  } as const;

  // 默认（skip = false）：测试文件原样进 diff，无 mrFilter，Phase 5 提示为包含
  const included = await runReview({
    ...base,
    fetch: fakeFetch(sixPhaseNoToolCorpus()).fetch,
    runsRoot: tempRunsRoot(),
    runtime: sixPhaseRuntime(),
  });
  expect(included.mrFilter).toBeUndefined();
  const includedAudit = readAudit(included.auditPath);
  const includedInitial = (
    JSON.parse(includedAudit.requests[0].wireBody) as { messages: { content: string }[] }
  ).messages[1]?.content ?? "";
  expect(includedInitial).toContain("src/main/java/com/example/Alpha.java");
  expect(includedInitial).toContain("AlphaTest.java");
  const includedPhase5 = (
    JSON.parse(includedAudit.requests[4].wireBody) as { messages: { content: string }[] }
  ).messages.at(-1)?.content ?? "";
  expect(includedPhase5).toContain("测试文件已按配置包含在本 diff 中");

  // 开启（skip = true）：测试文件块整块剔除，初始消息与 Phase 5 提示同步
  const skipped = await runReview({
    ...base,
    fetch: fakeFetch(sixPhaseNoToolCorpus()).fetch,
    runtime: {
      ...DEFAULT_REVIEW_RUNTIME,
      limits: {
        ...DEFAULT_REVIEW_RUNTIME.limits,
        loop: { ...DEFAULT_REVIEW_RUNTIME.limits.loop, stageCompression: "off" },
        testFiles: { skip: true },
      },
    },
    runsRoot: tempRunsRoot(),
  });
  expect(skipped.mrFilter?.reasons.test).toBe(1);
  const skippedAudit = readAudit(skipped.auditPath);
  const skippedInitial = (
    JSON.parse(skippedAudit.requests[0].wireBody) as { messages: { content: string }[] }
  ).messages[1]?.content ?? "";
  expect(skippedInitial).toContain("src/main/java/com/example/Alpha.java");
  expect(skippedInitial).not.toContain("AlphaTest.java");
  const skippedPhase5 = (
    JSON.parse(skippedAudit.requests[4].wireBody) as { messages: { content: string }[] }
  ).messages.at(-1)?.content ?? "";
  expect(skippedPhase5).toContain("测试文件已按配置从本 diff 中剔除");
}, 120_000);

test("limits.findingScope：默认只保留 diff hunk ±10 行内的意见，关闭后保留全部", async () => {
  const alpha = "src/main/java/com/example/Alpha.java";
  const diff = [
    `diff --git a/${alpha} b/${alpha}`,
    `--- a/${alpha}`,
    `+++ b/${alpha}`,
    "@@ -10,3 +10,4 @@",
    " class Alpha {",
    "+  int value;",
    " }",
  ].join("\n");
  const candidateAt = (id: string, file: string, line: number): Record<string, unknown> => ({
    id,
    severity: "P2",
    category: "CORRECTNESS",
    file,
    line,
    title: `Issue at ${file}:${String(line)}`,
    description: "A concrete correctness problem at this line.",
    evidence: [`${file}:${String(line)} problematic code`],
    rule: "CORRECTNESS-001",
    confidence: 0.8,
  });
  const candidates = [
    candidateAt("F001", alpha, 11), // hunk 10–13 内
    candidateAt("F002", alpha, 100), // 同文件 hunk 外
    candidateAt("F003", "src/main/java/com/example/Beta.java", 11), // 文件不在 diff
  ];
  const corpus = (): FakeReply[] => [
    ...sixPhaseNoToolCorpus().slice(0, 4),
    candidatesReply(candidates),
    allPassVerdicts(candidates.map((candidate) => candidate.id as string)),
  ];

  // 默认（enabled = true）：只剩 hunk ±10 行内的 F001，另两条按 OUT_OF_SCOPE 留痕
  const filtered = await runReview({
    caseId: "SCOPE-DEFAULT",
    repoPath: repoFixturePath("sample"),
    diff,
    issueDescription: "Finding scope MR under review.",
    apiKey: "offline-test",
    fetch: fakeFetch(corpus()).fetch,
    runsRoot: tempRunsRoot(),
    rep: 1,
    ruleSkillLoader: async () => [],
  });
  expect(filtered.record.baseline.findings.map((finding) => finding.id)).toEqual(["F001"]);
  const filteredAudit = readAudit(filtered.auditPath) as unknown as {
    rejections: { candidateId: string; stage: string; reason: string }[];
    rejectionCounts: Record<string, number>;
  };
  expect(filteredAudit.rejections.map((entry) => [entry.candidateId, entry.stage])).toEqual([
    ["F002", "OUT_OF_SCOPE"],
    ["F003", "OUT_OF_SCOPE"],
  ]);
  expect(filteredAudit.rejectionCounts).toEqual({
    SCHEMA_INVALID: 0,
    NO_EVIDENCE: 0,
    EVIDENCE_UNGROUNDED: 0,
    VERIFICATION_FAILED: 0,
    OUT_OF_SCOPE: 2,
    DUPLICATE_ID: 0,
  });
  expect(filteredAudit.rejections[0]?.reason).toContain("outside the changed hunks");
  expect(filteredAudit.rejections[1]?.reason).toContain("not part of the reviewed diff");

  // 关闭：三条全部保留（不构建 scope，候选链零介入）
  const relaxed = await runReview({
    caseId: "SCOPE-OFF",
    repoPath: repoFixturePath("sample"),
    diff,
    issueDescription: "Finding scope MR under review.",
    apiKey: "offline-test",
    fetch: fakeFetch(corpus()).fetch,
    runsRoot: tempRunsRoot(),
    rep: 1,
    runtime: runtimeWithoutScope(),
    ruleSkillLoader: async () => [],
  });
  expect(relaxed.record.baseline.findings.map((finding) => finding.id)).toEqual([
    "F001",
    "F002",
    "F003",
  ]);
  expect((readAudit(relaxed.auditPath) as { rejectionCounts?: unknown }).rejectionCounts).toBeUndefined();
}, 120_000);

test("ADR-0078：include 过滤后 0 个文件 → NoReviewableFilesError，且不调模型", async () => {
  const script = fakeFetch([]);
  const runsRoot = tempRunsRoot();
  await expect(
    runReview({
      caseId: "NO-REVIEWABLE",
      repoPath: repoFixturePath("sample"),
      diff: goldenFixture("vul4j-1.diff"),
      issueDescription: VUL4J_1_ISSUE,
      apiKey: "offline-test",
      fetch: script.fetch,
      runsRoot,
      rep: 1,
      ruleSkillLoader: async () => [],
      diffPathFilters: {
        include: { source: "cli", patterns: ["^no-such-dir/"] },
      },
    }),
  ).rejects.toBeInstanceOf(NoReviewableFilesError);
  expect(script.requests).toHaveLength(0);
});

test("仓库快照侧别：base 侧随结果返回，且不进审计字节", async () => {
  const repoPath = mkdtempSync(path.join(tmpdir(), "review-pi-repo-side-"));
  tempDirs.push(repoPath);
  mkdirSync(path.join(repoPath, "src"), { recursive: true });
  writeFileSync(path.join(repoPath, "src", "A.java"), "class A {\n    old();\n}\n", "utf8");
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

  const result = await runReview({
    caseId: "SIDE-1",
    repoPath,
    diff,
    issueDescription: "Side detection fixture.",
    apiKey: "offline-test",
    fetch: fakeFetch(sixPhaseNoToolCorpus()).fetch,
    runsRoot: tempRunsRoot(),
    rep: 1,
    ruleSkillLoader: async () => [],
  });

  expect(result.repoSnapshotSide).toMatchObject({
    side: "base",
    baseVotes: 1,
    headVotes: 0,
    filesChecked: 1,
  });
  // 旁路观测：不进审计 / RunRecord 字节
  expect(readFileSync(result.auditPath, "utf8")).not.toContain("repoSnapshotSide");
  // ADR-0109：base 侧把可执行提示注入初始 user 消息
  expect(firstUserMessage(result.auditPath)).toContain("改前（base）侧");
  expect(firstUserMessage(result.auditPath)).toContain("新增的文件可能不存在");
});

test("仓库快照侧别：head 侧不注入模型提示（请求字节不变）", async () => {
  const repoPath = mkdtempSync(path.join(tmpdir(), "review-pi-repo-side-head-"));
  tempDirs.push(repoPath);
  mkdirSync(path.join(repoPath, "src"), { recursive: true });
  writeFileSync(path.join(repoPath, "src", "A.java"), "class A {\n    new();\n}\n", "utf8");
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

  const result = await runReview({
    caseId: "SIDE-2",
    repoPath,
    diff,
    issueDescription: "Side detection fixture.",
    apiKey: "offline-test",
    fetch: fakeFetch(sixPhaseNoToolCorpus()).fetch,
    runsRoot: tempRunsRoot(),
    rep: 1,
    ruleSkillLoader: async () => [],
  });

  expect(result.repoSnapshotSide).toMatchObject({ side: "head", headVotes: 1, baseVotes: 0 });
  expect(firstUserMessage(result.auditPath)).not.toContain("改前（base）侧");
  expect(firstUserMessage(result.auditPath)).not.toContain("注意：本会话的 --repo");
});

/** 审计首请求的第一条 user 消息（用于侧别提示断言） */
function firstUserMessage(auditPath: string): string {
  const audit = JSON.parse(readFileSync(auditPath, "utf8")) as {
    readonly requests: readonly { readonly wireBody: string }[];
  };
  const body = JSON.parse(audit.requests[0]!.wireBody) as {
    readonly messages: readonly { readonly role: string; readonly content: unknown }[];
  };
  const user = body.messages.find((message) => message.role === "user");
  return typeof user?.content === "string" ? user.content : JSON.stringify(user?.content);
}

test("失败路径：coverage.json 旁路落盘，未覆盖 hunk 标 flow-error", async () => {
  const runsRoot = tempRunsRoot();
  const script = fakeFetch([
    { text: "blocked", finishReason: "content_filter", usage: ZERO },
  ]);

  await expect(
    runReview({
      caseId: "VUL4J-1",
      repoPath: repoFixturePath("sample"),
      diff: goldenFixture("vul4j-1.diff"),
      issueDescription: VUL4J_1_ISSUE,
      apiKey: "offline-test",
      fetch: script.fetch,
      runsRoot,
      rep: 1,
      ruleSkillLoader: async () => [],
    }),
  ).rejects.toThrow(/检视回合失败/);

  const coveragePath = path.join(runsRoot, "runs", "coverage.json");
  expect(existsSync(coveragePath)).toBe(true);
  const coverage = JSON.parse(readFileSync(coveragePath, "utf8")) as {
    counts: { hunks: number; notReached: number; byCause: Record<string, number> };
  };
  expect(coverage.counts.hunks).toBe(1);
  expect(coverage.counts.notReached).toBe(1);
  expect(coverage.counts.byCause["flow-error"]).toBe(1);
});

test("limits.group.enabled：多文件按组切成独立 pass，审计 shards 可还原", async () => {
  const files = ["a.ts", "b.ts", "c.ts"];
  const diff = files
    .map(
      (file) =>
        `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1 +1 @@\n-old\n+new`,
    )
    .join("\n");
  const perPass: FakeReply[] = [
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: '{"candidates":[]}', usage: ZERO },
    { text: '{"verdicts":[],"complete":true}', usage: ZERO },
  ];
  const script = fakeFetch([...perPass, ...perPass, ...perPass]);
  const base = sixPhaseRuntime();
  const runtime: ReviewRuntime = {
    ...base,
    limits: {
      ...base.limits,
      loop: { ...base.limits.loop, stageCompression: "off" },
      findingScope: { enabled: false, contextLines: 10 },
      split: { ...base.limits.split, enabled: false },
      group: {
        enabled: true,
        keyMode: "diff-order",
        maxFilesPerGroup: 1,
        maxGroupChars: 1_000_000,
        maxGroups: 10,
        contextSummaryChars: 8_000,
        perFileEnumeration: false,
        routeMinFiles: 0,
        routeMaxFiles: 100_000,
      },
    },
  };
  const { record, auditPath } = await runReview({
    caseId: "group-wiring",
    repoPath: repoFixturePath("sample"),
    diff,
    issueDescription: VUL4J_1_ISSUE,
    apiKey: "offline-test",
    fetch: script.fetch,
    runsRoot: tempRunsRoot(),
    rep: 1,
    runtime,
    ruleSkillLoader: async () => [],
  });

  expect(script.requests).toHaveLength(18);
  expect(record.shards).toHaveLength(3);
  const audit = readAudit(auditPath) as unknown as {
    shards: { filePaths: string[] }[];
    coverage: { files: unknown[] };
  };
  expect(audit.shards.map((shard) => shard.filePaths)).toEqual([["a.ts"], ["b.ts"], ["c.ts"]]);
  expect(audit.coverage.files).toHaveLength(3);
});

test("M-04 hunkEnumeration：Phase 5 的 no-issue 回执写回覆盖账本", async () => {
  const base = sixPhaseRuntime();
  const runtime: ReviewRuntime = {
    ...base,
    limits: {
      ...base.limits,
      coverage: { ...base.limits.coverage, hunkEnumeration: true },
    },
  };
  const script = fakeFetch([
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    {
      text: JSON.stringify({
        candidates: [],
        hunkReviews: [
          {
            file: "src/main/java/com/alibaba/fastjson/serializer/ObjectArrayCodec.java",
            hunk: 1,
            status: "no-issue",
            reason: "仅调整计数路径，无证据支撑缺陷",
          },
        ],
      }),
      usage: ZERO,
    },
    { text: '{"verdicts":[],"complete":true}', usage: ZERO },
  ]);
  const runsRoot = tempRunsRoot();
  const { auditPath } = await runReview({
    caseId: "VUL4J-1",
    repoPath: repoFixturePath("sample"),
    diff: goldenFixture("vul4j-1.diff"),
    issueDescription: VUL4J_1_ISSUE,
    apiKey: "offline-test",
    fetch: script.fetch,
    runsRoot,
    rep: 1,
    runtime,
    ruleSkillLoader: async () => [],
  });

  const audit = readAudit(auditPath) as {
    coverage: { counts: { noIssue: number; notReached: number; candidate: number } };
    requests: { wireBody: string }[];
  };
  expect(audit.coverage.counts).toMatchObject({ candidate: 0, noIssue: 1, notReached: 0 });
  const phase5 = JSON.parse(audit.requests[4].wireBody) as {
    messages: { content: string }[];
  };
  expect(phase5.messages.some((message) => message.content.includes("逐 hunk 回执"))).toBe(true);
});

test("M-04 multiRootCauseEnumeration：Phase 5 追加同 hunk 多根因检查清单", async () => {
  const base = sixPhaseRuntime();
  const runtime: ReviewRuntime = {
    ...base,
    limits: {
      ...base.limits,
      coverage: { ...base.limits.coverage, multiRootCauseEnumeration: true },
    },
  };
  const script = fakeFetch([
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: '{"candidates":[]}', usage: ZERO },
    { text: '{"verdicts":[],"complete":true}', usage: ZERO },
  ]);
  const { auditPath } = await runReview({
    caseId: "VUL4J-1",
    repoPath: repoFixturePath("sample"),
    diff: goldenFixture("vul4j-1.diff"),
    issueDescription: VUL4J_1_ISSUE,
    apiKey: "offline-test",
    fetch: script.fetch,
    runsRoot: tempRunsRoot(),
    rep: 1,
    runtime,
    ruleSkillLoader: async () => [],
  });

  const audit = readAudit(auditPath) as {
    requests: { wireBody: string }[];
  };
  const phase5 = JSON.parse(audit.requests[4].wireBody) as {
    messages: { content: string }[];
  };
  expect(
    phase5.messages.some((message) => message.content.includes("同 hunk 多根因枚举")),
  ).toBe(true);
  expect(
    phase5.messages.some((message) => message.content.includes("不同根因分别输出 candidate")),
  ).toBe(true);
});

test("M-06 notReachedTopK：默认关闭；开启后对 not-reached top-K 发 candidate-only 二遍并写审计", async () => {
  const base = sixPhaseRuntime();
  const offRuntime: ReviewRuntime = base;
  const onRuntime: ReviewRuntime = {
    ...base,
    limits: {
      ...base.limits,
      coverage: {
        ...base.limits.coverage,
        notReachedTopK: {
          enabled: true,
          topFraction: 1,
          maxHunks: 100,
          maxRequests: 1,
          maxChars: 500_000,
          maxHunksPerRequest: 50,
        },
      },
    },
  };

  const off = await runReview({
    caseId: "VUL4J-1",
    repoPath: repoFixturePath("sample"),
    diff: goldenFixture("vul4j-1.diff"),
    issueDescription: VUL4J_1_ISSUE,
    apiKey: "offline-test",
    fetch: fakeFetch(sixPhaseNoToolCorpus()).fetch,
    runsRoot: tempRunsRoot(),
    rep: 1,
    runtime: offRuntime,
    ruleSkillLoader: async () => [],
  });
  const offAudit = readAudit(off.auditPath) as { notReachedTopK?: unknown };
  expect(offAudit.notReachedTopK).toBeUndefined();

  const script = fakeFetch([
    ...sixPhaseNoToolCorpus(),
    { text: '{"candidates":[]}', usage: ZERO },
  ]);
  const on = await runReview({
    caseId: "VUL4J-1",
    repoPath: repoFixturePath("sample"),
    diff: goldenFixture("vul4j-1.diff"),
    issueDescription: VUL4J_1_ISSUE,
    apiKey: "offline-test",
    fetch: script.fetch,
    runsRoot: tempRunsRoot(),
    rep: 1,
    runtime: onRuntime,
    ruleSkillLoader: async () => [],
  });
  const audit = readAudit(on.auditPath) as unknown as {
    notReachedTopK?: {
      enabled: boolean;
      notReachedHunks: number;
      selectedHunks: number;
      requests: number;
      candidates: number;
    };
    coverage: { counts: { notReached: number } };
  };
  expect(audit.notReachedTopK).toMatchObject({
    enabled: true,
    requests: 1,
    candidates: 0,
  });
  expect(audit.notReachedTopK?.notReachedHunks).toBeGreaterThan(0);
  expect(audit.notReachedTopK?.selectedHunks).toBeGreaterThan(0);
});

test("M-07 notReachedRecheck：Phase 5 后同会话复核 not-reached，审计目标与新增计数", async () => {
  const base = sixPhaseRuntime();
  const runtime: ReviewRuntime = {
    ...base,
    limits: {
      ...base.limits,
      coverage: {
        ...base.limits.coverage,
        notReachedRecheck: { enabled: true, topFraction: 1, maxHunks: 20, allowNoIssue: false },
      },
    },
  };
  const script = fakeFetch([
    ...sixPhaseNoToolCorpus(),
    { text: '{"candidates":[]}', usage: ZERO },
    { text: '{"candidates":[]}', usage: ZERO },
    { text: '{"verdicts":[],"complete":true}', usage: ZERO },
  ]);
  const { auditPath } = await runReview({
    caseId: "VUL4J-1",
    repoPath: repoFixturePath("sample"),
    diff: goldenFixture("vul4j-1.diff"),
    issueDescription: VUL4J_1_ISSUE,
    apiKey: "offline-test",
    fetch: script.fetch,
    runsRoot: tempRunsRoot(),
    rep: 1,
    runtime,
    ruleSkillLoader: async () => [],
  });

  const audit = readAudit(auditPath) as unknown as {
    notReachedRecheck?: {
      enabled: boolean;
      rounds: number;
      targetedHunks: number;
      candidates: number;
      addedCandidates: number;
      targets: { file: string; hunkIndex: number }[];
    };
    requests: { wireBody: string }[];
  };
  expect(audit.notReachedRecheck).toMatchObject({
    enabled: true,
    rounds: 1,
    candidates: 0,
    addedCandidates: 0,
  });
  expect(audit.notReachedRecheck?.targetedHunks).toBeGreaterThan(0);
  expect(audit.notReachedRecheck?.targets.length).toBeGreaterThan(0);
  const recheck = audit.requests
    .map((request) => JSON.parse(request.wireBody) as { messages: { content: string }[] })
    .find((body) => body.messages.some((message) => message.content.includes("not-reached 定向复核")));
  expect(recheck).toBeDefined();
});

test("M-08 notReachedRecheck：接受带 evidence 的目标 no-issue，拒绝无证据/非目标", async () => {
  const base = sixPhaseRuntime();
  const runtime: ReviewRuntime = {
    ...base,
    limits: {
      ...base.limits,
      coverage: {
        ...base.limits.coverage,
        notReachedRecheck: {
          enabled: true,
          topFraction: 1,
          maxHunks: 20,
          allowNoIssue: true,
        },
      },
    },
  };
  const diff = [
    "diff --git a/src/a.ts b/src/a.ts",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1,1 +1,1 @@",
    "-a",
    "+b",
  ].join("\n");
  const script = fakeFetch([
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: "ok", usage: ZERO },
    { text: '{"candidates":[]}', usage: ZERO },
    {
      text: JSON.stringify({
        candidates: [],
        hunkReviews: [
          {
            file: "src/a.ts",
            hunk: 1,
            status: "no-issue",
            reason: "纯格式化",
            evidence: ["仅缩进变化"],
          },
          {
            file: "src/a.ts",
            hunk: 1,
            status: "no-issue",
            reason: "重复且无证据",
          },
          {
            file: "src/a.ts",
            hunk: 2,
            status: "no-issue",
            reason: "非目标",
            evidence: ["x"],
          },
        ],
      }),
      usage: ZERO,
    },
    { text: '{"verdicts":[],"complete":true}', usage: ZERO },
  ]);
  const { auditPath } = await runReview({
    caseId: "VUL4J-M08",
    repoPath: repoFixturePath("sample"),
    diff,
    issueDescription: VUL4J_1_ISSUE,
    apiKey: "offline-test",
    fetch: script.fetch,
    runsRoot: tempRunsRoot(),
    rep: 1,
    runtime,
    ruleSkillLoader: async () => [],
  });

  const audit = readAudit(auditPath) as unknown as {
    notReachedRecheck?: {
      enabled: boolean;
      noIssueClaims: number;
      noIssueRejected: number;
      noIssueTargets: { file: string; hunkIndex: number }[];
    };
  };
  expect(audit.notReachedRecheck).toMatchObject({
    enabled: true,
    noIssueClaims: 1,
    // 同 (file,hunk) 的重复回执在 parser 里已去重；这里只剩“非目标 hunk 2”一条。
    noIssueRejected: 1,
  });
  expect(audit.notReachedRecheck?.noIssueTargets).toEqual([
    { file: "src/a.ts", hunkIndex: 1 },
  ]);
});
