# B-04 讨论归档

> 只增不改历史结论；结论变化写新日期段。

## 2026-12-12 · 登记

- 来源：B-02 分片日志真实并行验证（`b01-b02-shard-20261212-2`）时 stderr 再次出现
  `trace 留痕写入失败（ENOENT … runs\shards\…）`；更早的 `b01-b02-shard-20261212-1`
  也有同样一行，属于 0.7.3 既有缺陷，与 B-02 无关。
- 根因已定位：`ShardRecord.auditFile` 是**相对审计根**，`cli/main.ts` 却按
  `runDirPath(runsRoot)` 解析；`writeRunTrace` 读不到审计文件即中止。
- 优先级：P2。只缺 `runs/opencode-trace/` 留痕；检视结果与全部主产物正常，
  审计文件本身在 `audit/shards/…` 完整存在，可手工重建 trace。
- 结论：登记为 B-04，待 B-02 收尾后决定是否随 0.7.4 一起修（一行路径修正 +
  注释纠正 + 进程级断言）。

## 2026-12-12 · 修复完成

- 修复点：`auditFile` 按审计根解析（新增 `auditDirPath`），并修正误导性注释。
- 验证：真实分片 `b01-b02-shard-20261212-6` exit 0，`runs/opencode-trace/manifest.json`
  生成且 2 个 session；stderr 不再出现 trace 失败；进程测试与全量测试通过。
