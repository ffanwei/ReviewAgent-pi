// 通用检视建议类抑制（MR + repo）。
//
// 只作用于**通用检视**的 findings；规则 Skill 的候选在
// `agent-review-loop` 里是在本过滤器之前单独标记来源的，因此天然豁免。
//
// 抑制是**呈现层**语义：被抑制的 finding 仍进入 `reviews_all.json`（全量
// 真源），只在中文 tips / MCP 上报里隐藏；与 confidence / severity 过滤
// 的既有口径一致。
//
// 判定是纯确定性的：命中任一 suppress 规则的 severity 且类别命中
// （rule.categories 空 = 不按类别限制）；规则之间是 OR。不按标题关键词
// 猜测“建议 / 可以 / 考虑”，避免误杀真实缺陷。

import type { GenericReviewSuppressionRecord } from "../contracts/run.js";
import type { GenericReviewLimits } from "./config-limits.js";

export interface GenericReviewFilterResult<T> {
  readonly kept: readonly T[];
  /** 命中抑制策略、只从呈现层隐藏的条目（仍保留在全量真源里） */
  readonly suppressed: readonly T[];
  /** 策略存在且至少声明了一个 severity 时返回；0 条抑制也留痕 */
  readonly suppression?: GenericReviewSuppressionRecord;
}

interface CandidateShape {
  readonly severity?: unknown;
  readonly category?: unknown;
}

/** 模型偶发的非 canonical 中文类别别名：匹配配置规则时按 canonical 类别处理。 */
const CATEGORY_ALIASES: Readonly<Record<string, string>> = {
  可维护性: "可维护",
};

function canonicalCategory(category: string): string {
  return CATEGORY_ALIASES[category] ?? category;
}

function readShape(item: unknown): CandidateShape {
  return typeof item === "object" && item !== null ? (item as CandidateShape) : {};
}

/**
 * 过滤通用检视 findings。`rules` 为「severity × category」规则列表：
 * 命中任一规则即抑制；单条规则 `severities` 为空 = 该规则不生效，
 * `categories` 为空 = 不限类别。`rules` 为空 = 不过滤。
 */
export function filterGenericSuggestions<T>(
  items: readonly T[],
  policy: GenericReviewLimits | undefined,
): GenericReviewFilterResult<T> {
  const rules = policy?.suppress.rules ?? [];
  const compiled = rules
    .filter((rule) => rule.severities.length > 0)
    .map((rule) => ({
      severities: new Set<string>(rule.severities),
      categories: new Set<string>(rule.categories),
    }));
  if (compiled.length === 0) {
    return { kept: items, suppressed: [] };
  }
  const bySeverity: Record<string, number> = {};
  const byCategory: Record<string, number> = {};
  const kept: T[] = [];
  const suppressed: T[] = [];
  let dropped = 0;

  for (const item of items) {
    const shape = readShape(item);
    const severity = typeof shape.severity === "string" ? shape.severity : "";
    const category = typeof shape.category === "string" ? shape.category : "";
    const canonical = canonicalCategory(category);
    const hit = compiled.some(
      (rule) =>
        rule.severities.has(severity) &&
        (rule.categories.size === 0 || rule.categories.has(canonical)),
    );
    if (!hit) {
      kept.push(item);
      continue;
    }
    suppressed.push(item);
    dropped += 1;
    bySeverity[severity] = (bySeverity[severity] ?? 0) + 1;
    const bucket = category === "" ? "(missing)" : category;
    byCategory[bucket] = (byCategory[bucket] ?? 0) + 1;
  }

  return {
    kept,
    suppressed,
    suppression: {
      policy: {
        rules: rules.map((rule) => ({
          severities: [...rule.severities],
          categories: [...rule.categories],
        })),
      },
      dropped,
      bySeverity,
      byCategory,
    },
  };
}

/** 多轮 / 主链 + 补漏的留痕合并；null/undefined 视为无策略 */
export function mergeGenericReviewSuppressions(
  left: GenericReviewSuppressionRecord | undefined,
  right: GenericReviewSuppressionRecord | undefined,
): GenericReviewSuppressionRecord | undefined {
  if (left === undefined) {
    return right;
  }
  if (right === undefined) {
    return left;
  }
  const bySeverity: Record<string, number> = { ...left.bySeverity };
  for (const [key, value] of Object.entries(right.bySeverity)) {
    bySeverity[key] = (bySeverity[key] ?? 0) + value;
  }
  const byCategory: Record<string, number> = { ...left.byCategory };
  for (const [key, value] of Object.entries(right.byCategory)) {
    byCategory[key] = (byCategory[key] ?? 0) + value;
  }
  return {
    policy: left.policy,
    dropped: left.dropped + right.dropped,
    bySeverity,
    byCategory,
  };
}
