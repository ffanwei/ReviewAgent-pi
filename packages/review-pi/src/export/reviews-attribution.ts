import type { Finding } from "../contracts/finding.js";
import type { SkillAttribution } from "../contracts/run.js";
import { findingMergeKey } from "../finding/finding-key.js";
import { extractRuleId } from "../finding/rule-id.js";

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
  /** 规则 Skill 命中的 `规则ID：<数字>` 标记（B-03）；非规则来源或无标记时缺席 */
  readonly ruleId?: string;
  /** MR 分片来源（ADR-0152）：片号（`shards/sNN` 的 N）；单遍缺席 */
  readonly shard?: number;
  /** Repo 组来源（ADR-0152）：组目录 slug（`groups/<slug>`）；MR 缺席 */
  readonly group?: string;
  /** Repo 组尝试序号（`attempt-<NN>`）；MR 缺席 */
  readonly attempt?: number;
}

/** 任务级 `reviews_all.json` 的单元来源（ADR-0152） */
export interface FindingOrigin {
  readonly shard?: number;
  readonly group?: string;
  readonly attempt?: number;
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
      attribution.ruleSkillName !== undefined ? extractRuleId(finding.rule) : null;
    return {
      ...finding,
      ...(attribution.skillName !== undefined ? { skillName: attribution.skillName } : {}),
      ...(attribution.ruleSkillName !== undefined
        ? { ruleSkillName: attribution.ruleSkillName }
        : {}),
      ...(ruleId !== null ? { ruleId } : {}),
    };
  });
  // 表非空但没有一条命中时也返回原数组，保持引用与字节稳定。
  return attributed ? decorated : findings;
}

/**
 * 按内容键附加任务级来源（ADR-0152）：`reviews_all.json` 的每条 finding 用
 * `shard`（MR 分片）或 `group` / `attempt`（Repo 组）回答「来自哪个单元」。
 *
 * 合并会把同一条 finding 从多个单元折叠成一条，调用方按单元执行顺序构造
 * first-wins 映射即可；未命中的 finding 原样保留。
 */
export function attachOrigins(
  findings: readonly ReviewsFinding[],
  originByMergeKey: ReadonlyMap<string, FindingOrigin> | undefined,
): readonly ReviewsFinding[] {
  if (originByMergeKey === undefined || originByMergeKey.size === 0) {
    return findings;
  }
  let attributed = false;
  const decorated = findings.map((finding): ReviewsFinding => {
    const origin = originByMergeKey.get(findingMergeKey(finding));
    if (origin === undefined) {
      return finding;
    }
    attributed = true;
    return {
      ...finding,
      ...(origin.shard !== undefined ? { shard: origin.shard } : {}),
      ...(origin.group !== undefined ? { group: origin.group } : {}),
      ...(origin.attempt !== undefined ? { attempt: origin.attempt } : {}),
    };
  });
  return attributed ? decorated : findings;
}
