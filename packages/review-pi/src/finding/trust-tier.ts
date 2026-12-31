// 呈现层高可信分层（RQ-25 TODO-3）。
//
// 只产出「呈现层保留 / 隐藏」的判定与审计；不修改 official findings
// （`reviews_all.json` 仍由上游选择层决定）。缺省 mode=off，行为为零变化。
// 判定规则见 TrustTierLimits 注释；证据接地只记录进审计，不参与判定。

import type { Finding } from "../contracts/finding.js";
import type {
  TrustTierAudit,
  TrustTierItemAudit,
  VerificationMetadata,
} from "../contracts/verification.js";
import type { EvidenceGroundingStatus } from "../gate/evidence-grounding.js";
import type { FindingSelectionLimits } from "../shared/config-limits.js";
import { findingContentKey } from "./finding-key.js";

type TrustTierLimits = FindingSelectionLimits["trustTier"];

export interface TrustTierEvaluation {
  /** 呈现层保留的 findings（shadow = 全部；enforce = 仅 high） */
  readonly kept: readonly Finding[];
  /** 呈现层隐藏的 findings（仅 enforce 的 standard；shadow 为空） */
  readonly hidden: readonly Finding[];
  readonly audit: TrustTierAudit;
}

export interface TrustTierInput {
  readonly findings: readonly Finding[];
  readonly metadataByMergeKey: ReadonlyMap<string, VerificationMetadata>;
  readonly limits: TrustTierLimits;
  readonly evidenceStatusByKey?: ReadonlyMap<string, EvidenceGroundingStatus>;
}

/**
 * 评估 trust tier；`mode="off"` 返回 undefined（调用方不写审计、不做过滤）。
 * 注意：`requireVerified=true` 且 Phase 6 未启用时，调用方应视为本层不生效
 * （fail-open），不要把所有 finding 都判成 standard。
 */
export function applyTrustTier(input: TrustTierInput): TrustTierEvaluation | undefined {
  const { limits } = input;
  if (limits.mode === "off") {
    return undefined;
  }
  const mode: "shadow" | "enforce" = limits.mode;
  const kept: Finding[] = [];
  const hidden: Finding[] = [];
  const items: TrustTierItemAudit[] = [];
  let highCount = 0;

  for (const finding of input.findings) {
    const key = findingContentKey(finding);
    const metadata = input.metadataByMergeKey.get(key);
    const reasons: string[] = [];
    if (finding.confidence < limits.minConfidence) {
      reasons.push(`confidence_below:${finding.confidence.toFixed(3)}`);
    }
    if (limits.severities.length > 0 && !limits.severities.includes(finding.severity)) {
      reasons.push(`severity_excluded:${finding.severity}`);
    }
    if ((limits.excludeCategories as readonly string[]).includes(finding.category)) {
      reasons.push(`category_excluded:${finding.category}`);
    }
    if (limits.requireVerified) {
      if (metadata === undefined) {
        reasons.push("verification_missing");
      } else if (!metadata.pass) {
        reasons.push(`verification_rejected:${metadata.reasonCode}`);
      }
    }
    if (
      metadata !== undefined &&
      limits.allowedReasonCodes.length > 0 &&
      !limits.allowedReasonCodes.includes(metadata.reasonCode)
    ) {
      reasons.push(`reason_code:${metadata.reasonCode}`);
    }
    const salience = metadata?.salience ?? finding.confidence;
    if (salience < limits.minSalience) {
      reasons.push(`salience_below:${salience.toFixed(3)}`);
    }
    const tier: "high" | "standard" = reasons.length === 0 ? "high" : "standard";
    if (tier === "high") {
      highCount += 1;
    }
    const hide = mode === "enforce" && tier === "standard";
    if (hide) {
      hidden.push(finding);
    } else {
      kept.push(finding);
    }
    items.push({
      id: finding.id,
      file: finding.file,
      line: finding.line,
      title: finding.title,
      tier,
      reasons,
      confidence: finding.confidence,
      salience: Number(salience.toFixed(4)),
      verdict:
        metadata === undefined ? "missing" : metadata.pass ? "pass" : "fail",
      reasonCode: metadata?.reasonCode ?? null,
      evidence: input.evidenceStatusByKey?.get(key) ?? "not_checked",
      hidden: hide,
    });
  }

  const standardCount = input.findings.length - highCount;
  const audit: TrustTierAudit = {
    mode,
    total: input.findings.length,
    high: highCount,
    standard: standardCount,
    hidden: hidden.length,
    items,
  };
  return { kept, hidden, audit };
}

const EVIDENCE_RANK: Readonly<Record<EvidenceGroundingStatus, number>> = {
  grounded: 3,
  unverified: 2,
  unverifiable: 1,
};

/** 跨片合并证据状态：同一内容键取更强状态（grounded > unverified > unverifiable）。 */
export function mergeEvidenceStatusByKey(
  maps: readonly (ReadonlyMap<string, EvidenceGroundingStatus> | undefined)[],
): ReadonlyMap<string, EvidenceGroundingStatus> {
  const merged = new Map<string, EvidenceGroundingStatus>();
  for (const map of maps) {
    if (map === undefined) {
      continue;
    }
    for (const [key, status] of map) {
      const existing = merged.get(key);
      if (existing === undefined || EVIDENCE_RANK[status] > EVIDENCE_RANK[existing]) {
        merged.set(key, status);
      }
    }
  }
  return merged;
}
