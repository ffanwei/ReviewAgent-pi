# O-02 · stderr 前缀开关（命令输出带时间戳 / 级别 / 作用域）

- Status: proposed
- Branch: `fix/0.7.4`
- Created: 2026-12-12
- Priority: P2（生产只收命令返回日志时 P1）
- Area: `cli/run-log.ts`（stderr tee）、`cli/args*.ts`（开关解析）、`cli/help` / 示例
- 类型：日志可读性优化；默认关闭，不改检视行为

## 背景

生产直接采集 CLI 的 stdout/stderr 当日志。分片 / 全仓并发时 stderr 仍是
0.7.3 的形态：`[s1/2]` / `[s2/2]` 按到达顺序交错，行首没有时间、级别、序号，
只有 `req` 行带相对耗时；告警与进度混在一起。B-02 的时间戳 / 级别 / scope
目前只写在文件侧（`review-pi.log`），对「只收命令返回」的链路不可见。

## 目标

新增一个**默认关闭**的 stderr 前缀开关，开启后 stderr 的每条事件行与文件侧
同格式：

```text
2026-12-12T01:04:13.557Z +0.027s INFO [s1/2] ▶ phase 1/6 Change Understanding (round 1)
2026-12-12T01:04:15.651Z +2.121s INFO [s1/2]   req 1 2.0s · in 74 (cache 3,200, 97.7%) · out 128
2026-12-12T01:04:47.004Z +33.474s ERROR [task] review-pi: trace 留痕写入失败（…）
```

- `scope` = `[sN/M]` / `[group N]` / `[task]`（与文件侧一致）；
- `LEVEL` = `INFO` / `WARN` / `ERROR`（沿用文件侧关键词判定）；
- 关闭时 stderr 与 0.7.3 **逐字节一致**（现有测试与下游不受影响）；
- stdout、文件 `review-pi.log`、MCP、`run.json`、审计、退出码均不变；
- 文件侧已经带前缀，不能重复加（stderr 与文件各用独立缓冲，避免半行串写）。

## 开关形态（待定，建议二选一）

1. **CLI flag `--log-prefix`**（review / repo-review 共用）：显式、按次生效、不动配置 schema；
2. **配置项 `limits.logging.stderrPrefix`**：生产一次配置长期生效，但属于新配置面。

不建议默认开启或按非 TTY 自动开启：会改变现有 stderr 契约，影响大量测试与已接入的
日志解析方。

## 需要定清的细节

1. **TTY 状态行**：前缀只加事件行；TTY 的 `\r` 状态行保持原样（生产一般非 TTY）；
2. **半行缓冲**：stderr 也要按行缓冲，不能用文件侧的 `pending` 共享状态；
3. **参数回显 / 收尾行**：`✓ 完成`、`[time]`、`[usage]` 同样加前缀，保证一列时间可排序；
4. **与 `--no-progress` 组合**：照常，只对实际输出的行加前缀；
5. **日志采集方**：前缀让单份日志可按时间排序、按 `[sN/M]` 过滤；stdout 仍应单独存 JSON，不要合流。

## 验收

- [ ] 开关开启：stderr 每条事件行匹配 `^\d{4}-\d{2}-\d{2}T\S+ \+\d+\.\d{3}s (INFO|WARN|ERROR) \[(s\d+/\d+|group \d+|task)\] `；
- [ ] 分片并发时两片行都带各自 `[sN/M]`，不含对方片号；
- [ ] 开关关闭：stderr 与改动前逐字节一致（快照 / 进程级断言）；
- [ ] 半行写入（chunk 不含换行）不会丢前缀或串行；
- [ ] stdout / 文件日志 / MCP / 退出码不变；`pnpm test` / `typecheck` / `build` 通过；
- [ ] 帮助文案与示例配置（若走配置）同步。

## 范围说明

新增 CLI / 配置面，0.7.4 的「不做新配置面」仍适用：需按例外登记后进入 0.7.4，
否则顺延 0.7.5。实现本身只动日志层，风险低。
