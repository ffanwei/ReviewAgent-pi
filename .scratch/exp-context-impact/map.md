# exp-context-impact · 上下文对检视的影响

- **分支**：`exp-context-impact`（自 `dev@132007d` 切出，2026-12-01）
- **状态**：DOING
- **目标**：**主要目标是提升 recall**；上下文是主要手段之一。先验证最小上下文（diff-only）的 precision / 成本，再做「契约变更触发的 1-hop」补召回；候选覆盖与产品 tips 口径作为独立召回杠杆跟踪。
- **边界**：不建代码图数据库；不做全局 no-issue / repair 重跑（M-04/M-08/M-09 已失败），只做高风险定向复核；不做文件-语义分组重跑；不做无证据的全仓注入。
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
- tips 口径离线投影（matched-108）：R **22.3% vs reviews_all 25.0%（−2.7pp）**；42 条被抑制，其中 **13 条命中 GT、覆盖 19 条唯一 GT**；这 13 条中 **11 条是低危 bug、2 条是建议**。
- `findingScope`（`OUT_OF_SCOPE`）**不是这 121 条的原因**：676 GT 中 675 个文件在本遍 diff 内；唯一不在 diff 的 1 条（`Cargo.lock`）OCR 也没覆盖；2 条 GT 行在 hunk ±10 外，OCR 覆盖 0。
- 含义：召回杠杆是**候选覆盖 + 契约事实**，不是更多上下文；C-01 主要提升 precision / 降成本，**C-03 应优先 28 条契约 / 空值 / 错误 / 资源类 GT**。
- 详见 [recall-miss-analysis-20261201.md](recall-miss-analysis-20261201.md)。

### 1.5 提升 recall 的方案（2026-12-01 讨论）

| 方案 | 针对缺口 | 预期收益 | 成本 / 风险 | 对应任务 |
|---|---|---|---|---|
| 候选覆盖：高风险 hunk 做「candidate 或带证据 skip」 | not-reached 62 条（51%） | 恢复 ~25 GT，R **+3.7pp**（上限） | 不做全量 no-issue；只覆盖 contract / data / control / resource；M-04/M-08/M-09 已失败 | C-07 |
| 契约触发 1-hop | candidate 同 hunk 报别的问题 39 条中的 28 条 | 8–14 GT，R **+1.2–2.1pp** | Stage 0 必需占比 <30% 则停；8–12k 字符封顶 | C-02 / C-03 |
| 高风险 no-issue 复核 | 20 条 no-issue 中的 13 条非风格（null / error / resource） | ~5 GT，R **+0.7pp** | 只复核高风险；全局 repair 不划算（M-10） | C-08 |
| 文件级最小视图 | 11 条未读文件 + 5 条读文件未读 hunk | 小；降低「从未打开」漏检 | 不重跑文件分组（M-03 失败） | C-09 |
| tips 口径 shadow evaluation | 产品可见 R 比 benchmark 低 2.7pp | 揭示真实产品召回 | 需用 tips 文本真实重判；离线投影只是近似 | C-11 |
| 提示词 / 产品 recall 模式 | 24 条测试 / 文档 / 命名 / 格式 GT（20%） | 最多 +24 GT，R **+3.6pp** | 牺牲 precision / 噪声纪律；产品决策 | C-12 |
| 共同盲区标注 | both-missed 379 条（56%） | 先定性，不直接提升 | 抽样 50 条 | C-10 |

- 组合现实预期：R **25% → 30–31%**（+5.6–6.5pp）；追平 OCR 37% 还需提示词 / 产品口径决策或解决 379 条盲区。
- 不建议：更多全仓 / 原始上下文、全局 repair / no-issue、用 diff-only 提召回、单 rep 判 <2pp 效应。

## 2. 任务总表

| ID | 任务 | 动机 | 优先级 | 状态 | 验收证据 | 票 / 讨论 |
|---|---|---|---|---|---|---|
| C-01 | 显式 diff-only 91 条 3 轮成对复跑 | 108 单 rep 正结果需要跨数据集、跨轮次复现；确认不是判官 / 采样噪声 | P0 | TODO | 91 条同判官 3 轮成对：B 不比默认低 >1pp；非缓存 ≤60%；covered 不低于默认 −5；大 diff B 不低于默认 −2pp | — |
| C-02 | 必要上下文 Stage 0 标注 | 先证明「1-hop 契约事实」确实能改变判断，否则不进入实现 | P0 | TODO | 50–100 条漏检 GT：判定「必需 1-hop」占比 ≥15–20%，否则停止 | — |
| C-03 | 契约变更触发的 1-hop 上下文 | 补 recall 缺口；只补必要事实 | P1 | TODO | 34 条成对 3 轮：B +≥1.5pp 或 covered +≥5；P 回退 ≤2pp；非缓存 +≤15%；大 diff R +≥3pp；触发精确率 ≥30% | — |
| C-04 | 两遍结合（可选） | A/B 互补性未知；避免 naive union 的低边际 GT | P2 | TODO | union B ≥ A-only +1.5pp 或 covered +≥5；P 回退 ≤2pp；B-only marginal precision ≥25–30% | — |
| C-05 | 变更切片分组 | M-03 文件 / 语义分组失败；换「变更符号 + 1-hop 引用」因果耦合维度 | P2 | BLOCKED（依赖 C-03 正向） | 仅 11+ 文件；B 不低于 C-03；P 回退 ≤2pp | — |
| C-06 | diff-first 生成 + 窄验证 | 只对候选做 1-hop 验证，不做 no-issue 账本 | P2 | TODO | 先测互补性；P 提升且 recall 不降；成本 ≤ 当前默认 | — |
| C-07 | 候选覆盖：高风险 hunk 的 candidate / 带证据 skip | not-reached 62 / 121（51%），最大召回杠杆 | P0 | TODO | 高风险 hunk 的 candidate-hunk 率、62 条 GT 恢复数、成本上限；不重跑全局 no-issue | — |
| C-08 | 高风险 no-issue 复核 | 20 条 no-issue 中 13 条非风格（null / error / resource） | P1 | TODO | 13 条复核后的 GT 恢复；成本可接受；不新增 GT 埋没 | — |
| C-09 | 文件级最小视图 | 11 条未读文件 + 5 条 hunk 未读 | P2 | TODO | 每个变更文件至少一次变更符号 / 签名视图；未读文件 GT 恢复 | — |
| C-10 | 共同盲区 379 条标注 | 追平 OCR 不等于解决召回；先定性再建设 | P2 | TODO | 抽样 50 条：仓库级 / 既有 / 噪声 / 可执行缺陷 | — |
| C-11 | tips 口径 shadow evaluation | benchmark 用 reviews_all，产品看 tips；R 差 2.7pp | P0 | TODO | 用 tips.review + tips.suggestion 真实重判 108×3；报告双口径 P/R/B | — |
| C-12 | 提示词 / 产品 recall 模式 | 24 条提示词明确禁止的测试 / 文档 / 命名 / 格式 GT | P2 | DOING（full108 召回 +9.0pp；B 仅 +0.8pp；已实现 `promptMode=recall`，默认关闭） | full108：reviews_all R 25.05→34.02、B 31.18→31.95、P 41.29→30.12；tips R 22.29→28.06、B 29.28→31.55；covered 169.3→230；默认提示词字节不变 | [relax-prompt-full108.md](relax-prompt-full108.md) |
| C-13 | 提示词放宽拆因 | full108 同时放宽了「类型禁令」与「引入/加重」，无法拆分召回增益与 P3 噪声来源 | P1 | DOING（开关已实现；待两个单因素变体） | `limits.promptMode: default \| recall`；default 走原 `SYSTEM_PROMPT` / `PHASE_INSTRUCTIONS` / 证伪器 / 补漏提示；recall 才启用放宽文案；1480 tests pass | [relax-prompt-full108.md](relax-prompt-full108.md) |

状态口径：`TODO / DOING / BLOCKED / DONE / DROPPED`；DONE 必须有验收证据。

## 3. 当前焦点

- [ ] **C-11**：先用 `tips.review + tips.suggestion` 对 108 条做真实重判，确定产品召回基线；离线投影 R 22.3% vs reviews_all 25.0%。
- [ ] **C-12 / C-13**：full108 显示 full 放宽 R +9.0pp、B 仅 +0.8pp；先拆「类型禁令」与「引入/加重」两个单因素，再决定产品 recall 模式。
- [ ] **C-07**：设计高风险 hunk 分级（contract / data / control / resource）与 candidate / skip 流程；不重跑全局 no-issue。
- [ ] **C-02 / C-03**：Stage 0 优先 28 条契约 / 空值 / 错误 / 资源类 GT。
- [ ] **C-08**：复核 13 条高风险 no-issue（null 7 / error 4 / resource 5）。
- [ ] **C-10**：抽样 50 条 both-missed GT，判断 379 条盲区的性质。
- [ ] **C-01**：91 条复跑；注意其验收是 precision / 成本，不是召回。
- [ ] 评估显式 `diffOnly` 作为产品默认的开关形态（`limits.retrieval.diffOnly` 已实现，缺省 false）。

## 4. 里程碑

| 里程碑 | 内容 | 依赖 | 状态 |
|---|---|---|---|
| V1 | 证据整合与基线定稿 | E1–E3 + 91 重评 | DOING |
| V2 | C-01 91 条复现 | V1 | TODO |
| V3 | C-02 Stage 0 + C-03 34 条成对 | V2 通过 | TODO |
| V4 | 默认策略决策（diffOnly / minimal / 1-hop） | V2–V3 | TODO |
| V5 | 召回组合验证（C-07 + C-08 + C-03） | V4 | TODO |
| V6 | 产品口径决策（C-11 双指标 + C-12 recall 模式） | V5 | TODO |

## 5. 变更记录

- 2026-12-01：从 `dev@132007d` 切出 `exp-context-impact`；建本表。输入：M-11 票 / 讨论、材料包 `context-engineering-20261201`、exp-repo-review 的 diff-only 108（ADR-0125）、91 条重评。当前判断见 §1.3。
- 2026-12-01：登记召回提升方案 C-07–C-12；依据 §1.4 归因（121 条 OCR-only：62 未产生候选、39 判断偏、20 no-issue）与 tips 口径离线投影（R 22.3% vs reviews_all 25.0%）。
- 2026-12-01：C-12 提示词放宽 smoke50（前 50 / 321 GT，3 轮真实判官）：reviews_all P 33.64 / R **36.24** / B **34.89**（base 43.58 / 25.65 / 32.29）；tips 投影 P 40.38 / R **28.76** / B **33.59**（base 45.86 / 23.78 / 31.32）。style/doc+test GT 覆盖 14→21；召回增益跨 error/null/contract/perf。建议续跑剩余 58 条。见 [relax-prompt-smoke50.md](relax-prompt-smoke50.md)。
- 2026-12-01：C-12 full108（50+58 合并，3 轮真实判官）：reviews_all P 41.29→**30.12**、R 25.05→**34.02**、B 31.18→**31.95**、covered 169.3→230；tips P 42.69→36.05、R 22.29→**28.06**、B 29.28→**31.55**。召回增益跨类型，但新增 finding 边际 precision ≈16.5%，rest58 B 为 −0.9pp；结论：作为独立 recall 模式候选，不作默认；登记 C-13 拆因。见 [relax-prompt-full108.md](relax-prompt-full108.md)。
- 2026-12-01：C-13 实现 `limits.promptMode: "default" | "recall"`（缺省 default）。default 的 system / phase 5/6 / 证伪器 / 补漏提示保持原字节；recall 才替换放宽文案。已更新配置模板与 `PiAgent.example.jsonc`；1480 tests pass，replay trace 仍因既有 tips-style 字节漂移（2913 vs 3322）未命中，与本次开关无关。

## 6. 参考文件

- 材料包入口：`D:\Project\context\context-engineering-20261201\README.md`
- M-11 票：`git show exp-multifile-recall:.scratch/exp-multifile-recall/issues/M-11-minimal-context/ticket.md`
- M-11 讨论：`git show exp-multifile-recall:.scratch/exp-multifile-recall/issues/M-11-minimal-context/discussion.md`
- diff-only 108：`bench/experiments/2026-12-01-diffonly-108/README.md`
- ADR：`docs/adr/0125-diff-only-ablation.md`
- 研讨文章：`docs/design/代码检视上下文工程-文献与实证分析.md`
- 召回缺口归因：`.scratch/exp-context-impact/recall-miss-analysis-20261201.md`
- 复算脚本：`.scratch/exp-context-impact/analyze_recall_miss.py`
- tips 口径投影脚本：`.scratch/exp-context-impact/analyze_tips_metrics.py`（matched-108：R 22.3% vs reviews_all 25.0%）
