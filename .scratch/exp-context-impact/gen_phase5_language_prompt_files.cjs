const fs = require("fs");
const path = require("path");

const root = "D:/Project/ReviewAgent-pi";
const dist = path.join(root, "packages/review-pi/dist");
const phases = require(path.join(dist, "loop/phases.js"));
const { LANGUAGE_RULE_TEXTS } = require(path.join(dist, "knowledge/language-rule-texts.js"));
const { buildLanguageRulesText } = require(path.join(dist, "knowledge/language-rules.js"));

const outDir = path.join(root, "docs/design/阶段五通用检视-各语言提示词");
fs.mkdirSync(outDir, { recursive: true });

const F = "```";

function preamble(mode) {
  const full = buildLanguageRulesText(["src/main/java/com/example/Foo.java"], mode);
  if (full === undefined) throw new Error("no language-rules text for preamble");
  const idx = full.indexOf("\n\n<rules");
  if (idx < 0) throw new Error("no <rules> block in language-rules text");
  return full.slice(0, idx);
}

const PRE = { mr: preamble("mr"), repo: preamble("repo") };

function write(name, lines) {
  fs.writeFileSync(path.join(outDir, name), lines.join("\n") + "\n", "utf8");
  console.log("wrote", name);
}

const LANGS = [
  {
    key: "java",
    file: "java.md",
    title: "Java",
    exts: "`.java`",
    symbol: "是（`java`）",
  },
  {
    key: "typescript",
    file: "typescript.md",
    title: "TypeScript / JavaScript",
    exts: "`.ts` `.tsx` `.js` `.jsx` `.mjs` `.cjs`",
    symbol: "是（`typescript`，TS 与 JS 共用）",
  },
  {
    key: "python",
    file: "python.md",
    title: "Python",
    exts: "`.py`",
    symbol: "是（`python`）",
  },
  {
    key: "go",
    file: "go.md",
    title: "Go",
    exts: "`.go`",
    symbol: "是（`go`）",
  },
  {
    key: "cpp",
    file: "cpp.md",
    title: "C / C++",
    exts: "`.c` `.h` `.cc` `.cpp` `.cxx` `.hpp` `.hh` `.hxx`",
    symbol: "是（`cpp`，C 与 C++ 共用）",
  },
];

for (const L of LANGS) {
  const lines = [];
  lines.push("# " + L.title + " 检视提示词（阶段五通用检视）");
  lines.push("");
  lines.push("> 所属目录：[阶段五通用检视-各语言提示词](README.md)");
  lines.push(">");
  lines.push("> 代码基线：`packages/review-pi` v0.7.0（`132007d`，2026-12-01）");
  lines.push(">");
  lines.push("> 真源：`src/knowledge/language-rule-texts.ts`（清单正文）、`src/knowledge/language-rules.ts`（选择与拼装）。公共层（system prompt、Phase 5 公共指令、测试文件附加段）见 [README.md](README.md#3-公共层)。");
  lines.push("");
  lines.push("## 1. 是否注入");
  lines.push("");
  lines.push("| 项 | 值 |");
  lines.push("|---|---|");
  lines.push("| 语言 | " + L.title + " |");
  lines.push("| 命中扩展名 | " + L.exts + " |");
  lines.push("| 符号解析 | " + L.symbol + " |");
  lines.push("| 注入开关 | `limits.languageRules.mr` / `limits.languageRules.repo`，默认均 `false` |");
  lines.push("| 注入位置 | Phase 5（Deep Reasoning）的 user 消息末尾 |");
  lines.push("");
  lines.push("## 2. L2 语言清单前缀");
  lines.push("");
  lines.push("### MR 模式");
  lines.push("");
  lines.push(F + "text");
  lines.push(PRE.mr);
  lines.push(F);
  lines.push("");
  lines.push("### 全仓 repo 模式");
  lines.push("");
  lines.push(F + "text");
  lines.push(PRE.repo);
  lines.push(F);
  lines.push("");
  lines.push("## 3. L3 语言清单正文");
  lines.push("");
  lines.push(F + "text");
  lines.push(LANGUAGE_RULE_TEXTS[L.key]);
  lines.push(F);
  lines.push("");
  lines.push("## 4. 拼装后的形态");
  lines.push("");
  lines.push(F + "text");
  lines.push("[L1 Phase 5 公共指令]        ← 见 README §3.2（MR）/ §3.4（repo）");
  lines.push("[L1b 测试文件附加段]         ← 仅 MR，见 README §3.3");
  lines.push("[L2 语言清单前缀]            ← 本文件 §2");
  lines.push('<rules for="路径1, 路径2">');
  lines.push("[L3 语言清单正文]            ← 本文件 §3");
  lines.push("</rules>");
  lines.push(F);
  lines.push("");
  lines.push("开关关闭时只发送 L1（MR 还会带 L1b），不出现前缀与 `<rules>` 块；本遍没有命中本语言扩展名时也不会出现。");
  lines.push("");
  write(L.file, lines);
}

const readme = [];
readme.push("# 阶段五通用检视：各语言注入的检视提示词");
readme.push("");
readme.push("> 代码基线：`packages/review-pi` v0.7.0（`132007d`，2026-12-01）");
readme.push(">");
readme.push("> 真源：`src/loop/phases.ts`（Phase 5 指令）、`src/loop/tips-style.ts`（意见表达口径）、`src/knowledge/language-rules.ts`（语言选择与拼装）、`src/knowledge/language-rule-texts.ts`（5 类语言清单）、`src/shared/config-limits.ts`（开关与默认值）、`docs/adr/0118-language-defect-checklists.md`（决策）。");
readme.push(">");
readme.push("> 范围：只列**内置静态提示词**。运行期注入的 diff、`caseId`、issue 描述、工具返回、agent 过程消息、规则 Skill 的会话内容不在本文范围。");
readme.push("");
readme.push("## 0. 结论速览");
readme.push("");
readme.push("| 问题 | 结论 |");
readme.push("|---|---|");
readme.push("| 默认会注入语言清单吗？ | **不会**。`limits.languageRules = { mr: false, repo: false }`，缺省全关。 |");
readme.push("| 哪些语言有内置清单？ | Java、TypeScript/JavaScript、Python、Go、C/C++，共 5 类。 |");
readme.push("| 其他语言呢？ | 不注入语言清单；只收到公共 Phase 5 指令与 system prompt。符号工具也不索引它们，只能用 `review.search_code` 做文本检索。 |");
readme.push("| 注入在哪个阶段？ | 只注入 **Phase 5（Deep Reasoning，候选生成）** 的 user 消息末尾；不进 system prompt，不改 Phase 1–4 / 6。 |");
readme.push("| MR 与全仓的区别？ | `limits.languageRules.mr` 控制 MR，`limits.languageRules.repo` 控制全仓；两套前缀文案不同。 |");
readme.push("| 混语言怎么拼？ | 按语言分块，块头 `<rules for=\"路径1, 路径2\">`；语言顺序 `java → typescript → python → go → cpp`；块内路径排序。 |");
readme.push("");
readme.push("## 1. 文件索引");
readme.push("");
readme.push("| 语言 | 命中扩展名 | 文件 |");
readme.push("|---|---|---|");
for (const L of LANGS) {
  readme.push("| " + L.title + " | " + L.exts + " | [" + L.file + "](" + L.file + ") |");
}
readme.push("| 未内置语言 | 见文件 | [未内置语言.md](未内置语言.md) |");
readme.push("");
readme.push("每个语言文件包含：该语言的 L2 前缀、L3 清单正文、拼装形态。公共层统一放在本 README 的 §3。");
readme.push("");
readme.push("## 2. 提示词层级与拼装顺序");
readme.push("");
readme.push("一条 Phase 5 user 消息按下面的顺序拼装（空段不输出）：");
readme.push("");
readme.push("1. **L1 公共 Phase 5 指令** —— 所有语言、所有通用检视都收到；");
readme.push("2. **L1b 测试文件附加段** —— 仅 MR，由 `limits.testFiles.skip` 决定文案；");
readme.push("3. **L2a 规则 Skill 覆盖段** —— 仅在命中规则 Skill 时出现，不属于语言清单，本文不展开；");
readme.push("4. **L2b 语言清单前缀 + L3 语言清单正文** —— 仅在开关开启且本遍文件命中支持语言时出现。");
readme.push("");
readme.push("L0 是跨请求稳定的 system prompt（MR 用 `SYSTEM_PROMPT`，全仓用 `SCAN_SYSTEM_PROMPT`），不随语言变化；完整文本见 `src/loop/system-prompt.ts`。其中与语言选择直接相关的一句是：");
readme.push("");
readme.push("> 只有字面文本线索（配置键、错误信息、日志文案），或符号工具不支持的语言 → `review_search_code`。");
readme.push("");
readme.push("## 3. 公共层");
readme.push("");
readme.push("### 3.1 L0 system prompt");
readme.push("");
readme.push("不随语言变化，完整文本见 `src/loop/system-prompt.ts` 的 `SYSTEM_PROMPT`（MR）与 `SCAN_SYSTEM_PROMPT`（全仓）。与语言相关的一句：");
readme.push("");
readme.push("> 只有字面文本线索（配置键、错误信息、日志文案），或符号工具不支持的语言 → `review_search_code`。");
readme.push("");
readme.push("### 3.2 L1 公共 Phase 5 指令（MR）");
readme.push("");
readme.push(F + "text");
readme.push(phases.PHASE_INSTRUCTIONS[4]);
readme.push(F);
readme.push("");
readme.push("说明：上面是 `PHASE_INSTRUCTIONS[4]` 本体；其中 `tips.review` 行的通俗表达口径来自 `PLAIN_TIPS_CLAUSE`，导出时已展开。");
readme.push("");
readme.push("### 3.3 L1b 测试文件附加段（仅 MR）");
readme.push("");
readme.push("当 `limits.testFiles.skip = false`（默认）：");
readme.push("");
readme.push(F + "text");
readme.push(phases.buildTestFilePhaseNote(false));
readme.push(F);
readme.push("");
readme.push("当 `limits.testFiles.skip = true`：");
readme.push("");
readme.push(F + "text");
readme.push(phases.buildTestFilePhaseNote(true));
readme.push(F);
readme.push("");
readme.push("### 3.4 L1 公共 Phase 5 指令（全仓 repo 模式）");
readme.push("");
readme.push(F + "text");
readme.push(phases.SCAN_PHASE_INSTRUCTIONS[4]);
readme.push(F);
readme.push("");
readme.push("repo 模式不追加测试文件附加段；`languageRules.repo` 打开时，语言清单仍接在 Phase 5 末尾。");
readme.push("");
readme.push("### 3.5 L2b 语言清单前缀");
readme.push("");
readme.push("MR 模式：");
readme.push("");
readme.push(F + "text");
readme.push(PRE.mr);
readme.push(F);
readme.push("");
readme.push("全仓 repo 模式：");
readme.push("");
readme.push(F + "text");
readme.push(PRE.repo);
readme.push(F);
readme.push("");
readme.push("## 4. 未内置语言");
readme.push("");
readme.push("不在 `LANGUAGE_BY_EXTENSION` 里的扩展名一律不注入语言清单；它们只收到公共 Phase 5 指令。完整列表与说明见 [未内置语言.md](未内置语言.md)。");
readme.push("");
readme.push("## 5. 口径差异与注意事项");
readme.push("");
readme.push("1. **默认关闭**：`limits.languageRules` 缺省全 `false`。开启后 Phase 5 请求字节会变化，`test:replay` 需要重录，历史基线需要重新对照（ADR-0118）。");
readme.push("2. **与规则 Skill 的优先级**：两者可以同时开启。Phase 5 会先放规则 Skill 的覆盖段，再放语言清单；语言清单是 prompt 上下文，不是规则 Skill。");
readme.push("3. **与 system prompt 的范围表述不完全一致**：MR 的 system prompt 与 Phase 5 公共指令都允许报告测试缺失、文档 / 注释 / 命名 / 格式类建议，以及仓库中已有的问题；而 MR 语言清单前缀要求「只用于本次新增 / 修改行，不报仓库里本来存在、且不是本次变更引入或加重的问题」「不要为了覆盖清单而报风格、命名、拼写、注释类问题」。两者同时开启时，模型会同时看到两种口径，这是 ADR-0118 保留的已知张力。");
readme.push("4. **全仓的选择口径**：`repo` 模式用本组实际送检文件（`fileSnapshot` 路径），缺失时才退回 diff 路径；MR 模式用本遍 diff 的变更文件（分片时即该片 diff）。");
readme.push("5. **不注入空段**：本遍没有任何命中支持语言的扩展名时，`buildLanguageRulesText` 返回 `undefined`，不会生成空 `<rules>` 块。");
readme.push("6. **`test:replay` 注意**：语言清单属于 user 消息内容，不改变 system prompt 的 Zone A 稳定性；但开启开关仍会改变 Phase 5 请求字节，回放 trace 需要重录。");
readme.push("7. **Phase 5 补漏扫描不重复注入**：`limits.loop.phase5Sweep`（默认关闭）会另发一次「六项缺陷镜头」请求；该请求不注入语言清单，是 ADR-0118 记录的已知边界。");
readme.push("8. **阶段压缩不影响 Phase 5**：`limits.loop.stageCompression = \"compact\"` 只压缩 Phase 1 与 Phase 3，Phase 5 指令保持原样。");
readme.push("");
readme.push("## 6. 复现与核对");
readme.push("");
readme.push("本文与各语言文件的提示词正文由 `src` / `dist` 中的常量直接生成，可用下面命令复核：");
readme.push("");
readme.push(F + "bash");
readme.push("node -e \"const {LANGUAGE_RULE_TEXTS}=require('./packages/review-pi/dist/knowledge/language-rule-texts.js'); console.log(Object.keys(LANGUAGE_RULE_TEXTS))\"");
readme.push("node -e \"const {PHASE_INSTRUCTIONS,SCAN_PHASE_INSTRUCTIONS,buildTestFilePhaseNote}=require('./packages/review-pi/dist/loop/phases.js'); console.log(PHASE_INSTRUCTIONS[4]); console.log(SCAN_PHASE_INSTRUCTIONS[4]); console.log(buildTestFilePhaseNote(false))\"");
readme.push("node -e \"const {buildLanguageRulesText}=require('./packages/review-pi/dist/knowledge/language-rules.js'); console.log(buildLanguageRulesText(['src/main/java/com/example/Foo.java'],'mr'))\"");
readme.push(F);
readme.push("");
readme.push("相关 ADR：`docs/adr/0118-language-defect-checklists.md`（语言清单）、`docs/adr/0127-plain-language-review-tips.md`（通俗表达口径）、`docs/adr/0090-chinese-native-review.md`（中文原生检视）。");
readme.push("");
write("README.md", readme);

const uncovered = [];
uncovered.push("# 未内置语言：阶段五实际注入什么");
uncovered.push("");
uncovered.push("> 所属目录：[阶段五通用检视-各语言提示词](README.md) · 代码基线：`packages/review-pi` v0.7.0（`132007d`，2026-12-01）");
uncovered.push("");
uncovered.push("不在 `LANGUAGE_BY_EXTENSION` 里的扩展名一律**不注入语言清单**；Phase 5 只收到公共指令（以及可能存在的规则 Skill 覆盖段）。公共指令全文见 [README.md](README.md#3-公共层)。");
uncovered.push("");
uncovered.push("## 常见语言的实际情况");
uncovered.push("");
uncovered.push("| 语言 | 常见扩展名 | 是否注入清单 | Phase 5 实际收到的语言相关内容 |");
uncovered.push("|---|---|---|---|");
const rows = [
  ["Rust", "`.rs`"],
  ["C#", "`.cs`"],
  ["Ruby", "`.rb`"],
  ["PHP", "`.php`"],
  ["Kotlin", "`.kt` `.kts`"],
  ["Swift", "`.swift`"],
  ["Scala", "`.scala`"],
  ["Dart", "`.dart`"],
  ["Lua", "`.lua`"],
  ["Shell", "`.sh` `.bash`"],
  ["SQL", "`.sql`"],
  ["Vue / Svelte", "`.vue` `.svelte`"],
  ["Markdown / YAML / JSON", "`.md` `.yml` `.yaml` `.json`"],
];
for (const [name, ext] of rows) {
  uncovered.push("| " + name + " | " + ext + " | 否 | 无（仅公共指令） |");
}
uncovered.push("");
uncovered.push("## 补充说明");
uncovered.push("");
uncovered.push("- 符号工具（`review.get_symbol` / `review.find_references` / `review.get_call_chain`）只索引 Java / TypeScript / Python / Go / C/C++；其他语言只能走 `review.search_code` 文本检索（见 `src/analysis/language-support.ts` 的 `noSourceFilesMessage` / `outsideIndexHint`）。");
uncovered.push("- `languageRules` 开关关闭时，**所有语言**（包括上面 5 类内置语言）都只收到公共指令，Phase 5 消息与未实现该特性时逐字节一致。");
uncovered.push("- `.mts` / `.cts` 在符号索引的 glob 里，但不在语言清单的扩展名映射里；当前实现下它们不会触发语言清单，这是已知的小差异。");
uncovered.push("- `.h` 一律按 C/C++ 处理；`.js` / `.jsx` / `.mjs` / `.cjs` 一律按 TypeScript 处理；扩展名匹配不区分大小写。");
uncovered.push("- 如果希望给这些语言补清单，需要先在 `src/knowledge/language-rule-texts.ts` 增加正文，并在 `src/knowledge/language-rules.ts` 的 `LANGUAGE_BY_EXTENSION` 与 `LANGUAGE_ORDER` 登记；只加扩展名不会自动产生规则文本。");
uncovered.push("");
write("未内置语言.md", uncovered);

console.log("done");
