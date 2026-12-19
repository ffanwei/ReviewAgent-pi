const fs = require("fs");
const path = require("path");

const root = "D:/Project/ReviewAgent-pi";
const dist = path.join(root, "packages/review-pi/dist");
const phases = require(path.join(dist, "loop/phases.js"));
const { LANGUAGE_RULE_TEXTS } = require(path.join(dist, "knowledge/language-rule-texts.js"));
const { buildLanguageRulesText } = require(path.join(dist, "knowledge/language-rules.js"));

const tplPath = path.join(root, ".scratch/exp-context-impact/phase5-language-prompts.template.md");
const outPath = path.join(root, "docs/design/阶段五通用检视-各语言注入提示词.md");

function preamble(mode) {
  const full = buildLanguageRulesText(["src/main/java/com/example/Foo.java"], mode);
  if (full === undefined) throw new Error("no language-rules text for preamble");
  const idx = full.indexOf("\n\n<rules");
  if (idx < 0) throw new Error("no <rules> block in language-rules text");
  return full.slice(0, idx);
}

const map = {
  "{{PHASE5_MR}}": phases.PHASE_INSTRUCTIONS[4],
  "{{TEST_NOTE_FALSE}}": phases.buildTestFilePhaseNote(false),
  "{{TEST_NOTE_TRUE}}": phases.buildTestFilePhaseNote(true),
  "{{PHASE5_REPO}}": phases.SCAN_PHASE_INSTRUCTIONS[4],
  "{{PREAMBLE_MR}}": preamble("mr"),
  "{{PREAMBLE_REPO}}": preamble("repo"),
  "{{JAVA}}": LANGUAGE_RULE_TEXTS.java,
  "{{TYPESCRIPT}}": LANGUAGE_RULE_TEXTS.typescript,
  "{{PYTHON}}": LANGUAGE_RULE_TEXTS.python,
  "{{GO}}": LANGUAGE_RULE_TEXTS.go,
  "{{CPP}}": LANGUAGE_RULE_TEXTS.cpp,
};

let out = fs.readFileSync(tplPath, "utf8");
for (const [key, value] of Object.entries(map)) {
  if (!out.includes(key)) throw new Error(`template missing placeholder ${key}`);
  out = out.split(key).join(value);
}
if (out.includes("{{")) {
  throw new Error("unreplaced placeholder remains: " + out.match(/\{\{[^}]+\}\}/)?.[0]);
}

fs.writeFileSync(outPath, out, "utf8");
console.log("wrote", outPath, out.length, "chars");
