# R-28 · 工具预算接入与告知

- Status: DONE
- Branch: `exp-repo-review`
- Created: 2026-12-07

## 需求

把 R-27 的纯预算引擎接入 PR 单遍 / 分片与 repo 组，并让模型知道预算：

- PR lite 用 lite profile、`mode`；
- PR full 分片用 fullShard profile、`modeFull`；
- PR full 单遍沿用 `singlePass.maxCalls`（缺省 100）、`modeFull`；
- repo 组用 repo profile、`modeRepo`，用户 `maxToolCallsPerGroup` 只向下收窄；
- `get_file` 按片内 / 片外分类，片外受 `externalFileCap`；
- `get_call_chain` 走 callChain，其余工具走 sharedPool；
- Phase 5 / Phase 6 开始时各注入一次静态预算；被拒调用返回动态剩余；
- 审计写入 `toolBudget`：total / executed / attempts / 池子 / byFile / unreadFiles / denied / byHop。

## 实现

- `run/review-pass.ts`：`selectToolBudgetProfile`、`toolBudgetFilesOf`、`buildReviewToolBudget`；Phase 5/6 `toolBudgetBrief`；传入 loop。
- `loop/agent-review-loop.ts`：`toolBudget` 输入；`beforeExecute` 准入 + 拒绝回包；`onResult` 回写 executed；审计投影。
- `contracts/run.ts` / `audit/audit-writer.ts`：`ToolBudgetAudit`。
- 预算路不再叠加旧的 `maxToolCalls` / `maxToolAttempts`；无预算的直调路径保持原逻辑。

## 验收

- 5 文件 full 分片 total 64、repo total 40、lite total 48、单遍 total 100；
- `get_file` 片内按 floor/cap，片外按 externalFileCap，共享检索按 sharedPool；
- 预算耗尽后返回 `Tool budget denied (…)`，含 total/sharedPool/phase6 剩余与未读文件；
- Phase 5/6 消息各含一次静态预算，成功调用不追加；
- 审计 `toolBudget.denied.total` 等计数正确。

## 证据

- 新增 `run/tool-budget-selection.test.ts`：5 档选择 + runtime 上限收窄。
- `loop/agent-review-loop.test.ts`：total=1 时第二次调用被拒、回包动态剩余、审计 denied.total。
- `run/review-run.test.ts` / `review-run-artifacts.test.ts`：审计键序与 Phase 5/6 静态预算注入。
- 全包 140 files / 1584 passed / 1 skipped；`typecheck` 与 `build` 通过。

## 偏差 / 遗留

- `review.get_call_chain` 当前 schema 没有 `hops` 参数，接入按 1-hop 记账；等后续给工具加 `hops` 参数后，`maxHopDepth=1` 才能实际拒绝 2-hop。
- 规则 Skill 独立会话不纳入本预算（方案明确排除）。

## 后续修订（2026-12-08）

- repo 工具预算统一到 `limits.toolBudget.repo` 唯一入口；`limits.repoScan.maxToolCallsPerFile/Group` 已删除（旧键装载期给未知键告警）。
- `buildSpikeRuntime` 不再设置 `runtime.maxToolCalls/maxToolAttempts`，repo 预算由 `ToolBudget` 的 repo profile 计算；1 文件组 16 次、5 文件组 40 次。
