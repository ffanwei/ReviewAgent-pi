import type { Finding } from "../contracts/finding.js";
import type { SkillAttribution } from "../contracts/run.js";
import { findingMergeKey } from "../finding/finding-key.js";
import { normalizeRuleId } from "../finding/rule-id.js";

/**
 * `reviews_all.json` 的 Finding 附加 skill 归属键（ADR-0145）。
 *
 * 只加在导出层，不改 `Finding` 契约：候选流、提示词、请求字节、`run.json`
 * baseline、stdout 与中文 tips 形态均不变。无 skill 归属时**不落键**，因此
 * 不传 skill 的 run 与旧产物逐字节一致。
 */
export interface ReviewsFinding extends Finding {
  /** 流程 Skill 发现者；规则 Skill 发现时为本次第一个流程 Skill（ADR-0144） */
  readonly skillName?: string;
  /** 规则 Skill 发现者；流程 / 主会话发现时缺席 */
  readonly ruleSkillName?: string;
  /** 规则 Skill 命中规则 id（`finding.rule` 归一化）；非规则来源或空值缺席 */
  readonly ruleId?: string;
}

/**
 * 按内容键（与分片合并、候选门同源）给 findings 附加 skill 归属。
 *
 * 分片聚合会把 id 重编号成 `F001…`，所以不能用 id 前缀判断来源；内容键
 * `(file, line, title)` 跨重编号稳定。未命中的 finding 原样返回。
 */
export function attachSkillAttribution(
  findings: readonly Finding[],
  skillByMergeKey: ReadonlyMap<string, SkillAttribution> | undefined,
): readonly ReviewsFinding[] {
  if (skillByMergeKey === undefined || skillByMergeKey.size === 0) {
    return findings;
  }
  let attributed = false;
  const decorated = findings.map((finding): ReviewsFinding => {
    const attribution = skillByMergeKey.get(findingMergeKey(finding));
    if (attribution === undefined) {
      return finding;
    }
    attributed = true;
    const ruleId =
      attribution.ruleSkillName !== undefined ? normalizeRuleId(finding.rule) : "";
    return {
      ...finding,
      ...(attribution.skillName !== undefined ? { skillName: attribution.skillName } : {}),
      ...(attribution.ruleSkillName !== undefined
        ? { ruleSkillName: attribution.ruleSkillName }
        : {}),
      ...(ruleId !== "" ? { ruleId } : {}),
    };
  });
  // 表非空但没有一条命中时也返回原数组，保持引用与字节稳定。
  return attributed ? decorated : findings;
}
