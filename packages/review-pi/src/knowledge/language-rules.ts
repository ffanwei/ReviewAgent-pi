import {
  LANGUAGE_RULE_TEXTS,
  type AstLanguage,
} from "./language-rule-texts.js";
import {
  CONFIG_RULE_TEXTS,
  DEFAULT_RULE_TEXT,
  type ConfigRule,
} from "./config-rule-texts.js";

/**
 * 语言/配置文件缺陷清单的选择与拼装（ADR-0118）。
 *
 * - 支持 8 种代码语言（java / typescript / python / go / cpp / rust / csharp / php）；
 *   rust / csharp / php 仅用于规则注入，codeintel 的 AST 解析器仍不支持它们；
 * - 支持常见配置文件与路径专用规则（package.json、composer.json、GitHub
 *   workflows/config、pom.xml、build.gradle、Cargo.toml、mapper/dao XML、JSON、
 *   YAML、properties、Terraform、SQL、Protobuf），路径专用规则优先于通用扩展名；
 * - 未命中专用规则且非文档类的文件走中文 default 清单；Markdown/纯文档不注入；
 * - 组内混合规则时用 `<rules for="…">` 按规则标注，避免模型把一种规则套到
 *   另一种文件上；规则块只作为 Phase 5 的附加段，不进入 system prompt。
 */

export type LanguageRuleMode = "mr" | "repo";
export type LanguageRuleVariant =
  | "default"
  | "precision-broad-scope"
  | "precision-neutral-scope";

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
  ".rs": "rust",
  ".cs": "csharp",
  ".php": "php",
  ".phtml": "php",
};

/** 固定顺序 = 规则块顺序，保证同一文件集合的提示词字节稳定 */
const LANGUAGE_ORDER: readonly AstLanguage[] = [
  "java",
  "typescript",
  "python",
  "go",
  "cpp",
  "rust",
  "csharp",
  "php",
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

/** 2026-12-28 实验 precision-broad-scope 的 MR 前言：与放宽后的 P 档范围口径对齐。 */
const BROAD_PREAMBLE_MR = [
  "以下是与本次变更文件语言相关的检查清单。",
  "只把清单用于本次新增/修改行；不要报仓库里本来存在、且不是本次变更引入或加重的问题。",
  "清单中的条目均可作为候选方向；只要与本次变更相关并有 diff 证据，即可产出候选。",
].join("\n");

/** 2026-12-28 实验 precision-neutral-scope 的 MR 前言：只去掉禁止，不正面列举/鼓励类别。 */
const NEUTRAL_PREAMBLE_MR = [
  "以下是与本次变更文件语言相关的检查清单，供检视参考。",
  "只把清单用于本次新增/修改行；不要报仓库里本来存在、且不是本次变更引入或加重的问题。",
  "只在有本次 diff 证据支撑时产出候选。",
].join("\n");

/** 固定顺序 = 规则块顺序，保证同一文件集合的提示词字节稳定（新规则追加在语言块之后） */
const CONFIG_RULE_ORDER: readonly ConfigRule[] = [
  "package_json",
  "composer_json",
  "github_workflows",
  "github_config",
  "pom_xml",
  "build_gradle",
  "cargo_toml",
  "mapper_dao_xml",
  "json",
  "yaml",
  "properties",
  "terraform",
  "sql",
  "protobuf",
];

const DOCUMENT_EXTENSIONS = new Set([
  ".md",
  ".markdown",
  ".mdx",
  ".txt",
  ".rst",
  ".adoc",
]);

export type RuleId = AstLanguage | ConfigRule | "default";

function normalizePath(filePath: string): string {
  return filePath.trim().replaceAll("\\", "/");
}

function baseNameOf(filePath: string): string {
  const normalized = normalizePath(filePath);
  return normalized.split("/").at(-1) ?? normalized;
}

export function astLanguageOf(filePath: string): AstLanguage | undefined {
  const base = baseNameOf(filePath);
  const dot = base.lastIndexOf(".");
  if (dot <= 0) {
    return undefined;
  }
  return LANGUAGE_BY_EXTENSION[base.slice(dot).toLowerCase()];
}

/**
 * 配置/路径专用规则解析：路径专用规则优先于通用扩展名（例如
 * package.json > json、.github/workflows/*.yml > yaml、pom.xml > xml）。
 */
export function configRuleOf(filePath: string): ConfigRule | undefined {
  const normalized = normalizePath(filePath).toLowerCase();
  const base = baseNameOf(filePath).toLowerCase();
  if (/(^|\/)\.github\/workflows\/.+\.ya?ml$/.test(normalized)) {
    return "github_workflows";
  }
  if (/(^|\/)\.github\/.+\.ya?ml$/.test(normalized)) {
    return "github_config";
  }
  if (base === "package.json") {
    return "package_json";
  }
  if (base === "composer.json") {
    return "composer_json";
  }
  if (base === "pom.xml") {
    return "pom_xml";
  }
  if (base === "build.gradle") {
    return "build_gradle";
  }
  if (base === "cargo.toml") {
    return "cargo_toml";
  }
  if (
    base.endsWith(".xml") &&
    (base.includes("mapper") || base.includes("dao"))
  ) {
    return "mapper_dao_xml";
  }
  const dot = base.lastIndexOf(".");
  if (dot <= 0) {
    return undefined;
  }
  switch (base.slice(dot)) {
    case ".json":
    case ".json5":
    case ".jsonc":
      return "json";
    case ".yaml":
    case ".yml":
      return "yaml";
    case ".properties":
      return "properties";
    case ".tf":
    case ".tofu":
    case ".hcl":
    case ".tfvars":
      return "terraform";
    case ".sql":
      return "sql";
    case ".proto":
      return "protobuf";
    default:
      return undefined;
  }
}

/**
 * 文件 → 规则 ID：代码语言 > 配置/路径规则 > default（文档类文件不注入）。
 */
export function fileRuleOf(filePath: string): RuleId | undefined {
  const language = astLanguageOf(filePath);
  if (language !== undefined) {
    return language;
  }
  const config = configRuleOf(filePath);
  if (config !== undefined) {
    return config;
  }
  const base = baseNameOf(filePath);
  const dot = base.lastIndexOf(".");
  if (dot > 0 && DOCUMENT_EXTENSIONS.has(base.slice(dot).toLowerCase())) {
    return undefined;
  }
  return "default";
}

function ruleTextOf(rule: RuleId): string {
  if (rule === "default") {
    return DEFAULT_RULE_TEXT;
  }
  if (Object.prototype.hasOwnProperty.call(LANGUAGE_RULE_TEXTS, rule)) {
    return LANGUAGE_RULE_TEXTS[rule as AstLanguage];
  }
  return CONFIG_RULE_TEXTS[rule as ConfigRule];
}

/**
 * 按文件集合拼装语言/配置规则块；没有命中任何规则（或全是文档类文件）时
 * 返回 undefined（不注入空段，提示词字节保持不变）。
 */
export function buildLanguageRulesText(
  files: readonly string[],
  mode: LanguageRuleMode,
  variant: LanguageRuleVariant = "default",
): string | undefined {
  const byRule = new Map<RuleId, string[]>();
  for (const file of files) {
    const rule = fileRuleOf(file);
    if (rule === undefined) {
      continue;
    }
    const bucket = byRule.get(rule);
    if (bucket === undefined) {
      byRule.set(rule, [file]);
    } else if (!bucket.includes(file)) {
      bucket.push(file);
    }
  }
  if (byRule.size === 0) {
    return undefined;
  }

  const ruleOrder: readonly RuleId[] = [
    ...LANGUAGE_ORDER,
    ...CONFIG_RULE_ORDER,
    "default",
  ];
  const blocks: string[] = [];
  for (const rule of ruleOrder) {
    const bucket = byRule.get(rule);
    if (bucket === undefined) {
      continue;
    }
    const paths = [...bucket].sort(compareText).join(", ");
    blocks.push(
      [
        `<rules for="${paths}">`,
        ruleTextOf(rule),
        "</rules>",
      ].join("\n"),
    );
  }
  const preamble =
    mode !== "mr"
      ? PREAMBLE[mode]
      : variant === "precision-broad-scope"
        ? BROAD_PREAMBLE_MR
        : variant === "precision-neutral-scope"
          ? NEUTRAL_PREAMBLE_MR
          : PREAMBLE.mr;
  return `${preamble}\n\n${blocks.join("\n\n")}`;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
