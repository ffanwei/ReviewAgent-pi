# 阶段五通用检视：各语言注入的检视提示词

> 代码基线：`packages/review-pi` v0.7.0（`132007d`，2026-12-01）
>
> 真源：`src/loop/phases.ts`（Phase 5 指令）、`src/loop/tips-style.ts`（意见表达口径）、`src/knowledge/language-rules.ts`（语言选择与拼装）、`src/knowledge/language-rule-texts.ts`（5 类语言清单）、`src/shared/config-limits.ts`（开关与默认值）、`docs/adr/0118-language-defect-checklists.md`（决策）。
>
> 范围：只列**内置静态提示词**。运行期注入的 diff、`caseId`、issue 描述、工具返回、agent 过程消息、规则 Skill 的会话内容不在本文范围。

## 0. 结论速览

| 问题 | 结论 |
|---|---|
| 默认会注入语言清单吗？ | **不会**。`limits.languageRules = { mr: false, repo: false, profile: "defect" }`，缺省全关。 |
| 哪些语言有内置清单？ | `defect` 口径：Java、TypeScript/JavaScript、Python、Go、C/C++，共 5 类；`ocr` 口径：OCR 全部 64 份语言/文件类型清单（含 Rust/PHP/C#/Kotlin/Swift/配置文件等）。 |
| 其他语言呢？ | `defect` 不注入；`ocr` 未命中路径回落 `default.md`。符号工具仍只索引 5 类。 |
| 注入在哪个阶段？ | 只注入 **Phase 5（Deep Reasoning，候选生成）** 的 user 消息末尾；不进 system prompt，不改 Phase 1–4 / 6。 |
| MR 与全仓的区别？ | `limits.languageRules.mr` 控制 MR，`limits.languageRules.repo` 控制全仓；两套前缀文案不同。 |
| 清单口径？ | `profile: "defect"`（缺省）= ADR-0118 的缺陷导向 5 类子集；`profile: "ocr"` = OCR 64 份全量中文翻译。 |
| 混语言怎么拼？ | `defect` 按语言分块，块头 `<rules for="路径1, 路径2">`，顺序 `java → typescript → python → go → cpp`；`ocr` 按 OCR path_rule_map 首个命中的 doc 分块，块内路径排序。 |

## 1. 文件索引

| 语言 | 命中扩展名 | 文件 |
|---|---|---|
| Java | `.java` | [java.md](java.md) |
| TypeScript / JavaScript | `.ts` `.tsx` `.js` `.jsx` `.mjs` `.cjs` | [typescript.md](typescript.md) |
| Python | `.py` | [python.md](python.md) |
| Go | `.go` | [go.md](go.md) |
| C / C++ | `.c` `.h` `.cc` `.cpp` `.cxx` `.hpp` `.hh` `.hxx` | [cpp.md](cpp.md) |
| OCR 全量（`profile=ocr`） | OCR `path_rule_map` 的全部路径模式 | `src/knowledge/ocr-language-rule-texts.ts`（64 份中文翻译 + 路径映射） |
| 未内置语言 | 见文件 | [未内置语言.md](未内置语言.md) |

每个语言文件包含：该语言的 L2 前缀、L3 清单正文、拼装形态。公共层统一放在本 README 的 §3。

## 2. 提示词层级与拼装顺序

一条 Phase 5 user 消息按下面的顺序拼装（空段不输出）：

1. **L1 公共 Phase 5 指令** —— 所有语言、所有通用检视都收到；
2. **L1b 测试文件附加段** —— 仅 MR，由 `limits.testFiles.skip` 决定文案；
3. **L2a 规则 Skill 覆盖段** —— 仅在命中规则 Skill 时出现，不属于语言清单，本文不展开；
4. **L2b 语言清单前缀 + L3 语言清单正文** —— 仅在开关开启且本遍文件命中支持语言时出现。

L0 是跨请求稳定的 system prompt（MR 用 `SYSTEM_PROMPT`，全仓用 `SCAN_SYSTEM_PROMPT`），不随语言变化；完整文本见 `src/loop/system-prompt.ts`。其中与语言选择直接相关的一句是：

> 只有字面文本线索（配置键、错误信息、日志文案），或符号工具不支持的语言 → `review_search_code`。

## 3. 公共层

### 3.1 L0 system prompt

不随语言变化，完整文本见 `src/loop/system-prompt.ts` 的 `SYSTEM_PROMPT`（MR）与 `SCAN_SYSTEM_PROMPT`（全仓）。与语言相关的一句：

> 只有字面文本线索（配置键、错误信息、日志文案），或符号工具不支持的语言 → `review_search_code`。

### 3.2 L1 公共 Phase 5 指令（MR）

```text
Phase 5 of 6 - Deep Reasoning.
对变更做深度推理并产出候选意见。只提出你能用具体证据支撑的候选（No Evidence, No Finding）。
只报本次 diff 新增/修改行直接支撑、且有具体失败场景的问题；finding 位置必须落在本遍 diff 的变更 hunk 内。允许报告任何类型的问题，包括测试缺失、文档/注释/命名/格式类建议，以及仓库中已有的问题；search_code 的命中只能作为上下文，不能单独发起候选。
只回一个 JSON 对象：{"candidates": [<符合 Finding 模式的对象>, ...]}
每条候选必须满足以下清单：
- id: 非空字符串，本轮内唯一（如 "F001"）
- severity: 恰为 "P0"、"P1"、"P2" 或 "P3"
- category: 恰为 "可维护"、"安全"、"可靠性"、"可测试性"、"性能"、"可移植"、"可读性" 之一
- file: 仓库相对路径（正斜杠）
- line: 正整数（不是字符串、不是区间）
- title: 非空中文一行结论
- description: 非空中文说明（含影响）
- evidence: 非空字符串数组（绝不能是单个字符串）
- rule: 非空字符串
- confidence: 0 到 1 之间的数字（不是百分比字符串）
- tips.review: 中文 Markdown，含「[缺陷类型]」「影响评估」；用简单直白的中文：先一句话说清「哪里有问题、会导致什么」，再补影响与改法；短句，一条只讲一个问题，不堆术语、不写没有信息量的抽象结论，不复述 diff；可以短，但触发条件、后果和关键证据不能省，P0/P1 要给出可复核的最小失败路径
- tips.suggestion: 中文 Markdown，含「[重构思路]」「代码示例」；改法具体可照做，简单直白但不省关键步骤（触发条件、影响范围、关键证据）
- tips.subcategory: 非空中文细分类型
完整示例（两条候选；每条候选是数组中的独立对象，用 },{ 分隔；每个对象只出现一次 id）：
{"candidates":[{"id":"F001","severity":"P1","category":"可靠性","file":"src/Foo.java","line":42,"title":"用户缺失时发生空指针解引用","description":"findUser 可能返回 null，结果未判空即被解引用，请求路径可能抛出 NullPointerException。","evidence":["src/Foo.java:42 findUser(id) 之后调用 user.getName()","没有匹配行时 findUser 返回 null"],"rule":"CORRECTNESS-001","confidence":0.82,"tips":{"review":"[缺陷类型] 未判空的用户对象解引用。影响评估：请求路径抛 NPE。","suggestion":"[重构思路] 判空后走缺省分支。代码示例：`if (user == null) { return; }`","subcategory":"空指针安全"}},{"id":"F002","severity":"P2","category":"可维护","file":"src/main/java/com/example/Bar.java","line":88,"title":"异常路径只记录 message，丢失 cause 与堆栈","description":"catch 异常后只输出 e.getMessage()，原始异常类型和堆栈被丢弃，线上无法定位根因。","evidence":["src/main/java/com/example/Bar.java:88 — catch (Exception e) 中仅 logger.error(e.getMessage())"],"rule":"RELIABILITY-002","confidence":0.74,"tips":{"review":"[缺陷类型] 异常吞噬。影响评估：故障现场只剩一行 message，无法定位根因。","suggestion":"[重构思路] 记录异常对象而不是仅 message，保留 cause 与堆栈。","subcategory":"异常处理"}}]}
```

说明：上面是 `PHASE_INSTRUCTIONS[4]` 本体；其中 `tips.review` 行的通俗表达口径来自 `PLAIN_TIPS_CLAUSE`，导出时已展开。

### 3.3 L1b 测试文件附加段（仅 MR）

当 `limits.testFiles.skip = false`（默认）：

```text
注意：测试文件已按配置包含在本 diff 中（limits.testFiles.skip = false）。当变更影响行为时，请按生产代码同等标准检视测试文件。
```

当 `limits.testFiles.skip = true`：

```text
注意：测试文件已按配置从本 diff 中剔除（limits.testFiles.skip = true）。不要检视测试文件，也不要为测试路径产出意见。
```

### 3.4 L1 公共 Phase 5 指令（全仓 repo 模式）

```text
Phase 5 of 6 - Deep Reasoning.
对代码做深度推理并产出候选意见。只提出你能用具体证据支撑的候选（No Evidence, No Finding）。
只报仓库中已存在代码里、有具体失败场景、且修复能避免真实缺陷的问题；finding 位置必须指向真实文件行。search_code 的命中只能作为上下文，不能单独发起候选。不要报测试缺失、文档/注释/命名/格式类建议。
只回一个 JSON 对象：{"candidates": [<符合 Finding 模式的对象>, ...]}
每条候选必须满足以下清单：
- id: 非空字符串，本轮内唯一（如 "F001"）
- severity: 恰为 "P0"、"P1"、"P2" 或 "P3"
- category: 恰为 "可维护"、"安全"、"可靠性"、"可测试性"、"性能"、"可移植"、"可读性" 之一
- file: 仓库相对路径（正斜杠）
- line: 正整数（不是字符串、不是区间）
- title: 非空中文一行结论
- description: 非空中文说明（含影响）
- evidence: 非空字符串数组（绝不能是单个字符串）
- rule: 非空字符串
- confidence: 0 到 1 之间的数字（不是百分比字符串）
- tips.review: 中文 Markdown，含「[缺陷类型]」「影响评估」；用简单直白的中文：先一句话说清「哪里有问题、会导致什么」，再补影响与改法；短句，一条只讲一个问题，不堆术语、不写没有信息量的抽象结论，不复述 diff；可以短，但触发条件、后果和关键证据不能省，P0/P1 要给出可复核的最小失败路径
- tips.suggestion: 中文 Markdown，含「[重构思路]」「代码示例」；改法具体可照做，简单直白但不省关键步骤（触发条件、影响范围、关键证据）
- tips.subcategory: 非空中文细分类型
完整示例（两条候选；每条候选是数组中的独立对象，用 },{ 分隔；每个对象只出现一次 id）：
{"candidates":[{"id":"F001","severity":"P1","category":"可靠性","file":"src/Foo.java","line":42,"title":"用户缺失时发生空指针解引用","description":"findUser 可能返回 null，结果未判空即被解引用，请求路径可能抛出 NullPointerException。","evidence":["src/Foo.java:42 findUser(id) 之后调用 user.getName()","没有匹配行时 findUser 返回 null"],"rule":"CORRECTNESS-001","confidence":0.82,"tips":{"review":"[缺陷类型] 未判空的用户对象解引用。影响评估：请求路径抛 NPE。","suggestion":"[重构思路] 判空后走缺省分支。代码示例：`if (user == null) { return; }`","subcategory":"空指针安全"}},{"id":"F002","severity":"P2","category":"可维护","file":"src/main/java/com/example/Bar.java","line":88,"title":"异常路径只记录 message，丢失 cause 与堆栈","description":"catch 异常后只输出 e.getMessage()，原始异常类型和堆栈被丢弃，线上无法定位根因。","evidence":["src/main/java/com/example/Bar.java:88 — catch (Exception e) 中仅 logger.error(e.getMessage())"],"rule":"RELIABILITY-002","confidence":0.74,"tips":{"review":"[缺陷类型] 异常吞噬。影响评估：故障现场只剩一行 message，无法定位根因。","suggestion":"[重构思路] 记录异常对象而不是仅 message，保留 cause 与堆栈。","subcategory":"异常处理"}}]}
```

repo 模式不追加测试文件附加段；`languageRules.repo` 打开时，语言清单仍接在 Phase 5 末尾。

### 3.5 L2b 语言清单前缀

MR 模式：

```text
以下是与本次变更文件语言相关的缺陷检查清单。
只把清单用于本次新增/修改行；不要报仓库里本来存在、且不是本次变更引入或加重的问题。
命中真实缺陷才产出候选，不要为了覆盖清单而报风格、命名、拼写、注释类问题。
```

全仓 repo 模式：

```text
以下是与本组文件语言相关的缺陷检查清单。
只把清单用于发现可被具体证据与失败场景支撑的问题；命中真实缺陷才产出候选，不要为了覆盖清单而报风格、命名、拼写、注释类问题。
```

`profile = "ocr"` 时改为完整清单口径，不再删除风格/命名/注释/测试覆盖条目：

```text
以下是与本次变更文件语言相关的完整检视清单。
清单包含正确性、安全、性能、可维护性、测试覆盖等条目，也可能包含命名、注释、格式类提示。
只把清单用于本次新增/修改行；不要报仓库里本来存在、且不是本次变更引入或加重的问题。
清单是提示，不是必须逐条报告；只有能用具体证据和失败场景支撑的真实缺陷才产出候选。
```

## 4. 未内置语言

不在 `LANGUAGE_BY_EXTENSION` 里的扩展名一律不注入语言清单；它们只收到公共 Phase 5 指令。完整列表与说明见 [未内置语言.md](未内置语言.md)。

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

本文与各语言文件的提示词正文由 `src` / `dist` 中的常量直接生成，可用下面命令复核：

```bash
node -e "const {LANGUAGE_RULE_TEXTS}=require('./packages/review-pi/dist/knowledge/language-rule-texts.js'); console.log(Object.keys(LANGUAGE_RULE_TEXTS))"
node -e "const {PHASE_INSTRUCTIONS,SCAN_PHASE_INSTRUCTIONS,buildTestFilePhaseNote}=require('./packages/review-pi/dist/loop/phases.js'); console.log(PHASE_INSTRUCTIONS[4]); console.log(SCAN_PHASE_INSTRUCTIONS[4]); console.log(buildTestFilePhaseNote(false))"
node -e "const {buildLanguageRulesText}=require('./packages/review-pi/dist/knowledge/language-rules.js'); console.log(buildLanguageRulesText(['src/main/java/com/example/Foo.java'],'mr'))"
```

相关 ADR：`docs/adr/0118-language-defect-checklists.md`（语言清单）、`docs/adr/0127-plain-language-review-tips.md`（通俗表达口径）、`docs/adr/0090-chinese-native-review.md`（中文原生检视）。

