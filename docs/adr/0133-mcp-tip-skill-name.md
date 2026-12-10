# 0133. MCP 检视意见携带规则 Skill 名称

**后续修订**（[ADR-0144](0144-flow-skill-vs-rule-skill-and-mcp-attribution.md)，2026-12-08）：`skillName` 的语义改为**流程 Skill**（`--skill`）来源；规则 Skill 来源改由新增的 `ruleSkillName` 承载。字段的构造打标、可选性与校验口径不变。

**后续修订**（[ADR-0145](0145-reviews-all-skill-attribution.md)，2026-12-08）：同口径归属键也写入 `reviews_all.json` 的 findings（导出层附加，`Finding` 契约不变）；原「只进 MCP 报文」的范围收窄为「MCP 与 reviews_all 导出」。

**状态**：已接受（2026-12-07）
**关联**：[ADR-0045](0045-mcp-business-task-tools.md)（MCP 业务 tool 与 `reviewTips[]` 契约）、[ADR-0117](0117-full-repo-mcp-reporting.md)（全仓同形上报）、[ADR-0014](0014-rule-skill-review-pass-after-candidates-phase.md)（规则 Skill 独立会话）、[ADR-0110](0110-skill-candidate-root-cause-merge.md)（skill 候选同根因合并）
**范围**：只给 MCP 上报的 tip 增加一个可选字段；`Finding` / `reviews_all.json` / stdout / 审计字节 / `reviews_tips_zh.json` 形态不变。

## Context

平台需要知道一条检视意见是否由规则 Skill 产出、以及是哪一个 Skill。现有信息只有
候选 id 里的 `RULE-CHECK@<name>@…` 前缀——那是**模型按提示词抄写的字符串**，
可能漏前缀、抄错 skill 名或被改写；用它反推来源不可靠。

规则 Skill 会话结束时，代码本来就知道「这批候选由哪个 skill 产出」，来源应当
在**归并点按构造打标**，而不是让下游解析模型输出。

## Decision

1. **可选字段**：`mrReviewResult` / `fullRepoReportReviewResult` 的
   `reviewTips[]` 增加 `skillName?: string`（服务端契约的可选扩展）。主会话
   产出、无来源、或字段非法时省略；空串视为省略。
2. **来源表**：在 skill 候选归并处（`loop/agent-review-loop.ts`）按
   `survivingBatches` 建立 `内容键 → skill 显示名` 的 Map
   （`skillByMergeKey`）。键与 `findingMergeKey` 同源
   `(normalize(file), line, normalize(title))`，跨分片 id 重编号稳定。
3. **显示名 = 传入路径的最后一层**：目录形态取目录名；zip 形态取压缩包
   文件名（含 `.zip`）。不读 SKILL.md frontmatter，也不解析候选 id。
4. **归并语义**：被主候选同根因合并掉的 skill 候选不入表（主候选胜出，
   不冒充 skill）；多个 skill 同根因时，先装载、先出现的那批胜出（与现有
   合并规则一致）。
5. **数据流**（不新增公共产物）：
   - loop outcome → `ReviewPassResult` → `ReviewShardFindingsHook` 第 4 个
     参数 → `reportShardFindings` → `buildShardReport`；
   - 分片聚合按内容键合并各片来源表；
   - 全仓 `RepoReviewedBatch.skillByMergeKey` → `reportFullRepoBatch` →
     同一个 `buildShardReport`。
6. **只进 MCP 报文**：字段不写入 `Finding`，因此 `reviews_all.json` / stdout /
   审计 / `reviews_tips_zh.json`（12 键封闭）零变化；提示词与 wire 字节不变，
   离线 replay trace 无需重录。

## Consequences

- **正**：来源与模型输出解耦，skill 名不再依赖模型是否遵守 id 模板；PR 与
  全仓共用同一张来源表和同一个组装函数；分片重编号不影响归属。
- **负 / 风险**：
  - 候选修复（one-shot）若改写了 title，内容键可能变化，该条会丢失归属
    （宁可省略，不谎报）；
  - zip 形态的显示名带 `.zip` 后缀，与目录名不完全对称；
  - 服务端 schema 必须接受这个可选字段；若为 `additionalProperties: false`
    且未登记该键，整批 `reviewTips` 会被拒收。
- **不做**：不改 `Finding` 契约；不改提示词 / 候选 id 模板；不把字段写进本地
  tips 产物；不处理主会话意见的「规则来源」推断。

## 验收标准

1. **单测（loop）**：skill 会话候选存活 → `skillByMergeKey` 按内容键登记显示名；
   主候选不在表里。
2. **单测（组装）**：来源表命中 → tip 带 `skillName`；未命中 / 主会话 → 字段缺席；
   同文件混排互不影响。
3. **单测（契约）**：`skillName` 合法串保留并 trim；空串 / 缺席省略；非字符串
   或含换行拒绝。
4. **进程测试**：`--rule-skill <dir>` + MCP 开启 → `mrReviewResult` 的 README
   意见带 `skillName = <目录最后一段>`，其余文件仍是空 `reviewTips`。

## 实施记录（2026-12-07）

| 文件 | 内容 |
|---|---|
| `src/loop/agent-review-loop.ts` | skill 候选归并处建 `skillByMergeKey`；显示名取路径最后一段 |
| `src/run/review-pass.ts` / `pass-runner.ts` / `review-run.ts` | 来源表透传 + 分片按内容键合并 |
| `src/cli/shard-report.ts` / `report-payload.ts` | 组装 tip 时查表加可选 `skillName` |
| `src/repo-spike/types.ts` / `run.ts` / `src/cli/full-repo-report.ts` | 全仓按组携带同一来源表 |
| `src/mcp/task-tools.ts` | `AgentReviewTip.skillName` + 可选校验 |
| 测试 | loop / 组装 / 契约单测 + `--rule-skill` + MCP 进程测试 |
