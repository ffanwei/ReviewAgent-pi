# 0145. `reviews_all.json` 增加 skill 归属字段（skillName / ruleSkillName / ruleId）

**状态**：已接受（2026-12-08，用户决策）
**关联**：[ADR-0017](0017-out-of-kernel-grouped-review-tips-export.md)（tips 的 `ruleId` 口径）、[ADR-0133](0133-mcp-tip-skill-name.md)（MCP 的 `skillName`；本文把同口径扩到 `reviews_all`）、[ADR-0144](0144-flow-skill-vs-rule-skill-and-mcp-attribution.md)（流程 / 规则 Skill 分车道与归属规则）、[ADR-0090](0090-chinese-native-review.md)（`reviews_all` 为全量真源）
**范围**：只改 `reviews_all.json` 的导出层。`Finding` 契约、候选流、提示词、请求字节、`run.json` baseline、stdout、审计、`reviews_tips_zh.json` 12 键形态与 MCP 报文均不变。

## Context

ADR-0144 之后，一条意见的来源有三种：流程 Skill、规则 Skill、通用主检视。MCP `reviewTips[]` 已有 `skillName` / `ruleSkillName`，`reviews_tips_zh.json` 已有 `ruleId`（仅规则来源），但 `reviews_all.json` 的 `Finding` 里三者都没有。

离线分析只剩两条不完整路径：

- 解析 `finding.id` 的 `RULE-CHECK@` / `FLOW-CHECK@` 前缀——分片聚合会把 id 重编号成 `F001…`（`findings-merge.ts:15`），前缀丢失；
- 从 `run.json` 的 `ruleSkill[]` / `flowSkill[]` / `skillPassLog[]` 反推——只能知道「跑了哪些 skill」，不能逐条归因。

需要让 `reviews_all` 自带逐条归属，同时不破坏「无 skill 时字节不变」与既有请求字节。

## Decision

1. **只改导出层**：新增 `export/reviews-attribution.ts` 的 `attachSkillAttribution(findings, skillByMergeKey)`，在写 `reviews_all.json` 前按内容键 `(file, line, title)` 查归属表，给 finding 副本追加可选键：
   - `skillName?`：流程 Skill 发现者；规则 Skill 发现时为本次第一个流程 Skill（与 ADR-0144 的 MCP 口径一致）；
   - `ruleSkillName?`：规则 Skill 发现者；
   - `ruleId?`：仅 `ruleSkillName` 在场时取 `normalizeRuleId(finding.rule)`；流程 / 主会话 / 空值缺席。
2. **不改 `Finding` 契约**：`reviews_all` 的 `findings` 类型改为 `ReviewsFinding extends Finding`，只多三个可选键；`record.baseline.findings`、stdout、MCP、tips 仍用原 `Finding`。
3. **无归属不落键**：主会话意见与未传 skill 的 run 一个键都不加，产物与旧版逐字节一致；`skillByMergeKey` 为空或没有一条命中时直接返回原数组。
4. **内容键 join，不用 id**：归属表本来就以内容键为键（`candidateContentKeyOf` 与 `findingMergeKey` 同源），因此分片重编号后仍能命中。
5. **写盘点**：单遍在 `run/review-pass.ts` 的 `persistReviewsEn`；分片聚合在 `run/review-run.ts` 的 `aggregateShards`。全仓检视每组都走同一 `runReview`，自动覆盖。

## Options（为什么不是别的）

- **把字段加进 `Finding`**：会污染候选 / 分片合并（`mergeBucket` 手工重建对象会丢键）、`run.json` baseline、stdout 与所有深比较；否。
- **继续解析 id 前缀**：分片重编号后失效；否。
- **另写 sidecar 归属文件**：产物不变，但下游多一次 join；用户要求直接写进 `reviews_all`；否。
- **`ruleId` 对所有来源都填**：流程 / 主会话没有规则包真源，只会把模型自造标签伪装成规则 id；否。

## Consequences

- **正**：`reviews_all` 可逐条回答来源；离线评测不再依赖 id 前缀与审计反推；与 MCP / tips 的口径对齐。
- **负 / 需显式认识**：
  - 有 skill 的 run，`reviews_all.findings` 不再与 `run.json` baseline / stdout 逐条深相等（baseline 与 stdout 不带新键）；`run/review-run-artifacts.test.ts` 的深相等断言只在无 skill 时成立。
  - repo resume 的已完成组从 `run.json` baseline 重建，聚合结果不会带归属；该组当时的 `reviews_all.json` 仍保留字段。
  - `ruleId` 是 `finding.rule` 的归一化值，不是规则包白名单校验；模型把 skill 名抄进 `rule` 时 `ruleId` 也会是 skill 名（与 tips 现状一致）。
- **中性**：无 skill 的 run 产物字节不变；请求字节、回放轨迹、审计与 MCP 报文不变；字段体积可忽略。

## 验收

1. 无 skill 的 run：`reviews_all.findings` 与 `run.json` baseline 深相等（键集不变）。
2. 流程 Skill 发现：带 `skillName`，不带 `ruleSkillName` / `ruleId`。
3. 规则 Skill 发现：带 `ruleSkillName`，`ruleId` 为归一化规则 id；有流程 Skill 时同时带 `skillName` = 第一个流程 Skill。
4. 主会话发现：三个键都缺席。
5. 分片重编号后的 `F001…` 仍按内容键命中归属。
6. typecheck / 全包测试 / 回放六场景不变。
