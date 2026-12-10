import type { TipsFormatAudit } from "../contracts/run.js";

/**
 * tips 四段式 Markdown 契约（问题描述 / 影响评估 / 重构思路 / 修改示例）。
 *
 * 这里是**纯函数**：只做标题识别、确定性重排与校验，不调用模型、不做 I/O。
 * 输出面（CLI）与生成面（Phase 5 / 规则 Skill / 覆盖补漏）共用同一套解析，
 * 避免「提示词要求一种格式、代码又按另一种格式切段」。
 *
 * 解析口径：
 * - 四个标题必须写成 Markdown 四级标题 `#### [标题]`，标题独占一行；
 * - 兼容历史写法（`[缺陷类型]`、`影响评估：`、`[代码示例]` 等）作为输入，
 *   确定性修复统一转成规范标题；
 * - 标题只识别这四个语义名；其它 `####` 标题保留在正文里，不误切；
 * - 代码围栏内的 `####` 不当作小节标题；
 * - 不增删正文事实：只移动 / 去重 / 重排已有段落。
 */

export const TIPS_SECTION_TITLES = ["问题描述", "影响评估", "重构思路", "修改示例"] as const;

export type TipsSectionTitle = (typeof TIPS_SECTION_TITLES)[number];

export const REVIEW_SECTION_TITLES = ["问题描述", "影响评估"] as const;
export const SUGGESTION_SECTION_TITLES = ["重构思路", "修改示例"] as const;

/** 四个小节在各生成路径提示词里的统一硬约束（短句，避免各写一份）。 */
export const TIPS_SECTION_CONTRACT =
  "tips.review 依次包含 `#### [问题描述]`、`#### [影响评估]`；tips.suggestion 依次包含 `#### [重构思路]`、`#### [修改示例]`。四个标题都独占一行，标题后空一行再写正文；每个小节正文非空；[修改示例] 可以是代码块 / 配置 / 命令 / 文档或文本片段，没有可给示例时写「不适用：<原因>」。";

export type TipsSectionField = "review" | "suggestion";

export interface TipsSectionProblem {
  readonly field: TipsSectionField;
  readonly section: TipsSectionTitle;
  readonly kind: "missing" | "unbalanced-fence";
}

export interface TipsSectionsRepair {
  readonly review: string;
  readonly suggestion: string;
  /** 与输入（规范化换行后）是否不同：用于区分「已合规」与「确定性修复」 */
  readonly changed: boolean;
  readonly problems: readonly TipsSectionProblem[];
}

interface ParsedBlock {
  readonly title: TipsSectionTitle;
  readonly body: string;
}

interface ParsedField {
  readonly blocks: readonly ParsedBlock[];
  readonly preamble: string;
}

const TITLE_BY_LABEL: Readonly<Record<string, TipsSectionTitle>> = {
  问题描述: "问题描述",
  缺陷类型: "问题描述",
  影响评估: "影响评估",
  重构思路: "重构思路",
  代码示例: "修改示例",
  修改示例: "修改示例",
};

const LABEL_PATTERN = "问题描述|缺陷类型|影响评估|重构思路|代码示例|修改示例";
const HEADING_LINE = new RegExp(
  `^\\s*(#{1,6})\\s*\\[?\\s*(${LABEL_PATTERN})\\s*\\]?\\s*[:：]?\\s*(.*)$`,
  "u",
);
const BRACKET_LINE = new RegExp(
  `^\\s*\\[\\s*(${LABEL_PATTERN})\\s*\\]\\s*[:：]?\\s*(.*)$`,
  "u",
);
const PLAIN_LABEL_LINE = new RegExp(
  `^\\s*(${LABEL_PATTERN})\\s*[:：]\\s*(.*)$`,
  "u",
);
const INLINE_LABEL = new RegExp(
  `(?:\\[\\s*(${LABEL_PATTERN})\\s*\\]|(${LABEL_PATTERN})\\s*[:：])`,
  "gu",
);

/** 期望标题（按字段） */
export function expectedTitlesOf(field: TipsSectionField): readonly TipsSectionTitle[] {
  return field === "review" ? REVIEW_SECTION_TITLES : SUGGESTION_SECTION_TITLES;
}

/**
 * 确定性修复 + 校验：
 * - 已在其它字段的小节会被搬回正确字段；
 * - 老标签（`[缺陷类型]` / `代码示例：` 等）转成规范标题；
 * - 同一小节重复出现时合并去重；
 * - 缺正文的小节保持缺席（不编内容），由 `problems` 报告。
 */
export function repairTipsSections(review: string, suggestion: string): TipsSectionsRepair {
  const parsedReview = parseField(review);
  const parsedSuggestion = parseField(suggestion);
  const reviewBlocks = REVIEW_SECTION_TITLES.map((title) => ({
    title,
    body: mergedBody(title, parsedReview, parsedSuggestion),
  }));
  const suggestionBlocks = SUGGESTION_SECTION_TITLES.map((title) => ({
    title,
    body: mergedBody(title, parsedReview, parsedSuggestion),
  }));
  const nextReview = renderField(reviewBlocks);
  const nextSuggestion = renderField(suggestionBlocks);
  return {
    review: nextReview,
    suggestion: nextSuggestion,
    changed:
      canonicalInput(review) !== nextReview || canonicalInput(suggestion) !== nextSuggestion,
    problems: [
      ...problemsOf("review", REVIEW_SECTION_TITLES, parseField(nextReview)),
      ...fenceProblems("review", nextReview),
      ...problemsOf("suggestion", SUGGESTION_SECTION_TITLES, parseField(nextSuggestion)),
      ...fenceProblems("suggestion", nextSuggestion),
    ],
  };
}

/** 校验（不关心排版差异，只回答「四个小节是否齐全且有正文」） */
export function inspectTipsSections(
  review: string,
  suggestion: string,
): readonly TipsSectionProblem[] {
  return repairTipsSections(review, suggestion).problems;
}

/** 单字段格式化：输出面最后一道保险（不做跨字段搬运，避免丢另一字段内容） */
export function formatTipsField(
  text: string,
  expected: readonly TipsSectionTitle[],
): string {
  const parsed = parseField(text);
  const expectedSet = new Set<TipsSectionTitle>(expected);
  const blocks: ParsedBlock[] = [];
  for (const title of expected) {
    let body = parsed.blocks
      .filter((block) => block.title === title && block.body.trim() !== "")
      .map((block) => block.body.trim())
      .join("\n\n");
    if (title === expected[0] && parsed.preamble !== "" && !body.includes(parsed.preamble)) {
      body = body === "" ? parsed.preamble : `${parsed.preamble}\n\n${body}`;
    }
    if (body !== "") {
      blocks.push({ title, body });
    }
  }
  for (const block of parsed.blocks) {
    if (!expectedSet.has(block.title) && block.body.trim() !== "") {
      blocks.push(block);
    }
  }
  if (blocks.length === 0) {
    const fallback = text.trim();
    return fallback === ""
      ? ""
      : renderField([{ title: expected[0] ?? "问题描述", body: fallback }]);
  }
  return renderField(blocks);
}

/** 跨字段格式化：把误放在另一字段的小节搬回正确位置 */
export function formatTipsBlocks(review: string, suggestion: string): {
  readonly review: string;
  readonly suggestion: string;
} {
  const repaired = repairTipsSections(review, suggestion);
  return { review: repaired.review, suggestion: repaired.suggestion };
}

/** 合并多次修复的审计计数（跨轮 / 跨分片） */
export function mergeTipsFormatAudits(
  left: TipsFormatAudit | undefined,
  right: TipsFormatAudit | undefined,
): TipsFormatAudit | undefined {
  if (left === undefined) {
    return right;
  }
  if (right === undefined) {
    return left;
  }
  const unresolvedCandidates = [
    ...new Set([...(left.unresolvedCandidates ?? []), ...(right.unresolvedCandidates ?? [])]),
  ].slice(0, 50);
  return {
    checked: left.checked + right.checked,
    deterministic: left.deterministic + right.deterministic,
    oneShot: left.oneShot + right.oneShot,
    unresolved: left.unresolved + right.unresolved,
    ...(unresolvedCandidates.length > 0 ? { unresolvedCandidates } : {}),
  };
}

function mergedBody(
  title: TipsSectionTitle,
  parsedReview: ParsedField,
  parsedSuggestion: ParsedField,
): string {
  const bodies = [parsedReview, parsedSuggestion]
    .flatMap((parsed) =>
      parsed.blocks
        .filter((block) => block.title === title && block.body.trim() !== "")
        .map((block) => block.body.trim()),
    )
    .filter((body, index, all) => all.indexOf(body) === index);
  // 未加标题的开头文字：review 的开头归「问题描述」，suggestion 的开头归「重构思路」。
  const preamble =
    title === "问题描述"
      ? parsedReview.preamble
      : title === "重构思路"
        ? parsedSuggestion.preamble
        : "";
  if (preamble !== "" && !bodies.includes(preamble)) {
    bodies.unshift(preamble);
  }
  return bodies.join("\n\n");
}

function parseField(text: string): ParsedField {
  const lines = text.replace(/\r\n?/gu, "\n").split("\n");
  const blocks: { title: TipsSectionTitle; lines: string[] }[] = [];
  const preambleLines: string[] = [];
  let current: { title: TipsSectionTitle; lines: string[] } | undefined;
  let inFence = false;

  const pushLine = (line: string): void => {
    if (current === undefined) {
      preambleLines.push(line);
    } else {
      current.lines.push(line);
    }
  };

  const consume = (line: string): void => {
    if (inFence) {
      pushLine(line);
      return;
    }
    const heading = matchHeading(line);
    if (heading === undefined) {
      pushLine(line);
      return;
    }
    const title = TITLE_BY_LABEL[heading.label];
    if (title === undefined) {
      pushLine(line);
      return;
    }
    if (current !== undefined) {
      blocks.push(current);
    }
    current = { title, lines: [] };
    const inline = heading.inline.trim();
    if (inline !== "") {
      current.lines.push(inline);
    }
  };

  for (const raw of lines) {
    if (isFenceLine(raw) && !isSymmetricInlineFence(raw)) {
      inFence = !inFence;
      pushLine(raw);
      continue;
    }
    if (!inFence) {
      const segments = splitInlineLabels(raw);
      if (segments.length > 1) {
        for (const segment of segments) {
          consume(segment);
        }
        continue;
      }
    }
    consume(raw);
  }
  if (current !== undefined) {
    blocks.push(current);
  }

  return {
    blocks: blocks.map((block) => ({
      title: block.title,
      body: block.lines.join("\n").trim(),
    })),
    preamble: preambleLines.join("\n").trim(),
  };
}

function matchHeading(line: string): { readonly label: string; readonly inline: string } | undefined {
  const heading = HEADING_LINE.exec(line);
  if (heading !== null) {
    return { label: heading[2] ?? "", inline: heading[3] ?? "" };
  }
  const bracket = BRACKET_LINE.exec(line);
  if (bracket !== null) {
    return { label: bracket[1] ?? "", inline: bracket[2] ?? "" };
  }
  const plain = PLAIN_LABEL_LINE.exec(line);
  if (plain !== null) {
    return { label: plain[1] ?? "", inline: plain[2] ?? "" };
  }
  return undefined;
}

/** 把同一行里 `... 影响评估：...` 这类历史写法拆成多行（围栏外才拆） */
function splitInlineLabels(line: string): string[] {
  const segments: string[] = [];
  let cursor = 0;
  INLINE_LABEL.lastIndex = 0;
  for (const match of line.matchAll(INLINE_LABEL)) {
    const index = match.index ?? 0;
    if (index === 0) {
      continue;
    }
    const before = line.slice(cursor, index);
    // `#### [影响评估]` 的前缀只是标题记号，不是正文边界。
    if (/^\s*#{1,6}\s*$/u.test(before)) {
      continue;
    }
    if (before.trim() === "") {
      continue;
    }
    segments.push(before.replace(/[ \t]+$/u, ""));
    cursor = index;
  }
  if (segments.length === 0) {
    return [line];
  }
  segments.push(line.slice(cursor));
  return segments;
}

function isFenceLine(line: string): boolean {
  const trimmed = line.trimStart();
  return trimmed.startsWith("```") || trimmed.startsWith("~~~");
}

/** 单行对称围栏（` ```code``` `）：不是块围栏的开关，渲染前会展开 */
function isSymmetricInlineFence(line: string): boolean {
  const match = /^(\s*)(`{3,}|~{3,})([^\n]*?)\2\s*$/u.exec(line);
  return match !== null && (match[3] ?? "").trim() !== "";
}

function renderField(blocks: readonly ParsedBlock[]): string {
  return blocks
    .filter((block) => block.body.trim() !== "")
    .map((block) => `#### [${block.title}]\n\n${expandInlineFences(block.body.trim())}`)
    .join("\n\n");
}

/**
 * 单行 ```code``` 在 Markdown 里会被当成未闭合的围栏（开围栏的 info string
 * 吃掉后半行）。确定性展开成标准三行围栏，保住代码内容、避免整段渲染坏掉。
 * 只处理围栏外的对称单行；已有围栏原样保留。
 */
function expandInlineFences(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let inFence = false;
  for (const line of lines) {
    if (!inFence) {
      const match = /^(\s*)(`{3,}|~{3,})([^\n]*?)\2\s*$/u.exec(line);
      if (match !== null && (match[3] ?? "").trim() !== "") {
        const indent = match[1] ?? "";
        const marker = match[2] ?? "```";
        out.push(`${indent}${marker}`);
        out.push(`${indent}${(match[3] ?? "").trim()}`);
        out.push(`${indent}${marker}`);
        continue;
      }
    }
    if (isFenceLine(line)) {
      inFence = !inFence;
      out.push(line);
      continue;
    }
    out.push(line);
  }
  return out.join("\n");
}

function problemsOf(
  field: TipsSectionField,
  expected: readonly TipsSectionTitle[],
  parsed: ParsedField,
): readonly TipsSectionProblem[] {
  const problems: TipsSectionProblem[] = [];
  for (const title of expected) {
    if (
      !parsed.blocks.some((block) => block.title === title && block.body.trim() !== "")
    ) {
      problems.push({ field, section: title, kind: "missing" });
    }
  }
  return problems;
}

/** 代码围栏必须成对闭合；不成对时触发一次短修复（确定性修复无法安全补内容） */
function fenceProblems(field: TipsSectionField, text: string): readonly TipsSectionProblem[] {
  let open: { readonly char: string; readonly length: number } | undefined;
  for (const line of text.replace(/\r\n?/gu, "\n").split("\n")) {
    const match = /^\s*(`{3,}|~{3,})(.*)$/u.exec(line);
    if (match === null) {
      continue;
    }
    const marker = match[1] ?? "";
    const rest = (match[2] ?? "").trim();
    if (open === undefined) {
      open = { char: marker[0] ?? "`", length: marker.length };
      continue;
    }
    // 闭合围栏：同字符、长度不小于开启围栏、后面只能是空白
    if (marker[0] === open.char && marker.length >= open.length && rest === "") {
      open = undefined;
    }
  }
  return open === undefined
    ? []
    : [{ field, section: expectedTitlesOf(field)[0] ?? "问题描述", kind: "unbalanced-fence" }];
}

function canonicalInput(text: string): string {
  return text.replace(/\r\n?/gu, "\n").trim();
}
