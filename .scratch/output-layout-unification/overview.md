# 最终方案总览：MR / Repo 产物统一

> 状态：Phase 5 已完成（`exp/output-layout`）；Phase 6（兼容清理）待开始
> 目标版本：0.7.5+ / 独立分支（0.7.4 不做）
> 完整细节：[spec.md](spec.md)
> 票据：[O-01](issues/O-01-mr-repo-layout/ticket.md) · 讨论：[discussion.md](issues/O-01-mr-repo-layout/discussion.md) · 总表：[map.md](map.md)

## 1. 命名规则

| 类型 | 规则 | 示例 |
|---|---|---|
| 意见文档 / 测评视图 | `reviews_` + 下划线 | `reviews_all.json`、`reviews_submit.json`、`reviews_eval.json` |
| 运行 / 过程文件 | kebab-case | `review-pi.log`、`review-stats.json`、`request-timeline.jsonl`、`session-<runId>.json` |
| 短记录 | 无分隔 | `run.json`、`job.json`、`mcp.json` |
| 目录 | kebab-case | `opencode-trace/` |

`review-stats.json` 保持 kebab-case，不改 `review_stats.json`。

## 2. 目录结构

### 2.1 PR 单遍

```text
<task>/
├── runs/
│   ├── run.json
│   ├── reviews_all.json
│   ├── reviews_submit.json
│   ├── reviews_eval.json
│   ├── reviews_tips_zh.json        # 临时别名，同 reviews_eval
│   ├── session-<runId>.json
│   ├── opencode/session-<runId>.json
│   ├── request-timeline.jsonl
│   ├── review-pi.log
│   ├── review-stats.json
│   ├── mcp.json
│   └── opencode-trace/
└── audit/
    └── <runId>.json
cwd：review-result.json（= reviews_eval 副本）、.review-pi-session.json
```

### 2.2 PR 分片

```text
<task>/
├── runs/
│   ├── run.json                    # shards[] 索引
│   ├── reviews_all.json            # 合并后，每条带 shard
│   ├── reviews_submit.json         # 合并后，每条带 shard
│   ├── reviews_eval.json           # 本地过滤口径
│   ├── reviews_tips_zh.json        # 临时别名
│   ├── review-pi.log
│   ├── review-stats.json
│   ├── mcp.json
│   ├── opencode-trace/
│   └── shards/
│       ├── s01/run-<entryTs>/
│       │   ├── session-<runId>.json
│       │   ├── opencode/session-<runId>.json
│       │   ├── request-timeline.jsonl
│       │   └── review-pi.log
│       └── s02/run-<entryTs>/...
└── audit/
    ├── <aggregateRunId>.json
    └── shards/s01/run-<entryTs>/<runId>.json
cwd：review-result.json、.review-pi-session.json
```

片级不再有 `reviews_all` / `reviews_submit` / `reviews_eval`。

### 2.3 Repo 分组（含重试）

```text
<task>/
├── repo-review-result.json         # 兼容视图；最终由 run.json 取代
├── state/
│   ├── job.json                    # 续跑 / 组状态
│   └── history-tips-verdicts.json  # 失效判定缓存
├── runs/
│   ├── run.json                    # groups[] 索引
│   ├── reviews_all.json            # 任务级合并，带 group/attempt
│   ├── reviews_submit.json         # 任务级逐文件上报，带 group
│   ├── reviews_eval.json           # 本地过滤口径
│   ├── reviews_tips_zh.json        # 临时别名
│   ├── history-tips-invalidation.json
│   ├── review-pi.log
│   ├── review-stats.json
│   ├── mcp.json
│   ├── opencode-trace/
│   └── groups/
│       └── g001-<slug>/
│           ├── attempt-01/
│           │   ├── run.json
│           │   ├── session-<runId>.json
│           │   ├── opencode/session-<runId>.json
│           │   ├── request-timeline.jsonl
│           │   └── review-pi.log
│           └── attempt-02/...
└── audit/
    ├── <aggRunId>.json
    └── groups/g001-<slug>/attempt-01/<runId>.json
```

Repo 没有 cwd 副产物；`repo-spike-result.json` 不再产出。

## 3. 意见文件

| 文件 | 位置 | 内容 |
|---|---|---|
| `reviews_all.json` | `<task>/runs/` | **过滤前全量真源**；每条带 `shard` / `group` / `attempt`；skill 归属 `skillName` / `ruleSkillName` / `ruleId` |
| `reviews_submit.json` | `<task>/runs/` | **过滤后逐文件上报集**；对象信封 + `files[]` + `ok` / `reason` / `excluded[]` |
| `reviews_eval.json` | `<task>/runs/` | **测评输入视图** = 本地过滤口径（genericReview + 置信度 + 严重级；`code` 可空）；顶层数组 + 12 必选键（+ 可选 skill 字段） |
| `reviews_tips_zh.json` | `<task>/runs/` | 旧名别名，与 eval 同内容；一个 minor 后删除 |

### `reviews_submit.json` 字段

**顶层**：`schemaVersion`、`generatedAt`、`mode`、`taskId`、`runId`、`reviewsAllPath`、`transport`、`filters`、`files`、`summary`、`excluded`。

**文件组**：`filePath`、`reviewTips`、`shard?`、`group?`、`attempt?`、`ok`、`reason`。

**Tip（12 必选 + 可选）**：

```text
id, code, review, suggestion, category, subcategory,
severity, level, ruleId, lineNum, source, confidence
skillName?, ruleSkillName?, mergeKey?
```

### `reviews_eval.json` Tip

```text
12 个必选键 + skillName? / ruleSkillName?
```

不带 `shard` / `group` / `attempt` / `ok` / `reason` / `mergeKey`。无意见写 `[]`。

## 4. 共享过滤管线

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

MR 与 Repo 共用同一条管线（Phase 1 已补齐 Repo 的置信度 / 严重级过滤）。

## 5. 控制 / 状态 / 缓存

| 文件 | 位置 | 说明 |
|---|---|---|
| `job.json` | `state/` | Repo 续跑 / 组状态 |
| `history-tips-verdicts.json` | `state/` | 失效判定缓存（可重建） |
| `history-tips-invalidation.json` | `runs/` | 失效检查结果 |
| `repo-review-result.json` | 任务根 | 兼容视图；`run.json` 承载后移除 |
| `repo-spike-result.json` | — | 停写 |

## 6. 兼容与退场

- 新运行写新布局；`job.json` / 任务级 `run.json` 带 `layoutVersion: 2`。
- 旧路径只读兼容一个 minor：
  - PR：`runs/shards/attempt-<ts>/sNN/...`
  - Repo：`runs/<slug>/runs/...`、`runs/<slug>/audit/...`
- 旧任务目录不自动迁移。
- `reviews_tips_zh.json` 一个 minor 后删除。
- `reviews_eval.json` 在测评直接读 `reviews_submit.json` 后删除。
- `repo-review-result.json` 在 `run.json` 吸收 `files` / `skippedFiles` / `coverage` / `errors` 后删除。
- `run.json.baseline.findings` 与审计 `findings` **暂时保留全量**（D10）。
- `--out` 暂时保留，后续与 `--tasks-dir` / `--taskId` 对齐。

## 7. 实施阶段

| Phase | 内容 |
|---|---|
| 0 | ADR-0152 + golden tree 测试骨架（已完成） |
| 1 | 共享意见管线：统一过滤、submit 落盘、eval 投影、tips 别名；Repo 补置信度 / 严重级（已完成） |
| 2 | 显式单元布局：PR `shards/sNN/run-<ts>`；Repo `groups/<slug>/attempt-NN`；审计镜像（已完成） |
| 3 | 任务级记录：Repo `run.json.groups[]`、聚合审计、`export`、`opencode-trace` |
| 4 | 重试尝试目录：`attempt-<NN>`、`job.json.attemptRuns`、resume |
| 5 | 统计口径：`review-stats.json` 路径统一相对 `<task>` |
| 6 | 兼容清理：移除旧路径读取、旧文件名 |

## 8. 验收

- golden tree：PR 单遍 / PR 2 片 / Repo 1 组 / Repo 2 组 + 1 次重试。
- 无 `runs/runs`；单元审计在 `audit/<kind>/<unit>/`。
- `reviews_eval.json` = `reviews_submit.json` 投影；PR / Repo 都产；空时 `[]`。
- `review-pi export --taskId <repo-task>` 可用。
- `review-stats.json` 相对路径都能从 `<task>` 解析。
- `pnpm test` / `typecheck` / `build:dist` 通过；真实 2 片 / 2 组运行。

## 9. 仍待确认

1. 测评端是否是严格 schema（决定 eval 是否带可选 `skillName` / `ruleSkillName`）。
2. `--out` 的弃用时间。
3. `repo-review-result.json` 的删除时机（取决于 `run.json` 字段迁移进度）。
4. `run.json` / 审计 findings 的后续瘦身（本轮保留）。

## 10. 文档位置

- `.scratch/output-layout-unification/overview.md`：本总览
- `.scratch/output-layout-unification/map.md`：任务总表与决策记录
- `.scratch/output-layout-unification/spec.md`：完整方案
- `.scratch/output-layout-unification/issues/O-01-mr-repo-layout/ticket.md`：票据
- `.scratch/output-layout-unification/issues/O-01-mr-repo-layout/discussion.md`：讨论归档
