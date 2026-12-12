# B-03 · `ruleId` 只上报 `规则ID：<数字>` 标记（其它一律不上报）

- Status: fixed
- Branch: `fix/0.7.4`
- Created: 2026-12-11
- Fixed: 2026-12-12
- Priority: P2（平台按 `ruleId` 匹配则 P1）
- Area: `finding/rule-id.ts`、`cli/report-payload.ts`、`cli/unified-tips.ts`、`export/reviews-attribution.ts`、`knowledge/skill-pass-brief.ts`
- 类型：输出契约（不改检视主流程、不改 `Finding.rule`）

## 最终口径（2026-12-12，取代下方 2026-12-11 方案）

1. 只有 `finding.rule` 命中 `规则ID：<数字>` 标记时，才把数字作为 `ruleId` 上报；
   frontmatter id（`GEN-SQL-001`）、skill 名、裸数字、自由文本一律不上报。
2. 三个出站面同步收紧：
   - MCP `reviewTips[].ruleId`：未命中 → `null`；
   - `reviews_all.json` 的 `ruleId`：未命中 → 不落键；
   - `reviews_tips_zh.json` 的 `ruleId`：未命中 → 空串。
3. `Finding.rule` **不改**：通用车道不引入 `GENERAL` 哨兵，去重逻辑本批不动。
4. 规则 / 流程 Skill 简报改为要求模型填**完整标记**（`规则ID：1852`），不再只填数字。
5. 规则目录成员校验不做：模型编造的 `规则ID：9999` 仍会通过，留待后续版本。

> 下方 2026-12-11 的“通用检视收敛 GENERAL / 目录校验 / 去重调整”为历史方案，
> 本批未实施；保留供后续版本参考。

## 历史结论（2026-12-11 决定）

1. **通用检视**：候选 `rule` **固定为 `"GENERAL"`**，不再让模型自由生成 `CORRECTNESS-001` 之类标签。
2. **Skill 检视**：各人 Skill 格式不一致，**不要求都有规则 ID**：
   - 有规则目录（rules 文件里有 `#### 规则ID：<n>` / frontmatter `id`）时，校验并只把命中值当权威规则；
   - 没有规则目录 / 格式无法解析时，**保留模型给的 `rule` 原值作为 skill 标签**，不拒绝候选，但**不当作权威 `ruleId`**。
3. **MCP `ruleId`**：只有规则 Skill 且命中规则目录时才上报；其余（通用检视、无目录的 Skill、未知值）一律 `null`。
4. **同根因去重**：`rule` 相等只在“命中规则目录的权威 ID”时才作为强条件；`GENERAL` 和自由 skill 标签必须叠加标题相似度，否则会把不相关意见吞掉。

## 现状

### 通用检视（无 skill）

- `loop/phases.ts:54` 的 Phase 5 示例直接写 `"rule":"CORRECTNESS-001"`、`"RELIABILITY-002"`，但没有通用规则目录。
- 模型每轮可自由生成/变化标签；schema 只要求非空字符串；归一化只 trim，缺失回落 `GENERAL`。
- 影响：`run.json` / `reviews_all.json` / `reviews_en.json` 保留编造值；同根因去重、独立证伪 prompt 使用该值；**MCP `ruleId` 恒 `null`**。

### 规则 / 流程 Skill

- `skill-pass-brief.ts:85` 只是提示词要求，没有校验。
- 模型可编造数字 ID、抄错、套用别的 Skill 的 ID。
- 影响：MCP `ruleId`（仅 RULE-CHECK@ 车道）、`reviews_all` 归属 `ruleId`、`audit.skillPassLog[].ruleIds`、同根因去重。

## 方案

### 1. 通用检视：强制 `GENERAL`

- **Prompt**：Phase 5 / repo scan 的示例与字段说明改为 `"rule":"GENERAL"`，明确“rule 固定填 GENERAL，不是外部规则 ID”。
- **确定性兜底**：候选进入候选门前，凡不属于 Skill 车道（id 不以 `RULE-CHECK@` / `FLOW-CHECK@` 开头）的候选，`rule` 一律置为 `"GENERAL"`；留一条 `ruleNormalization`（原值 → GENERAL）便于统计。
- **覆盖补漏候选**（CRxxx）同样属于通用车道，置 `GENERAL`。
- **MCP**：主会话 `ruleId` 仍是 `null`，不变。

> 注意：这条会改变 Phase 5 请求字节，`test:replay` 的 5 个 MR 场景需要重录/钉住旧值；repo scan 场景同理。

### 2. Skill 检视：有目录才校验，无目录保留原值

- **装载期（可选目录）**：解析 Skill 包 `rules/**/*.md`：
  - frontmatter `id: GEN-SQL-001`；
  - 正文 `#### 规则ID：1852`。
  得到该 Skill 的 `knownRuleIds`。
- **有目录**：
  - `rule` 命中 → 保留；
  - 未命中 → 记 `ruleRepairs`（原值 / 回落值 / 原因），回落为 Skill 名（提示词已有的兜底），**不猜最近的规则**；
  - MCP `ruleId` 只上报命中值。
- **无目录 / 解析失败**：
  - 保留模型给的 `rule` 原值，标记 `ruleSource: "skill-label"`；
  - 不拒绝候选；
  - MCP `ruleId` 不发（`null`）；
  - 不参与“rule 相等”强去重。
- **流程 Skill**：本来就不上报 `ruleId`（`report-payload` 只对 RULE-CHECK@ 取 ruleId）；保留原值仅作展示/审计。

### 3. 去重：权威规则才允许强相等

- `finding/finding-key.ts` 的 `hasRootCauseKey` 增加“是否可以按 rule 强相等”的判定：
  - `GENERAL` → 不允许；
  - 自由 skill 标签 / 未命中目录的值 → 不允许；
  - 命中目录的权威 ID → 允许（保持现有行为）。
- 不允许时只走标题相似度（Jaccard ≥ 0.5）+ 同文件 + 同 category + ±5 行。
- 这个改动必须和“通用检视全部 GENERAL”同时上线；否则同文件 ±5 行、同 category 的所有通用意见都会被 rule 相等误合并。

### 4. 审计

- `ruleNormalization`：通用车道被改写为 GENERAL 的原值（只记计数或前若干条，避免膨胀）。
- `ruleRepairs`：Skill 车道未命中目录的原值 / 回落值。
- `skillPassLog.ruleIds`：只收集**目录命中**的 ID；未知值不再混入，或单列 `unknownRuleIds`。

## 验收标准

> 以下为 2026-12-11 历史方案（GENERAL / 目录校验 / 去重）的验收，本批不适用；
> 本批验收见文末「最终实现」。

**通用检视**

- [ ] 任何非 Skill 车道的 finding，`rule` 最终恒为 `GENERAL`。
- [ ] 候选门不再因 `GENERAL` 相等而把同文件、同 category、±5 行内的不相关意见合并；必须标题相似才合并。
- [ ] MCP `ruleId` 仍为 `null`。
- [ ] 旧产物里的 `CORRECTNESS-001` 等标签不再新产生；历史归档不改写。

**Skill**

- [ ] 有目录：命中值保留；未命中回落并记 `ruleRepairs`；MCP 只上报命中值。
- [ ] 无目录：候选不因 `rule` 缺失/格式不一致被拒；原值保留；MCP `ruleId` 为 `null`。
- [ ] 流程 Skill 的 `ruleId` 行为不变（不上报）。
- [ ] 未知/自由标签不参与 rule 强去重。

**回归**

- [ ] `pnpm test`、`typecheck`、`build:dist`。
- [ ] `test:replay`：Prompt 改动后按需重录；不得把 trace miss 当逻辑回归。
- [ ] 至少一个“无规则目录的 Skill”和一个“有目录但模型编造 ID”的进程级用例。

## 最终实现（2026-12-12）

- `finding/rule-id.ts`：`normalizeRuleId` → `extractRuleId`，只从 `规则ID：<数字>` 标记提取数字，其它返回 `null`；
- `cli/report-payload.ts`：MCP `ruleId` 用 `extractRuleId`，未命中 `null`；`SemanticTipEntry.ruleId` 未命中空串；
- `cli/unified-tips.ts`：`reviews_tips_zh.json` 的 `ruleId` 同步严格提取；
- `export/reviews-attribution.ts`：`reviews_all.json` 的 `ruleId` 只在命中标记时落键；
- `knowledge/skill-pass-brief.ts`：规则 / 流程 Skill 简报要求填完整标记（如 `规则ID：1852`），不再只填数字；
- `docs/规则Skill编写指南.md`、`skills/review-pi/references/output-contract.md`：同步字段说明与示例；
- 测试：`rule-id.test.ts` 重写严格口径；`report-payload-skill-name` / `reviews-attribution` / `report-payload` / `bin.process` / `review-run` / `skill-pass-brief` 同步；
- 不动：`Finding.rule`、候选归一、同根因去重、审计 `skillPassLog.ruleIds`（仍记原始值）。

## 最终验收

- [x] 只有 `规则ID：<数字>` 形态产生 `ruleId`；frontmatter id / skill 名 / 裸数字 / 自由文本均不上报；
- [x] MCP `ruleId` 未命中为 `null`，`reviews_all.ruleId` 不落键，`reviews_tips_zh.ruleId` 为空串；
- [x] 流程 / 主会话 / 通用检视的 `ruleId` 行为仍为 `null` / 空；
- [x] `Finding.rule`、去重、审计 `ruleIds` 未改；
- [x] 规则 / 流程 Skill 简报同步为“填完整标记”；
- [x] `pnpm --filter @baize/review-pi test`：144 files / 1659 passed / 1 skipped；`typecheck` / `build:dist` 通过；
- [ ] `test:replay`：Skill 简报字节已变，相关 trace 需重录（不得当逻辑回归）。

