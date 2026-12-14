# MR / Repo 产物目录统一 · 目标布局方案

> 状态：草案（待评审）
> 对应票据：[O-01](issues/O-01-mr-repo-layout/ticket.md)
> 建立：2026-12-14
> 适用范围：`review`（MR）与 `repo-review`（全仓）两种模式，含分片 / 分组 / 重试

## 1. 目标

把「一次任务的产物」收敛为一条可复述的规则：

> **任务根下只有 `runs/` 与 `audit/` 两棵树；每个单元（MR 片 / Repo 组）的数据在 `runs/<kind>/<unit>/`，审计在 `audit/<kind>/<unit>/`；任务级记录与聚合审计在各自树的根上。**

这样下游只需要一套寻址逻辑，不需要先判断「这是 MR 还是 Repo」。

## 2. 设计不变量

| # | 不变量 | 说明 |
|---|---|---|
| I1 | 任务根只含 `runs/` 与 `audit/` 两棵产物树 | `job.json` / `repo-review-result.json` 等控制文件留在任务根 |
| I2 | 单元数据在 `runs/<kind>/<unit>/` | `kind ∈ {shards, groups}` |
| I3 | 单元审计在 `audit/<kind>/<unit>/` | 与数据树同构、同深度 |
| I4 | 路径中不出现 `runs/runs` | 禁止把「组」当成嵌套的完整 `runsRoot` |
| I5 | 任务级 `runs/run.json` 两种模式都存在 | MR 为 `RunRecord(shards[])`；Repo 为 `RunRecord(groups[])` |
| I6 | 任务级 `audit/<aggRunId>.json` 两种模式都存在 | 聚合审计只记索引与聚合计数，正文在各单元审计 |
| I7 | `review-stats.json.runs[]` 的相对路径统一相对 `<task>` | 消费方一个基准即可解析 |
| I8 | 单元目录自描述 | MR：`shards/attempt-<entryTs>/sNN`；Repo：`groups/gNNN-<slug>/attempt-<NN>` |

## 3. 目标布局（最终格式，2026-12-14）

> 命名规则见 3.7：`reviews_*` 下划线（意见文档）；其余 kebab-case；短记录无分隔。`review-stats.json` 保持 kebab-case。

### 3.1 MR 单遍（保持不变）

```text
<task>/
├── runs/
│   ├── run.json
│   ├── reviews_all.json
│   ├── reviews_submit.json         # 过滤后、逐文件上报集
│   ├── reviews_eval.json          # 测评视图（本地过滤口径）
│   ├── session-<runId>.json
│   ├── opencode/session-<runId>.json
│   ├── request-timeline.jsonl
│   ├── review-pi.log
│   ├── review-stats.json
│   ├── mcp.json
│   └── opencode-trace/
└── audit/
    └── <runId>.json
cwd：review-result.json、.review-pi-session.json（仅 MR）
```

### 3.2 MR 分片（单元在前、执行实例在后）

```text
<task>/
├── runs/
│   ├── run.json                  # shards[] 索引
│   ├── reviews_all.json          # 合并后
│   ├── reviews_submit.json       # 合并后、逐文件上报集（带 shard 字段）
│   ├── reviews_eval.json         # 测评视图（本地过滤口径）
│   ├── review-pi.log
│   ├── review-stats.json
│   ├── mcp.json
│   ├── opencode-trace/
│   └── shards/sNN/run-<entryTs>/
│       ├── session-<runId>.json
│       ├── opencode/session-<runId>.json
│       ├── request-timeline.jsonl
│       └── review-pi.log
└── audit/
    ├── <aggregateRunId>.json
    └── shards/sNN/run-<entryTs>/<runId>.json
```

> `run-<entryTs>` = 一次 CLI 调用（所有片共享），不是片重试序号；Repo 的 `attempt-<NN>` 才是单组重试。见 D4 / D11。
> 片级不再写 `reviews_all.json` / `reviews_submit.json`：任务级两份文件带 `shard` 来源字段；片内 findings 仍在片审计里作为运行记录核对。

新旧映射：

| 旧 | 新 |
|---|---|
| `runs/shards/attempt-<ts>/sNN/` | `runs/shards/sNN/run-<ts>/` |
| `audit/shards/attempt-<ts>/sNN/<runId>.json` | `audit/shards/sNN/run-<ts>/<runId>.json` |

### 3.3 Repo 分组（本次改动核心）

```text
<task>/
├── repo-review-result.json       # [兼容] 元数据/覆盖/组状态；run.json 承载后移除
├── state/                        # Repo only：可重建状态 / 缓存
│   ├── job.json                  # 续跑 / 组状态（过渡期可留根）
│   └── history-tips-verdicts.json
├── runs/
│   ├── run.json                  # 任务级记录，groups[] 索引
│   ├── reviews_all.json          # 任务级合并 findings（过滤前）
│   ├── reviews_submit.json       # 任务级逐文件上报集（过滤后，带 group 字段）
│   ├── reviews_eval.json         # 测评视图（本地过滤口径）
│   ├── history-tips-invalidation.json  # 失效检查结果（功能启用时）
│   ├── review-pi.log
│   ├── review-stats.json
│   ├── mcp.json
│   ├── opencode-trace/           # 任务级 trace（所有组的转录 + 审计对）
│   └── groups/
│       └── gNNN-<slug>/
│           └── attempt-<NN>/     # 每次组尝试独立目录
│               ├── run.json      # 组级运行记录（resume 用；不作为意见真源）
│               ├── session-<runId>.json
│               ├── opencode/session-<runId>.json
│               ├── request-timeline.jsonl
│               └── review-pi.log
└── audit/
    ├── <aggRunId>.json           # 任务级聚合审计，groups[] 索引
    └── groups/gNNN-<slug>/attempt-<NN>/<runId>.json
```

> `repo-spike-result.json` 已停写（Phase 6）；旧任务目录里可能仍有它，读取端不再依赖。
> `job.json` 与 `history-tips-verdicts.json` 是可重建的状态/缓存，归 `state/`；`history-tips-invalidation.json` 是结果，归 `runs/`。

> 组级不再写 `reviews_all.json` / `reviews_submit.json`：任务级两份文件带 `group` 来源字段；组内 findings 仍在组 `run.json` / 审计里作为运行记录核对。

对照旧布局：

| 旧 | 新 |
|---|---|
| `<task>/runs/<slug>/runs/run.json` | `<task>/runs/groups/<slug>/attempt-<NN>/run.json` |
| `<task>/runs/<slug>/runs/reviews_all.json` | 不再产组级副本；任务级 `runs/reviews_all.json` 带 `group` / `attempt` 来源 |
| `<task>/runs/<slug>/runs/session-*.json` | `<task>/runs/groups/<slug>/attempt-<NN>/session-*.json` |
| `<task>/runs/<slug>/runs/request-timeline.jsonl` | `<task>/runs/groups/<slug>/attempt-<NN>/request-timeline.jsonl` |
| `<task>/runs/<slug>/review-pi.log` | `<task>/runs/groups/<slug>/attempt-<NN>/review-pi.log` |
| `<task>/runs/<slug>/audit/<runId>.json` | `<task>/audit/groups/<slug>/attempt-<NN>/<runId>.json` |

### 3.4 Repo 重试

- 每次尝试独占 `attempt-<NN>`（`01` 起，两位零填充）。
- `job.json` 的组条目新增：
  ```jsonc
  {
    "index": 1,
    "key": "service/cmd",
    "slug": "g001-service-cmd",
    "status": "done",
    "attempts": 2,
    "currentAttempt": 2,
    "runId": "<胜出尝试的 runId>",
    "attemptRuns": [
      { "attempt": 1, "runId": "...", "status": "failed", "error": "..." },
      { "attempt": 2, "runId": "...", "status": "done" }
    ]
  }
  ```
- 失败尝试的 `run.json` / 审计 / 转录保留在各自的 `attempt-<NN>/`，不再成为孤儿。
- `--resume` 读取 `currentAttempt` 指向的目录；若 `currentAttempt` 缺失，取最大的已完成尝试。

### 3.5 任务级记录与聚合审计

Repo 新增两个索引文件（MR 已有对应物）：

`<task>/runs/run.json`：

```jsonc
{
  "layoutVersion": 2,
  "source": "repo-scan",
  "caseId": "<taskId>",
  "model": "...",
  "completedAt": "...",
  "resultPath": "repo-review-result.json",
  "groups": [
    {
      "index": 1,
      "key": "service/cmd",
      "slug": "g001-service-cmd",
      "attempt": 2,
      "runId": "...",
      "files": 1,
      "chars": 1234,
      "status": "done",
      "usage": { "...": "..." },
      "rounds": 1,
      "toolCalls": 6,
      "transcriptFile": "groups/g001-service-cmd/attempt-02/session-....json",
      "auditFile": "groups/g001-service-cmd/attempt-02/<runId>.json",
      "recordFile": "groups/g001-service-cmd/attempt-02/run.json"
    }
  ],
  "findings": [ "...合并后的 Finding..." ],
  "usage": { "...": "..." }
}
```

> `transcriptFile` 相对 `<task>/runs`，`auditFile` 相对 `<task>/audit`——与 MR `ShardRecord` 的口径一致。

`<task>/audit/<aggRunId>.json`：与 MR 聚合审计同形，新增 `groups[]`（index / files / chars / filePaths / runId / status / usage / rounds / toolCalls）。`aggRunId` 取第一个已执行组的 `runId`；若一组都没执行，用任务开始时间生成一个稳定 id 并只写 `groups: []`。

## 3.6 任务根控制文件与缓存（仅 Repo）

| 文件 | 是什么 | 建议位置 | 是否保留 | PR 是否需要 |
|---|---|---|---|---|
| `job.json` | 全仓任务的续跑 / 组状态账本：jobId、snapshot/config/plan 哈希、组状态、attempts、spentTokens | `<task>/state/job.json`（过渡期可留根） | 是（`--resume` / `clean` 依赖） | **否**：PR 无 `--resume`、无分组计划 |
| `repo-review-result.json` | 全仓聚合结果：inventory、group 状态、coverage、skippedFiles、errors、historyTips | 过渡期留根作为兼容视图；`run.json` 吸收这些字段后移除 | **仅兼容期**：它已不承担 findings 真源，技术上可被 `run.json` + `reviews_all` + `reviews_submit` + 审计取代 | **否**：PR 的聚合结果是任务级两份意见文件 + stdout |
| `repo-spike-result.json` | 旧命令名 `repo-spike` 的兼容副本，无独特内容 | 根 | **建议立即停写**；仅在确有旧脚本时保留一个 minor | **否**：纯兼容 |
| `history-tips-verdicts.json` | 历史意见失效判定的**缓存**（按 tipsId 复用，续跑不重复烧 token） | `<task>/state/`（**不适合 `runs/`**：它是缓存，不是运行输出） | 是（功能启用时） | **否**：该功能只属于全仓扫描 |
| `history-tips-invalidation.json` | 失效检查的**结果 sidecar**（summary + 逐条明细） | `<task>/runs/`（它是输出，不是状态） | 是（功能启用时） | **否** |

结论：

- `repo-spike-result.json`：没有独特信息，**没有必要保留**；一个 minor 的兼容写只是为了旧脚本，之后删除。
- `repo-review-result.json`：技术上可以被 `run.json`（groups / inventory / coverage / errors）+ `reviews_all` + `reviews_submit` + 聚合审计取代；但它是已文档化的对外契约，建议**一个 minor 内保留为兼容视图**，随后移除。移除前必须确认 `run.json` 已承载 `files` / `skippedFiles` / `coverage` / `errors`。
- `history-tips-verdicts.json` 放 `runs/` **不合适**：它是可重建的缓存，和 `job.json` 一样属于状态，应进 `<task>/state/`。
- `history-tips-invalidation.json` 放 `runs/` **合适**：它是本次运行的结果报告；若要和缓存放一起，可用 `<task>/state/history-tips/`，但语义上不如 `runs/` 准确。

这些文件**都不纳入 PR 输出**。统一的是共享概念（意见、run 记录、audit、stats），不是把 Repo 的控制文件复制给 PR。

## 3.7 文件命名规则（2026-12-14 讨论）

现状不是随机混用，而是两族：

| 族 | 命名 | 现有文件 |
|---|---|---|
| 意见文档（findings / 测评视图） | `reviews_` 前缀 + 下划线 | `reviews_all.json`、`reviews_submit.json`、`reviews_eval.json` |
| 运行 / 过程文件 | kebab-case（连字符） | `review-pi.log`、`review-stats.json`、`review-result.json`、`request-timeline.jsonl`、`repo-review-result.json`、`history-tips-*.json`、`session-<runId>.json`、`opencode-trace/` |
| 短记录 | 无分隔 | `run.json`、`job.json`、`mcp.json` |

建议把这条规则固定下来：

- `reviews_*`（下划线）只用于**意见文档**；
- 其余产物用 **kebab-case**；
- 短记录保持单词名；
- 目录用 kebab-case。

因此 `review-stats.json` **不需要改成** `review_stats.json`：它是运行统计，不是意见文档。若不想带 `review-` 前缀，更一致的改法是 `stats.json`（与 `run.json` / `job.json` / `mcp.json` 同族），而不是 `review_stats.json`。

如果坚持全仓只用一种分隔符：

- **全 kebab-case**（推荐，文件更少）：`reviews_all.json` → `reviews-all.json`、`reviews_eval.json` → `reviews-eval.json`、`reviews_submit.json` → `reviews-submit.json`。代价是破坏 `reviews_all.json` 的既有契约，需要一个 minor 的双写别名。
- **全下划线**（不推荐）：还要改 `review-pi.log` → `review_pi.log`、`repo-review-result.json` → `repo_review_result.json`、`request-timeline.jsonl` → `request_timeline.jsonl`、`session-<runId>.json` → `session_<runId>.json`、`.review-pi-session.json` → `.review_pi_session.json`、`opencode-trace` → `opencode_trace` 等，触及产品名 `review-pi`，收益低。

## 4. 统计口径

`<task>/runs/review-stats.json` 的所有 `runs[]` 路径统一相对 `<task>`：

| 场景 | `runDir` | `recordPath` | `auditPath` |
|---|---|---|---|
| MR 单遍 | `runs` | `runs/run.json` | `audit/<runId>.json` |
| MR 分片 | `runs/shards/sNN/run-<ts>` | `runs/run.json` | `audit/shards/sNN/run-<ts>/<runId>.json` |
| Repo 组 | `runs/groups/<slug>/attempt-<NN>` | `runs/groups/<slug>/attempt-<NN>/run.json` | `audit/groups/<slug>/attempt-<NN>/<runId>.json` |

`kind` 取值保持 `single` / `shard` / `group`；`attempt` 字段继续用于 Repo 组。

## 4.1 两份权威意见文件（2026-12-14 决策方向）

MR 与 Repo 统一为两份「意见」文件，其他文件只承担元数据 / 排障：

| 文件 | 语义 | 过滤 | 作用域 |
|---|---|---|---|
| `reviews_all.json` | **过滤前全部意见**（全量真源，带 `shard` / `group` / `attempt` 来源） | 无 | 任务级 |
| `reviews_submit.json` | **过滤后、逐文件上报集**（带 `shard` / `group`） | 共享过滤管线 | 任务级 |
| `repo-review-result.json` | 运行元数据 + 覆盖 + 组状态 | — | 任务级（不承担 findings 真源） |
| `mcp.json` | 原始 tool 调用日志 | — | 任务级（排障，不稳定契约） |
| `reviews_eval.json` | **本地过滤口径的测评视图**（genericReview + 置信度 + 严重级；`code` 不可读仍保留） | 本地过滤链 | 任务级；PR / Repo 都产 |

> 单元目录（MR 片 / Repo 组）不再放意见副本；`run.json` 与审计是运行记录，不作为意见真源。按 D10，`run.json.baseline.findings` 与审计 `findings` **暂时保留全量**；去重 / 审计瘦身留作后续。

### 共享过滤管线（两种模式必须一致）

```text
all findings
  → genericReview 抑制
  → 置信度阈值（limits.confidence.min）
  → 严重级阈值（limits.severity.min）
  → 片 / 组归属
  → filePath 规范化
  → 源码行可读
  → 每文件去重 → 逐文件上报
```

现状缺口：Repo 上报链没有置信度 / 严重级过滤（`full-repo-report.ts:32-39`），MR 有（`shard-report.ts:101-112`）。统一 `reviews_submit.json` 之前必须先补齐，否则两种模式的「过滤后」不可比。

### `reviews_submit.json` 形状（草案）

```jsonc
{
  "schemaVersion": 1,
  "generatedAt": "…",
  "mode": "mr" | "repo",
  "taskId": "…",
  "runId": "…",
  "reviewsAllPath": "reviews_all.json",
  "transport": { "kind": "mcp", "enabled": true } | { "kind": "none" },
  "filters": { "confidenceMin": 0.5, "severityMin": "P3", "genericReview": true },
  "files": [
    {
      "filePath": "src/a.ts",
      "shard": 1,            // MR 分片：片号（目录 sNN 的 N）；单遍省略
      "group": "g001-…",     // Repo：组目录 slug（与 runs/groups/<slug> 同名）；MR 省略
      "attempt": 1,          // Repo：重试序号（目录 attempt-<NN>）；可省略
      "reviewTips": [ /* 12 键 ReviewTipLike，与 reviews_tips_zh.json 同形；MCP 报文是它的 8 字段投影 */ ],
      "ok": true,
      "reason": null
    }
  ],
  "summary": { "files": 3, "tips": 5, "filesFailed": 0 },
  "excluded": [            // 可选：为什么没上报（保留差集可解释性）
    { "findingId": "F003", "reason": "below-confidence" }
  ]
}
```

- `shard` / `group` / `attempt` 是**来源字段**：片 / 组级 `reviews_submit.json` 已取消，任务级文件必须能回答「这条上报属于哪一片 / 哪一组」。
- 空 `reviewTips` 的文件也要保留（「已检视、无问题」的覆盖登记）。
- MCP 关闭时仍写：`transport.kind = "none"`、`ok = false` / `delivered = false`，表示「本应上报但未投递」。
- 必须从同一个上报循环采集（MR `reportShardFindings`、Repo `reportFullRepoBatch`），不得另写推导。

### `reviews_submit.json` 字段清单

**顶层**

| 字段 | 类型 | 说明 |
|---|---|---|
| `schemaVersion` | number | 1 |
| `generatedAt` | string | ISO 时间 |
| `mode` | `"mr" \| "repo"` | |
| `taskId` | string | |
| `runId` | string | 聚合 runId |
| `reviewsAllPath` | string | 相对路径，如 `"reviews_all.json"` |
| `transport` | object | `{ "kind": "mcp", "enabled": true }` 或 `{ "kind": "none" }` |
| `filters` | object | `confidenceMin` / `severityMin` / `genericReview` |
| `files` | FileEntry[] | 逐文件上报集 |
| `summary` | object | `files` / `tips` / `filesFailed` |
| `excluded` | Excluded[] | 可选；未上报原因 |

**FileEntry**

| 字段 | 类型 | 与旧 tips 文件组的关系 |
|---|---|---|
| `filePath` | string | 旧字段，保留 |
| `reviewTips` | ReviewTip[] | 旧字段，保留 |
| `shard` | number? | 新增：MR 片号 |
| `group` | string? | 新增：Repo 组 slug |
| `attempt` | number? | 新增：Repo 重试序号 |
| `ok` | boolean | 新增：实际投递结果 |
| `reason` | string \| null | 新增：失败原因 |

**ReviewTip：旧 tips 的 12 个字段必须全在，类型不变**

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | finding id；submit 中必须存在 |
| `code` | string | 源码行；不可读时为空串（通常该条会进 `excluded`） |
| `review` | string | 四段式 Markdown |
| `suggestion` | string | 四段式 Markdown |
| `category` | string | 中文七类 |
| `subcategory` | string | |
| `severity` | string | Fatal / Major / Minor / Suggestion |
| `level` | string | 与 `severity` 同值 |
| `ruleId` | string | 空串 = 无 |
| `lineNum` | number | **数字**，不是 MCP 的字符串 |
| `source` | string | `rule-reviewer` / `flow-reviewer` / `common-reviewer` |
| `confidence` | string | High / Medium / Low |
| `skillName` | string? | 新增可选：流程 Skill 发现者；规则 Skill 发现时为本次第一个流程 Skill（ADR-0144） |
| `ruleSkillName` | string? | 新增可选：规则 Skill 发现者；流程 / 主会话发现时缺席 |
| `mergeKey` | string? | 新增可选：内容键 `(file,line,title)`，便于与 `reviews_all` join |

规则：**只增不删**。旧 tips 的 12 个 tip 字段、文件组的 `filePath` / `reviewTips` 全部保留；`shard` / `group` / `attempt` / `ok` / `reason` 是新增。顶层从数组变为对象，兼容方式见下一节。

### 测评文件 `reviews_eval.json`（原 `reviews_tips_zh.json`）

文件名改为 `reviews_eval.json`，明确它是**测评输入视图**。格式不变：顶层数组，元素为 `{ filePath, reviewTips: ReviewTipLike[] }`；单条 tip = **12 个必选键 + 2 个可选 skill 归属键**：

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | finding id，如 `F001` |
| `code` | string | 单行源码 |
| `review` | string | 四段式 Markdown |
| `suggestion` | string | 四段式 Markdown |
| `category` | string | 中文七类 |
| `subcategory` | string | |
| `severity` | string | Fatal / Major / Minor / Suggestion |
| `level` | string | 与 `severity` 同值 |
| `ruleId` | string | 空串 = 无 |
| `lineNum` | number | 行号 |
| `source` | string | rule-reviewer / flow-reviewer / common-reviewer |
| `confidence` | string | High / Medium / Low |
| `skillName` | string? | 可选：流程 Skill 发现者（ADR-0144/0145） |
| `ruleSkillName` | string? | 可选：规则 Skill 发现者 |

eval 视图保留 12 个必选键，并可选带上 `skillName` / `ruleSkillName`（与 `reviews_all.json` 的 ADR-0145 归属一致）。其余 submit-only 字段（`shard` / `group` / `attempt` / `ok` / `reason` / `mergeKey`）**不进入** eval 视图。

兼容性：如果测评端是严格 schema（不允许额外键），投影时只取 12 键；skill 归属从 `reviews_submit.json` / `reviews_all.json` 取。

`reviews_submit.json` 的兼容要求：

- `reviewTips` 必须复用同一个 `ReviewTipLike` **12 键**，**不是** MCP 报文的 8 字段；这样 tip 对象逐字段相同。
- 文件条目是 `filePath` + `reviewTips` 的**超集**：额外带 `shard` / `group` / `attempt` / `ok` / `reason`；忽略未知键的读者仍可读。
- 顶层信封不同：测评文件是数组，submit 是带 `files` 的对象。

生成方式（本地过滤口径）：

```text
reviews_eval.json =
  findings
    .filter(genericReview not suppressed)
    .filter(confidence >= limits.confidence.min)
    .filter(severity >= limits.severity.min)
    → 12-key tip (code may be "" when the source line is unreadable)
```

`TIP_EVAL_KEYS` = 12 个必选键 + `skillName` + `ruleSkillName`；严格测评端可改为 12 键。

口径：**本地过滤口径**（与旧 `reviews_tips_zh.json` 一致，只多了可选 skill 归属）。

- `reviews_eval.json` 不是 `reviews_submit.json` 的投影；`code` 不可读的意见仍保留在
  eval（`code: ""`），但不进入实际投递；差异由 submit 的 `excluded[]` 解释；
- `reviews_eval.json` **PR / Repo 都产**，路径统一为 `<task>/runs/reviews_eval.json`；
- 不论有没有意见都写：无意见时写 `[]`，测评系统不会遇到“文件时有时无”；
- PR 的 cwd `review-result.json` 写同内容副本；Repo 不写 cwd；
- 实际提交集用于交付审计，不作为测评基线——避免快照缺文件 / 行号越界等环境问题
  被误读成“模型少报了意见”。

### 兼容与退场

- `reviews_eval.json`：测评契约，按本地过滤口径产出，PR / Repo 都写。
- `reviews_tips_zh.json`：**已停写**（Phase 6）；写入时 best-effort 清理旧任务残留。
- `repo-review-result.json`：保留名字与位置；过渡期允许继续内嵌 `findings`，后续版本移除并改为 `reviewsPath` / `reviewsSubmitPath` 引用。

## 5. 兼容与迁移

- **写**：新运行一律写新布局；`job.json` 与任务级 `run.json` 带 `layoutVersion: 2`。
- **读**（Phase 6 后）：只认新布局 `runs/groups/<slug>/attempt-*/...`、
  `runs/shards/sNN/run-*/...`；旧 `runs/<slug>/runs`、`runs/shards/attempt-*/sNN`
  不再读取。
- **export**：Repo 只读任务级 `runs/run.json.groups[]`；无任务级 `run.json` 的旧任务
  报人话错误。
- **不迁移**：不对旧任务目录做原地搬迁；旧任务需要时用旧版本读取或重跑。
- **清理**：`clean` 已按 `runs/` 递归扫描 session，无需改删除逻辑；`--only-logs` 保留 `run.json` / `reviews_*` / `audit` 的语义不变。
- **移除计划**：已完成旧路径读取与 `repo-spike-result.json` 的移除（Phase 6）；
  `repo-review-result.json` 在 `run.json` 承载 `files` / `skippedFiles` / `coverage` /
  `errors` 后移除；`reviews_eval.json` 待测评端直接读 `reviews_submit.json` 后退场。

## 6. 实施阶段（文件级）

### Phase 0 · 冻结契约（已完成）

- ADR-0152：`docs/adr/0152-output-layout-and-opinion-files.md`。
- golden tree：`packages/review-pi/src/run/output-layout.golden.test.ts`；MR 单遍 / 分片断言当前布局，Repo 目标用 `test.fails` 标记（Phase 2 转正）。

### Phase 1 · 共享意见管线（`reviews_all` / `reviews_submit`）

- 抽出共享过滤谓词（genericReview → 置信度 → 严重级 → 片/组归属 → filePath → 源码行）与共享 submit 采集器 / eval 投影，MR `shard-report.ts` 与 Repo `full-repo-report.ts` 共用。
- 补齐 Repo 的置信度 / 严重级过滤（D9）。
- MR / Repo 只在**任务级**写：
  - `reviews_all.json`（复用现有信封，过滤前全量，每条带 `shard` / `group` / `attempt` 来源）；
  - `reviews_submit.json`（过滤后逐文件上报集，带 `shard` / `group`、空 tips 文件、`ok` / `reason` 与 `excluded[]`）。
- 删除片 / 组级 `reviews_all.json` 副本；如确有消费方，保留一个 minor 的只读兼容。
- `reviews_eval.json` 新增（本地过滤口径，code 可空）；旧名 `reviews_tips_zh.json` 一个 minor 内双写同内容。
- 测试：过滤链单测 + `reviews_submit` 形状 golden + MCP 关闭时仍产出。
- 文档：`skills/review-pi/references/output-contract.md`、设计文档 6.2。

### Phase 2 · 显式单元布局（核心，已完成）

- `packages/review-pi/src/run/pass-runner.ts`
  - MR 分片目录改为 `<task>/runs/shards/sNN/run-<entryTs>/`，审计同步为 `<task>/audit/shards/sNN/run-<entryTs>/<runId>.json`。
  - `ShardRecord.transcriptFile` / `auditFile` 的相对路径同步。
- `packages/review-pi/src/observability/run-stats.ts`
  - `attemptOf()` 的匹配从 `shards/attempt-…/sNN` 改为 `shards/sNN/run-…`；`runs[]` 的 `runDir` 同步。
- `packages/review-pi/src/run/review-run.ts`
  - `ReviewRunInput` 增加可选 `runDir` / `auditDir`。
  - `buildRunContext` 优先使用显式目录，否则沿用 `runDirPath` / `auditDirPath`。
  - `persistRunRecord` 改为写 `path.join(context.runsDir, "run.json")`（不再从 `runsRoot` 推）。
- `packages/review-pi/src/repo-spike/run.ts`
  - 组根改为 `<out>/runs/groups/<slug>`；尝试目录 `attempt-<NN>`。
  - `runDir = <out>/runs/groups/<slug>/attempt-<NN>`。
  - `auditDir = <out>/audit/groups/<slug>/attempt-<NN>`。
  - 传给 `runReviewOutcome` 时使用显式目录。
- `packages/review-pi/src/repo-spike/job.ts`
  - `readDoneGroup` / `recordPath` / `reviewsPath` 改新路径；新增 `attemptRuns`。
- `packages/review-pi/src/repo-spike/output.ts`
  - 新增 `groupRunDir(outDir, slug, attempt)` / `groupAuditDir(...)` 单点 helper。
- 测试：`repo-spike/run.test.ts`、`job.test.ts`、`cli/bin.process.test.ts` 的路径断言。
- 文档：`docs/design/全仓扫描-方案与契约.md` 6.2、`docs/检视全链路方案.html` 11.5、`skills/review-pi/references/output-contract.md`。

### Phase 3 · 任务级记录与 export（已完成）

- `run/run-record.ts`：`RunRecord` 增加 `groups?`；`RunAudit` / `audit-writer.ts` 增加 `groups?`。
- `repo-spike/run.ts`：所有组结束后组装任务级 `runs/run.json` + `audit/<aggRunId>.json` + `runs/reviews_all.json`（带 `group` / `attempt` 来源）；组目录停写意见副本。
- 片级 `reviews_all.json` 同步停写（`persistReviews` 开关）；任务级聚合文件带 `shard` 来源。
- `cli/repo-spike-command.ts`：Repo 收尾调用 `writeRunTrace(<task>/runs, artifacts)`（与 MR 同形）。
- `export/session-export.ts`：支持 `groups[]` 与旧 `job.json`；补 Repo 进程测试。

### Phase 4 · 重试尝试目录（已完成）

- 重试循环使用 `attempt-<NN>`；失败尝试不覆盖（Phase 2 已落地）。
- `job.json` 增加 `attemptRuns` / `currentAttempt`；resume 读取规则（Phase 2 已落地）。
- `run-stats.ts` 的 `runs[]` 增加 `attempt`：MR 分片为执行实例 `run-<entryTs>`，
  Repo 组为胜出尝试序号（1-based；未执行组省键）；测试覆盖
  「第 1 次失败、第 2 次成功」与 resume 读 `currentAttempt`。

### Phase 5 · 统计口径（已完成）

- `run-stats.ts`：MR / Repo 全部路径改为相对 `<task>`；MR 单遍 `runDir="runs"`，
  分片 `runs/shards/sNN/run-<ts>`，Repo 组补 `runs/groups/<slug>/attempt-<NN>`。
- 更新 `review-stats.json` 的字段说明与消费方示例（仓库结构文档）。
- 测试断言每个相对路径都能从 `<task>` 解析到真实文件（单测三场景 + CLI 分片
  / Repo golden）。

### Phase 6 · 兼容清理（已完成，2026-12-14）

- 移除旧布局读取：`readDoneGroup` / `readGroupStats` 不再回落
  `runs/<slug>/runs`；`run-stats.attemptOf` 不再识别 `shards/attempt-…/sNN`；
  `export --taskId` 不再用 `job.json` 兼容无任务级 `run.json` 的旧 Repo 任务。
- 停写 `repo-spike-result.json`（`repo-spike-plan.json` 保留为 dry-run 计划别名）。
- 停写 `reviews_tips_zh.json`：任务级只产 `reviews_eval.json`；写入时 best-effort
  清除旧名残留（runs 目录与 cwd）。
- **保留** `reviews_eval.json`：测评端尚未确认直接读 `reviews_submit.json`，
  移除条件未满足；待测评迁移后单独退场。
- **保留** `--out` 与 MR `attempt` 命名：`--out` 仍是显式任务目录覆盖入口；
  MR 执行实例目录已是 `run-<entryTs>`，`review-stats.runs[].attempt` 只作为
  既有统计字段保留，不做破坏性改名。
- 测试：旧布局 / 旧名 / 兼容副本断言改为「不存在」或人话报错。

## 7. 测试与验收

- **golden tree**：一个测试枚举下列场景的完整文件集合，逐路径断言：
  1. MR 单遍；
  2. MR 2 片；
  3. Repo 1 组；
  4. Repo 2 组 + 第 1 组一次重试。
- **不变量断言**：无 `runs/runs`；每个单元审计位于 `audit/<kind>/<unit>/`；任务级 `runs/run.json` / `audit/<aggRunId>.json` 存在。
- **意见文件**：`reviews_all.json` 的 findings 数 = 过滤前全量，且每条带 `shard` / `group` / `attempt` 来源；`reviews_submit.json` 的 tips 数 = 过滤后逐文件上报集，`excluded[]` 能解释差集；空 tips 文件保留；MCP 关闭时仍产出（`transport: none`）。
- **无中间副本**：片 / 组目录不存在 `reviews_all.json` / `reviews_submit.json`；两处意见只能从任务级两份文件取。
- **过滤一致性**：同一 fixture / 同一阈值下，MR 与 Repo 对同一条 finding 的置信度、严重级、genericReview 判定一致（含 Repo 补齐阈值后的回归）。
- **测评视图**：`reviews_eval.json` = 本地过滤口径（不要求 `code` 可读），与 submit 的差异由 `excluded[]` 解释；无意见时写 `[]`；旧名 `reviews_tips_zh.json` 不再产出。
- **export**：`review-pi export --taskId <repo-task> --tasks-dir <root>` 返回各组主转录；旧布局任务仍可导出。
- **真实运行**：MR 2 片（`split.maxFilesPerShard=1`, `concurrency=2`）；Repo 2 组（`bench` 或 `multilang`，含一次注入的重试）。
- **门禁**：`pnpm test`、`pnpm typecheck`、`pnpm build:dist`；涉及提示词 / 工具 schema 时另跑 `pnpm test:replay`。

## 8. 开放决策

| ID | 决策 | 建议 |
|---|---|---|
| D1 | Repo 是否产测评视图 | **产** `reviews_eval.json`（本地过滤口径），与 PR 同路径同格式；旧名 `reviews_tips_zh.json` 已在 Phase 6 停写。同步修正设计文档里「组内有 tips」的旧描述 |
| D2 | Repo 聚合结果位置与命名 | **不改名**为 `reviews_all.json`（与 findings 封装 schema 不同）；保留 `<task>/repo-review-result.json` 作为元数据/覆盖/组状态的对外契约，未来移除其中内嵌的 `findings`，改为引用 `reviews_all.json` / `reviews_submit.json` |
| D3 | `--out` | 一个 minor 内保留；随后与 `--tasks-dir` / `--taskId` 对齐并弃用 |
| D4 | MR 执行实例命名 | 统一为 `run-<entryTs>`（一次 CLI 调用，所有片共享），不再叫 `attempt`；Repo 保留 `attempt-<NN>` 表示单组重试 |
| D5 | MR 片是否也写片内 `run.json` | 不写；片记录继续只存在于任务级 `run.json.shards[]`，避免双写漂移 |
| D6 | 旧布局兼容窗口 | 一个 minor；下个大版本移除 |
| D7 | `reviews_all` / `reviews_submit` 双文件模型 | **已定方向**：`reviews_all` = 过滤前全量（带 `shard` / `group` / `attempt` 来源）；`reviews_submit` = 过滤后逐文件上报集（带 `shard` / `group`、`ok` / `reason`、`excluded[]`）；两种模式都只在**任务级**各一份；MCP 关闭时仍写（`transport: none`） |
| D8 | `reviews_eval.json` / 旧名退场 | 新名 `reviews_eval.json` 为测评契约；旧名 `reviews_tips_zh.json` 已在 Phase 6 停写；最终测评直接读 `reviews_submit.json` 后退场 eval，cwd `review-result.json` 改为 submit 副本 |
| D9 | Repo 置信度/严重级过滤缺失 | 纳入本项目的「共享过滤管线」阶段；若只想修缺陷不改布局，可拆成独立缺陷票（会影响 Repo MCP 上报内容） |
| D10 | `run.json` / 审计里的 findings 快照 | **暂时保留全量**（`run.json.baseline.findings` 与审计 `findings`）；去重 / 审计瘦身留作后续版本，不影响两份意见文件的权威性 |
| D11 | 单元目录形状 | **已定**：统一为 `runs/<kind>/<unit>/<execution>/`——MR `shards/sNN/run-<entryTs>`，Repo `groups/gNNN-<slug>/attempt-<NN>`；审计树镜像。MR 分片路径随 layout v2 一起改，旧路径读兼容一个 minor |
| D12 | `repo-review-result.json` / `repo-spike-result.json` 退场 | `repo-spike-result.json` **立即停写**（无独特内容，旧脚本兼容一个 minor）；`repo-review-result.json` 一个 minor 内保留为兼容视图，`run.json` 吸收 `files` / `skippedFiles` / `coverage` / `errors` 后移除 |
| D13 | `history-tips-*` 位置 | `history-tips-verdicts.json` 是缓存 → `<task>/state/`；`history-tips-invalidation.json` 是结果 → `<task>/runs/`。二者都不进 PR |
| D14 | 文件命名分隔符 | **建议保留语义分族**：`reviews_*` 下划线（意见文档），其余 kebab-case，短记录无分隔。`review-stats.json` 不改 `review_stats.json`；若要去前缀，改 `stats.json`。全量统一只在 major 做，优先 kebab-case |
| D15 | 测评系统兼容 | **本地过滤口径**：`reviews_submit.json.reviewTips` 固定 12 键 + 可选 `skillName` / `ruleSkillName`；`reviews_eval.json` = genericReview + 置信度 + 严重级过滤后的 12 键视图（`code` 不可读仍保留），**不等于** submit 投影；PR / Repo 都产在 `<task>/runs/`，无意见写 `[]`；严格 schema 的测评端只取 12 键；旧名 `reviews_tips_zh.json` 已停写；实际提交集只用于交付审计 |

## 9. 明确不做

- 不改检视行为、findings、MCP 报文、stdout、退出码。
- 不重命名 `reviews_all.json` / `repo-review-result.json`。
- 不做旧任务目录的自动迁移。
- 不在 0.7.4 分支落地。
