# B-04 · 分片运行 trace 留痕必然写入失败（audit 路径按 runs 根解析）

- Status: fixed
- Branch: `fix/0.7.4`
- Created: 2026-12-12
- Fixed: 2026-12-12
- Priority: P2
- Area: `cli/main.ts`（trace 产物组装）、`run/run-record.ts`（`ShardRecord.auditFile` 注释口径）
- 类型：产物路径错误（trace 导出缺失；不影响检视结果 / stdout / MCP / 退出码）

## 现象

分片检视（任意片数）结束时 stderr 必现一行：

```text
review-pi: trace 留痕写入失败（ENOENT: no such file or directory, open
'...\tasks\<taskId>\runs\shards\attempt-<…>\s01\202612...'），不影响检视结果
```

产物 `<tasks 根>/<taskId>/runs/opencode-trace/` 不生成；单片运行正常生成。

## 最小复现

```bash
review-pi review --repo <repo> --mr-diff <two-file.diff> \
  --config <split.maxFilesPerShard=1> --taskId t1
```

- 观察 1：stderr 出现 `trace 留痕写入失败（ENOENT … runs\shards\…）`；
- 观察 2：`<task>/audit/shards/attempt-…/sNN/<runId>.json` **存在**，
  `<task>/runs/shards/attempt-…/sNN/<runId>.json` **不存在**；
- 观察 3：`<task>/runs/opencode-trace/` 缺席。

已在实际运行 `b01-b02-shard-20261212-2` 与更早的 `b01-b02-shard-20261212-1` 复现，必现。

## 期望 / 实际

| | 期望 | 实际 |
|---|---|---|
| trace 产物 | `<task>/runs/opencode-trace/` 含各片 session / manifest | 目录不生成 |
| 审计来源 | 读 `<task>/audit/shards/attempt-…/sNN/<runId>.json` | 读 `<task>/runs/shards/…/<runId>.json` → ENOENT |
| 退出码 / 检视结果 | 不变 | 不变（旁路，只留一行警告） |

## 归因

`cli/main.ts:583-586`：

```ts
record.shards.map((shard) => ({
  transcriptPath: resolve(runDirPath(runsRoot), shard.transcriptFile),
  auditPath: resolve(runDirPath(runsRoot), shard.auditFile),   // ← 错
}))
```

`ShardRecord.auditFile` 由 `run/review-run.ts:1400` 写成
`relativePosix(context.auditRoot, pass.auditPath)`，即**相对审计根**
（`shards/attempt-…/sNN/<runId>.json`），不是相对 runs 根。`run-record.ts:120-121`
的注释（“`<runsRoot>` 相对 POSIX 路径”）同样写错，误导了调用方。

`writeRunTrace` 读第一个 artifact 的审计即抛错，整个 bundle 中止；
所以分片运行从未产出过 trace。

## 修复方向

- `auditPath` 改为按审计根解析：`resolve(runsRoot, "audit", shard.auditFile)`
  （审计根 = `path.join(input.runsRoot, "audit")`，见 `pass-runner.ts:151`；
  目前没有公共 `auditDirPath` 帮助函数，可顺手补一个与 `runDirPath` 对称）；
- 修正 `ShardRecord.auditFile` 注释为“相对审计根”；
- 加进程级断言：分片运行后 `runs/opencode-trace/manifest.json` 存在，且 stderr
  不再出现 `trace 留痕写入失败`。

## 影响面

- 仅 `runs/opencode-trace/`（ADR-0074 留痕 / 导出消费方）；检视结果、审计、
  `run.json`、MCP、stdout、退出码均不受影响。
- 单片运行不受影响（走 `record.baseline.auditPath`）。

## 关联

- B-02：分片日志分离验证时再次确认该缺陷；两者互不依赖。

## 修复（2026-12-12）

- `run/run-record.ts` 新增 `auditDirPath(runsRoot)`（`<runsRoot>/audit`），与 `runDirPath` 对称；
- `cli/main.ts` 组装 trace artifacts 时改为 `resolve(auditDirPath(runsRoot), shard.auditFile)`；
- `run/pass-runner.ts` 的 `auditRoot` 改用同一 helper；
- 修正 `ShardRecord.auditFile` 注释：相对**审计根**，不是 runs 根；
- 分片进程测试新增断言：`runs/opencode-trace/manifest.json` 存在、sessions 数 = 片数、
  stderr 不含 `trace 留痕写入失败`。

## 验证

- 真实分片 `b01-b02-shard-20261212-6`：exit 0，stderr `trace 留痕写入失败` 计数 0，
  `runs/opencode-trace/manifest.json` 生成，`sessions` 2 条（s01/s02）；
- 进程测试「分片检视」通过；全量 `pnpm test` 144 files / 1653 passed / 1 skipped；
  typecheck / build 通过。
