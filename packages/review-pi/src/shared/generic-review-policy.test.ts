import { expect, test } from "vitest";

import { DEFAULT_LIMITS } from "./config-limits.js";
import {
  filterGenericSuggestions,
  mergeGenericReviewSuppressions,
} from "./generic-review-policy.js";

const POLICY = {
  suppress: {
    rules: [
      { severities: ["P3"] as const, categories: ["可维护", "可读性"] as const },
    ],
  },
};

test("命中任一规则的 severity + category 才丢弃；P3 安全类保留", () => {
  const out = filterGenericSuggestions(
    [
      { id: "A", severity: "P3", category: "可维护" },
      { id: "B", severity: "P3", category: "安全" },
      { id: "C", severity: "P2", category: "可维护" },
      { id: "D", severity: "P3", category: "可读性" },
    ],
    POLICY,
  );
  expect(out.kept.map((item) => item.id)).toEqual(["B", "C"]);
  expect(out.suppressed.map((item) => item.id)).toEqual(["A", "D"]);
  expect(out.suppression).toMatchObject({
    dropped: 2,
    bySeverity: { P3: 2 },
    byCategory: { 可维护: 1, 可读性: 1 },
  });
});

test("多规则按 OR 合并，可分别为不同 severity 配不同类别", () => {
  const out = filterGenericSuggestions(
    [
      { id: "A", severity: "P3", category: "可读性" },
      { id: "B", severity: "P2", category: "可维护" },
      { id: "C", severity: "P2", category: "可读性" },
      { id: "D", severity: "P3", category: "可维护" },
    ],
    {
      suppress: {
        rules: [
          { severities: ["P3"], categories: ["可读性"] },
          { severities: ["P2"], categories: ["可维护"] },
        ],
      },
    },
  );
  expect(out.kept.map((item) => item.id)).toEqual(["C", "D"]);
  expect(out.suppressed.map((item) => item.id)).toEqual(["A", "B"]);
});

test("规则内 categories 为空 = 不限类别；severities 为空 = 该规则不生效", () => {
  const bySeverity = filterGenericSuggestions(
    [{ id: "A", severity: "P3", category: "安全" }],
    { suppress: { rules: [{ severities: ["P3"], categories: [] }] } },
  );
  expect(bySeverity.kept).toEqual([]);

  const disabled = filterGenericSuggestions(
    [{ id: "A", severity: "P3", category: "可维护" }],
    { suppress: { rules: [{ severities: [], categories: ["可维护"] }] } },
  );
  expect(disabled.kept).toEqual([{ id: "A", severity: "P3", category: "可维护" }]);
  expect(disabled.suppression).toBeUndefined();
});

const SUPPRESSION_SAMPLES = [
  { id: "A", severity: "P3", category: "可测试性" },
  { id: "B", severity: "P0", category: "可测试性" },
  { id: "C", severity: "P2", category: "可读性" },
  { id: "D", severity: "P3", category: "可读性" },
  { id: "E", severity: "P2", category: "可维护" },
];

test("缺省策略（ADR-0140 修订 2026-12-29）：抑制 P3 可读性/可维护", () => {
  expect(DEFAULT_LIMITS.genericReview.suppress.rules).toEqual([
    { severities: ["P3"], categories: ["可读性", "可维护"] },
  ]);
  const out = filterGenericSuggestions(SUPPRESSION_SAMPLES, DEFAULT_LIMITS.genericReview);
  expect(out.kept.map((item) => item.id)).toEqual(["A", "B", "C", "E"]);
  expect(out.suppressed.map((item) => item.id)).toEqual(["D"]);
  expect(out.suppression).toMatchObject({
    dropped: 1,
    bySeverity: { P3: 1 },
    byCategory: { 可读性: 1 },
  });
});

test("类别别名：可维护性按可维护匹配缺省规则", () => {
  const out = filterGenericSuggestions(
    [
      { id: "A", severity: "P3", category: "可维护性" },
      { id: "B", severity: "P2", category: "可维护性" },
    ],
    DEFAULT_LIMITS.genericReview,
  );
  expect(out.kept.map((item) => item.id)).toEqual(["B"]);
  expect(out.suppressed.map((item) => item.id)).toEqual(["A"]);
});

test("显式规则：可测试性全等级抑制、可读性只抑制 P3（2026-12-08 至 2026-12-25 的缺省值）", () => {
  const out = filterGenericSuggestions(SUPPRESSION_SAMPLES, {
    suppress: {
      rules: [
        { severities: ["P0", "P1", "P2", "P3"], categories: ["可测试性"] },
        { severities: ["P3"], categories: ["可读性"] },
      ],
    },
  });
  expect(out.kept.map((item) => item.id)).toEqual(["C", "E"]);
  expect(out.suppressed.map((item) => item.id)).toEqual(["A", "B", "D"]);
  expect(out.suppression).toMatchObject({
    dropped: 3,
    bySeverity: { P3: 2, P0: 1 },
  });
});

test("多轮 / 补漏留痕可合并", () => {
  const left = filterGenericSuggestions(
    [{ id: "A", severity: "P3", category: "可维护" }],
    POLICY,
  ).suppression;
  const right = filterGenericSuggestions(
    [{ id: "B", severity: "P3", category: "可读性" }],
    POLICY,
  ).suppression;
  expect(mergeGenericReviewSuppressions(left, right)).toMatchObject({
    dropped: 2,
    bySeverity: { P3: 2 },
    byCategory: { 可维护: 1, 可读性: 1 },
  });
});
