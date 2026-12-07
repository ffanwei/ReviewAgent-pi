// lite 确定性探索计划（R-30）：从本片 diff 直接生成，不额外发模型请求。
//
// 结构：
// - 每个文件先一条 hunk 计划（首 hunk 前后各 30 行；priority=must）；
// - 再按文件顺序补一条 1-hop 计划（priority=should），最多 maxItems 条；
// - 符号提取失败时退化为文件级计划，不阻塞。

import type { ExplorationPlanItem } from "../contracts/run.js";
import { parseUnifiedDiff, type ParsedFileChange } from "../diff/parse.js";

export interface LiteExplorationPlan {
  readonly source: "lite-deterministic";
  readonly items: readonly ExplorationPlanItem[];
}

const HUNK_CONTEXT_LINES = 30;

/** 从新增行提取一个简单符号名；失败返回 undefined。 */
function extractChangedSymbol(file: ParsedFileChange): string | undefined {
  const added = file.hunks.flatMap((hunk) => hunk.newLines).filter((line) => line.trim() !== "");
  const text = added.join("\n");
  const patterns = [
    /\b(?:public|private|protected|static|final|synchronized|abstract)\s+[\w<>\[\],.?]+\s+(\w+)\s*\(/,
    /\bfunction\s+(\w+)\s*\(/,
    /\b(?:const|let|var)\s+(\w+)\s*=/,
    /\bdef\s+(\w+)\s*\(/,
    /\bfunc\s+(?:\([^)]*\)\s*)?(\w+)\s*\(/,
    /\b(?:class|interface|struct|enum|type)\s+(\w+)/,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match?.[1] !== undefined) {
      return match[1];
    }
  }
  return undefined;
}

function hopDirection(file: ParsedFileChange): {
  readonly direction: ExplorationPlanItem["direction"];
  readonly reason: string;
} {
  const text = file.hunks
    .flatMap((hunk) => hunk.newLines)
    .join("\n")
    .toLowerCase();
  if (/\b(close|release|free|unlock|dispose|destroy|cleanup|defer|finally)\b/.test(text)) {
    return { direction: "callees", reason: "资源/生命周期变更：确认下游释放路径" };
  }
  if (/\b(null|undefined|optional|nil|npe)\b/.test(text)) {
    return { direction: "callers", reason: "空值/可空变更：确认调用方是否传入空值" };
  }
  if (/\b(config|default|option|flag|env)\b/.test(text)) {
    return { direction: "references", reason: "配置/默认值变更：确认读取点与缺省分支" };
  }
  return { direction: "callers", reason: "签名/类型/行为变更：确认调用方契约" };
}

export function buildLiteExplorationPlan(
  diff: string,
  maxItems: number,
): LiteExplorationPlan {
  const files = parseUnifiedDiff(diff).files.filter(
    (file) => file.kind !== "deleted" && !file.binary && file.hunks.length > 0,
  );
  const hunkItems: ExplorationPlanItem[] = [];
  const hopItems: ExplorationPlanItem[] = [];
  for (const file of files) {
    const first = file.hunks[0];
    if (first === undefined) {
      continue;
    }
    hunkItems.push({
      file: file.path,
      direction: "file",
      hop: 1,
      reason: "读取变更 hunk 上下文",
      priority: "must",
      startLine: Math.max(1, first.newStart - HUNK_CONTEXT_LINES),
      endLine: first.newStart + Math.max(first.newCount, 1) + HUNK_CONTEXT_LINES,
    });
    const symbol = extractChangedSymbol(file);
    const hop = hopDirection(file);
    hopItems.push({
      ...(symbol !== undefined ? { symbol } : {}),
      file: file.path,
      direction: hop.direction,
      hop: 1,
      reason: hop.reason,
      priority: "should",
    });
  }
  const items = [...hunkItems, ...hopItems].slice(0, Math.max(1, maxItems));
  return { source: "lite-deterministic", items };
}

/** Phase 5 起始消息里的计划段（只注入一次，不产生额外请求）。 */
export function formatLitePlanBrief(plan: LiteExplorationPlan): string {
  const lines = plan.items.map((item, index) => {
    const target = [item.file, item.symbol].filter((part) => part !== undefined).join(" · ");
    const range =
      item.startLine !== undefined && item.endLine !== undefined
        ? ` L${String(item.startLine)}-${String(item.endLine)}`
        : "";
    return `${String(index + 1)}. [${item.priority}] ${item.direction} ${target}${range} — ${item.reason}`;
  });
  return [
    "## 确定性探索计划",
    "以下计划由本片 diff 生成，是起点而不是白名单：可做 1-hop 补充，不要重复读取同一文件。",
    ...lines,
    'Phase 5 回复必须同时给出：{"candidates":[...],"explorationCoverage":[{"file":"<本片文件>","status":"checked" | "skipped","reason":"<中文>"}]}；每个本片文件恰好一条 coverage。',
  ].join("\n");
}
