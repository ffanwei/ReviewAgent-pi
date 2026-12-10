# 0151. MCP 上报临时单字段兼容：`legacySkillNameOnly`

**状态**：已接受（2026-12-09，临时措施）
**关联**：[ADR-0133](0133-mcp-tip-skill-name.md)（MCP tips `skillName`）、[ADR-0144](0144-flow-skill-vs-rule-skill-and-mcp-attribution.md)（双字段 `skillName` / `ruleSkillName`）、[ADR-0145](0145-reviews-all-skill-attribution.md)（`reviews_all` 归属字段）
**范围**：只改 MCP 业务 tool 的出站报文（`mrReviewResult` / `fullRepoReportReviewResult`）。不改内部归属表、`reviews_tips_zh.json` 的 `source`、`reviews_all.json`、审计或 findings。

## Context

ADR-0144 之后，MCP `reviewTips[]` 同时发送：

- `skillName`：流程 Skill，或规则 Skill 场景下的第一个流程 Skill；
- `ruleSkillName`：规则 Skill 名。

生产 MCP server 目前只实现 `skillName`，尚未接受 `ruleSkillName`。如果直接继续发送
新字段，严格 schema 的服务端会拒绝整个 `mrReviewResult`，导致意见上报失败。

需要一个**临时、可配置、易删除**的降级：只发送旧字段 `skillName`，等 server
支持双字段后恢复。

## Decision

### 1. 配置键

`mcp.report.legacySkillNameOnly`：

- 布尔，缺省 **true**（当前生产形态）；
- `true`：MCP 只发 `skillName`；
- `false`：恢复 ADR-0144 的 `skillName` + `ruleSkillName` 双字段。

该键只存在于 `mcp.report`，不进入 `limits`，也不改变模型请求。

### 2. 单字段语义

`true` 时，出站 `reviewTips[]` 按以下规则转换：

| 内部归属 | 出站字段 |
|---|---|
| 流程 Skill（`skillName`） | `skillName` = 流程 Skill |
| 规则 Skill（`ruleSkillName`，可能同时有流程 `skillName`） | `skillName` = **规则 Skill 名**；不发 `ruleSkillName` |
| 主检视（两者都无） | 两者都无 |

即 `skillName = ruleSkillName ?? skillName`。**不是简单删掉 `ruleSkillName`**——
否则规则 Skill 意见会退化成“第一个流程 Skill”，规则来源丢失。

### 3. 实现位置

在 MCP reporter 出口层统一转换：

`packages/review-pi/src/mcp/report.ts`

```text
task.reportFileResult / fullRepo.reportFileResult
  → config.legacySkillNameOnly ? withLegacySkillName(args) : args
  → callTaskTool(...)
```

- PR 与全仓两条路径共用同一个 helper；
- `onTaskCall` / `mcp.json` 记录的是**实际发送**的报文；
- `buildShardReport`、`shard-report.ts`、`full-repo-report.ts`、调用方全部不改；
- 内部 `skillByMergeKey` 保留双字段，`semanticByKey.source` 仍能区分
  `flow-reviewer` / `rule-reviewer`；
- `reviews_all.json` 与 `reviews_tips_zh.json` 不受影响。

### 4. 删除条件

生产 MCP server 接受并正确消费 `ruleSkillName` 后：

1. `mcp.report.legacySkillNameOnly` 从配置 schema / 模板 / example 删除；
2. 删除 `ReportConfig.legacySkillNameOnly` 与 `resolveReportConfig` 透传；
3. 删除 `withLegacySkillName` 及两处调用；
4. 删除对应测试与 `docs/待优化维护清单.md` 的 M-003；
5. 固定回双字段（ADR-0144 形态）。

## Consequences

- **正**：旧 server 不再因未知字段拒绝整条上报；配置一行可切换；删除路径清晰；
- **负**：`true` 时规则 Skill 意见在 MCP 上丢失“本次第一个流程 Skill”的上下文；
  这是旧 server 单字段能力下的必然取舍；
- **兼容**：`false` 完全恢复 ADR-0144 行为；内部归属 / tips / reviews_all /
  审计 / 退出码均不变；
- **临时性**：缺省 true 是过渡态，不是长期产品语义；M-003 跟踪删除。

## Verification

- `mcp/report.test.ts`：`legacySkillNameOnly=true` 时 PR 与全仓都只发
  `skillName`；规则名回填、流程名保留、主会话两字段皆无；`false` 维持双字段；
- `shared/config.test.ts`：缺省 true、显式 false、非布尔 fail fast、
  `config show` 出现该键；
- 模板 / `PiAgent.example.jsonc` 带背景与删除说明；
- 全量：143 files / **1640 passed / 1 skipped**；`typecheck` + `build` 通过；
  `test:replay` **6/6 PASS**。
