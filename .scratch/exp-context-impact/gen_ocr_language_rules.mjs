// Generate packages/review-pi/src/knowledge/ocr-language-rule-texts.ts from
// the Chinese translations in .scratch/exp-context-impact/ocr-rule-zh and the
// OCR path_rule_map. Run after translate_ocr_rules.mjs.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const ROOT = "D:/Project/ReviewAgent-pi";
const OCR = "D:/Project/open-code-review";
const ZH = path.join(ROOT, ".scratch/exp-context-impact/ocr-rule-zh");
const OUT = path.join(
  ROOT,
  "packages/review-pi/src/knowledge/ocr-language-rule-texts.ts",
);

const systemRules = JSON.parse(
  fs.readFileSync(
    path.join(OCR, "internal/config/rules/system_rules.json"),
    "utf8",
  ),
);
const defaultDoc = String(systemRules.default_rule).replace(/\.md$/, "");
const pathRules = Object.entries(systemRules.path_rule_map ?? {}).map(
  ([pattern, doc]) => ({ pattern, doc: String(doc).replace(/\.md$/, "") }),
);

const docs = fs
  .readdirSync(ZH)
  .filter((name) => name.endsWith(".md"))
  .sort();
const texts = {};
for (const name of docs) {
  texts[name.slice(0, -3)] = fs.readFileSync(path.join(ZH, name), "utf8").trimEnd();
}

const docOrder = [];
for (const rule of pathRules) {
  if (!docOrder.includes(rule.doc) && texts[rule.doc] !== undefined) {
    docOrder.push(rule.doc);
  }
}
if (!docOrder.includes(defaultDoc)) docOrder.push(defaultDoc);
for (const name of Object.keys(texts).sort()) {
  if (!docOrder.includes(name)) docOrder.push(name);
}

const sourceHash = crypto
  .createHash("sha256")
  .update(fs.readFileSync(path.join(OCR, "internal/config/rules/system_rules.json")))
  .update(
    docs
      .map((name) => `${name}\0${fs.readFileSync(path.join(ZH, name), "utf8")}`)
      .join("\0"),
  )
  .digest("hex");

const lines = [
  "/**",
  " * OCR 全量语言/文件类型检视清单（中文翻译）。",
  " *",
  " * 生成文件，不要手改：",
  " * - 真源：D:/Project/open-code-review/internal/config/rules/rule_docs/*.md",
  " * - 翻译：.scratch/exp-context-impact/ocr-rule-zh/*.md",
  " * - 生成：.scratch/exp-context-impact/gen_ocr_language_rules.mjs",
  ` * - 源哈希：${sourceHash}`,
  " *",
  " * 与 language-rule-texts.ts（ADR-0118 的缺陷导向子集）并行存在；",
  " * 由 limits.languageRules.profile = \"ocr\" 选择。",
  " */",
  "",
  "export interface OcrRulePathRule {",
  "  readonly pattern: string;",
  "  readonly doc: string;",
  "}",
  "",
  `export const OCR_DEFAULT_RULE_DOC = ${JSON.stringify(defaultDoc)};`,
  "",
  "export const OCR_RULE_PATH_RULES: readonly OcrRulePathRule[] = [",
  ...pathRules.map(
    (rule) =>
      `  { pattern: ${JSON.stringify(rule.pattern)}, doc: ${JSON.stringify(rule.doc)} },`,
  ),
  "];",
  "",
  "export const OCR_RULE_DOC_ORDER: readonly string[] = [",
  ...docOrder.map((doc) => `  ${JSON.stringify(doc)},`),
  "];",
  "",
  "export const OCR_LANGUAGE_RULE_TEXTS: Readonly<Record<string, string>> = {",
];
for (const [doc, text] of Object.entries(texts)) {
  lines.push(`  ${JSON.stringify(doc)}: ${JSON.stringify(text)},`);
}
lines.push("};", "");
fs.writeFileSync(OUT, lines.join("\n"), "utf8");
console.log(`wrote ${OUT}: ${Object.keys(texts).length} docs, ${pathRules.length} rules`);
