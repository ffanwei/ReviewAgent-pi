# B-03 讨论归档

> 只增不改历史结论；结论变化写新日期段。

## 2026-12-11 · 需求登记

- 背景：规则 Skill 候选的 `rule` 字段只有“非空字符串”校验；`normalizeRuleId` 只去标签，不检查规则是否真实存在；候选门没有对应阶段。
- 影响：MCP `ruleId` 可能指向不存在的规则；审计 `ruleIds` 失真；同根因去重可能被编造/错抄的 rule 污染。
- 结论：登记为 `B-03`，P2（若平台按 `ruleId` 匹配则升 P1）；先确认平台契约，再决定方案 A（加载期规则目录 + 校验）/ B（仅上报层兜底）/ C（去重防御）。
- 待确认：
  1. 生产平台是否把 `ruleId` 用于规则匹配、统计或只做展示；
  2. 未知 rule 的上报值：`null`、skill 名，还是保留原值并加标记；
  3. 规则目录解析放在 skill 装载期还是首次候选校验时（性能 / 失败语义）。

## 2026-12-11 · 修正：通用检视也会杜撰 rule

- 修正前一节的表述：不是只有规则 Skill 会杜撰。通用检视不使用 skill 时，Phase 5 提示词示例就是 `"rule":"CORRECTNESS-001"`，但没有通用规则目录，模型每次都可以自由生成/变化标签。
- 影响范围需要按车道拆开：
  - 通用检视：`reviews_all` / `run.json` / `reviews_en` 保留编造值；同根因去重与独立证伪 prompt 使用该值；**MCP `ruleId` 恒为 `null`**。
  - 规则 Skill：除上述外，还会把 `rule` 作为 `ruleId` 上报 MCP，并进入 `reviews_all` 归属与审计 `ruleIds`。
- 结论：B-03 扩为两条车道；通用检视优先考虑“明确 rule 是自由标签 + 不单独作为强去重依据”（方案 G1/C），规则 Skill 仍走目录校验（方案 A）。
- 新增待确认：通用检视的 `rule` 是否要继续保留自由标签语义，还是收敛到 `GENERAL` / 固定词表（G2/G3/G4）。

## 2026-12-11 · 决定：通用收敛 GENERAL，Skill 容忍无规则 ID

- 通用检视：候选 `rule` 固定 `"GENERAL"`；Prompt 示例与字段说明同步改，确定性兜底把所有非 Skill 车道候选（含覆盖补漏 CRxxx）的 rule 置为 GENERAL。
- Skill 检视：不要求人人都有规则 ID。
  - 有规则目录：校验，命中才保留并上报 MCP `ruleId`；未命中记 `ruleRepairs` 并回落 Skill 名。
  - 无目录 / 解析失败：保留模型原值作为 skill 标签，不拒绝候选，MCP `ruleId` 发 `null`，不参与 rule 强去重。
- 去重：`rule` 强相等只对“命中目录的权威 ID”生效；`GENERAL` 与自由标签必须叠加标题相似度。**必须与 GENERAL 改写同批上线**，否则同文件 ±5 行、同 category 的通用意见会被系统性误合并。
- Prompt 字节会变，`test:replay` 需按提示词变更重录；不能把 trace miss 当逻辑回归。

## 2026-12-12 · 生产口径：`rule` 只应属于规则检视

- 用户反馈：生产上报里很多 `rule` 是模型生成的类型标签，尤其通用检视不合适；原则上只有规则检视才应该有 `rule`。
- 现状核对（代码事实）：
  - `rule` 的产生端全是模型文本：主检视 / 全仓扫描的 system prompt 与 Phase 5 示例都写 `"CORRECTNESS-001"`；规则 / 流程 Skill 简报要求按 `rules/` 的 `规则ID` / frontmatter `id` / skill 名三档填，但**装载期不解析 rules/ 目录、不做成员校验**；
  - 归一化只 trim，空值回落 `"GENERAL"`；`normalizeRuleId` 只在报文层剥 `规则ID：` 标签；
  - 去处：`run.json`、`reviews_all.json`、stdout JSON、候选同根因去重都直接用 `finding.rule`；`reviews_all` 的 `ruleId` 键只对规则 Skill 归属的 finding 出现（值同样是模型文本）；MCP `reviewTips.ruleId` 已按 source 收敛——通用 / 流程 Skill 恒 `null`，规则 Skill 原样上报；
  - 因此若生产看到通用检视的 `rule` 值，来源是 `reviews_all` / stdout 的 `finding.rule`，不是 MCP `ruleId`；若看到规则 Skill 的 `ruleId` 异常，则是“无目录 / 未命中目录”的模型文本被原样上报。
- 对既有结论的修订建议：原“无目录 Skill 保留原值作为 skill 标签”与“只有规则检视才有 rule”冲突。建议把 `rule` 的语义收紧为**权威规则 ID，否则一律 `GENERAL`**：
  - 通用 / 流程 Skill / 无目录 Skill / 未命中目录：`GENERAL`（原值只进审计，供追溯）；
  - 有目录且命中：保留目录 ID；
  - MCP `ruleId` 与 `reviews_all.ruleId` 只在目录命中时上报；`GENERAL` 不参与 rule 强去重。
- 待确认：
  1. 生产“上报”的消费面是 `reviews_all` / stdout，还是 MCP `reviewTips`（若后者，通用已是 `null`，需要一份实际报文定位）；
  2. 无规则目录的规则 Skill，`rule` 是否也回落 `GENERAL`（推荐），还是保留原值仅作展示；
  3. 平台是否按 `ruleId` 做规则匹配 / 统计（决定 B-03 是否升 P1，以及目录校验是否必须）；
  4. 0.7.4 范围：只做“通用车道 `GENERAL` + 去重同批”最小修复，还是连 `rules/` 目录解析一起做（目录解析属新增能力，与“0.7.4 不做新功能”冲突，可拆到后续版本）。

## 2026-12-12 · 决定：ruleId 只认 `规则ID：<数字>` 标记（D1）

- 用户决定按 **D1**：MCP `ruleId`、`reviews_all.ruleId`、`reviews_tips_zh.ruleId` 只在
  `finding.rule` 命中 `规则ID：<数字>` 标记时上报数字；其它形态（frontmatter id /
  skill 名 / 裸数字 / 自由文本）一律不上报（MCP 为 `null`，`reviews_all` 不落键，
  tips 为空串）。
- `Finding.rule` 本身不改：通用车道仍保留模型原值，不引入 `GENERAL` 哨兵；
  本批只改出站 `ruleId`。
- 提示词同步：规则 / 流程 Skill 简报从“只填其中的数字”改为“填完整标记（如
  `规则ID：1852`），不要只填数字”，否则 D1 会挡掉模型当前最常输出的裸数字。
- 规则目录成员校验仍不做：模型编造的 `规则ID：9999` 仍会通过；要根除需后续版本
  解析 `rules/**/*.md` 并校验。
- 影响：已有只输出 frontmatter id / skill 名的规则 Skill，升级后 `ruleId` 变为
  `null` / 空；这是有意的收紧。


