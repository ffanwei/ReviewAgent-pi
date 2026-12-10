# R-29 · full 结构化探索计划

- Status: DONE
- Branch: `exp-repo-review`
- Created: 2026-12-07

## 需求

把 Phase 3 的自由文本 `neededContext` 改成结构化计划，并让 Phase 4 严格只执行计划内查询：

- 条目字段：`file` / `symbol` / `direction` / `hop` / `reason` / `priority`；
- `direction`：`file|definition|references|callers|callees|search`；
- `priority`：`must|should`；最多 `exploration.maxPlanItems` 条；
- 非法计划 fail-open：Phase 4 不启用计划门，并在 PhaseRecord note 留痕；
- Phase 4 计划外调用拒绝，回包说明只执行计划；
- 工具预算拒绝计划内条目时，记录 skip 原因 `budget` / `disabled`；
- Phase 4 结束时固化 `explorationPlan`：planned / executed / unplanned / mustReserve / mustSkipped / denied.plan / items。

## 实现

- `loop/phases.ts`：MR Phase 3 / 4 指令改为结构化计划与计划门；compact Phase 3 同步。
- `loop/agent-review-loop.ts`：解析、校验、匹配、Phase 4 前拒绝、执行计数、Phase 4 收口。
- `contracts/run.ts` / `audit/audit-writer.ts`：`ExplorationPlanAudit` 与条目状态。
- `phaseLog` 在计划非法时写 note；`explorationPlan` 只在存在计划时出现（无计划零漂移）。

## 验收

- 计划内 `get_file` 执行并计 `executed`；计划外 `get_diff` 被拒，`denied.plan=1`、`unplanned=1`；
- Phase 4 没有调用计划条目 → `skipped` / `not-called`，must 条目计入 `mustSkipped`；
- 计划为空时不产生工具调用，compact 仍可跳过 Phase 4；
- 无结构化计划时 Phase 4 保持 fail-open，不误杀旧脚本 / repo 模式。

## 证据

- `loop/agent-review-loop.test.ts`：计划内/外混合调用 + 未调用两条用例。
- `loop/phases.test.ts`、`run/review-run.test.ts`、`run/review-run-artifacts.test.ts` 全部通过。
- 全包 140 files / 1586 passed / 1 skipped；`typecheck` + `build` 通过。

## 说明

- `mustReserve` 以审计计数 + Phase 4 指令的“must 优先”提示落地；没有额外硬拦截 should 调用。
- repo 模式仍用原 `SCAN_PHASE_INSTRUCTIONS`，结构化计划只作用于 MR full；repo 输出结构化计划时也会被解析但不强制（保持现有 repo 行为）。
