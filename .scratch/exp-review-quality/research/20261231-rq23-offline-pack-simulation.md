# RQ-23 离线验证：VerificationPack 重排与预算调整（不重跑模型/judge）

## 目的

验证 RQ-23 两项改动在历史 AACR full139 网关三轮（`20261230-p-gateway-v41-full139-nofilter-r{1,2,3}`）历史上的效果：

1. `buildVerificationPack` 超限时优先候选锚定 hunk + 关键事实（不再从 diff 开头全局截断）；
2. 默认 `contextPackMaxChars` 32k → 64k 的截断率/包体量权衡。

## 历史基线（顶层任务审计）

三轮各 138 个成功任务（aggregate audit）：

| 轮次 | contextTruncated | budgetExhausted | 平均 toolBudget |
|---|---:|---:|---:|
| r1 | 25 | 92 | 12.7 |
| r2 | 21 | 84 | 12.8 |
| r3 | 26 | 84 | 12.8 |

## 包重建结果（634 个去重 VerificationPack）

脚本：`20261231-rq23-offline-pack-simulation.mjs`；结果：同名 `.json`。从历史 audit 的 Phase 6 请求提取旧 VerificationPack 的候选/摘要/Phase 4 事实，用任务 diff 原件重建新包（不重跑模型/judge）。

| 轮次 | 旧截断/包数 | 新 32k 截断 | 新 48k 截断 | 新 64k 截断 | 旧平均包字符 | 新 64k 平均包字符 |
|---|---:|---:|---:|---:|---:|---:|
| r1 | 27/210 | 26 | 3 | 0 | 19,254 | 21,252 |
| r2 | 24/212 | 25 | 6 | 0 | 19,974 | 21,818 |
| r3 | 31/212 | 28 | 3 | 0 | 19,475 | 21,291 |

- 仅改 hunk 优先级 + 64k 默认后，历史可重建包的 `contextTruncated` 从 82/634（12.9%）降到 **0/634**；平均包体增加约 1.8k 字符（mean 21.5k，远低于 64k 上限），极少数超长包才触发上限。
- 32k 下新排布只略降（82→79/634），说明主要收益来自 32k→64k；48k 仍有 12/634 截断；64k 清零。
- 局限：不重跑模型/judge，因此未测新包对 P/R/B、token、耗时的真实影响；历史 pack 只有候选文件 diff，重建使用任务 diff 原件。

## 代码改动

- `finding/selection.ts`
  - 超限路径：候选按 severity/confidence 排序，优先覆盖候选行的 hunk（无覆盖取最近）；单个超大 hunk 截取候选行附近窗口；Phase 4 事实保留在候选 hunk 之后；候选字段分两级压缩；fast path（未超限）输出保持原字节。
  - 新增 `computeVerificationToolBudget`：`toolBudgetPerCandidate` / `toolBudgetPerCandidateHighRisk` 正式生效（高风险：`riskClass=High`、高风险类别/规则前缀、P0–P1；deep 候选 2/3 次累计），与 shard clamp+sizeBonus、per-PR cap 取更小值。
  - 新增 `shouldWarnVerificationBudget`：剩余 ≤20% 且 ≤2 次时触发软收敛提示。
- `loop/agent-review-loop.ts`
  - Phase 6 使用新预算函数；预算进入软提示区间时通过 `agent.steer()` 注入收敛提示，硬耗尽仍默认 KEEP 并记 `budgetExhausted=true`。
- 默认配置/模板/ADR：`contextPackMaxChars` 32,000 → 64,000；ADR-0157 追加 2026-12-31 修订。

## 测试

- 新增：`buildVerificationPack` 两文件超限优先候选 hunk、超大单 hunk 窗口、`computeVerificationToolBudget`（单候选/高风险/上限）、`shouldWarnVerificationBudget`；Phase 6 低预算软提示集成测试。
- 全量：`159` 文件 `1857 passed | 1 skipped`；`pnpm typecheck`、`pnpm build:dist`、`pnpm test:replay` 6/6 PASS。
- 真实 8 PR 小样本（基准配置）已启动；结果待补（work 目录，gitignored）。
