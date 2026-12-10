// 跨 skill 候选合并（ADR-0014 决策 9 / ADR-0110 / ADR-0143 / ADR-0144：候选门
// 之前按同根因语义去重）。
//
// 纪律：
// - 主候选默认不被丢弃（`priority: "primary"`）：主会话（Phase 5）的候选流
//   原样保留——F 的改造面只止于「追加 skill 候选」，主路径行为与无 skill 时
//   一致；主候选的同根因键会**占键**，skill 侧重复的那条因此被合并。
// - **Skill 优先**（`priority: "skill"`）：skill 批次按传入顺序先占键，主候选
//   与更晚 skill 的同根因重复被合并；多个 skill 之间第一个批次（以及该批次内
//   最先出现的那条）胜出。调用方把流程 Skill 批次排在规则 Skill 之前，即可
//   得到「流程 > 规则 > 主候选」的优先级（ADR-0144）。
// - **同根因判定 = 同文件、同 category、行号 ±5，且 rule 相同或标题相似度 ≥ 0.5**
//   （与 `finding/finding-key.ts` 的候选门跨轮去重同一口径）。同一位置但语义
//   不同的两条都保留，交给 Phase 6 分别核验。
// - **schema 非法的候选不参与去重**：既不查键也不占键——它要交给候选拦截链
//   以 `SCHEMA_INVALID` 留痕（ADR-0014 决策 9）；
// - **category 先归一**：大小写 / 连字符 / 语义桶写法不同也按同一类别比较，
//   避免同一条缺陷因分类写法不同而逃逸。
import {
  addRootCauseKey,
  hasRootCauseKey,
  type RootCauseCandidate,
} from "../finding/finding-key.js";
import { validateFinding } from "../finding/finding-schema.js";
import { normalizeCategoryValue } from "./candidate-normalize.js";

/** 一个 skill 会话的候选批次（顺序 = CLI 传入顺序） */
export interface SkillCandidateBatch {
  readonly skill: string;
  /** 车道（ADR-0144）：流程 Skill / 规则 Skill；缺席 = 规则 Skill */
  readonly lane?: "flow" | "rule";
  /** 该会话原始产出的候选对象（未经 Schema 校验） */
  readonly candidates: readonly unknown[];
}

export interface MergeSkillCandidatesInput {
  /** 主会话（Phase 5）产出的候选对象 */
  readonly primary: readonly unknown[];
  /** 各 skill 会话产出的候选对象（按 CLI 顺序） */
  readonly batches: readonly SkillCandidateBatch[];
  /**
   * 同根因冲突的优先级：
   * - `"primary"`（缺省）= 主候选先占键，skill 重复被合并（旧行为）；
   * - `"skill"` = skill 先占键（批次按传入顺序），主候选重复被合并。
   *   流程 Skill 批次排在规则 Skill 之前时即「流程 > 规则 > 主候选」。
   */
  readonly priority?: "primary" | "skill";
}

export interface MergeSkillCandidatesOutput {
  /** 合并后的候选流：主候选在前、skill 存活者追加在后（两种优先级同序） */
  readonly candidates: readonly unknown[];
  /** 与 `batches` 一一对应的被合并条数（含批次内更早候选命中的） */
  readonly mergedCounts: readonly number[];
  /** 与 `batches` 一一对应的存活候选（Phase 6 候选清单只列这些） */
  readonly survivingBatches: readonly SkillCandidateBatch[];
  /** `priority: "skill"` 时被 skill 同根因合并掉的主候选条数 */
  readonly mergedPrimaryCount?: number;
}

/**
 * 同根因比较所需的投影；schema 非法候选返回 undefined（不参与去重、不占键）。
 *
 * `category` 走与候选归一入口相同的 `normalizeCategoryValue`：调用方若绕过
 * `normalizeCandidates` 直接合并（或归一前后混用），大小写 / 连字符 / 语义桶
 * 写法不同也不会漏合并。
 */
function rootCandidate(candidate: unknown): RootCauseCandidate | undefined {
  if (validateFinding(candidate).length > 0) {
    return undefined;
  }
  const record = candidate as RootCauseCandidate;
  return {
    file: record.file,
    line: record.line,
    category: normalizeCategoryValue(record.category),
    rule: record.rule,
    title: record.title,
  };
}

export function mergeSkillCandidates(input: MergeSkillCandidatesInput): MergeSkillCandidatesOutput {
  return input.priority === "skill"
    ? mergeWithSkillPriority(input)
    : mergeWithPrimaryPriority(input);
}

/** 旧行为：主候选先占键、永不被丢弃，skill 重复被合并。 */
function mergeWithPrimaryPriority(
  input: MergeSkillCandidatesInput,
): MergeSkillCandidatesOutput {
  const candidates: unknown[] = [...input.primary];
  const seenRootKeys = new Set<string>();

  // 主候选只占键、不被丢弃（主路径行为零变化）
  for (const candidate of input.primary) {
    const located = rootCandidate(candidate);
    if (located !== undefined) {
      addRootCauseKey(seenRootKeys, located);
    }
  }

  const mergedCounts: number[] = [];
  const survivingBatches: SkillCandidateBatch[] = [];
  for (const batch of input.batches) {
    let merged = 0;
    const surviving: unknown[] = [];
    for (const candidate of batch.candidates) {
      const located = rootCandidate(candidate);
      if (located !== undefined && hasRootCauseKey(seenRootKeys, located)) {
        merged += 1;
        continue;
      }
      if (located !== undefined) {
        addRootCauseKey(seenRootKeys, located);
      }
      surviving.push(candidate);
      candidates.push(candidate);
    }
    mergedCounts.push(merged);
    survivingBatches.push({
      skill: batch.skill,
      ...(batch.lane !== undefined ? { lane: batch.lane } : {}),
      candidates: surviving,
    });
  }

  return { candidates, mergedCounts, survivingBatches };
}

/** 规则 Skill 优先：skill 批次按 CLI 顺序先占键，主候选重复被合并。 */
function mergeWithSkillPriority(
  input: MergeSkillCandidatesInput,
): MergeSkillCandidatesOutput {
  const skillSurvivors: unknown[] = [];
  const seenRootKeys = new Set<string>();
  const mergedCounts: number[] = [];
  const survivingBatches: SkillCandidateBatch[] = [];

  for (const batch of input.batches) {
    let merged = 0;
    const surviving: unknown[] = [];
    for (const candidate of batch.candidates) {
      const located = rootCandidate(candidate);
      if (located !== undefined && hasRootCauseKey(seenRootKeys, located)) {
        merged += 1;
        continue;
      }
      if (located !== undefined) {
        addRootCauseKey(seenRootKeys, located);
      }
      surviving.push(candidate);
      skillSurvivors.push(candidate);
    }
    mergedCounts.push(merged);
    survivingBatches.push({
      skill: batch.skill,
      ...(batch.lane !== undefined ? { lane: batch.lane } : {}),
      candidates: surviving,
    });
  }

  let mergedPrimaryCount = 0;
  const primarySurvivors: unknown[] = [];
  for (const candidate of input.primary) {
    const located = rootCandidate(candidate);
    if (located !== undefined && hasRootCauseKey(seenRootKeys, located)) {
      mergedPrimaryCount += 1;
      continue;
    }
    if (located !== undefined) {
      addRootCauseKey(seenRootKeys, located);
    }
    primarySurvivors.push(candidate);
  }

  // 候选流顺序与旧行为一致（主候选在前、skill 追加在后）：ADR-0143 只改
  // 同根因冲突的胜负，不改无冲突候选的顺序，避免改写下游产物与冻结 trace。
  return {
    candidates: [...primarySurvivors, ...skillSurvivors],
    mergedCounts,
    survivingBatches,
    mergedPrimaryCount,
  };
}
