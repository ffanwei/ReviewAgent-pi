# R-27 · 工具预算引擎

- Status: DONE
- Branch: `exp-repo-review`
- Created: 2026-12-07

## 需求

为分片 / lite / repo 组提供统一的每文件工具预算模型（方案 §8），先做成纯函数，便于 TDD 和 shadow 观测：

- `total = clamp(base + perFile × files, minCalls, maxCalls)`；
- `floor = min(perFileFloor, floor(total × 0.25 / files))`；
- `reserve = floor × files`；
- `phase6Pool = ceil(total × phase6ReserveRatio)`；
- `sharedPool = max(0, total - reserve - phase6Pool)`；
- `perFileCap = min(capRequested, floor + max(1, ceil(sharedPool / files)))`；
- `attemptCap = total × attemptMultiplier`；
- 调用分类：shardFile / externalFile / shared / callChain；
- 每文件前 floor 次读取不占 sharedPool；超出 floor 才从 sharedPool 扣；
- Phase 6 只消耗 phase6Pool，不占 Phase 5 的保底与共享池；
- `externalFileCap` 单独限制每外部文件读取次数；
- `maxHopDepth` 限制调用链深度；
- 禁用工具直接拒绝；
- 拒绝只增加 attempts，不增加 executed；
- `off` 不判定；`shadow` 只记 denied、不拦截；`enforce` 真正拒绝；
- `snapshot()` 产出审计投影（含 unreadFiles、byFile、externalByFile、byHop、denied）。

## 实现

- 新增 `loop/tool-budget.ts`：`computeToolBudgetTotal` + `ToolBudget` 类。
- 预算状态与准入判定集中在 `denyReason`；执行回写在 `record`。
- `snapshot()` 输出稳定对象，调用方只在收尾读一次。

## 验收

- 公式在 fullShard / repo / lite profile 下符合预期；
- 4 文件 total 32 时 floor=2、reserve=8、phase6=7、shared=17、cap=6；
- floor 内不扣 shared，floor 后扣 shared；
- 文件 cap、外部文件 cap、sharedPool、phase6 池、hopDepth、disabled、attempts、total 均能拒绝；
- shadow 记 denied 但 allowed；enforce 拒绝且 executed 不变；
- snapshot 正确列出未读文件与请求分布。

## 证据

- `src/loop/tool-budget.test.ts`：17 个用例全部通过。
- `pnpm --filter @baize/review-pi typecheck` 通过。
