# R-30 · lite 确定性计划与 coverage

- Status: DONE
- Branch: `exp-repo-review`
- Created: 2026-12-07

## 需求

lite 没有 Phase 3/4，需要在 Phase 5 开始前由 diff 生成确定性探索计划，并确认逐文件覆盖：

- 每个文件至少一条 hunk 计划（首 hunk 前后各 30 行）；
- 每个文件最多一条 1-hop 计划（空值 / 资源 / 配置 / 签名启发式）；
- 每片最多 `exploration.maxPlanItems` 条，先 hunk 后 1-hop；
- 计划作为 Phase 5 初始消息注入，不额外发请求；
- Phase 5 输出 `{candidates, explorationCoverage}`；缺失时同一会话补一次；
- `diffOnly=true` 时工具项标记 `diff-only`，coverage 只基于 diff；
- lite 下 `review.get_diff` 直接禁用；
- 审计 `explorationPlan`（source=lite-deterministic）与 `explorationCoverage`。

## 实现

- 新增 `run/lite-exploration-plan.ts`：diff → hunk / 1-hop 计划 + brief。
- `run/review-pass.ts`：lite 且 `litePlanMode != off` 时生成计划；Phase 5 注入；传给 loop。
- `loop/agent-review-loop.ts`：
  - lite 计划起始即存在，工具执行按计划计数；计划外只记 unplanned，不拒绝；
  - `review.get_diff` 在 lite 直接拒绝；
  - Phase 5 解析 coverage；缺失时补一次（不新增 PhaseRecord，请求数并入首轮）；
  - Phase 5 收口审计 `explorationPlan` / `explorationCoverage`。
- `contracts/run.ts` / `audit/audit-writer.ts`：`ExplorationCoverageAudit` 与计划 `startLine/endLine`。

## 验收

- 2 文件 diff → 计划 4 条（2 hunk + 2 1-hop）；maxItems=2 只保留 hunk；
- lite 首轮缺 coverage → 多一次请求，`retried=true`，PhaseRecord 仍只有 Phase 5/6；
- 首轮已给 coverage → 无补请求，`missingFiles=[]`；
- `review.get_diff` 返回禁用文案，`unplanned=1`；
- 21 文件 lite 5 片，每片 coverage 无缺失。

## 证据

- 新增 `run/lite-exploration-plan.test.ts`（3 用例）。
- `loop/agent-review-loop.test.ts` 两条 lite coverage / get_diff 用例。
- `run/review-run.test.ts`、`run/review-admission.test.ts` lite 用例更新。
- 全包 141 files / 1591 passed / 1 skipped；`typecheck` + `build` 通过。

## 说明

- `litePlanMode=oneshot` 暂以确定性计划落地（不额外发计划请求）；`off` 不生成计划。
- hunk 计划只覆盖每个文件的首个 hunk；1-hop 方向是启发式，失败时退化为文件级。
- diffOnly 时计划仍生成用于审计，但不注入 tool brief；工具项在收口时标 `diff-only`。
