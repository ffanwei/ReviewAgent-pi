import { describe, expect, test } from "vitest";
import type { Finding } from "../contracts/finding.js";
import type { VerificationMetadata } from "../contracts/verification.js";
import { findingMergeKey } from "./finding-key.js";
import { DEFAULT_REVIEW_RUNTIME } from "../shared/review-runtime.js";
import {
  applyFindingSelection,
  buildVerificationPack,
  computeVerificationDepth,
  mergeVerificationMetadata,
} from "./selection.js";

const verificationLimits = DEFAULT_REVIEW_RUNTIME.limits.verification;
const selectionLimits = DEFAULT_REVIEW_RUNTIME.limits.findingSelection;

const DIFF = [
  "diff --git a/src/Foo.java b/src/Foo.java",
  "--- a/src/Foo.java",
  "+++ b/src/Foo.java",
  "@@ -1,2 +1,2 @@",
  "-old",
  "+new",
  "diff --git a/src/Bar.java b/src/Bar.java",
  "--- a/src/Bar.java",
  "+++ b/src/Bar.java",
  "@@ -4,1 +4,1 @@",
  "-x",
  "+y",
].join("\n");

function finding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: "F001",
    severity: "P1",
    category: "可靠性",
    file: "src/Foo.java",
    line: 10,
    title: "空指针解引用",
    description: "用户对象可能为 null。",
    evidence: ["src/Foo.java:10 user.getName()"],
    rule: "CORRECTNESS-001",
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
    verificationDepth: "deep",
    ...overrides,
  };
}

describe("ADR-0157 分层核验与选择层（纯函数）", () => {
  test("computeVerificationDepth：仅 P2/P3 + 非高风险 + 直引 hunk + 非 High 风险可走 light", () => {
    const lightCandidate = {
      id: "F001",
      severity: "P2",
      category: "可维护",
      file: "src/Foo.java",
      line: 10,
      evidence: ["src/Foo.java:10 new"],
      rule: "MAINT-001",
      confidence: 0.8,
    };
    expect(computeVerificationDepth(lightCandidate, verificationLimits, "Low")).toBe("light");
    expect(computeVerificationDepth(lightCandidate, verificationLimits, "High")).toBe("deep");
    expect(
      computeVerificationDepth({ ...lightCandidate, severity: "P1" }, verificationLimits, "Low"),
    ).toBe("deep");
    expect(
      computeVerificationDepth({ ...lightCandidate, category: "安全" }, verificationLimits, "Low"),
    ).toBe("deep");
    expect(
      computeVerificationDepth({ ...lightCandidate, confidence: 0.7 }, verificationLimits, "Low"),
    ).toBe("deep");
    expect(
      computeVerificationDepth(
        {
          ...lightCandidate,
          evidence: ["src/Foo.java:10 new", "src/Bar.java:4 y"],
        },
        verificationLimits,
        "Low",
      ),
    ).toBe("deep");
  });

  test("buildVerificationPack：不含 tips、只带候选文件 hunk、超限标 contextTruncated", () => {
    const candidate = {
      id: "F001",
      severity: "P2",
      category: "可维护",
      file: "src/Foo.java",
      line: 10,
      title: "问题",
      description: "说明",
      evidence: ["src/Foo.java:10 new"],
      rule: "MAINT-001",
      confidence: 0.8,
      tips: { review: "SECRET_TIPS_REVIEW", suggestion: "SECRET_TIPS_SUGGESTION", subcategory: "x" },
    };
    const pack = buildVerificationPack({
      candidates: [candidate],
      diff: DIFF,
      round: 1,
      prSummary: "摘要",
      riskClass: "Low",
      phase4Facts: "facts",
      reviewPriority: "precision",
      limits: { ...verificationLimits, contextPackMaxChars: 2_000 },
    });
    expect(pack.packJson).not.toContain("SECRET_TIPS");
    expect(pack.packJson).toContain("src/Foo.java");
    expect(pack.packJson).not.toContain("diff --git a/src/Bar.java");
    expect(pack.depthsById.get("F001")).toBe("light");
    expect(pack.contextTruncated).toBe(false);

    const tiny = buildVerificationPack({
      candidates: [candidate],
      diff: DIFF.repeat(100),
      round: 1,
      reviewPriority: "precision",
      limits: { ...verificationLimits, contextPackMaxChars: 2_000 },
    });
    expect(tiny.packJson.length).toBeLessThanOrEqual(2_000 + 200);
    expect(tiny.contextTruncated).toBe(true);
  });

  test("applyFindingSelection：硬丢、reasonCode 配置丢、精确去重、tie-break 与 unverified 留痕", () => {
    const a = finding({ id: "F001", severity: "P1", confidence: 0.9, title: "A" });
    const b = finding({
      id: "F002",
      severity: "P2",
      file: "src/Bar.java",
      line: 20,
      confidence: 0.7,
      title: "B",
    });
    const c = finding({ id: "F003", severity: "P3", category: "可维护", confidence: 0.5, title: "C" });
    const duplicate = finding({
      id: "F004",
      severity: "P3",
      category: "可维护",
      confidence: 0.4,
      title: "C",
    });

    const meta = new Map<string, VerificationMetadata>([
      [
        findingMergeKey(a),
        metadata({ pass: false, reasonCode: "wrong_claim", salience: 0.2, verificationDepth: "deep" }),
      ],
      [findingMergeKey(b), metadata({ reasonCode: "generic_advice", salience: 0.6 })],
    ]);
    const result = applyFindingSelection({
      findings: [a, b, c, duplicate],
      metadataByMergeKey: meta,
      limits: {
        ...selectionLimits,
        mode: "shadow",
        dropReasonCodes: ["generic_advice", "style_nit"],
      },
      reviewPriority: "precision",
    });
    expect(result.audit.total).toBe(4);
    expect(result.selected.map((item) => item.id)).toEqual(["F003"]);
    expect(result.audit.droppedItems.some((item) => item.reason.startsWith("pass_false"))).toBe(true);
    expect(result.audit.droppedItems.some((item) => item.reason === "reason:generic_advice")).toBe(true);
    expect(result.audit.droppedItems.some((item) => item.reason === "duplicate_key")).toBe(true);
    expect(result.audit.keptUnverified).toBe(1);
  });

  test("applyFindingSelection：默认 dropReasonCodes 为空，不按 generic_advice/style_nit 无条件丢弃", () => {
    expect(selectionLimits.dropReasonCodes).toEqual([]);
    const advice = finding({ id: "F001", title: "泛化建议" });
    const nit = finding({ id: "F002", file: "src/Bar.java", line: 20, title: "风格小问题" });
    const result = applyFindingSelection({
      findings: [advice, nit],
      metadataByMergeKey: new Map([
        [findingMergeKey(advice), metadata({ reasonCode: "generic_advice", salience: 0.3 })],
        [findingMergeKey(nit), metadata({ reasonCode: "style_nit", salience: 0.2 })],
      ]),
      limits: { ...selectionLimits, mode: "shadow", minSalienceByReasonCode: {} },
      reviewPriority: "precision",
    });
    expect(result.selected.map((item) => item.id)).toEqual(["F001", "F002"]);
    expect(result.audit.dropped).toBe(0);
  });

  test("applyFindingSelection：minSalienceByReasonCode 按 reasonCode 条件丢，等于阈值保留", () => {
    const keepAtThreshold = finding({ id: "F001", title: "style-equal" });
    const dropStyle = finding({ id: "F002", file: "src/Bar.java", line: 20, title: "style-low" });
    const dropDuplicate = finding({
      id: "F003",
      severity: "P2",
      file: "src/Baz.java",
      line: 30,
      title: "duplicate-low",
    });
    const keepOtherCode = finding({
      id: "F004",
      severity: "P2",
      file: "src/Qux.java",
      line: 40,
      title: "generic-low",
    });
    const result = applyFindingSelection({
      findings: [keepAtThreshold, dropStyle, dropDuplicate, keepOtherCode],
      metadataByMergeKey: new Map([
        [findingMergeKey(keepAtThreshold), metadata({ reasonCode: "style_nit", salience: 0.25 })],
        [findingMergeKey(dropStyle), metadata({ reasonCode: "style_nit", salience: 0.24 })],
        [
          findingMergeKey(dropDuplicate),
          metadata({ reasonCode: "duplicate_root_cause", salience: 0.29 }),
        ],
        [findingMergeKey(keepOtherCode), metadata({ reasonCode: "generic_advice", salience: 0.29 })],
      ]),
      limits: {
        ...selectionLimits,
        mode: "enforce",
        minSalienceByReasonCode: { style_nit: 0.25, duplicate_root_cause: 0.3 },
      },
      reviewPriority: "precision",
    });
    expect(result.selected.map((item) => item.id)).toEqual(["F001", "F004"]);
    expect(result.audit.droppedItems.some(
      (item) => item.reason === "min_salience_by_reason:style_nit:0.240",
    )).toBe(true);
    expect(result.audit.droppedItems.some(
      (item) => item.reason === "min_salience_by_reason:duplicate_root_cause:0.290",
    )).toBe(true);
  });

  test("applyFindingSelection：minConfidence 置信度门——低于阈值丢弃并审计，等于阈值保留；硬丢优先；缺席不过滤", () => {
    const atThreshold = finding({ id: "F001", title: "at-threshold", confidence: 0.5 });
    const below = finding({
      id: "F002",
      file: "src/Bar.java",
      line: 20,
      title: "below",
      confidence: 0.45,
    });
    const high = finding({
      id: "F003",
      severity: "P2",
      file: "src/Baz.java",
      line: 30,
      title: "high",
      confidence: 0.9,
    });
    const hardDrop = finding({
      id: "F004",
      severity: "P3",
      file: "src/Qux.java",
      line: 40,
      title: "hard-drop",
      confidence: 0.3,
    });
    const base: Omit<Parameters<typeof applyFindingSelection>[0], "minConfidence"> = {
      findings: [atThreshold, below, high, hardDrop],
      metadataByMergeKey: new Map<string, VerificationMetadata>([
        [
          findingMergeKey(hardDrop),
          metadata({ pass: false, reasonCode: "wrong_claim", salience: 0.9 }),
        ],
      ]),
      limits: { ...selectionLimits, mode: "enforce", minSalienceByReasonCode: {} },
      reviewPriority: "precision",
    };

    const gated = applyFindingSelection({ ...base, minConfidence: 0.5 });
    expect(gated.selected.map((item) => item.id).sort()).toEqual(["F001", "F003"]);
    expect(gated.audit.dropped).toBe(2);
    // 事实硬丢先于置信度门：同一条低置信意见的丢弃原因仍是 pass_false。
    expect(gated.audit.droppedItems.map((item) => [item.id, item.reason])).toEqual([
      ["F002", "min_confidence:0.450"],
      ["F004", "pass_false:wrong_claim"],
    ]);

    // 缺席 / 0 = 不过滤（产品缺省 confidence.min = 0）
    for (const open of [applyFindingSelection(base), applyFindingSelection({ ...base, minConfidence: 0 })]) {
      expect(open.selected.map((item) => item.id).sort()).toEqual(["F001", "F002", "F003"]);
      expect(open.audit.dropped).toBe(1);
    }
  });

  test("applyFindingSelection：recall 不硬丢 not_introduced；同键元数据保守合并", () => {
    const f = finding({ id: "F001", title: "A" });
    const merged = mergeVerificationMetadata(
      [
        metadata({ pass: true, salience: 0.2, verificationDepth: "light", counterEvidence: ["a"] }),
        metadata({
          pass: true,
          salience: 0.9,
          verificationDepth: "deep",
          reasonCode: "duplicate_root_cause",
          counterEvidence: ["a", "b"],
        }),
      ],
      "precision",
    );
    expect(merged?.salience).toBe(0.9);
    expect(merged?.verificationDepth).toBe("deep");
    expect(merged?.reasonCode).toBe("duplicate_root_cause");
    expect(merged?.counterEvidence).toEqual(["a", "b"]);

    const key = findingMergeKey(f);
    const recallResult = applyFindingSelection({
      findings: [f],
      metadataByMergeKey: new Map([
        [
          key,
          metadata({
            pass: false,
            reasonCode: "not_introduced",
            salience: 0.5,
          }),
        ],
      ]),
      limits: { ...selectionLimits, mode: "enforce" },
      reviewPriority: "recall",
    });
    expect(recallResult.selected).toHaveLength(1);
  });
});
