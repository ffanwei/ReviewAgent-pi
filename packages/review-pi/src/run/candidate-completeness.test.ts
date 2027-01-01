import { describe, expect, test } from "vitest";

import type { FetchFunction } from "@earendil-works/pi-ai";
import type { RetryPolicy } from "../shared/llm-retry.js";
import type { Finding } from "../contracts/finding.js";
import type { CandidateCompletenessLimits } from "../shared/config-limits.js";
import { backfillCandidates, buildCoverageLedger } from "./coverage-ledger.js";
import { parseCandidateCompletenessReply, planCandidateCompleteness, runCandidateCompleteness } from "./candidate-completeness.js";

const LIMITS: CandidateCompletenessLimits = {
  enabled: true,
  maxRequests: 4,
  maxChars: 24_000,
  maxExistingCandidates: 8,
  maxExistingCandidateChars: 6_000,
  maxIssuesPerHunk: 3,
};

const DIFF = [
  "diff --git a/src/a.ts b/src/a.ts",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,2 +1,5 @@",
  " const a = 1;",
  "+if (a > 0) {",
  "+  console.log(a);",
  "+}",
  " ctx",
  "diff --git a/src/b.ts b/src/b.ts",
  "--- a/src/b.ts",
  "+++ b/src/b.ts",
  "@@ -1,1 +1,2 @@",
  " const a = 1;",
  "+const b = 2;",
  "diff --git a/src/c.ts b/src/c.ts",
  "--- a/src/c.ts",
  "+++ b/src/c.ts",
  "@@ -1,1 +1,2 @@",
  " const c = 1;",
  "+if (c > 0) console.log(c);",
].join("\n");

function finding(id: string, file: string, line: number): Finding {
  return {
    id,
    severity: "P1",
    category: "可靠性",
    file,
    line,
    title: `${id} 标题`,
    description: `${id} 描述`,
    evidence: ["if (a > 0) {"],
    rule: "CORRECTNESS-001",
    confidence: 0.8,
  };
}

const NO_WAIT: RetryPolicy = { maxAttempts: 1, baseDelayMs: 0, maxDelayMs: 0, maxRetryAfterMs: 0 };

function completion(content: string, usage?: { prompt_tokens: number; completion_tokens: number }): Response {
  return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content } }], ...(usage !== undefined ? { usage } : {}) }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function llm(fetch: FetchFunction) {
  return {
    baseUrl: "https://gw.example.com/v1",
    apiKey: "sk-rq27-sentinel",
    modelId: "deepseek-v4-flash",
    timeoutMs: 5_000,
    retry: NO_WAIT,
    fetch,
  };
}

function runnerCandidate(id: string, line: number, title = "独立边界缺陷") {
  return {
    ...rawCandidate(id, line),
    title,
    tips: {
      review: "#### [问题描述]\n\n独立问题\n\n#### [影响评估]\n\n独立影响",
      suggestion: "#### [重构思路]\n\n修复\n\n#### [修改示例]\n\n增加边界处理",
      subcategory: "逻辑错误",
    },
  };
}

function isVerifierCall(body: string): boolean {
  return body.includes("证伪");
}

function rawCandidate(id: string, line: number, file = "src/a.ts") {
  return {
    id,
    severity: "P1",
    category: "可靠性",
    file,
    line,
    title: `${id} 新缺陷`,
    description: "独立失败路径",
    evidence: ["console.log(a);"],
    rule: "CORRECTNESS-002",
    confidence: 0.8,
  };
}

function parserUnit() {
  const diff = DIFF.split("diff --git a/src/b.ts")[0]!;
  const findings = [finding("F-A", "src/a.ts", 2), finding("F-A2", "src/a.ts", 3)];
  const ledger = backfillCandidates(buildCoverageLedger(diff), findings, "main");
  const plan = planCandidateCompleteness({ diff, ledger, findings, limits: LIMITS });
  const unit = plan.units[0];
  if (unit === undefined) throw new Error("test planner produced no unit");
  return unit;
}

describe("parseCandidateCompletenessReply", () => {
  test("一个 hunk 可返回多个独立 issues，并保留根因差异与完整 comparedTo", () => {
    const unit = parserUnit();
    const result = parseCandidateCompletenessReply(JSON.stringify({
      kind: "additional-independent-issues",
      hunk: 1,
      issues: [
        { rootCauseDifference: "不同于 F-A/F-A2 的状态重置", comparedTo: ["F-A", "F-A2"], candidate: rawCandidate("CC-TMP1", 2) },
        { rootCauseDifference: "独立输入校验路径", comparedTo: ["F-A2", "F-A"], candidate: rawCandidate("CC-TMP2", 3) },
      ],
    }), unit);
    expect(result.ok).toBe(true);
    if (!result.ok || result.value.kind !== "additional-independent-issues") throw new Error("expected issues");
    expect(result.value.issues).toHaveLength(2);
    expect(result.value.issues[0]?.rootCauseDifference).toContain("状态重置");
    expect(result.value.invalid).toBe(0);
  });
  test("no-additional 与 needs-context 都必须完整比较 existing candidates", () => {
    const unit = parserUnit();
    const noAdditional = parseCandidateCompletenessReply(JSON.stringify({
      kind: "no-additional-issue", hunk: 1, reason: "逐项比较后无新增根因", comparedTo: ["F-A", "F-A2"],
    }), unit);
    expect(noAdditional.ok).toBe(true);
    const needsContext = parseCandidateCompletenessReply(JSON.stringify({
      kind: "needs-context", hunk: 1, need: "需确认调用方", comparedTo: ["F-A2", "F-A"],
    }), unit);
    expect(needsContext.ok).toBe(true);
    const missing = parseCandidateCompletenessReply(JSON.stringify({
      kind: "no-additional-issue", hunk: 1, reason: "漏比较", comparedTo: ["F-A"],
    }), unit);
    expect(missing.ok).toBe(false);
    const unknown = parseCandidateCompletenessReply(JSON.stringify({
      kind: "needs-context", hunk: 1, need: "x", comparedTo: ["F-A", "UNKNOWN"],
    }), unit);
    expect(unknown.ok).toBe(false);
  });

  test("部分非法 issue 可隔离；全部非法、超 maxIssues 或重复 id 则失败", () => {
    const unit = parserUnit();
    const partial = parseCandidateCompletenessReply(JSON.stringify({
      kind: "additional-independent-issues",
      hunk: 1,
      issues: [
        { rootCauseDifference: "独立", comparedTo: ["F-A", "F-A2"], candidate: rawCandidate("CC-OK", 2) },
        { rootCauseDifference: "错误文件", comparedTo: ["F-A", "F-A2"], candidate: rawCandidate("CC-BAD", 2, "src/other.ts") },
      ],
    }), unit);
    expect(partial.ok).toBe(true);
    if (partial.ok && partial.value.kind === "additional-independent-issues") {
      expect(partial.value.issues).toHaveLength(1);
      expect(partial.value.invalid).toBe(1);
    } else {
      throw new Error("expected partial issues");
    }

    const duplicate = parseCandidateCompletenessReply(JSON.stringify({
      kind: "additional-independent-issues", hunk: 1, issues: [
        { rootCauseDifference: "a", comparedTo: ["F-A", "F-A2"], candidate: rawCandidate("CC-SAME", 2) },
        { rootCauseDifference: "b", comparedTo: ["F-A", "F-A2"], candidate: rawCandidate("cc-same", 3) },
      ],
    }), unit);
    expect(duplicate.ok).toBe(false);

    const tooMany = parseCandidateCompletenessReply(JSON.stringify({
      kind: "additional-independent-issues", hunk: 1, issues: Array.from({ length: 4 }, (_, index) => ({
        rootCauseDifference: `独立${String(index)}`, comparedTo: ["F-A", "F-A2"], candidate: rawCandidate(`CC-${String(index)}`, 2),
      })),
    }), unit);
    expect(tooMany.ok).toBe(false);
  });

  test("candidate.id 重复键折叠不会被静默接受", () => {
    const unit = parserUnit();
    const raw = `{"kind":"additional-independent-issues","hunk":1,"issues":[{"rootCauseDifference":"独立","comparedTo":["F-A","F-A2"],"candidate":{"id":"CC-ONE","id":"CC-TWO","file":"src/a.ts","line":2}}]}`;
    const result = parseCandidateCompletenessReply(raw, unit);
    expect(result.ok).toBe(false);
  });
});

describe("planCandidateCompleteness", () => {
  test("只规划有 main candidate 且命中固定风险规则的 hunk", () => {
    const base = buildCoverageLedger(DIFF);
    const ledger = backfillCandidates(
      backfillCandidates(base, [finding("F-A", "src/a.ts", 2)], "main"),
      [finding("F-B", "src/b.ts", 2)],
      "main",
    );
    const plan = planCandidateCompleteness({
      diff: DIFF,
      ledger,
      findings: [finding("F-A", "src/a.ts", 2), finding("F-B", "src/b.ts", 2)],
      limits: LIMITS,
    });

    expect(plan.candidateHunks).toBe(2);
    expect(plan.eligibleHunks).toBe(1);
    expect(plan.units.map((unit) => `${unit.file}#${String(unit.hunk.index)}`)).toEqual(["src/a.ts#1"]);
    expect(plan.units[0]?.riskReasons).toEqual(["branching"]);
    expect(plan.units[0]?.existingCandidates.map((candidate) => candidate.id)).toEqual(["F-A"]);
  });

  test("每类输入预算都有显式 skip，不静默省略已有 candidates", () => {
    const findings = [finding("F-A", "src/a.ts", 2), finding("F-A2", "src/a.ts", 3)];
    const ledger = backfillCandidates(buildCoverageLedger(DIFF.split("diff --git a/src/b.ts")[0]!), findings, "main");

    const countCap = planCandidateCompleteness({
      diff: DIFF,
      ledger,
      findings,
      limits: { ...LIMITS, maxExistingCandidates: 1 },
    });
    expect(countCap.units).toEqual([]);
    expect(countCap.skipped.map((item) => item.reason)).toEqual(["existing-candidates-cap"]);

    const charsCap = planCandidateCompleteness({
      diff: DIFF,
      ledger,
      findings,
      limits: { ...LIMITS, maxExistingCandidateChars: 10 },
    });
    expect(charsCap.skipped.map((item) => item.reason)).toEqual(["existing-chars-cap"]);

    const inputCap = planCandidateCompleteness({
      diff: DIFF,
      ledger,
      findings,
      limits: { ...LIMITS, maxChars: 100 },
    });
    expect(inputCap.skipped.map((item) => item.reason)).toEqual(["input-cap"]);
  });

  test("maxRequests 是每规划调用的初始 hunk 请求上限，超出记 budget", () => {
    const findings = [finding("F-A", "src/a.ts", 2)];
    const ledger = backfillCandidates(buildCoverageLedger(DIFF), findings, "main");
    const plan = planCandidateCompleteness({
      diff: DIFF,
      ledger,
      findings,
      limits: { ...LIMITS, maxRequests: 0 },
    });
    expect(plan.units).toEqual([]);
    expect(plan.skipped).toHaveLength(1);
    expect(plan.skipped[0]?.reason).toBe("budget");
  });

  test("repair finding 不参与首轮 existing candidates；main+repair 同 hunk 只投影 main", () => {
    const main = finding("F-MAIN", "src/a.ts", 2);
    const repair = finding("CR001", "src/a.ts", 3);
    const base = backfillCandidates(buildCoverageLedger(DIFF), [main], "main");
    const ledger = backfillCandidates(base, [repair], "repair");
    const plan = planCandidateCompleteness({ diff: DIFF, ledger, findings: [main], limits: LIMITS });

    expect(plan.units).toHaveLength(1);
    expect(plan.units[0]?.existingCandidates.map((candidate) => candidate.id)).toEqual(["F-MAIN"]);
    expect(plan.units[0]?.userPrompt).not.toContain("CR001");
    expect(plan.units[0]?.userPrompt).toContain("F-MAIN 描述");
    expect(plan.units[0]?.userPrompt).toContain("if (a > 0) {");
  });

  test("diff block 与 ledger 路径按 coverage repair 同口径忽略大小写", () => {
    const diff = DIFF.replaceAll("src/a.ts", "src/Mod/A.ts");
    const main = finding("F-CASE", "src/Mod/A.ts", 2);
    const ledger = backfillCandidates(buildCoverageLedger(diff), [main], "main");
    const plan = planCandidateCompleteness({ diff, ledger, findings: [main], limits: LIMITS });
    expect(plan.candidateHunks).toBe(1);
    expect(plan.units.map((unit) => unit.file)).toEqual(["src/Mod/A.ts"]);
  });

  test("disabled 时不产生规划单元", () => {
    const main = finding("F-A", "src/a.ts", 2);
    const ledger = backfillCandidates(buildCoverageLedger(DIFF), [main], "main");
    const plan = planCandidateCompleteness({
      diff: DIFF,
      ledger,
      findings: [main],
      limits: { ...LIMITS, enabled: false },
    });
    expect(plan).toEqual({ units: [], skipped: [], candidateHunks: 0, eligibleHunks: 0 });
  });

  test("固定风险类型按 API/state、branch、large-change 确定性排序", () => {
    const files = [
      { file: "src/large.ts", added: Array.from({ length: 20 }, (_, index) => `const v${String(index)} = ${String(index)};`) },
      { file: "src/branch.ts", added: ["if (ready) run();"] },
      { file: "src/api.ts", added: ["const result = fetch(url);"] },
      { file: "src/state.ts", added: ["store.update(value);"] },
      { file: "src/plain.ts", added: ["const unchanged = 1;"] },
    ];
    const diff = files.map(({ file, added }) => [
      `diff --git a/${file} b/${file}`,
      `--- a/${file}`,
      `+++ b/${file}`,
      `@@ -1,1 +1,${String(added.length + 1)} @@`,
      " context",
      ...added.map((line) => `+${line}`),
    ].join("\n")).join("\n");
    const findings = files.map(({ file }, index) => finding(`F-${String(index)}`, file, 2));
    const ledger = backfillCandidates(buildCoverageLedger(diff), findings, "main");

    const plan = planCandidateCompleteness({ diff, ledger, findings, limits: LIMITS });
    expect(plan.units.map((unit) => [unit.file, unit.riskReasons, unit.riskScore])).toEqual([
      ["src/api.ts", ["api-boundary"], 4],
      ["src/state.ts", ["state-mutation"], 4],
      ["src/branch.ts", ["branching"], 2],
      ["src/large.ts", ["large-change"], 1],
    ]);
    expect(plan.units[3]?.changedLines).toBe(20);
    expect(plan.eligibleHunks).toBe(4);
  });

});

describe("runCandidateCompleteness fake-fetch", () => {
  test("多 issue 经原 verifier 后接受，保留 CC 血缘且原 candidate hunk 计数不变", async () => {
    const diff = DIFF.split("diff --git a/src/b.ts")[0]!;
    const main = finding("F-A", "src/a.ts", 2);
    const ledger = backfillCandidates(buildCoverageLedger(diff), [main], "main");
    const bodies: string[] = [];
    const fetch: FetchFunction = async (_url, init) => {
      const body = String(init?.body ?? "");
      bodies.push(body);
      if (isVerifierCall(body)) {
        return completion(JSON.stringify({ verdicts: [
          { id: "CC001", pass: true, reason: "独立成立" },
          { id: "CC002", pass: true, reason: "独立成立" },
        ] }));
      }
      return completion(JSON.stringify({
        kind: "additional-independent-issues",
        hunk: 1,
        issues: [
          { rootCauseDifference: "独立空值路径", comparedTo: ["F-A"], candidate: runnerCandidate("TMP1", 2, "空值缺陷") },
          { rootCauseDifference: "独立错误传播", comparedTo: ["F-A"], candidate: { ...runnerCandidate("TMP2", 3, "错误传播缺陷"), rule: "ERROR-PROPAGATION-002" } },
        ],
      }));
    };
    const result = await runCandidateCompleteness({
      diff,
      ledger,
      mainFindings: [main],
      limits: LIMITS,
      llm: llm(fetch),
    });

    expect(result.findings.map((finding) => finding.id)).toEqual(["CC001", "CC002"]);
    expect(result.audit).toMatchObject({ candidates: 2, acceptedFindings: 2, requests: 1 });
    expect(result.audit.verification).toMatchObject({ accepted: 2, rejected: 0 });
    expect(result.audit.candidatesAudit.map((candidate) => candidate.comparedTo)).toEqual([["F-A"], ["F-A"]]);
    const hunk = result.ledger.files[0]?.hunks[0];
    expect(hunk?.findingIds).toEqual(["F-A", "CC001", "CC002"]);
    expect(hunk?.sources).toEqual(["main", "candidate-completeness"]);
    expect(result.ledger.counts.candidate).toBe(1);
    expect(bodies.filter(isVerifierCall)).toHaveLength(1);
    // 同 hunk 多 issue 共享一次 verifier；合法 tips 不触发额外修复请求。
    expect(bodies).toHaveLength(2);
  });

  test("验证前去重：重复项不进 verifier，rootCauseDifference 不能绕过保守 root gate", async () => {
    const diff = DIFF.split("diff --git a/src/b.ts")[0]!;
    const main = finding("F-A", "src/a.ts", 2);
    const ledger = backfillCandidates(buildCoverageLedger(diff), [main], "main");
    const bodies: string[] = [];
    const fetch: FetchFunction = async (_url, init) => {
      const body = String(init?.body ?? "");
      bodies.push(body);
      return completion(JSON.stringify({
        kind: "additional-independent-issues", hunk: 1, issues: [{
          rootCauseDifference: "模型声称这是独立问题",
          comparedTo: ["F-A"],
          candidate: { ...runnerCandidate("TMP", 2, "完全不同标题"), rule: main.rule },
        }],
      }));
    };
    const result = await runCandidateCompleteness({ diff, ledger, mainFindings: [main], limits: LIMITS, llm: llm(fetch) });
    expect(result.findings).toEqual([]);
    expect(result.audit.duplicateCandidates).toBe(1);
    expect(result.audit.candidatesAudit[0]?.disposition).toBe("duplicate");
    expect(result.audit.hunks[0]?.outcome).toBe("all-duplicates");
    expect(result.audit.verification).toBeUndefined();
    expect(bodies).toHaveLength(1);
    expect(result.ledger).toEqual(ledger);
  });

  test("repair 只在最终防撞集合中：不进 existing prompt，但可挡掉 CC 重复", async () => {
    const diff = DIFF.split("diff --git a/src/b.ts")[0]!;
    const main = finding("F-A", "src/a.ts", 2);
    const repair = finding("CR001", "src/a.ts", 3);
    const ledger = backfillCandidates(backfillCandidates(buildCoverageLedger(diff), [main], "main"), [repair], "repair");
    const bodies: string[] = [];
    const fetch: FetchFunction = async (_url, init) => {
      const body = String(init?.body ?? "");
      bodies.push(body);
      return completion(JSON.stringify({
        kind: "additional-independent-issues", hunk: 1, issues: [{
          rootCauseDifference: "重复 repair", comparedTo: ["F-A"],
          candidate: { ...runnerCandidate("TMP", 3, repair.title), rule: repair.rule },
        }],
      }));
    };
    const result = await runCandidateCompleteness({
      diff, ledger, mainFindings: [main], dedupFindings: [main, repair], limits: LIMITS, llm: llm(fetch),
    });
    expect(result.findings).toEqual([]);
    expect(result.audit.duplicateCandidates).toBe(1);
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).not.toContain("CR001 描述");
  });

  test("verifier reject 与生成解析失败都不改原 candidate hunk", async () => {
    const diff = DIFF.split("diff --git a/src/b.ts")[0]!;
    const main = finding("F-A", "src/a.ts", 2);
    const ledger = backfillCandidates(buildCoverageLedger(diff), [main], "main");
    const rejectFetch: FetchFunction = async (_url, init) => {
      const body = String(init?.body ?? "");
      if (isVerifierCall(body)) return completion(JSON.stringify({ verdicts: [{ id: "CC001", pass: false, reason: "路径不成立" }] }));
      return completion(JSON.stringify({
        kind: "additional-independent-issues", hunk: 1,
        issues: [{ rootCauseDifference: "独立", comparedTo: ["F-A"], candidate: runnerCandidate("TMP", 2) }],
      }));
    };
    const rejected = await runCandidateCompleteness({ diff, ledger, mainFindings: [main], limits: LIMITS, llm: llm(rejectFetch) });
    expect(rejected.findings).toEqual([]);
    expect(rejected.audit.candidatesAudit[0]).toMatchObject({ disposition: "verification-rejected", verdictPass: false });
    expect(rejected.audit.verification).toMatchObject({ accepted: 0, rejected: 1 });
    expect(rejected.ledger).toEqual(ledger);

    const invalidFetch: FetchFunction = async () => completion("not-json");
    const invalid = await runCandidateCompleteness({ diff, ledger, mainFindings: [main], limits: LIMITS, llm: llm(invalidFetch) });
    expect(invalid.findings).toEqual([]);
    expect(invalid.audit).toMatchObject({ failedRequests: 1, invalidReceipts: 1 });
    expect(invalid.audit.hunks[0]?.outcome).toBe("request-failed");
    expect(invalid.ledger).toEqual(ledger);
  });

  test("no-additional 与 needs-context 只留审计，不发 verifier、不改 ledger", async () => {
    const diff = DIFF.split("diff --git a/src/b.ts")[0]!;
    const main = finding("F-A", "src/a.ts", 2);
    for (const scenario of [
      { kind: "no-additional-issue", field: "reason", outcome: "no-additional-issue" },
      { kind: "needs-context", field: "need", outcome: "needs-context" },
    ] as const) {
      const ledger = backfillCandidates(buildCoverageLedger(diff), [main], "main");
      const fetch: FetchFunction = async () => completion(JSON.stringify({
        kind: scenario.kind, hunk: 1, [scenario.field]: "完整比较后的结论", comparedTo: ["F-A"],
      }));
      const result = await runCandidateCompleteness({ diff, ledger, mainFindings: [main], limits: LIMITS, llm: llm(fetch) });
      expect(result.findings).toEqual([]);
      expect(result.audit.hunks[0]?.outcome).toBe(scenario.outcome);
      expect(result.audit.verification).toBeUndefined();
      expect(result.ledger).toEqual(ledger);
    }
  });

  test("verifier transport 失败沿用 fail-open，分片 CC id 与 unverified 审计稳定", async () => {
    const diff = DIFF.split("diff --git a/src/b.ts")[0]!;
    const main = finding("F-A", "src/a.ts", 2);
    const ledger = backfillCandidates(buildCoverageLedger(diff), [main], "main");
    const fetch: FetchFunction = async (_url, init) => {
      const body = String(init?.body ?? "");
      if (isVerifierCall(body)) return new Response("gateway down", { status: 500 });
      return completion(JSON.stringify({
        kind: "additional-independent-issues", hunk: 1,
        issues: [{ rootCauseDifference: "独立", comparedTo: ["F-A"], candidate: runnerCandidate("TMP", 2) }],
      }));
    };
    const result = await runCandidateCompleteness({ diff, ledger, mainFindings: [main], limits: LIMITS, llm: llm(fetch), shard: 2 });
    expect(result.findings.map((finding) => finding.id)).toEqual(["CC-S02-001"]);
    expect(result.audit.verification).toMatchObject({ failedRequests: 1, unverified: 1 });
    expect(result.audit.candidatesAudit[0]).toMatchObject({ disposition: "accepted", verdictPass: true });
    expect(result.ledger.files[0]?.hunks[0]?.findingIds).toEqual(["F-A", "CC-S02-001"]);
  });

  test("generation 与 verifier usage 分别留分项并汇总到 CC 总用量", async () => {
    const diff = DIFF.split("diff --git a/src/b.ts")[0]!;
    const main = finding("F-A", "src/a.ts", 2);
    const ledger = backfillCandidates(buildCoverageLedger(diff), [main], "main");
    const fetch: FetchFunction = async (_url, init) => {
      const body = String(init?.body ?? "");
      if (isVerifierCall(body)) {
        return completion(JSON.stringify({ verdicts: [{ id: "CC001", pass: true, reason: "成立" }] }), { prompt_tokens: 20, completion_tokens: 3 });
      }
      return completion(JSON.stringify({
        kind: "additional-independent-issues", hunk: 1,
        issues: [{ rootCauseDifference: "独立", comparedTo: ["F-A"], candidate: runnerCandidate("TMP", 2) }],
      }), { prompt_tokens: 10, completion_tokens: 2 });
    };
    const result = await runCandidateCompleteness({ diff, ledger, mainFindings: [main], limits: LIMITS, llm: llm(fetch) });
    expect(result.audit.verification?.usage).toEqual({ inputTokens: 20, outputTokens: 3, cacheReadTokens: 0 });
    expect(result.audit.usage).toEqual({ inputTokens: 30, outputTokens: 5, cacheReadTokens: 0 });
    expect(result.usage).toEqual(result.audit.usage);
  });

  test("disabled 零请求；生成 transport 失败只记 failed，不改 ledger", async () => {
    const diff = DIFF.split("diff --git a/src/b.ts")[0]!;
    const main = finding("F-A", "src/a.ts", 2);
    const ledger = backfillCandidates(buildCoverageLedger(diff), [main], "main");
    const forbidden: FetchFunction = async () => { throw new Error("disabled runner must not fetch"); };
    const disabled = await runCandidateCompleteness({
      diff, ledger, mainFindings: [main], limits: { ...LIMITS, enabled: false }, llm: llm(forbidden),
    });
    expect(disabled.findings).toEqual([]);
    expect(disabled.audit).toMatchObject({ enabled: false, requests: 0, candidates: 0 });
    expect(disabled.ledger).toEqual(ledger);

    const down: FetchFunction = async () => new Response("gateway down", { status: 500 });
    const failed = await runCandidateCompleteness({ diff, ledger, mainFindings: [main], limits: LIMITS, llm: llm(down) });
    expect(failed.findings).toEqual([]);
    expect(failed.audit).toMatchObject({ failedRequests: 1, invalidReceipts: 0, requests: 1 });
    expect(failed.audit.hunks[0]?.outcome).toBe("request-failed");
    expect(failed.ledger).toEqual(ledger);
  });
});
