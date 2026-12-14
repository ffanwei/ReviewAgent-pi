# O-01 讨论归档

## 2026-12-14 · 现状分析：MR 检视与 Repo 检视产物目录不一致

### 实测目录

MR 单遍（契约基线）：

```text
<task>/
├── runs/
│   ├── run.json
│   ├── reviews_all.json
│   ├── reviews_tips_zh.json
│   ├── session-<runId>.json
│   ├── request-timeline.jsonl
│   ├── review-pi.log
│   ├── review-stats.json
│   ├── mcp.json
│   └── opencode-trace/
├── audit/
│   └── <runId>.json
└── cwd：review-result.json、.review-pi-session.json
```

MR 分片（真实运行 `b01-b02-shard-20261212-2`）：

```text
<task>/
├── runs/
│   ├── run.json                  # 聚合记录，shards[] 索引
│   ├── reviews_all.json          # 合并后
│   ├── reviews_tips_zh.json
│   ├── review-pi.log
│   ├── review-stats.json
│   ├── mcp.json
│   ├── opencode-trace/
│   └── shards/attempt-<entryTs>/sNN/
│       ├── session-<runId>.json
│       ├── opencode/session-<runId>.json
│       ├── reviews_all.json
│       ├── request-timeline.jsonl
│       └── review-pi.log
└── audit/
    ├── <aggregateRunId>.json
    └── shards/attempt-<entryTs>/sNN/<runId>.json
```

Repo 分组（真实运行 `.tmp-b01/repo-real-2`）：

```text
<task>/
├── job.json
├── repo-review-result.json
├── repo-spike-result.json
├── runs/
│   ├── review-pi.log
│   ├── review-stats.json
│   └── g001-service-cmd/
│       ├── review-pi.log
│       ├── audit/
│       │   └── 20261212_021356_274.json
│       └── runs/
│           ├── run.json
│           ├── reviews_all.json
│           ├── session-20261212_021356_274.json
│           ├── opencode/session-20261212_021356_274.json
│           └── request-timeline.jsonl
```

### 差异清单

| 维度 | MR 分片 | Repo 分组 |
|---|---|---|
| 单元目录 | `runs/shards/attempt-<ts>/sNN` | `runs/<slug>/` |
| 单元内层 | 无 | 多一层 `runs/` |
| 单元审计 | `audit/shards/attempt-<ts>/sNN/<runId>.json` | `runs/<slug>/audit/<runId>.json` |
| 单元日志 | 单元目录内 | 单元根（`runs/` 外侧） |
| 单元 record | 无（顶层 `run.json.shards[]`） | 每组 `runs/<slug>/runs/run.json` |
| 任务级 record | `runs/run.json` | `job.json`（另一套 schema） |
| 任务级审计 | `audit/<aggRunId>.json` | 无 |
| 聚合结果 | `runs/reviews_all.json` + cwd `review-result.json` | `<task>/repo-review-result.json` |
| tips | 顶层 `reviews_tips_zh.json` | 不产（仅 MCP 逐文件） |
| trace | 顶层 `runs/opencode-trace/` | 不产 |
| 命名 | `s01` + `attempt-<entryTs>` | `g001-<slug>` |
| 重试 | 无 | `groupAttempts` 覆盖式重试 |
| stats 基准 | `<task>/runs` | `<task>` |
| `--out` | 已移除（ADR-0033） | 仍支持 |
| cwd 副本 | `review-result.json` + session 索引 | 无 |

### 代码落点

- `pass-runner.ts:759-789`：MR 分片 `runDir` / `auditDir` 派生；`attemptName` / `shardDirName` 在 `:793-800`。
- `run-record.ts:232-239`：`runDirPath` / `auditDirPath`。
- `repo-spike/run.ts:471-477`：`runsRoot = <out>/runs/<slug>`，随后 `runReviewOutcome` 再展开 `runs/` 与 `audit/`。
- `repo-spike/job.ts:272,296`：组 `run.json` / `reviews_all.json` 的路径。
- `repo-spike/run.ts:494-501`：重试循环复用同一 `runsRoot`。
- `run-stats.ts:683-708`（MR 片）vs `:413-418`（Repo 组）：相对路径基准不同。
- `export/session-export.ts:185-199`：export 只读 `<task>/runs/run.json` → Repo 任务无此文件，export 必失败。
- `cli/delivery.ts:885`：`opencode-trace/` 只在 MR 交付缝写。

### 文档漂移

- `docs/design/全仓扫描-方案与契约.md:386-393`：写组内 `runs/audit/`、`runs/reviews_tips_zh.json`；实际是组根 `audit/`，且无 tips。
- `docs/检视全链路方案.html:2623-2631`：同一漂移。
- `skills/review-pi/references/output-contract.md:140-142`：只定义 MR 分片，未定义 Repo 组布局。
- `docs/adr/0039-sharded-review-for-large-mrs.md:360`：`shards/attempt-*` 与 `audit/shards/attempt-*` 会累积、不自动清理。

### 结论

不一致的根因不是「路径写法」，而是缺少一个跨模式的**单元布局单点**：MR 把片当「run 内的子目录」，Repo 把组当「嵌套的完整 run」。目标方案必须先定义这个单点，再让两种模式共用。

## 2026-12-14 · 决策：推荐方案 B1（任务级双树 + `groups/` 容器）

详见 [spec.md](../../spec.md)。要点：

- 保留 MR 现状：`runs/shards/attempt-<entryTs>/sNN/` + `audit/shards/...`。
- Repo 组搬到 `runs/groups/gNNN-<slug>/attempt-<NN>/`，审计搬到 `audit/groups/gNNN-<slug>/attempt-<NN>/`。
- Repo 新增任务级 `runs/run.json`（`groups[]` 索引）与 `audit/<aggRunId>.json`，修复 export。
- 重试改为显式 `attempt-<NN>`，不再覆盖。
- `review-stats.json` 相对路径统一相对 `<task>`。
- 旧 Repo 布局保留一个 minor 的只读兼容；不做自动迁移。

未选方案 B2（所有单元统一 `units/` 命名、MR 片也加 `run.json`、`attempt` 改名 `run`）：语义更彻底，但破坏 MR 既有路径且改动面过大，留作下个大版本再评估。

## 2026-12-14 · 产物语义讨论：`repo-review-result.json`、`reviews_all.json`、`reviews_submit.json`

问题：Repo 的 `repo-review-result.json` 是否应放进 `runs/` 并改名 `reviews_all.json`？是否需要新增 `reviews_submit.json` 保存最终上报意见？MR 的 `reviews_tips_zh.json` 是否也应叫 `reviews_submit.json`？

### 先把现有产物按「语义」拆开

| 产物 | 作用域 | 是什么 | 经过哪些过滤 | 何时写 |
|---|---|---|---|---|
| `reviews_all.json`（MR） | task/run | **全部** findings 的封装（`{generatedAt, runId, source, caseId, rep, model, findings}`） | 无（含被呈现层抑制的条目）；仅附加 skill 归属 | 成功收尾时恒产 |
| `reviews_all.json`（MR 片） | shard | 本片原始 findings | 无 | 每片 |
| `reviews_tips_zh.json`（MR） | task/run | **本地**全量合格中文 tips，按文件分组 | genericReview 抑制、置信度/严重级、统一 tips 覆盖；**不含上报成功与否** | 有 tips 时 |
| `mcp.json` | task/run | MCP 业务 tool 原始调用日志（四工具） | 无 | 仅 MCP 开启且确有调用 |
| `repo-review-result.json` | task/run | **聚合结果**：inventory / groups / findings / coverage / usage / errors | findings 已合并去重；无上报过滤 | 完成时恒产 |
| `reviews_all.json`（Repo 组） | group | 本组 findings | 组内合并去重 | 每组 |
| 缺失 | task/run | Repo 任务级合并 findings 封装 | — | — |
| 缺失 | task/run | **实际上报载荷 + 每条/每文件结果** | 全部上报过滤 | — |

关键事实（代码已核对）：

- MR 的 `reviews_tips_zh.json` **不是**上报集合：它是本地全量投影，平台可能只收到子集（ADR-0106 的 `unreportedTips` 就是这个差集）；真正“平台收到了什么”目前只在 `mcp.json` 的 `mrReviewResult.input` / `output.ok` 里。
- MR 上报过滤链 = 片归属过滤 → 置信度阈值 → 严重级阈值（`shard-report.ts:101-112`）→ filePath 规范化 → 源码行可读 → 整文件上报成功（`shard-report.ts:195-203`）。
- Repo 上报过滤链 = genericReview 抑制（`presentationFindings`）→ filePath 规范化 → 源码行可读 → 整文件上报成功；**没有置信度/严重级过滤**（`full-repo-report.ts:32-39` 直接 `buildShardReport`）。
- `mcp.json` 是旁路日志：只有 MCP 业务 tool 开启才写；形状是 tool-call 日志（含 startTask / endTask / 总结等），不是稳定的“上报意见”契约（`mcp-call-log.ts:6-18`）。

### 问题 1：`repo-review-result.json` → `runs/reviews_all.json` 合适吗？

**不建议直接改。** 两者不是同一类东西：

- `reviews_all.json` 的语义是“全部 findings 的封装”；`repo-review-result.json` 还带 inventory、groups、coverage、errors、historyTips，是“一次全仓运行的聚合结果”。同名会变成“同名不同 schema”，比两个名字更难消费。
- Repo 已经有组级 `reviews_all.json`；再加一个任务级同名文件会出现“all 到底是 all of what”的歧义。
- `<out>/repo-review-result.json` 是已文档化的对外路径（设计文档 6.1、`formatResultSummary`、测试断言、可能的评测脚本），改名/搬家是破坏性契约变更。

可以接受的两个替代：

1. **保留名字与位置**（推荐）：`repo-review-result.json` 继续作为对外聚合结果；如果确实需要 MR 形状的“全部 findings”封装，另加 `runs/reviews_all.json`，并把它定义为 findings 的唯一真源，聚合结果里不再重复存 findings（或接受短期重复）。
2. **只搬家不改名**：`runs/repo-review-result.json`，任务根保留一份兼容副本一个 minor；这是“产物都进 runs/”的折中，但对外路径仍要迁移。

### 问题 2：需要 `reviews_submit.json` 吗？

**有真实缺口，建议新增，但要定义清楚它和 `reviews_tips_zh.json` / `mcp.json` 的分工。**

它回答的问题是：“这次运行最终交给平台（或如果没有 MCP，本应交给平台）的逐文件载荷是什么，每条是否成功？”

建议形状（草图）：

```jsonc
{
  "schemaVersion": 1,
  "generatedAt": "…",
  "mode": "mr" | "repo",
  "taskId": "…",
  "runId": "…",
  "transport": { "kind": "mcp", "enabled": true } | { "kind": "none" },
  "submitted": true,                    // 至少有一次成功上报
  "filters": {
    "confidenceMin": 0.6,
    "severityMin": "P2",
    "genericReview": true,
    "shardScope": true
  },
  "files": [
    {
      "filePath": "src/a.ts",
      "batch": 1,                       // Repo 组号；MR 为片号
      "reviewTips": [ /* 与报文同形的 8 字段 tip */ ],
      "ok": true,
      "reason": null
    }
  ],
  "summary": { "files": 3, "tips": 5, "filesFailed": 0 },
  "excluded": [                          // 可选（Phase 2）：为什么没上报
    { "findingId": "F003", "reason": "below-confidence" },
    { "findingId": "F007", "reason": "code-unreadable" }
  ]
}
```

分工：

- `reviews_all.json`：全部候选（真源）；
- `reviews_tips_zh.json`：本地全量合格 tips（语言/展示投影）；
- `reviews_submit.json`：**实际上报（或本应上报）的逐文件载荷 + 结果**；
- `mcp.json`：原始 tool 调用日志（排障用，不承担稳定契约）。

实现纪律：必须从**同一个上报循环**采集（MR 的 `reportShardFindings`、Repo 的 `reportFullRepoBatch`），不能另写一套推导逻辑，否则会和实际报文漂移。MCP 关闭时仍写，`transport.kind = "none"`、`submitted = false`，让离线消费者能看到“本应上报什么”。

### 问题 3：`reviews_tips_zh.json` 改名为 `reviews_submit.json` 合适吗？

**不合适，至少不能直接改。** 两者语义不同：

- `reviews_tips_zh.json` 是“本地全量合格 tips”，包含平台没收到 / 没发出去的条目；`reviews_submit.json` 是“逐文件实际载荷 + 成功与否”。改名会让“tips 里有的、平台上没有”这个既有差集失去表达。
- `reviews_tips_zh.json` 已是文档化产物，改名是破坏性变更。

可以做的命名清理（单独决策）：

- 未来大版本把 `reviews_tips_zh.json` 改为 `reviews_tips.json`（语言放字段里，不放在文件名里），保留一个 minor 的旧名副本；
- 但不要把它当成 `reviews_submit.json`。

### 结论

1. `repo-review-result.json`：**不改名**；最多在未来的 major 里搬到 `runs/` 并保留对外兼容副本。
2. 新增 `reviews_submit.json`：**建议做**，两种模式都写，定义为“逐文件上报载荷 + 结果”，从实际上报循环采集；MCP 关闭时也写（`transport: none`）。
3. `reviews_tips_zh.json`：**保留**为本地 tips 投影；不要把该文件改名成 `reviews_submit.json`。

## 2026-12-14 · 决策方向：两份权威意见文件（`reviews_all` / `reviews_submit`）

用户提出更彻底的口径：

> MR 与 Repo 输出统一；`reviews_all.json` = 过滤前所有意见（全量真源）；`reviews_submit.json` = 过滤后意见（上报的）。

这个模型成立，而且比上一节的「tips / submit 并存」更简单。采纳前需要把三件事定义死：

### 1. 过滤管线必须两种模式共用

当前 MR 与 Repo 的过滤链不一致，直接决定 `reviews_submit.json` 的可比性：

| 阶段 | MR | Repo（现状） |
|---|---|---|
| genericReview 抑制 | 是（`presentationFindings`） | 是（`presentationFindings`） |
| 置信度阈值 | 是（`shard-report.ts:101-112`，默认 0.5） | **否** |
| 严重级阈值 | 是（同上） | **否** |
| 片/组归属 | 是（分片时） | 组内天然成立 |
| filePath 规范化 | 是 | 是 |
| 源码行可读 | 是 | 是 |
| 整文件上报成功 | 是（决定 `submittedFindingKeys`） | 是（决定 `sent`） |

统一后，`reviews_submit.json` 才是「同一口径下过滤后、交给平台的集合」。Repo 补置信度/严重级过滤属于行为变更，需要单独确认（可能是缺陷修复，而不是纯布局）。

### 2. `reviews_submit.json` 的语义要二选一

- **口径 A（推荐）：「交给上报层的集合」**——过滤后、逐文件分组、含空 tips 文件（覆盖登记）；每文件带 `ok` / `reason` 表示实际投递结果；MCP 关闭时仍写，`transport.kind = "none"`、`delivered = false`。这样它既是「上报的」，也是「本应上报的」。
- **口径 B：「平台确认收到的集合」**——只收 `ok: true` 的文件；MCP 关闭时文件为空/不写。它更严格，但离线运行就没有可读的上报口径，且与 `mcp.json` 高度重叠。

建议 A：文件名表达「提交动作」，`ok` / `delivered` 表达结果；真正的原始调用仍看 `mcp.json`。

### 3. `reviews_tips_zh.json` 的去留

如果 `reviews_submit.json` 采用口径 A，它与 `reviews_tips_zh.json` 的差别只剩：

- tips 是**任务级全量投影**（分片时跨片合并、包含源码行读不到 / filePath 非法 / 上报失败的条目）；
- submit 是**逐文件、按片/组归属、经投递结果裁定的集合**。

因此：

- **不建议直接把 `reviews_tips_zh.json` 改名**：改名会让「本地有、平台没有」的差集失去表达；
- 推荐 **一个 minor 内双写**：`reviews_submit.json` 为新增权威；`reviews_tips_zh.json` 继续按旧口径产出（兼容下游），下个大版本再移除；
- cwd 的 `review-result.json` 暂时保持 tips 副本；等 `reviews_tips_zh.json` 退场时再决定是否改为 submit 副本。

### 目标产物矩阵（两种模式一致）

| 作用域 | `reviews_all.json` | `reviews_submit.json` |
|---|---|---|
| 任务级 | 合并后的全部 findings（过滤前） | 所有单元的逐文件上报集（含 `batch` / `ok`） |
| 单元级（MR 片 / Repo 组） | 本单元全部 findings | 本单元逐文件上报集 |
| 聚合结果 | — | — |

`repo-review-result.json` 保留为「运行元数据 + 覆盖 + 组状态」，**不承担 findings 真源**；下个大版本移除其中的 `findings` 字段，改为 `reviewsPath` / `reviewsSubmitPath` 引用。过渡期允许重复存 findings。

### 结论

- 采纳用户方向：`reviews_all` = 过滤前全量，`reviews_submit` = 过滤后上报；两种模式、任务级与单元级都产出。
- 先做「共享过滤管线 + 共用 submit 投影器」，再做文件落盘；否则两个模式会继续各写各的。
- `reviews_tips_zh.json` 一个 minor 内保留，之后移除；不要把它直接改名为 submit。

## 2026-12-14 · 简化：意见层只保留两份权威文件

问题：意见是否只存「全量真源 + 最终过滤上报」两份就够，不需要其它中间结果？

**结论：够，但前提是这两份自带来源与差集解释，其它文件降级为运行记录 / 引用，而不是第三份意见副本。**

### 现有意见副本清单

| 位置 | 内容 | 是否意见真源 |
|---|---|---|
| `runs/reviews_all.json`（MR 任务级） | 合并后全部 findings | 是 |
| `runs/shards/.../sNN/reviews_all.json`（MR 片级） | 本片 findings | 中间副本 |
| `runs/groups/.../reviews_all.json`（Repo 组级） | 本组 findings | 中间副本 |
| `repo-review-result.json.findings` | 合并 findings | 中间副本 |
| `run.json.baseline.findings`（MR / Repo 组） | findings 快照 | 运行记录，但同时是副本 |
| `audit/<runId>.json.findings` | findings 快照 | 运行记录，但同时是副本 |
| `reviews_tips_zh.json` | 本地过滤后 tips | 中间投影 |
| `mcp.json` | 上报调用原文 | 传输日志 |

同一批意见最多存在 5 份副本，合并逻辑一旦漂移，很难判断哪份是权威。

### 保留两份后必须补的字段

`reviews_all.json`（任务级，过滤前全量）：

- 每条 finding 增加来源：`shard`（MR 分片）/ `group`（Repo 组）/ `attempt`（Repo 重试序号）；
- 保留 `id` / `confidence` / `severity` / `rule` / `tips`，让 submit 可按 `id` join；
- 零意见时也写 `findings: []`。

`reviews_submit.json`（任务级，过滤后逐文件上报集）：

- 每个文件条目带 `shard` / `group`，替代单元级副本；
- `reviewTips` 与报文同形；
- 每文件 `ok` / `reason`；
- `excluded[]` 记录未上报原因（below-confidence / below-severity / generic-review / out-of-scope / code-unreadable / invalid-path / file-report-failed / deduped），否则删掉中间文件后无法解释差集；
- `transport` 标明 MCP 开/关；MCP 关闭时也写。

### 可以删除的中间结果

- MR 片级 `reviews_all.json` / Repo 组级 `reviews_all.json`：由任务级 + `shard`/`group` 来源字段取代；片/组的 findings 仍可在各自的审计或 `run.json` 里作为运行记录核对。
- `reviews_tips_zh.json`：一个 minor 兼容期后删除。
- `repo-review-result.json.findings`：改为引用 `reviews_all.json` / `reviews_submit.json`。
- `repo-spike-result.json`：旧名兼容期后删除。

### 运行记录怎么处理（需要单独拍板）

- `run.json`：建议去掉 `baseline.findings` 全量，只留 `findingsCount` + `reviewsPath` / `reviewsSubmitPath`；resume 改读任务级 `reviews_all.json`（按 `group` 过滤）。
- `audit/*.json`：审计是回放/自包含记录，可以保留 findings 快照，也可以改为引用。建议**保留但明确“不是意见真源”**；若目标是彻底去重，再单独做一轮“审计瘦身”。
- `mcp.json`：保留为传输日志，不承担意见契约。
- `review-stats.json`：只留计数与路径。

### 为什么不能只存 `reviews_all`（靠重算得到 submit）

- 源码行可读性依赖运行时的仓库快照，事后仓库会变；
- 文件上报成功/失败不是确定性的；
- `mcp.json` 在 MCP 关闭时不存在，且形状是调用日志。
所以 `reviews_submit.json` 必须落盘，不能事后推导。

### 结论

- 意见层：**两份足够**（`reviews_all` + `reviews_submit`），任务级各一份。
- 单元目录：不再放意见副本，只放 `run.json` / 转录 / 日志 / 审计等运行记录。
- 需要补 `shard`/`group` 来源与 `excluded[]` 原因，否则“为什么没上报”会重新变成黑盒。
- `run.json` / `audit` 是否也去重，作为下一轮决策（不影响两份意见文件的权威性）。

## 2026-12-14 · 单元目录形状：统一为 `runs/<kind>/<unit>/<execution>/`

问题：`shards/attempt-<entryTs>/sNN/` 与 `groups/gNNN-<slug>/attempt-01/` 要不要统一？

### 先区分两种「attempt」

- MR 的 `attempt-<entryTs>` 是**一次 CLI 调用**（run 级执行实例），被所有片共享；它不是片重试。
- Repo 的 `attempt-<NN>` 是**单组重试**（unit 级执行实例）。
- 两者语义不同，但都表达「这个单元的第几次执行」，位置可以统一。

### 三种形状

| 方案 | MR | Repo | 评价 |
|---|---|---|---|
| A. 保持现状 | `shards/attempt-<ts>/sNN` | `groups/<slug>/attempt-<NN>` | 两种形状，消费方仍要分支 |
| B. unit 在前（推荐） | `shards/sNN/run-<ts>` | `groups/<slug>/attempt-<NN>` | 统一下钻顺序；Repo 的重试天然是组级；MR 的 run 级执行实例放在末段 |
| C. execution 在前 | `shards/run-<ts>/sNN` | `groups/attempt-<runTs>/<slug>` | Repo 重试是组级，全局 runTs 表达不了；会多出一层 |

选 B：

- 统一路径形状 `runs/<kind>/<unit>/<execution>/`，同深度、同下钻顺序；
- MR 把 `attempt` 改名为 `run-<entryTs>`，避免与 Repo 的组重试混淆；
- Repo 保持 `attempt-<NN>`；
- 审计树镜像：`audit/<kind>/<unit>/<execution>/`。

### 代价与缓解

- MR 分片路径是破坏性变更（`shards/attempt-<ts>/sNN` → `shards/sNN/run-<ts>`），随 layout v2 一起做，保留一个 minor 的旧路径读取。
- 受影响的代码：`pass-runner.ts` 的 `runDir`/`auditDir`、`ShardRecord` 相对路径、`run-stats.ts` 的 `attemptOf()` 正则、进程测试与文档。
- 「一次 run 的所有片」不再聚在一个目录下；用任务级 `run.json.shards[]`、`review-stats.json.runs[]` 或 `runs/shards/*/run-<ts>/` 聚合即可。

### 结论

- 采纳 B：`runs/<kind>/<unit>/<execution>/`。
- MR：`runs/shards/sNN/run-<entryTs>/`；Repo：`runs/groups/gNNN-<slug>/attempt-<NN>/`。
- 审计同构；旧路径读兼容一个 minor。

## 2026-12-14 · 任务根控制文件：Repo-only，PR 不引入

用户问 `job.json`、`repo-review-result.json`、`repo-spike-result.json`、`history-tips-*.json` 是什么，PR 是否也需要。逐个说明：

| 文件 | 是什么 | PR 是否需要 |
|---|---|---|
| `job.json` | 全仓任务的续跑 / 组状态账本：`jobId`、`snapshotHash` / `configHash` / `planHash`、每组 `status` / `attempts` / `runId` / `spentTokens`、job 总状态。`--resume` 靠它恢复；`clean` 靠它识别 `running` 任务不删除。 | **否**。PR 没有 `--resume`、没有分组计划；单次运行由 `run.json` 记录。 |
| `repo-review-result.json` | 全仓对外聚合结果：inventory（发现/选中/跳过）、groups、coverage、skippedFiles、errors、historyTips。当前还内嵌 `findings`；统一后不再承担 findings 真源，只留元数据 / 覆盖 / 组状态。 | **否**。PR 的聚合结果是任务级 `reviews_all.json` / `reviews_submit.json` + stdout；没有「全仓 inventory」概念。 |
| `repo-spike-result.json` | 旧命令名 `repo-spike` 的兼容副本，内容与 `repo-review-result.json` 相同。 | **否**。纯兼容，一个 minor 后删除。 |
| `history-tips-verdicts.json` | 历史意见失效判定的缓存：按 tipsId 复用裁决结果，续跑不重复烧 token。 | **否**。该功能只服务全仓扫描（读取仓库里的 `.aireview/history_review_tips.json`）。 |
| `history-tips-invalidation.json` | 失效检查 sidecar：summary + 逐条明细（tipsId / outcome / cause / reason）。 | **否**。同上。 |

结论：

- 统一的是**共享概念**（意见、run 记录、audit、stats），不是把 Repo 的控制文件复制给 PR；给 PR 造空的 `job.json` / `repo-review-result.json` 只会增加噪声。
- `repo-review-result.json` 在统一后仍保留，但降级为「元数据 / 覆盖 / 组状态」；`job.json` 仍是 Repo 续跑的唯一状态源。
- 可选整理（暂不做）：把 `job.json` 与 `history-tips-*` 收进 `<task>/state/`，让任务根只剩 `runs/`、`audit/`、`repo-review-result.json`。

## 2026-12-14 · 进一步删减：结果文件与 history-tips 位置

问题：`repo-review-result.json` / `repo-spike-result.json` 是否没必要保留？`history-tips-verdicts.json` / `history-tips-invalidation.json` 是什么，放 `runs/` 合适吗？

### `repo-spike-result.json`

- 旧命令 `repo-spike` 的兼容副本，内容与 `repo-review-result.json` 逐字节相同；没有任何独特信息。
- 结论：**立即停写**。若担心旧脚本，只在任务根保留一个 minor 的兼容副本，随后删除。测试里对它的断言也一并移除。

### `repo-review-result.json`

- 它当前承载：inventory（discovered/selected/skipped）、groups、coverage（文件三态）、skippedFiles、errors、historyTips，以及 findings。
- 统一后：
  - findings → `runs/reviews_all.json`（过滤前）/ `runs/reviews_submit.json`（过滤后）；
  - groups / usage → `runs/run.json.groups[]`；
  - coverage / skippedFiles / errors / inventory → 可以进 `runs/run.json`（或聚合审计）。
- 因此它**技术上可被取代**，但它是已文档化的对外契约（设计文档 6.1、`formatResultSummary`、评测脚本）。
- 结论：一个 minor 内保留为**兼容视图**（只留元数据/覆盖/组状态，不再内嵌 findings）；等 `run.json` 承载完 `files` / `skippedFiles` / `coverage` / `errors` 后移除。**不建议现在直接删**，否则外部脚本会断。

### `history-tips-verdicts.json`

- **判定缓存**：按 tipsId 复用 LLM 裁决结果，`--resume` 时不重复烧 token。可重建，不是本次运行的产出。
- 放 `runs/` **不合适**：`runs/` 是运行输出；缓存和 `job.json` 一样属于状态。
- 建议：`<task>/state/history-tips-verdicts.json`（过渡期可留根）。

### `history-tips-invalidation.json`

- **结果 sidecar**：失效检查的 summary + 逐条明细（tipsId / outcome / cause / reason），供运维核对“哪些历史意见被判失效、为什么”。
- 放 `runs/` **合适**：它是本次运行的结果报告，不是可重建状态。
- 建议：`<task>/runs/history-tips-invalidation.json`。

### 结论

- `repo-spike-result.json`：无保留价值，停写。
- `repo-review-result.json`：最终移除，但先做兼容视图并迁移字段。
- `history-tips-verdicts.json` → `state/`；`history-tips-invalidation.json` → `runs/`。
- 两者都只属于 Repo，不进 PR。

## 2026-12-14 · 文件命名：`-` 与 `_` 要不要统一

现状不是随机混用，而是两族：

| 族 | 现有文件 |
|---|---|
| `reviews_` + 下划线（意见文档） | `reviews_all.json`、`reviews_tips_zh.json`、`reviews_submit.json`（新） |
| kebab-case（运行 / 过程文件） | `review-pi.log`、`review-stats.json`、`review-result.json`、`request-timeline.jsonl`、`repo-review-result.json`、`history-tips-*.json`、`session-<runId>.json`、`opencode-trace/` |
| 无分隔（短记录） | `run.json`、`job.json`、`mcp.json` |

问题：要不要统一成 `review_stats.json`？

### 为什么 `review_stats.json` 不是最佳改法

- 它会让 `review_`（单数、下划线）和 `reviews_`（复数、下划线）并存，反而多一层歧义；
- 它仍然和 `review-result.json`、`review-pi.log` 不一致；
- `review-stats.json` 是运行统计，不是意见文档，按语义分族它本来就该是 kebab-case。

### 三个选项

1. **保留语义分族（推荐）**：`reviews_*` 下划线只用于意见文档；其余 kebab-case；短记录无分隔。`review-stats.json` 不动。
2. **全 kebab-case**（如果要单一拼写，选这个）：`reviews_all.json` → `reviews-all.json`、`reviews_tips_zh.json` → `reviews-tips-zh.json`、`reviews_submit.json` → `reviews-submit.json`。改动面较小，但破坏 `reviews_all.json` 的既有契约，需要一个 minor 的双写别名。
3. **全下划线**（不推荐）：还要改 `review-pi.log` → `review_pi.log`、`repo-review-result.json` → `repo_review_result.json`、`request-timeline.jsonl` → `request_timeline.jsonl`、`session-<runId>.json` → `session_<runId>.json`、`.review-pi-session.json` → `.review_pi_session.json`、`opencode-trace` → `opencode_trace` 等；触及产品名 `review-pi`，收益低。

### 若只想动 `review-stats.json`

不要改成 `review_stats.json`；如果确实觉得 `review-` 前缀冗余，改成 `stats.json`（与 `run.json` / `job.json` / `mcp.json` 同族）更一致。注意评测系统目前直接读 `runs/review-stats.json`（B-01），改名需要同步消费方。

### 结论

- 采纳选项 1：命名按语义分族，`review-stats.json` 保持。
- 如果未来要单一拼写，放到 major 做，优先 kebab-case，并保留一个 minor 的旧名别名。

## 2026-12-14 · 测评兼容：`reviews_submit.json` 与 `reviews_tips_zh.json`

问题：submit 文件的字段和 `reviews_tips_zh.json` 兼容吗？测评系统读的是 `reviews_tips_zh.json` 格式。

### 逐层对比

| 层 | `reviews_tips_zh.json` | `reviews_submit.json`（当前草案） | 兼容性 |
|---|---|---|---|
| 顶层 | 数组 `[...]` | 对象 `{ schemaVersion, files, … }` | **不兼容**：读数组的代码会直接失败 |
| 文件组 | `{ filePath, reviewTips }` | `{ filePath, reviewTips, shard?, group?, attempt?, ok, reason }` | 超集，忽略未知键可读 |
| 单条 tip | 12 键 `ReviewTipLike` | 草案写的是「MCP 8 字段」 | **不兼容**：缺 `id` / `severity` / `source` / `confidence`，`lineNum` 类型也不同 |
| 空文件组 | 不出现（只含有意见的文件） | 出现（`reviewTips: []`，覆盖登记） | 投影时需过滤 |
| 内容范围 | 本地全量合格 tips（可能含未上报） | 过滤后实际上报集 | 语义不同，需确认口径 |

12 键 = `id, code, review, suggestion, category, subcategory, severity, level, ruleId, lineNum, source, confidence`（`presentation-projection.ts:9-24`）。
MCP 报文 8 字段 = `code, review, suggestion, category, subcategory, level, ruleId, lineNum`（`task-tools.ts:64-92`），是 12 键的投影。

### 结论

1. **submit 的 `reviewTips` 必须用 12 键**，不能直接用 MCP 的 8 字段；否则测评系统即使能读，也会丢字段。
2. **顶层形状不同**，不能把 `reviews_submit.json` 直接当 `reviews_tips_zh.json` 喂给测评系统。
3. 推荐保留 `reviews_tips_zh.json` 作为**兼容投影视图**：

   ```text
   reviews_tips_zh.json =
     reviews_submit.files
       .filter(file => file.reviewTips.length > 0)
       .map(({ filePath, reviewTips }) => ({ filePath, reviewTips }))
   ```

4. 语义口径二选一：
   - **A（推荐）**：tips = submit 投影，测评口径变成「实际提交」；需要同步基线（旧 tips 含未上报条目）。
   - **B**：一个 minor 内保留旧 tips 管线，submit 并行；测评不变，但两份文件不一致。
5. Repo 当前没有 tips；若测评也要覆盖 Repo，建议同样产出 submit 投影的 `runs/reviews_tips_zh.json`，两种模式格式一致。

### 一句话

字段层面可以做到兼容（tip 复用 12 键、文件组是超集），但**文件层面不兼容**（数组 vs 对象），所以需要保留 `reviews_tips_zh.json` 作为投影视图，或在测评系统里加一层 `files.filter().map()` 适配。

## 2026-12-14 · 测评口径 A 定案：tips = submit 投影

决定：

- `reviews_tips_zh.json` 不再走旧「本地全量合格」管线，改为 `reviews_submit.json` 的投影：
  ```text
  files.filter(f => f.reviewTips.length > 0)
       .map(({ filePath, reviewTips }) => ({ filePath, reviewTips }))
  ```
- **PR 与 Repo 都产**，路径统一为 `<task>/runs/reviews_tips_zh.json`；
- 无上报时写 `[]`，不省略文件；
- PR 的 cwd `review-result.json` 写同内容副本；Repo 不写 cwd；
- 测评系统可以继续读 `reviews_tips_zh.json`（同一路径、同一数组格式、同一 12 键 tip），PR / Repo 一致；
- 口径变化：测评结果从「本地全量合格」变为「实际提交」，需要同步基线；
- 兼容期一个 minor，之后移除 tips 视图，测评改为直接读 `reviews_submit.json`（加 `files` 解包）。

实现要点：

- submit 的 `reviewTips` 必须存 12 键 `ReviewTipLike`，MCP 的 8 字段报文由它投影；
- tips 视图与 submit 必须同一来源，不能各跑一套过滤；
- Repo 首次产出 tips 视图，需在 golden tree 与测评样例里补上。

## 2026-12-14 · 测评文件改名：`reviews_tips_zh.json` → `reviews_eval.json`

用户要求：文件名和测评相关，不要叫 `reviews_tips_zh.json`。

决定：

- 新名 **`reviews_eval.json`**：明确它是「测评输入视图」，不是测评结果。
- 格式不变：顶层数组 `[{ filePath, reviewTips: ReviewTipLike[] }]`，12 键 tip。
- PR / Repo 都产，路径统一 `<task>/runs/reviews_eval.json`。
- `reviews_tips_zh.json` 作为旧名，一个 minor 内双写同内容，供未迁移脚本读取；随后删除。
- 命名仍属 `reviews_*` 下划线族（方案 1），不破坏命名规则。
- 如果测评系统是唯一消费者且能同步升级，可以跳过双写，直接改名；保留旧名只是防其他脚本。

考虑过但没选：

- `reviews_tips.json`：内容准确，但没有“测评”语义；
- `reviews_eval_tips.json`：太长；
- `eval_reviews.json`：不以 `reviews_` 开头，破坏族规则；
- `evaluation.json`：太泛，像测评结果。

注意：`reviews_eval.json` 是**输入视图**；真正的测评结果/报告不应写回这个文件。测评系统读取它，输出到自己的目录。

## 2026-12-14 · D10 定案：`run.json` / 审计暂时保留全量 findings

决定：本轮**暂时保留** `run.json.baseline.findings` 与审计 `findings` 的全量快照，不做去重。

理由：

- 审计 / 回放需要自包含，去掉 findings 后要跨文件 join 才能还原一次运行；
- 现有导出 / 报告重建路径仍读 `run.json` 的 findings；
- 去重属于「审计瘦身」独立项目，混在目录统一里会扩大改动面。

边界：

- 意见真源仍是任务级 `reviews_all.json` / `reviews_submit.json`；`run.json` / 审计是**运行记录**，不承担意见真源职责；
- 文档需要明确这一点，避免以后有人把审计里的 findings 当权威；
- 后续如需去重，按 D10 另开一轮：`run.json` 只留 `findingsCount` + 引用，审计保留或改为引用。

代价：findings 仍有多份副本（run.json / 审计 / 两份意见文件），合并逻辑变化时要同步核对；但当前优先保证兼容与自包含。

## 2026-12-14 · 可选 skill 归属字段（skillName / ruleSkillName）

用户提醒：之前讨论过可选字段，`skillName` / `ruleSkillName` 这些可以加上。

现状：

- `Finding` 契约本身没有这两个字段；
- `reviews_all.json` 导出时由 `attachSkillAttribution` 附加 `skillName?` / `ruleSkillName?` / `ruleId?`（ADR-0145）；
- MCP `AgentReviewTip` 已有 `skillName?` / `ruleSkillName?`（ADR-0144）；
- 12 键 tips 里只有粗粒度 `source`（rule-reviewer / flow-reviewer / common-reviewer），没有具体 skill 名。

决定：

- `reviews_submit.json` 的 tip 增加可选 `skillName` / `ruleSkillName`（来源同上），以及可选 `mergeKey`（内容键，便于 join）；
- `reviews_eval.json` 默认也带上 `skillName` / `ruleSkillName`（12 必选 + 2 可选），因为测评很可能需要按 skill 归因；
- 如果测评端是严格 schema（不允许额外键），投影时只取 12 键，skill 归属从 `reviews_submit.json` / `reviews_all.json` 取；
- `mergeKey` 只进 submit，不进 eval（`id` 已足够 join）。

语义（须与 ADR-0144 / ADR-0145 一致）：

- `skillName`：流程 Skill 发现者；规则 Skill 发现时取本次第一个流程 Skill；
- `ruleSkillName`：规则 Skill 发现者；流程 / 主会话发现时缺席；
- `source` 仍是粗粒度车道，不要用 skillName 反推 source。

这样三份意见文件对 skill 归属的口径一致：`reviews_all`（Finding 附加键）、`reviews_submit`（tip 可选键）、`reviews_eval`（tip 可选键）。

## 2026-12-14 · Phase 1 实施记录（共享意见管线）

落地内容：

- 新增 `packages/review-pi/src/cli/tip-projection.ts`：`LEVEL_BY_SEVERITY` /
  `TIP_SEVERITY_BY_CODE` / confidence 阈值 / `SemanticTipEntry` / `toReviewTip`
  单点化；`report-payload` 与 `unified-tips` 改为复用，不再各写一遍 12 键投影。
- `ShardFileReport` 新增 `fileTips`（12 键），MCP 报文仍是它的 8 字段投影。
- Repo 补齐与 MR 相同的置信度 / 严重级过滤（`full-repo-report.ts`）；被裁条目
  进入 `excluded[]`。
- 新增 `cli/submit-document.ts`：`SubmitCollector` + `reviews_submit.json`
  （`schemaVersion` / `transport` / `filters` / `files[]` / `summary` /
  `excluded[]`）+ `projectEvalDocument` + `writeOpinionFiles`。
- MR `reportShardFindings` 与 Repo `reportFullRepoBatch` 在**同一上报循环**
  采集；`reporter` / `lifecycle` 允许 `null`，MCP 关闭时仍记 `ok=false` /
  `reason="mcp-disabled"`。`reportFilesWithoutTips` 增加 `onFile` 回调与
  “只采集”模式。
- 任务级 id 对齐：片 / 组内 tip 先在提交时带 `mergeKey`，任务级用合并
  findings 重映射为合并 id（`remapSubmitFindingIds`），保证 submit / eval 与
  `reviews_all` 可 join。
- `reviews_eval.json` = submit 投影；旧名 `reviews_tips_zh.json` 同内容双写；
  cwd `review-result.json` 改为 eval 副本。跳过检视也写空 submit 与 `[]` eval。

口径变化（已同步测试）：

- eval 从“本地全量合格”切到“实际提交集”（A 口径）。fixture 中源码行不可读的
  候选（如 `sample.txt` 不在仓快照）不再出现在 eval，而是进 `excluded[]`
  （`code-unreadable`）。
- 分片 / 多组场景的 eval id 使用任务级合并 id（不再保留片内编号）。

暂留：

- Repo 组内 `reviews_all.json` 仍在（任务级 `run.json` / `reviews_all` 属
  Phase 3）；Phase 2/3 收敛后再删组内副本。
- `reviews_all.json` 每条 finding 的 `shard` / `group` / `attempt` 来源字段随
  任务级收敛一起做（Phase 2/3）：MR 可从 `shard.files` 投影，Repo 需要先有
  任务级 `run.json.groups[]` 才能稳定归属。

## 2026-12-14 · 修订：eval 改回本地过滤口径

问题：Phase 1 把 `reviews_eval.json` 定义为 `reviews_submit.json` 的投影，导致
源码行不可读（文件不在快照 / 行号越界）的候选从 eval 消失。旧
`reviews_tips_zh.json` 并不会因为 `code` 读不到而丢条目——它允许 `code: ""`。

判断：submit 与 eval 回答的是两个问题。

- submit：平台实际收到了什么（交付审计，含失败原因）；
- eval：模型产出了哪些合格意见（测评视图）。

快照缺文件是环境问题，不应让测评看到的意见数取决于快照完整度。决定：

- `reviews_eval.json` = genericReview + 置信度 + 严重级过滤后的本地视图；
  `code` 不可读仍保留（`code: ""`），12 键 + 可选 skill 归属不变；
- `reviews_submit.json` 保持实际投递语义；未进入投递的条目不放进
  `reviewTips`，由 `excluded[]` 解释（`code-unreadable` / `below-confidence` /
  `below-severity` / `out-of-shard`）；
- 两者不再强绑定；测评基线保持“本地过滤后的合格意见”，实际提交集只用于
  交付审计。

实现：MR 交付直接用 `assembleUnifiedTips` 的 tips（旧口径）；Repo 在命令收尾
从 `repo-review-result.json.findings` 过滤 genericReview 抑制键后，
用 `assembleUnifiedTips` 生成任务级 eval。`projectEvalDocument` 删除。

## 2026-12-14 · Phase 2 实施记录（显式单元布局）

落地内容：

- MR 分片：`<task>/runs/shards/sNN/run-<entryTs>/`，审计
  `<task>/audit/shards/sNN/run-<entryTs>/<runId>.json`；`ShardRecord.transcriptFile`
  / `auditFile` 相对路径同步。
- `ReviewRunInput` 新增 `runDir` / `auditDir`；`buildRunContext` 优先使用显式
  目录；`persistRunRecord` 写 `<runsDir>/run.json`（新增 `writeRunRecordAt`）。
- Repo 组：`<out>/runs/groups/<slug>/attempt-<NN>/`，审计
  `<out>/audit/groups/<slug>/attempt-<NN>/`；失败尝试目录保留。
- `output.ts` 新增 `attemptDirName` / `groupRootDir` / `groupRunDir` /
  `groupAuditDir` 单点 helper。
- `job.json` 组条目新增 `currentAttempt` / `attemptRuns`；`readDoneGroup` 用
  `currentAttempt` 寻址，并保留旧布局 `runs/<slug>/runs/` 只读回退。
- `run-stats` 的 `attemptOf()` 识别 `shards/sNN/run-…`，旧 `attempt-…/sNN`
  仅作只读兼容。
- golden test：MR 分片改为新树断言；Repo `test.fails` 转正，断言
  `groups/<slug>/attempt-01` + 审计镜像、无 `runs/runs`。

口径：

- MR 的 `run-<entryTs>` 是**一次 CLI 调用**（所有片共享），不是片重试；
  Repo 的 `attempt-<NN>` 才是组级重试序号。
- Repo 组内 `reviews_all.json` 仍在 attempt 目录（Phase 3 任务级收敛后移除）。

## 2026-12-14 · Phase 3 实施记录（任务级记录与 export）

落地内容：

- `contracts/run.ts`：新增 `GroupAuditRecord`；`RunAudit.groups?`。
- `run/run-record.ts`：新增 `GroupRecord`、`RunRecord.groups?`，`buildRunRecord`
  接受 `groups`；`audit-writer.ts` 透传 `audit.groups`。
- `repo-spike/run.ts`：全部组结束后写任务级
  `<task>/runs/run.json`（`groups[]` 索引：slug / attempt / runId / 转录 / 审计 /
  记录相对路径 / usage / rounds / toolCalls / 状态）与
  `<task>/audit/<aggRunId>.json`（`groups[]` 索引，正文在各组审计）。
  `aggRunId` 取第一个已执行组的 `runId`；一组未执行时用任务时间生成。
- 任务级 `<task>/runs/reviews_all.json`：合并 findings + `group` / `attempt`
  来源（first-wins，按组顺序）；skill 归属照旧。
- MR 聚合 `reviews_all.json` 的每条 finding 增加 `shard` 来源。
- 片 / 组内意见副本停写：`ReviewRunInput.persistReviews` / `ReviewPassInput.
  persistReviews`；MR 分片由装配层强制 false，Repo 组传 false。
- `repo-spike/job.ts`：组 outcome 补 `attempt` / `rounds` / `toolCalls`，去掉组级
  `reviewsPath`。
- `export/session-export.ts`：`run.json.groups[]` 按组顺序导出主转录 +
  组内 skill 转录；任务级 `run.json` 缺失时回落 `job.json` + 组内 `run.json`
  （新布局优先，旧 `runs/<slug>/runs` 兼容）。
- `cli/repo-spike-command.ts`：收尾按 `run.json.groups[]` 写
  `<task>/runs/opencode-trace/`，失败只留一行、不影响退出码。
- 测试：Repo golden 树断言任务级 `run.json` / 聚合审计 / `reviews_all`；
  Repo 单测改读任务级意见并断言组目录无副本；MR 分片断言 `shard` 来源；
  export 新增 `groups[]` 与旧 `job.json` 回落用例。

口径：

- 组目录的 `run.json` / 审计是运行记录，不作为意见真源；意见只在任务级。
- `reviews_all` 的 `attempt` 是胜出尝试序号（`job.currentAttempt`），跳过组为 0。
- 片内 `reviews_all` 也停写：MR 分片的意见只在任务级聚合文件（D5 的延伸）。

## 2026-12-14 · Phase 4 实施记录（重试尝试目录）

落地内容：

- `attempt-<NN>` 独占目录、失败尝试不覆盖、`job.json` 的 `currentAttempt` /
  `attemptRuns` 与 resume 读取规则在 Phase 2 已落地；本阶段补齐统计口径。
- `run-stats.ts` 的 `runs[]` 增加 `attempt`：
  - MR 分片仍为执行实例目录名 `run-<entryTs>`（保持既有契约）；
  - Repo 组为**胜出尝试序号**（`currentAttempt ?? attempts`，1-based；未执行组 0
    时省键）；
  - 类型放宽为 `string | number`，两种模式同字段不同语义已在类型注释写明。
- 新增端到端用例：第 1 次组尝试在请求级重试耗尽后失败，第 2 次成功——断言
  `job.attemptRuns` 两条、`attempt-01` / `attempt-02` 同时保留、失败尝试无
  `run.json`、任务级 `run.json.groups[].attempt = 2`、`review-stats.runs[].attempt
  = 2`；随后 `--resume` 按 `currentAttempt` 读 `attempt-02`，零模型请求完成。

口径：

- 失败尝试的用量已由组级 `usageLedger` 汇总进该组行；统计不为失败尝试单列
  一行，`attempt` 回答「这条组记录来自第几次尝试」。
- `runs[]` 的 `attempt` 不改变 MR 既有 `run-<entryTs>` 含义（D4：一次 CLI 调用，
  不是片重试序号）。

## 2026-12-14 · Phase 5 实施记录（统计路径相对任务根）

落地内容：

- `run-stats.ts` 的 `runs[]` 路径统一相对 `<task>`：
  - MR 单遍：`runDir="runs"`、`recordPath="runs/run.json"`、
    `auditPath="audit/<runId>.json"`（输入仍是 `<task>/runs`，任务根取父目录）；
  - MR 分片：`runDir="runs/shards/sNN/run-<ts>"`、
    `recordPath="runs/run.json"`、`auditPath="audit/shards/sNN/run-<ts>/<runId>.json"`；
  - Repo 组：新增 `runDir="runs/groups/<slug>/attempt-<NN>"`；
    `recordPath` / `auditPath` 原本已相对 `--out`，保持。
- 去掉旧口径里的 `runDir="."` 与 `auditPath=".." + "/audit/..."`：消费方不再
  需要知道「基准是 runs 还是任务根」。
- 测试：
  - `run-stats.test.ts` 新增三场景（MR 单遍 / MR 分片 / Repo 组 attempt-02），
    在临时任务树里创建对应文件，逐条断言 `runDir` / `recordPath` / `auditPath`
    都能从 `<task>` 解析到真实文件；
  - CLI 分片进程测试与 Repo golden tree 各补一条真实产物路径可解析断言。
- 文档：仓库结构文档新增 `review-stats.json` 路径表与 Node 消费方示例；
  `spec.md` Phase 5 标记完成。

口径：

- `runs[].recordPath` 对 MR 分片仍指向任务级 `runs/run.json`（片记录在
  `shards[]` 里，没有片内 run.json）；Repo 组指向组内 `run.json`。
- Repo 组 `runDir` 由 `currentAttempt`（胜出尝试）推导，未执行组省键；这与
  Phase 4 的 `attempt` 语义一致。

## 2026-12-14 · Phase 6 实施记录（兼容清理）

落地内容：

- 旧布局读取移除：
  - `repo-spike/job.ts` 的 `readDoneGroup` 只读
    `runs/groups/<slug>/attempt-<NN>/run.json`；
  - `repo-spike/run.ts` 的 `readGroupStats` 同步去掉 `runs/<slug>/runs`；
  - `run-stats.attemptOf` 只识别 `shards/sNN/run-<entryTs>`；
  - `export --taskId` 只读任务级 `run.json.groups[]`；无任务级 `run.json` 的
    旧 Repo 任务直接报「任务目录里没有 run.json」。
- `repo-spike-result.json` 停写（`repo-review-result.json` 仍是聚合结果 /
  兼容视图；`repo-spike-plan.json` 保留为 dry-run 计划别名）。
- `reviews_tips_zh.json` 停写：
  - `writeOpinionFiles` 只写 `reviews_submit.json` + `reviews_eval.json`；
  - 写意见文件时 best-effort 清掉同目录旧名副本；
  - cwd 副本只写 `review-result.json`，并顺带清掉旧名副本；
  - 无 opinions 的嵌入形态由 `persistTips` 补写 `reviews_eval.json`。
- 保留项（本轮不做）：
  - `reviews_eval.json`：测评端尚未确认直接读 `reviews_submit.json`，移除条件未满足；
  - `--out`：仍是显式任务目录覆盖入口，改名 / 弃用会破坏既有脚本；
  - MR `review-stats.runs[].attempt`：执行实例目录已叫 `run-<entryTs>`，统计字段
    改名属破坏性契约变化，保留到单独版本评估。
- 测试：旧布局 / 旧名 / 兼容副本断言改为「不存在」「人话报错」或清理断言；
  新增 cwd 旧名副本写入即清理用例。

口径：

- 兼容窗口到此关闭：新版本不读 ADR-0152 之前的任务目录；旧任务需要时用旧版本
  读取或重跑。
- `reviews_eval.json` 是当前测评契约；`reviews_tips_zh.json` 不再作为别名存在。

## 2026-12-14 · 真实案例验收（Phase 6 后）

用真实模型网关跑了两类任务（临时目录，不入库）：

- MR：`sample` 仓库 + `golden/vul4j-1.diff`，1 条 P1 finding，9–11 次模型调用；
- Repo：`multilang` 选 3 文件、1 组，1–2 条 finding。

产物核对结果：

- MR 单遍：`runs/{run.json,reviews_all,reviews_submit,reviews_eval,review-stats}`、
  `audit/<runId>.json`、cwd `review-result.json` 均在；`reviews_tips_zh.json`
  不在 runs / cwd；`review-result.json` 与 `reviews_eval.json` 逐字节相同；
  `layoutVersion=2`；stats 三条相对路径均可从 `<task>` 解析。
- Repo：任务级 `run.json.groups[]`、聚合审计 `groups[]`、任务级
  `reviews_all.json`（每条带 `group` / `attempt`）均在；组目录无
  `reviews_all.json`；`repo-spike-result.json` 不存在；`opencode-trace` 生成；
  `export --taskId` 返回组主转录绝对路径。
- 意见过滤符合预期：低置信度 finding 留在 eval、进 submit `excluded[]`
  （`below-confidence`）；MCP 关闭时 submit 仍产（`transport: none`）。

真实运行发现并修复两个问题：

1. **MR 单遍 submit 带 `shard: 1`**：`shard-report` 无条件写 `input.shard`，
   与 spec「单遍省略 shard」不符。改为 `label.total > 1` 才写，并加单测。
2. **Repo submit 文件缺 `attempt`**：`RepoReviewedBatch` / kernel 回调未传
   attempt，`repo-spike-command` 只传了 slug。补齐 `attempt` 透传与单测。

修复后重跑两类任务：MR submit 文件组不再带 `shard`；Repo submit 文件组带
`group` + `attempt: 1`。

## 2026-12-14 · 真实分片 MR 验收

配置 `limits.split = { enabled: true, maxShardChars: 10000, maxShards: 4,
concurrency: 1 }`，用 `sample` + `golden/two-file-shard.diff` 实跑：

- 实跑切成 2 片（Alpha / Beta），18 次模型调用，findings 为空（该 diff 无缺陷）。
- `run.json.layoutVersion = 2`；`shards[].transcriptFile` / `auditFile` 形如
  `shards/sNN/run-<entryTs>/...`，两片共享同一个 `run-<entryTs>`。
- 片目录只有转录 / opencode / timeline / log，无 `reviews_all` /
  `reviews_submit` / `reviews_eval` 副本。
- 任务级 `reviews_submit.json` 文件组带 `shard: 1` / `shard: 2`，无
  `group` / `attempt`。
- `review-stats.runs[]` 两条 `kind=shard`：`attempt=run-<entryTs>`、
  `runDir=runs/shards/sNN/run-<entryTs>`、`recordPath=runs/run.json`、
  `auditPath=audit/shards/...`，三条路径均可解析。
- 任务级 `audit/<runId>.json` + `audit/shards/sNN/run-<entryTs>/<runId>.json`
  均存在；cwd `review-result.json` 与空 `reviews_eval.json` 逐字节相同。
