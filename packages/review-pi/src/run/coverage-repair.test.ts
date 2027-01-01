import { describe, expect, test } from "vitest";
import type { FetchFunction } from "@earendil-works/pi-ai";

import type { CoverageRepairLimits } from "../shared/config-limits.js";
import type { RetryPolicy } from "../shared/llm-retry.js";
import { buildCoverageLedger } from "./coverage-ledger.js";
import {
  extractDiffHunks,
  parseCoverageRepairReply,
  planCoverageRepairUnits,
  repairCoverageGaps,
} from "./coverage-repair.js";
import { parseVerifierReply } from "./coverage-repair-verify.js";

const NO_WAIT: RetryPolicy = {
  maxAttempts: 1,
  baseDelayMs: 0,
  maxDelayMs: 0,
  maxRetryAfterMs: 0,
};

const LIMITS: CoverageRepairLimits = {
  enabled: true,
  maxRequests: 1,
  maxChars: 24_000,
  maxHunksPerRequest: 6,
  verifyWithTools: false,
};

const DIFF = [
  "diff --git a/src/a.ts b/src/a.ts",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,2 +1,3 @@",
  " const a = 1;",
  "+const b = 2;",
  " ctx",
  "@@ -10,2 +11,2 @@",
  "-old",
  "+new",
  " ctx",
  "diff --git a/src/b.ts b/src/b.ts",
  "--- a/src/b.ts",
  "+++ b/src/b.ts",
  "@@ -1,1 +1,1 @@",
  "-x",
  "+y",
].join("\n");

/** 单文件版本：执行器测试只关心一个补漏请求 */
const DIFF_A = DIFF.split("diff --git a/src/b.ts")[0]!.trimEnd();

/** 文档 + 源码：验证预算优先给代码文件（v2） */
const DIFF_CODE_AND_DOC = [
  "diff --git a/docs/readme.md b/docs/readme.md",
  "--- a/docs/readme.md",
  "+++ b/docs/readme.md",
  "@@ -1,1 +1,1 @@",
  "-old",
  "+new",
  "diff --git a/src/a.ts b/src/a.ts",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,2 +1,3 @@",
  " const a = 1;",
  "+const b = 2;",
  " ctx",
].join("\n");

function completion(content: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content } }] }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

/** 生成请求与验证请求共用 completeOneShot；用 system prompt 区分 */
function isVerifierCall(body: string): boolean {
  try {
    const parsed = JSON.parse(body) as { messages?: { content?: string }[] };
    return (parsed.messages?.[0]?.content ?? "").includes("证伪");
  } catch {
    return false;
  }
}

function llm(fetch: FetchFunction) {
  return {
    baseUrl: "https://gw.example.com/v1",
    apiKey: "sk-coverage-sentinel",
    modelId: "deepseek-v4-flash",
    timeoutMs: 5_000,
    retry: NO_WAIT,
    fetch,
  };
}

function candidate(line: number, title = "空指针风险"): Record<string, unknown> {
  return {
    id: "CR001",
    severity: "P1",
    category: "可靠性",
    file: "src/a.ts",
    line,
    title,
    description: "新增行可能解引用空值",
    evidence: ["+const b = 2;"],
    rule: "NULL_SAFETY",
    confidence: 0.8,
  };
}

describe("extractDiffHunks / planCoverageRepairUnits", () => {
  test("hunk 正文与文件内序号和账本对齐", () => {
    const hunks = extractDiffHunks(DIFF);
    expect(hunks.get("src/a.ts")?.map((hunk) => hunk.index)).toEqual([1, 2]);
    expect(hunks.get("src/a.ts")?.[0]?.text).toContain("+const b = 2;");
    expect(hunks.get("src/a.ts")?.[1]?.new).toEqual({ start: 11, count: 2 });
    expect(hunks.get("src/b.ts")?.[0]?.index).toBe(1);
  });

  test("按 maxHunksPerRequest / maxChars 装箱；wholeFile 与 partial 正确", () => {
    const ledger = buildCoverageLedger(DIFF);
    const plan = planCoverageRepairUnits({
      diff: DIFF,
      ledger,
      limits: { ...LIMITS, maxRequests: 10, maxHunksPerRequest: 1 },
    });
    expect(plan.units.map((unit) => [unit.file, unit.hunks.map((hunk) => hunk.index)])).toEqual([
      ["src/a.ts", [1]],
      ["src/a.ts", [2]],
      ["src/b.ts", [1]],
    ]);
    expect(plan.units.every((unit) => unit.wholeFile)).toBe(true);
    expect(plan.skipped).toEqual([]);
  });

  test("超过 maxRequests 的缺口进 skipped（后续按 budget 收口）", () => {
    const ledger = buildCoverageLedger(DIFF);
    const plan = planCoverageRepairUnits({
      diff: DIFF,
      ledger,
      limits: { ...LIMITS, maxRequests: 1, maxHunksPerRequest: 1 },
    });
    expect(plan.units).toHaveLength(1);
    expect(plan.skipped.map((target) => `${target.file}#${String(target.hunkIndex)}`)).toEqual([
      "src/a.ts#2",
      "src/b.ts#1",
    ]);
  });

  test("已有候选的文件只带未覆盖 hunk（partial）", () => {
    const ledger = buildCoverageLedger(DIFF);
    // 手工把 hunk 1 标成 candidate，避免依赖 finding 行号匹配
    const withCandidate = {
      ...ledger,
      files: ledger.files.map((file) =>
        file.file === "src/a.ts"
          ? {
              ...file,
              hunks: file.hunks.map((hunk, index) =>
                index === 0
                  ? { ...hunk, status: "candidate" as const, findingIds: ["F001"] }
                  : hunk,
              ),
            }
          : file,
      ),
    };
    const plan = planCoverageRepairUnits({
      diff: DIFF,
      ledger: withCandidate,
      limits: { ...LIMITS, maxRequests: 10 },
    });
    const aUnits = plan.units.filter((unit) => unit.file === "src/a.ts");
    expect(aUnits).toHaveLength(1);
    expect(aUnits[0]?.wholeFile).toBe(false);
    expect(aUnits[0]?.hunks.map((hunk) => hunk.index)).toEqual([2]);
  });

  test("预算优先给整文件空缺口（wholeFile）", () => {
    const ledger = buildCoverageLedger(DIFF);
    const withCandidate = {
      ...ledger,
      files: ledger.files.map((file) =>
        file.file === "src/a.ts"
          ? {
              ...file,
              hunks: file.hunks.map((hunk, index) =>
                index === 0
                  ? { ...hunk, status: "candidate" as const, findingIds: ["F001"] }
                  : hunk,
              ),
            }
          : file,
      ),
    };
    const plan = planCoverageRepairUnits({
      diff: DIFF,
      ledger: withCandidate,
      limits: { ...LIMITS, maxRequests: 1 },
    });
    expect(plan.units).toHaveLength(1);
    expect(plan.units[0]?.file).toBe("src/b.ts");
    expect(plan.units[0]?.wholeFile).toBe(true);
  });

  test("PriorityFiles 覆盖源码优先级：缺失/skipped 文件先补", () => {
    const ledger = buildCoverageLedger(DIFF_CODE_AND_DOC);
    const plan = planCoverageRepairUnits({
      diff: DIFF_CODE_AND_DOC,
      ledger,
      limits: { ...LIMITS, maxRequests: 1 },
      priorityFiles: ["docs/readme.md"],
    });
    expect(plan.units).toHaveLength(1);
    expect(plan.units[0]?.file).toBe("docs/readme.md");
    expect(plan.skipped.map((target) => target.file)).toEqual(["src/a.ts"]);
  });

  test("同类缺口优先给源码，文档/资源后置（v2）", () => {
    const ledger = buildCoverageLedger(DIFF_CODE_AND_DOC);
    const plan = planCoverageRepairUnits({
      diff: DIFF_CODE_AND_DOC,
      ledger,
      limits: { ...LIMITS, maxRequests: 1 },
    });
    expect(plan.units).toHaveLength(1);
    expect(plan.units[0]?.file).toBe("src/a.ts");
    expect(plan.skipped.map((target) => target.file)).toEqual(["docs/readme.md"]);
  });
});

describe("parseCoverageRepairReply", () => {
  test("解析 no-issue / candidate；candidate 不要求 hunk，未知 hunk 与越界候选计 invalid", () => {
    const ledger = buildCoverageLedger(DIFF);
    const plan = planCoverageRepairUnits({
      diff: DIFF,
      ledger,
      limits: { ...LIMITS, maxRequests: 10 },
    });
    const unit = plan.units.find((entry) => entry.file === "src/a.ts");
    expect(unit).toBeDefined();
    const parsed = parseCoverageRepairReply(
      JSON.stringify({
        receipts: [
          { kind: "no-issue", hunk: 1, reason: "仅新增常量", evidence: ["+const b = 2;"] },
          // 线上模型按提示词示例输出 candidate，不带 hunk；应按 line 落点归属。
          { kind: "candidate", candidate: candidate(11) },
          { kind: "no-issue", hunk: 99, reason: "不在本次单元" },
          { kind: "candidate", hunk: 2, candidate: candidate(99) },
          { kind: "no-issue", hunk: 1, reason: " " },
          // v2：no-issue 只给 reason、不给 evidence 不再算有效回执。
          { kind: "no-issue", hunk: 2, reason: "没有发现问题" },
        ],
      }),
      unit!,
    );
    expect(parsed.noIssue).toHaveLength(1);
    expect(parsed.noIssue[0]?.hunkIndex).toBe(1);
    expect(parsed.candidates).toHaveLength(1);
    expect(parsed.coveredHunks).toHaveLength(2);
    expect(parsed.invalid).toBe(4);
  });

  test("同一 hunk 的重复有效回执 → 仅首条生效，后续计 invalid", () => {
    const ledger = buildCoverageLedger(DIFF);
    const plan = planCoverageRepairUnits({ diff: DIFF, ledger, limits: LIMITS });
    const unit = plan.units[0];
    expect(unit).toBeDefined();
    const parsed = parseCoverageRepairReply(
      JSON.stringify({
        receipts: [
          { kind: "no-issue", hunk: 1, reason: "仅新增常量", evidence: ["+const b = 2;"] },
          { kind: "no-issue", hunk: 1, reason: "重复回执", evidence: ["+const b = 2;"] },
        ],
      }),
      unit!,
    );
    expect(parsed.noIssue).toHaveLength(1);
    expect(parsed.invalid).toBe(1);
    expect(parsed.coveredHunks).toHaveLength(1);
  });

  test("非 JSON / 缺 receipts → invalid=1", () => {
    const ledger = buildCoverageLedger(DIFF);
    const plan = planCoverageRepairUnits({ diff: DIFF, ledger, limits: LIMITS });
    const unit = plan.units[0];
    expect(unit).toBeDefined();
    expect(parseCoverageRepairReply("not json", unit!).invalid).toBe(1);
    expect(parseCoverageRepairReply('{"items":[]}', unit!).invalid).toBe(1);
  });

  test("receipts 内重复 kind 键折叠 → 整批 invalid=1，不静默接受少掉的回执", () => {
    const ledger = buildCoverageLedger(DIFF);
    const plan = planCoverageRepairUnits({ diff: DIFF, ledger, limits: LIMITS });
    const unit = plan.units[0];
    expect(unit).toBeDefined();
    const collapsed =
      '{"receipts":[{"kind":"no-issue","hunk":1,"reason":"a","evidence":["x"],' +
      '"kind":"no-issue","hunk":2,"reason":"b","evidence":["y"]}]}';
    const parsed = parseCoverageRepairReply(collapsed, unit!);
    expect(parsed.noIssue).toHaveLength(0);
    expect(parsed.candidates).toHaveLength(0);
    expect(parsed.invalid).toBe(1);
  });
});

describe("repairCoverageGaps", () => {
  test("parseVerifierReply 重复键折叠 → null（整批交给有界重发）", () => {
    expect(
      parseVerifierReply(
        '{"verdicts":[{"id":"CR001","pass":true,"id":"CR002","pass":false}]}',
      ),
    ).toBeNull();
  });
  test("no-issue + candidate 回填账本；候选走独立验证与候选门；审计计数", async () => {
    const ledger = buildCoverageLedger(DIFF_A);
    const bodies: string[] = [];
    const fetch: FetchFunction = async (_url, init) => {
      const body = String(init?.body ?? "");
      bodies.push(body);
      if (isVerifierCall(body)) {
        return completion(
          JSON.stringify({ verdicts: [{ id: "CR001", pass: true, reason: "证据成立" }] }),
        );
      }
      return completion(
        JSON.stringify({
          receipts: [
            { kind: "no-issue", hunk: 1, reason: "仅新增常量，无副作用", evidence: ["+const b = 2;"] },
            { kind: "candidate", hunk: 2, candidate: candidate(11) },
          ],
        }),
      );
    };

    const result = await repairCoverageGaps({
      diff: DIFF_A,
      ledger,
      findings: [],
      limits: { ...LIMITS, maxRequests: 10 },
      llm: llm(fetch),
    });

    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]?.file).toBe("src/a.ts");
    const a = result.ledger.files.find((file) => file.file === "src/a.ts");
    expect(a?.hunks[0]?.status).toBe("no-issue");
    expect(a?.hunks[0]?.reason).toBe("仅新增常量，无副作用");
    expect(a?.hunks[1]?.status).toBe("candidate");
    expect(a?.hunks[1]?.sources).toEqual(["repair"]);
    expect(result.audit).toMatchObject({
      enabled: true,
      requests: 1,
      failedRequests: 0,
      hunksSent: 2,
      hunksCovered: 2,
      noIssue: 1,
      acceptedFindings: 1,
      verification: { requests: 1, failedRequests: 0, accepted: 1, rejected: 0, unverified: 0 },
    });
    expect(bodies).toHaveLength(2);
    const body = JSON.parse(bodies[0] ?? "{}") as {
      response_format?: { type?: string };
      messages?: { content?: string }[];
    };
    expect(body.response_format).toEqual({ type: "json_object" });
    expect(body.messages?.[0]?.content ?? "").not.toContain("sk-coverage-sentinel");
    expect(body.messages?.[1]?.content ?? "").toContain("### Hunk 1");
    const verifier = JSON.parse(bodies[1] ?? "{}") as {
      response_format?: { type?: string; json_schema?: { name?: string } };
      messages?: { content?: string }[];
    };
    expect(verifier.response_format?.type).toBe("json_schema");
    expect(verifier.response_format?.json_schema?.name).toBe("coverage_repair_verdicts");
    expect(verifier.messages?.[0]?.content ?? "").toContain("证伪");
  });

  test("通用建议类抑制：P3 可读性候选进全量真源，但不进呈现层", async () => {
    const ledger = buildCoverageLedger(DIFF_A);
    const fetch: FetchFunction = async (_url, init) => {
      const body = String(init?.body ?? "");
      if (isVerifierCall(body)) {
        return completion(
          JSON.stringify({ verdicts: [{ id: "CR001", pass: true, reason: "证据成立" }] }),
        );
      }
      return completion(
        JSON.stringify({
          receipts: [
            { kind: "no-issue", hunk: 1, reason: "仅新增常量", evidence: ["+const b = 2;"] },
            {
              kind: "candidate",
              hunk: 2,
              candidate: { ...candidate(11), severity: "P3", category: "可读性" },
            },
          ],
        }),
      );
    };
    const result = await repairCoverageGaps({
      diff: DIFF_A,
      ledger,
      findings: [],
      limits: { ...LIMITS, maxRequests: 10 },
      // 缺省已不抑制（ADR-0140 修订 2026-12-26）；这里显式配置规则，测抑制机制本身。
      genericReview: { suppress: { rules: [{ severities: ["P3"], categories: ["可读性"] }] } },
      llm: llm(fetch),
    });
    expect(result.findings).toHaveLength(1);
    expect(result.presentationFindings).toHaveLength(0);
    expect(result.suppressedFindingKeys).toHaveLength(1);
    expect(result.audit.acceptedFindings).toBe(1);
    expect(result.genericReview).toMatchObject({
      dropped: 1,
      bySeverity: { P3: 1 },
      byCategory: { 可读性: 1 },
    });
    const a = result.ledger.files.find((file) => file.file === "src/a.ts");
    expect(a?.hunks[1]?.status).toBe("candidate");
  });

  test("独立验证拒绝的候选不进 findings；hunk 保持未覆盖", async () => {
    const ledger = buildCoverageLedger(DIFF_A);
    const fetch: FetchFunction = async (_url, init) => {
      const body = String(init?.body ?? "");
      if (isVerifierCall(body)) {
        return completion(
          JSON.stringify({ verdicts: [{ id: "CR001", pass: false, reason: "证据不在 hunk" }] }),
        );
      }
      return completion(
        JSON.stringify({
          receipts: [
            { kind: "no-issue", hunk: 1, reason: "仅新增常量", evidence: ["+const b = 2;"] },
            { kind: "candidate", candidate: candidate(11) },
          ],
        }),
      );
    };
    const result = await repairCoverageGaps({
      diff: DIFF_A,
      ledger,
      findings: [],
      limits: { ...LIMITS, maxRequests: 10 },
      llm: llm(fetch),
    });
    expect(result.findings).toHaveLength(0);
    expect(result.audit.acceptedFindings).toBe(0);
    expect(result.audit.rejectedCandidates).toBe(1);
    expect(result.audit.verification).toMatchObject({ accepted: 0, rejected: 1, unverified: 0 });
    const a = result.ledger.files.find((file) => file.file === "src/a.ts");
    expect(a?.hunks[1]?.status).toBe("candidate-rejected");
  });

  test("验证器请求失败 → fail-open，候选保留并计 unverified", async () => {
    const ledger = buildCoverageLedger(DIFF_A);
    const fetch: FetchFunction = async (_url, init) => {
      const body = String(init?.body ?? "");
      if (isVerifierCall(body)) {
        return new Response("boom", { status: 500 });
      }
      return completion(
        JSON.stringify({
          receipts: [
            { kind: "no-issue", hunk: 1, reason: "仅新增常量", evidence: ["+const b = 2;"] },
            { kind: "candidate", candidate: candidate(11) },
          ],
        }),
      );
    };
    const result = await repairCoverageGaps({
      diff: DIFF_A,
      ledger,
      findings: [],
      limits: { ...LIMITS, maxRequests: 10 },
      llm: llm(fetch),
    });
    expect(result.findings).toHaveLength(1);
    expect(result.audit.verification).toMatchObject({
      requests: 1,
      failedRequests: 1,
      accepted: 0,
      rejected: 0,
      unverified: 1,
    });
  });

  test("补漏回执不可解析 → 有界重发一次；成功后 requests=2、failedRequests=0", async () => {
    const ledger = buildCoverageLedger(DIFF_A);
    let repairCalls = 0;
    const fetch: FetchFunction = async () => {
      repairCalls += 1;
      if (repairCalls === 1) {
        return completion("not json");
      }
      return completion(
        JSON.stringify({
          receipts: [
            {
              kind: "no-issue",
              hunk: 1,
              reason: "纯格式化，行为不变",
              evidence: ["+const b = 2;"],
            },
            {
              kind: "no-issue",
              hunk: 2,
              reason: "仅替换变量名",
              evidence: ["+new"],
            },
          ],
        }),
      );
    };
    const result = await repairCoverageGaps({
      diff: DIFF_A,
      ledger,
      findings: [],
      limits: { ...LIMITS, maxRequests: 10 },
      llm: llm(fetch),
    });
    expect(repairCalls).toBe(2);
    expect(result.audit).toMatchObject({
      requests: 2,
      failedRequests: 0,
      hunksCovered: 2,
      noIssue: 2,
      candidates: 0,
      acceptedFindings: 0,
    });
  });

  test("补漏回执重复键折叠 → 重发一次后接受完整回执", async () => {
    const ledger = buildCoverageLedger(DIFF_A);
    let repairCalls = 0;
    const fetch: FetchFunction = async () => {
      repairCalls += 1;
      if (repairCalls === 1) {
        return completion(
          '{"receipts":[{"kind":"no-issue","hunk":1,"reason":"a","evidence":["x"],' +
            '"kind":"no-issue","hunk":2,"reason":"b","evidence":["y"]}]}',
        );
      }
      return completion(
        JSON.stringify({
          receipts: [
            {
              kind: "no-issue",
              hunk: 1,
              reason: "纯格式化，行为不变",
              evidence: ["+const b = 2;"],
            },
            {
              kind: "no-issue",
              hunk: 2,
              reason: "仅替换变量名",
              evidence: ["+new"],
            },
          ],
        }),
      );
    };
    const result = await repairCoverageGaps({
      diff: DIFF_A,
      ledger,
      findings: [],
      limits: { ...LIMITS, maxRequests: 10 },
      llm: llm(fetch),
    });
    expect(repairCalls).toBe(2);
    expect(result.audit).toMatchObject({
      requests: 2,
      failedRequests: 0,
      hunksCovered: 2,
      noIssue: 2,
    });
  });

  test("验证器回执不可解析 → 重发一次后恢复，requests=2", async () => {
    const ledger = buildCoverageLedger(DIFF_A);
    let verifierCalls = 0;
    const fetch: FetchFunction = async (_url, init) => {
      const body = String(init?.body ?? "");
      if (isVerifierCall(body)) {
        verifierCalls += 1;
        return verifierCalls === 1
          ? completion("not json")
          : completion(
              JSON.stringify({ verdicts: [{ id: "CR001", pass: true, reason: "证据成立" }] }),
            );
      }
      return completion(
        JSON.stringify({
          receipts: [
            { kind: "no-issue", hunk: 1, reason: "仅新增常量", evidence: ["+const b = 2;"] },
            { kind: "candidate", candidate: candidate(11) },
          ],
        }),
      );
    };
    const result = await repairCoverageGaps({
      diff: DIFF_A,
      ledger,
      findings: [],
      limits: { ...LIMITS, maxRequests: 10 },
      llm: llm(fetch),
    });
    expect(verifierCalls).toBe(2);
    expect(result.findings).toHaveLength(1);
    expect(result.audit.verification).toMatchObject({
      requests: 2,
      failedRequests: 0,
      accepted: 1,
      rejected: 0,
      unverified: 0,
    });
  });

  test("验证器回执两次都不可解析 → fail-closed，候选被拒且不计 unverified", async () => {
    const ledger = buildCoverageLedger(DIFF_A);
    let verifierCalls = 0;
    const fetch: FetchFunction = async (_url, init) => {
      const body = String(init?.body ?? "");
      if (isVerifierCall(body)) {
        verifierCalls += 1;
        return completion("not json");
      }
      return completion(
        JSON.stringify({
          receipts: [
            { kind: "no-issue", hunk: 1, reason: "仅新增常量", evidence: ["+const b = 2;"] },
            { kind: "candidate", candidate: candidate(11) },
          ],
        }),
      );
    };
    const result = await repairCoverageGaps({
      diff: DIFF_A,
      ledger,
      findings: [],
      limits: { ...LIMITS, maxRequests: 10 },
      llm: llm(fetch),
    });
    expect(verifierCalls).toBe(2);
    expect(result.findings).toHaveLength(0);
    expect(result.audit.rejectedCandidates).toBe(1);
    expect(result.audit.verification).toMatchObject({
      requests: 2,
      failedRequests: 1,
      accepted: 0,
      rejected: 1,
      unverified: 0,
    });
    const a = result.ledger.files.find((file) => file.file === "src/a.ts");
    expect(a?.hunks[1]?.status).toBe("candidate-rejected");
  });

  test("候选与已有意见重复 → 候选门拒绝，hunk 保持未覆盖", async () => {
    const ledger = buildCoverageLedger(DIFF_A);
    const existing = {
      id: "F001",
      severity: "P1" as const,
      category: "可靠性",
      file: "src/a.ts",
      line: 11,
      title: "空指针风险",
      description: "已有意见",
      evidence: ["+new"],
      rule: "NULL_SAFETY",
      confidence: 0.8,
    };
    const fetch: FetchFunction = async (_url, init) => {
      const body = String(init?.body ?? "");
      if (isVerifierCall(body)) {
        return completion(
          JSON.stringify({ verdicts: [{ id: "CR001", pass: true, reason: "证据成立" }] }),
        );
      }
      return completion(
        JSON.stringify({
          receipts: [
            { kind: "no-issue", hunk: 1, reason: "仅新增常量", evidence: ["+const b = 2;"] },
            { kind: "candidate", hunk: 2, candidate: candidate(11) },
          ],
        }),
      );
    };
    const result = await repairCoverageGaps({
      diff: DIFF_A,
      ledger,
      findings: [existing],
      limits: { ...LIMITS, maxRequests: 10 },
      llm: llm(fetch),
    });
    expect(result.findings).toHaveLength(0);
    expect(result.audit.acceptedFindings).toBe(0);
    expect(result.audit.rejectedCandidates).toBe(1);
    const a = result.ledger.files.find((file) => file.file === "src/a.ts");
    expect(a?.hunks[1]?.status).toBe("candidate-rejected");
    expect(a?.hunks[1]?.cause).toBeUndefined();
    expect(result.audit.omittedHunks).toBe(0);
  });

  test("首轮缺少回执 → 只对缺失 hunk 追问一次并合并回执", async () => {
    const ledger = buildCoverageLedger(DIFF_A);
    const bodies: string[] = [];
    let repairCalls = 0;
    const fetch: FetchFunction = async (_url, init) => {
      repairCalls += 1;
      bodies.push(String(init?.body ?? ""));
      if (repairCalls === 1) {
        return completion(
          JSON.stringify({
            receipts: [
              { kind: "no-issue", hunk: 1, reason: "仅新增常量", evidence: ["+const b = 2;"] },
            ],
          }),
        );
      }
      return completion(
        JSON.stringify({
          receipts: [
            { kind: "no-issue", hunk: 2, reason: "仅替换变量名", evidence: ["+new"] },
          ],
        }),
      );
    };
    const result = await repairCoverageGaps({
      diff: DIFF_A,
      ledger,
      findings: [],
      limits: { ...LIMITS, maxRequests: 10 },
      llm: llm(fetch),
    });
    expect(repairCalls).toBe(2);
    const a = result.ledger.files.find((file) => file.file === "src/a.ts");
    expect(a?.hunks[0]?.status).toBe("no-issue");
    expect(a?.hunks[1]?.status).toBe("no-issue");
    expect(result.audit).toMatchObject({
      requests: 2,
      failedRequests: 0,
      hunksSent: 2,
      hunksCovered: 2,
      noIssue: 2,
      omittedHunks: 0,
    });
    const firstBody = JSON.parse(bodies[0] ?? "{}") as { messages?: { content?: string }[] };
    expect(firstBody.messages?.[0]?.content ?? "").toContain("不得省略");
    expect(firstBody.messages?.[0]?.content ?? "").not.toContain("拿不准就省略");
    const followupBody = JSON.parse(bodies[1] ?? "{}") as {
      messages?: { content?: string }[];
    };
    const followupUser = followupBody.messages?.[1]?.content ?? "";
    expect(followupUser).toContain("### Hunk 2");
    expect(followupUser).not.toContain("### Hunk 1");
    expect(followupUser).toContain("不得省略");
  });

  test("首轮回执为空 → 追问全部缺失 hunk，不再把空回执当有效结束", async () => {
    const ledger = buildCoverageLedger(DIFF_A);
    let repairCalls = 0;
    const fetch: FetchFunction = async () => {
      repairCalls += 1;
      if (repairCalls === 1) {
        return completion(JSON.stringify({ receipts: [] }));
      }
      return completion(
        JSON.stringify({
          receipts: [
            { kind: "no-issue", hunk: 1, reason: "仅新增常量", evidence: ["+const b = 2;"] },
            { kind: "no-issue", hunk: 2, reason: "仅替换变量名", evidence: ["+new"] },
          ],
        }),
      );
    };
    const result = await repairCoverageGaps({
      diff: DIFF_A,
      ledger,
      findings: [],
      limits: { ...LIMITS, maxRequests: 10 },
      llm: llm(fetch),
    });
    expect(repairCalls).toBe(2);
    expect(result.audit).toMatchObject({
      requests: 2,
      failedRequests: 0,
      hunksCovered: 2,
      noIssue: 2,
      omittedHunks: 0,
    });
  });

  test("追问后仍显式省略 → 剩余标 repair-omitted，审计 omittedHunks", async () => {
    const ledger = buildCoverageLedger(DIFF_A);
    let repairCalls = 0;
    const fetch: FetchFunction = async () => {
      repairCalls += 1;
      if (repairCalls === 1) {
        return completion(
          JSON.stringify({
            receipts: [
              { kind: "no-issue", hunk: 1, reason: "仅新增常量", evidence: ["+const b = 2;"] },
            ],
          }),
        );
      }
      return completion(JSON.stringify({ receipts: [] }));
    };
    const result = await repairCoverageGaps({
      diff: DIFF_A,
      ledger,
      findings: [],
      limits: { ...LIMITS, maxRequests: 10 },
      llm: llm(fetch),
    });
    expect(repairCalls).toBe(2);
    const a = result.ledger.files.find((file) => file.file === "src/a.ts");
    expect(a?.hunks[0]?.status).toBe("no-issue");
    expect(a?.hunks[1]?.status).toBe("not-reached");
    expect(a?.hunks[1]?.cause).toBe("repair-omitted");
    expect(a?.hunks[1]?.reason).toBe("coverage repair receipt omitted or rejected");
    expect(result.audit).toMatchObject({
      requests: 2,
      failedRequests: 0,
      hunksCovered: 1,
      omittedHunks: 1,
      failedHunks: 0,
    });
  });

  test("追问请求失败 → 缺失 hunk 标 repair-failed，不重复计 omitted", async () => {
    const ledger = buildCoverageLedger(DIFF_A);
    let repairCalls = 0;
    const fetch: FetchFunction = async () => {
      repairCalls += 1;
      if (repairCalls === 1) {
        return completion(
          JSON.stringify({
            receipts: [
              { kind: "no-issue", hunk: 1, reason: "仅新增常量", evidence: ["+const b = 2;"] },
            ],
          }),
        );
      }
      return new Response("boom", { status: 500 });
    };
    const result = await repairCoverageGaps({
      diff: DIFF_A,
      ledger,
      findings: [],
      limits: { ...LIMITS, maxRequests: 10 },
      llm: llm(fetch),
    });
    expect(repairCalls).toBe(2);
    const a = result.ledger.files.find((file) => file.file === "src/a.ts");
    expect(a?.hunks[0]?.status).toBe("no-issue");
    expect(a?.hunks[1]?.status).toBe("not-reached");
    expect(a?.hunks[1]?.cause).toBe("repair-failed");
    expect(result.audit).toMatchObject({
      requests: 2,
      failedRequests: 1,
      hunksCovered: 1,
      omittedHunks: 0,
      failedHunks: 1,
    });
  });

  test("调用失败 → 未覆盖 hunk 标 repair-failed，failedRequests/failedHunks 记账", async () => {
    const ledger = buildCoverageLedger(DIFF_A);
    const fetch: FetchFunction = async () => new Response("boom", { status: 500 });
    const result = await repairCoverageGaps({
      diff: DIFF_A,
      ledger,
      findings: [],
      limits: LIMITS,
      llm: llm(fetch),
    });
    expect(result.findings).toHaveLength(0);
    expect(result.audit.failedRequests).toBe(1);
    expect(result.audit.failedHunks).toBe(2);
    const a = result.ledger.files.find((file) => file.file === "src/a.ts");
    expect(a?.hunks[0]?.status).toBe("not-reached");
    expect(a?.hunks[0]?.cause).toBe("repair-failed");
    expect(a?.hunks[1]?.cause).toBe("repair-failed");
    expect(result.ledger.files).toHaveLength(ledger.files.length);
  });

  test("超过 maxRequests 的缺口标 not-reached(repair-cap)", async () => {
    const ledger = buildCoverageLedger(DIFF_A);
    const fetch: FetchFunction = async () =>
      completion(
        JSON.stringify({
          receipts: [
            { kind: "no-issue", hunk: 1, reason: "仅新增常量", evidence: ["+const b = 2;"] },
          ],
        }),
      );
    const result = await repairCoverageGaps({
      diff: DIFF_A,
      ledger,
      findings: [],
      limits: { ...LIMITS, maxRequests: 1, maxHunksPerRequest: 1 },
      llm: llm(fetch),
    });
    const a = result.ledger.files.find((file) => file.file === "src/a.ts");
    expect(a?.hunks[0]?.status).toBe("no-issue");
    expect(a?.hunks[1]?.status).toBe("not-reached");
    expect(a?.hunks[1]?.cause).toBe("repair-cap");
    expect(a?.hunks[1]?.reason).toBe("coverage repair request cap");
    expect(result.audit.skippedByBudget).toBe(1);
  });

  test("enabled=false → 不请求、不改账本", async () => {
    const ledger = buildCoverageLedger(DIFF_A);
    let calls = 0;
    const fetch: FetchFunction = async () => {
      calls += 1;
      return completion('{"receipts":[]}');
    };
    const result = await repairCoverageGaps({
      diff: DIFF_A,
      ledger,
      findings: [],
      limits: { ...LIMITS, enabled: false },
      llm: llm(fetch),
    });
    expect(calls).toBe(0);
    expect(result.ledger).toEqual(ledger);
    expect(result.audit.enabled).toBe(false);
  });
});
