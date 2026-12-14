import type { Finding } from "../contracts/finding.js";
import type { SkillAttribution } from "../contracts/run.js";
import { findingMergeKey } from "../run/findings-merge.js";
import type { AgentReviewLevel } from "../mcp/task-tools.js";
import { formatTipBlocksPair } from "./tip-format.js";
import type { ReviewTipLike } from "./presentation-projection.js";

/**
 * 12 键中文意见的共享投影（ADR-0152）。
 *
 * 片级 MCP 报文（`report-payload`）、任务级 `reviews_submit.json` /
 * `reviews_eval.json`（`submit-document`）与收尾 tips（`unified-tips`）必须
 * 逐字段同形——同一条 finding 无论从哪条路径落盘，`id` / `severity` /
 * `level` / `confidence` / skill 归属都不允许分叉。本模块是唯一投影点。
 */

/**
 * `severity` → 工具 `level`（Q18：按工具契约用满四档——P3 是建议级）。
 * ADR-0052 起，本地 tips 的 `severity` 也用同一套四档映射（P3→Suggestion），
 * 统一 tips 的 `severity` 与 `level` **同值**。
 */
export const LEVEL_BY_SEVERITY: Readonly<Record<Finding["severity"], AgentReviewLevel>> = {
  P0: "Fatal",
  P1: "Major",
  P2: "Minor",
  P3: "Suggestion",
};

/** tips 四档 severity（ADR-0052：与平台 `level` 同值，P3 = Suggestion） */
export const TIP_SEVERITY_BY_CODE: Readonly<Record<Finding["severity"], string>> = {
  P0: "Fatal",
  P1: "Major",
  P2: "Minor",
  P3: "Suggestion",
};

/** confidence 分档阈值（ADR-0052：≥0.7 High、≥0.5 Medium、其余 Low；非有限数按 Low） */
export const CONFIDENCE_HIGH_MIN = 0.7;
export const CONFIDENCE_MEDIUM_MIN = 0.5;

/**
 * 语义字段全集（mrReviewResult 与 tips 共用；ADR-0090 起直接来自 `Finding.tips`）：
 * `source` / `ruleId` 聚合重编号后无法从 merged finding 重推导，仍在此登记。
 */
export interface SemanticTipEntry {
  readonly review: string;
  readonly suggestion: string;
  readonly category: string;
  readonly subcategory: string;
  /**
   * 判据来源：规则会话（rule-reviewer）、流程 Skill（flow-reviewer）还是
   * 主会话（common-reviewer）。MCP 另用 `skillName` / `ruleSkillName` 表达
   * 具体来源（ADR-0144）。
   */
  readonly source: "rule-reviewer" | "flow-reviewer" | "common-reviewer";
  /** 规则会话产出且命中 `规则ID：<数字>` 标记才带数字，否则空串（B-03） */
  readonly ruleId: string;
}

/** confidence 0–1 → High/Medium/Low（ADR-0052 阈值；不编高置信） */
export function confidenceOf(value: number): string {
  if (!Number.isFinite(value)) {
    return "Low";
  }
  if (value >= CONFIDENCE_HIGH_MIN) {
    return "High";
  }
  if (value >= CONFIDENCE_MEDIUM_MIN) {
    return "Medium";
  }
  return "Low";
}

export interface ToReviewTipOptions {
  /** Skill 来源（ADR-0133 / ADR-0144）：命中时带 `skillName` / `ruleSkillName` */
  readonly attribution?: SkillAttribution;
  /** 附带内容键 `(file,line,title)`（submit 用；eval 投影会剥掉） */
  readonly includeMergeKey?: boolean;
}

/**
 * merged finding + 语义登记 → 12 键 tip（确定性，无 I/O）。
 * `code` 允许空串（ADR-0017 老契约）；四段式 Markdown 在此一次成形。
 */
export function toReviewTip(
  finding: Finding,
  entry: SemanticTipEntry,
  code: string,
  options: ToReviewTipOptions = {},
): ReviewTipLike {
  const formatted = formatTipBlocksPair(entry.review, entry.suggestion);
  const attribution = options.attribution;
  return {
    id: finding.id,
    code,
    review: formatted.review,
    suggestion: formatted.suggestion,
    category: entry.category,
    subcategory: entry.subcategory,
    severity: TIP_SEVERITY_BY_CODE[finding.severity],
    level: LEVEL_BY_SEVERITY[finding.severity],
    ruleId: entry.ruleId,
    lineNum: finding.line,
    source: entry.source,
    confidence: confidenceOf(finding.confidence),
    ...(attribution?.skillName !== undefined ? { skillName: attribution.skillName } : {}),
    ...(attribution?.ruleSkillName !== undefined
      ? { ruleSkillName: attribution.ruleSkillName }
      : {}),
    ...(options.includeMergeKey === true ? { mergeKey: findingMergeKey(finding) } : {}),
  };
}
