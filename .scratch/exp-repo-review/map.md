# exp-repo-review · 无 diff 全仓扫描跟踪

> 分支：`exp-repo-review`（从 `exp-flow` @ `09870c7` 切出）
> 状态：active
> 更新：2026-11-28
> 设计依据：R-01 待产出 `docs/design/全仓扫描-方案与契约.md`
> 约定：每个任务一个目录 `issues/<task-id>/`，内含 `ticket.md`（详情票）与 `discussion.md`（讨论归档）；本文件只做索引、状态与验收证据。

## 目标

在现有 MR/diff 检视之外，新增**无 diff 的全仓扫描**形态：输入仓库快照，确定性枚举与分组，逐组独立检视，产出可定位的 findings 与中文 tips。先定契约与零模型计划，再发模型请求。

**不做**：

- 不把全仓扫描做成 `limits.group.enabled` 的开关翻版；
- 不在 R-01 契约定稿前改 `review-run.ts` 主路径；
- 不直接拿 iterF91 / AACR 的 MR 指标当全仓成绩；
- 不在行锚点 / 证据语义定稿前发模型请求；
- 不继承 `exp-multifile-recall` 的未提交改动；
- 不为覆盖放开建议 / 风格 / 测试类意见。

## 现状与边界

- 基点 `exp-flow@09870c7`。`exp-flow` 相对 `main` 领先 **121 commits / 202 files（+22.7k/−10.0k）**，其中 **57 个 commit 动 `packages/`**；`main` 为 release 0.6.1。
- 现有 CLI 输入是 `--mr-diff` / `--mr-json`，`--repo` 只是仓库根目录。
- `boundary` 默认 `maxFiles=10`、`maxDiffLines=2000`、`maxDiffChars=1M`，全仓扫描会直接撞门。
- 现有评测 `iterF91` / AACR 是 MR + diff GT，全仓扫描不能直接复用。
- `exp-multifile-recall` 有未提交的 `group-planner` 改动与 M-03/M-04 DOING；本分支**不继承**，只按需要评审后 cherry-pick。
- 当前工作区隔离：本分支在 `.claude/worktrees/exp-repo-review`，不影响主工作区的 `exp-multifile-recall` 会话。
- 研究输入：[OCR 全仓扫描（`ocr scan`）对照分析](research/ocr-scan-analysis.md)：源码级事实、可学习点、局限与准确率 / token / 并发建议。

## 分组复用边界（R-03 核心判断）

**不能直接复用 `planGroups`**：它消费 unified diff（`splitDiffIntoFileBlocks`），单元是 diff 块，输出含 diff 文本与「其他变更文件」摘要；全仓扫描的输入是文件树，单元是文件内容，还需要忽略规则、语言、二进制 / 生成物识别、总量预算与优先级。

可复用的是**概念与零模型纪律**：文件数 + 字符双上限、确定性排序、不拆单元、截断留痕、组摘要、`directory` / `language` 键、单测形态。待 M-03/M-04 定稿后，再评估从 `group-planner` 抽出共享「单元装箱」原语，供 diff 与全仓两个来源复用；在此之前不绑定其接口。

## 状态图例

| 状态 | 含义 |
|---|---|
| `TODO` | 已登记，未开工 |
| `DOING` | 已开工；必须有一个 `issues/<task-id>/ticket.md` 且 `Status: claimed` |
| `BLOCKED` | 等外部条件（数据 / 决策 / 依赖） |
| `DONE` | 已合并 / 已验证；必须贴验收证据（测试、报告、commit） |
| `DROPPED` | 明确不做；必须写原因 |

## 目录约定

```text
.scratch/exp-repo-review/
  map.md                          # 本文件：索引 / 状态 / 验收证据
  issues/
    R-01-repo-scan-contract/
      ticket.md                   # 详情票：方案、验收、待决问题
      discussion.md               # 讨论归档：按日期追加
    R-02-file-inventory/
    ...
```

- 开工：建 `issues/<task-id>/ticket.md`（`Status: claimed`），状态改 `DOING`。
- 讨论：每次讨论追加到同目录 `discussion.md`，按 `YYYY-MM-DD · 主题` 分段；只增不改历史结论，结论变化写新日期段。
- 本表「讨论」列必须指向对应 `discussion.md`；没有讨论文件的写 `—`。

## 实验命名

```text
{branch}-{taskId}[-{stage}]-{YYYYMMDD}
```

示例：`exp-repo-review-R02-20261124`、`exp-repo-review-R04-stage0-20261124`。run-id、外部结果目录、仓内归档目录统一使用同一字符串。

## 任务清单

| ID | 任务 | 对应问题 | 优先级 | 状态 | 验收（摘要） | 证据 / 备注 | 讨论 |
|---|---|---|---|---|---|---|---|
| R-01 | 全仓扫描方案与输入契约 | 无 diff 输入、行锚点、输出、CLI 形态都没有定义 | P0 | DONE | 设计文档评审通过；CLI / 产物 / 行锚点三项决策有结论；R-02–R-07 依赖顺序成文 | 2026-11-24 完成：[`docs/design/全仓扫描-方案与契约.md`](../../docs/design/全仓扫描-方案与契约.md)；D1–D8 决策表；依赖顺序 §10 | [票](issues/R-01-repo-scan-contract/ticket.md) · [讨论](issues/R-01-repo-scan-contract/discussion.md) |
| R-SPK | 全仓检视 spike：分组 + 合成 diff + 复用 `runReviewOutcome` | 先用最小侵入验证可行性、隔离性与 Skill 透传 | P0 | DONE | dry-run + fake-fetch 全链；PR 核心零修改；报告 md/pdf | 2026-11-24 完成：commit `511b256`；6 个测试文件 63 passed；全包 1265 passed / 1 skipped；报告 [`repo-spike-方案报告.md`](reports/repo-spike-方案报告.md) + `.pdf` | [票](issues/R-SPK-repo-spike/ticket.md) · [讨论](issues/R-SPK-repo-spike/discussion.md) |
| R-02 | 仓库文件枚举与过滤 | 全仓扫描没有可检视文件清单 | P0 | DONE | 同快照两次枚举一致；忽略 / 二进制 / 生成物 / 超大文件规则可配；跳过有原因 | 2026-11-24 完成：`enumerate.ts` 5 单测；1607 文件 dry-run；规则配置化留 R-02b | [票](issues/R-02-file-inventory/ticket.md) · — |
| R-03 | 仓级分组与预算账本 | 全仓不能沿用 diff 字符分片 | P0 | DONE | 确定性分组；文件不重复 / 不跨组；文件数 + 字符双上限；组数护栏；截断留痕 | 2026-11-24 完成：四策略 + 双上限 + `maxGroups` 护栏；单测与 dry-run 证据见票 | [票](issues/R-03-repo-grouping-budget/ticket.md) · [讨论](issues/R-03-repo-grouping-budget/discussion.md) |
| R-04 | 全仓扫描执行路径 | 现有 `review-run.ts` 是 diff 入口 | P0 | DONE | 单组 / 多组均可跑通；行锚点真实；组失败隔离；与 MR 路径不互相污染 | 2026-11-25 完成：255/255 组、1,342 findings、207.5 min；主跑被宿主内存保护停在 253 组，缺失 2 组用 `--files` 补跑；生产契约补齐见 R-04b | [票](issues/R-04-repo-scan-execution/ticket.md) · — |
| R-04b | scan 语义与产品命令 | R-04 按 spike 形态验收，仍把文件伪装成新增 | P0 | DONE | `repo-review` 命令；中性文件快照消息；scan Zone A；MR 提示词字节不变；20 组 A/B 不回退 | 2026-11-25 完成：全包 1275 passed / 1 skipped；真实 1 组 smoke；20 组 A/B：73 vs 83 findings、token +5.4%、precision 0.816 vs 0.776（+4.1pp）；replay 5/6（rule-skill 父提交同样失败，既有 trace 陈旧） | [票](issues/R-04b-scan-semantics/ticket.md) · [讨论](issues/R-04b-scan-semantics/discussion.md) |
| R-05 | 输出契约与呈现 | findings / tips 依赖「变更行」语义 | P1 | DONE | schema 与样例；无 diff 行锚点语义；tips 不依赖变更行；下游边界写清 | 2026-11-24 完成：R-01 §6 schema + calibration 样例；tips 内嵌 finding；三态覆盖见 R-05b | [票](issues/R-05-output-contract/ticket.md) · — |
| R-05b | 覆盖账本与结果契约 | R-05 只完成 schema，coverage 仍是 MR hunk 账本 | P0 | DONE | 文件三态；失败 / 跳过 / 超预算归因；三态之和 = selected；`repo-review-result.json` | 2026-11-25 完成：`coverage.ts` 文件级三态 + 稳定 reason + CLI 计数；全包 1280 passed / 1 skipped；真实 smoke selected=2/candidate=2；区域级与 budget 归因留后续 | [票](issues/R-05b-repo-coverage/ticket.md) · [讨论](issues/R-05b-repo-coverage/discussion.md) |
| R-06 | 全仓评测集与基线 | 现有 iterF91 / AACR 是 MR + diff GT | P1 | DONE | 全仓对照口径成文；precision / 耗时 / token 可复核；不与 MR 结果混报；召回留 R-06b | 2026-11-25 完成：我方 255/255 组（1,390 文件）、OCR 1,388 文件；报告 md/pdf；precision 0.82 vs 0.69（我方 120 条 / OCR 150 条抽样） | [票](issues/R-06-repo-eval/ticket.md) · — |
| R-06b | 全仓召回评测 | 全仓没有逐行 GT，precision 不能推 recall | P2 | TODO | 冻结注入/回滚清单；recall + 注入文件 precision；不与自然召回混报 | 2026-11-25 决定暂缓；2026-11-29 VUL4J（MR 级）补齐到 30 例 / 122 真值位：位置召回 **42.6%**（52/122）、案例召回 96.7%、非测试位置精准度 94.6%；10 例子集 63.2% 偏容易；VUL4J-73 三次复跑 2/3 命中（采样波动）；归档 `bench/experiments/2026-11-29-vul4j-rerun/`。**全仓召回**：R-06b-s1 6 例锚点 13.3% | [票](issues/R-06b-recall/ticket.md) · [讨论](issues/R-06b-recall/discussion.md) |
| R-06b-s1 | VUL4J 仓级回滚全仓召回（6 例） | MR 级 VUL4J 不能回答全仓召回 | P2 | DONE | 6 小仓全仓；回滚后 truth 直接匹配；报 recall + 回滚文件 precision + 覆盖 | 2026-11-29 完成：6 例 / 503 文件 / 45 真值位——位置召回 **13.3%（6/45）**、案例召回 66.7%、回滚文件精准度 30.0%、findings 294；未召回 39 位 = 4 截断 + 14 注释/import + 21 已检视未命中；对照 MR 级 30 例 42.6%/96.7%，**MR 召回不可外推**；途中修复 `src/**/build` 被误剪与 hunk 级覆盖口径 | [票](issues/R-06b-s1-repo-rollback/ticket.md) · [讨论](issues/R-06b-s1-repo-rollback/discussion.md) |
| R-06c | 仓级冻结评测集（R-06 v2 建议） | R-06 是单仓一次对照，公开基准只有 MR / diff 级，无法做回归 | P2 | TODO | 冻结仓库/范围/GT/配置/判官/基线；precision + recall + coverage + 成本可复跑；回归门禁可执行 | 2026-11-26 仅登记方案（定义、冻结项、答案来源、三层设计），决定**先不做**；无代码 / 脚本改动 | [票](issues/R-06c-repo-eval-freeze/ticket.md) · [讨论](issues/R-06c-repo-eval-freeze/discussion.md) |
| R-07 | 增量扫描 | 全仓重扫成本高 | P2 | TODO | 同快照全量 vs 增量结果一致；缓存失效规则明确；审计记录命中 | 依赖 R-02、R-04；2026-11-25 决定暂缓，后续可能做 | [票](issues/R-07-incremental-scan/ticket.md) · [讨论](issues/R-07-incremental-scan/discussion.md) |
| R-08 | 与多文件实验及主线的合并路径 | 三条实验线共享文件，长期分叉 | P1 | BLOCKED | 集成顺序与冲突面清单；共享文件改动清单；合并前回归范围 | 等 `exp-flow → main` 与 multifile 结论 | [票](issues/R-08-merge-path/ticket.md) · — |
| R-09 | 持久化编排与总预算 | 单进程；253/255 内存停止后靠人工 `--files` 补跑 | P0 | DONE | `job.json` + `--resume`；kill 后续跑一致；临时 / 永久错误分流；`--max-total-tokens` | 2026-11-25 完成：job 清单 + hash 校验 + resume + 重试 + 总预算；全包 1290 passed / 1 skipped；真实 resume 8.4s 无模型请求；预算超出上界为在飞组数 | [票](issues/R-09-durable-scan-job/ticket.md) · [讨论](issues/R-09-durable-scan-job/discussion.md) |
| R-10 | 全仓检视 MCP 上报 | `repo-review` 不接 MCP，平台收不到任务与按文件意见 | P0 | DONE | 四工具（start / report / currentTips / end）顺序；按批逐文件上报；复用同一 server 配置；失败不改退出码 | 2026-11-29 生产真实 server 联调通过（用户确认），收口 DONE；此前实现 / 单测 / 进程级 stub 全绿（1307 passed），R-21 后 currentTips 携带失效清单一并联调 | [票](issues/R-10-full-repo-mcp-reporting/ticket.md) · [讨论](issues/R-10-full-repo-mcp-reporting/discussion.md) |
| R-11 | 全仓 CLI 与 review 对齐 | repo 缺 taskId/tasks-dir/model 口径，产物不在任务目录 | P0 | DONE | `--taskId` 必填；产物落 `<tasks>/<taskId>`；`--tasks-dir` / `--model` 同 review；`--include/--exclude` 过滤路径 | 2026-11-25 完成：全包 1309 passed / 1 skipped，build 通过；参数 / 枚举 / 进程级用例覆盖 | [票](issues/R-11-repo-cli-task-dir/ticket.md) · [讨论](issues/R-11-repo-cli-task-dir/discussion.md) |
| R-12 | `limits.repoScan` 配置块 | repo 缺省只能靠 CLI，`config init` 不含这些值 | P1 | DONE | `config init` 生成 repoScan 默认块；CLI > 配置 > 内置；范围校验 | 2026-11-25 完成：`config init` 实测生成 repoScan 块；全包 1314 passed / 1 skipped，build 通过 | [票](issues/R-12-repo-scan-config/ticket.md) · [讨论](issues/R-12-repo-scan-config/discussion.md) |
| R-13 | 语言缺陷清单（MR + 全仓） | 需要复用 OCR 的语言规则，但不能增加每组会话成本 | P1 | DONE | 5 种 AST 语言；Phase 5 注入；MR / Repo 独立开关；中文缺陷清单；`<rules for>` 分块 | 2026-11-25 完成：全包 1324 passed / 1 skipped，build 通过；Phase 5 注入与开关单测通过 | [票](issues/R-13-language-rules/ticket.md) · [讨论](issues/R-13-language-rules/discussion.md) |
| R-14 | 全仓运行日志 | 全仓只有 stderr，宿主停止后无法复盘执行过程 | P1 | DONE | `<out>/runs/review-pi.log` 实时镜像 stderr；dry-run 也留痕；打开失败不改退出码 | 2026-11-25 完成：全包 1325 passed / 1 skipped，build 通过；dry-run 与真跑进程用例断言日志内容 | [票](issues/R-14-repo-run-log/ticket.md) · — |
| R-15 | 跳过检视按文件上报 | 跳过路径只报首个文件，平台无法按文件登记 | P1 | DONE | 跳过路径按变更文件全集逐个上报空 tips；全仓零意见组同样逐文件 | 2026-11-25 完成：全包 1328 passed / 1 skipped，build / typecheck 通过；ADR-0119 | [票](issues/R-15-report-every-file-when-skipped/ticket.md) · — |
| R-16 | Finding 路径修复 | 模型路径少量字符错误 → 读不到源码行，意见丢失 | P0 | DONE | 按已知文件全集修 `Finding.file`；唯一最佳才修；覆盖 / 落盘 / 报文统一用修复值 | 2026-11-25 完成：新增 `finding/path-repair.ts` + 9 单测 + repo 集成测试；ADR-0120 | [票](issues/R-16-finding-path-repair/ticket.md) · — |
| R-17 | 大文件入口与上限调整 | 60–100k 文件被 selected 后 `group-too-large`，从未送检 | P1 | DONE | 缺省改 5 文件 / 80k 组 / 120k 文件；单文件超组上限时单独成组（soloLarge）；>120k 仍显式跳过 | 2026-11-26 完成：group / dry-run / config 单测；设计文档与流程图更新；ADR-0121 | [票](issues/R-17-large-file-solo/ticket.md) · — |
| R-18 | LLM 用量账本（单一写入点 + 落盘） | token 统计分散在调用方；repo 漏记一次性 / 失败 attempt，PR reply-repair 双计 | P0 | DONE | 调用边界单点记账；审计 / CLI / repo / job / run.json 只读投影；真实实例总账相等 | 2026-11-27 完成：commit `337889f`；真实 multilang 仓 4 组一致；cline / gofr 日志总账 = `audit.usage + coverageRepair.usage`；全包 1360 passed / 1 skipped | [票](issues/R-18-usage-ledger/ticket.md) · [讨论](issues/R-18-usage-ledger/discussion.md) |
| R-19 | 离线回放 trace 维护 | 提示词变更后六条 trace 全 miss；长路径规则 Skill 缓存根未归一化 | P1 | DONE | `test:replay` 6/6；trace 响应与期望不变 | 2026-11-27 完成：commit `8653f8b`；旧响应作确定性上游重录；注册 `<rule-skill-cache>` 归一化 | [票](issues/R-19-replay-trace-maintenance/ticket.md) · [讨论](issues/R-19-replay-trace-maintenance/discussion.md) |
| R-20 | 通用检视建议类抑制与 git 仓 trackedOnly | 用户反馈建议类意见过多；untracked 临时文件可能被检视 | P1 | DONE | 默认压 P3 + 可维护/可读性/可测试性；规则 Skill 候选豁免；git 仓默认只枚举已跟踪文件；`config init` 可生成 | 2026-11-28 完成：commit `ff33194`；全包 127 files / 1388 passed / 1 skipped；`test:replay` 6/6 | [票](issues/R-20-generic-suggestion-suppression/ticket.md) · [讨论](issues/R-20-generic-suggestion-suppression/discussion.md) |
| R-21 | 历史意见失效上报（repo 模式） | `fullRepoFilerCurrentTips` v1 恒空数组；平台历史意见无失效闭环 | P0 | DONE | 判定矩阵（规则 + LLM 语义裁决）+ 中文 reason 枚举 + 随组流水线 + sidecar 持久化 + 续跑复用；`config init` 生成两新键；验收见票 | 2026-11-28 完成：commit `7be10d2` / ADR-0122；全包 130 files / 1435 passed / 1 skipped；`test:replay` 6/6；真实模型两跑 + MCP stub 端到端通过（归档 `bench/experiments/2026-11-28-r21-hist-verify/`：重复/已修复×2/文件已删除全命中，裁决 3 次调用 3.1k token）；真实平台 server 联调待平台侧 | [票](issues/R-21-history-tips-invalidation/ticket.md) · [讨论](issues/R-21-history-tips-invalidation/discussion.md) |

## 大 diff / 分片 / lite / 工具预算（2026-12-07 方案）

> 方案：[`docs/design/大diff跳过与分片-lite-工具预算-最终方案.md`](../../docs/design/大diff跳过与分片-lite-工具预算-最终方案.md)（已随 `31d6272` 提交）
> 方案 §13 只给了 9 步文字顺序；下表把它拆成可验收任务。顺序按依赖重排了两处：
> ① 分片（文件数上限）先于跳过门——`too-many-shards` 需要先有片数；
> ② 删除识别并入指标层——`dispatchFiles` 同时驱动 lite 触发与分片装箱，不能留到最后。

| ID | 任务 | 对应问题 | 优先级 | 状态 | 验收（摘要） | 证据 / 备注 | 讨论 |
|---|---|---|---|---|---|---|---|
| R-22 | 配置面与校验 | 新参数只存在于方案文档，`config init` 不生成 | P0 | DONE | `mrSkip` / `split` 新键 / `timeouts` / `lite` / `exploration` / `toolBudget` 可解析、可初始化、可 show；跨字段校验（`maxShardsWarn ≤ maxShards`、`mrHardMs > mrWrapUpMs + shardEstimateMs`）报错；默认值同方案 §2 | 2026-12-07 完成：`config-limits.ts` 类型/默认值/解析/跨字段校验；模板与 `PiAgent.example.jsonc` 同源；`config init/show` 进程用例；全包 137 files / 1542 passed / 1 skipped，typecheck + build 通过 | [票](issues/R-22-config-surface/ticket.md) · — |
| R-23 | 变更指标与删除识别 | 跳过门 / lite / 分片都需要 `files` / `dispatchFiles` / `changedLines` | P0 | DONE | 指标含 files、dispatchFiles、addedLines、removedLines、changedLines；整文件删除可判定，计入 `files`、不计入 `dispatchFiles`；context / 文件头 / hunk 头不计；不可度量返回 null | 2026-12-07 完成：`diff/metrics.ts` + 7 单测；混合 / 纯删除 / 同路径多块 / malformed 全覆盖；typecheck 通过 | [票](issues/R-23-diff-metrics/ticket.md) · — |
| R-24 | 按文件数分片与片数护栏 | `planShards` 目前只有字符上限 | P0 | DONE | `maxFilesPerShard=5` 参与装箱；50 文件 → 10 片；同文件多块不拆；>12 告警、>30 预检报错；`split.enabled=false` 老路径逐字节不变 | 2026-12-07 完成：文件单元装箱 + 去重文件列表；50→10 / 6→2 / 同路径多块 / 非法预算单测；`review-admission` 覆盖字符未超但文件数超限；全包 138 files / 1553 passed / 1 skipped | [票](issues/R-24-file-sharding/ticket.md) · — |
| R-25 | 跳过门与跳过上报 | 大 diff 现在只标注 `domainWarning`，不跳过 | P0 | DONE | 过滤后空 / >50 文件 / >6000 变更行 / >30 片 / 纯删除 → 跳过；exit 0；逐文件空 tips；终态 `mrReviewSkip`；跳过数据 / 总结携带原因与指标 | 2026-12-07 完成：4 种新跳过 + too-many-shards 改 skipped；`ReviewSkip` 携带 metrics；总结含阈值；51 文件进程 e2e（51 次空 tips + mrReviewSkip + 零模型请求）；全包 138 files / 1558 passed / 1 skipped。跳过路径仍沿用不写 audit / run.json 契约 | [票](issues/R-25-skip-gate/ticket.md) · — |
| R-26 | lite 阶段档 | 文件多时跑满六阶段成本高、易超时 | P0 | DONE | `dispatchFiles > 20`（或 `mode=on`）触发；只跑 Phase 5/6；固定 1 轮；`phaseLog` 只有 5/6；审计 `lite` / `skippedPhases`；续轮回到 Phase 5 | 2026-12-07 完成：起始 phase/maxRounds、lite 系统提示与 Phase 5 前缀、audit.lite；单遍 2 请求、auto 21 文件 5 片均有测试；语言规则仍注入；全包 138 files / 1561 passed / 1 skipped | [票](issues/R-26-lite-profile/ticket.md) · — |
| R-27 | 工具预算引擎 | 片级总量无每文件保底，后置文件饥饿 | P0 | DONE | total/floor/cap/phase6/sharedPool 公式；shardFile/externalFile/shared/callChain 分类准入；拒绝不扣 executed；attemptCap；`shadow` 只审计；单测覆盖方案 §12.6 | 2026-12-07 完成：`loop/tool-budget.ts` 纯函数 + 17 单测；公式 / 保底 / 外部文件 / phase6 / hop / disabled / shadow / attempts / snapshot 全覆盖；typecheck 通过 | [票](issues/R-27-tool-budget-engine/ticket.md) · — |
| R-28 | 工具预算接入与告知 | 引擎未接 PR/repo，模型不知道预算 | P0 | DONE | PR 单遍/分片 + repo 组按 profile 派生 total；`externalFileCap` / `maxHopDepth`；Phase 5/6 起始静态预算行、拒绝时动态剩余；审计 `toolBudget` | 2026-12-07 完成：`selectToolBudgetProfile` + review-pass 构造/注入 + loop 准入/回写；Phase 5/6 静态预算与拒绝动态剩余；审计 `toolBudget`；全包 140 files / 1584 passed / 1 skipped，typecheck + build 通过。`get_call_chain` 暂无 `hops` 参数，按 1-hop 记账 | [票](issues/R-28-tool-budget-wiring/ticket.md) · — |
| R-29 | full 结构化探索计划 | Phase 3 `neededContext` 是自由文本，Phase 4 无法约束 | P1 | DONE | `neededContext` 结构化校验（file/symbol/direction/hop/reason/priority）；Phase 4 计划外拒绝记 `denied.plan`；`mustReserve` 优先；`skippedPlanItems` 留痕 | 2026-12-07 完成：Phase 3/4 指令与解析、计划匹配与门禁、Phase 4 收口审计；计划内/外与未调用两用例；全包 140 files / 1586 passed / 1 skipped，typecheck + build 通过 | [票](issues/R-29-structured-exploration-plan/ticket.md) · — |
| R-30 | lite 确定性计划与 coverage | lite 无计划，无法确认逐文件覆盖 | P1 | DONE | 从 diff 生成 hunk + 1-hop 计划（≤6 条、按文件轮转）；不额外发请求；Phase 5 输出 `{candidates, explorationCoverage}`；缺失重试一次；审计 `explorationPlan` / `explorationCoverage` | 2026-12-07 完成：`lite-exploration-plan.ts` + Phase 5 注入、coverage 补全与 get_diff 禁用；计划 4 条 / maxItems / 缺失补请求 / 21 文件 5 片覆盖均有测试；全包 141 files / 1591 passed / 1 skipped，typecheck + build 通过 | [票](issues/R-30-lite-plan-coverage/ticket.md) · — |
| R-31 | 时间预算与部分完成 | 分片可能撞生产 2 小时超时 | P1 | DONE | 注入时钟：85 分钟停派、110 分钟尽力中止；`not-reached` 文件空 tips；部分完成（无 failed）exit 0 + `endTask`；零完成且全预算截断 → `mrReviewSkip`；failed 保持 exit 1；总结有覆盖段 | 2026-12-07 完成：`runPasses` timeBudget/onSkipped、`TimeBudgetExhaustedError`、未到达片 coverage + 审计 `timeBudget`、总结覆盖段；partial / 零完成 / 停派 / 中止均有测试；全包 141 files / 1595 passed / 1 skipped | [票](issues/R-31-time-budget/ticket.md) · — |
| R-32 | ADR / 契约 / 回放 | 方案改动需固化并回归 | P1 | DONE | ADR；设计契约与流程图更新；回放 trace 重录后 `test:replay` 6/6；`config init` 模板双向校验；全包测试与真实 MCP e2e | 2026-12-08 完成：ADR-0139、设计 §15/§15.4、CONTEXT / 模块指南；6 个场景全部通过（`large-mr` 用本地 oracle 重录 15 interactions，findings 42）；多片 MCP 上报按片过滤后真实 HTTP e2e 12 次业务调用、9 文件各一条、断言 PASSED；全包 141/1595 + 根包 12，typecheck 通过 | [票](issues/R-32-adr-contract-replay/ticket.md) · [讨论](issues/R-32-adr-contract-replay/discussion.md) |

**实施批次**

1. **A 准入（R-22–R-25）**：配置 → 指标/删除 → 文件数分片 → 跳过门。零模型即可验收（fake-fetch / 纯函数）。
2. **B 省成本（R-26–R-28）**：lite 阶段档 → 预算引擎 → 预算接入。先 `shadow` 观测，再切 `enforce`。
3. **C 上下文（R-29–R-30）**：full 结构化计划 → lite 确定性计划 + coverage；Prompt 与 JSON schema 改动集中在这一批。
4. **D 收口（R-31–R-32）**：时间预算 → ADR / 契约 / 回放重录 / 真实 e2e。

## 当前焦点

- [x] **R-SPK**：全仓检视 spike 已完成；验证了分组、合成 diff、Skill 透传与 PR 零修改。
- [x] **R-01 契约定稿**：输入、单元、行锚点、输出、CLI 五项已定，D1–D8 写入设计文档。
- [x] **R-02 零模型文件枚举**：确定性、排除规则、跳过原因与单测已完成。
- [x] **R-03 分组与预算**：四策略 + 双上限 + `maxGroups` 护栏已完成。
- [x] **R-04 执行路径**：255/255 组全仓实跑（主跑 253 + 补跑 2），行锚点真实，组失败隔离。
- [x] **R-05 输出契约**：`repo-spike-result.json` + tips 内嵌 finding。
- [x] **R-06 全仓对照**：我方 vs OCR，precision / 耗时 / token 已出报告。
- [x] **R-04b scan 语义**：完成；`repo-review` + 中性文件快照 + scan Zone A，20 组 A/B 通过（precision 0.816 vs 0.776）。
- [x] **R-05b 覆盖账本**：完成；文件三态 + 稳定 reason + `repo-review-result.json`，真实 smoke 通过。
- [x] **R-09 持久化编排**：完成；`job.json` + `--resume` + 重试 + 总 token 预算，真实 resume 通过。
- [x] **R-10 全仓 MCP 上报**：完成——2026-11-29 生产真实 server 联调通过（用户确认）。
- [x] **R-11 CLI 对齐**：完成；`--taskId` 必填、产物落 `<tasks>/<taskId>`、`--tasks-dir` / `--model` 同 review、`--include/--exclude` 路径过滤。
- [x] **R-12 repoScan 配置**：完成；`config init` 生成 `limits.repoScan`，优先级 CLI > 配置 > 内置。
- [x] **R-13 语言缺陷清单**：完成；5 种 AST 语言、Phase 5 注入、MR / Repo 独立开关，缺省关闭。
- [x] **R-14 全仓运行日志**：完成；`<out>/runs/review-pi.log` 实时镜像 stderr，dry-run 同样留痕。
- [x] **R-15 跳过检视按文件上报**：完成；跳过路径按变更文件全集逐个发空 tips，全仓零意见组同样逐文件。
- [x] **R-16 Finding 路径修复**：完成；按已知文件全集修正少量字符错误，唯一最佳才修；ADR-0120。
- [x] **R-17 大文件入口与上限调整**：完成；缺省 5 文件 / 80k 组 / 120k 文件，单文件超组上限时单独成组（soloLarge）；ADR-0121。
- [x] **R-18 LLM 用量账本**：完成；调用边界单点记账，审计 / CLI / repo / job / run.json 只读投影；真实实例总账相等。
- [x] **R-19 回放 trace 维护**：完成；六条 trace 重录，长路径技能缓存根归一化；`test:replay` 6/6。
- [x] **R-20 建议类抑制 / trackedOnly**：完成；通用检视缺省压建议类候选，规则 Skill 候选豁免；git 仓缺省只枚举已跟踪文件。
- [x] **R-21 历史意见失效上报**：完成；规则 + LLM 语义裁决 + 随组流水线 + 续跑复用，currentTips 携带中文 reason 清单；ADR-0122。
- [x] **R-22–R-32 大 diff / 分片 / lite / 工具预算**：R-22–R-32 全部完成；`large-mr` 用本地 oracle 重录，`test:replay` 6/6，真实 HTTP MCP e2e 通过。
- [ ] **R-06b 召回**：暂缓（2026-11-25 决定，本轮不测；后续可能做，建议先合成注入再真实修复回滚）。
- [ ] **R-06c 冻结评测集**：方案已记录（定义、冻结项、答案来源、三层设计）；2026-11-26 决定先不做。
- [ ] **R-07 增量扫描**：暂缓（2026-11-25 决定，本轮不做；后续可能做）。

## 变更记录

- 2026-11-24：从 `exp-flow@09870c7` 切出 worktree `.claude/worktrees/exp-repo-review`；确认 A 方案（无 diff 全仓扫描）；登记 R-01–R-08；明确「不改主路径」「不继承未提交改动」边界。
- 2026-11-24：讨论确认全仓扫描**不直接复用 `planGroups`**，只复用零模型分组纪律；详见 R-03 讨论。
- 2026-11-24：R-SPK 完成：新增 `src/repo-spike/` + `repo-spike` 子命令；每组一次 `runReviewOutcome`；PR 核心零修改；报告 md/pdf 已产出。
- 2026-11-25：R-01–R-06 完成；全仓对照报告 `reports/全仓检视-OCR对照-报告.md` + `.pdf`；我方 255/255 组（主跑 253 + `--files` 补跑 2，1,342 findings），OCR 全量 1,388 文件；precision 0.82 vs 0.69。
- 2026-11-25：决定暂缓 R-06b 召回与 R-07 增量扫描；本轮范围锁定在已完成的 R-01–R-06，后续需要时再启动。
- 2026-11-25：按「快速上生产（内部非阻断）」拆分 R-04b / R-05b / R-09；R-04 / R-05 的 DONE 保留为 spike 验收，不改写历史。
- 2026-11-25：R-04b 代码与单测完成（`repo-review`、scan Zone A、中性文件快照、`source=repo-scan`）；1 组真实 smoke 通过，20 组 A/B 待跑。
- 2026-11-25：R-04b 完成；20 组 A/B 73 vs 83 findings、token +5.4%、precision 0.816 vs 0.776，均满足验收。
- 2026-11-25：R-05b 完成；文件级三态覆盖账本、reason 归一化、CLI 计数；全包 1280 passed / 1 skipped。
- 2026-11-25：R-09 完成；job.json 持久化、hash 校验续跑、临时错误重试、总 token 预算与 0/2/1 退出码。
- 2026-11-25：登记 R-10；全仓 MCP 四工具上报实现、单测与进程级 stub 端到端完成（全包 1307 passed / 1 skipped），待真实 server 联调。
- 2026-11-25：生产缺省调整为 5 文件 / 60k 字符（原 10 / 120k）：全仓实跑（255 组、平均 5.45 文件/组）表明单组超过 5 个文件后注意力下降。
- 2026-11-25：登记 R-11；repo CLI 对齐 review：`--taskId` 必填、产物落 `<tasks>/<taskId>`、`--tasks-dir` / `--model` 同策略、`--include/--exclude` 路径过滤。
- 2026-11-25：登记 R-12；新增 `limits.repoScan` 配置块，`config init` 生成默认值，优先级 CLI > 配置 > 内置。
- 2026-11-25：登记 R-13；Phase 5 语言缺陷清单（5 种 AST 语言、中文、缺陷导向），`limits.languageRules` MR / Repo 独立开关，缺省关闭。
- 2026-11-25：R-14 完成；全仓命令接入 `review-pi.log`（`<out>/runs/review-pi.log`），stderr 实时镜像，dry-run 也留痕。
- 2026-11-25：R-15 完成；跳过检视（diff-too-large / no-reviewable-files）改为按变更文件全集逐个上报空 tips；ADR-0119。
- 2026-11-25：R-16 完成；新增 Finding 路径修复（宽松匹配 + 有界编辑距离，唯一最佳才修），修复值进入覆盖账本与报文；ADR-0120。
- 2026-11-26：R-17 完成；缺省调整为 5 文件 / 80k 组 / 120k 文件，单文件超 `maxGroupChars` 时单独成组（`soloLarge`），不再整文件跳过；>120k 仍显式跳过；ADR-0121。
- 2026-11-26：设计文档 §4.2.1 补 v3 91 条单次文件数依据：1–10 文件稳定，11–20 开始下滑；5 文件缺省不变。
- 2026-11-26：设计文档新增 §4.5 六阶段 / 规则 Skill 与 §4.6 全仓 token 策略，并补图 5 / 图 6。
- 2026-11-26：登记 R-06c「仓级冻结评测集（R-06 v2 建议）」；记录冻结项、标准答案来源与三层 GT 设计，决定**先不做**，仅留方案。
- 2026-11-27：R-18 完成；`UsageLedger` 成为 LLM 调用的唯一写入点，审计 / CLI / repo 组 / job / run.json 只读投影；真实 multilang 仓与 cline / gofr 两个 PR 总账相等；全包 1360 passed / 1 skipped。
- 2026-11-27：R-19 完成；六条 replay trace 重录，修复 Windows 长路径规则 Skill 缓存根未归一化；`test:replay` 6/6。
- 2026-11-27：iterS41 四臂归档 `bench/experiments/2026-11-27-s41-ledger/`：no-repair P41.7/R28.0/B33.5，repair P39.8/R30.1/B34.3（非缓存 +25.5%，墙钟 +30.2%）；`maxRequests` 维持 8，两候选提示词 A/B 本轮不做。
- 2026-11-28：iterM20 混合 on/off 归档 `bench/experiments/2026-11-27-mixed-onoff/`：off P39.0/R29.1/B33.3，on P41.7/R35.0/B38.1（非缓存 +27.4%，墙钟 +41.7%）；表面 on 更好，但 6 条 `CR*` 仅 2 条命中 GT，去掉 CR 后主检视仍有 B37.2，repair 自身约 +0.8pp。默认值暂维持 off，需多轮重复再决定。
- 2026-11-28：cap-hit 6 条 `maxRequests` 8 vs 16 归档 `bench/experiments/2026-11-27-cap8-vs-16/`：cap8 P38.7/R24.1/B29.7，cap16 P41.9/R29.6/B34.7（补漏非缓存+output +98.0%，非缓存总成本 +37.9%）；77 个预算跳过 hunk 只换来 1 条明确归因 GT（union state/movement:148），剩余 35 个 `no-signal` 才是下一瓶颈。默认 `maxRequests` 维持 8。
- 2026-11-28：R-20 完成；新增 `limits.genericReview.suppress`（缺省压 P3 + 可维护/可读性/可测试性，规则 Skill 候选豁免，审计 `genericReview` 留痕）与 `limits.repoScan.trackedOnly`（git 仓缺省只枚举已跟踪文件）；全包 1388 passed / 1 skipped，`test:replay` 6/6；commit `ff33194`。
- 2026-11-28：R-20 修正口径；`genericReview.suppress` 改为呈现层抑制——被抑制的 finding 仍进 `reviews_all` / stdout / `run.json` 全量，只在中文 tips / MCP 上报隐藏；候选门与覆盖账本仍按全量。补 repo 端到端断言（reviews_all 保留、MCP 回调为空）。
- 2026-11-28：R-21 真实模型端到端验证归档 `bench/experiments/2026-11-28-r21-hist-verify/`：12 文件临时仓两次真实跑（deepseek-v4.1-flash + MCP 回环 stub）——SQL 注入保留→硬档「重复」、泄漏/stdout 修复→LLM 判「已修复」（note 准确指出修复位置）、删文件→「文件已删除」；INVALIDATED/REJECTED/ACCEPTED 按设计跳过；裁决 3 次调用 3,120/382 token；MCP 顺序契约不变。配置参数完整性双向检查（loadConfig 解析模板零警告 + 107 个源码键字面量全在模板）亦通过，唯一缺席为 mcp.*（模板整块注释，设计内）。
- 2026-11-28：R-21 完成：`.aireview/history_review_tips.json` 失效检查全链落地——判定矩阵（规则层零模型 + LLM 四值裁决开关）、reason 中文枚举（文件已删除/重复/已修复）、随组流水线 + 原子落盘续跑复用、MCP 关闭整功能跳过、每条候选恰一次裁决（无预算截断）；全包 1435 passed / 1 skipped，replay 6/6；commit `7be10d2`，ADR-0122。
- 2026-11-28：R-21 方案封版并开工：`.aireview/history_review_tips.json` 历史意见失效检查——判定矩阵（规则层 + LLM 语义裁决开关）、reason 中文枚举（文件已删除/重复/已修复）、随组流水线 + sidecar 持久化 + 续跑复用、无预算截断（每条恰好一次裁决尝试）、MCP 缺失整功能跳过；两新配置键进 config init。
- 2026-11-29：R-10 收口 DONE——用户确认生产真实 MCP server 联调通过（四工具顺序、按批逐文件上报、currentTips 携带 R-21 失效清单）。分支未完成项只剩 R-06b / R-06c / R-07（主动暂缓）与 R-08（等 exp-flow → main）。
- 2026-11-29：VUL4J 10 例在 `exp-repo-review` 上重跑（11-09 后的第一次）：位置召回 63.2%（12/19）不变，非测试位置精准度 51.5%→78.6%，case 召回 100%→90%（VUL4J-73 逆补丁删 null 守卫，Phase 5 no-signal 零候选）；findings 33→20、未判定 16→3；`testFiles.skip` 缺省按 ADR-0092 已为 false，新增 6 条测试文件 findings（全 P3、全未命中）；成本 $0.069 / 17.3 min。归档 `bench/experiments/2026-11-29-vul4j-rerun/`。评测脚本补 `--config` 透传。
- 2026-11-29：VUL4J-73 同条件复跑 3 次：2 次命中 1/1、1 次零候选 → 主跑 0 命中是采样波动，不是稳定回归。但两次命中都是「新增 null 守卫后 `encPass + ""` 成死代码」的 P3 贴行意见，不是 CVE-2019-11272 的语义 → 位置口径高估语义召回；VUL4J 作回归基线需 ≥3 rep 或语义复核。
- 2026-11-29：VUL4J 补齐剩余 20 例（固定 SHA 物化，只新增跑）、合并 30 例 / 122 真值位：位置召回 42.6%（52/122）、macro 59.2%、案例召回 96.7%、非测试位置精准度 94.6%，成本 $0.200 / 50.1 min。新增 20 例更难（38.8%），原 10 例 63.2% 偏容易；案例级检出稳定（新 20 例 100%）。归档同上。
- 2026-11-29：R-06b-s1 完成——VUL4J 6 例仓级回滚全仓召回：位置召回 13.3%（6/45）、案例召回 66.7%、回滚文件精准度 30.0%、findings 294、真值文件全覆盖；对照 MR 级 30 例 42.6%/96.7%/94.6%，**MR 召回不可外推成全仓召回**。途中修复枚举器把 `src/**/build` 当构建产物剪掉的真实漏检；38 首轮长路径失败后补跑。归档 `bench/experiments/2026-11-29-vul4j-repo-rollback/`。
- 2026-11-29：R-06b-s1 未召回 39 位拆解——4 条截断（VUL4J-79 的 3,310 行 ZipUtil.java，hunk 账本 output-truncated，文件级曾误记 no-issue）、14 条注释/import（VUL4J truth 含修复 commit 的全部改动行）、21 条已检视未命中（2 条 ≤10 行、14 条 ≤30 行的近失）；无一条被过滤规则跳过。评测覆盖口径改为 hunk 级。
- 2026-11-29：iterF91 全量（91 例）按「今天产品缺省 + coverage repair」跑完：**P 37.7 / R 24.8 / B 29.9**（历史 baseline 7.81/18.03/10.9；OCR 31.28/36.90/33.86）；生成 337 条、总 token 54.6M、review 墙钟 56 分钟（并发 10）、judge 57 分钟、0 失败。增益集中在大 diff（P 3.4%→35.2%、R 10.2%→21.6%），小 diff 是精准度换召回（P 27.3%→41.5%、R 34.9%→31.7%）。repair 触发 84/91，消耗输出 token 的 45.7%。**baseline 为历史配置复用、非同日对照**，repair 单独归因需补 repair-off 臂。归档 `bench/experiments/2026-11-29-iterF91-product-repair/`。
- 2026-11-30：iterF91 对比集从 91 扩到 **108 例 / 676 GT**（补 OCR 缺的 17 条，双方同日同判官重跑；OCR 锁 v1.13.10）。结果：review-pi **P 37.2 / R 24.1 / B 29.3**，OCR **30.6 / 35.2 / 32.7**；逐实例 40 胜 49 负 19 平。成本：计费 token 8.43M vs 32.89M（3.9× 省）、耗时持平、每 B 分便宜 3.5×。扩样后 B 差距 4.0→3.4pp，原 91 条无显著偏袒。归档 `bench/experiments/2026-11-30-iterF91-108/`。
- 2026-11-30：GT 覆盖归因——108 条 1,941 个 hunk 中 **51.6% 未检视**（budget 38.2% / no-signal 13.4%）；32 个预算用尽实例的未碰 GT 占全部 257 个的 68%（175），其 R 16.6% / B 22.4%，而预算够用的 76 例 R 30.6% / B 34.2%。**提覆盖率的第一杠杆是预算内扩容**（`maxHunksPerRequest` 6→12，请求数不变、单请求覆盖翻倍），其次轮转调度，最后才加 `maxRequests`；每文件意见密度也偏低（中位 1 vs OCR 2）。分析见 `bench/experiments/2026-11-30-iterF91-108/gt-coverage-analysis.md`。
- 2026-11-30：B-1 实测（32 条预算实例，单变量 `maxHunksPerRequest` 6→12）：**B 22.4→26.4（+4.0pp）**、R 16.6→20.4、P 34.3→37.1、覆盖 GT 52→64、未碰 GT 175→157、计费 token +0.5%；budget 跳过 hunk 742→642，已检视 hunk 32.1%→36.6%。逐实例 11 改善 / 6 变差 / 15 持平。单 rep，待复跑确认后再改默认；归档 `bench/experiments/2026-11-30-b1-hunks12/`。
- 2026-11-30：版本 `v0.7.0_repair_on_b1`（108 条中 32 条替换为 B-1 实测）：**P 38.1 / R 25.9 / B 30.8**，OCR 30.6 / 35.2 / 32.7；B 差距 3.4→1.9pp、精准度优势 +7.5pp；计费 token 8.45M（+0.2%）、引擎耗时 35,407s（+9.3%）。混合臂 + 单 rep，归档 `bench/experiments/2026-11-30-iterF91-108-b1/`。
- 2026-11-30：r24（`maxRequests` 8→24，108 条全量重跑）归档 `bench/experiments/2026-11-30-r24-108/`：**P 37.0 / R 25.0 / B 29.8**（基线 37.2/24.1/29.3），计费 token +12.7%、耗时 +41.6%。hunk 已检视率 48.4%→**75.8%**、budget 跳过 742→39，但多看的 533 个 hunk 只多 5 个候选 / 6 个 GT（0.9% 候选率）——**覆盖率不再是瓶颈，检出才是**；不建议把 24 设默认。按文件数：11–20 +2.8pp、21+ +8.0pp、1–2 −4.0pp（单 rep 噪声）。
- 2026-11-30：按 B-1 证据把 `limits.coverage.repair.maxHunksPerRequest` 缺省 **6 → 12**（`maxRequests=8` / `maxChars=24000` / `enabled=false` 不变）；`config init` 模板与 `PiAgent.example.jsonc` 同步；ADR-0123。全包 130 files / 1438 passed / 1 skipped；`config show` 无用户配置时读到 12。
- 2026-11-30：判官校准归档 `bench/experiments/2026-11-30-judge-calibration/`——同一批意见用 glm-5.3-flash 重判：20 例逐条一致 95.9%、B 36.8→34.1；50 例一致 94.7%、B 32.1→29.4，**两次都是 −2.7pp**（偏差集中在召回）。决定**维持 deepseek-v4-pro 作默认判官**，`.env` 已回退；`evaluate.py` 的 `ex_info` 新增 `judge_model` / `judge_mock` 供后续自证。
- 2026-11-30：一次性调用关思考 + 截断回退修复（ADR-0124）——新增 `limits.coverage.repair.thinkingOff`（模型前缀 → 请求体字段，最长匹配，缺省 deepseek/glm 用 `thinking.type=disabled`、qwen 用 `chat_template_kwargs`），`OneShotLlmInput` / `StructuredLlm` 增加 `wireExtras`，供应商 400/422 时摘除 extras 重发一次并按 `baseUrl+model` 记忆；补漏/验证 `retryOnTruncation=false`（F-17 不再翻倍），`REPAIR_MAX_TOKENS` 8192→4096，验证器用途标签改为 `finding-verification`。真实网关探针：`thinking.type=disabled` 让短请求 input 212→39、reasoning 34→0；`chat_template_kwargs` 被 Ark 接受但不生效。全包 131 files / 1448 passed / 1 skipped。
- 2026-11-30：关思考实测归档 `bench/experiments/2026-11-30-thinking-off-b32/`——与 b1 同集同参（32 条预算实例 / 313 GT），唯一变量是 `thinkingOff`（`thinking.type=disabled`）+ `REPAIR_MAX_TOKENS=4096` + 补漏/验证 `retryOnTruncation=false`。成本：计费 token 3.581M→**2.350M（−34.4%）**、输出 2.006M→**1.045M（−47.9%）**、单次补漏输出 4,134→384 tokens。效果：P 37.1→38.6、R 20.4→18.8、B 26.4→**25.3（−1.1pp）**；逐实例 covered GT 9 升 / 9 降 / 14 平，净 −5 由 appwrite(−6)、FreeCAD(−6) 主导。补漏候选 72→142、通过验证 16→17（多出的 125 条全被拒，验证调用 69→110）。结论：成本目标确定达成；效果差异落在单 rep 噪声内，需 108 条全量复跑才能定论。
- 2026-11-30：判官空响应缺陷与全量修正——`chat_template_kwargs` 在火山网关被忽略，判官思考未关，回包 `content` 为空（reasoning ~3.5 万 token）被静默计为未命中；空理由中 90% 是「文件无 GT 按设计不送判官」，真实漏判为 32 例两臂 4/6 条、91 组 19 条、r24 22 条、repair-off 25 条、OCR 91 39 条、OCR 17 4 条。判官已补 `thinking.type=disabled`；按「只补文件有 GT 的空理由 + 官方去重口径」重算全部归档：108 基线 29.3→**31.3**、B-1 混合 30.8→**32.9**、r24 29.8→**31.1**、repair-off 27.6→**30.6**、OCR 32.7→**34.7**、关思考 25.3→**26.2**。修正后 B-1 vs 关思考 −1.6pp，仍在单 rep 噪声内；判官校准未重算，标注为修正前口径。
- 2026-11-30：关思考 108 条全量归档 `bench/experiments/2026-11-30-thinkingoff-108/`——四臂统一用修正后判官重判：基线 40.1/25.6/31.2、B-1 混合 40.2/27.5/**32.7**、关思考 40.3/26.6/**32.1**、OCR 31.6/37.0/**34.1**。关思考 vs B-1 混合 **B −0.6pp**（P +0.1、R −0.9，逐实例 19 升/26 降/63 平），计费 token 8.45M→**5.64M（−33.3%）**、输出 −42.3%、补漏生成 output −90.6%。结论：32 条子集上的 1.1–1.6pp 差异被全量摊薄到 0.6pp，可保留关思考；与 OCR 差距仍是 B −2.0pp、精准度 +8.7pp。
- 2026-12-01：diff-only 108 消融归档 `bench/experiments/2026-12-01-diffonly-108/`——新增 `limits.retrieval.diffOnly`（true 时不暴露任何 review.* 工具，请求里无 tools；单测覆盖 schema 为空）。与关思考臂唯一变量是工具：**B 32.1→33.3（+1.2pp）**、P 40.3→**44.1**、R 26.6→26.8、生成 390→354；逐实例 25 升/20 降/63 平。计费 token 5.491M（−2.6%）、输出 +34.5%、缓存读取 −91.4%、墙钟 +31%、0 工具调用、105/108 单轮。与 OCR 差距缩到 B −0.8pp、精准度 +12.5pp。单 rep，暂不设默认。
- 2026-12-01：全仓检视重试优化（ADR-0126）——组内 runtime 恢复请求级重试 `reviewTurnAttempts: 4`（首次 + 3 次）与流重放 `streamAttempts: 4`（预算 180s），单请求仍 90s；组级 `groupAttempts` 缺省 2→3，并新增 `groupTimeBudgetMs`（缺省 10 分钟）封顶最坏耗时；`isTransientError` 补空错误信息、ECONNREFUSED/EPIPE/overloaded/premature close/「检视回合失败」等分类，上下文超限/鉴权/4xx 仍不重试。全包 131 files / 1451 passed / 1 skipped。
- 2026-12-01：全仓重试参数接入配置——`limits.repoScan.groupAttempts` 缺省 2→3、新增 `limits.repoScan.groupTimeBudgetMs` 缺省 600000（0=不限）；CLI 新增 `--group-time-budget <minutes>` 覆盖；优先级 CLI > 配置 > 内置缺省。以上与请求级重试 `reviewTurnAttempts=4` / `streamAttempts=4` 一起构成 ADR-0126 的三级重试。全包 131 files / 1452 passed / 1 skipped。
- 2026-12-01：五类一次性调用关思考缺省（ADR-0131）跑 108 条并归档 `bench/experiments/2026-12-01-noextra-think-108/`——108/108 ok，3 轮判官平均 **P 36.6 / R 23.1 / B 28.3**；对照 `2026-11-30-thinkingoff-108` 为 40.3/26.7/32.1（B −3.8pp，逐实例 22 升/30 降/56 平）。**该差距不能归因于 thinking**：逐任务日志显示 candidate-repair / reply-repair 各 0 次调用、summary 未调用（MCP off）、history-verdict 只属全仓、coverage-repair 对照臂已关；两臂请求在 thinking 维度完全一致。差异来自同批配置（findingScope off、maxOutputTokens 32768、contextWindow 1M、oneShotMs 300s）与 ADR-0127 通俗化提示词（finding failure_scenario 均长 428→283，判官命中率同向下降）。计费 token 6.26M（+11.1%，缓存命中率 95.2%→93.2%）。结论：108 MR benchmark 无法度量四类关思考的收益/风险；若要归因 −3.8pp，需补同配置对照臂，并单独复核 ADR-0127 通俗化对判官命中率的影响。
- 2026-12-01：补同配置对照臂 `bench/experiments/2026-12-01-noextra-think-matched-108/`——与 11-30 关思考臂逐键同配置（findingScope on / maxOutputTokens·contextWindow 自动 / oneShotMs 600s）+ 五类 thinking off，同一新构建。3 轮判官平均 **P 41.3 / R 25.0 / B 31.2**（prior 40.3/26.7/32.1，B −0.9pp，CI ±2.8pp，逐实例 18 升/25 降/65 平）。与上午混配置臂（36.6/23.1/28.3）差 +2.9pp，但两臂 wire 等价、finding 文本长度相同（failure_scenario 中位 264 vs 266，prior 401）。**修正前一结论：−3.8pp 不能归因于通俗化提示词，也不能归因于那 5 个配置键（门控/预算/超时/tips 均已实测等价），主因是 108 条单 rep 的生成采样噪声（约 3pp）**；通俗化代价 ≤1pp。后续判 <2pp 效应需多次生成重复，不是多次判官。五类 thinking 仍为不可测量的空操作。
- 2026-12-01：108 条实验总览定稿，写入 `bench/experiments/README.md` 顶部合并表（9 臂：构建/主变量/P·R·B/生成/命中/误报率/计费 token/vs OCR/每命中/说明）。关键数：matched 41.3/25.0/31.2（5.18M，每命中 33.3k，vs prior B −0.9pp）；noextra 36.6/23.1/28.3（6.26M）；diff-only 44.1/26.8/**33.3**（5.49M，误报率最低 55.9%，本组性价比最高）；关思考 40.3/26.6/32.0（5.64M）；repair-off 42.6/23.8/30.6（4.89M，修正后口径）；OCR 31.6/37.0/34.1（32.89M，每命中 152.3k，3.9× 成本）。结论：五类 think off 在 108 上是空操作；通俗化代价 ≤1pp（CI ±2.8）；单 rep 生成噪声 ~3pp；成本收益只有 coverage-repair 的 −33.3% 可测。
- 2026-12-07：登记大 diff / 分片 / lite / 工具预算实施清单 R-22–R-32（方案文档已提交）。顺序相对方案 §13 重排：文件数分片前移到跳过门之前（`too-many-shards` 依赖片数），删除识别并入指标层（`dispatchFiles` 驱动 lite 与装箱）；分 A 准入 / B 省成本 / C 上下文 / D 收口四批。
- 2026-12-07：批次 A（R-22–R-25）完成——配置面、变更指标与删除识别、5 文件分片、跳过门；全包 138 files / 1558 passed / 1 skipped，`typecheck` 通过。跳过路径沿用 `deliverSkip` 不写 audit / run.json 的既有契约，原因与指标进 skipped 数据 / stderr / 总结。
- 2026-12-07：R-26 完成——lite 阶段档，触发后只跑 Phase 5/6、固定 1 轮，系统提示与 Phase 5 消息带 lite 说明，审计 `lite`；全包 138 files / 1561 passed / 1 skipped。
- 2026-12-07：R-27 完成——`loop/tool-budget.ts` 纯预算引擎：total/floor/reserve/phase6/sharedPool/perFileCap 公式、四类调用准入、shadow/enforce、attemptCap 与审计投影；17 单测通过，`typecheck` 通过。
- 2026-12-07：R-28 完成——预算接入 PR 单遍/分片与 repo 组：lite/fullShard/singlePass/repo 四档选择，`get_file` 片内/片外分类，Phase 5/6 静态预算与拒绝动态剩余，审计 `toolBudget`；全包 140 files / 1584 passed / 1 skipped，typecheck + build 通过。`get_call_chain` 暂无 `hops` 参数，按 1-hop 记账。
- 2026-12-07：R-29 完成——Phase 3 结构化 `neededContext`（file/symbol/direction/hop/reason/priority），Phase 4 计划门与计划外拒绝，Phase 4 收口审计 `explorationPlan`（planned/executed/unplanned/mustReserve/mustSkipped/denied.plan/items）；全包 140 files / 1586 passed / 1 skipped，typecheck + build 通过。
- 2026-12-07：R-30 完成——lite 确定性计划（hunk + 1-hop，≤6 条）、Phase 5 注入、`explorationCoverage` 缺失补一次、lite 禁用 `get_diff`、审计 `explorationPlan` / `explorationCoverage`；全包 141 files / 1591 passed / 1 skipped，typecheck + build 通过。
- 2026-12-07：R-31 完成——分片时间预算：85 分钟停派 / 110 分钟尽力中止、未到达片补 `not-reached(budget)` 覆盖、partial 保留结果、零完成转 `budget-exhausted` 跳过、审计 `timeBudget`、总结覆盖段；全包 141 files / 1595 passed / 1 skipped。
- 2026-12-07：R-32 部分完成——ADR-0139、设计 §15、CONTEXT / 模块指南更新；5 个回放 trace 用 canned corpus 重录，`test:replay` 5/6；`large-mr` 无 canned corpus 且当前环境无真实网关凭据，保持 BLOCKED。
- 2026-12-08：R-32 完成——`large-mr` 用旧 trace 冻结响应搭本地 oracle 重录（15 interactions，findings 42 / 规则 Skill 14），`test:replay` 6/6；发现并修复多片下同一文件重复 `mrReviewResult`（按片归属过滤，仅多片生效，单遍不变）；真实 HTTP MCP e2e 用 `--user-config` + 本地 server 跑通（12 次业务调用 / 9 文件各一条 / 2 个空 tips / 断言 PASSED）；全包 141 files / 1595 passed / 1 skipped，根包 12 passed，typecheck + build 通过。
- 2026-12-08：配置模板清理——删除 `reviewer.modelFallback`（废弃）与 `limits.lite.maxRounds`（固定值假开关）；repo 工具预算统一到 `limits.toolBudget.repo`，删除 `limits.repoScan.maxToolCallsPerFile/Group`（旧键装载期未知键告警）；repo 1 文件组 16 次、5 文件组 40 次；`PiAgent.example.jsonc` 同步（137 → 133 词条），模板 / 预算断言补齐；全包 141 files / 1595 passed / 1 skipped，根包 12，replay 6/6。
- 2026-12-08：`limits.genericReview.suppress` 改为 `rules` 规则列表（severity × category 可分别配置），缺省改为「可测试性全等级 + 可读性 P3」；旧 `severities`/`categories` 自动折算为一条规则并告警；审计 `genericReview.policy` 改为 `rules`。ADR-0140；全包 141 files / 1596 passed / 1 skipped，根包 12，replay 6/6。
- 2026-12-08：准确率优先缺省（ADR-0141）——`stripModelPrefix=true`、`confidence.min=0.5`、`repoScan.groupConcurrency=5`、`languageRules={mr:true,repo:true}`、`split.maxShards=15`；`config init` 模板 / `PiAgent.example.jsonc` 同步，回放 lane 钉住旧值；全包 141 files / 1596 passed / 1 skipped，根包 12，replay 6/6。
- 2026-12-08：`limits.split.concurrency` 缺省 2 → 4（ADR-0142）；15 片 50 文件 MR 从 8 波降到 4 波；回放 lane 钉住旧值 2；模板 / `PiAgent.example.jsonc` 同步。
- 2026-12-08：规则 Skill 候选优先（ADR-0143）——`mergeSkillCandidates` 新增 `priority: "primary" | "skill"`，规则 Skill 归并调用传 `skill`：同根因冲突时 skill 候选胜出、多个 skill 按 CLI 顺序第一个批次胜出、主候选重复被合并（`mergedPrimaryCount`）；Phase 5 六镜头扫描仍主优先；候选流顺序不变（主候选在前、skill 追加），冻结 trace 无需重录；全包 141 files / 1603 passed / 1 skipped，根包 12，replay 6/6。
- 2026-12-08：流程 Skill / 规则 Skill 分车道（ADR-0144）——`--skill` 改为独立流程 Skill 车道，`--rule-skill-zip` / `--rule-skill` 仍是规则 Skill；执行顺序流程（CLI 序）→ zip（CLI 序）→ 规则目录（CLI 序）；同名跨车道不覆盖；归并优先级扩为流程 > 规则 > 主候选；MCP tips 拆 `skillName` / `ruleSkillName`（流程意见只带前者，规则意见带后者且 `skillName` = 第一个流程 Skill，主会话都缺席）；审计新增 `flowSkill[]`，流程 `skillPassLog` 带 `kind: "flow"`；流程候选 id 用 `FLOW-CHECK@`；规则 Skill 请求字节与 replay 六场景不变；全包 141 files / 1615 passed / 1 skipped，根包 12，typecheck + build 通过。
- 2026-12-08：tips `source` 扩为三值（ADR-0144）——流程来源 `flow-reviewer`、规则来源 `rule-reviewer`、主会话 `common-reviewer`；片级登记优先，缺登记时按 `FLOW-CHECK@` / `RULE-CHECK@` 前缀回落；12 键 tips 形态不变；单测补齐。
- 2026-12-08：reviews_all 增加 skill 归属（ADR-0145）——导出层按内容键附加可选 `skillName` / `ruleSkillName` / `ruleId`（分片重编号后仍可 join）；`Finding` / baseline / stdout / tips / MCP 不变，无 skill 时字节不变；全包 142 files / 1623 passed / 1 skipped，replay 6/6，typecheck + build 通过。
- 2026-12-08：lite 分片缺省 10 文件/片 + 工具预算适配（ADR-0146）——`maxFilesPerShardLite` 0→10，`toolBudget.lite.maxCalls` 48→80；108 审计中 17 个 lite 片（15×5 文件）已有 10 片、19 次预算拒绝、单文件读取最高 6，直接换 10 文件会把 floor 2→1、cap 6→4，因此预算必须同步；非 lite 仍 5 文件/片，fullShard / repo 不变；全包 143 files / 1629 passed / 1 skipped，replay 6/6，typecheck + build 通过。
- 2026-12-09：全仓检视缺省跳过根级隐藏路径（ADR-0147）——`limits.repoScan.excludeRegex` 缺省 `[]` → `["^\\."]`，只匹配仓库相对路径以 `.` 开头的条目（`.github/**`、`.vscode/**`、根级 `.eslintrc.json`），嵌套 `src/.foo` 仍检视；模板 / example / config show / 单测同步；全包 143 files / 1630 passed / 1 skipped，replay 6/6，typecheck + build 通过。
- 2026-12-09：P0 + 全仓组硬时限（ADR-0148）——`reviewTurnIdleMs`（缺省 180s）在 fetch 层对 SSE body 计时，200 后连续无字节即 abort 并进入 ADR-0077 重放；`repoScan.groupMaxMs`（缺省 40min）到点 abort 该组主 / Skill Agent 流、记 failed、不做组级重试，其他组继续，job 记 partial；取消链路 `ReviewRunInput.abortSignal → Context → Pass → Agent/Skill`，全部可选。全包 143 files / 1632 passed / 1 skipped，replay 6/6，typecheck + build 通过。
- 2026-12-09：MR 总硬截止 + 真取消 + job 超时原因（ADR-0149）——`mrHardMs − mrWrapUpMs` 的 deadline 覆盖单遍与分片，signal 直达 Agent / Skill / one-shot；`runPasses` 把取消导致的在飞片记 `aborted`，不再升级为整次失败；`OneShotLlmInput.signal` 与单次 timeout 合并，取消后不重试；`job.json` / `repo-review-result.json` 的失败组新增 `failureReason:"timeout"`。新增单遍 deadline、分片 abort、one-shot cancel、job 字段测试。
- 2026-12-09：单遍外层 race + Skill 有界等待（ADR-0150）——MR 单遍在 `mrHardMs − mrWrapUpMs` 后再等 5s 宽限，底层不响应 abort 也强制以 `MrHardDeadlineError` 返回；Skill 的 `runWithTimeout` 在 abort 后最多等 5s，`settleWithinGrace` 吞掉迟到 rejection；仅对真实 MR deadline 生效，repo 组不重复 race。新增“忽略 abort 的 fetch”单遍测试与 `settleWithinGrace` 单测。
- 2026-12-09：MCP 单字段临时兼容（ADR-0151 / M-003）——新增 `mcp.report.legacySkillNameOnly`，缺省 true：reporter 出口只发 `skillName`，规则 Skill 名回填到 `skillName`、丢弃 `ruleSkillName`；内部归属表 / `reviews_tips_zh.source` / `reviews_all` 不变。PR 与全仓两条业务上报路径共用 `withLegacySkillName`；配置模板 / example / 手册写明生产 server 支持后删除。新增默认 true、显式 false、非布尔、PR+全仓 reporter 与进程级测试。
