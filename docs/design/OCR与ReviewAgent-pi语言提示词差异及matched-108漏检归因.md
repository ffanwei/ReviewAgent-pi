# OCR 与 review-pi 语言提示词差异，以及 matched-108 漏检 GT 归因

> 数据基线：2026-12-01
>
> - **我方运行**：`2026-12-01-noextra-think-matched-108`，108 条 / 676 GT；系统提示见 `.scratch/exp-context-impact/matched_system_prompt.txt`；`limits.languageRules.mr = false`（语言清单未开启）。
> - **OCR 运行**：`iterF91/ocr/ocr-full-rejudge-20261130`（91 条）+ `iterF91-ocr-missing17`（17 条）。
> - **OCR 提示词**：`D:/Project/open-code-review`，HEAD `d77d70b`（2026-11-14）；`internal/config/rules/rule_docs/*.md` + `internal/config/template/prompts/main_task_*.md`。
> - **对照集合**：**OCR 三轮多数命中、我方三轮任意一轮都未命中**的 GT，共 **121 条**。这不是全部未命中：676 中我方 any-round 覆盖 176，未命中 500；其中 379 条 OCR 也没命中（双方共同盲区），本文只用 OCR 命中的 121 条做提示词对照。
> - **口径提醒**：121 条的判定对**我方有利**（我们只要任意一轮命中就算覆盖）；提示词差异只能解释其中一部分，剩余部分属于候选到达/注意力/判官问题。

## 1. 结论

**是的，但只占少数：严格口径 25/121（20.7%）可以直接归因到「OCR 语言清单明确有、我们缺少」；把「我方禁止但 OCR 未明确禁止」「跨文件证据口径」「测试代码质量」也算进来，上限约 33/121（27%）。**

| 归因 | 条数 | 占 121 | 口径 |
|---|---:|---:|---|
| **OCR 语言清单有、我方没有（严格）** | **25** | **20.7%** | OCR 文档明确列出该类条目 |
| ├ 无语言清单（Rust / PHP / Svelte / Shell） | 16 | 13.2% | OCR 有 `rust.md` / `php.md`；Svelte、Shell 落 `default.md`；我们完全没有 |
| └ 5 类语言清单删掉的条目 | 9 | 7.4% | 重复代码 6、死代码 2、React Hooks 适用范围 1 |
| 我方禁止、OCR 未明确禁止（政策差异） | 3 | 2.5% | 命名 1、JSDoc/注释 2；OCR 主提示词对注释也不鼓励，属宽松口径 |
| 跨文件证据口径差异 | 3 | 2.5% | protobuf 字段名 ×2、`@GenerateSql` ×1；不是语言清单问题 |
| 测试代码质量（边界项） | 2 | 1.7% | e2e 抖动、`GetFreePort` 抖动；我们禁的是「测试缺失」，不是测试代码 bug |
| **提示词差异不能解释** | **88** | **72.7%** | 双方清单都覆盖该缺陷类别，或双方都没有该具体规则 |

**关键结论**：语言提示词差异是真实存在的，但严格口径只解释约五分之一；即使放宽到政策/证据/测试口径，也不到三成。剩下四分之三即使把 OCR 清单原样搬过来也不会自动命中。更值得注意的是，**严格 25 条里仍有 13 条状态是 `not-reached`（未产出候选，其中多数 hunk 已读过）**——清单再全，也要先让模型在该 hunk 产出候选。

## 2. 两边提示词的结构差异

### 2.1 OCR：按文件路径注入整份语言清单

- 主提示词要求「聚焦新增代码、避免评论未改动/删除代码」；允许在 `<review_files>` 内做跨文件观察，并可用工具读上下文。
- 按 `system_rules.json` 的 `path_rule_map` 给每个文件选一份规则文档，拼进 `<user_task>` 的 `### Review Checklist`（`{{system_rule}}`）。
- 64 份规则文档，覆盖语言 + 配置/构建文件；没命中路径回落 `default.md`。**每个被检视文件至少有一份清单。**
- 相当多语言文档明确包含拼写、死代码、命名、注释、硬编码、测试覆盖等条目；主提示词虽然也说「避免评论注释等非功能元素」，但更具体、更靠后的语言清单会把模型拉向这些条目。

### 2.2 我方：默认不注入，开启后只加缺陷导向子集

- 语言清单只在 Phase 5 作为附加段注入，且 `limits.languageRules.mr/repo` **默认全 false**；本次 108 实验就是关闭状态。
- 只支持 AST 已实现的 5 类语言：Java / TypeScript（含 JS）/ Python / Go / C/C++。
- 清单正文是 OCR 规则的中文翻译，但**删除了拼写、命名、注释、格式、风格、测试覆盖**等非缺陷条目（ADR-0118）。
- 本次实验的系统提示与 Phase 5 指令都明确写：不要报「仓库里本来存在」的问题，也不要报测试缺失、文档/注释/命名/格式类建议；`review.search_code` 的命中只能作为上下文，不能单独支撑 finding。

### 2.3 一句话对照

| 维度 | OCR | 我方（本次实验） |
|---|---|---|
| 语言清单覆盖 | 64 份，含 Rust/C#/PHP/Kotlin/Swift/Scala 等 | 5 类，默认关闭 |
| 样式/命名/注释/拼写 | 相当多语言文档明确要求报（尤其拼写/死代码/重复代码） | 系统提示明确禁止；清单已删除 |
| 测试 | Go 有 Tests and Review Scope；default 有 Test Coverage | 禁止「测试缺失」建议 |
| 死代码/重复代码 | Java/TS/Python/C++ 有 Dead Code；TS 有 Duplicate Code | 清单没有 |
| 跨文件契约 | 鼓励 `review_files` 内跨文件观察，工具可读上下文 | 证据锚定本遍 diff hunk；`search_code` 不能单独支撑 |
| `.h` 文件 | `path_rule_map` 没有 `*.h`，落 `default.md` | 按 C/C++ 处理 |
| 精确率约束 | 部分文档有 "Favor precision over recall" 前言 | 全局 No Evidence + diff 锚点 |

## 3. 逐语言清单差异

### 3.1 Java

| OCR 有 | 我方有 | 双方都有 |
|---|---|---|
| 拼写错误；死代码（未读变量/不可达分支/大段注释代码） | 异常与错误路径；资源与生命周期；安全（SQL/命令/路径/日志泄露/反序列化/弱随机） | 空值/NPE；逻辑与边界；switch fallthrough；性能（循环内 DB/N+1/分页/O(n²)）；并发（check-then-act/双重检查锁/线程不安全集合） |

- OCR 的 Java 文档反而**没有**异常、资源、安全三节；这三块是我方更全。
- 本批 121 中 Java 的清单缺口只有 1 条：`KEY_USAGE_BITS` 未使用的公开常量（OCR 死代码条目）。

### 3.2 TypeScript / JavaScript

| OCR 有 | 我方有 | 双方都有 |
|---|---|---|
| 拼写；死代码；**重复代码**；注释要求；硬编码；`var`；`==/!=`；`any`；嵌套三元；Hooks 只能在 React 函数/顶层调用 | 资源与生命周期（监听/定时器/订阅/AbortController）；运行时边界（下标/空数组/除零） | 空值/类型；异步与 Promise；`==` 隐式转换；React Hooks（条件/循环）；安全（XSS/innerHTML/eval/原型链/SSRF/密钥） |

- 本批最大的清单缺口：**重复代码 6 条**、**死代码 1 条**、**Hooks 适用范围 1 条**。
- OCR 的 TS 文档没有通用的资源生命周期节（只有 React `useEffect` 清理）和运行时边界节；这两块我方更全。

### 3.3 Python

| OCR 有 | 我方有 | 双方都有 |
|---|---|---|
| 拼写；死代码；`Favor precision over recall` 前言 | ——（我方就是 OCR 的缺陷子集） | 可变默认值/共享状态；边界/空值；异常；身份与相等；资源；性能；并发/async；安全 |

- Python 是差异最小的一类：除了拼写/死代码，两边几乎一一对应。
- 本批 121 中没有 Python 的「OCR 有、我方缺」条目；9 条 Python 漏检都落在双方共有类别。

### 3.4 Go

| OCR 有 | 我方有 | 双方都有 |
|---|---|---|
| Go Review Principles（精确率前言、不要重复 vet/Staticcheck/gofmt 能查的）；Tests and Review Scope（测试建议边界、`*_test.go` 默认排除） | —— | 错误/panic/契约；nil/接口/值语义；context/goroutine/取消；channel/锁；定时器/资源；集合/切片/数值边界；安全边界 |

- OCR 的 Go 文档没有拼写/死代码节；它的增量主要是「精度前言 + 测试范围」。
- 本批 121 中 Go 漏检 13 条：12 条落在双方共有或双方都没有具体规则的缺陷类别（空值/错误/边界/资源/逻辑/日志），1 条是测试代码抖动（`GetFreePort`）。

### 3.5 C / C++

| OCR 有 | 我方有 | 双方都有 |
|---|---|---|
| C：拼写、`malloc/free`、内存泄漏、缓冲区溢出、安全字符串、**命名约定**；C++：拼写、死代码、智能指针、RAII、STL、`auto`、异常、**const 正确性** | 并发（数据竞争/死锁/条件变量）；安全（缓冲区/命令/路径/SQL/反序列化/弱随机）；性能 | 资源/所有权；空值/生命周期；边界/UB；异常安全 |

- OCR 的 C++ 文档反而**没有**并发和安全两节；我方更全。
- OCR 的 `path_rule_map` 没有 `*.h`：`.h` 落 `default.md`，不是 `cpp.md`。所以 `.h` 文件上 OCR 并没有 const 正确性等 C++ 规则；本批那条 `IsWirelessSerialPortOnly should be const` 是模型通用知识命中，不是清单命中。

### 3.6 未内置语言（本批 16 条的主要来源）

| 语言 | OCR | 我方 | 本批 121 中的条数 |
|---|---|---|---:|
| Rust | `rust.md`（所有权/生命周期、错误/panic、unsafe、并发、async、集合/迭代器、类型/API、宏、安全） | 无 | 8 |
| PHP | `php.md`（类型杂耍、数组、错误、资源、DB/ORM、Web 安全、动态执行、性能） | 无 | 4 |
| Svelte | 无专用文档，落 `default.md`（正确性/安全/性能/可维护性/测试覆盖） | 无 | 3 |
| Shell | 无专用文档，落 `default.md` | 无 | 1 |
| C# / Kotlin / Swift / Scala 等 | 有专用文档 | 无 | 本批 121 中为 0 |

## 4. 121 条漏检 GT 的归因明细

### 4.1 分布

| 语言 | 121 条 | 严格清单缺口（25） | 宽松/边界（8） | 不能解释 |
|---|---:|---:|---:|---:|
| Rust | 8 | 8 | 0 | 0 |
| PHP | 4 | 4 | 0 | 0 |
| Svelte | 3 | 3 | 0 | 0 |
| Shell | 1 | 1 | 0 | 0 |
| TypeScript | 47 | 8 | 7 | 32 |
| Java | 12 | 1 | 0 | 11 |
| Go | 13 | 0 | 1 | 12 |
| C | 13 | 0 | 0 | 13 |
| C++ | 11 | 0 | 0 | 11 |
| Python | 9 | 0 | 0 | 9 |

严格缺口几乎全部集中在 **Rust/PHP/Svelte/Shell（16）和 TypeScript（8）**；Java 只有 1 条（死代码）。C/C++/Python 的漏检都不是清单缺口。

口径分布：context 标注为 Diff Level 62、File Level 33、Repo Level 26；我方覆盖状态为 not-reached 62（51%）、candidate 同 hunk 报别的问题 39（32%）、no-issue 20（17%）。

### 4.2 「OCR 有、我们缺/禁」的具体例子

**A. 无语言清单（16 条）**

- Rust（8）：`unwrap()`/`expect()` 错误处理、timestamp 单位换算、`try_into()` 冗余转换、derive `Copy/Default`。
- PHP（4）：`_APP_CONSOLE_DOMAIN` 回退没把 `_APP_DOMAIN` 加入拒绝列表；环境变量重复查找；Collection 下标访问；`json_extract` 拼接的 SQL 注入面。
- Svelte（3）：`$derived` 在卸载时可能已失效；URL 变化时旧请求未取消导致资源泄漏；`preloadImageUrl` 与浏览器解码缓存差异。
- Shell（1）：`Asia/shanghai` 时区大小写错误导致 `BAD_ARGUMENTS`。

**B. OCR 清单有、我们 5 类清单删掉（9 条）**

- 重复代码（6）：
  - `mapFaces` 手工内联原 `mapFacesWithoutPerson` 的逻辑；
  - MCP `'Method not found'` 错误处理在 `invokeMcpPrompt` 重复；
  - `SettingScope` 字符串到枚举的重复条件判断；
  - `handleEnable` 的 scope 解析应抽公共函数；
  - React `updateActivityComponent` 重复 Offscreen/LegacyHidden 挂载模式；
  - e2e 用例重复「重命名→扫描→等队列→断言」序列。
- 死代码（2）：
  - Java `KEY_USAGE_BITS` 公开常量在本类未被使用；
  - TS `if (descLines)` 对 `split('\n')` 恒为真，`else` 分支永不执行。
- Hooks 适用范围（1）：`GetTooltip` 不是 React 组件却调用 `useTheme()`；OCR 写的是「只能在 React 函数/顶层调用」，我方只写了「不能放条件/循环」。

**C. 我们明确禁止、OCR 未明确禁止（3 条，宽松口径）**

- 命名（1）：`avatarHidden` 标签语义与实现相反，建议改名。
- 注释/文档（2）：JSDoc 类型签名与实现不一致；废弃方法应使用 `@deprecated` 注解。

注意：OCR 的 TS 清单没有命名条目，主提示词对注释类反馈也不鼓励；这 3 条是「我方明确禁止、OCR 未明确禁止」的政策差异，不是 OCR 清单里的正面规则。OCR 的 C 文档和 `default.md` 反而有命名要求，所以严格说这条差异是「按语言不一致」。

**D. 跨文件证据口径（3 条，非语言清单问题）**

- protobuf 字段名 `task_id` 与代码映射 `ulid` 不一致（2 条，Repo Level）。
- `@GenerateSql` 装饰器参数仍按实体对象声明，但 `delete` 已改成字符串 ID 数组（1 条）。

这三条的证据在 `.proto` 字段定义或装饰器/方法签名等跨文件、跨位置定义里，通常不在 diff hunk 内；我方「search_code 命中不能单独支撑 finding」+「证据锚定 diff」的口径会压制它们；OCR 允许在 `review_files` 内做跨文件观察。

**E. 测试代码质量（2 条，边界项）**

- `library.e2e-spec.ts` 直接下标 `items[0]`，依赖返回顺序（抖动）。
- `GetFreePort` 连续取三次端口，期间可能被别的进程占用（抖动）。

我们禁止的是「测试缺失/覆盖建议」，不是测试代码本身的 bug；严格说这两条不属于「被禁止」，但确实没有对应的测试文件检视提示。

### 4.3 提示词差异不能解释的 88 条

这 88 条的主类别分布（关键词粗分，可能一人多类）：

| 类别（关键词粗分，可能一人多类） | 条数 | 双方清单是否覆盖 |
|---|---:|---|
| 空值/NPE/None/nil | 24 | 都覆盖 |
| 错误/异常/panic/吞异常 | 10 | 都覆盖 |
| 性能/N+1/循环内调用 | 8 | 都覆盖 |
| 边界/溢出/下标 | 7 | 都覆盖 |
| 资源/泄漏/关闭 | 7 | 都覆盖 |
| 并发/锁/async | 4 | 都覆盖 |
| 安全/注入/路径穿越 | 4 | 都覆盖 |
| 契约/类型/序列化 | 2 | 部分覆盖（见 §4.2 D） |
| 其他（逻辑/维护性/域知识/标签噪声） | 22 | 双方都没有具体规则，或关键词误标 |

后 22 条主要是逻辑、维护性、域知识类问题（例如 `console.log`、Java `assert`、`LV_FORMAT_ATTRIBUTE`、`PyInt/PyLong`、JNIEnv 生命周期）；双方语言清单都没有对应条目，属于共同盲区或依赖模型通用知识，不构成本文定义的「OCR 有、我们缺/禁」。

这些条目的漏检原因是候选到达与注意力，而不是提示词缺少某个类别：

- `not-reached` 44 条：覆盖账本状态为未产出候选；其中 31 条 hunk 已被读过（`not_reached_hunk_read`），另外 13 条是文件已读/未读。
- `cand_same_hunk_other` 30 条：同一 hunk 报了别的问题，判官认为不是同一缺陷。
- `no_issue` 14 条：该 hunk 被判成没有问题。

## 5. 建议

### 5.1 低风险、可直接补的清单项

1. **重复代码 + 死代码**：加到 TypeScript / Java / C++ 清单（本批可对应 8–9 条）。这两类不违背现有精度口径，属于缺陷而非风格。
2. **Rust + PHP 清单**：优先于 C#/Kotlin/Swift（本批 12 条）；Svelte/Shell 可以先加一份通用 `default` 式的正确性/资源/性能清单。
3. **Hooks 适用范围**：把「只能在 React 函数/顶层调用」补进 TS 的 React 段（1 条）。
4. **命名/注释/文档**：不建议默认放开；如果做 recall 模式，可作为独立开关，并明确 precision 代价（3 条）。
5. **跨文件契约证据**：允许「diff 行 + 一跳 schema/类型定义」作为证据，仍要求 diff 侧有具体行；不要放开到无 diff 证据的纯跨文件评论（3 条）。

### 5.2 但更大的杠杆不是清单

- 121 条里 62 条 `not-reached`、39 条同 hunk 报别的问题。即使把上述 25–33 条缺口全部补上，严格 25 条里仍有 13 条（放宽 33 条里 18 条）状态是 `not-reached`，补清单本身不会让它们自动产出候选。
- 因此优先级应是：**先做候选覆盖 / hunk 到达（C-07）→ 再补契约事实（C-02/C-03）→ 最后补 OCR 式清单**。清单是便宜的补充，不是主杠杆。
- 不要原样复制 OCR 文档：它包含拼写/命名/测试覆盖等条目，与我方精度口径冲突；只移植缺陷导向的增量（重复、死代码、const、Hooks 范围、非 5 类语言的安全/资源/错误段）。

### 5.3 预期收益上界

- 严格 25 条清单缺口 ≈ 25/676 = **+3.7pp recall**；放宽 33 条 ≈ **+4.9pp**。这是按「全部恢复」算的上界。
- 由于严格 25 条里 13 条（放宽 33 条里 18 条）在 `not-reached`，若不同时提升到达率，现实收益会明显低于上界。
- 建议先做一个小实验：只给 121 条中「提示词差异」的 25–33 条对应样本补清单/补规则，成对 3 轮，看 covered GT 与 recall 的实际变化，再决定是否全量。

## 6. 复现与数据

- 121 条原始记录：`.scratch/exp-context-impact/ocr_prompt_gap.json`
- 分类结果：`.scratch/exp-context-impact/ocr_prompt_gap_classified.json`
- 逐条清单（按语言）：`.scratch/exp-context-impact/ocr_prompt_gap_list.md`
- 复算脚本：
  - `.scratch/exp-context-impact/extract_ocr_prompt_gap.py`
  - `.scratch/exp-context-impact/classify_ocr_prompt_gap.py`
  - `.scratch/exp-context-impact/analyze_recall_miss.py`（既有归因）

## 7. 限制

1. OCR 规则文档取的是当前仓库 HEAD（`d77d70b`，2026-11-14）；实验运行在 2026-11-30，如果 OCR 文档在期间有变化，个别条目可能不同。当前文档是静态规则，影响面小。
2. OCR 的 `.h` 文件落 `default.md`，不是 `cpp.md`；涉及 `.h` 的结论已按此修正。
3. 121 条的「提示词差异」分类是人工按 note 文本 + 语言清单做的 triage，不是语义判官；个别条目（尤其「风格 vs 可维护性」）有主观空间。表里的例子都可回到原始 note 核对。
4. 「我方 any-round 命中」对我们是宽松口径；如果用「三轮都命中」做对照，121 条会变多，但提示词差异的占比不会因此变大。
5. 本文只比较 OCR 与我方的**提示词内容**；OCR 的 agent 行为（整文件阅读、工具调用策略、分组）也会影响命中，未在本文量化。
6. 本次实验的 system prompt 取自 `.scratch/exp-context-impact/matched_system_prompt.txt`，Phase 5 指令取自运行审计里的实际 user 消息；两者与当前 `src/dist` 的提示词可能存在版本差异。判断「我方禁止/允许」以实验实际消息为准。
