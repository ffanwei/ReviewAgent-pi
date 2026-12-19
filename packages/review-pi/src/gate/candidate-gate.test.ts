import { expect, test } from "vitest";
import { findingContentKey } from "../finding/finding-key.js";
import type { VerificationVerdict } from "../shared/parse.js";
import { applyCandidateGate } from "./candidate-gate.js";
import { buildDiffScope } from "./diff-scope.js";

// 候选拦截链（测量常量面：六阶段语义的一部分）。
// 顺序：SCHEMA_INVALID → NO_EVIDENCE → VERIFICATION_FAILED → OUT_OF_SCOPE → DUPLICATE_ID（ADR-0090：NON_ENGLISH 已退役），
// 每个候选最多留痕一条（首个失败阶段）。

const VALID_CANDIDATE = {
  id: "F001",
  severity: "P1",
  category: "CORRECTNESS",
  file: "src/Foo.java",
  line: 42,
  title: "Null dereference",
  description: "The value may be null at this call site.",
  evidence: ["method Foo.bar at src/Foo.java:42"],
  rule: "CORRECTNESS-001",
  confidence: 0.8,
};

function verdicts(entries: Record<string, VerificationVerdict>): ReadonlyMap<string, VerificationVerdict> {
  return new Map(Object.entries(entries));
}

test("合法候选 + 验证通过 → 产出 finding 并登记 id", () => {
  const out = applyCandidateGate({
    candidates: [VALID_CANDIDATE],
    verdicts: verdicts({ F001: { pass: true, reason: "" } }),
    emittedIds: new Set(),
    round: 1,
  });
  expect(out.findings).toHaveLength(1);
  expect(out.findings[0]?.id).toBe("F001");
  expect(out.rejections).toEqual([]);
  expect([...out.emittedIds]).toEqual(["F001"]);
});

test("schema 失败优先于后续一切阶段（首个失败阶段留痕）", () => {
  const broken = { ...VALID_CANDIDATE, line: 0 };
  const out = applyCandidateGate({
    candidates: [broken],
    verdicts: new Map(), // 无裁决：若无 schema 失败本应 VERIFICATION_FAILED
    emittedIds: new Set(["F001"]), // 已产出：若无前序失败本应 DUPLICATE_ID
    round: 1,
  });
  expect(out.findings).toEqual([]);
  expect(out.rejections).toHaveLength(1);
  expect(out.rejections[0]?.stage).toBe("SCHEMA_INVALID");
  expect(out.rejections[0]?.candidateId).toBe("F001");
});

test("中文候选不再被语言拦截（ADR-0090：NON_ENGLISH 已退役）", () => {
  const out = applyCandidateGate({
    candidates: [
      {
        ...VALID_CANDIDATE,
        title: "空指针解引用",
        description: "对象可能为 null。",
        evidence: ["a.ts:1 x"],
      },
    ],
    verdicts: verdicts({ F001: { pass: true, reason: "" } }),
    emittedIds: new Set(),
    round: 1,
  });
  expect(out.findings).toHaveLength(1);
  expect(out.rejections).toHaveLength(0);
  expect(out.findings[0]?.title).toBe("空指针解引用");
});

test("evidence 空或全空白被 NO_EVIDENCE 拦截（No Evidence, No Finding）", () => {
  for (const evidence of [[], ["   "]] as const) {
    const out = applyCandidateGate({
      candidates: [{ ...VALID_CANDIDATE, evidence: [...evidence] }],
      verdicts: verdicts({ F001: { pass: true, reason: "" } }),
      emittedIds: new Set(),
      round: 1,
    });
    expect(out.rejections[0]?.stage, JSON.stringify(evidence)).toBe("NO_EVIDENCE");
  }
});

test("confirmed-gated：缺少/未确认 verification 被拒，confirmed 才放行", () => {
  const confirmed = {
    ...VALID_CANDIDATE,
    verification: { status: "confirmed", checked: ["src/Foo.java:42"], unknowns: [] },
  };
  const ok = applyCandidateGate({
    candidates: [confirmed],
    verdicts: verdicts({ F001: { pass: true, reason: "" } }),
    emittedIds: new Set(),
    round: 1,
    requireConfirmedVerification: true,
  });
  expect(ok.findings).toHaveLength(1);

  for (const verification of [
    undefined,
    { status: "unverified", checked: ["src/Foo.java:42"], unknowns: [] },
    { status: "confirmed", checked: [], unknowns: [] },
    { status: "confirmed", checked: ["src/Foo.java:42"], unknowns: ["外部调用方未知"] },
  ]) {
    const out = applyCandidateGate({
      candidates: [{ ...VALID_CANDIDATE, ...(verification ? { verification } : {}) }],
      verdicts: verdicts({ F001: { pass: true, reason: "" } }),
      emittedIds: new Set(),
      round: 1,
      requireConfirmedVerification: true,
    });
    expect(out.findings).toHaveLength(0);
    expect(out.rejections[0]?.stage).toBe("VERIFICATION_FAILED");
    expect(out.rejections[0]?.reason).toContain("confirmed verification");
  }

  // 未开启该门时，额外字段不影响原有行为。
  const legacy = applyCandidateGate({
    candidates: [VALID_CANDIDATE],
    verdicts: verdicts({ F001: { pass: true, reason: "" } }),
    emittedIds: new Set(),
    round: 1,
  });
  expect(legacy.findings).toHaveLength(1);
});

test("无裁决或裁决不通过被 VERIFICATION_FAILED 拦截", () => {
  const missing = applyCandidateGate({
    candidates: [VALID_CANDIDATE],
    verdicts: new Map(),
    emittedIds: new Set(),
    round: 1,
  });
  expect(missing.rejections[0]?.stage).toBe("VERIFICATION_FAILED");

  const rejected = applyCandidateGate({
    candidates: [VALID_CANDIDATE],
    verdicts: verdicts({ F001: { pass: false, reason: "evidence does not support the claim" } }),
    emittedIds: new Set(),
    round: 1,
  });
  expect(rejected.rejections[0]?.stage).toBe("VERIFICATION_FAILED");
  expect(rejected.rejections[0]?.reason).toContain("evidence does not support the claim");
});

test("已产出的内容键被 DUPLICATE_ID 拦截（不按 id 判重）", () => {
  const out = applyCandidateGate({
    candidates: [VALID_CANDIDATE],
    verdicts: verdicts({ F001: { pass: true, reason: "" } }),
    emittedIds: new Set(["F001"]),
    emittedContentKeys: new Set([findingContentKey(VALID_CANDIDATE)]),
    round: 2,
  });
  expect(out.findings).toEqual([]);
  expect(out.rejections[0]?.stage).toBe("DUPLICATE_ID");
});

test("跨轮复用同一 id 但内容不同 → 不拦（模型每轮从 F001 重编是常态）", () => {
  const out = applyCandidateGate({
    candidates: [VALID_CANDIDATE],
    verdicts: verdicts({ F001: { pass: true, reason: "" } }),
    emittedIds: new Set(["F001"]),
    emittedContentKeys: new Set([findingContentKey({ ...VALID_CANDIDATE, title: "Different issue" })]),
    round: 2,
  });
  expect(out.findings).toHaveLength(1);
  expect(out.rejections).toEqual([]);
});

test("同一轮同内容不同 id → 第二条按内容键拦截", () => {
  const out = applyCandidateGate({
    candidates: [VALID_CANDIDATE, { ...VALID_CANDIDATE, id: "F002" }],
    verdicts: verdicts({
      F001: { pass: true, reason: "" },
      F002: { pass: true, reason: "" },
    }),
    emittedIds: new Set(),
    round: 1,
  });
  expect(out.findings.map((finding) => finding.id)).toEqual(["F001"]);
  expect(out.rejections[0]?.stage).toBe("DUPLICATE_ID");
  expect(out.rejections[0]?.candidateId).toBe("F002");
});

test("裁决 id 对不上但条数一致 → 位置兜底，不让候选全灭", () => {
  const out = applyCandidateGate({
    candidates: [VALID_CANDIDATE],
    verdicts: verdicts({ "candidate-1": { pass: true, reason: "" } }),
    emittedIds: new Set(),
    round: 1,
  });
  expect(out.findings).toHaveLength(1);
  expect(out.rejections).toEqual([]);
});

test("缺 id 的候选以 round-N-candidate-I 兜底标识留痕", () => {
  const { id: _omit, ...noId } = VALID_CANDIDATE;
  const out = applyCandidateGate({
    candidates: [noId],
    verdicts: new Map(),
    emittedIds: new Set(),
    round: 3,
  });
  expect(out.rejections[0]?.candidateId).toBe("round-3-candidate-0");
});

test("入参 emittedIds 不被原地修改（不可变纪律）", () => {
  const emittedIds = new Set<string>();
  applyCandidateGate({
    candidates: [VALID_CANDIDATE],
    verdicts: verdicts({ F001: { pass: true, reason: "" } }),
    emittedIds,
    round: 1,
  });
  expect(emittedIds.size).toBe(0);
});

test("非 diff 区域过滤：hunk 内保留，hunk 外按 OUT_OF_SCOPE 拦截", () => {
  const diff = [
    "diff --git a/src/Foo.java b/src/Foo.java",
    "--- a/src/Foo.java",
    "+++ b/src/Foo.java",
    "@@ -40,5 +40,5 @@",
    " line",
    " line",
    "+changed",
    " line",
    " line",
  ].join("\n");
  const scope = buildDiffScope(diff, 2);

  const kept = applyCandidateGate({
    candidates: [VALID_CANDIDATE], // src/Foo.java:42（hunk 40–44 + 前后 2 行）
    verdicts: verdicts({ F001: { pass: true, reason: "" } }),
    emittedIds: new Set(),
    round: 1,
    scope,
  });
  expect(kept.findings).toHaveLength(1);
  expect(kept.rejections).toEqual([]);

  const outside = applyCandidateGate({
    candidates: [{ ...VALID_CANDIDATE, line: 100 }],
    verdicts: verdicts({ F001: { pass: true, reason: "" } }),
    emittedIds: new Set(),
    round: 1,
    scope,
  });
  expect(outside.findings).toEqual([]);
  expect(outside.rejections[0]?.stage).toBe("OUT_OF_SCOPE");
  expect(outside.rejections[0]?.reason).toContain("outside the changed hunks");
  expect(outside.rejections[0]?.reason).toContain("±2 lines");
});

test("非 diff 区域过滤：文件不在本遍 diff → OUT_OF_SCOPE（原因可区分）", () => {
  const diff = [
    "diff --git a/src/Foo.java b/src/Foo.java",
    "--- a/src/Foo.java",
    "+++ b/src/Foo.java",
    "@@ -1,1 +1,1 @@",
    "-old",
    "+new",
  ].join("\n");
  const out = applyCandidateGate({
    candidates: [{ ...VALID_CANDIDATE, file: "src/Other.java" }],
    verdicts: verdicts({ F001: { pass: true, reason: "" } }),
    emittedIds: new Set(),
    round: 1,
    scope: buildDiffScope(diff, 10),
  });
  expect(out.findings).toEqual([]);
  expect(out.rejections[0]?.stage).toBe("OUT_OF_SCOPE");
  expect(out.rejections[0]?.reason).toContain("not part of the reviewed diff");
});

test("OUT_OF_SCOPE 先于 DUPLICATE_ID：范围外的重复候选只留一条拦截记录", () => {
  const diff = [
    "diff --git a/src/Foo.java b/src/Foo.java",
    "--- a/src/Foo.java",
    "+++ b/src/Foo.java",
    "@@ -1,1 +1,1 @@",
    "-old",
    "+new",
  ].join("\n");
  const out = applyCandidateGate({
    candidates: [{ ...VALID_CANDIDATE, line: 999 }],
    verdicts: verdicts({ F001: { pass: true, reason: "" } }),
    emittedIds: new Set(["F001"]),
    emittedContentKeys: new Set([findingContentKey({ ...VALID_CANDIDATE, line: 999 })]),
    round: 2,
    scope: buildDiffScope(diff, 10),
  });
  expect(out.rejections).toHaveLength(1);
  expect(out.rejections[0]?.stage).toBe("OUT_OF_SCOPE");
});


test("同一文件 ±5 行内的同根因候选只保留第一条", () => {
  const second = {
    ...VALID_CANDIDATE,
    id: "F002",
    line: 44,
    title: "Same root cause, different wording",
    description: "Another symptom of the same ternary expression.",
  };
  const out = applyCandidateGate({
    candidates: [VALID_CANDIDATE, second],
    verdicts: verdicts({
      F001: { pass: true, reason: "" },
      F002: { pass: true, reason: "" },
    }),
    emittedIds: new Set(),
    round: 1,
  });
  expect(out.findings).toHaveLength(1);
  expect(out.rejections).toHaveLength(1);
  expect(out.rejections[0]?.stage).toBe("DUPLICATE_ID");
  expect(out.rejections[0]?.reason).toContain("同根因");
});

test("同一文件相距较远的两条候选都保留", () => {
  const far = { ...VALID_CANDIDATE, id: "F002", line: 120, title: "Another independent defect" };
  const out = applyCandidateGate({
    candidates: [VALID_CANDIDATE, far],
    verdicts: verdicts({
      F001: { pass: true, reason: "" },
      F002: { pass: true, reason: "" },
    }),
    emittedIds: new Set(),
    round: 1,
  });
  expect(out.findings.map((finding) => finding.id)).toEqual(["F001", "F002"]);
  expect(out.rejections).toEqual([]);
});

test("同一文件相邻行但类别不同的候选都保留", () => {
  const other = { ...VALID_CANDIDATE, id: "F002", line: 44, category: "SECURITY", title: "Independent issue" };
  const out = applyCandidateGate({
    candidates: [VALID_CANDIDATE, other],
    verdicts: verdicts({
      F001: { pass: true, reason: "" },
      F002: { pass: true, reason: "" },
    }),
    emittedIds: new Set(),
    round: 1,
  });
  expect(out.findings.map((finding) => finding.id)).toEqual(["F001", "F002"]);
  expect(out.rejections).toEqual([]);
});

test("同一文件相邻行、同类但 rule 与标题都不同的候选都保留", () => {
  const other = {
    ...VALID_CANDIDATE,
    id: "F002",
    line: 44,
    title: "Missing validation for empty input",
    rule: "ROBUSTNESS-001",
  };
  const out = applyCandidateGate({
    candidates: [VALID_CANDIDATE, other],
    verdicts: verdicts({
      F001: { pass: true, reason: "" },
      F002: { pass: true, reason: "" },
    }),
    emittedIds: new Set(),
    round: 1,
  });
  expect(out.findings.map((finding) => finding.id)).toEqual(["F001", "F002"]);
  expect(out.rejections).toEqual([]);
});

test("同一文件相邻行、标题高相似但 rule 不同仍按同根因拦截", () => {
  const sameIssue = {
    ...VALID_CANDIDATE,
    id: "F002",
    line: 44,
    rule: "OTHER-001",
  };
  const out = applyCandidateGate({
    candidates: [VALID_CANDIDATE, sameIssue],
    verdicts: verdicts({
      F001: { pass: true, reason: "" },
      F002: { pass: true, reason: "" },
    }),
    emittedIds: new Set(),
    round: 1,
  });
  expect(out.findings.map((finding) => finding.id)).toEqual(["F001"]);
  expect(out.rejections[0]?.stage).toBe("DUPLICATE_ID");
});

test("跨轮：同一文件相邻行的不同内容候选仍被同根因桶拦截", () => {
  const first = applyCandidateGate({
    candidates: [VALID_CANDIDATE],
    verdicts: verdicts({ F001: { pass: true, reason: "" } }),
    emittedIds: new Set(),
    round: 1,
  });
  const second = applyCandidateGate({
    candidates: [{ ...VALID_CANDIDATE, id: "F002", line: 44, title: "Different title" }],
    verdicts: verdicts({ F002: { pass: true, reason: "" } }),
    emittedIds: first.emittedIds,
    emittedContentKeys: first.emittedContentKeys,
    emittedRootKeys: first.emittedRootKeys,
    round: 2,
  });
  expect(second.findings).toEqual([]);
  expect(second.rejections[0]?.stage).toBe("DUPLICATE_ID");
});

const GROUNDED_FILE = "void run() {\n  const value = compute(alpha, beta);\n}\n";

test("F-04 warn：evidence 无法定位只计数，不丢候选", () => {
  const out = applyCandidateGate({
    candidates: [
      {
        ...VALID_CANDIDATE,
        evidence: ["src/Foo.java:42 — totallyFabricated(input);"],
      },
    ],
    verdicts: verdicts({ F001: { pass: true, reason: "" } }),
    emittedIds: new Set(),
    round: 1,
    evidence: {
      mode: "warn",
      minMatchChars: 30,
      fileText: () => GROUNDED_FILE,
    },
  });
  expect(out.findings).toHaveLength(1);
  expect(out.rejections).toEqual([]);
  expect(out.evidenceGrounding).toEqual({
    checked: 1,
    grounded: 0,
    unverified: 1,
    unverifiable: 0,
    dropped: 0,
  });
});

test("F-04 drop：evidence 无法定位拒绝；可定位放行", () => {
  const out = applyCandidateGate({
    candidates: [
      { ...VALID_CANDIDATE, id: "F001", evidence: ["src/Foo.java:2 — const value = compute(alpha, beta);"] },
      { ...VALID_CANDIDATE, id: "F002", evidence: ["src/Foo.java:42 — totallyFabricated(input);"] },
    ],
    verdicts: verdicts({
      F001: { pass: true, reason: "" },
      F002: { pass: true, reason: "" },
    }),
    emittedIds: new Set(),
    round: 1,
    evidence: { mode: "drop", minMatchChars: 30, fileText: () => GROUNDED_FILE },
  });
  expect(out.findings.map((finding) => finding.id)).toEqual(["F001"]);
  expect(out.rejections.map((rejection) => rejection.stage)).toEqual(["EVIDENCE_UNGROUNDED"]);
  expect(out.evidenceGrounding).toMatchObject({ checked: 2, grounded: 1, unverified: 1, dropped: 1 });
});

test("F-04 drop：文件不可读 fail-open（unverifiable 不拒绝）", () => {
  const out = applyCandidateGate({
    candidates: [{ ...VALID_CANDIDATE, evidence: ["src/Foo.java:42 — anything();"] }],
    verdicts: verdicts({ F001: { pass: true, reason: "" } }),
    emittedIds: new Set(),
    round: 1,
    evidence: { mode: "drop", minMatchChars: 30, fileText: () => null },
  });
  expect(out.findings).toHaveLength(1);
  expect(out.rejections).toEqual([]);
  expect(out.evidenceGrounding).toMatchObject({ unverifiable: 1, dropped: 0 });
});
