// Translate the OCR language rule docs (English) into Simplified Chinese.
//
// Source: D:/Project/open-code-review/internal/config/rules/rule_docs
// Output: .scratch/exp-context-impact/ocr-rule-zh/<doc>.md
//
// Uses the configured reviewer endpoint from the benchmark config; the API key
// is read from the file and never printed.

import fs from "node:fs";
import path from "node:path";

const ROOT = "D:/Project/ReviewAgent-pi";
const OCR = "D:/Project/open-code-review";
const SRC = path.join(OCR, "internal/config/rules/rule_docs");
const OUT = path.join(ROOT, ".scratch/exp-context-impact/ocr-rule-zh");
const CONFIG = "C:/Users/Li/.PiAgent/benchmark-aacr-v2-relax-prompt-50.json";
const CONCURRENCY = 4;
const MAX_ATTEMPTS = 3;

const cfg = JSON.parse(fs.readFileSync(CONFIG, "utf8"));
const baseUrl = cfg.reviewer.baseUrl.replace(/\/$/, "");
const apiKey = cfg.reviewer.apiKey;
const model = cfg.model.default;
if (!apiKey) throw new Error("reviewer.apiKey missing");

fs.mkdirSync(OUT, { recursive: true });

const docs = fs
  .readdirSync(SRC)
  .filter((name) => name.endsWith(".md"))
  .sort();

const SYSTEM = `你是技术文档翻译。把用户给出的英文代码检视规则 Markdown 完整翻译成简体中文。
要求：
- 保留所有 Markdown 标题层级、列表、表格、代码块、反引号标识符、命令、API/类型/函数名；
- 代码块内的代码不翻译，只翻译代码注释；
- 不增删条目，不总结，不解释，不输出任何前后缀；
- 只输出翻译后的 Markdown 正文。`;

function stripFence(text) {
  const trimmed = text.trim();
  const m = trimmed.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i);
  return m ? m[1].trim() : trimmed;
}

async function translate(name) {
  const src = fs.readFileSync(path.join(SRC, name), "utf8");
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    try {
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0.1,
          max_tokens: 20000,
          messages: [
            { role: "system", content: SYSTEM },
            { role: "user", content: src },
          ],
        }),
      });
      const body = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${body.slice(0, 300)}`);
      const json = JSON.parse(body);
      const content = stripFence(json.choices?.[0]?.message?.content ?? "");
      if (!content) throw new Error("empty translation");
      fs.writeFileSync(path.join(OUT, name), content + "\n", "utf8");
      console.log(`ok ${name} ${content.length}`);
      return;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`retry ${attempt}/${MAX_ATTEMPTS} ${name}: ${message}`);
      if (attempt === MAX_ATTEMPTS) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1500 * attempt));
    }
  }
}

let cursor = 0;
const workers = Array.from({ length: CONCURRENCY }, async () => {
  while (cursor < docs.length) {
    const index = cursor;
    cursor += 1;
    await translate(docs[index]);
  }
});

await Promise.all(workers);
fs.writeFileSync(
  path.join(OUT, "_meta.json"),
  JSON.stringify(
    {
      source: SRC,
      generatedAt: new Date().toISOString(),
      model,
      docs: docs.length,
    },
    null,
    2,
  ),
  "utf8",
);
console.log(`done ${docs.length}`);
