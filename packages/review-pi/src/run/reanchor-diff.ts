// Phase 5 diff 重新锚定（`limits.loop.reanchorDiff`）。
//
// 工具往返把原始 diff 推到上下文远端后，模型容易按「读到的文件」而非「变更行」
// 立论。这里在 Phase 5 消息末尾重贴 diff：`full` 贴完整本片 diff，`index` 只贴
// 文件路径 + hunk 头（约 1/10 体积）。`off` / 空 diff 返回 undefined，消息逐字节
// 保持原样。

import { parseUnifiedDiff } from "../diff/parse.js";
import type { ReanchorDiff } from "../shared/config-limits.js";

/** 构造 Phase 5 重锚定文本；`off` 或无可检视 diff 时返回 undefined。 */
export function buildReanchorDiffNote(mode: ReanchorDiff, diff: string): string | undefined {
  if (mode === "off" || diff.trim().length === 0) {
    return undefined;
  }
  if (mode === "full") {
    return [
      "本片 diff 重新锚定（Phase 5 专用，以下为完整变更）：",
      "```diff",
      diff,
      "```",
      "请先逐文件对照以上变更行，再产出候选；位于更早上下文里的工具读取只作为佐证。",
    ].join("\n");
  }
  const parsed = parseUnifiedDiff(diff);
  const lines: string[] = [];
  for (const file of parsed.files) {
    if (file.hunks.length === 0 && !file.binary) {
      continue;
    }
    lines.push(
      file.binary
        ? `- ${file.path}（binary，+${String(file.added)}/-${String(file.removed)}）`
        : `- ${file.path}（${String(file.hunks.length)} hunks，+${String(file.added)}/-${String(file.removed)}）`,
    );
    for (const hunk of file.hunks) {
      lines.push(
        `  @@ -${String(hunk.oldStart)},${String(hunk.oldCount)} +${String(hunk.newStart)},${String(hunk.newCount)} @@`,
      );
    }
  }
  if (lines.length === 0) {
    return undefined;
  }
  return [
    "本片 diff 锚点索引（Phase 5 专用）：完整 diff 在会话开头，这里只重列文件与 hunk 头，防止定位漂移。",
    ...lines,
    "请逐个 hunk 确认已产出候选或在 notes 里给出 skip 理由。",
  ].join("\n");
}
