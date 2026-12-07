# 0135. repo-review 续跑允许配置变更（显式开关）

**状态**：已接受（2026-12-07）
**关联**：[ADR-0126](0126-repo-review-retry-budget.md)（组重试 / 预算）、[ADR-0117](0117-full-repo-mcp-reporting.md)（续跑不重报已完成组）、R-09（`job.json` 与 `--resume`）
**范围**：只改 `repo-review` / `repo-spike` 的续跑校验；不改变新任务创建、分组、快照一致性校验与退出码。

## Context

`--resume` 读取 `<out>/job.json` 后要求三个指纹全部一致：
`snapshotHash`（送检文件内容）、`planHash`（分组计划）、`configHash`
（模型 / baseUrl / maxRounds / includeTests / groupBy / 工具预算 / 规则包内容 /
strictRuleSkill）。任何一项变化都会拒绝续跑。

实际使用时，模型升级、规则包更新或运行参数调整都会改变 `configHash`，于是
即使文件集合与分组完全没变，也只能换新任务重跑——已完成组的结果无法复用，
长任务的成本损失很大。用户明确需要「按新配置继续跑剩下的组」。

## Decision

1. 新增 `--allow-config-change`（无值布尔旗标，仅在 `--resume` 时有意义）。
2. **只放行 `configHash`**：`snapshotHash` 与 `planHash` 仍必须一致——文件集合 /
   分组一变，组索引与已完成结果就无法安全对应，继续拒绝。
3. 放行后的语义：
   - `done` 组保留记录里的结果（不重新请求）；
   - `skipped`（非 budget-exhausted）保留跳过；
   - `pending` / `running` / `failed` / 预算跳过组按**本次配置**重新派发；
   - 任务是一个混合配置任务：已完成组用旧配置，剩余组用新配置。
4. 放行时打一行进度：
   `[repo-review] resume: config/model/rule skills changed; continuing with the new config (done groups keep recorded results)`。
5. **基线改写**：放行成功后把 `job.json` 的 `configHash` 更新为本次配置
   （`modelId` 同步为本次值），后续续跑以新配置为基线，不会反复报同一差异。
   原始配置只剩各组 `run.json` / 审计里的模型身份可追溯。
6. 不带开关时行为完全不变（仍拒绝）。

## Consequences

- **正**：模型 / 规则包 / 运行参数变化后，已完成组零成本复用；长任务可继续。
- **负 / 风险**：
  - 同一任务内结果来自多套配置，跨组可比性下降（每组的 `run.json` / 审计
    仍记录各自的模型与规则包，可逐组核对）；
  - `job.json` 的 `configHash` 被覆盖，事后无法从 job 本身看出「换过配置」；
    变更事实只在 `review-pi.log` 与各组产物里；
  - MCP 上报沿用现有续跑口径：已完成组不重报，剩余组按新配置上报；
  - 快照 / 计划变化仍拒绝——需要真正改文件集合或分组时，仍应新建任务。
- **不做**：不提供「只放行模型 / 只放行 skill」的细分开关；`configHash` 仍是
  单值，放行即整组运行配置变化。

## 验收标准

1. **单测（job）**：`allowConfigChange` 时仅 `configHash` 不一致可放行；
   `snapshotHash` / `planHash` 不一致仍抛错。
2. **单测（run）**：首次完成后，用新模型 / baseUrl + 开关续跑 →
   `done` 组零请求、`job.configHash` 更新；再不带开关续跑仍成功。
3. **CLI**：`--allow-config-change` 与 `--resume` 同时解析；单独出现不改变行为。
4. **回归**：不带开关时原拒绝文案保持不变。

## 实施记录（2026-12-07）

| 文件 | 内容 |
|---|---|
| `src/cli/args.ts` | `--allow-config-change` 旗标、usage、参数 |
| `src/repo-spike/types.ts` / `src/cli/repo-spike-command.ts` | 选项透传 |
| `src/repo-spike/job.ts` | `validateJob` 支持放行 configHash，返回 `configChanged` |
| `src/repo-spike/run.ts` | 放行时打日志并改写 `job.configHash` / `modelId` |
| 测试 | job / run / args 单测 |
