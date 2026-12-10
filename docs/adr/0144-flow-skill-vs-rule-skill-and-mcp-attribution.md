# 0144. 流程 Skill 与规则 Skill 分车道；MCP 上报拆 skillName / ruleSkillName

**状态**：已接受（2026-12-08，用户决策）
**后续修订**：[ADR-0145](0145-reviews-all-skill-attribution.md)（2026-12-08）——归属键 `skillName` / `ruleSkillName`（与 `ruleId`）同步写入 `reviews_all.json` 的 findings（导出层附加，`Finding` / baseline / stdout 不变）。
**后续修订**：[ADR-0151](0151-mcp-legacy-single-skill-name-switch.md)（2026-12-09，临时）——生产 MCP server 尚未支持 `ruleSkillName`，`mcp.report.legacySkillNameOnly` 缺省 true 时只发 `skillName`（规则名回填）；server 支持后删除该开关并恢复本文双字段。
**关联**：[ADR-0014](0014-rule-skill-review-pass-after-candidates-phase.md)（skill 独立会话与候选合并）、[ADR-0034](0034-rule-skill-multi-input-and-name-removal.md)（一个包 = 一个 skill）、[ADR-0133](0133-mcp-tip-skill-name.md)（MCP tips 的 `skillName`；本文改其语义并新增字段）、[ADR-0143](0143-skill-first-candidate-priority.md)（规则 Skill 优先于通用候选；本文扩为流程 > 规则 > 主候选）
**范围**：CLI 旗标语义、skill 装载/执行顺序、候选归并优先级、MCP 上报字段与审计留痕。改为两类 skill 共用同一包格式、同一会话机制与同一候选协议；不改变六阶段主流程、工具面与 Phase 6 裁定形态。

## Context

`--skill` 此前是 `--rule-skill` 的别名：两者都并入规则 Skill 列表，按「zip → `--rule-skill` 目录 → `--skill` 目录」装载，同名后装载者覆盖，候选归并统一称「规则 Skill 优先」。

产品上两者定位不同：

- `--skill` 是**流程 Skill**：用户提供的一套独立检视流程/方法，自己决定怎么检视；
- `--rule-skill` / `--rule-skill-zip` 是**规则 Skill**：项目/组织规则包，按规则逐条检视。

两者都需要 `skillName` 之类来源信息，但 MCP 现有只有一个 `skillName`，无法同时表达「走的是哪个流程」与「命中的是哪个规则包」。

## Decision

### 1. 两类输入、两条车道

| 旗标 | 类型 | 执行位置 |
|---|---|---|
| `--skill <dir[,dir…]>` | 流程 Skill | 第 1 批，按 CLI 顺序 |
| `--rule-skill-zip <zip[,zip…]>` | 规则 Skill | 第 2 批，按 CLI 顺序 |
| `--rule-skill <dir[,dir…]>` | 规则 Skill | 第 3 批（排在 zip 之后） |

- 两类共用同一包格式（`SKILL.md` + 可选 `rules/` / `references/` / `scripts/`）、同一独立会话机制（Phase 5 快照分叉、八工具 + `bash`、输出 `candidates` JSON）与同一候选拦截链；
- **会话互不可见**：流程 Skill 先跑，但规则 Skill 仍从同一份 Phase 5 快照分叉，不读取流程 Skill 的产出；
- 同名 skill 分属**不同命名空间**：流程与规则同名都保留；同车道内仍是后装载者胜出；
- `--strict-rule-skill` 对两类装载失败都生效；非严格模式下各自降级、run 照常；
- 审计拆分：规则 Skill 仍进 `ruleSkill[]`；流程 Skill 进新增的 `flowSkill[]`；`skillPassLog[]` 中流程记录带 `kind: "flow"`（规则记录省略以保持历史审计字节不变）。

### 2. 归并优先级：流程 > 规则 > 主候选

`mergeSkillCandidates` 的 `priority: "skill"` 档按**批次传入顺序**先占同根因键。调用方把流程批次排在规则批次之前，因此：

- 流程 Skill vs 规则 Skill：流程胜，规则重复被合并；
- 流程 vs 通用主候选：流程胜；
- 规则 vs 通用主候选：规则胜（ADR-0143 保留）；
- 同车道内：先执行者胜（流程按 CLI 顺序，规则按 zip → 目录顺序）。

候选流输出顺序保持旧形：存活主候选在前，随后流程存活候选，再随后规则存活候选；无流程 Skill 时与旧版逐字节一致。

**已知代价**：流程 Skill 与规则 Skill 同根因时只保留流程那条，MCP 上看不到 `ruleSkillName` 与规则 id 归属。

### 3. MCP 上报：`skillName` + `ruleSkillName`

`reviewTips[]`（`mrReviewResult` / 全仓 `fullRepoReportReviewResult`）新增可选 `ruleSkillName`：

- **流程 Skill 发现**：`skillName` = 发现它的流程 Skill；`ruleSkillName` 缺席；
- **规则 Skill 发现**：`ruleSkillName` = 该规则 Skill；本次有流程 Skill 时 `skillName` = **第一个流程 Skill**，没有则缺席；
- **通用主检视发现**：两个字段都缺席（即使本次有流程 Skill）；
- 两个字段都取 skill **传入路径最后一段**（zip 为文件名，可能带 `.zip`），与 ADR-0133 的显示名口径一致；
- 校验同 `skillName`：可选字符串、单行、trim 后非空才保留，空串 / 缺席省略。

流程 Skill 的候选 id 使用 `FLOW-CHECK@<skill>@<file>:<line>`（规则仍为 `RULE-CHECK@…`），使 tips 的来源推导不把流程候选误判为规则会话。

`reviews_tips_zh.json` 的 `source` 同步扩为三值：流程来源 ⇒ `flow-reviewer`；规则来源 ⇒ `rule-reviewer`；主会话 ⇒ `common-reviewer`。字段仍是单值字符串，12 键形态不变。

### 4. 兼容性

只传 `--rule-skill` / `--rule-skill-zip` 的旧调用，MCP 中原来的 `skillName` 改由 `ruleSkillName` 承载，`skillName` 缺席。这是有意的语义变更；没有流程 Skill 时其余字段、顺序与产物不变。规则 Skill 的提示词、候选流顺序与冻结 trace 均不变。

## Options（为什么不是别的）

- **继续把 `--skill` 当别名**：无法表达两类定位，也无法生成双字段；否。
- **只加字段、不拆车道**：无法确定 `skillName` 该填流程还是规则；否。
- **规则 Skill 优先于流程 Skill**：与「流程先执行」的语义相反，且流程 Skill 通常代表整套检视方法；否。
- **让规则 Skill 看到流程结果**：需要改会话种子与隔离纪律，收益不明；先保持互不可见，否。

## Consequences

- **正**：`--skill` 与规则包各有明确车道；MCP 能同时表达流程来源与规则来源；tips 的 `source` 也能区分 `flow-reviewer`；规则 Skill 的冻结回放不受影响。
- **负 / 风险**：规则-only 调用的 MCP 字段迁移；流程与规则同根因时规则来源丢失；流程 Skill 先跑会增加首会话等待（总耗时近似相加）；`source` 新增第三枚举，下游消费方需接受新值。
- **中性**：审计新增 `flowSkill[]` 与流程记录的 `kind: "flow"`；无流程 Skill 时审计字节不变。

## 验收

1. `--skill` / `--rule-skill` / `--rule-skill-zip` 各自解析、各自装载；同名跨车道都保留。
2. 执行顺序：流程（CLI 序）→ zip（CLI 序）→ 规则目录（CLI 序）。
3. 同根因冲突：流程 > 规则 > 主候选；同车道先执行者胜。
4. MCP：流程意见带 `skillName` 不带 `ruleSkillName`；规则意见带 `ruleSkillName`，有流程时 `skillName` = 第一个流程；主会话意见两个都不带。
5. 审计：`ruleSkill[]` 只含规则 Skill，`flowSkill[]` 只含流程 Skill；流程 `skillPassLog` 带 `kind: "flow"`。
6. 规则 Skill 的既有请求字节、候选顺序与 replay 六场景不变；全包测试 / typecheck / build 通过。
