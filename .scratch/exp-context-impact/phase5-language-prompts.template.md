# 阶段五通用检视：各语言注入的检视提示词

> 代码基线：`packages/review-pi` v0.7.0（`132007d`，2026-12-01）
>
> 真源：
> - `src/loop/phases.ts` —— Phase 5 公共指令
> - `src/loop/tips-style.ts` —— 意见表达口径（`PLAIN_TIPS_CLAUSE`）
> - `src/knowledge/language-rules.ts` —— 语言选择、分块与拼装
> - `src/knowledge/language-rule-texts.ts` —— 5 类语言的清单正文
> - `src/shared/config-limits.ts` —— 开关与默认值
> - `docs/adr/0118-language-defect-checklists.md` —— 语言缺陷清单决策
>
> 范围：只列**内置静态提示词**。运行期注入的 diff、`caseId`、issue 描述、工具返回、agent 过程消息、规则 Skill 的会话内容不在本文范围。

## 0. 结论速览

| 问题 | 结论 |
|---|---|
| 默认会注入语言清单吗？ | **不会**。`limits.languageRules = { mr: false, repo: false }`，缺省全关。 |
| 哪些语言有内置清单？ | Java、TypeScript/JavaScript、Python、Go、C/C++，共 5 类。 |
| 其他语言呢？ | 不注入语言清单；只收到公共 Phase 5 指令与 system prompt。符号工具也不索引它们，只能用 `review.search_code` 做文本检索。 |
| 注入在哪个阶段？ | 只注入 **Phase 5（Deep Reasoning，候选生成）** 的 user 消息末尾；不进 system prompt，不改 Phase 1–4 / 6。 |
| MR 与全仓的区别？ | `limits.languageRules.mr` 控制 MR，`limits.languageRules.repo` 控制全仓；两套前缀文案不同。 |
| 混语言怎么拼？ | 按语言分块，块头 `<rules for="路径1, 路径2">`；语言顺序 `java → typescript → python → go → cpp`；块内路径排序。 |

## 1. Phase 5 的提示词层级

一条 Phase 5 user 消息按下面的顺序拼装（空段不输出）：

1. **L1 公共 Phase 5 指令** —— 所有语言、所有通用检视都收到；
2. **L1b 测试文件附加段** —— 仅 MR，由 `limits.testFiles.skip` 决定文案；
3. **L2a 规则 Skill 覆盖段** —— 仅在命中规则 Skill 时出现，不属于语言清单，本文不展开；
4. **L2b 语言清单前缀 + L3 语言清单正文** —— 仅在开关开启且本遍文件命中支持语言时出现。

L0 是跨请求稳定的 system prompt（MR 用 `SYSTEM_PROMPT`，全仓用 `SCAN_SYSTEM_PROMPT`），不随语言变化；完整文本见 `src/loop/system-prompt.ts`。其中与语言选择直接相关的一句是：

> 只有字面文本线索（配置键、错误信息、日志文案），或符号工具不支持的语言 → `review_search_code`。

### 1.1 L1 公共 Phase 5 指令（MR）

```text
{{PHASE5_MR}}
```

说明：上面是 `PHASE_INSTRUCTIONS[4]` 本体；其中 `tips.review` 行的通俗表达口径来自 `PLAIN_TIPS_CLAUSE`，导出时已展开。

### 1.2 L1b 测试文件附加段（仅 MR）

当 `limits.testFiles.skip = false`（默认）：

```text
{{TEST_NOTE_FALSE}}
```

当 `limits.testFiles.skip = true`：

```text
{{TEST_NOTE_TRUE}}
```

### 1.3 L1 公共 Phase 5 指令（全仓 repo 模式）

```text
{{PHASE5_REPO}}
```

repo 模式不追加测试文件附加段；`languageRules.repo` 打开时，语言清单仍接在 Phase 5 末尾。

## 2. 语言清单前缀（L2b）

只有开启 `limits.languageRules.mr` / `.repo`，且本遍文件命中支持的语言时才出现。前缀之后紧接 `<rules for="…">` 块。

### 2.1 MR 模式

```text
{{PREAMBLE_MR}}
```

### 2.2 全仓 repo 模式

```text
{{PREAMBLE_REPO}}
```

## 3. 各语言清单正文（L3）

每个命中语言生成一个块，块内正文即下面对应的清单；多个语言按固定顺序排列，块内路径按字典序排序。单个块的形态如下（`for` 属性是命中该语言的仓库相对路径，多个路径用 `, ` 连接）：

```text
<rules for="src/main/java/com/example/Foo.java">
（3.1 的 Java 清单正文）
</rules>
```

### 3.1 Java

| 项 | 值 |
|---|---|
| 命中扩展名 | `.java` |
| 是否内置 | 是 |
| 注入开关 | `limits.languageRules.mr` / `limits.languageRules.repo` |
| 符号解析 | 是（`java`） |

清单正文：

```text
{{JAVA}}
```

### 3.2 TypeScript / JavaScript

| 项 | 值 |
|---|---|
| 命中扩展名 | `.ts` `.tsx` `.js` `.jsx` `.mjs` `.cjs` |
| 是否内置 | 是 |
| 注入开关 | `limits.languageRules.mr` / `limits.languageRules.repo` |
| 符号解析 | 是（`typescript`，TS 与 JS 共用） |

清单正文：

```text
{{TYPESCRIPT}}
```

### 3.3 Python

| 项 | 值 |
|---|---|
| 命中扩展名 | `.py` |
| 是否内置 | 是 |
| 注入开关 | `limits.languageRules.mr` / `limits.languageRules.repo` |
| 符号解析 | 是（`python`） |

清单正文：

```text
{{PYTHON}}
```

### 3.4 Go

| 项 | 值 |
|---|---|
| 命中扩展名 | `.go` |
| 是否内置 | 是 |
| 注入开关 | `limits.languageRules.mr` / `limits.languageRules.repo` |
| 符号解析 | 是（`go`） |

清单正文：

```text
{{GO}}
```

### 3.5 C / C++

| 项 | 值 |
|---|---|
| 命中扩展名 | `.c` `.h` `.cc` `.cpp` `.cxx` `.hpp` `.hh` `.hxx` |
| 是否内置 | 是 |
| 注入开关 | `limits.languageRules.mr` / `limits.languageRules.repo` |
| 符号解析 | 是（`cpp`，C 与 C++ 共用） |

清单正文：

```text
{{CPP}}
```

## 4. 未内置的语言（非主流 / 其他扩展名）

不在 `LANGUAGE_BY_EXTENSION` 里的扩展名一律**不注入语言清单**；Phase 5 只收到公共指令（以及可能存在的规则 Skill 覆盖段）。常见例子：

| 语言 | 常见扩展名 | 是否注入清单 | Phase 5 实际收到的语言相关内容 |
|---|---|---|---|
| Rust | `.rs` | 否 | 无（仅公共指令） |
| C# | `.cs` | 否 | 无（仅公共指令） |
| Ruby | `.rb` | 否 | 无（仅公共指令） |
| PHP | `.php` | 否 | 无（仅公共指令） |
| Kotlin | `.kt` `.kts` | 否 | 无（仅公共指令） |
| Swift | `.swift` | 否 | 无（仅公共指令） |
| Scala | `.scala` | 否 | 无（仅公共指令） |
| Dart | `.dart` | 否 | 无（仅公共指令） |
| Lua | `.lua` | 否 | 无（仅公共指令） |
| Shell | `.sh` `.bash` | 否 | 无（仅公共指令） |
| SQL | `.sql` | 否 | 无（仅公共指令） |
| Vue / Svelte | `.vue` `.svelte` | 否 | 无（仅公共指令） |
| Markdown / YAML / JSON | `.md` `.yml` `.yaml` `.json` | 否 | 无（仅公共指令） |

补充：

- 符号工具（`review.get_symbol` / `review.find_references` / `review.get_call_chain`）只索引 Java / TypeScript / Python / Go / C/C++；其他语言只能走 `review.search_code` 文本检索（见 `src/analysis/language-support.ts` 的 `noSourceFilesMessage` / `outsideIndexHint`）。
- `languageRules` 开关关闭时，**所有语言**（包括上面 5 类）都只收到公共指令，Phase 5 消息与未实现该特性时逐字节一致。
- `.mts` / `.cts` 在符号索引的 glob 里，但不在语言清单的扩展名映射里；当前实现下它们不会触发语言清单，这是已知的小差异。
- `.h` 一律按 C/C++ 处理；`.js` / `.jsx` / `.mjs` / `.cjs` 一律按 TypeScript 处理；扩展名匹配不区分大小写。

## 5. 口径差异与注意事项

1. **默认关闭**：`limits.languageRules` 缺省全 `false`。开启后 Phase 5 请求字节会变化，`test:replay` 需要重录，历史基线需要重新对照（ADR-0118）。
2. **与规则 Skill 的优先级**：两者可以同时开启。Phase 5 会先放规则 Skill 的覆盖段，再放语言清单；语言清单是 prompt 上下文，不是规则 Skill。
3. **与 system prompt 的范围表述不完全一致**：MR 的 system prompt 与 Phase 5 公共指令都允许报告测试缺失、文档 / 注释 / 命名 / 格式类建议，以及仓库中已有的问题；而 MR 语言清单前缀要求「只用于本次新增 / 修改行，不报仓库里本来存在、且不是本次变更引入或加重的问题」「不要为了覆盖清单而报风格、命名、拼写、注释类问题」。两者同时开启时，模型会同时看到两种口径，这是 ADR-0118 保留的已知张力。
4. **全仓的选择口径**：`repo` 模式用本组实际送检文件（`fileSnapshot` 路径），缺失时才退回 diff 路径；MR 模式用本遍 diff 的变更文件（分片时即该片 diff）。
5. **不注入空段**：本遍没有任何命中支持语言的扩展名时，`buildLanguageRulesText` 返回 `undefined`，不会生成空 `<rules>` 块。
6. **`test:replay` 注意**：语言清单属于 user 消息内容，不改变 system prompt 的 Zone A 稳定性；但开启开关仍会改变 Phase 5 请求字节，回放 trace 需要重录。
7. **Phase 5 补漏扫描不重复注入**：`limits.loop.phase5Sweep`（默认关闭）会另发一次「六项缺陷镜头」请求；该请求不注入语言清单，是 ADR-0118 记录的已知边界。
8. **阶段压缩不影响 Phase 5**：`limits.loop.stageCompression = "compact"` 只压缩 Phase 1 与 Phase 3，Phase 5 指令保持原样。

## 6. 复现与核对

本文的提示词正文由 `src` / `dist` 中的常量直接生成，可用下面命令复核：

```bash
node -e "const {LANGUAGE_RULE_TEXTS}=require('./packages/review-pi/dist/knowledge/language-rule-texts.js'); console.log(Object.keys(LANGUAGE_RULE_TEXTS))"
node -e "const {PHASE_INSTRUCTIONS,SCAN_PHASE_INSTRUCTIONS,buildTestFilePhaseNote}=require('./packages/review-pi/dist/loop/phases.js'); console.log(PHASE_INSTRUCTIONS[4]); console.log(SCAN_PHASE_INSTRUCTIONS[4]); console.log(buildTestFilePhaseNote(false))"
node -e "const {buildLanguageRulesText}=require('./packages/review-pi/dist/knowledge/language-rules.js'); console.log(buildLanguageRulesText(['src/main/java/com/example/Foo.java'],'mr'))"
```

相关 ADR：`docs/adr/0118-language-defect-checklists.md`（语言清单）、`docs/adr/0127-plain-language-review-tips.md`（通俗表达口径）、`docs/adr/0090-chinese-native-review.md`（中文原生检视）。
