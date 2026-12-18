# 0154. 规则 Skill 会话缺省总超时 1200 s → 3000 s

**状态**：已接受（2026-12-18，用户决策）
**关联**：[ADR-0063](0063-rule-skill-session-timeout-default-1200s.md)（20 min 缺省，本决策取代其数值）、[ADR-0014](0014-rule-skill-review-pass-after-candidates-phase.md)（规则 Skill 独立会话）、[ADR-0039](0039-sharded-review-for-large-mrs.md)（大 MR 分片）、[ADR-0149](0149-mr-hard-deadline-true-cancel-and-job-timeout-reason.md)（MR 总硬截止）、[ADR-0150](0150-single-pass-deadline-race-and-skill-settle-grace.md)（单遍 deadline race）
**范围**：本仓 pi 线 0154。只改**缺省值**：`limits.timeouts.skillPassMs` 从 `1_200_000`（20 分钟）改为 `3_000_000`（50 分钟）；同时删除无人引用的死常量 `SKILL_PASS_TIMEOUT_MS`（10 min，落后缺省两代）。`reviewTurnMs`、`reviewTurnIdleMs`、`mrHardMs`、`groupMaxMs`、重试参数全部不动；显式配置仍然覆盖缺省，合法上限仍为 `3_600_000`。同期决策：REPO 任务级不设时长上限（维持现状）；「2 小时墙」的提前终止 / 部分上报机器**不做**（MR 已有等价存量，见 Context）。

## Context

生产高峰期批量任务失败（模型超时 + 重试超时）。已诊断的失败链是**单请求级**的（首 token 延迟超过 `reviewTurnMs` → 重试同样超时 → 回合失败）；会话级的表现是：`skillPassMs` 20 分钟预算把「慢但能跑完」的规则 Skill 会话整段判 `failed`——会话级失败丢整批候选（ADR-0063 同款损失），高峰慢网关下触发率显著上升。

沿革：ADR-0014 决策 11 定 10 min → ADR-0063 提到 20 min（余量决策）→ 本决策 50 min（高峰失败复盘）。

同期讨论明确砍掉的方向（用户决策）：REPO 任务级 `jobHardMs` / 提前终止 / not-reached 状态 / 终态计数——REPO 任务级不限时（现状即如此，无代码）；组级硬限维持缺省 60 min；MR 侧 `mrHardMs` 7200 s、abortAt 110 min、分片即时上报（ADR-0045）、not-reached 空意见上报（ADR-0119）全部原样，**零改动**。单请求级高峰放宽（`reviewTurnMs` / attempts / `maxRetryAfterMs` 等）不进缺省——那是部署特征，以生产配置 Overlay 交付（ST-02 票内文档）。

## Decision

### 1. 缺省 `skillPassMs` 改为 `3_000_000`

- `DEFAULT_LIMITS.timeouts.skillPassMs` = `3_000_000`；
- `config init` 模板、仓库根 `PiAgent.example.jsonc`、`docs/使用手册-安装与运行.md` 模板块同步（前两者仍逐字节相等）；
- 用户显式配置继续覆盖缺省，无迁移动作。

### 2. 删除 `SKILL_PASS_TIMEOUT_MS`

`knowledge/skill-pass.ts` 的导出常量（10 min，ADR-0014 决策 11 的历史残留）全仓无人引用；会话超时的唯一活开关是 `limits.timeouts.skillPassMs`（`options.timeoutMs ?? runtime.limits.timeouts.skillPassMs`，无调用方传 `options.timeoutMs`）。删除后运行手册的核内常量表同步去掉该行。

### 3. 不连带调整的旋钮（及理由）

- **`reviewTurnMs` 不动**（180 s）：单请求建立超时与会话总预算正交（ADR-0063 同款理由）；高峰放宽走生产 Overlay，不进缺省。
- **`groupMaxMs` 不动**（REPO 组硬限 60 min）：「单组最长 1 小时」是产品口径；组失败率上升时的放宽是 Overlay 逃生阀（人工加配置行），刻意不做自动调参。
- **`mrHardMs` 不动**（7200 s）：abortAt = 7200 − 600 = 110 min，已对齐生产外部 2 小时墙并留 10 min 收尾；50 min 会话下 3+ skill 的 MR 部分中止由既有分片上报 / not-reached 机制承接。

## Options（为什么不是别的）

- **保持 20 min，让生产显式配置**：否。本分支就是稳定性线，失败源在缺省值上；每个部署默认踩一次不划算。
- **直接顶到 60 min（合法上限）**：否。与 REPO 组硬限 60 min 完全互斥（单会话即吃满整组预算），且挂死止损窗口过长。
- **50 min**：MR abortAt 110 min 内装得下 2 个跑满的 skill 会话（顺序执行）；REPO 组 60 min 装得下 1 个 + 约 10 min 其他工作——两侧都留算术余量。
- **做动态并发 / 自适应预算**：否（至少本次不做，已记 ST-03 候选）。高峰失败与自身并发的关系缺数据，先上缺省放宽 + Overlay，用 B-01 运行统计验证后再谈。

## Consequences

- **好**：高峰慢会话不再被 20 min 墙钟整段丢弃；会话内解析重试（ADR-0108）有足够剩余预算。
- **已知行为（接受，不加机器）**：
  - **REPO 组算术收紧**：单组 60 min 只装得下 1 个跑满的 skill 会话 + 约 10 min 其他工作；组硬杀 = 整组 failed 且不可重试（`GroupTimeoutError` 被排除出可重试）。逃生阀：`limits.repoScan.groupMaxMs` 调大（Overlay 判据见 ST-02 票）。
  - **分片派发估时偏小**：`shardEstimateMs` 缺省 25 min，50 min 会话下 85 min 后派发的片可能 110 min 被 abort（token 浪费、not-reached 诚实上报）。Overlay 可选行：`shardEstimateMs: 3_600_000`。
  - **单遍小 MR 全有或全无**：不切片的小 MR 撞 deadline = 整遍失败（ADR-0150，无 partial 聚合）；50 min 上限把「2 个病态慢 skill」推过 110 min 的窗口扩大。接受——处理它正是被砍掉的那类机器。
- **代价 / 风险**：会话真挂死时止损从 20 分钟延到 50 分钟；需要更快失败的环境可显式调低。
- **测试 / 文档面**：`shared/config.test.ts` 的「缺省模板与运行期缺省同源」断言同步为 `3_000_000`；使用手册 / 运行手册 / 规则 Skill 编写指南的数值与常量表同步。

## Verification

- 全量测试 + `typecheck` + `build`（见 ST-02 票验收记录）；
- 模板逐字节同源断言（`PiAgent.example.jsonc` ↔ `config init` 模板）继续覆盖；
- 不做真实模型回归：改的是上限值，正常会话行为不变；超时路径已有单测覆盖（`skill-pass.test.ts` 的 `runWithTimeout` / `settleWithinGrace` 组）。
