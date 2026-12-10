// 变更指标（大 diff / lite / 工具预算方案 §3 / §4）：
// 跳过门、lite 触发与分片装箱共用同一组度量。
//
// 口径：
// - files = 去重路径数（含整文件删除）；
// - dispatchFiles = files 去掉整文件删除；
// - changedLines = added + removed，不含 context / 文件头 / hunk 头。
//
// 行数复用严格解析器 `measureDiffBoundary`；文件与删除信息用宽容的
// `splitFileBlocks`，因此结构异常时仍能按文件数判，行数为 null。

import { splitFileBlocks } from "./blocks.js";
import { measureDiffBoundary } from "./measure.js";

export interface DiffChangeMetrics {
  /** 去重路径数，整文件删除也计入 */
  readonly files: number;
  /** 真正会派发的文件数（不含整文件删除） */
  readonly dispatchFiles: number;
  /** 整文件删除的路径（按首次出现顺序） */
  readonly deletedFiles: readonly string[];
  /** 严格解析器不可度量时为 null */
  readonly addedLines: number | null;
  readonly removedLines: number | null;
  readonly changedLines: number | null;
}

/**
 * 度量过滤后的 MR diff。空 diff / 无法识别任何文件块返回 null。
 *
 * 同一路径出现多个块时只计一个文件；只要有一块不是整文件删除，
 * 该路径就仍计入 dispatchFiles。
 */
export function measureDiffChangeMetrics(diff: string): DiffChangeMetrics | null {
  if (typeof diff !== "string" || diff.trim() === "") {
    return null;
  }
  const blocks = splitFileBlocks(diff);
  if (blocks.length === 0) {
    return null;
  }

  // 插入顺序 = diff 首次出现顺序；Map 便于去重。
  const deletedByPath = new Map<string, boolean>();
  for (const block of blocks) {
    if (block.path === "") {
      continue;
    }
    const deleted = isWholeFileDeletion(block.text);
    const previous = deletedByPath.get(block.path);
    if (previous === undefined) {
      deletedByPath.set(block.path, deleted);
    } else if (previous && !deleted) {
      // 同路径既有删除块又有非删除块：仍可派发。
      deletedByPath.set(block.path, false);
    }
  }
  if (deletedByPath.size === 0) {
    return null;
  }

  const boundary = measureDiffBoundary(diff);
  const deletedFiles: string[] = [];
  for (const [path, deleted] of deletedByPath) {
    if (deleted) {
      deletedFiles.push(path);
    }
  }

  return {
    files: deletedByPath.size,
    dispatchFiles: deletedByPath.size - deletedFiles.length,
    deletedFiles,
    addedLines: boundary?.addedLines ?? null,
    removedLines: boundary?.removedLines ?? null,
    changedLines: boundary?.changedLines ?? null,
  };
}

/** 整文件删除：git 的 `deleted file mode` 或新侧路径为 `/dev/null` */
function isWholeFileDeletion(text: string): boolean {
  for (const line of text.split("\n")) {
    if (line.startsWith("deleted file mode ")) {
      return true;
    }
    if (line.trimEnd() === "+++ /dev/null") {
      return true;
    }
  }
  return false;
}
