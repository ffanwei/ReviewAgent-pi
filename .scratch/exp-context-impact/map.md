# exp-context-impact · 上下文对检视的影响

- **分支**：`exp-context-impact`（自 `dev@132007d` 切出，2026-12-01）
- **状态**：DOING
- **目标**：把「上下文给多少、给什么」做成可复现的对照实验。先验证最小上下文（diff-only）能否稳定不差于当前默认；再验证「契约变更触发的 1-hop 上下文」能否补回 recall。
- **边界**：不建代码图数据库；不重跑 no-issue / 全局 repair / 文件-语义分组；不做无证据的全仓注入。
- **编号**：本分支任务从 `C-01` 重新编号（C = context），不沿用 `exp-multifile-recall` 的 M 系列；M-11 仅作为历史证据与来源文档引用。

## 0. 输入材料

| 来源 | 位置 | 用途 |
|---|---|---|
| M-11 票与讨论 | `exp-multifile-recall` 分支：`.scratch/exp-multifile-recall/issues/M-11-minimal-context/{ticket,discussion}.md` | 方案、门禁、实现落点、开放问题 |
| 材料包 | `D:\Project\context\context-engineering-20261201\` | 文献 raw/text、M-11 跟踪、smoke10 与 91 重评、脚本、README 索引 |
| 研讨文章 | `docs/design/代码检视上下文工程-文献与实证分析.md`（v2，2026-12-01） | 业界证据 + 本仓证据综合 |
| diff-only 消融 | `docs/adr/0125-diff-only-ablation.md`、`bench/experiments/2026-12-01-diffonly-108/` | 108 条同判官受控结果 |
| 历史基线 | `bench/experiments/README.md`、M-01 / M-10 归档 | 对照口径 |

> 材料包中的原始 review 输出未入库；需要时按包内 README「原始路径」回查。M-11 票不在本分支，读取用 `git show exp-multifile-recall:<path>`。

## 1. 证据基线（2026-12-01）

### 1.1 三组同向证据

| # | 实验 | 数据 | 对照 | 结果 | 口径与限制 |
|---|---|---|---|---|---|
| E1 | VUL4J Phase 2 | 30 案 × 3 rep，Java，≤10 文件 | A 纯 diff vs C 全仓 + 7 工具 | recall **0.5008 vs 0.1341**；B 确定性预取 F1 0.5763 > C 0.5712，token 为 C 的 7% | 单语言、小 MR |
| E2 | diff-only 108 消融（ADR-0125） | iterF91-108 / 676 GT | 关思考有工具 vs 工具 schema 移除 | **B 32.1 → 33.3（+1.2pp）**，P 40.3 → 44.1，R 26.6 → 26.8；0 工具调用，105/108 单轮；计费 token −2.6%，墙钟 +31% | 单 rep；25 升 / 20 降 / 63 平 |
| E3 | M-11 10 条 smoke | iterF91 10 条 / 111 GT | 空 repo（代理） vs 仅变更文件 vs M-01 全仓 | **空 repo B 34.5 / covered 29** vs M-01 B 28.7 / 22.3（+5.8pp，非缓存 −38%）；仅变更文件 B 28.1 最差 | 空 repo 有 32 次工具错误；非正式 diffOnly |

> 108 条 9 臂总表（含计费 token / 误报率 / 每命中成本）见 `bench/experiments/README.md`；diff-only 逐实例与 token 明细见 `bench/experiments/2026-12-01-diffonly-108/metrics.json`。

### 1.2 91 条重评（修正判官后，3 轮均值）

| 运行 | P | R | B | covered GT | 非缓存 | 总 token |
|---|---:|---:|---:|---:|---:|---:|
| OCR | 33.4 | **39.5** | **36.2** | **232 / 588** | 29.81M | 198.67M |
| v3 | **39.8** | 25.5 | 31.1 | 150 | 6.89M | 53.10M |
| M-01 | 42.7 | 24.1 | 30.9 | 142 | 4.62M | 54.40M |

- 旧值（OCR 33.9 / v3 29.8 / M-01 28.5）受判官空响应影响，作废。
- 结论：diff-only 提升 precision 与 B，但 **recall 缺口仍在**（v3 25.5 vs OCR 39.5）；下一步不是「更多原始上下文」，而是「必要契约事实」。

### 1.3 当前判断

1. **diff-only 可以作为默认候选**：三组证据同向，成本不增（计费持平或下降），链路更简单。
2. **不能把「上下文越少越好」当结论**：「仅变更文件」比全仓更差，说明问题不是 token 数，而是**变更锚点被稀释 / 注意力被摊薄**。
3. **必须用显式 diffOnly**：工具 schema 不进请求；错路径 / 空仓库代理会制造工具错误噪声。
4. **recall 仍差 10pp 量级**：需要「契约变更触发 1-hop」补事实，而不是全仓注入或追加轮次。
5. **测量纪律**：<2pp 的效应需要多次生成重复（单 rep 生成噪声约 3pp）；判官要固定并检查空响应。

### 1.4 召回缺口归因（2026-12-01，matched-108 vs OCR 108）

- 676 GT：OCR 覆盖 255，我方 any-round 覆盖 176；both 134、OCR-only **121**、ours-only 42、neither 379。
- 121 条 OCR-only 漏报：**not-reached 62（51%）**、candidate 同 hunk 报别的问题 39（32%）、repair no-issue 20（17%）；文件级拦截 **0**。
- 提示词明确禁止（测试缺失 / 文档 / 注释 / 命名 / 格式）**至少 24 条（20%）**；输出层 `genericReview` 丢 42 条，但判官读 `reviews_all`，不是 benchmark 原因，只影响产品展示。
- 含义：召回杠杆是**候选覆盖 + 契约事实**，不是更多上下文；C-01 主要提升 precision / 降成本，**C-03 应优先 28 条契约 / 空值 / 错误 / 资源类 GT**。
- 详见 [recall-miss-analysis-20261201.md](recall-miss-analysis-20261201.md)。

## 2. 任务总表

| ID | 任务 | 动机 | 优先级 | 状态 | 验收证据 | 票 / 讨论 |
|---|---|---|---|---|---|---|
| C-01 | 显式 diff-only 91 条 3 轮成对复跑 | 108 单 rep 正结果需要跨数据集、跨轮次复现；确认不是判官 / 采样噪声 | P0 | TODO | 91 条同判官 3 轮成对：B 不比默认低 >1pp；非缓存 ≤60%；covered 不低于默认 −5；大 diff B 不低于默认 −2pp | — |
| C-02 | 必要上下文 Stage 0 标注 | 先证明「1-hop 契约事实」确实能改变判断，否则不进入实现 | P0 | TODO | 50–100 条漏检 GT：判定「必需 1-hop」占比 ≥15–20%，否则停止 | — |
| C-03 | 契约变更触发的 1-hop 上下文 | 补 recall 缺口；只补必要事实 | P1 | TODO | 34 条成对 3 轮：B +≥1.5pp 或 covered +≥5；P 回退 ≤2pp；非缓存 +≤15%；大 diff R +≥3pp；触发精确率 ≥30% | — |
| C-04 | 两遍结合（可选） | A/B 互补性未知；避免 naive union 的低边际 GT | P2 | TODO | union B ≥ A-only +1.5pp 或 covered +≥5；P 回退 ≤2pp；B-only marginal precision ≥25–30% | — |
| C-05 | 变更切片分组 | M-03 文件 / 语义分组失败；换「变更符号 + 1-hop 引用」因果耦合维度 | P2 | BLOCKED（依赖 C-03 正向） | 仅 11+ 文件；B 不低于 C-03；P 回退 ≤2pp | — |
| C-06 | diff-first 生成 + 窄验证 | 只对候选做 1-hop 验证，不做 no-issue 账本 | P2 | TODO | 先测互补性；P 提升且 recall 不降；成本 ≤ 当前默认 | — |

状态口径：`TODO / DOING / BLOCKED / DONE / DROPPED`；DONE 必须有验收证据。

## 3. 当前焦点

- [ ] **C-01**：确认 91 条复跑口径（同判官、3 轮、成对 bootstrap）；先跑 10 条 sanity 再全量。注意：C-01 的验收是 precision / 成本，不是召回。
- [ ] **C-02**：从 91 条漏检 GT 抽取契约 / 数据 / 控制流样本，标注「去掉该上下文结论是否改变」。按 §1.4，优先 28 条「同 hunk 报别的问题」中的契约 / 空值 / 错误 / 资源类。
- [ ] 候选覆盖（62 条 not-reached）单独登记为召回实验；不要用全量 no-issue 重跑（M-04/M-08/M-09 已失败）。
- [ ] 评估显式 `diffOnly` 作为产品默认的开关形态（`limits.retrieval.diffOnly` 已实现，缺省 false）。
- [ ] 把 exp-repo-review 的 108 结果与 91 重评口径差异写进实验记录（不同数据集、不同判官修复批次）。

## 4. 里程碑

| 里程碑 | 内容 | 依赖 | 状态 |
|---|---|---|---|
| V1 | 证据整合与基线定稿 | E1–E3 + 91 重评 | DOING |
| V2 | C-01 91 条复现 | V1 | TODO |
| V3 | C-02 Stage 0 + C-03 34 条成对 | V2 通过 | TODO |
| V4 | 默认策略决策（diffOnly / minimal / 1-hop） | V2–V3 | TODO |

## 5. 变更记录

- 2026-12-01：从 `dev@132007d` 切出 `exp-context-impact`；建本表。输入：M-11 票 / 讨论、材料包 `context-engineering-20261201`、exp-repo-review 的 diff-only 108（ADR-0125）、91 条重评。当前判断见 §1.3。

## 6. 参考文件

- 材料包入口：`D:\Project\context\context-engineering-20261201\README.md`
- M-11 票：`git show exp-multifile-recall:.scratch/exp-multifile-recall/issues/M-11-minimal-context/ticket.md`
- M-11 讨论：`git show exp-multifile-recall:.scratch/exp-multifile-recall/issues/M-11-minimal-context/discussion.md`
- diff-only 108：`bench/experiments/2026-12-01-diffonly-108/README.md`
- ADR：`docs/adr/0125-diff-only-ablation.md`
- 研讨文章：`docs/design/代码检视上下文工程-文献与实证分析.md`
- 召回缺口归因：`.scratch/exp-context-impact/recall-miss-analysis-20261201.md`
- 复算脚本：`.scratch/exp-context-impact/analyze_recall_miss.py`
