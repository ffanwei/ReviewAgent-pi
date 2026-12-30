# 0139. 大 MR 准入、分片、lite、工具预算与时间预算

**后续修订**（[ADR-0141](0141-accuracy-first-defaults.md)，2026-12-08）：
`limits.split.maxShards` 缺省由 30 改为 15（`maxShardsWarn` 仍为 12）。

**后续修订**（2026-12-30）：大 MR 跳过门 `limits.mrSkip.maxFiles` 缺省 50 → **200**、`maxChangedLines` 缺省 6000 → **60000**。依据：AACR 中 53 个过滤后文件的 `microsoft__typescript-go@b970689` 被 50 文件门整单跳过；200/60000 配置已通过 AACR v2.1 全量 139 与官方 DeepSeek flash 三轮验证。其余准入/分片/预算语义不变；正文缺省值保留当时记录。

**后续修订**（[ADR-0146](0146-lite-shard-files-and-tool-budget.md)，2026-12-08）：
lite 档新增 `limits.split.maxFilesPerShardLite`，缺省 10；`toolBudget.lite.maxCalls`
缺省 48 → 80，使 10 文件 lite 片保持 floor 2 / per-file cap 6。非 lite 仍 5 文件/片。

**后续修订**（[ADR-0149](0149-mr-hard-deadline-true-cancel-and-job-timeout-reason.md)，2026-12-09）：
决策 6 的「尽力中止」升级为真取消——`mrHardMs − mrWrapUpMs` 的 deadline 通过
`AbortSignal` 传到 Agent / one-shot；单遍路径也套用同一个总截止。已完成的片仍按
partial 保留。

**状态**：已接受（2026-12-07）
**关联**：[ADR-0039](0039-sharded-review-for-large-mrs.md)（分片检视）、[ADR-0070](0070-shard-truncation.md)（整 hunk 截取）、[ADR-0112](0112-shard-concurrency.md)（分片并发）、[ADR-0121](0121-repo-review-large-file-solo-and-80k-120k.md)（5 文件 / 80k / 120k）、[ADR-0126](0126-repo-review-retry-budget.md)（组级时间预算）
**跨仓**：本 ADR 为本仓 pi 线序列 0139；DSH 兄弟仓决策须引用全限定语「DSH 线 ADR-XXXX」。

## Context

只按字符分片会让「很多小文件」的单片文件数失控，也会让后置文件在工具预算里饥饿。生产 MR 可能达到 50 文件 / 数千变更行，六阶段 × 每片工具检索的成本与 2 小时生产超时都需要显式的准入、分片、阶段档、预算与时间线。此前配置面只有字符分片与单遍工具上限，无法回答：

- 多少文件 / 多少变更行就不该派发；
- 一片装几个文件，片数如何护栏；
- 文件多时是否值得跑完整六阶段；
- 每个文件至少能读几次、Phase 6 的核验预算会不会被 Phase 5 吃光；
- 分片跑到 110 分钟仍未完成时，结果应该怎样诚实收尾。

## Decision

### 1. 两维准入与跳过门

- 过滤后无文件 → `no-reviewable-files`；
- 全部为整文件删除 → `all-files-deleted`（删除文件计入 `files`，不计入 `dispatchFiles`）；
- `files > mrSkip.maxFiles`（缺省 50）→ `too-many-files`；
- `added + removed > mrSkip.maxChangedLines`（缺省 6000）→ `too-many-changed-lines`；
- 规划片数 > `split.maxShards`（缺省 30）→ `too-many-shards`。

以上均在模型请求前返回 `ReviewSkip` 数据；CLI 按变更文件全集逐文件空 tips、写 `mrReviewSkip`、exit 0。指标不可度量时退化为仅文件数门。

### 2. 按文件单元分片

- 装箱单位从「原始 diff 块」升级为「文件单元」：同一路径的多个 `diff --git` 块合并，绝不拆 hunk；
- 触发条件：字符超 `maxShardChars` **或** `dispatchFiles > maxFilesPerShard`（缺省 5）；
- 每片文件数、字符数双上限；片数 > `maxShardsWarn`（12）只告警，> `maxShards` 跳过；
- 多片的片级 MCP 上报按片归属过滤：每片只上报本片文件，避免同一文件被多个片各发一条 `mrReviewResult`（ADR-0061「每文件恰好一条」）；单遍保持原行为，域外意见照常上报；
- `split.enabled=false` 保持旧单遍路径。

### 3. lite 阶段档

- 整份 MR 判定一次：`dispatchFiles > lite.minFiles`（缺省 20）或 `lite.mode=on`；
- 只执行 Phase 5 / 6，固定 1 轮；阶段编号仍为 `Phase 5 of 6` / `Phase 6 of 6`；
- 系统提示与 Phase 5 消息追加 lite 说明，full 路径字节不变；
- 语言缺陷清单仍在 Phase 5 注入；审计写 `lite`。

### 4. 探索计划

- full：Phase 3 输出结构化 `neededContext`（file / symbol / direction / hop / reason / priority），Phase 4 严格只执行计划内查询；计划外调用拒绝并记 `denied.plan`；Phase 4 收口写 `explorationPlan`；
- lite：从本片 diff 确定性生成 hunk + 1-hop 计划（≤ `exploration.maxPlanItems`，缺省 6），Phase 5 注入，不额外发请求；计划外 1-hop 允许但记 `unplanned`；
- lite Phase 5 必须输出逐文件 `explorationCoverage`；缺失时同一会话补一次，不新增 PhaseRecord；审计 `explorationCoverage`。

### 5. 每文件工具预算

片 / 组总量按档派生：

```text
total = clamp(base + perFile × files, minCalls, maxCalls)
lite: 10 / 8 / 20 / 48；repo: 8 / 8 / 16 / 40；
fullShard: 24 / 8 / 32 / 64；单遍: singlePass.maxCalls（100）
floor = min(perFileFloor, floor(total × 0.25 / files))
phase6Pool = ceil(total × phase6ReserveRatio)
sharedPool = total − floor × files − phase6Pool
perFileCap = min(capRequested, floor + max(1, ceil(sharedPool / files)))
```

- 片内 `get_file` 前 `floor` 次不占 sharedPool；片外文件受 `externalFileCap`；共享检索占 sharedPool；Phase 6 只占 phase6Pool；
- repo 组预算只来自 `limits.toolBudget.repo`；原 `limits.repoScan.maxToolCallsPerFile/Group` 已删除（1 文件组 16 次、5 文件组 40 次）；
- lite / repo 缺省 `enforce`，full 缺省 `shadow`；拒绝只增 attempts，不增 executed；
- Phase 5/6 起始各注入一次静态预算；被拒调用返回动态剩余；审计 `toolBudget`。

### 6. 时间预算与部分完成

- 停派时刻 = `mrHardMs − mrWrapUpMs − shardEstimateMs`（缺省 85 分钟）；
- 中止时刻 = `mrHardMs − mrWrapUpMs`（缺省 110 分钟）；
- 到停派时刻不再启动新片；到中止时刻用 `Promise.race` 尽力丢弃在飞结果（底层 pass 无取消令牌，仍会自然收尾）；
- 部分完成：已完成片保留并上报，未到达片按文件空 tips，覆盖账本标 `not-reached(budget)`，审计 shards 状态 `not-reached` / `aborted`，结果携带 `timeBudget`，总结追加 `### 覆盖`；
- 0 片完成且无 failed → `ReviewSkip{budget-exhausted}`，CLI 走 `mrReviewSkip`、exit 0；failed 仍 exit 1。

### 7. 边界

- PR 的跳过 / 分片 / lite 不套用到 repo-review；repo 只接入工具预算 repo profile；
- 规则 Skill 独立会话不纳入工具预算与时间预算；
- 零片完成的预算跳过沿用既有跳过契约，不写 audit / `run.json`；原因、片数与文件清单进 skipped 数据与总结。

## Consequences

- 大 MR 从「要么整条跳过、要么单遍硬跑」变成「准入 → 分片 → lite → 预算 → 时间」五级降级，成本与失败边界可配置；
- 工具预算按文件保底，后置文件不再被前置文件饿死；Phase 6 有独立池；
- full 模式缺省 shadow 先观测，不立即改变行为；lite / repo 已 enforce；
- 分片不再「任何一片失败就无聚合产物」：时间预算内的部分完成会保留已完成片，但明确标覆盖缺口；模型 / 工具错误仍走失败路径；
- 回放 trace 因 Phase 3/4/5 提示词与预算告知改变需要重录；`large-mr` 场景依赖真实网关，无法在无凭据环境重录。

## Verification

- `shared/config.test.ts` / `cli/config.process.test.ts`：新配置键、默认值、非法枚举、跨字段校验、`config init/show`；
- `diff/metrics.test.ts`、`run/review-admission.test.ts`、`run/shard-planner.test.ts`：指标、跳过门、文件单元装箱、lite 触发、时间预算 partial / 零完成；
- `loop/tool-budget.test.ts`、`loop/agent-review-loop.test.ts`：预算公式、四类准入、shadow/enforce、计划门、Phase 2 解析；
- `run/lite-exploration-plan.test.ts`、`run/review-run.test.ts`：lite 计划、coverage 补全、审计；
- `run/pass-runner.test.ts`：停派与在飞中止；
- `pnpm --filter @baize/review-pi test`：141 files / 1595 passed / 1 skipped；`typecheck` + `build` 通过。
