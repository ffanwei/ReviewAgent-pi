// 证据接地（F-04，P0-4）：把 evidence 从「非空字符串」升级为可机器核对的代码锚点。
//
// 口径（历史数据校准，见 issues/F-04-evidence-grounding/discussion.md）：
// - 接地基准是 **head 侧完整文件**，不是只看 diff hunk：模型会引用 diff 之外
//   的上下文，hunk 内匹配会大量误杀。
// - 只要求**至少一条** evidence 能定位；整段逐字命中在历史 v3 只有 2.5%，
//   因此支持多行 / 分号 / 省略号 / 中文追加的拆分与窗口匹配。
// - 纯中文描述不算代码证据；没有可解析代码片段 = `unverified`。
// - 文件读不到 / side 非 head = `unverifiable`，由调用方 fail-open。
// - evidence 支持中文说明 + 反引号/代码混合、`path:line: code`/`path:line code`、
//   `line N: code` 等常见格式；跨文件引用通过 `readFile(citedPath)` 核对，被引用
//   文件不可读时记为 `unverifiable`（不是 `unverified`）。
// - 行感知匹配：evidence 带行号时先在引用行 ±5 行窗口内匹配；短片段（≤ minMatchChars）
//   给出行号后不再接受全文件任意位置命中，长片段（可能跨行/被拼接）才回退全文件。
import type { Finding } from "../contracts/finding.js";

export type EvidenceGroundingStatus = "grounded" | "unverified" | "unverifiable";

export interface EvidenceGroundingResult {
  readonly status: EvidenceGroundingStatus;
  /** evidence 数组长度（不是拆分后的代码片段数） */
  readonly checkedEntries: number;
  /** 命中的 evidence 条数 */
  readonly matchedEntries: number;
}

/** `path:line — code` / `path:line-range - code` / `path:line: code` / `path:line code` */
const EVIDENCE_REFERENCE = /^(.*?):(\d+)(?:-(\d+))?(?:\s*(?:—|–|-|:|：)\s*|\s+)(.+)$/s;
/** `line 290: code` 这种没有文件路径的引用 */
const LINE_REFERENCE = /^\s*line\s+(\d+)(?:-(\d+))?\s*[:：]?\s*(.+)$/is;
/** 行号锚点匹配窗口：行号可能是行首、片段中间行或与真实行号差 1-2 行 */
const LINE_WINDOW_RADIUS = 5;
const CODE_KEYWORDS = /\b(?:const|let|var|function|class|enum|struct|interface|type|return|if|else|for|while|switch|case|default|import|export|def|fn|pub|static|void|int|long|short|float|double|char|string|bool|boolean|true|false|null|nil|none|await|async|throw|catch|try|new|sizeof|template|typename|using|namespace|public|private|protected|extends|implements|from)\b/i;
const CJK_SPLIT = /[\u4e00-\u9fff]+/g;
const CJK_TEST = /[\u4e00-\u9fff]/;

/** 至少 8 个字符且包含代码信号，才当作可核对代码；纯中文描述跳过 */
function looksLikeCode(text: string): boolean {
  if (text.length < 8 || CJK_TEST.test(text)) {
    return false;
  }
  return (
    /[(){}\[\]=<>+\-*/&|!?:;]/.test(text) ||
    /[A-Za-z_]\w*\s*\(/.test(text) ||
    CODE_KEYWORDS.test(text)
  );
}

/** 反引号里的短代码片段（如 `exit 0`）：长度可放宽到 4，但必须有代码信号 */
function looksLikeShortCode(text: string): boolean {
  if (text.length < 4 || CJK_TEST.test(text)) {
    return false;
  }
  return (
    /[(){}\[\]=<>+\-*/&|!?:;]/.test(text) ||
    /[A-Za-z_]\w*\s*\(/.test(text) ||
    /[A-Za-z_]\w*\s+[A-Za-z0-9_$]/.test(text)
  );
}

function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

interface ParsedEvidence {
  readonly citedPath?: string;
  readonly citedLine?: number;
  readonly citedEndLine?: number;
  readonly body: string;
}

function parseLineNumber(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) && value > 0 ? value : undefined;
}

function parseEvidenceEntry(entry: string): ParsedEvidence {
  const trimmed = entry.trim();
  const lineMatch = LINE_REFERENCE.exec(trimmed);
  if (lineMatch !== null) {
    const citedLine = parseLineNumber(lineMatch[1]);
    const citedEndLine = parseLineNumber(lineMatch[2]);
    return {
      ...(citedLine !== undefined ? { citedLine } : {}),
      ...(citedEndLine !== undefined ? { citedEndLine } : {}),
      body: lineMatch[3] ?? trimmed,
    };
  }
  const reference = EVIDENCE_REFERENCE.exec(trimmed);
  if (reference !== null) {
    const path = reference[1]?.trim();
    const citedLine = parseLineNumber(reference[2]);
    const citedEndLine = parseLineNumber(reference[3]);
    return {
      ...(path ? { citedPath: path } : {}),
      ...(citedLine !== undefined ? { citedLine } : {}),
      ...(citedEndLine !== undefined ? { citedEndLine } : {}),
      body: reference[4] ?? trimmed,
    };
  }
  return { body: trimmed };
}

function trimCodeEdges(text: string): string {
  return text
    .replace(/^[\s`"'*\-•>+#]+/, "")
    .replace(/[\s`"'*;,，。；：、]+$/, "")
    .trim();
}

/** 把一条 evidence 拆成候选代码片段：保留原文，不做语义改写 */
export function evidenceCodeSegments(entry: string): readonly string[] {
  const { body } = parseEvidenceEntry(entry);
  return body
    .split(/\r?\n|;|\.{3,}|…/)
    .map((segment) => segment.replace(/^[\s`"'*\-•]+/, "").replace(/[\s`"']+$/, ""))
    .map(normalize)
    .filter((segment) => looksLikeCode(segment));
}

/**
 * 从 evidence 条目中提取更多可核对片段（保持 strict segments 不变，新增宽容提取）：
 * - 反引号中的代码（含行内短片段）；
 * - 去掉中文说明后的代码 span；
 * - 去掉常见行号/hunk/diff 前缀后的代码。
 * 不做语义改写；纯中文/编造代码仍不会匹配。
 */
function evidenceCodeCandidates(entry: string): readonly string[] {
  const { body } = parseEvidenceEntry(entry);
  const out: string[] = [...evidenceCodeSegments(entry)];
  const add = (raw: string, short = false): void => {
    const cleaned = trimCodeEdges(normalize(raw));
    if (cleaned.length === 0) {
      return;
    }
    if ((short ? looksLikeShortCode(cleaned) : looksLikeCode(cleaned)) && !out.includes(cleaned)) {
      out.push(cleaned);
    }
  };
  // fenced code blocks
  for (const match of body.matchAll(/```[^\n]*\n([\s\S]*?)```/g)) {
    for (const line of (match[1] ?? "").split(/\r?\n/)) {
      add(line);
    }
  }
  // inline backticks (含短代码，如 `exit 0`)
  const withoutFences = body.replace(/```[\s\S]*?```/g, " ");
  for (const match of withoutFences.matchAll(/`([^`\n]+)`/g)) {
    add(match[1] ?? "", true);
  }
  // 去掉中文字符后的残余代码 span
  for (const part of body.split(CJK_SPLIT)) {
    const cleaned = trimCodeEdges(normalize(part));
    if (cleaned.length === 0) continue;
    add(cleaned);
    // 中文与代码粘连时，进一步按中文标点/逗号切分残余
    for (const piece of cleaned.split(/[,，。；;:：、（）()\[\]【】]+/)) {
      const p = trimCodeEdges(normalize(piece));
      if (p.length > 0) add(p, true);
    }
  }
  return out;
}

function sameFile(a: string, b: string): boolean {
  const na = normalizeRepoPath(a);
  const nb = normalizeRepoPath(b);
  if (na === nb) return true;
  if (na.endsWith("/" + nb) || nb.endsWith("/" + na)) return true;
  return na.split("/").pop() === nb.split("/").pop();
}

function normalizeRepoPath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "").trim().toLowerCase();
}

/**
 * 判定一个候选的 evidence 是否至少有一条能在 `fileText` 中定位。
 *
 * - `fileText === null`：不可核对，调用方应 fail-open；
 * - 无代码片段 / 有片段但都不命中：`unverified`；
 * - 跨文件引用通过 options.readFile 读取，读不到记为 `unverifiable`；
 * - 命中：`grounded`。
 */
export interface EvidenceGroundingOptions {
  /** finding 自己的文件路径；用于区分同文件与跨文件 evidence 引用 */
  readonly file?: string;
  /** 读取被引用文件（仓库相对路径）；缺省/返回 null 时跨文件引用记为 unverifiable */
  readonly readFile?: (file: string) => string | null;
}

function matchesSegment(segment: string, normalizedFile: string, windowSize: number): boolean {
  if (segment.length <= windowSize) {
    return normalizedFile.includes(segment);
  }
  // 长片段允许“前缀窗口”命中：模型常在代码后追加中文解释或把多行拼成一段。
  return normalizedFile.includes(segment.slice(0, windowSize));
}

interface TargetText {
  readonly normalized: string;
  readonly lines: readonly string[];
}

function toTargetText(raw: string): TargetText {
  return {
    normalized: normalize(raw),
    lines: raw.split(/\r?\n/).map((line) => normalize(line)),
  };
}

/** 取引用行附近（±LINE_WINDOW_RADIUS）的归一化文本；用于优先做行感知匹配 */
function nearLineText(
  target: TargetText,
  citedLine: number | undefined,
  citedEndLine: number | undefined,
): string | null {
  if (citedLine === undefined) return null;
  const lastLine = Math.max(citedLine, citedEndLine ?? citedLine);
  const start = Math.max(1, citedLine - LINE_WINDOW_RADIUS);
  const end = Math.min(target.lines.length, lastLine + LINE_WINDOW_RADIUS);
  if (start > end) return null;
  return target.lines.slice(start - 1, end).join(" ");
}

export function groundFindingEvidence(
  candidate: Pick<Finding, "evidence"> | { readonly evidence?: unknown },
  fileText: string | null,
  minMatchChars: number,
  options?: EvidenceGroundingOptions,
): EvidenceGroundingResult {
  const evidence = Array.isArray((candidate as { evidence?: unknown }).evidence)
    ? ((candidate as { evidence: readonly unknown[] }).evidence)
    : [];
  const entries = evidence.filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0);
  if (fileText === null) {
    return { status: "unverifiable", checkedEntries: entries.length, matchedEntries: 0 };
  }
  const windowSize = Math.max(8, Math.min(200, Math.floor(minMatchChars)));
  const selfTarget = toTargetText(fileText);
  const findingFile = options?.file;
  const crossFileCache = new Map<string, TargetText | null>();
  const readCrossFile = (path: string): TargetText | null => {
    if (options?.readFile === undefined) return null;
    if (!crossFileCache.has(path)) {
      const raw = options.readFile(path);
      crossFileCache.set(path, raw === null ? null : toTargetText(raw));
    }
    return crossFileCache.get(path) ?? null;
  };
  let matchedEntries = 0;
  let checkableCodeEntries = 0;
  let unverifiableCrossEntries = 0;
  for (const entry of entries) {
    const parsed = parseEvidenceEntry(entry);
    const candidates = evidenceCodeCandidates(entry);
    if (candidates.length === 0) {
      continue;
    }
    const citedPath = parsed.citedPath;
    const isCross = findingFile !== undefined && citedPath !== undefined && !sameFile(citedPath, findingFile);
    let targetText: TargetText | null = selfTarget;
    if (isCross) {
      const text = readCrossFile(citedPath);
      if (text === null) {
        unverifiableCrossEntries += 1;
        continue;
      }
      targetText = text;
    }
    checkableCodeEntries += 1;
    const nearText = nearLineText(targetText, parsed.citedLine, parsed.citedEndLine);
    const grounded = candidates.some((segment) => {
      // 1) 行号锚点优先：在引用行附近匹配，避免同名/通用短片段在文件任意位置误命中。
      if (nearText !== null && matchesSegment(segment, nearText, windowSize)) {
        return true;
      }
      // 2) 无行号，或长片段（可能跨行/被拼接/行号是 hunk 相对）时，回退全文件匹配；
      //    短片段一旦给出了行号，必须落在引用行附近，防止通用代码误判 grounded。
      if (parsed.citedLine !== undefined && segment.length <= windowSize) {
        return false;
      }
      return matchesSegment(segment, targetText.normalized, windowSize);
    });
    if (grounded) {
      matchedEntries += 1;
    }
  }
  if (matchedEntries > 0) {
    return { status: "grounded", checkedEntries: entries.length, matchedEntries };
  }
  // 只有跨文件引用且被引用文件不可读：不是“代码不存在”，按不可核对 fail-open。
  if (checkableCodeEntries === 0 && unverifiableCrossEntries > 0) {
    return { status: "unverifiable", checkedEntries: entries.length, matchedEntries: 0 };
  }
  return {
    status: "unverified",
    checkedEntries: entries.length,
    matchedEntries: 0,
  };
}
