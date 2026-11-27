import { describe, expect, test } from "vitest";
import type { FetchFunction } from "@earendil-works/pi-ai";

import type { NotReachedTopKLimits } from "../shared/config-limits.js";
import type { RetryPolicy } from "../shared/llm-retry.js";
import { buildCoverageLedger } from "./coverage-ledger.js";
import {
  parseNotReachedTopKReply,
  planNotReachedTopK,
  runNotReachedTopK,
} from "./not-reached-topk.js";

const NO_WAIT: RetryPolicy = {
  maxAttempts: 1,
  baseDelayMs: 0,
  maxDelayMs: 0,
  maxRetryAfterMs: 0,
};

const LIMITS: NotReachedTopKLimits = {
  enabled: true,
  topFraction: 1,
  maxHunks: 40,
  maxRequests: 8,
  maxChars: 24_000,
  maxHunksPerRequest: 6,
};

const DIFF = [
  "diff --git a/src/a.ts b/src/a.ts",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,1 +1,1 @@",
  "-a",
  "+b",
  "@@ -10,1 +10,2 @@",
  "-c",
  "+d",
  "+e",
  "@@ -20,1 +21,4 @@",
  "-f",
  "+g",
  "+h",
  "+i",
  "+j",
].join("\n");

function completion(content: string, usage = { prompt_tokens: 100, completion_tokens: 20 }): Response {
  return new Response(
    JSON.stringify({ choices: [{ message: { role: "assistant", content } }], usage }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function llm(fetch: FetchFunction) {
  return {
    baseUrl: "https://gw.example.com/v1",
    apiKey: "sk-not-reached-sentinel",
    modelId: "deepseek-v4-flash",
    timeoutMs: 5_000,
    retry: NO_WAIT,
    fetch,
  };
}

function isVerifierCall(body: string): boolean {
  try {
    const parsed = JSON.parse(body) as { messages?: { content?: string }[] };
    return (parsed.messages?.[0]?.content ?? "").includes("证伪");
  } catch {
    return false;
  }
}

function verifierReply(ids: readonly string[], pass = true): Response {
  return completion(
    JSON.stringify({
      verdicts: ids.map((id) => ({ id, pass, reason: pass ? "证据成立" : "证据不成立" })),
    }),
  );
}

function candidate(line: number, title = "空指针风险"): Record<string, unknown> {
  return {
    id: "F001",
    severity: "P1",
    category: "可靠性",
    file: "src/a.ts",
    line,
    title,
    description: "新增行可能解引用空值",
    evidence: ["+g"],
    rule: "NULL_SAFETY",
    confidence: 0.8,
  };
}

describe("planNotReachedTopK", () => {
  test("按增删行数降序选 topFraction，maxHunks 是绝对上限", () => {
    const ledger = buildCoverageLedger(DIFF);
    const half = planNotReachedTopK({
      diff: DIFF,
      ledger,
      limits: { ...LIMITS, topFraction: 0.5 },
    });
    expect(half.notReachedHunks).toBe(3);
    expect(half.selectedHunks).toBe(2);
    expect(half.units.flatMap((unit) => unit.hunks.map((hunk) => hunk.index))).toEqual([3, 2]);

    const capped = planNotReachedTopK({
      diff: DIFF,
      ledger,
      limits: { ...LIMITS, topFraction: 1, maxHunks: 1 },
    });
    expect(capped.selectedHunks).toBe(1);
    expect(capped.units[0]?.hunks.map((hunk) => hunk.index)).toEqual([3]);
  });

  test("maxRequests 截断的单元进 skipped，按 hunk 分计入", () => {
    const ledger = buildCoverageLedger(DIFF);
    const plan = planNotReachedTopK({
      diff: DIFF,
      ledger,
      limits: {
        ...LIMITS,
        topFraction: 1,
        maxHunksPerRequest: 1,
        maxRequests: 1,
      },
    });
    expect(plan.units).toHaveLength(1);
    expect(plan.units[0]?.hunks.map((hunk) => hunk.index)).toEqual([3]);
    expect(plan.skipped.map((target) => `${target.file}#${String(target.hunkIndex)}`)).toEqual([
      "src/a.ts#2",
      "src/a.ts#1",
    ]);
  });

  test("truncated / budget 等已有原因的 hunk 不进排序", () => {
    const ledger = buildCoverageLedger(DIFF);
    const withCauses = {
      ...ledger,
      files: ledger.files.map((file) => ({
        ...file,
        hunks: file.hunks.map((hunk) =>
          hunk.index === 3
            ? { ...hunk, cause: "truncated" as const }
            : hunk.index === 2
              ? { ...hunk, cause: "budget" as const }
              : hunk,
        ),
      })),
    };
    const plan = planNotReachedTopK({ diff: DIFF, ledger: withCauses, limits: LIMITS });
    expect(plan.notReachedHunks).toBe(1);
    expect(plan.selectedHunks).toBe(1);
    expect(plan.units[0]?.hunks.map((hunk) => hunk.index)).toEqual([1]);
  });
});

describe("parseNotReachedTopKReply", () => {
  test("只接受落在本次 hunk 内的候选；文件/行号不匹配计 invalid", () => {
    const ledger = buildCoverageLedger(DIFF);
    const plan = planNotReachedTopK({ diff: DIFF, ledger, limits: LIMITS });
    const unit = plan.units[0];
    expect(unit).toBeDefined();
    const parsed = parseNotReachedTopKReply(
      JSON.stringify({
        candidates: [
          candidate(22),
          { ...candidate(22), file: "src/other.ts" },
          candidate(99),
          { ...candidate(22), line: "22" },
        ],
      }),
      unit!,
    );
    expect(parsed.candidates).toHaveLength(1);
    expect(parsed.candidateHunks).toEqual([3]);
    expect(parsed.invalid).toBe(3);
    expect(parseNotReachedTopKReply("not json", unit!).invalid).toBe(1);
    expect(parseNotReachedTopKReply('{"receipts":[]}', unit!).invalid).toBe(1);
  });
});

describe("runNotReachedTopK", () => {
  test("candidate-only 回填账本；同单元多候选只验证一次，id 重编号，审计计数", async () => {
    const ledger = buildCoverageLedger(DIFF);
    const bodies: string[] = [];
    const fetch: FetchFunction = async (_url, init) => {
      const body = String(init?.body ?? "");
      bodies.push(body);
      if (isVerifierCall(body)) {
        return verifierReply(["NR001", "NR002"]);
      }
      return completion(
        JSON.stringify({ candidates: [candidate(1), candidate(22)] }),
      );
    };

    const result = await runNotReachedTopK({
      diff: DIFF,
      ledger,
      findings: [],
      limits: LIMITS,
      llm: llm(fetch),
    });

    expect(result.findings.map((finding) => finding.id)).toEqual(["NR001", "NR002"]);
    expect(result.findings.map((finding) => finding.line)).toEqual([1, 22]);
    const a = result.ledger.files.find((file) => file.file === "src/a.ts");
    expect(a?.hunks[0]?.status).toBe("candidate");
    expect(a?.hunks[2]?.status).toBe("candidate");
    expect(a?.hunks[2]?.sources).toEqual(["repair"]);
    expect(result.audit).toMatchObject({
      enabled: true,
      notReachedHunks: 3,
      selectedHunks: 3,
      requests: 1,
      failedRequests: 0,
      candidates: 2,
      acceptedFindings: 2,
      rejectedCandidates: 0,
      skippedByBudget: 0,
      verification: { requests: 1, failedRequests: 0, accepted: 2, rejected: 0, unverified: 0 },
    });
    expect(result.usage.inputTokens).toBe(200);
    expect(bodies).toHaveLength(2);
    const body = JSON.parse(bodies[0] ?? "{}") as {
      response_format?: { type?: string };
      messages?: { content?: string }[];
    };
    expect(body.response_format).toEqual({ type: "json_object" });
    expect(body.messages?.[0]?.content ?? "").not.toContain("sk-not-reached-sentinel");
    expect(body.messages?.[0]?.content ?? "").toContain("不输出 no-issue");
  });

  test("与已有意见重复的候选被候选门拒绝，hunk 保持未覆盖", async () => {
    const ledger = buildCoverageLedger(DIFF);
    const existing = {
      id: "F001",
      severity: "P1" as const,
      category: "可靠性",
      file: "src/a.ts",
      line: 22,
      title: "空指针风险",
      description: "新增行可能解引用空值",
      evidence: ["+g"],
      rule: "NULL_SAFETY",
      confidence: 0.8,
    };
    const fetch: FetchFunction = async (_url, init) => {
      const body = String(init?.body ?? "");
      if (isVerifierCall(body)) {
        return verifierReply(["NR001"]);
      }
      return completion(JSON.stringify({ candidates: [candidate(22)] }));
    };
    const result = await runNotReachedTopK({
      diff: DIFF,
      ledger,
      findings: [existing],
      limits: LIMITS,
      llm: llm(fetch),
    });
    expect(result.findings).toHaveLength(0);
    expect(result.audit.rejectedCandidates).toBe(1);
    const a = result.ledger.files.find((file) => file.file === "src/a.ts");
    expect(a?.hunks[2]?.status).toBe("not-reached");
  });

  test("请求失败不回填，计 failedRequests；禁用时原样返回", async () => {
    const ledger = buildCoverageLedger(DIFF);
    const fetch: FetchFunction = async () => new Response("boom", { status: 500 });
    const failed = await runNotReachedTopK({
      diff: DIFF,
      ledger,
      findings: [],
      limits: LIMITS,
      llm: llm(fetch),
    });
    expect(failed.findings).toHaveLength(0);
    expect(failed.audit.requests).toBe(1);
    expect(failed.audit.failedRequests).toBe(1);

    const disabled = await runNotReachedTopK({
      diff: DIFF,
      ledger,
      findings: [],
      limits: { ...LIMITS, enabled: false },
      llm: llm(fetch),
    });
    expect(disabled.ledger).toBe(ledger);
    expect(disabled.findings).toEqual([]);
    expect(disabled.audit.enabled).toBe(false);
  });
});
