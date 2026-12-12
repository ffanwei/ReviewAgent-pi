# O-02 · stderr 前缀（非 TTY 默认开启）

- Status: fixed
- Branch: `fix/0.7.4`
- Created: 2026-12-12
- Fixed: 2026-12-12
- Priority: P2（生产只收命令返回日志时 P1）
- Area: `cli/run-log.ts`（stderr tee）
- 类型：日志可读性优化；TTY 行为不变，不改检视行为

## 背景

生产直接采集 CLI 的 stdout/stderr 当日志。分片 / 全仓并发时 stderr 仍是
0.7.3 的形态：`[s1/2]` / `[s2/2]` 按到达顺序交错，行首没有时间、级别、序号，
只有 `req` 行带相对耗时；告警与进度混在一起。B-02 的时间戳 / 级别 / scope
目前只写在文件侧（`review-pi.log`），对「只收命令返回」的链路不可见。

## 最终决定（2026-12-12，方案 B）

- **不设开关**：`process.stderr.isTTY !== true`（生产 / CI / Java 管道采集）
  默认给 stderr 每条事件行加前缀；TTY 保持原样。
- 格式与文件侧一致：`<ISO> +Xs LEVEL [scope] 原文`；
- `scope` = `[sN/M]` / `[group N]` / `[task]`（与文件侧一致；已有 tag 不重复加）；
- `LEVEL` = `INFO` / `WARN` / `ERROR`（沿用文件侧关键词判定）；
- TTY 的 `\r` 状态行原样放行；
- stdout、文件 `review-pi.log`、MCP、`run.json`、审计、退出码均不变。

## 验收

- [x] 非 TTY：stderr 每条事件行匹配 `^\d{4}-\d{2}-\d{2}T\S+ \+\d+\.\d{3}s (INFO|WARN|ERROR) \[...\] `；
- [x] 分片并发时两片行都带各自 `[sN/M]`，不含对方片号；
- [x] TTY / 显式关闭：stderr 与改动前逐字节一致；
- [x] 半行写入（chunk 不含换行）不会丢前缀或串行；
- [x] `\r` 状态行原样；write 回调仍被调用；
- [x] stdout / 文件日志 / MCP / 退出码不变；`pnpm test` / `typecheck` / `build:dist` 通过。

## 实现（2026-12-12）

- `cli/run-log.ts`：
  - `RunLogOptions.stderrPrefix?`（缺省 `process.stderr.isTTY !== true`）；
  - stderr 侧独立 `stderrPending` 缓冲，逐行前缀后写原流；文件侧缓冲不变；
  - TTY `\r` 状态行（不含换行）原样放行；
  - 保留 `write(text, encoding?, callback?)` 回调语义；
  - `close()` flush 半行与暂存回调。
- `cli/run-log.test.ts`：新增 6 条（默认开启 / 显式关闭 / 级别与 scope /
  多行与半行 / `\r` / 回调）；`cli/bin.process.test.ts` 的分片断言改为兼容前缀，
  并新增非 TTY 前缀断言。
- 证据：144 files / 1665 passed / 1 skipped；typecheck / build:dist 通过。

## 风险

- 非 TTY 是**有意的 stderr 契约变化**：按 `^review-pi:` / `^\[time\]` 行首解析的
  生产脚本需要改为包含匹配或先剥前缀；发布说明必须单列。

