import {
  LANGUAGE_RULE_TEXTS,
  type AstLanguage,
} from "./language-rule-texts.js";
import {
  OCR_DEFAULT_RULE_DOC,
  OCR_LANGUAGE_RULE_TEXTS,
  OCR_RULE_DOC_ORDER,
  OCR_RULE_PATH_RULES,
} from "./ocr-language-rule-texts.js";
import type { LanguageRuleProfile } from "../shared/config-limits.js";

/**
 * 语言缺陷清单的选择与拼装（ADR-0118）。
 *
 * - `defect`：只支持 AST 已支持的 5 种语言，按扩展名分组；组内混合语言时用
 *   `<rules for="…">` 按文件标注，避免模型把一种语言的规则套到另一种语言上；
 * - `ocr`：复用 OCR 的完整语言/文件类型清单（64 份，已翻译为中文），按 OCR
 *   的 path_rule_map 顺序解析，未命中回落到 default；同样按文档分块；
 * - 规则块只作为 Phase 5 的附加段，不进入 system prompt。
 */

export type LanguageRuleMode = "mr" | "repo";
export type { LanguageRuleProfile };

const LANGUAGE_BY_EXTENSION: Readonly<Record<string, AstLanguage>> = {
  ".java": "java",
  ".ts": "typescript",
  ".tsx": "typescript",
  ".js": "typescript",
  ".jsx": "typescript",
  ".mjs": "typescript",
  ".cjs": "typescript",
  ".py": "python",
  ".go": "go",
  ".c": "cpp",
  ".h": "cpp",
  ".cc": "cpp",
  ".cpp": "cpp",
  ".cxx": "cpp",
  ".hpp": "cpp",
  ".hh": "cpp",
  ".hxx": "cpp",
};

/** 固定顺序 = 规则块顺序，保证同一文件集合的提示词字节稳定 */
const LANGUAGE_ORDER: readonly AstLanguage[] = [
  "java",
  "typescript",
  "python",
  "go",
  "cpp",
];

const PREAMBLE: Readonly<Record<LanguageRuleMode, string>> = {
  repo: [
    "以下是与本组文件语言相关的缺陷检查清单。",
    "只把清单用于发现可被具体证据与失败场景支撑的问题；命中真实缺陷才产出候选，不要为了覆盖清单而报风格、命名、拼写、注释类问题。",
  ].join("\n"),
  mr: [
    "以下是与本次变更文件语言相关的缺陷检查清单。",
    "只把清单用于本次新增/修改行；不要报仓库里本来存在、且不是本次变更引入或加重的问题。",
    "命中真实缺陷才产出候选，不要为了覆盖清单而报风格、命名、拼写、注释类问题。",
  ].join("\n"),
};

const OCR_PREAMBLE: Readonly<Record<LanguageRuleMode, string>> = {
  repo: [
    "以下是与本组文件语言相关的完整检视清单。",
    "清单包含正确性、安全、性能、可维护性、测试覆盖等条目，也可能包含命名、注释、格式类提示。",
    "只把清单用于发现可被具体证据与失败场景支撑的问题；清单是提示，不是必须逐条报告。",
  ].join("\n"),
  mr: [
    "以下是与本次变更文件语言相关的完整检视清单。",
    "清单包含正确性、安全、性能、可维护性、测试覆盖等条目，也可能包含命名、注释、格式类提示。",
    "只把清单用于本次新增/修改行；不要报仓库里本来存在、且不是本次变更引入或加重的问题。",
    "清单是提示，不是必须逐条报告；只有能用具体证据和失败场景支撑的真实缺陷才产出候选。",
  ].join("\n"),
};

const REGEX_SPECIALS = "\\^$.*+?()[]{}|";

const OCR_MATCHERS: readonly { readonly doc: string; readonly pattern: RegExp }[] =
  OCR_RULE_PATH_RULES.flatMap((rule) =>
    expandBraces(rule.pattern).map((pattern) => ({
      doc: rule.doc,
      pattern: globToRegExp(pattern.toLowerCase()),
    })),
  );

const OCR_DOC_ORDER = new Map(
  OCR_RULE_DOC_ORDER.map((doc, index) => [doc, index] as const),
);

export function astLanguageOf(filePath: string): AstLanguage | undefined {
  const normalized = filePath.trim().replaceAll("\\", "/");
  const base = normalized.split("/").at(-1) ?? normalized;
  const dot = base.lastIndexOf(".");
  if (dot <= 0) {
    return undefined;
  }
  return LANGUAGE_BY_EXTENSION[base.slice(dot).toLowerCase()];
}

/**
 * 按文件集合拼装语言规则块；没有命中支持的语言时返回 undefined
 * （不注入空段，提示词字节保持不变）。
 */
export function buildLanguageRulesText(
  files: readonly string[],
  mode: LanguageRuleMode,
  profile: LanguageRuleProfile = "defect",
): string | undefined {
  return profile === "ocr"
    ? buildOcrLanguageRulesText(files, mode)
    : buildDefectLanguageRulesText(files, mode);
}

function buildDefectLanguageRulesText(
  files: readonly string[],
  mode: LanguageRuleMode,
): string | undefined {
  const byLanguage = new Map<AstLanguage, string[]>();
  for (const file of files) {
    const language = astLanguageOf(file);
    if (language === undefined) {
      continue;
    }
    const bucket = byLanguage.get(language);
    if (bucket === undefined) {
      byLanguage.set(language, [file]);
    } else if (!bucket.includes(file)) {
      bucket.push(file);
    }
  }
  if (byLanguage.size === 0) {
    return undefined;
  }

  const blocks: string[] = [];
  for (const language of LANGUAGE_ORDER) {
    const bucket = byLanguage.get(language);
    if (bucket === undefined) {
      continue;
    }
    const paths = [...bucket].sort(compareText).join(", ");
    blocks.push(
      [
        `<rules for="${paths}">`,
        LANGUAGE_RULE_TEXTS[language],
        "</rules>",
      ].join("\n"),
    );
  }
  return `${PREAMBLE[mode]}\n\n${blocks.join("\n\n")}`;
}

function buildOcrLanguageRulesText(
  files: readonly string[],
  mode: LanguageRuleMode,
): string | undefined {
  if (files.length === 0) {
    return undefined;
  }
  const byDoc = new Map<string, string[]>();
  for (const file of files) {
    const doc = ocrRuleDocFor(file);
    const bucket = byDoc.get(doc);
    if (bucket === undefined) {
      byDoc.set(doc, [file]);
    } else if (!bucket.includes(file)) {
      bucket.push(file);
    }
  }
  const docs = [...byDoc.keys()].sort((left, right) => {
    const leftOrder = OCR_DOC_ORDER.get(left) ?? Number.MAX_SAFE_INTEGER;
    const rightOrder = OCR_DOC_ORDER.get(right) ?? Number.MAX_SAFE_INTEGER;
    return leftOrder - rightOrder || compareText(left, right);
  });
  const blocks = docs.map((doc) => {
    const paths = [...(byDoc.get(doc) ?? [])].sort(compareText).join(", ");
    return [`<rules for="${paths}">`, OCR_LANGUAGE_RULE_TEXTS[doc] ?? "", "</rules>"].join(
      "\n",
    );
  });
  return `${OCR_PREAMBLE[mode]}\n\n${blocks.join("\n\n")}`;
}

/** OCR path_rule_map：首个命中生效；未命中回落 default。 */
export function ocrRuleDocFor(filePath: string): string {
  const normalized = filePath.trim().replaceAll("\\", "/").toLowerCase();
  for (const matcher of OCR_MATCHERS) {
    if (matcher.pattern.test(normalized)) {
      return matcher.doc;
    }
  }
  return OCR_DEFAULT_RULE_DOC;
}

function expandBraces(pattern: string): string[] {
  const open = pattern.indexOf("{");
  if (open < 0) {
    return [pattern];
  }
  const close = pattern.indexOf("}", open + 1);
  if (close < 0) {
    return [pattern];
  }
  const prefix = pattern.slice(0, open);
  const suffix = pattern.slice(close + 1);
  return pattern
    .slice(open + 1, close)
    .split(",")
    .flatMap((option) => expandBraces(`${prefix}${option}${suffix}`));
}

/** 轻量 glob：支持 `**`、目录前缀通配、`*`、`?`；路径与模式均按小写匹配。 */
function globToRegExp(pattern: string): RegExp {
  let source = "^";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index]!;
    if (char === "*") {
      if (pattern[index + 1] === "*") {
        if (pattern[index + 2] === "/") {
          source += "(?:.*/)?";
          index += 2;
        } else {
          source += ".*";
          index += 1;
        }
      } else {
        source += "[^/]*";
      }
    } else if (char === "?") {
      source += "[^/]";
    } else {
      source += REGEX_SPECIALS.includes(char) ? "\\" + char : char;
    }
  }
  return new RegExp(source + "$");
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
