# R-23 · 变更指标与整文件删除识别

- Status: DONE
- Branch: `exp-repo-review`
- Created: 2026-12-07

## 需求

跳过门、lite 触发和分片装箱都需要同一组指标：

- `files`：过滤后去重路径数，整文件删除也计入；
- `dispatchFiles`：`files` 去掉整文件删除，真正会派发的文件数；
- `addedLines` / `removedLines` / `changedLines`：`added + removed`，context / 文件头 / hunk 头不计；
- 整文件删除可判定并留下列表。

本任务只提供纯函数指标层，不改变检视入口行为；R-24 / R-25 消费。

## 契约

新增 `measureDiffChangeMetrics(diff)`：

```ts
interface DiffChangeMetrics {
  files: number;
  dispatchFiles: number;
  deletedFiles: readonly string[];
  addedLines: number | null;
  removedLines: number | null;
  changedLines: number | null;
}
```

- 空 diff / 无法识别任何文件块返回 `null`。
- 文件块用现有 `splitFileBlocks`（顺序 = diff 出现顺序，字节保真）。
- 同一路径多个块只计一个文件；任一块不是整文件删除，则该路径仍计入 `dispatchFiles`。
- 整文件删除判定：`deleted file mode` 或 `+++ /dev/null`。
- 行数复用 `measureDiffBoundary`；结构不可度量时三个行数字段为 `null`，文件 / 删除指标仍可用。

## 实现

- `packages/review-pi/src/diff/metrics.ts`
- `packages/review-pi/src/diff/metrics.test.ts`

## 验收

- 混合新增 / 修改 / 删除文件：files / dispatchFiles / deletedFiles 正确。
- 纯删除：dispatchFiles = 0。
- 同一路径多块只计一次；删除 + 修改同路径时仍可派发。
- context 行、文件头、hunk 头不计入 changedLines。
- malformed diff：行数 null，文件数仍按可识别块统计。

## 证据

- 实现：`packages/review-pi/src/diff/metrics.ts`。
- 单测：`packages/review-pi/src/diff/metrics.test.ts` 7 项全绿（混合、纯删除、同路径多块、不可度量、`+++ /dev/null`、空输入）。
- `pnpm --filter @baize/review-pi typecheck` 通过。
