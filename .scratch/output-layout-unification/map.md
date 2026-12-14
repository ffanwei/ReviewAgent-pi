# output-layout-unification · MR / Repo 产物目录统一

> 状态：DONE（`exp/output-layout`；Phase 0–6 完成）
> 总览：[overview.md](overview.md) · 完整方案：[spec.md](spec.md)
> 建立：2026-12-14
> 来源：`fix/0.7.4` 分支上的现状分析（2026-12-14）
> 目标版本：0.7.5+（0.7.4 map 的范围明确「不做重构」，本项不进入 0.7.4）
> 关联：`.scratch/fix-0.7.4/map.md`、ADR-0032（run 产物布局）、ADR-0033（taskId 决定输出根）、ADR-0039（分片）

## 目标

统一 MR 检视（`review`）与全仓检视（`repo-review`）的产物目录结构，尤其是分片 / 分组模式：

1. 一个任务根下只有 `runs/` 与 `audit/` 两棵产物树；
2. 任何「单元」（MR 片 / Repo 组）的产物都在 `runs/<kind>/<unit>/`，审计都在 `audit/<kind>/<unit>/`；
3. 路径里不再出现 `runs/runs`；
4. 任务级记录、聚合审计、统计相对路径、export 行为对两种模式一致。

## 非目标

- 不改检视行为、findings 内容、MCP 报文、stdout、退出码；
- 不重命名对外契约文件（`reviews_all.json`、`repo-review-result.json`）；
- 不做旧任务目录的自动迁移（只做只读兼容）；
- 不在 0.7.4 分支落地。

## 任务总表

| ID | 任务 | 优先级 | 状态 | 验收证据 | 讨论 |
|---|---|---|---|---|---|
| O-01 | MR / Repo 产物目录结构统一（尤其分片 / 分组） | P2 | DONE | Phase 0：ADR-0152 + golden tree；Phase 1：共享 12 键投影 + Repo 过滤补齐 + `reviews_submit` / `reviews_eval`（含 MCP 关闭路径）；Phase 2：MR `shards/sNN/run-<ts>`、Repo `groups/<slug>/attempt-NN`、审计镜像、`attemptRuns`；Phase 3：Repo 任务级 `run.json.groups[]` / 聚合审计 / 带来源的 `reviews_all`、片 / 组意见副本停写、export `groups[]`、Repo trace；Phase 4：`run-stats.runs[].attempt` + 首败次成 / resume 用例；Phase 5：`review-stats.runs[]` 路径统一相对 `<task>` + 可解析断言；Phase 6：旧布局读取 / `repo-spike-result.json` / `reviews_tips_zh.json` 退场 | [讨论](issues/O-01-mr-repo-layout/discussion.md) |

## 关键结论（2026-12-14）

- MR 分片：`<task>/runs/shards/attempt-<entryTs>/sNN/` + `<task>/audit/shards/...`（平行双树）。
- Repo 分组：`<task>/runs/<slug>/runs/...` + `<task>/runs/<slug>/audit/...`（双 `runs`，审计不在任务级 `audit/`）。
- Repo 无任务级 `run.json` / `audit/<runId>.json`；`export --taskId` 对 repo 任务不可用。
- Repo 组重试复用同一目录：`run.json` 被覆盖，旧 `audit/<runId>.json` / `session-*.json` 成为孤儿。
- 文档（`docs/design/全仓扫描-方案与契约.md`、`docs/检视全链路方案.html`）与实现已漂移：写了组内 `runs/audit/` 与 `reviews_tips_zh.json`，实际都没有。

## 决策记录

- 2026-12-14：从 `fix/0.7.4` 现状分析中拆出本项，登记为独立优化项目；推荐目标形态见 [spec.md](spec.md)（方案 B1：任务级双树 + `groups/` 容器，MR 现状不动）。
- 2026-12-14：产物语义讨论结论——`repo-review-result.json` 不改名 `reviews_all.json`（聚合结果 ≠ findings 封装）；建议新增 `reviews_submit.json`（逐文件上报载荷 + 结果，MR / Repo 都写）；`reviews_tips_zh.json` 保留，不改名。详见 [讨论](issues/O-01-mr-repo-layout/discussion.md) 与 [spec 4.1](spec.md)。
- 2026-12-14：方向升级——统一为两份权威意见文件：`reviews_all.json` = 过滤前全量真源，`reviews_submit.json` = 过滤后逐文件上报集；MR / Repo、任务级 / 单元级都产出。先做共享过滤管线（含 Repo 补置信度 / 严重级过滤），`reviews_tips_zh.json` 一个 minor 后移除；`repo-review-result.json` 保留为元数据/覆盖/组状态，不再承担 findings 真源。
- 2026-12-14：意见层进一步简化——只在**任务级**保留两份权威文件：`reviews_all.json`（过滤前全量，每条带 `shard`/`group`/`attempt` 来源）+ `reviews_submit.json`（过滤后逐文件上报，带 `shard`/`group`、`ok`/`reason`、`excluded[]`）。删除片/组级 `reviews_all.json` 副本；`reviews_tips_zh.json` 兼容期后移除。`run.json` / 审计是否也去重留 D10。
- 2026-12-14：单元目录形状统一为 `runs/<kind>/<unit>/<execution>/`——MR `shards/sNN/run-<entryTs>`（run 级执行实例，原名 `attempt` 改为 `run`），Repo `groups/gNNN-<slug>/attempt-<NN>`（组级重试）；审计同构。MR 旧路径保留一个 minor 只读兼容。
- 2026-12-14：单元目录形状定案（D11）；任务根控制文件（`job.json`、`repo-review-result.json`、`repo-spike-result.json`、`history-tips-*.json`）确认是 Repo-only，PR 不引入（PR 的等价物是 `run.json` + `reviews_all` / `reviews_submit` + `audit`）。
- 2026-12-14：结果/缓存文件定案——`repo-spike-result.json` 停写（无独特内容）；`repo-review-result.json` 一个 minor 兼容视图，`run.json` 吸收 `files`/`skippedFiles`/`coverage`/`errors` 后移除；`history-tips-verdicts.json` 是缓存 → `state/`，`history-tips-invalidation.json` 是结果 → `runs/`。
- 2026-12-14：文件命名定案——保留语义分族：`reviews_*` 下划线（意见文档），其余 kebab-case，短记录无分隔；`review-stats.json` 不改 `review_stats.json`（如要去前缀改 `stats.json`）。全量单一拼写只在 major 做，优先 kebab-case。
- 2026-12-14：测评兼容——`reviews_submit.json.reviewTips` 必须复用 12 键 `ReviewTipLike`（不是 MCP 8 字段）；顶层形状仍不同（object vs array），保留 `reviews_tips_zh.json` 作为 submit 投影视图一个 minor。测评口径 A（实际提交，需同步基线）/ B（保留旧本地全量）待测评方确认；Repo 如需测评也产同格式 tips 视图。
- 2026-12-14：测评口径定案 **A**——`reviews_tips_zh.json` = `reviews_submit.json` 投影，PR / Repo 都产在 `<task>/runs/`，无意见写 `[]`；测评系统路径与数组格式不变，PR / Repo 一致，基线切换为“实际提交”。
- 2026-12-14：测评文件改名为 **`reviews_eval.json`**（测评输入视图，格式不变：顶层数组 + 12 键 tip）；PR / Repo 都产在 `<task>/runs/`，旧名 `reviews_tips_zh.json` 双写一个 minor 后删除。
- 2026-12-14：D10 定案——`run.json.baseline.findings` 与审计 `findings` **暂时保留全量**；意见真源仍是 `reviews_all` / `reviews_submit`，审计瘦身留后续。
- 2026-12-14：可选 skill 归属——`reviews_submit` / `reviews_eval` 的 tip 增加可选 `skillName` / `ruleSkillName`（与 ADR-0144/0145 一致）；`mergeKey` 只进 submit；严格 schema 的测评端只取 12 键。
- 2026-12-14：Phase 1 实施口径——新增 `cli/tip-projection.ts` 作为 12 键唯一投影（`report-payload` / `unified-tips` / 新 `submit-document` 共用）；`SubmitCollector` 在 MR `reportShardFindings` / Repo `reportFullRepoBatch` 的同一上报循环采集，MCP 关闭时仍记录（`transport: none`，`ok=false`）；eval = 本地过滤口径（见同日修订）；片 / 组内 id 在任务级用 `mergeKey` 重映射为合并 id；跳过检视也写空 submit / `[]` eval。Repo 组内 `reviews_all.json` 暂留到 Phase 2/3 任务级收敛。
- 2026-12-14（修订 A 口径）：`reviews_eval.json` **不再等于 submit 投影**。eval = genericReview + 置信度 + 严重级过滤后的本地视图，`code` 不可读仍保留（`code: ""`）；`reviews_submit.json` 仍只记实际投递，差异由 `excluded[]`（如 `code-unreadable`）解释。理由：快照缺文件 / 行号越界是环境问题，不应让测评意见凭空消失；旧 `reviews_tips_zh.json` 本来就是“有 tips 语义就落盘”。基线保持本地过滤口径，实际提交集只用于交付审计。
- 2026-12-14：Phase 3 实施口径——Repo 内核在全部组结束后写任务级 `runs/run.json`（`groups[]`）与 `audit/<aggRunId>.json`（`groups[]` 索引），`aggRunId` 取第一个已执行组的 `runId`；任务级 `reviews_all.json` 由内核按合并 findings + first-wins 来源写出（`group` / `attempt`）。MR 聚合 `reviews_all` 同步带 `shard`。片 / 组内 `reviews_all` 通过 `persistReviews=false` 停写（组目录与片目录不再有意见副本）。export 优先读 `groups[]`；旧 Repo 任务无任务级 `run.json` 时回落 `job.json` + 组内 `run.json`（新布局优先、旧 `runs/<slug>/runs` 其次）。Repo `opencode-trace` 在 CLI 收尾从 `groups[]` 的转录 / 审计对生成。
