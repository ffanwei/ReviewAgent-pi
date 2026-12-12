# B-01 讨论归档

> 只增不改历史结论；结论变化写新日期段。

## 2026-12-11 · 需求登记

- 背景：测评系统需要稳定读取每次运行的耗时与 token；现状分散在 `review-pi.log`、`run.json`、`audit`，任务级一次性用量没有独立产物，CLI 阶段耗时只在内存。
- 需求：每次跑完输出一个专门 JSON，尽可能详细：输入 / 输出 / 缓存命中 / 占比 / 请求数 / 工具调用数 / 总耗时 / 阶段耗时 / skill 耗时 / skill token。
- 结论：登记为 `B-01`，P1，`TODO`；先按 ticket 的 schema v1 实现，文件路径 `runs/review-stats.json`，只新增产物，不改检视行为。
- 待确认：
  1. 全仓是否要按组输出 `runs[]` 全量（500 组体积）还是只输出聚合 + 失败组。
  2. per-skill token 用 `UsageEntry.label` 还是单独 `UsageScope`；前者改动小。
  3. `review-stats.json` 与既有 `run.json` / `audit` 是否需要字段级对账测试（建议要）。

## 2026-12-12 · 失败路径与分片 runs[] 完成

- 失败路径：main 预建账本并传入 `runReviewOutcome`，异常时 `finally` 仍写
  `status:"failed"` / `exitCode:1` 的统计；检视开始前的用法错误不写。
- 分片 runs[]：`UsageEntry.shard` 对 Agent / Skill 都写入（只进内存），
  `UsageFilter` 支持按 shard 过滤；`shardRunEntry` 取到 calls / attempts；
  `recordPath` 修正为顶层 `run.json`，`auditPath` 改为相对 runs 的 `../audit/...`。
- 证据：`run-stats.test.ts` 2 条；实跑 `b01-b02-shard-20261212-3`（两片 calls 8/9，
  合计 17 与任务级一致）与 `b01-fail-20261212-1`（401，failed 快照落盘）。
- 全量门禁 144 files / 1651 passed / 1 skipped。
- 剩余：全仓字段、分片 `tools.byName`、跳过 / resume 进程用例、replay 6/6。

## 2026-12-12 · 全仓字段补齐

- run.ts 从每组 `ReviewRunResult.record` 收集工具 / 拒绝计数（内存 Map，不入结果文件）；
  resume done 组从组 `run.json` 补回。
- `buildRepoRunStats`：`tools.*` / `byName`、`findings.rejectedByStage`、
  `usage.agent` 与 `usage.oneShot` 按 `bySource` 切分、组 `requests` / `tools` / `usage.calls`。
- 证据：`run-stats.test.ts` 全仓 1 条；真实全仓 `repo-real-20261212-1` 的 tools=6、
  组 requests=10；全量 144 files / 1652 passed / 1 skipped。
- 剩余：全仓 phases/skills（可选）、`bySkill`、分片 `tools.byName`、跳过 / resume 进程用例、replay 6/6。

## 2026-12-12 · 收尾：全仓阶段 / Skill / bySkill 与分片 byName

- `ReviewPassResult` / `ReviewRunResult` 增加 `toolNameCounts`（只进返回值），
  以「实际执行」为准；分片通过 `shardToolNames` 汇总，`tools.byName` 与 `tools.main` 对账。
- 全仓组用 `onProgress` 收集 Skill 耗时、`timings.phaseSpans` 收集六阶段；
  `RepoGroupStats` 扩展 phases / skills / bySkill；resume 组无耗时数据，三项缺席。
- 证据：分片 `b01-b02-shard-20261212-5`（total 8 = byName 8）、带 Skill 全仓
  `repo-skill-20261212-1`（skill 5.2s / 3 req / bySkill 1 call）、resume 实跑；
  单测 4 条；全量 144 files / 1653 passed / 1 skipped。
- 结论：B-01 功能项完成，标记 DONE。唯一未闭环的是 `test:replay` 6/6——
  worktree 路径长度导致的 trace 缓存路径差异，与本次改动无关，列为发布前环境项。
