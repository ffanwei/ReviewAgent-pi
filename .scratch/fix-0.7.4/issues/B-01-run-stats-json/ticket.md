# B-01 · 每次运行输出完整耗时与 token 统计 JSON（评测用）

- Status: claimed (DOING)
- Branch: `fix/0.7.4`
- Created: 2026-12-11
- Priority: P1
- Area: `observability` / `cli` / `repo-spike`
- 类型：**观测产物**（不改变检视行为、stdout、MCP、退出码）

## 需求

测评系统目前要从 `review-pi.log`、`run.json`、`audit` 多处拼耗时和 token，口径分散，且 CLI 的阶段耗时只存在内存（`StageClock` 不落盘）、任务级一次性用量没有独立产物。

要求：**每次运行结束后，在任务产物目录写一个专门的机器可读 JSON**，包含本次运行的完整耗时与用量统计，供评测系统直接读取。

覆盖：

- MR 单遍、MR 分片；
- 全仓 `repo-review`（任务级 + 每组）；
- 跳过路径（大 diff / 无可检视文件）；
- `--resume` 续跑（最终文件反映全部已完成组）。

## 产物位置与命名

建议：

```text
MR:   <tasks 根>/<taskId>/runs/review-stats.json
全仓: <out>/runs/review-stats.json
```

- 每次运行结束（含跳过 / 失败）都写；原子写（临时文件 + rename）。
- 写入失败是旁路：只打一行 stderr，不改退出码、不影响检视结果。
- 续跑时覆盖为**最终聚合**，但保留 `runs[]` 数组记录每次 attempt / 每个 shard / 每个 group。
- 不包含 apiKey、请求正文、文件内容；只含计数、耗时、模型名、token、成本。

## 建议 schema（v1）

```jsonc
{
  "schemaVersion": 1,
  "generatedAt": "2026-12-11T10:00:00.000Z",
  "taskId": "...",
  "command": "review" | "repo-review",
  "mode": "mr" | "repo",
  "status": "ok" | "partial" | "skipped" | "failed",
  "exitCode": 0,
  "version": "0.7.4",
  "model": { "review": "deepseek-v4.1-flash", "oneShot": ["..."] },

  "duration": {
    "totalMs": 12345,
    "stages": {
      "startupMs": 0, "auditMs": 0, "reportMs": 0, "tipsMs": 0,
      "summaryMs": 0, "settleMs": 0, "otherMs": 0
    },
    "phases": [{
      "shard": 1, "round": 1, "index": 5, "phase": "Deep Reasoning",
      "startedAt": "...", "endedAt": "...", "durationMs": 0,
      "shareOfAudit": 0.89
    }],
    "skills": [{
      "name": "general-code-review", "kind": "rule" | "flow", "round": 1,
      "status": "ok", "durationMs": 0,
      "requestCount": 0, "toolCallCount": 0, "candidateCount": 0,
      "shareOfTotal": 0.77
    }]
  },

  "requests": {
    "calls": 13,            // 逻辑调用（账本条目）
    "attempts": 14,         // HTTP attempts（含重试/重放）
    "missingUsageCalls": 0
  },

  "tokens": {
    "input": { "uncached": 34907, "cacheRead": 349696, "cacheWrite": 0, "total": 384603 },
    "output": 54415,
    "total": 439018,
    "cacheHitRate": 0.909
  },

  "usage": {
    "agent": { "calls": 12, "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 },
    "oneShot": { "calls": 1, "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 },
    "bySource": { "agent": {}, "skill": {}, "summary": {} },
    "byModel": { "deepseek-v4.1-flash": {} },
    "bySkill": [{ "name": "...", "kind": "rule", "calls": 0, "input": 0, "output": 0, "cacheRead": 0 }]
  },

  "tools": {
    "totalCalls": 7, "main": 4, "skill": 3, "skillBash": 5,
    "byName": { "get_file": 3, "search_code": 1 }
  },

  "findings": {
    "count": 12,
    "bySeverity": { "P0": 0, "P1": 2, "P2": 7, "P3": 3 },
    "byCategory": { "可靠性": 8, "安全": 3, "性能": 1 },
    "rejectedByStage": { "OUT_OF_SCOPE": 0, "EVIDENCE_UNGROUNDED": 0 }
  },

  "cost": {
    "currency": "USD",
    "total": 0.0211,
    "breakdown": { "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 },
    "pricingSource": "@earendil-works/pi-ai@0.85.1"
  },

  "runs": [{
    "runId": "...", "kind": "single" | "shard" | "group",
    "shard": 1, "group": "...", "status": "ok",
    "startedAt": "...", "finishedAt": "...", "durationMs": 0,
    "usage": {}, "requests": {}, "tools": {}, "findings": 0,
    "auditPath": "...", "recordPath": "..."
  }]
}
```

字段取舍：

- `tokens.total` = `input.total + output`；`cacheHitRate` = `cacheRead / (uncached + cacheRead + cacheWrite)`，与 CLI `[usage]` 同一公式。
- 百分比统一 0–1 小数；落盘 6 位，展示 4 位。
- `cost` 只做展示；权威 token 仍以账本为准。
- `findings.rejectedByStage` 直接取 `audit.rejectionCounts`。

## 数据来源

| 区块 | 来源 |
|---|---|
| 总量 / bySource / byModel | `ReviewRunResult.usageLedger`（`observability/usage-ledger.ts`） |
| 一次性调用 | 同一账本（one-shot 边界写账，`source` 区分用途） |
| 请求数 / attempts | `UsageAggregate.calls` / `.attempts` |
| 工具调用 | `record.baseline.toolCalls`、`audit.skillPassLog[].toolCallCount`、`skillBashCalls`、`audit.toolCallLog[].name` |
| 阶段耗时 | `cli/stage-clock.ts` 的 `StageClock` + `buildStageBreakdown`；分片用 `ReviewTimings.phaseSpans` |
| skill 耗时 | `StageClock.skillSpans`；或 `skill` 进度事件的 `durationMs` |
| skill 请求 / 候选 | `audit.skillPassLog[]` |
| 全仓组耗时 / 用量 | `job.json` 的 `group.startedAt/finishedAt/usage/usageLedger`、`repo-review-result.json` |
| 成本 | 现有 `calculateCost`（`cli/main.ts` / `cli/delivery.ts` 两处调用需收敛） |

## 已知缺口（需要实现时补齐）

1. **per-skill token 目前不可直接取**：`UsageEntry` 只有 `source: "skill"`，没有 skill 名；`RuleSkillPassRecord` 只有 request/tool/candidate 计数。建议：
   - 给 `UsageEntry` 加可选 `label`（skill 名 + lane），只用于内存聚合，不进审计；或
   - 给 skill 会话单独 `UsageScope`，scope id 带 skill 名。
   两种都不改审计 / run.json 字节。
2. **MR 单遍的阶段耗时只在 CLI 内存**（`StageClock` 不落盘）；本任务把它投影到 stats，不改 `run.json` / 审计。
3. **全仓任务级阶段耗时**当前没有统一账本；至少先落每组墙钟 + 组内 usage，阶段耗时可按组可选。
4. **成本计算有两处**（`cli/main.ts:815`、`cli/delivery.ts:703`）；本任务收敛成一个 `costOf()`，stats 与 CLI 行同源。

## 实现建议

- 新增 `packages/review-pi/src/observability/run-stats.ts`：纯函数 builder，输入账本 / 时间事实 / 审计计数 / 探针，输出 schema 对象；便于单测。
- 新增写入器：原子写 `review-stats.json`，失败只 stderr 一行。
- `cli/main.ts` 在现有 `[time]` / `[usage]` 打印点之后调用 builder（此时 `stageClock`、`usageLedger`、`delivery.timings` 都已就绪）。
- `repo-spike/run.ts` 在写 `repo-review-result.json` 之后写 stats；`runs[]` 覆盖每组。
- 跳过路径：写 `status:"skipped"` + `skipReason`，零用量，不写 `runs[]` 或写一条 skipped。
- 不改 stdout / MCP / `run.json` / 审计的既有键与字节；只新增文件。

## 验收标准

- [ ] MR 单遍、MR 分片、全仓、跳过、`--resume` 五种路径都生成 `review-stats.json`。
- [ ] 字段完整：总耗时、阶段耗时、阶段占比、phase 明细、skill 耗时 / 请求 / token、输入 / 输出 / 缓存命中 / 缓存命中率、请求数 / attempts、工具调用数、findings 计数、成本。
- [ ] 对账：`usage.calls` / `tokens.*` / `requests.attempts` 与 `usageLedger` 聚合一致；`findings.count` 与 `run.json` / `repo-review-result.json` 一致。
- [ ] 原子写；磁盘写失败不影响退出码与检视结果。
- [ ] 不改变 stdout、MCP、`run.json`、审计、replay 字节；`test:replay` 6/6。
- [ ] 进程级测试：至少一个 MR 真跑、一个分片、一个全仓 stub、一个跳过、一个 resume。
- [ ] 单测：builder 的百分比 / 缓存命中率 / 缺失 usage 计数 / 分片聚合。

## 实现进展（2026-12-12）

### 失败路径也写统计

- `cli/main.ts` 在进入 run 前预建 `UsageLedger` 并传给 `runReviewOutcome`；
  异常时已发生的用量仍在账本里；
- 大 try 增加 `catch` 标记 `statsFailure` 后原样抛出；`finally` 里若
  `stageClock.runStartedAt` 已设置，则写 `status:"failed"`、`exitCode:1` 的快照
  （有 `statsReviewed` 时带 record / findings，没有则只有时间与已发生用量）；
- 早于检视开始的参数 / 输入错误不写统计（避免把 CLI 用法错误当成一次运行）。

### 分片 `runs[]` 修正

- `UsageEntry.shard` 现在对 Agent 主会话与 Skill 会话都写入（只进内存聚合，
  不进审计 / `run.json`）；`UsageFilter` 增加 `shard` 过滤；
- `shardRunEntry` 用 `ledger.aggregate({ shard })` 得到该片 `calls / attempts`，
  写入 `runs[].usage.calls` 与 `runs[].requests`；
- `runs[].recordPath` 改为 `"run.json"`（分片记录在顶层 run.json 的 `shards[]`，
  不存在 `shards/…/sNN/run.json`）；
- `runs[].auditPath` 改为 `../audit/shards/…/<runId>.json`，与单遍一样相对 runs 目录。

### 验证证据

- 单测：新增 `observability/run-stats.test.ts` 2 条（failed 快照、分片 runs 账本聚合）；
- 分片实跑：任务 `b01-b02-shard-20261212-3`（2 片、concurrency=2、真实网关）
  exit 0；`runs[]` 两片 calls 8 / 9（合计 17 = `requests.calls`），`requests` 完整，
  `recordPath = run.json`，`auditPath = ../audit/shards/attempt-…/sNN/…json`；
  结果包 `.scratch/fix-0.7.4/results/b01-b02-shard-20261212-3/`；
- 失败实跑：任务 `b01-fail-20261212-1`（无效 key → 401）exit 1，
  `review-stats.json` 落盘 `status:"failed"`、`exitCode:1`、耗时 845ms、
  `runs[0].status:"failed"`；结果包 `.scratch/fix-0.7.4/results/b01-fail-20261212-1/`；
- 全量门禁：`pnpm test` 144 files / 1651 passed / 1 skipped；`pnpm typecheck`、
  `pnpm build:dist` 通过。

### 全仓字段补齐

- `repo-spike/run.ts` 在组执行成功后从 `ReviewRunResult.record` 收集组级工具 /
  拒绝计数（只存内存 Map，不进 `repo-review-result.json` / `job.json`）；
  resume 跳过的 done 组从组 `run.json` 补回；
- `buildRepoRunStats` 新增：
  - `tools.main / skill / skillBash / byName`（跨组合计）；
  - `findings.rejectedByStage`（跨组求和，缺失阶段补 0）；
  - `usage.agent` / `usage.oneShot` 按 `usageLedger.bySource` 的来源切分，
    不再把全量用量塞进 Agent 桶；
  - `runs[]` 每组的 `requests`（来自 job 的 usageLedger）与 `tools`，
    `usage.calls` 也补上；
- 结果：`tools` / `rejectedByStage` / `oneShot` 不再是空值或 0。

验证：

- 单测新增全仓 1 条：工具 / 拒绝跨组聚合、Agent 与一次性切分、组 `requests` / `tools`；
- 真实全仓跑：`repo-real-20261212-1`（multilang / service/cmd/main.go，真实网关）
  exit 0；`tools` 6 次（get_file 2 / find_references 2 / search_code 2）、
  `runs[0].requests.calls = 10`、`agent.input = 50,214`；
  结果包 `.scratch/fix-0.7.4/results/b01-repo-real-20261212-1/`；
- 全量门禁：144 files / 1652 passed / 1 skipped。

### 全仓阶段 / Skill / bySkill 与分片 tools.byName

- `ReviewPassResult` / `ReviewRunResult` 新增 `toolNameCounts`（只进返回值，
  不进审计 / `run.json`）：按「实际执行」计数，排除预算 / 计划 / 检索跳过；
  分片聚合用 `shardToolNames` 逐片汇总，顶层 `tools.byName` 与 `tools.main` 对账；
- 全仓组执行时通过 `onProgress` 收集 Skill 起止与计数，用
  `ReviewRunResult.timings.phaseSpans` 收集六阶段；`RepoGroupStats` 增加
  `phases / skills / bySkill`；
- `buildRepoRunStats` 输出 `duration.phases[]`（带 `group`）、`duration.skills[]`
  （带 `group` / 计数 / `shareOfTotal`）与 `usage.bySkill`（按 skill 名 + 车道合并）；
- resume 跳过的 done 组从组 `run.json` 补工具 / 拒绝计数；`phases / skills / bySkill`
  无法还原（run.json 不含耗时），这三项对 resume 组缺席。

验证：

- 分片实跑 `b01-b02-shard-20261212-5`：`tools.totalCalls = 8`，
  `byName` 求和 = 8（get_file 3 / get_symbol 2 / find_references 2 / get_call_chain 1）；
- 带规则 Skill 的全仓实跑 `repo-skill-20261212-1`：
  `duration.skills[0]` = general-code-review / round 1 / 5,225ms / 3 req / 2 tools /
  candidateCount 0 / share 26.9%；`usage.bySkill[0]` = calls 1、input 28,541、output 437；
  `tools` main 3 + skill 2，`skillBash` 1；
- resume 实跑：同一 out 目录 `--resume`，done 组保留 requests 10 / tools 6 /
  byName，phases/skills 为 0（已知限制）；
- 单测 4 条（含全仓阶段 / Skill / bySkill、分片 byName）；全量 144 files /
  1653 passed / 1 skipped；typecheck、build 通过。

### 仍未完成

- `test:replay` 6/6：当前 5/6，唯一失败是 `rule-skill-single-finding` 在
  worktree 路径长度 160 时选 preferred 缓存目录，而 trace 记录的是
  `os.tmpdir()` 回退路径；同一提交在更长路径的干净 worktree 为 6/6，
  与 B-01 改动无关（B-01 不碰提示词 / 工具 / 审计字节）。
- 仓库没有任何流程需要改动字节，因此 replay 只作为发布前环境项复跑。

## 回归门禁

```bash
pnpm test
pnpm typecheck
pnpm build:dist
pnpm test:replay   # 若实现触及提示词/工具/审计字节
```

## 风险 / 回滚

- 纯新增产物，风险低；回滚 = 删除写入器调用与文件。
- 若 per-skill token 需要改 `UsageEntry`，只加可选字段，不改序列化；确认审计键序测试全绿。
- 文件体积：单任务预计 < 100 KB；全仓每组一条 `runs[]`，500 组约几百 KB，可接受；必要时按组截断。
