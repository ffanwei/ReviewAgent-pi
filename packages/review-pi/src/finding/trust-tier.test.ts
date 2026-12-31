import { expect, test } from "vitest";
import type { Finding } from "../contracts/finding.js";
import type { VerificationMetadata } from "../contracts/verification.js";
import { DEFAULT_REVIEW_RUNTIME } from "../shared/review-runtime.js";
import { applyTrustTier, mergeEvidenceStatusByKey } from "./trust-tier.js";

const defaultTrust = DEFAULT_REVIEW_RUNTIME.limits.findingSelection.trustTier;

function finding(overrides: Partial<Finding> & { id: string; line: number; title: string }): Finding {
  return {
    severity: "P2",
    category: "可靠性",
    file: "src/Foo.ts",
    description: "说明",
    evidence: ["src/Foo.ts:1 const x = 1;"],
    rule: "REL-001",
    confidence: 0.8,
    ...overrides,
  };
}

function metadata(overrides: Partial<VerificationMetadata> = {}): VerificationMetadata {
  return {
    verified: true,
    pass: true,
    reason: "ok",
    reasonCode: "none",
    counterEvidence: [],
    salience: 0.8,
    verificationDepth: "deep",
    ...overrides,
  };
}

function key(f: Finding): string {
  return `${f.file.trim().toLowerCase()}\u0000${String(f.line)}\u0000${f.title.trim().toLowerCase()}`;
}

test("trust tier：mode=off 不评估（返回 undefined）", () => {
  expect(
    applyTrustTier({
      findings: [finding({ id: "F001", line: 1, title: "高可信" })],
      metadataByMergeKey: new Map(),
      limits: defaultTrust,
    }),
  ).toBeUndefined();
});

test("trust tier：按 confidence/severity/category/verdict/reasonCode/salience 分类并汇总原因", () => {
  const high = finding({ id: "F001", line: 1, title: "高可信" });
  const lowConfidence = finding({ id: "F002", line: 2, title: "低置信", confidence: 0.55 });
  const p3 = finding({ id: "F003", line: 3, title: "P3", severity: "P3" });
  const maintainability = finding({
    id: "F004",
    line: 4,
    title: "可维护",
    category: "可维护",
  });
  const missingVerdict = finding({ id: "F005", line: 5, title: "无裁决" });
  const reasonCode = finding({ id: "F006", line: 6, title: "价值类原因" });
  const lowSalience = finding({ id: "F007", line: 7, title: "低显著" });
  const evidenceUnverified = finding({ id: "F008", line: 8, title: "证据未接地" });
  const findings = [
    high,
    lowConfidence,
    p3,
    maintainability,
    missingVerdict,
    reasonCode,
    lowSalience,
    evidenceUnverified,
  ];
  const metadataByMergeKey = new Map<string, VerificationMetadata>();
  for (const entry of [high, lowConfidence, p3, maintainability, reasonCode, lowSalience, evidenceUnverified]) {
    metadataByMergeKey.set(key(entry), metadata());
  }
  metadataByMergeKey.set(key(reasonCode), metadata({ reasonCode: "low_salience" }));
  metadataByMergeKey.set(key(lowSalience), metadata({ salience: 0.4 }));
  metadataByMergeKey.set(key(evidenceUnverified), metadata());
  const evidenceStatusByKey = new Map([
    [key(high), "grounded" as const],
    [key(evidenceUnverified), "unverified" as const],
  ]);

  const result = applyTrustTier({
    findings,
    metadataByMergeKey,
    limits: { ...defaultTrust, mode: "shadow", minSalience: 0.5 },
    evidenceStatusByKey,
  });
  expect(result).toBeDefined();
  expect(result?.audit).toMatchObject({ mode: "shadow", total: 8, high: 2, standard: 6, hidden: 0 });
  const items = new Map(result?.audit.items.map((item) => [item.title, item]));
  expect(items.get("高可信")).toMatchObject({
    tier: "high",
    reasons: [],
    confidence: 0.8,
    salience: 0.8,
    verdict: "pass",
    reasonCode: "none",
    evidence: "grounded",
    hidden: false,
  });
  expect(items.get("低置信")?.reasons).toContain("confidence_below:0.550");
  expect(items.get("P3")?.reasons).toContain("severity_excluded:P3");
  expect(items.get("可维护")?.reasons).toContain("category_excluded:可维护");
  expect(items.get("无裁决")).toMatchObject({
    verdict: "missing",
    reasonCode: null,
    reasons: ["verification_missing"],
  });
  expect(items.get("价值类原因")?.reasons).toContain("reason_code:low_salience");
  expect(items.get("低显著")?.reasons).toContain("salience_below:0.400");
  // 证据接地只记录，不参与高可信判定
  expect(items.get("证据未接地")).toMatchObject({
    tier: "high",
    reasons: [],
    evidence: "unverified",
  });
  // shadow：全部保留
  expect(result?.kept).toHaveLength(8);
  expect(result?.hidden).toHaveLength(0);
});

test("trust tier：enforce 仅在呈现层隐藏 standard，保留 high 与审计字段", () => {
  const high = finding({ id: "F001", line: 1, title: "高可信" });
  const standard = finding({ id: "F002", line: 2, title: "价值类原因" });
  const metadataByMergeKey = new Map<string, VerificationMetadata>([
    [key(high), metadata()],
    [key(standard), metadata({ reasonCode: "generic_advice", salience: 0.4 })],
  ]);
  const result = applyTrustTier({
    findings: [high, standard],
    metadataByMergeKey,
    limits: { ...defaultTrust, mode: "enforce" },
  });
  expect(result?.kept.map((item) => item.id)).toEqual(["F001"]);
  expect(result?.hidden.map((item) => item.id)).toEqual(["F002"]);
  expect(result?.audit).toMatchObject({ mode: "enforce", total: 2, high: 1, standard: 1, hidden: 1 });
  expect(result?.audit.items[1]).toMatchObject({
    id: "F002",
    tier: "standard",
    hidden: true,
    verdict: "pass",
    reasonCode: "generic_advice",
  });
});

test("trust tier：跨片证据状态合并取更强状态", () => {
  const merged = mergeEvidenceStatusByKey([
    new Map([["a", "unverifiable" as const], ["b", "unverified" as const]]),
    new Map([["a", "grounded" as const], ["b", "grounded" as const], ["c", "unverified" as const]]),
    undefined,
  ]);
  expect(merged.get("a")).toBe("grounded");
  expect(merged.get("b")).toBe("grounded");
  expect(merged.get("c")).toBe("unverified");
});
