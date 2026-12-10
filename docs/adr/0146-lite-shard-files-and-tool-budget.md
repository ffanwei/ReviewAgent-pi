# 0146. lite 分片缺省 10 文件/片，并适配 lite 工具预算

**状态**：已接受（2026-12-08，用户决策）
**关联**：[ADR-0039](0039-sharded-review-for-large-mrs.md)（分片检视）、[ADR-0139](0139-large-mr-admission-sharding-budget.md)（5 文件分片、lite、工具预算；本文改其 lite 档缺省）、[ADR-0142](0142-shard-concurrency-default-4.md)（分片并发）、[ADR-0143](0143-skill-first-candidate-priority.md)（本日相邻决策）
**范围**：MR 分片的 lite 档与 `limits.toolBudget.lite` 缺省。非 lite 分片（6–20 文件）仍为 5 文件/片；全仓 `repoScan.maxFilesPerGroup` 不变。

## Context

`maxFilesPerShardLite`（0 = 跟随 `maxFilesPerShard`）合并进分支后，缺省仍是 0，lite 档仍按 5 文件/片装箱。108 条 default-50 运行里有 42 个分片实例；lite 分片共 17 片（15 片 5 文件、2 片 3 文件），当前 `toolBudget.lite`（base 10 / perFile 8 / min 20 / **maxCalls 48**）的派生量是 floor 2、per-file cap 6。

实跑审计显示这个预算并不宽裕：

- 17 个 lite 片中，10 片出现过工具预算拒绝，合计 19 次；
- 单文件读取次数中位 2、最高 6（已经触到 cap 6）；
- 平均只用了 total 的 52%，但拒绝集中在少数片，说明预算不是按文件数均匀消耗的。

如果直接把每片文件数从 5 提到 10，而 `maxCalls` 仍是 48：

```
total = clamp(10 + 8×10, 20, 48) = 48
floor = min(2, floor(48×0.25/10)) = min(2, 1) = 1
phase6 = ceil(48×0.2) = 10
shared = 48 - 1×10 - 10 = 28
cap = min(6, 1 + ceil(28/10)) = 4
```

也就是每文件保底从 2 降到 1、上限从 6 降到 4。在 `lite.mode=enforce`（缺省）下，这会真实拦截读取；结合现有 5 文件片已经出现 cap 命中和拒绝，不能视为“预算够用”。

## Decision

1. **`limits.split.maxFilesPerShardLite` 缺省 0 → 10**。由于 lite 缺省在 `dispatchFiles > 20` 触发，效果是：
   - 6–20 文件：非 lite，仍按 `maxFilesPerShard=5` 装片；
   - 21+ 文件：lite，按 10 文件/片装片（字符上限仍优先，单文件截取规则不变）；
   - 显式设 0 仍回退到 `maxFilesPerShard`，保持旧行为可配置。
2. **`limits.toolBudget.lite.maxCalls` 缺省 48 → 80**。10 文件时的派生量恢复为 floor 2 / cap 6，与 5 文件 lite 档的单文件预算一致；5 文件 lite 片的 total 由 48 变 50（raw 50 不再被 cap 截断），只多 2 次。
3. 不改 `toolBudget.fullShard`（5 文件 full 片仍 64）、`repo`、`singlePass` 与 `perFileCap` / `phase6ReserveRatio`。
4. 模板、`PiAgent.example.jsonc`、`config show` 与测试同步；`maxFilesPerShardLite=0` 的兼容测试保留。

## Options（为什么不是别的）

- **只改文件数、不改预算**：10 文件片 floor 1 / cap 4，enforce 下会饿死读取；否。
- **把 `lite.maxCalls` 提到 90**：cap 仍为 6，floor 仍为 2，多的 10 次只抬高 shared pool，不改变每文件上限；80 已够。
- **新增 `liteLarge` profile**：能保持 5 文件片逐字节不变，但多一套配置、选择逻辑和测试；当前 5 文件片 total 48→50 的差异可接受，先用单档，后续需要再拆。
- **用 `maxFilesPerShardLarge` + 文件数阈值**：能把 10 文件档与 lite 解耦（lite 关闭时 21+ 也用 10），但当前需求明确是 lite 档；保持 `maxFilesPerShardLite` 单一开关，避免两套阈值。
- **全局 `maxFilesPerShard=10`**：会让 6–10 文件不再分片、直接变单遍，顺带改变 6–20 桶；否。

## Consequences

- **正**：21+ 的片数约减半（21 文件 5→3 片，50 文件 10→5 片），减少重复上下文与模型请求；每文件工具预算与 5 文件 lite 档对齐，避免 enforce 下饿死。
- **负 / 需显式认识**：
  - 10 文件 lite 片单片的注意力压力上升；21+ 桶的召回可能下降，必须用 108 条同构建 A/B 验证，不能只看 token。
  - `lite.mode=off` 时 21+ 仍按 5 文件/片（`maxFilesPerShardLite` 只在 lite 为真时生效）；如果希望非 lite 也 10 文件，需要另加非 lite 的大档配置。
  - 5 文件 lite 片 total 从 48 变 50，严格字节/审计比较会有差异；`configHash` 也会因新缺省变化，历史运行不可直接复比。
  - `shardEstimateMs`（25 分钟/波）未改；10 文件片可能更长，需观察 partial / `not-reached`，必要时再调。
- **中性**：`maxFilesPerShardLite=0` 仍可恢复旧行为；字符上限、单文件截取、`maxShards` 护栏不变。

## 验收

1. 缺省 `maxFilesPerShardLite=10`、`toolBudget.lite.maxCalls=80`；模板与 example 逐字节同源。
2. 21 文件 lite → 3 片（10/10/1）；50 文件 → 5 片；6–20 文件仍 5 文件/片。
3. 10 文件 lite 预算：total 80、floor 2、phase6 16、shared 44、cap 6。
4. 显式 `maxFilesPerShardLite=0` 时回到 `maxFilesPerShard`。
5. typecheck / 全包测试 / replay 六场景通过；108 A/B 记录 21+ 桶的 P/R/B 与 token。
