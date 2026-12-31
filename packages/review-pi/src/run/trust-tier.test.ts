import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, expect, test } from "vitest";
import type { Finding } from "../contracts/finding.js";
import type { TrustTierAudit } from "../contracts/verification.js";
import { fakeFetch, type FakeReply } from "../provider/fake-fetch.js";
import { goldenFixture } from "../testing/golden.js";
import { repoFixturePath } from "../testing/repos.js";
import { DEFAULT_REVIEW_RUNTIME, type ReviewRuntime } from "../shared/review-runtime.js";
import type { TrustTierMode } from "../shared/config-limits.js";
import { runReview } from "./review-run.js";

const tempDirs: string[] = [];
afterAll(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const DIFF_FILE = "src/main/java/com/alibaba/fastjson/serializer/ObjectArrayCodec.java";

const CANDIDATES = [
  {
    id: "F001",
    severity: "P1",
    category: "可靠性",
    file: DIFF_FILE,
    line: 177,
    title: "parseArray 参数改为 componentClass 可能导致行为变化",
    description: "该变更引入可疑逻辑，需要确认。",
    evidence: [`${DIFF_FILE}:177 parser.parseArray(componentClass, array, fieldName);`],
    rule: "REL-001",
    confidence: 0.8,
    tips: {
      review: "#### [问题描述]\n\n可疑逻辑。\n\n#### [影响评估]\n\n可能影响行为。",
      suggestion: "#### [重构思路]\n\n确认参数。\n\n#### [修改示例]\n\n不适用：人工确认。",
      subcategory: "逻辑错误",
    },
  },
  {
    id: "F002",
    severity: "P2",
    category: "可靠性",
    file: DIFF_FILE,
    line: 179,
    title: "返回值强转可能引入运行时异常风险",
    description: "返回值强转缺少校验。",
    evidence: [`${DIFF_FILE}:179 return (T) toObjectArray(parser, componentClass, array);`],
    rule: "REL-002",
    confidence: 0.8,
    tips: {
      review: "#### [问题描述]\n\n强转风险。\n\n#### [影响评估]\n\n可能抛异常。",
      suggestion: "#### [重构思路]\n\n增加类型校验。\n\n#### [修改示例]\n\n不适用：人工确认。",
      subcategory: "类型安全",
    },
  },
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

function runtime(trustMode: TrustTierMode): ReviewRuntime {
  const base = DEFAULT_REVIEW_RUNTIME;
  return {
    ...base,
    limits: {
      ...base.limits,
      loop: { ...base.limits.loop, maxRounds: 1, phase5Sweep: false, stageCompression: "off" },
      retry: { ...base.limits.retry, streamAttempts: 1 },
      priorityExperiment: "phase6-refute-ranked",
      findingSelection: {
        ...base.limits.findingSelection,
        enabled: true,
        mode: "enforce",
        dropReasonCodes: [],
        trustTier: {
          ...base.limits.findingSelection.trustTier,
          mode: trustMode,
        },
      },
    },
  };
}

interface AuditDoc {
  trustTier?: TrustTierAudit;
}

async function run(trustMode: TrustTierMode) {
  const runsRoot = mkdtempSync(path.join(tmpdir(), `review-pi-trust-${trustMode}-`));
  tempDirs.push(runsRoot);
  const hooks: Finding[][] = [];
  const result = await runReview({
    runtime: runtime(trustMode),
    caseId: `TRUST-${trustMode}`,
    repoPath: repoFixturePath("sample"),
    diff: goldenFixture("vul4j-1.diff"),
    issueDescription: "test",
    apiKey: "offline-test",
    fetch: fakeFetch(script()).fetch,
    runsRoot,
    rep: 1,
    ruleSkillLoader: async () => [],
    onShardFindings: async (_label, findings) => {
      hooks.push([...findings]);
    },
  });
  const auditDoc = JSON.parse(readFileSync(result.auditPath, "utf8")) as AuditDoc;
  const exports = JSON.parse(readFileSync(result.reviewsPath, "utf8")) as { findings: Finding[] };
  return { result, auditDoc, exports, hooks };
}

test("trust tier enforce：只从呈现层/MCP 隐藏 standard，reviews_all 保持全量", async () => {
  const { result, auditDoc, exports, hooks } = await run("enforce");
  // reviews_all / 返回值 findings 仍为全量
  expect(exports.findings).toHaveLength(2);
  expect(result.record.baseline.findings).toHaveLength(2);
  // 呈现层（reviews_eval / MCP hook / 上报缝）只剩 high
  expect(result.presentationFindings?.map((item) => item.id)).toEqual(["F001"]);
  expect(hooks).toHaveLength(1);
  expect(hooks[0]?.map((item) => item.id)).toEqual(["F001"]);
  const audit = auditDoc.trustTier;
  expect(audit).toMatchObject({ mode: "enforce", total: 2, high: 1, standard: 1, hidden: 1 });
  expect(audit?.items.find((item) => item.id === "F001")).toMatchObject({
    tier: "high",
    reasons: [],
    confidence: 0.8,
    salience: 0.8,
    verdict: "pass",
    reasonCode: "none",
    hidden: false,
  });
  expect(audit?.items.find((item) => item.id === "F002")).toMatchObject({
    tier: "standard",
    reasons: ["reason_code:generic_advice"],
    confidence: 0.8,
    salience: 0.4,
    verdict: "pass",
    reasonCode: "generic_advice",
    hidden: true,
  });
  // 证据接地结果只记录进审计
  expect(audit?.items.every((item) => item.evidence !== "not_checked")).toBe(true);
});

test("trust tier shadow：正式输出与呈现层不变，只写审计", async () => {
  const { result, auditDoc, exports, hooks } = await run("shadow");
  expect(exports.findings).toHaveLength(2);
  expect(result.record.baseline.findings).toHaveLength(2);
  expect(result.presentationFindings).toBeUndefined();
  expect(hooks[0]).toHaveLength(2);
  const audit = auditDoc.trustTier;
  expect(audit).toMatchObject({ mode: "shadow", total: 2, high: 1, standard: 1, hidden: 0 });
  expect(audit?.items.every((item) => item.hidden === false)).toBe(true);
});

test("trust tier off（缺省）：不写审计、不改变呈现层", async () => {
  const { result, auditDoc, hooks } = await run("off");
  expect(result.record.baseline.findings).toHaveLength(2);
  expect(result.presentationFindings).toBeUndefined();
  expect(hooks[0]).toHaveLength(2);
  expect(auditDoc.trustTier).toBeUndefined();
});
