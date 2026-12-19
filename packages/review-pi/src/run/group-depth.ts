// 按组深度选择阶段集（C-14 G 臂）。
//
// 不同片的内容密度差异很大：同一 MR 里可能既有 2 行/文件的浅片，也有 60 行/
// 文件的深片。统一 lite 会把深片的精度丢掉，统一 full 会让浅片白付 Phase 1–4。
// 这里用「本片变更行数 / 文件数」做纯函数判断：严格大于阈值 → full，否则 lite。

import { countChangedLines, splitDiffIntoFileBlocks } from "./mr-input.js";

export type GroupPhaseProfile = "full" | "lite";

/** 计算某一片应使用的阶段集；文件数为 0 时按 lite 处理（无内容可展开）。 */
export function groupDepthProfile(input: {
  readonly diff: string;
  readonly files: readonly string[];
  readonly threshold: number;
}): GroupPhaseProfile {
  const fileCount = new Set(input.files.filter((file) => file !== "")).size;
  if (fileCount === 0) {
    return "lite";
  }
  return countChangedLines(input.diff) / fileCount > input.threshold ? "full" : "lite";
}

/**
 * 纯浅片判定（V4）：片内**每个**文件的新增+删除行数都 ≤ threshold。
 *
 * 与 `groupDepthProfile` 的平均值不同，这里刻意用最大值：混装片（1 深 + 3 浅）
 * 不降级，避免深文件被浅文件平均掉。文件数为 0 或没有可识别路径时返回 false。
 */
export function isShallowShard(input: {
  readonly diff: string;
  readonly files: readonly string[];
  readonly threshold: number;
}): boolean {
  const distinct = new Set(input.files.filter((file) => file !== ""));
  if (distinct.size === 0) {
    return false;
  }
  const depths = new Map<string, number>();
  for (const block of splitDiffIntoFileBlocks(input.diff)) {
    if (block.path === "") {
      continue;
    }
    depths.set(block.path, (depths.get(block.path) ?? 0) + block.added + block.removed);
  }
  for (const path of distinct) {
    if ((depths.get(path) ?? 0) > input.threshold) {
      return false;
    }
  }
  return true;
}
