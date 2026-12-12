# B-02 · 分片并行检视时 `review-pi.log` 交错、缺时间戳与作用域

- Status: fixed
- Branch: `fix/0.7.4`
- Created: 2026-12-11
- Fixed: 2026-12-12
- Priority: P2
- Area: `cli/progress-render.ts`、`cli/run-log.ts`、`observability/log-scope.ts`、`run/pass-runner.ts`、`repo-spike/run.ts`
- 类型：日志可读性缺陷（不改检视行为 / stdout / MCP / 退出码）

## 现象

分片检视并发执行时（`limits.split.concurrency` 缺省 4），所有分片的进度、告警、错误都写进**同一个** `<task>/runs/review-pi.log`：

- 行按事件到达顺序交错，例如：

  ```text
  [s1/2] ▶ phase 1/6 Change Understanding (round 1)
  [s2/2] ▶ phase 1/6 Change Understanding (round 1)
  [s1/2]   req 1 0.0s · in 78 (cache 14,720, 99.5%) · out 567
  [s2/2]   req 1 0.0s · in 78 (cache 14,720, 99.5%) · out 567
  ```

- 每行只有 `[sN/M]` 前缀，**没有时间戳、级别、序号**，无法还原真实先后与因果；
- 不同分片的告警、降级、失败原因混在一起，定位一个失败分片要同时翻 `audit` / `run.json`；
- `[time] 审计明细` 把所有分片的 phase 压成一行（`S1P1 … S2P6 …`），长且难读；
- 日志固定文件名、每次运行截断，`--resume` / 多次 attempt 的历史被覆盖；
- 分片自己的 run 目录（`runs/shards/attempt-…/sNN/`）**没有独立的 `review-pi.log`**——`openRunLog` 只在 CLI 顶层调用一次（`cli/main.ts:188`）。

全仓模式同理：`repoScan.groupConcurrency` 缺省 5，组的输出也汇入顶层一个日志。

## 影响

- 生产排障：拿到日志也无法快速判断是哪个分片、哪个阶段、哪次尝试出的问题。
- 评测：只能靠 `run.json` / `audit` 重建过程，日志失去“第一现场”的价值。
- 与 B-01 的区别：B-01 是机器可读的统计 JSON；本项是人读日志的**可读性与可分离性**。

## 建议方案（按优先级）

1. **每行加统一前缀**：`<ISO 时间戳> <elapsed> <level> <scope> <event>`。
   - `scope` = `task` / `s1/4` / `group:g03` / `skill:<name>`；
   - progress 事件单独标 `progress`，归档/评测时可过滤；
   - 现有行文本保留为后缀，减少测试断言的破坏。
2. **分片/分组日志分离**：
   - 方案 A（推荐）：每个分片写 `<task>/runs/shards/<attempt>/sNN/review-pi.log`，顶层 `review-pi.log` 只保留调度、汇总、跨片错误；
   - 方案 B：单文件但按分片缓冲、成块 flush（实时性变差）；
   - 方案 C：保留单文件，另写 `events.ndjson`（与 B-01 共用结构化事件层）。
3. **结构化事件流**（可选，和 B-01 一起做）：`events.ndjson` 一行一事件，`ts/level/scope/code/fields`，日志由同一事件渲染成人读文本。
4. **历史保留**：`--resume` / 多次 attempt 按 `runId` 保留日志，顶层文件指“最近一次”或写索引。

## 验收标准

- [x] 分片并发运行（≥2 片）时，每条日志行都有时间戳、级别、分片/组作用域。
- [x] 能只拿一个分片的日志文件定位该分片的完整过程；顶层日志能看出调度与失败分片。
- [x] `--no-progress` 语义不变：事件行静默，收尾摘要保留。
- [x] 不改变 stdout、MCP、`run.json`、审计、退出码；`test:replay` 5/6（唯一失败为已知的 worktree 路径长度导致的 trace 归一化差异，非本次改动）。
- [x] 单测：并发事件写入时每行 scope 与内容一致；固定时钟下输出稳定。
- [x] 进程级测试：2 片分片 + 单组全仓的日志可分离。未单独造「失败分片」进程级用例；
  错误归属由结构性保证覆盖——片内错误行落该片文件，抛到顶层的失败行因在作用域外
  落顶层日志（run-log 单测覆盖两种落点）。
- [x] 日志体积不显著膨胀（拆分后每行只落一个文件；顶层日志反而变短）。

## 实现（2026-12-12）

1. `observability/log-scope.ts`（新增）：`runWithLogScope({ label, file })` 用
   AsyncLocalStorage 标记「当前异步链路属于哪一片 / 哪一组」；
   `setScopeLogOpener` 让运行日志在进入作用域时预建文件（空片也留日志头）。
2. `cli/run-log.ts`：文件侧每行加 `时间戳 + 相对耗时 + 级别 + 作用域`；
   作用域内的行只写该作用域自己的 `review-pi.log`，作用域外（调度 / 汇总 /
   跨片错误 / `[time]` `[usage]`）写顶层日志；作用域文件打不开时回落到顶层日志，
   内容不丢；句柄 LRU（上限 16），首次 truncate、后续 append。
3. `run/pass-runner.ts`：串行与并行路径都用 `withPassLogScope` 包住 `runPass`，
   分片日志落在 `runs/shards/attempt-…/sNN/review-pi.log`；单遍不设作用域。
4. `repo-spike/run.ts`：组检视包在 `group N` 作用域里，日志落在
   `<out>/runs/<group-slug>/review-pi.log`。

## 验证证据

- 单测：`run-log.test.ts` 7 条（作用域分流 / 并发不串线 / 打不开回退 / 空片留头）、
  `pass-runner.test.ts` 20 条（片级作用域标签、并行跨 await 不串线）。
- 进程级：`bin.process.test.ts`「分片检视」断言每个 `sNN` 目录有独立
  `review-pi.log`、只有本片行、顶层日志不含片内 phase 行；「repo-review MCP」
  断言组目录有 `# scope: group 1` 的日志头。
- 真实并行检视：任务 `b01-b02-shard-20261212-2`（2 片、`concurrency=2`、
  deepseek-v4.1-flash）exit 0；产物包
  `.scratch/fix-0.7.4/results/b01-b02-shard-20261212-2/`：
  - 顶层 `review-pi.log` 只有参数回显、分片提示、覆盖账本、done / `[time]` / `[usage]`；
  - `runs/shards/attempt-20261212_010413_544/s01/review-pi.log` 与 `s02/…` 各含
    `# scope: s1/2` / `s2/2` 与完整六阶段、工具、请求行；两文件互不包含对方片号。
- 全量门禁：`pnpm test` 143 files / 1649 passed / 1 skipped；`pnpm typecheck`、
  `pnpm build:dist` 通过。

## 实现建议

- `cli/progress-render.ts`：`writeLine` 统一加前缀；`shardPrefix` 从可变全局改为按事件渲染，避免未来并发写入串线。
- `cli/run-log.ts`：支持按 scope 打开多个文件句柄，或把事件分流到 per-shard 文件；保持“写失败不影响退出码”的旁路纪律。
- 分片执行处（`run/pass-runner.ts` / `run/review-run.ts`）把 shard/attempt 标识传给日志层。
- 全仓 `repo-spike/run.ts` 传 group 标识。
- 若做 `events.ndjson`，与 B-01 的 `review-stats.json` 共用同一事件/时钟源，避免两套口径。

## 回归门禁

```bash
pnpm test
pnpm typecheck
pnpm build:dist
pnpm test:replay   # 若实现触及提示词/工具/审计字节
```

## 风险 / 回滚

- 纯日志层改动，风险低；回滚 = 恢复单文件渲染。
- 若改 `progress-render` 的行格式，现有 grep 断言需要同步；保留原文本子串可降低影响。
- per-shard 文件数量 = 分片数 × attempt 数，需在 `clean` 命令与归档策略中确认保留规则。

## 关联

- B-01：机器可读的 `review-stats.json`；本项是人读日志，二者可共用事件层。
