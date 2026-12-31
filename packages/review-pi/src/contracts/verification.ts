import type { Finding } from "./finding.js";

/** Phase 6 反驳式核验的 reasonCode 枚举（ADR-0157）。 */
export const VERIFICATION_REASON_CODES = [
  "none",
  "wrong_claim",
  "impossible_failure_path",
  "evidence_insufficient",
  "out_of_hunk",
  "not_introduced",
  "generic_advice",
  "style_nit",
  "duplicate_root_cause",
  "low_salience",
] as const;

export type VerificationReasonCode = (typeof VERIFICATION_REASON_CODES)[number];

/** 事实/来源不成立原因（P/B 档；recall 档不含 not_introduced）。 */
export const FACT_REASON_CODES = [
  "wrong_claim",
  "impossible_failure_path",
  "evidence_insufficient",
  "out_of_hunk",
  "not_introduced",
] as const;

export type VerificationDepth = "light" | "deep";

export interface VerificationMetadata {
  readonly verified: true;
  readonly pass: boolean;
  readonly reason: string;
  readonly reasonCode: VerificationReasonCode;
  readonly counterEvidence: readonly string[];
  readonly salience?: number;
  readonly duplicateOf?: string;
  readonly verificationDepth: VerificationDepth;
}

/**
 * 逐候选裁决留痕（ADR-0157 诊断持久化）：每个进入 Phase 6 的候选一条，
 * 含候选定位与裁决结果，供离线分析 dropped TP / 校准 salience，不必重放 session。
 * `pass` 是规范化后的生效裁决；`coerced` 表示模型给出 pass=false 但被
 * 低价值/recall 保护规则改写为 pass=true；`synthetic` 表示模型缺失裁决时默认 KEEP。
 */
export interface VerificationVerdictRecord {
  readonly id: string;
  readonly round: number;
  readonly shard?: number;
  readonly file: string;
  readonly line: number;
  readonly title: string;
  readonly severity: string;
  readonly category: string;
  readonly rule: string;
  readonly confidence?: number;
  readonly pass: boolean;
  readonly reason: string;
  readonly reasonCode: VerificationReasonCode;
  readonly counterEvidence: readonly string[];
  readonly salience?: number;
  readonly duplicateOf?: string;
  readonly verificationDepth: VerificationDepth;
  readonly coerced?: true;
  readonly synthetic?: true;
}

/** 验证阶段审计（内部元数据，不进公开 Finding）。 */
export interface VerificationAudit {
  readonly contextMode: "clean-pack" | "history";
  readonly rejectPolicy?: "shadow" | "enforce";
  readonly contextTruncated: boolean;
  readonly budgetExhausted: boolean;
  readonly candidates: number;
  readonly light: number;
  readonly deep: number;
  readonly toolBudget: number;
  readonly toolCalls: number;
  /** 逐候选裁决明细（含被拦截/未进入 findings 的候选）。 */
  readonly verdicts: readonly VerificationVerdictRecord[];
}

export interface FindingSelectionAudit {
  readonly mode: "shadow" | "enforce";
  readonly reviewPriority: string;
  readonly total: number;
  readonly selected: number;
  readonly dropped: number;
  readonly droppedTpNote?: string;
  readonly keptUnverified: number;
  readonly unverifiedItems: readonly {
    readonly id: string;
    readonly file: string;
    readonly line: number;
    readonly title: string;
  }[];
  readonly droppedItems: readonly {
    readonly id: string;
    readonly file: string;
    readonly line: number;
    readonly title: string;
    readonly reason: string;
    readonly score: number;
  }[];
}

export interface FindingSelectionResult {
  readonly selected: readonly Finding[];
  readonly dropped: readonly {
    readonly finding: Finding;
    readonly reason: string;
    readonly score: number;
  }[];
  readonly audit: FindingSelectionAudit;
}

/**
 * 呈现层高可信分层审计（RQ-25 TODO-3）：只在 `trustTier.mode != "off"` 且开关
 * 可判定（Phase 6 已启用，见 TrustTierLimits）时出现。`items` 覆盖本层看到的
 * 全部 official findings（`reviews_all` 口径），逐条记录 tier / 原因 / 信号。
 */
export interface TrustTierItemAudit {
  readonly id: string;
  readonly file: string;
  readonly line: number;
  readonly title: string;
  readonly tier: "high" | "standard";
  /** 未通过高可信门的原因（high 为空数组） */
  readonly reasons: readonly string[];
  readonly confidence: number;
  /** 有效 salience = Phase 6 verdict salience，无 verdict 时回退 confidence */
  readonly salience: number;
  readonly verdict: "pass" | "fail" | "missing";
  readonly reasonCode: VerificationReasonCode | null;
  /** 证据接地结果：只记录，不参与高可信判定 */
  readonly evidence: "grounded" | "unverified" | "unverifiable" | "not_checked";
  /** enforce 下是否被呈现层隐藏（shadow 恒 false） */
  readonly hidden: boolean;
}

export interface TrustTierAudit {
  readonly mode: "shadow" | "enforce";
  readonly total: number;
  readonly high: number;
  readonly standard: number;
  readonly hidden: number;
  readonly items: readonly TrustTierItemAudit[];
}
