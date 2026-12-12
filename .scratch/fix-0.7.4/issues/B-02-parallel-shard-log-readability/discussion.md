# B-02 讨论归档

> 只增不改历史结论；结论变化写新日期段。

## 2026-12-11 · 需求登记

- 背景：分片并发检视时所有分片的 stderr 汇入同一个 `review-pi.log`，行按事件到达顺序交错；只有 `[sN/M]` 前缀，没有时间戳 / 级别 / 序号；分片 run 目录没有独立日志。
- 结论：登记为 `B-02`，P2，`TODO`；先做“每行时间戳 + 级别 + scope”，再评估 per-shard 文件或 `events.ndjson`。
- 与 B-01 的关系：B-01 产出机器可读 `review-stats.json`；B-02 解决人读日志的可分离性，可共用事件层。
- 待确认：
  1. per-shard 独立 `review-pi.log` 还是单文件 + `events.ndjson`；
  2. 行格式改动是否保留现有文本子串（建议保留，减少测试与 grep 破坏）；
  3. `--resume` 历史日志保留策略。

## 2026-12-12 · 实现完成（分片 / 分组日志分离）

- 选型：方案 A（per-shard / per-group 独立 `review-pi.log`），不做 `events.ndjson`。
  理由：日志是给人看的，独立文件直接可读；结构化数据已由 B-01 `review-stats.json` 覆盖，
  再引一条事件流会多一套口径。
- 作用域实现：`observability/log-scope.ts` 用 AsyncLocalStorage 标记异步链路归属；
  `pass-runner` 在 `runPass` 外进入作用域，`repo-spike` 在 `runReviewOutcome` 外进入。
  选择包住执行本体而不是靠行内 `[sN/M]` 文本猜归属，原因是不少行（告警、降级、
  skill 内日志）没有片标签。
- 落点：作用域内只写自己的文件；顶层日志保留调度 / 汇总 / 跨片错误 / `[time]` / `[usage]`。
  作用域文件打不开时回落到顶层，保证内容不丢（单测覆盖）。
- 预建文件：进入作用域即写日志头（版本 + scope + 开始时间），空片也能证明「跑过」；
  全仓组在 `--no-progress` 下同样留头。
- 历史保留：每次 attempt 的分片目录自带日志，`--resume` 不会互相覆盖；
  顶层日志仍是「最近一次」的语义（未改为按 runId 索引，非本缺陷核心）。
- 真实并行验证：`b01-b02-shard-20261212-2`（2 片并发）通过；同时确认了
  **sharded trace 产物写入失败（ENOENT）** 是既有缺陷，已登记为 B-04，与本次改动无关。
