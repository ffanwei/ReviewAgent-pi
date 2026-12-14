# 0152. 输出布局统一：任务级双树与三份意见文件

**状态**：已接受（2026-12-14）
**关联**：[ADR-0032](0032-run-artifact-layout.md)（run 产物布局）、[ADR-0033](0033-task-id-decides-output-root.md)（taskId 决定输出根）、[ADR-0039](0039-sharded-review-for-large-mrs.md)（分片）、[ADR-0054](0054-mcp-business-call-log.md) / [ADR-0134](0134-repo-review-mcp-call-log.md)（`mcp.json`）、[ADR-0088](0088-run-artifact-layout-single-source.md)（布局单源）、[ADR-0144](0144-flow-skill-vs-rule-skill-and-mcp-attribution.md) / [ADR-0145](0145-reviews-all-skill-attribution.md)（skill 归属）
**范围**：MR 检视（`review`）与全仓检视（`repo-review`）的产物目录、意见文件、命名与统计相对路径。不改检视提示词、findings 内容、MCP 业务字段、stdout 结构与退出码。Repo 补置信度 / 严重级过滤属于上报口径变更（见决策 4）。

## Context

MR 与 Repo 共享 `<runsRoot>/{runs,audit}` 内核（ADR-0032），但分片 / 分组各自派生了一套布局：

- **MR 分片**：`runs/shards/attempt-<entryTs>/sNN/` 与 `audit/shards/attempt-<entryTs>/sNN/`，任务级 `run.json` / `reviews_all.json` / `reviews_tips_zh.json`。
- **Repo 分组**：`runs/<slug>/runs/...` 与 `runs/<slug>/audit/...`；任务根只有 `job.json`，没有任务级 `run.json` / 聚合审计；`export --taskId` 对 Repo 任务不可用。

由此产生的实际问题：

1. 路径出现 `runs/runs`，审计不在任务级 `audit/` 下；
2. 下游要按模式写两套「找单元目录 / 找审计」规则；
3. 同一批意见最多存在 5 份副本（片/组 `reviews_all`、`run.json.baseline.findings`、审计 `findings`、tips、`mcp.json`），合并逻辑变化时无法判断哪份权威；
4. 测评系统读 `reviews_tips_zh.json`（顶层数组 + 12 键 tip），与新的 submit 口径没有明确边界；
5. Repo 组重试复用同一目录，`run.json` 被覆盖、旧审计 / 转录成为孤儿。

## Decision

### 1. 任务级双树

一个任务根下只保留两棵产物树：

```text
<task>/
├── runs/
└── audit/
```

`job.json`、`repo-review-result.json` 等控制 / 兼容文件留在任务根；可重建的状态与缓存进 `state/`。

### 2. 单元布局

统一为 `runs/<kind>/<unit>/<execution>/`，审计同构：

| 模式 | 数据 | 审计 |
|---|---|---|
| MR 分片 | `runs/shards/sNN/run-<entryTs>/` | `audit/shards/sNN/run-<entryTs>/<runId>.json` |
| Repo 分组 | `runs/groups/gNNN-<slug>/attempt-<NN>/` | `audit/groups/gNNN-<slug>/attempt-<NN>/<runId>.json` |

- MR 的 `run-<entryTs>` = 一次 CLI 调用（所有片共享），不是片重试序号；
- Repo 的 `attempt-<NN>` = 单组重试；
- 片 / 组目录不再放意见副本。

### 3. 三份意见文件（任务级）

| 文件 | 语义 |
|---|---|
| `runs/reviews_all.json` | 过滤前全量真源；每条 finding 带 `shard` / `group` / `attempt` 来源；skill 归属沿用 ADR-0145 |
| `runs/reviews_submit.json` | **实际逐文件投递结果**；对象信封 + `files[]` + `ok` / `reason` / `excluded[]` |
| `runs/reviews_eval.json` | **本地过滤口径的测评视图**（genericReview + 置信度 + 严重级）；顶层数组 + 12 键 tip |

- `reviews_submit.json` 的 `reviewTips` 复用 `ReviewTipLike` 12 键，**不是** MCP 报文的 8 字段；MCP 报文是它的投影；
- `reviews_eval.json` 只取 12 个必选键 + 可选 `skillName` / `ruleSkillName`，与旧 `reviews_tips_zh.json` 同形；
- `reviews_eval.json` **不是** submit 的投影：源码行读不到（`code: ""`）的意见仍保留在 eval，
  但不进入实际投递；差异由 `reviews_submit.json.excluded[]`（`code-unreadable` 等）解释；
- 这样 eval 反映模型产出的合格意见，不受快照完整度 / MCP 传输影响；submit 保持交付审计语义；
- `reviews_tips_zh.json` 作为旧名别名双写一个 minor，随后删除；
- 无意见时 `reviews_eval.json` 写 `[]`；
- PR 与 Repo 都产三份文件，路径一致。

测评口径保持「本地过滤后的合格意见」（相对旧 `reviews_tips_zh.json` 只多了可选 skill 归属）；
实际提交集用于交付审计，不直接作为测评基线。

### 4. 共享过滤管线

MR 与 Repo 共用同一条链路：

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

现状 Repo 上报链没有置信度 / 严重级过滤；本次补齐。该变更会减少低置信 / 低严重级意见的 MCP 上报，属于有意行为变更。

### 5. Repo 控制 / 状态 / 缓存

| 文件 | 位置 | 说明 |
|---|---|---|
| `job.json` | `state/` | 续跑 / 组状态 |
| `history-tips-verdicts.json` | `state/` | 失效判定缓存（可重建） |
| `history-tips-invalidation.json` | `runs/` | 失效检查结果 |
| `repo-review-result.json` | 任务根 | 兼容视图；`run.json` 吸收 `files` / `skippedFiles` / `coverage` / `errors` 后移除 |
| `repo-spike-result.json` | — | 停写；旧脚本兼容一个 minor |

Repo 新增任务级 `runs/run.json`（`groups[]` 索引）与 `audit/<aggRunId>.json`（`groups[]` 聚合审计），并补 `runs/opencode-trace/`；`export` 增加 Repo 分支。

### 6. 命名

- 意见文档 / 测评视图：`reviews_` + 下划线（`reviews_all.json`、`reviews_submit.json`、`reviews_eval.json`）；
- 运行 / 过程文件：kebab-case（`review-pi.log`、`review-stats.json`、`request-timeline.jsonl`、`session-<runId>.json`）；
- 短记录：无分隔（`run.json`、`job.json`、`mcp.json`）；
- 目录：kebab-case（`opencode-trace/`）。

`review-stats.json` 保持 kebab-case，不改 `review_stats.json`。

### 7. 统计与记录

- `review-stats.json` 的所有 `runs[]` 相对路径统一相对 `<task>`；
- `run.json.baseline.findings` 与审计 `findings` **暂时保留全量**（D10）；意见真源仍是两份任务级意见文件，审计 / `run.json` 是运行记录。

### 8. 兼容与退场

- 新运行写新布局；`job.json` / 任务级 `run.json` 带 `layoutVersion: 2`；
- 旧路径只读兼容一个 minor：
  - MR：`runs/shards/attempt-<ts>/sNN/...`
  - Repo：`runs/<slug>/runs/...`、`runs/<slug>/audit/...`
- 旧任务目录不自动迁移；
- `reviews_tips_zh.json`、`reviews_eval.json`、`repo-review-result.json`、`repo-spike-result.json` 按上述窗口逐步移除；
- `--out` 暂时保留，后续与 `--tasks-dir` / `--taskId` 对齐。

## Consequences

- **破坏性路径变更**：Repo 组目录与 MR 分片路径都变；调用方需按兼容窗口迁移。
- **测评口径**：`reviews_eval.json` 保持“本地过滤后的合格意见”，`code` 不可读仍保留；
  与旧 `reviews_tips_zh.json` 的差异只在可选 skill 归属。（实际投递集另由
  `reviews_submit.json` 承担，不作为测评基线。）
- **Repo 上报变少**：置信度 / 严重级过滤补齐后，低分意见不再上报。
- **收益**：一套寻址规则；任务级记录 / 审计齐全；`export` 对 Repo 可用；意见副本收敛为两份权威文件。

## Alternatives

1. **Repo 结果改名 `reviews_all.json`**：否决。`repo-review-result.json` 是聚合结果（inventory / coverage / groups / errors），不是 findings 封装；同名会变成同名不同 schema。
2. **全 kebab-case 或全下划线**：否决。全 kebab 破坏 `reviews_all.json` 既有契约；全下划线还要改 `review-pi.log` 等产品名文件，收益低。
3. **保留片 / 组级意见副本**：否决。任务级两份文件带来源字段已足够，副本会重新引入漂移。

## References

- `.scratch/output-layout-unification/overview.md`：最终方案总览
- `.scratch/output-layout-unification/spec.md`：字段表与实施阶段
- `.scratch/output-layout-unification/issues/O-01-mr-repo-layout/discussion.md`：现状分析与讨论归档
