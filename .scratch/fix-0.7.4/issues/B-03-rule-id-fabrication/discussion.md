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


