# 0118. 语言缺陷清单：Phase 5 按语言注入，MR / 全仓独立开关

**后续修订**（[ADR-0141](0141-accuracy-first-defaults.md)，2026-12-08）：
`limits.languageRules` 缺省由全关改为 `{ "mr": true, "repo": true }`；机制与开关不变。

**状态**：已接受（2026-11-25）
**关联**：[ADR-0090](0090-chinese-native-review.md)（中文原生检视）、[ADR-0117](0117-full-repo-mcp-reporting.md)（全仓扫描）、[ADR-0110](0110-semantic-aware-skill-candidate-merge.md)（候选合并）
**范围**：只加 Phase 5 的一种附加段；不改六阶段骨架、Finding 契约、规则 Skill 机制。

## Context

open-code-review 维护了一套按语言/文件类型的短规则文档（64 份，约 40–70 行/份），
按文件路径解析成规则文本直接放进检视 prompt；一组混语言时用 `<rules for="…">`
分块标注。它不是独立 agent 会话，成本只有 prompt token。

本仓现有规则通道只有「规则 Skill」：每个 skill 是一次独立会话，适合可执行规则，
但用来承载这种静态语言清单成本过高（每组每 skill 一个会话）。全仓与 MR 都需要
更便宜的「语言检查清单」通道。

## Decision

1. **只支持 AST 已支持的 5 种语言**：java / typescript（ts,tsx,js,jsx,mjs,cjs）/
   python / go / cpp（c,h,cc,cpp,cxx,hpp,hh,hxx）。其余扩展名不注入。
2. **只注入 Phase 5**（Deep Reasoning，候选生成）：作为阶段消息末尾的附加段，
   不改 `SYSTEM_PROMPT` / `SCAN_SYSTEM_PROMPT`，不改 Phase 1–4、6。
3. **按文件分块**：组内单语言时一个块；混合语言按语言分块，块头
   `<rules for="path1, path2">`，块内路径排序，保证提示词字节稳定。
4. **MR / 全仓独立开关**：`limits.languageRules = { mr: boolean, repo: boolean }`，
   **缺省全 false**；`config init` 生成。关闭时 Phase 消息与既有字节完全一致。
5. **规则内容**：从 OCR 规则 1:1 翻译为中文，但**删除非缺陷条目**（拼写、命名、
   注释、格式、风格、纯 STL/语法偏好）；保留空值、边界、错误路径、并发、
   资源生命周期、性能与安全。每份规则前加模式化约束：
   - MR：只用于本次新增/修改行，不报既有问题；
   - 全仓：用于本组既有代码，但必须有具体证据与失败场景。
6. **选择口径**：MR 用本遍 diff 的变更文件；全仓用本组实际送检文件（`fileSnapshot`
   路径，缺席时退回 diff 路径）。不依赖分组策略；`--group-by language` 只是可选优化。

## Consequences

- 好：两种检视共用同一份中文规则与同一条注入缝；默认关闭，零行为漂移；
  不增加模型调用，只增加每 pass 约 1–2k prompt tokens。
- 代价：开启 MR 后 Phase 5 请求字节变化，`test:replay` 需要重录，iterF91 / AACR
  基线需要重新对照；开启全仓后组级 token 略升。
- 噪声：OCR 原文含大量风格条目，本决策只保留缺陷导向条目；后续若发现某条
  噪声高，直接删该条，不引入新的配置面。
- 与规则 Skill 的关系：语言清单是 **prompt 上下文**，不是规则 Skill；规则 Skill
  仍是可执行规则与脚本的唯一形态。两者可以同时开启，Phase 5 会先给 skill 覆盖
  段、再给语言清单。
- 已知边界：`phase5Sweep`（缺省关闭）是独立请求，暂不重复注入语言清单；开启时
  需要时再补。
- 测试：`knowledge/language-rules.test.ts`（映射 / 分块 / 模式约束）、
  `shared/config.test.ts`（默认与解析）、`repo-spike/run.test.ts` 与
  `run/review-run.test.ts`（只在 Phase 5 注入、关闭时不注入）。

## 修订（2026-12-28，同步 OCR 规则并扩展到 Rust）

- **清单同步**：`cpp`、`typescript`（含 JS/TSX/JSX）、`python`、`go`、`java` 保持中文；2026-12-28 已将 `cpp` 同步 open-code-review `cpp.md` + `c.md`，`typescript` 同步 `ts_js_tsx_jsx.md`，`python` 同步 `python.md`，`go` 同步 `go.md`，`java` 同步 `java.md`（含拼写、死代码、代码质量、React、异步、并发、资源、安全等条目，按中文清单格式合并）。此前只保留缺陷导向条目的过滤口径据此扩展为同步 OCR 相关规则条目。
- **新增 Rust**：新增 `rust` 规则块（同步 `rust.md`：所有权与生命周期、错误处理与 panic、unsafe 边界、并发、异步取消安全、集合/迭代器性能、类型与 API 设计、宏、安全、拼写）；`.rs` 映射到 `rust`。`rust` 仅用于 Phase 5 语言规则注入，codeintel 的 AST 解析器支持列表不变（仍为 java/typescript/python/go/cpp）。
- **前门口径**：默认 `priorityExperiment=precision-neutral-scope` 时 MR 前言使用中性措辞（只去禁止、不正面列举/鼓励某一类）；repo 前言保持原有缺陷导向文案。

## 修订（2026-12-29，同步清单的验证与边界）

- **验证**：在 neutral 配置（`priorityExperiment=precision-neutral-scope`、repair 开启、judge `deepseek-v4-pro` 单轮）下，AACR v2.1 可运行子集 139 PR / 805 GT 的 10 语言子集拼接为 32.6/39.6/35.8（B 35.8）；完整单轮两次为 31.7/38.8/34.9 与 32.2/38.6/35.1，聚合稳定，较同集合 OCR 33.0 高 1.9–2.8。逐语言看同步后 C++/TS/Rust/C/Java/JavaScript/PHP/C# 较 12-28 补漏轮提升或持平，Go 略回落（-2.7 B，对 OCR 基本持平），Python 持平（对 OCR 仍差 3.7）；各语言细节见归档报告。
- **CRB**：同步清单 + neutral 配置在 CRB 50 PR 上 strict/core F2 低于 12-19 precision 基线、all 持平，召回上升/精确率下降；语言清单不是唯一变量，不能据此单独归因。
- **边界**：PHP / C# 暂无对应语言规则（仅使用 neutral P 档范围句）；Rust 仍为 prompt-only（codeintel AST 未支持 `.rs`）。

## 修订（2026-12-30，补齐 C# 与 PHP 中文规则清单）

- **新增 C# / PHP**：新增 `csharp`（同步 open-code-review `csharp.md`）与 `php`（同步 `php.md`）中文规则清单；扩展名映射新增 `.cs` → `csharp`、`.php` / `.phtml` → `php`。两份清单与既有语言一致，只作为 Phase 5 的附加规则块，不进入 system prompt；规则块顺序追加在已有 6 种语言之后，既有语言组合的提示词字节保持不变。
- **覆盖范围**：C# 覆盖可空性与引用类型、资源生命周期与释放、异步/Task/取消、LINQ/集合与枚举、相等性/结构体/值语义、互操作/序列化/信任边界；PHP 覆盖类型转换/比较/空值、数组/遍历/值语义、错误与异常契约、资源/事务/请求生命周期、数据库与 ORM、Web 与模板安全、动态执行/反序列化/外发请求、性能与检视范围。
- **能力边界**：`rust` / `csharp` / `php` 均为 prompt-only 规则注入，codeintel 的 AST 解析器支持列表不变（仍为 java/typescript/python/go/cpp）；其余 OCR 规则文档（配置/模板/其它语言）尚未迁移。

## 修订（2026-12-30，配置文件清单与 default 兜底）

- **新增配置文件/路径规则**：同步 open-code-review 的配置规则并改写为中文缺陷导向清单：`package_json`、`composer_json`、`github_workflows`、`github_config`、`pom_xml`、`build_gradle`、`cargo_toml`、`mapper_dao_xml`、`json`、`yaml`、`properties`、`terraform`、`sql`、`protobuf`。
- **路径优先级**：路径/专用文件名规则优先于扩展名（例如 `package.json` > `json`，`.github/workflows/*.yml` > `.github/*.yml` > `yaml`，`pom.xml`/`mapper*.xml` > 通用 XML，无则走 default）；规则解析集中在 `language-rules.ts` 的 `fileRuleOf`。
- **default 兜底**：未命中专用规则且非文档类文件（排除 `.md`/`.markdown`/`.mdx`/`.txt`/`.rst`/`.adoc`）注入 `DEFAULT_RULE_TEXT`（`config-rule-texts.ts`），从 OCR `default.md` 收敛为正确性/并发/资源/安全/性能，删去可维护性、命名风格与测试覆盖建议。
- **未纳入**：HTML/CSS 无独立 OCR 文档（暂走 default 或模板专项）、Dockerfile/Makefile/通用 TOML/INI/XML 无 OCR 文档、模板类规则与其余语言规则暂不迁移。
- **稳定性**：新规则块固定在已有 8 种语言块之后追加；原有语言组合提示词字节保持不变。
