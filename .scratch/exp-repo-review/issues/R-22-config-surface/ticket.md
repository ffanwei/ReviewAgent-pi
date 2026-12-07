# R-22 · 大 diff / lite / 工具预算配置面

- Status: DONE
- Branch: `exp-repo-review`
- Created: 2026-12-07

## 需求

把大 diff 跳过、固定 5 文件分片、lite、探索计划、每文件工具预算的全部参数落到配置文件；
`config init` 生成默认值，`config show` 能读到生效值与来源。本任务只做配置面，不改变检视行为。

## 契约

新增 / 扩展 `limits` 子块：

- `mrSkip.maxFiles`（默认 50，`null` = 关闭）、`mrSkip.maxChangedLines`（默认 6000，`null` = 关闭）。
- `split.maxFilesPerShard`（默认 5）、`maxShardsWarn`（默认 12）、`shardEstimateMs`（默认 1,500,000）；
  `maxShards` 默认 12 → 30。
- `timeouts.mrHardMs`（默认 7,200,000）、`mrWrapUpMs`（默认 600,000）。
- `lite.mode`（`off|auto|on`，默认 `auto`）、`minFiles`（20）、`minChangedLines`（0）、`maxRounds`（固定 1）。
- `exploration.planMode`（`phase3|off`，默认 `phase3`）、`maxPlanItems`（6）、
  `litePlanMode`（`deterministic|oneshot|off`，默认 `deterministic`）。
- `toolBudget`：`perFileFloor`（2）、`perFileCap`（6）、`perFileCapFull`（10）、
  `phase6ReserveRatio`（0.2）、`externalFileCap`（2）、`maxHopDepth`（1|2，默认 1）、
  `mode`（enforce）、`modeFull`（shadow）、`modeRepo`（enforce）、`attemptMultiplier`（2）；
  `lite/repo/fullShard` profile（base/perFile/minCalls/maxCalls）与 `singlePass.maxCalls`（100）；
  `disabledTools`（默认 `review.search_rule` / `review.search_history`）。

校验：

- `maxFiles` / `maxChangedLines`：`null` 或 1–100000。
- `maxFilesPerShard`：1–1000；`maxShards` 1–64；`maxShardsWarn` 1–`maxShards`，超过报错。
- `shardEstimateMs` 1,000–3,600,000；`mrHardMs` / `mrWrapUpMs` 为正整数毫秒；
  `mrHardMs > mrWrapUpMs + shardEstimateMs`，否则配置报错。
- `phase6ReserveRatio` 0–0.5；`maxHopDepth` 1 或 2；模式只接受 `off|shadow|enforce`。
- toolBudget 各 profile 的四个字段为非负整数且 `minCalls ≤ maxCalls`；
  `disabledTools` 只接受已知 review 工具名。

## 实现

- `packages/review-pi/src/shared/config-limits.ts`：类型、默认值、键表、解析、跨字段校验。
- `packages/review-pi/src/shared/config.ts`：JSONC 模板新增配置块与注释。
- `PiAgent.example.jsonc`：与模板逐字节同源。
- `packages/review-pi/src/shared/config.test.ts`：默认值、可配、越界、未知键、模板同源。
- `packages/review-pi/src/cli/config.process.test.ts`：`config init` 生成新块、`config show` 可读。

## 验收

- `DEFAULT_LIMITS` 的新键与方案默认值一致；旧键不受影响。
- `config init` 生成的模板包含全部新键；`PiAgent.example.jsonc` 与模板逐字节相同。
- 非法枚举、越界、`maxShardsWarn > maxShards`、`mrHardMs <= mrWrapUpMs + shardEstimateMs` 均 fail fast。
- `config show` 无用户配置时读到默认值；有配置时来源标 `file`。
- 本任务不改检视行为；现有全包测试通过。

## 证据

- 配置类型 / 默认值 / 解析 / 校验：`packages/review-pi/src/shared/config-limits.ts`。
- 模板与示例：`packages/review-pi/src/shared/config.ts`、`PiAgent.example.jsonc`（逐字节同源测试通过）。
- 单测：`config.test.ts`（缺省、覆盖、非法枚举/越界/跨字段、模板同源）、`config.process.test.ts`（`config init` 生成新块、`config show` 读取）。
- 回归：`pnpm --filter @baize/review-pi test` → 137 files / 1542 passed / 1 skipped；`typecheck`、`build` 通过。
- 注意：`limits.split.concurrency` 缺省按方案改为 2；依赖串行顺序的旧测试显式写 `concurrency: 1`，行为断言不变。
