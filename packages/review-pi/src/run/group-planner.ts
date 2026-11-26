import type { ShardTruncationRecord } from "../contracts/run.js";
import type { DiffFileBlock } from "../diff/blocks.js";
import { splitDiffIntoFileBlocks } from "./mr-input.js";
import {
  formatShardSummaryLine,
  prepareFileBlock,
  type PreparedFileBlock,
} from "./shard-planner.js";

/**
 * M-02 Stage 0：确定性文件级分组计划（零模型）。
 *
 * 与 `planShards` 的区别：
 * - 双上限：字符数 + 文件数；文件数先于字符预算触发分组；
 * - 可按目录 / 语言聚合，而不是只按 diff 顺序装箱；
 * - 同一路径的多个 diff 块先合并成一个单元，保证文件不重复、不跨组；
 * - 仍然只切文件块，绝不切 hunk；单文件超预算按整 hunk 截取并留痕。
 *
 * 本模块暂不接入 review-run；只供零模型计划与后续 M-03 消费。
 */

export type GroupKeyMode = "diff-order" | "directory" | "language" | "semantic";

export interface GroupLimits {
  /** 单组字符目标；单文件超预算时按整 hunk 截取 */
  readonly maxGroupChars: number;
  /** 单组文件数上限 */
  readonly maxFilesPerGroup: number;
  /** 组数上限（成本护栏）；超限显式抛错 */
  readonly maxGroups: number;
  /** 「其他文件变更摘要」的字符上限 */
  readonly contextSummaryChars: number;
  /** 分组键模式 */
  readonly keyMode: GroupKeyMode;
  /**
   * 语义分组结果（keyMode = semantic 时必需）：路径 → 语义组标签。
   * 未命中的路径回落到 `(unassigned)`；分组仍受文件/字符双上限约束。
   */
  readonly keyResolver?: (path: string) => string;
}

export interface FileGroup {
  /** 1-based 组号 */
  readonly index: number;
  /** 分组键（diff-order 模式为空串；仅前置块时为 "(preamble)"） */
  readonly key: string;
  /** 本组文件路径（去重；不含前置块） */
  readonly files: readonly string[];
  /** 本组 diff 字符数 */
  readonly chars: number;
  /** 本组 unified diff（块间以 "\n" 连接） */
  readonly diff: string;
  /** 原 diff 块下标（0-based，含前置块；同一路径合并时可能有多个） */
  readonly blockIndexes: readonly number[];
  /** 本组内被截取的文件块 */
  readonly truncated: readonly ShardTruncationRecord[];
  /** 其他组的文件变更摘要（空串 = 没有其他文件） */
  readonly otherFilesSummary: string;
}

export interface GroupPlan {
  readonly groups: readonly FileGroup[];
  /** 原 diff 文件块数（含前置块） */
  readonly blockCount: number;
  /** 合并同路径后的文件单元数（不含前置块） */
  readonly unitCount: number;
  /** 输入 diff 字符数 */
  readonly chars: number;
  readonly keyMode: GroupKeyMode;
}

/** 合并同路径块后的装箱单元 */
interface FileUnit {
  readonly path: string;
  readonly text: string;
  readonly chars: number;
  readonly added: number;
  readonly removed: number;
  /** 原 diff 块下标（按出现顺序） */
  readonly sourceIndexes: readonly number[];
  /** 首次出现的原块下标，用于确定性排序 */
  readonly firstIndex: number;
}

interface OrderedUnit {
  readonly unit: FileUnit;
  readonly prepared: PreparedFileBlock;
  readonly key: string;
}

const SUMMARY_HEADER = "Other files changed in this MR (not shown in this group):";

export function planGroups(diff: string, limits: GroupLimits): GroupPlan {
  assertLimits(limits);
  const blocks = splitDiffIntoFileBlocks(diff);
  if (blocks.length === 0) {
    return {
      groups: [],
      blockCount: 0,
      unitCount: 0,
      chars: diff.length,
      keyMode: limits.keyMode,
    };
  }

  let preamble:
    | { prepared: PreparedFileBlock; indexes: readonly number[] }
    | undefined;
  const preambleBlocks: Array<{ block: DiffFileBlock; index: number }> = [];
  const units: MutableFileUnit[] = [];
  const byPath = new Map<string, MutableFileUnit>();

  blocks.forEach((block, index) => {
    if (block.path === "") {
      preambleBlocks.push({ block, index });
      return;
    }
    const existing = byPath.get(block.path);
    if (existing !== undefined) {
      existing.text += `\n${block.text}`;
      existing.chars += 1 + block.chars;
      existing.added += block.added;
      existing.removed += block.removed;
      existing.sourceIndexes.push(index);
      return;
    }
    const unit: MutableFileUnit = {
      path: block.path,
      text: block.text,
      chars: block.chars,
      added: block.added,
      removed: block.removed,
      sourceIndexes: [index],
      firstIndex: index,
    };
    byPath.set(block.path, unit);
    units.push(unit);
  });

  if (preambleBlocks.length > 0) {
    const text = preambleBlocks.map(({ block }) => block.text).join("\n");
    const prepared = prepareFileBlock(
      { path: "", text, chars: text.length, added: 0, removed: 0 },
      limits.maxGroupChars,
      0,
    );
    preamble = { prepared, indexes: preambleBlocks.map(({ index }) => index) };
  }

  const preparedUnits: OrderedUnit[] = units.map((unit) => ({
    unit,
    key:
      limits.keyResolver !== undefined
        ? limits.keyResolver(unit.path)
        : limits.keyMode === "diff-order"
          ? ""
          : limits.keyMode === "semantic"
            ? "(unassigned)"
            : groupKeyOf(unit.path, limits.keyMode),
    // 合并后的单元从 0 计 hunk 序号；同一路径的块已按出现顺序拼接。
    prepared: prepareFileBlock(
      {
        path: unit.path,
        text: unit.text,
        chars: unit.chars,
        added: unit.added,
        removed: unit.removed,
      },
      limits.maxGroupChars,
      0,
    ),
  }));

  // 小 MR 快速路径：文件数与字符预算都装得下时，不因目录/语言键强行拆组。
  // 这样 2–5 文件样本不会因为跨目录而多出请求。
  const unitsChars =
    preparedUnits.reduce((total, entry) => total + entry.prepared.block.chars, 0) +
    Math.max(0, preparedUnits.length - 1);
  const preambleChars =
    preamble === undefined ? 0 : preamble.prepared.block.chars + (preparedUnits.length > 0 ? 1 : 0);
  const fitsOneGroup =
    preparedUnits.length <= limits.maxFilesPerGroup &&
    unitsChars + preambleChars <= limits.maxGroupChars;

  let ordered = preparedUnits;
  if (!fitsOneGroup && limits.keyMode !== "diff-order") {
    const firstSeen = new Map<string, number>();
    for (const entry of preparedUnits) {
      if (!firstSeen.has(entry.key)) {
        firstSeen.set(entry.key, entry.unit.firstIndex);
      }
    }
    ordered = [...preparedUnits].sort((left, right) => {
      const leftFirst = firstSeen.get(left.key) ?? left.unit.firstIndex;
      const rightFirst = firstSeen.get(right.key) ?? right.unit.firstIndex;
      return leftFirst - rightFirst || left.unit.firstIndex - right.unit.firstIndex;
    });
  }

  const packed: OrderedUnit[][] = [];
  if (fitsOneGroup) {
    if (preparedUnits.length > 0) {
      packed.push(preparedUnits);
    }
  } else {
    let current: OrderedUnit[] = [];
    let currentChars = 0;
    let currentKey: string | null = null;
    const flush = (): void => {
      if (current.length > 0) {
        packed.push(current);
        current = [];
        currentChars = 0;
        currentKey = null;
      }
    };

    for (const entry of ordered) {
      const keyBreak =
        limits.keyMode !== "diff-order" && current.length > 0 && entry.key !== currentKey;
      const fileBreak = current.length + 1 > limits.maxFilesPerGroup;
      const charBreak =
        current.length > 0 &&
        currentChars + 1 + entry.prepared.block.chars > limits.maxGroupChars;
      if (current.length > 0 && (keyBreak || fileBreak || charBreak)) {
        flush();
      }
      if (current.length === 0) {
        currentKey = entry.key;
      }
      currentChars += (current.length === 0 ? 0 : 1) + entry.prepared.block.chars;
      current.push(entry);
    }
    flush();
  }

  if (preamble !== undefined) {
    if (packed.length === 0) {
      packed.push([]);
    }
    const first = packed[0] as OrderedUnit[];
    // 前置块不属于任何文件；附加到第一组，保持 diff 字节顺序。
    first.unshift({
      unit: {
        path: "",
        text: preamble.prepared.block.text,
        chars: preamble.prepared.block.chars,
        added: 0,
        removed: 0,
        sourceIndexes: preamble.indexes,
        firstIndex: -1,
      },
      prepared: preamble.prepared,
      key: "",
    });
  }

  if (packed.length > limits.maxGroups) {
    throw new Error(
      `这份 MR 按 ${limits.keyMode} 分组需要 ${String(packed.length)} 组，` +
        `超过上限 limits.group.maxGroups=${String(limits.maxGroups)}；` +
        `请拆分 MR、调大文件数/字符上限，或调大组数上限（成本会同步上升）。`,
    );
  }

  const allUnits = preparedUnits.map((entry) => entry.unit);
  const groups = packed.map((entries, index): FileGroup => {
    const included = new Set(entries.map((entry) => entry.unit.path).filter((path) => path !== ""));
    const diffText = entries.map((entry) => entry.prepared.block.text).join("\n");
    const keys = new Set(
      entries.filter((entry) => entry.unit.path !== "").map((entry) => entry.key),
    );
    return {
      index: index + 1,
      key: keys.size === 0 ? "(preamble)" : keys.size === 1 ? ([...keys][0] as string) : "(mixed)",
      files: entries.map((entry) => entry.unit.path).filter((path) => path !== ""),
      chars: diffText.length,
      diff: diffText,
      blockIndexes: entries
        .flatMap((entry) => entry.unit.sourceIndexes)
        .sort((left, right) => left - right),
      truncated: entries.flatMap((entry) =>
        entry.prepared.truncation === undefined ? [] : [entry.prepared.truncation],
      ),
      otherFilesSummary: buildOtherFilesSummary(allUnits, included, limits.contextSummaryChars),
    };
  });

  return {
    groups,
    blockCount: blocks.length,
    unitCount: units.length,
    chars: diff.length,
    keyMode: limits.keyMode,
  };
}

interface MutableFileUnit {
  path: string;
  text: string;
  chars: number;
  added: number;
  removed: number;
  sourceIndexes: number[];
  firstIndex: number;
}

function groupKeyOf(path: string, mode: Exclude<GroupKeyMode, "diff-order" | "semantic">): string {
  if (mode === "directory") {
    const slash = path.indexOf("/");
    return slash === -1 ? "(root)" : path.slice(0, slash);
  }
  const base = path.slice(path.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot <= 0 ? "(no-ext)" : base.slice(dot).toLowerCase();
}

function buildOtherFilesSummary(
  units: readonly FileUnit[],
  included: ReadonlySet<string>,
  maxChars: number,
): string {
  const others = units.filter((unit) => !included.has(unit.path));
  if (others.length === 0 || maxChars < SUMMARY_HEADER.length) {
    return "";
  }
  const lines: string[] = [];
  let used = SUMMARY_HEADER.length;
  for (const unit of others) {
    const line = formatShardSummaryLine({
      path: unit.path,
      text: "",
      chars: unit.chars,
      added: unit.added,
      removed: unit.removed,
    });
    if (used + 1 + line.length > maxChars) {
      break;
    }
    lines.push(line);
    used += 1 + line.length;
  }
  let rest = others.length - lines.length;
  if (rest > 0) {
    let footer = summaryFooter(rest);
    while (lines.length > 0 && used + 1 + footer.length > maxChars) {
      const dropped = lines.pop() as string;
      used -= 1 + dropped.length;
      rest += 1;
      footer = summaryFooter(rest);
    }
    if (used + 1 + footer.length <= maxChars) {
      lines.push(footer);
    }
  }
  return [SUMMARY_HEADER, ...lines].join("\n");
}

function summaryFooter(rest: number): string {
  return `- …(还有 ${String(rest)} 个文件未列出)`;
}

function assertLimits(limits: GroupLimits): void {
  if (!Number.isInteger(limits.maxGroupChars) || limits.maxGroupChars <= 0) {
    throw new Error(`limits.group.maxGroupChars 必须是正整数，当前 ${String(limits.maxGroupChars)}。`);
  }
  if (!Number.isInteger(limits.maxFilesPerGroup) || limits.maxFilesPerGroup <= 0) {
    throw new Error(
      `limits.group.maxFilesPerGroup 必须是正整数，当前 ${String(limits.maxFilesPerGroup)}。`,
    );
  }
  if (!Number.isInteger(limits.maxGroups) || limits.maxGroups <= 0) {
    throw new Error(`limits.group.maxGroups 必须是正整数，当前 ${String(limits.maxGroups)}。`);
  }
  if (!Number.isInteger(limits.contextSummaryChars) || limits.contextSummaryChars <= 0) {
    throw new Error(
      `limits.group.contextSummaryChars 必须是正整数，当前 ${String(limits.contextSummaryChars)}。`,
    );
  }
  if (
    limits.keyMode !== "diff-order" &&
    limits.keyMode !== "directory" &&
    limits.keyMode !== "language" &&
    limits.keyMode !== "semantic"
  ) {
    throw new Error(
      `limits.group.keyMode 必须是 diff-order / directory / language / semantic，当前 ${String(limits.keyMode)}。`,
    );
  }
  if (limits.keyMode === "semantic" && limits.keyResolver === undefined) {
    throw new Error("limits.group.keyMode=semantic 需要提供 keyResolver（语义分组结果）。");
  }
}
