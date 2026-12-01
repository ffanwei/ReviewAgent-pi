import { expect, test } from "vitest";

import { DEFAULT_LIMITS } from "./config-limits.js";
import {
  filterGenericSuggestions,
  mergeGenericReviewSuppressions,
} from "./generic-review-policy.js";

const POLICY = {
  suppress: {
    severities: ["P3"] as const,
    categories: ["可维护", "可读性"] as const,
  },
};

test("命中 severity + category 才丢弃；P3 安全类保留", () => {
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

test("categories 为空 = 只按 severity 压；severities 为空 = 不过滤", () => {
  const bySeverity = filterGenericSuggestions(
    [{ id: "A", severity: "P3", category: "安全" }],
    { suppress: { severities: ["P3"], categories: [] } },
  );
  expect(bySeverity.kept).toEqual([]);

  const off = filterGenericSuggestions(
    [{ id: "A", severity: "P3", category: "可维护" }],
    { suppress: { severities: [], categories: ["可维护"] } },
  );
  expect(off.kept).toEqual([{ id: "A", severity: "P3", category: "可维护" }]);
  expect(off.suppression).toBeUndefined();
});

test("缺省策略压 P2/P3 三软类别，P1 及以上保留（ADR-0128）", () => {
  const out = filterGenericSuggestions(
    [
      { id: "A", severity: "P3", category: "可维护" },
      { id: "B", severity: "P2", category: "可读性" },
      { id: "C", severity: "P2", category: "可测试性" },
      { id: "D", severity: "P1", category: "可维护" },
      { id: "E", severity: "P2", category: "可靠性" },
    ],
    DEFAULT_LIMITS.genericReview,
  );
  expect(out.kept.map((item) => item.id)).toEqual(["D", "E"]);
  expect(out.suppressed.map((item) => item.id)).toEqual(["A", "B", "C"]);
  expect(out.suppression).toMatchObject({
    dropped: 3,
    bySeverity: { P2: 2, P3: 1 },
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
