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
| C-06 | diff-first 生成 + 窄验证 | 只对候选做 1-hop 验证，不做 no-issue 账本；2026-12-06 定为 diffOnly 的生产采用形态（纯 diff 不能裸用，见 [final-routing-policy.md](final-routing-policy.md) §8） | P1 | TODO | 先测互补性；P 提升且 recall 不降；成本 ≤ 当前默认；**clean-PR FP/PR ≤ A′（diffOnly 转正前提）** | — |
| C-07 | 候选覆盖：高风险 hunk 的 candidate / 带证据 skip | not-reached 62 / 121（51%），最大召回杠杆 | P0 | TODO | 高风险 hunk 的 candidate-hunk 率、62 条 GT 恢复数、成本上限；不重跑全局 no-issue | — |
| C-08 | 高风险 no-issue 复核 | 20 条 no-issue 中 13 条非风格（null / error / resource） | P1 | TODO | 13 条复核后的 GT 恢复；成本可接受；不新增 GT 埋没 | — |
| C-09 | 文件级最小视图 | 11 条未读文件 + 5 条 hunk 未读 | P2 | TODO | 每个变更文件至少一次变更符号 / 签名视图；未读文件 GT 恢复 | — |
| C-10 | 共同盲区 379 条标注 | 追平 OCR 不等于解决召回；先定性再建设 | P2 | TODO | 抽样 50 条：仓库级 / 既有 / 噪声 / 可执行缺陷 | — |
| C-11 | tips 口径 shadow evaluation | benchmark 用 reviews_all，产品看 tips；R 差 2.7pp | P0 | TODO | 用 tips.review + tips.suggestion 真实重判 108×3；报告双口径 P/R/B | — |
| C-12 | 提示词 / 产品 recall 模式 | 24 条提示词明确禁止的测试 / 文档 / 命名 / 格式 GT | P2 | DOING（full108 召回 +9.0pp；B 仅 +0.8pp；已实现 `promptMode=recall`，默认关闭） | full108：reviews_all R 25.05→34.02、B 31.18→31.95、P 41.29→30.12；tips R 22.29→28.06、B 29.28→31.55；covered 169.3→230；默认提示词字节不变 | [relax-prompt-full108.md](relax-prompt-full108.md) |
| C-13 | 提示词放宽拆因 | full108 同时放宽了「类型禁令」与「引入/加重」，无法拆分召回增益与 P3 噪声来源 | P1 | DOING（recall-neutral 负结果；待 type / origin 单因素） | `limits.promptMode: default \| recall \| recall-neutral`；smoke50 neutral P 34.27/R 29.08/B 31.46，低于 default 的 32.29 与 recall 的 34.89；neutral 减少 P3 但被召回回吐抵消 | [recall-neutral-smoke50.md](recall-neutral-smoke50.md) |
| C-14 | 大 MR 边界与 hunk 覆盖 | OCR 差距集中在 ≥6 文件；不是 diff 截断，而是单遍 + 覆盖补漏硬上限。已实现「按文件分批 + lite」并跑完 108 全量（43 大 MR + 65 小 MR，同构建同判官）：覆盖目标达成（not-reached 965→426、budget 635→103），但 **B 与 A′ 完全相同（31.7%）**，召回 +3.4pp 被精度 −4.0pp 抵消；11–20 桶明确回退（B 31.1→27.4）。**E 臂（分片 + 完整六阶段）修正归因：回退主要来自 lite，分组本身在 11–20 有效（34.0 vs 27.4）** | P0 | DOING（E 臂推翻“分组无效”：11–20 分片 + 完整六阶段 B 34.0 vs C 27.4、配对 +3.4，接近/超过 OCR 33.2；扩桶后确认收益是 11–20 专属：6–10 不如 C、21+ 与 C 持平但成本 2.8×；待二次生成） | 108：C 32.7/30.9/31.7 vs A′ 39.8/26.3/31.7 vs OCR 32.6/37.6/34.9；配对 ΔP −4.0 / ΔR +3.4 / ΔB +0.3（44 胜 34 负 30 平）；逐桶 1–4 持平、5 −2.6、6–10 −1.8、11–20 −5.8、21+ −8.1（对 OCR）；小 MR 0 次分片。**E（11–20，21 例）：E 33.5/34.5/34.0 vs C 26.9/27.9/27.4 vs A′ 48.4/22.9/31.1 vs OCR 31.4/35.2/33.2；E vs C 配对 +3.4（11/6/4）；lite 本身 −4.2（B 26.9 vs A′ 31.1）** | [c14-arms-status.md](c14-arms-status.md) · [c14-e-arm-report.md](c14-e-arm-report.md) · [c14-file-sharding-status.md](c14-file-sharding-status.md) · [c14-chunked-lite-overnight-report.md](c14-chunked-lite-overnight-report.md) |
| C-15 | OCR 全量语言清单（中文） | 旧 `defect` 子集删掉拼写/命名/注释/测试覆盖，且缺 Rust/PHP 等 59 份清单；在 C14 前验证全量清单能否提升 recall | P0 | DONE（负结果，不采用全量；代码保留 opt-in） | smoke50：recall P 33.64/R 36.24/B 34.89 → ocr-lang P 29.39/R 31.57/B 30.44；generated 324→313、hits 109→92；Rust/PHP/Svelte/Shell 未兑现，损失集中 error/null/contract/style。见 [recall-ocr-lang-smoke50.md](recall-ocr-lang-smoke50.md) | [recall-ocr-lang-smoke50.md](recall-ocr-lang-smoke50.md) |
| C-16 | 组级多档路由（L0–L3）+ 深浅分箱 + 相关性约束 | C-14 证明「分片 + 完整阶段」在 11–20 有效但 E 全 full 成本 2.37M；E 的浅片占 65% token，按 MR 贴档会错配混合 MR。需要按组选阶段与工具，并让浅/深分箱同质化 | P0 | DOING（V0 FAIL；V1 完成；V4a 不可判读、V4b 候选；三段式 r1 不可判读；待 1 文件同批配对） | G 30.0 vs E 34.0（配对 −2.1）；V4a 29.8（配对 −1.3，token −13.5%，深片对照 −43 covered）；V4b 30.6（配对 −0.2，token −15%，浅片 token −36%）。三段式 r1：108 B 31.6 vs 四段式 36.0 vs OCR 34.9；**1 文件 diffOnly 45.2 vs A′ 44.4（+0.8，token −83%）**；2–10 同配置 −3.5、11–20 同配置 −7.6；E 重判 34.8，判官仅 +0.8 → 生成批次漂移。下一步：1 文件 13 实例 A′ vs diffOnly 同批配对（各 3 次） | [ticket](issues/C-16/ticket.md) · [讨论](issues/C-16/discussion.md) · [设计](group-routing-and-depth-packing-20261202.md) · [G](c14-g-arm-report.md) · [V4](c14-v4-arm-report.md) · [三段式 r1](c14-three-stage-r1-report.md) |
| C-17 | 外部测评集 code-review-bench（50 PR / 173 GT） | 本仓 108 是内部集；需要一个外部 hold-out 验证大 MR 路由和泛化，尤其 21+ | P1 | DOING（50/50 已跑完；仓库为变更文件快照，待全仓复跑） | **完整三段式 50 PR**：50/50 成功、422 findings、60.48M token；官方 step3 三判官中位数 **All P 30.5/R 67.1/F1 42.0/F2 54.1**，Core F1 41.7，Strict 39.1。分桶 F1/F2：2–10 45.0/50.8、11–20 43.7/59.2、21+ 38.5/55.9；判官全一致 98.1%。2–10 子集仍为 F1 43.8–45.8。仓库是变更文件 head 快照，E/C 为保守下界；`step2_5` 去重未做 | [完整 50 PR 报告](code-review-bench-three-stage-50-report.md) · [讨论](issues/C-17/discussion.md) · [2–10 报告](code-review-bench-diffonly30-report.md) |
| C-18 | 21+ OCR 式语义分组 | 21+ 是唯一未解决桶（C 33.2 / E 34.1 / OCR 41.3）；验证是否分组边界问题 | P1 | DONE（负结果，不采用） | S（语义组+A′/3轮）B 30.5；S1（语义组+full/1轮）B 32.4，vs A′ +7.1、vs C −2.3、vs E −1.5、vs OCR −5.5；S1 成本 19.0M，高于 C 16.4M。语义分组比单遍好，但没超过 4 文件分片；21+ 缺口更像跨组契约/调用链事实，不是分组边界。n=4、单次生成 | [报告](c14-semantic-21plus-report.md) · [讨论](issues/C-18/discussion.md) |
| C-19 | 21+ 候选验证（12 样本） | 21+ 的 C/E 召回接近 OCR，但 P 低 8–9pp；验证“对 C 候选做 1-hop 事实校验”能否低成本提升 B | P1 | DONE（内部 +1.6、外部 +0.1，不达门槛） | 12 样本 = 内部 4 + CRB 8；C 候选 240 条，删 17（7.1%）。**内部 C 33.2→34.8（P +2.4、R 不变）**；CRB 官方 step3 三判官中位数 **F1 38.5→38.6（P +0.4、R −2.0、F2 55.9→55.4）**。删除率低、外部快照限制 1-hop；低风险但低收益，不采用为默认 | [报告](c14-candidate-verification-21plus-report.md) · [讨论](issues/C-19/discussion.md) |
| C-20 | 检视目标预设（PR 准确率 / 仓召回） | PR 与全仓目标不同：PR 误报成本高、仓漏报成本高；现有单点开关需要用户自己拼自洽组合，且共用同一组 limits | P0 | DONE（配置 + 运行时 + 模板 + 测试 + ADR 已落地） | 新增 `limits.reviewPriority: { mr, repo }`（precision / balanced / recall），**缺省 mr=precision / repo=recall**；`ResolvedConfig.repoLimits` 独立解析，全仓路径读它；显式键优先。**`diffOnly` 不进 precision 预设**：测评集 P +4.3 但干净 PR FP/PR 未测，保持独立路由开关。1528 tests pass、build 通过；见 [ADR-0132](../../docs/adr/0132-review-priority-presets.md) | — |
| C-21 | 严格提示词 + verification 门（12 实例快速验证） | precision preset 下，只报「已确认 + 可执行」能否提升 P；再加 verification 字段 + Phase 6 门禁是否进一步收益 | P1 | DONE（A 提 P 但降 R/B；B 无增量） | 12 实例 / 174 GT，1 次生成、3 轮判官、12 并发。**baseline P 42.7/R 8.4/B 14.1（gen 32）；A P 55.0/R 6.3/B 11.3（gen 20）；B P 52.6/R 5.7/B 10.3（gen 19）**。A 误杀 9 条 baseline GT、新增 5；B 误杀 8、新增 3。B 门禁仅拒绝 1 条（unverified 3.7%）。结论：A 用召回换准确率，方向明确但未达统计显著；B 不默认开启；召回瓶颈在生成量/覆盖，不在提示词严格度 | [报告](quick-strict-prompt-report.md) · [讨论](issues/C-21/discussion.md) |
| C-22 | 全量 108：A′+A 与 precision+A 的 P 对比 | 目标指标为 P；12 实例的 A 提 P 可能只是小样本噪声，需全量确认严格提示词在 A′ / precision 两底座上的 P 增量 | P1 | DONE（第一轮负结果，不补第二轮） | 108 实例 / 676 GT。**A′ baseline P 41.3/R 25.1/B 31.2（gen 377）；A′+A 36.8/17.1/23.4（gen 285）；P0 45.7/17.6/25.4（gen 231）；P+A 48.5/10.7/17.5（gen 136）**。P+A 仅比 P0 +2.8pp（CI 跨 0），增益只在 1–5 桶（54.0 vs 45.3），6–10/11–20 持平、21+ 回退（28.6 vs 50.0）。GT：A′+A 净丢 54，P+A 净丢 47。结论：严格提示词不提升全量 P；A′+A 全面回退；不采用 A 作为 P 优化项，不补第二次生成 | [报告](full108-strict-p-first-round.md) · [讨论](issues/C-22/discussion.md) |

状态口径：`TODO / DOING / BLOCKED / DONE / DROPPED`；DONE 必须有验收证据。

## 3. 当前焦点

- [ ] **C-11**：先用 `tips.review + tips.suggestion` 对 108 条做真实重判，确定产品召回基线；离线投影 R 22.3% vs reviews_all 25.0%。
- [ ] **C-14**：归因已完成（`c14-ocr-large-mr-context-analysis.md`）：大 MR 差距来自单遍 + coverage repair 硬上限，不是 diff 截断。策略草案见 `c14-chunked-lite-strategy.md`：按「代码文件数 × 变更行数」分桶，大 diff 用 ≤4 文件/片的 lite（Phase 5+6），50+ 小 diff 用单遍/少量片 + 扩大 diff 上下文；下一步先做离线切片模拟，再跑 11–20 / 21+ 单 rep 筛选。
- [ ] **C-16**：V0 FAIL；V4a 不可判读、V4b 候选；三段式 r1 不可判读（1 文件 diffOnly +0.8，但 2–10/11–20 同配置漂 −3.5/−7.6）。下一步只做 **1 文件 13 实例 A′ vs diffOnly 同批配对**（各 3 次、交错、统一重判）；V4c 随机对照可并行。见 [ticket](issues/C-16/ticket.md)、[三段式 r1 报告](c14-three-stage-r1-report.md)。
- [ ] **C-17**：完整 50 PR 三段式基准跑完：50/50 成功、422 findings、60.48M token；官方 step3 三判官中位数 **All F1 42.0 / F2 54.1**（2–10 45.0/50.8、11–20 43.7/59.2、21+ 38.5/55.9），判官全一致 98.1%。仓库为变更文件 head 快照，E/C 为保守下界；下一步补全仓 clone 复跑、`step2_5` 去重、OCR 对照。见 [完整 50 PR 报告](code-review-bench-three-stage-50-report.md)。
- [x] **C-15**：OCR 全量语言清单 smoke50 对照 recall：负结果（R −4.67pp / B −4.45pp），不采用全量；保留 `profile=ocr` 为 opt-in 实验面。见 [recall-ocr-lang-smoke50.md](recall-ocr-lang-smoke50.md)。
- [ ] **C-12 / C-13**：full108 显示 full 放宽 R +9.0pp、B 仅 +0.8pp；recall-neutral 已证明「不禁止也不提」会掉 B，下一步拆「类型禁令」与「引入/加重」两个单因素，再决定产品 recall 模式。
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
- 2026-12-01：C-13 `recall-neutral` smoke50（不禁止也不提类型）：P **34.27** / R **29.08** / B **31.46**，低于 default（43.58/25.65/32.29）与 recall（33.64/36.24/34.89）；P3 从 recall 的 137 降到 95、style 从 147 降到 107，但召回回吐 7.16pp，B 反而下降。结论：不采用 neutral，保留 recall；见 [recall-neutral-smoke50.md](recall-neutral-smoke50.md)。
- 2026-12-01：按变更文件数拆 OCR 差距（full108）：recall 在 1–4 文件 MR 的 R 不低于 OCR（2/3 文件高 10.1/15.6pp），差距集中 6–10（+6.9pp）、11–20（+8.0pp）、21+（+26.4pp）；覆盖账本显示 11–20 的 not-reached 65.8%、20/21 例 `too-many-files`，21+ 81.3%、3/4 例。登记 C-14 大 MR 边界/覆盖；见 [ocr-gap-by-filecount.md](ocr-gap-by-filecount.md)。
- 2026-12-01：C-14 对比 OCR 代码与会话归因：差距不是 diff 截断（`truncated` 原因恒 0，boundary 只标 degraded），而是单遍 + coverage repair 硬上限（`maxRequests=8` / `maxChars=24000`）。11–20 桶 not-reached 70.6%（budget 60.0%），21+ 85.3%（budget 77.4%）；我方 get_file 在 1–20 文件间稳定在 9.7–12.9 次/实例，OCR `file_read` 从 20 涨到 155 次/实例；OCR 按 `GROUPING_MIN_FILES=4` / `maxFilesPerGroup=10` 语义分组，每组独立 sub-agent（lvgl 35 文件拆 8 组、431 次工具调用 vs 我方 1 轮 42 次）。结论：优先做 diff 侧按文件切片 + 按组预算（语义分组另走 C-05 评估），单提 `maxFiles` 无效。见 [c14-ocr-large-mr-context-analysis.md](c14-ocr-large-mr-context-analysis.md)。
- 2026-12-01：C-14 起草「分批 + lite」策略（讨论稿）：用「代码文件数 × 变更行数」二维分桶，5–30 / 30–50 大 diff 按 ≤4 文件/片、lite 只跑 Phase 5+6；50+ 小 diff 不按 4 切，改为单遍/少量片 + diff 上下文 ±10–20 行。关键修正：①文件数不能单独决定，50 文件 100 行不应切 13 片；②lite 保留 Phase 6；③切片需配「每文件过一遍」义务/片内覆盖，否则只是把忽略摊到每片；④30–50 整文件读要设片内预算。复用 `shard-planner` 的文件块装箱与 `mergeCoverageLedgers`，不重开 C-05 语义分组。见 [c14-chunked-lite-strategy.md](c14-chunked-lite-strategy.md)。
- 2026-12-01：C-15 实现 `limits.languageRules.profile = "defect" | "ocr"`。`defect` 保持 ADR-0118 旧子集；`ocr` 按 OCR `path_rule_map` 注入 64 份全量中文清单（含拼写/命名/注释/测试覆盖，覆盖 Rust/PHP/Svelte/Shell 与配置文件）。翻译源在 `.scratch/exp-context-impact/ocr-rule-zh/`，生成物 `packages/review-pi/src/knowledge/ocr-language-rule-texts.ts`。1485 tests pass、build 通过；smoke50 运行中（配置 digest `af23169b7f82`）。
- 2026-12-01：C-15 smoke50 结果（3 轮真实判官）：recall P 33.64/R 36.24/B 34.89 → recall+OCR 全量语言 P **29.39**/R **31.57**/B **30.44**；tips 40.38/28.76/33.59 → 36.55/25.76/30.21；generated 313、hits 92、covered 101.3。相对 recall 全线下降，且 generated/hits 同时减少，不是单纯噪声；Rust/PHP/Svelte/Shell 未带来增益，损失集中在 error/null/contract/style。结论：不采用全量 OCR 清单，保留 `profile=ocr` 仅作 opt-in；C14 仍是主杠杆。见 [recall-ocr-lang-smoke50.md](recall-ocr-lang-smoke50.md)。

## 6. 参考文件

- **全量总览（当前入口）**：[实验数据与结论总览-20261203.md](实验数据与结论总览-20261203.md)（内部 108 + 外部 CRB 50 的全部数据、口径、结论分级、证伪清单）
- 材料包入口：`D:\Project\context\context-engineering-20261201\README.md`
- M-11 票：`git show exp-multifile-recall:.scratch/exp-multifile-recall/issues/M-11-minimal-context/ticket.md`
- M-11 讨论：`git show exp-multifile-recall:.scratch/exp-multifile-recall/issues/M-11-minimal-context/discussion.md`
- diff-only 108：`bench/experiments/2026-12-01-diffonly-108/README.md`
- ADR：`docs/adr/0125-diff-only-ablation.md`
- 研讨文章：`docs/design/代码检视上下文工程-文献与实证分析.md`
- 召回缺口归因：`.scratch/exp-context-impact/recall-miss-analysis-20261201.md`
- 复算脚本：`.scratch/exp-context-impact/analyze_recall_miss.py`
- tips 口径投影脚本：`.scratch/exp-context-impact/analyze_tips_metrics.py`（matched-108：R 22.3% vs reviews_all 25.0%）
- 2026-12-01（夜）：C-14 通宵实验（12 实例 / 189 GT，A'/P/C 串行，3 轮判官）。结论：分批 + lite 在 6–20 桶全胜（配对 ΔP +2.6 / +7.1、ΔR +8.8 / +13.3、ΔB +8.0 / +14.9），11–20 not-reached 71.1%→15.1%（budget 96→0）、21+ 83.3%→23.4%（budget 190→43），跨片 GT 丢失 6%；21+ 是召回换精度（ΔR +20.9 / ΔP −15.2），池化 P 47.8%→38.9%。成本 2.4× base、0.45× OCR。建议 6–20 默认开启 `minFilesToSplit=6`/`maxFilesPerShard=4`/`phaseProfile=lite`，21+ 先跑 E 臂（4 文件 + full）隔离 lite。见 [c14-chunked-lite-overnight-report.md](c14-chunked-lite-overnight-report.md)。
- 2026-12-02：C-14 全量 43 个大 MR 复跑（A'/C 串行，各 3 轮判官，394 GT）**推翻 12 集结论**。C：P 29.4/R 31.0/B 30.1 vs A' 41.1/23.4/29.8 vs OCR 32.0/38.1/34.8；配对 ΔP −10.6、ΔR +8.2、ΔB +1.1（21 胜 14 负/8 平）。分桶：6–10 配对 +5.6（11/3）、11–20 **−4.3（7/10，ΔP −23.6）**、21+ +9.4（3/1）。覆盖目标达成（11–20 not-reached 66.2%→19.4%、budget 430→34；21+ 79.8%→23.8%），但新增覆盖的边际精度只有 9–24%。判定：机制有效、产品收益不成立；11–20 关闭、6–10 试点、21+ 扩样。见 [c14-chunked-lite-overnight-report.md](c14-chunked-lite-overnight-report.md) §4.4。
- 2026-12-02（全量）：C-14 跑完 108 全量（43 大 MR + 65 小 MR，A′/C 同构建同判官）。**C 与 A′ 的 B 完全相同（31.7%）**：P 39.8→32.7、R 26.3→30.9，配对 ΔP −4.0/ΔR +3.4/ΔB +0.3（44 胜 34 负 30 平）。逐桶 B：1–4 34.2=34.2、5 33.5→34.6、6–10 30.5→32.7、11–20 31.1→27.4、21+ 23.2→33.2。覆盖 not-reached 965→426、budget 635→103，但新增覆盖边际命中率仅 9–24%。小 MR 65 例 0 次分片。成本 1.77× A′、0.44× OCR。判定 DONE（负结果）：策略不采用，实现保留为默认关闭的配置门控。见 [c14-chunked-lite-overnight-report.md](c14-chunked-lite-overnight-report.md) §4.5。
- 2026-12-02（续）：C-14 补上策略矩阵缺的两项并做 smoke：①`limits.split.minChangedLines`（缺省 0；c2 设 200）——文件数触发同时要求变更行数达标；②分片装箱改为均衡分配（5→3+2、6→3+3、10→4+3+3、9→3+3+3，仍受 60k 字符与同路径不拆片约束）。全量测试 1499 passed / 1 skipped。smoke：gofr@b9cdcbb（5 文件/215 行）切 3+2 且 0 not-reached；browser-use@0b21e50（5 文件/135 行）不切、六阶段全跑。已知缺口：分片跑的聚合 audit 不落 `phaseLog`，lite 跳过阶段只能靠单元测试与请求量推断。正在跑 14 个 5 文件实例的对照。
- 2026-12-02（reanchorDiff）：C-14 子实验「Phase 5 重新锚定 diff」实现并跑完 25 实例（11–20 21 个 + 21+ 4 个，A′/full/index 同判官 3 轮）。**证伪**：full B 29.4→24.5（配对 ΔB −3.9，9/14/2）、index 29.4→23.2（ΔB −5.8，7/13/5）；两臂都是多生成少命中，not-reached 不变。`full` 把 diff 放到零距离仍负向，说明「diff 被推远」不是瓶颈；Phase 5 内仍可调工具、锚定只出现一次也会衰减。默认保持 `reanchorDiff=off`，开关保留。见 [c14-reanchor-diff-report.md](c14-reanchor-diff-report.md)。
- 2026-12-02（成本对照）：A′/C/c2/recall vs OCR 按文件区间重算效果与成本。1–4 我们 B 34.2 vs OCR 33.6、token 43%；5/6–10 差 2.6–4.0pp（C 达 OCR 的 93–95%，token 36–43%）；11–20 c2 B 31.7 vs 33.2（95%，token 39%、工具 40%），但配对 vs A′ −0.1；21+ C 33.2 vs 41.3（80%，token 40%），c2 28.2。见 [arm-vs-ocr-by-filecount-20261202.md](arm-vs-ocr-by-filecount-20261202.md)。
- 2026-12-02（臂总表）：C-14 各臂说明/状态/结果汇总：A/A′/P/C/c2/reanchor 已跑，B/D/E 未开始（B/D 配置已建，E 未建）。P 配对 −2.3、C 108 配对 +0.3（B 31.7=A′）、c2 同 57 集配对 −0.5、reanchor full −3.9 / index −5.8。E 仍是唯一能隔离「lite 副作用 vs 分片本身」的未跑实验。见 [c14-arms-status.md](c14-arms-status.md)。
- 2026-12-02（路由估算）：按文件数拼臂（2 文件 diffOnly、5/6–10 diffOnly、3/4 C、11–20 c2、21+ C、1 文件 A′）样本内 B 36.2（P 40.0/R 33.0），保守规则 34.6，均超/接近 OCR 34.8；但 2-fold 交叉验证样本外仅 **33.2–33.5**（随机/repo 分组），比 A′ 高 1.7–2.0pp、仍比 OCR 低约 1.4pp。成本 586–684k token/实例（OCR 的 26–31%）。结论：可低价接近 OCR，不能稳定超过；瓶颈仍是 11–20/21+。见 [routing-estimate-20261202.md](routing-estimate-20261202.md)。
- 2026-12-02（B/E 2×2）：11–20 的 21 实例跑完 B（单遍+lite）与 E（4 文件/片 + 完整六阶段）。**B 26.9（配对 −4.2，4/12/5）证明 lite 本身负向；E 34.0（P 33.5/R 34.5）vs C 27.4，配对 +3.4（11/6/4），池化 +6.6，接近/超过 OCR 33.2；E vs A′ 配对 −0.9、池化 +2.9；**2026-12-04 同批 E rep2 vs A′ rep2 配对 +5.7（11/7/3）、池化 +4.0（32.7 vs 28.7），rep1 的配对负值是批次假象，E 保留默认**。成本 E 2.37M/实例（OCR 66%）。结论：C-14 的负结果应归因于 lite，不是分片；分组 + 完整阶段在 11–20 有效。下一步扩 6–10/21+ 并做二次生成。见 [c14-e-arm-report.md](c14-e-arm-report.md)。**
- 2026-12-02（E 扩桶）：E 在 6–10（18）与 21+（4）补跑完，3 轮判官。**E 的收益是 11–20 专属**：6–10 E 31.7 vs C 32.7（配对 −4.1，6/11/1），21+ E 34.1 vs C 33.2（配对 −0.7，2/1/1）但 token 11.6M 是 C 的 2.8×、比 OCR 10.2M 还贵；21+ 仍 7pp 落后 OCR。路由固定为 1 A′ / 2–10 diffOnly / 11–20 E / 21+ C（实验档）。见 [c14-e-arm-report.md](c14-e-arm-report.md) §6。
- 2026-12-02（最终路由）：定稿 [final-routing-policy.md](final-routing-policy.md)：**1 文件 A′ / 2–10 diffOnly / 11–20 E / 21+ C（实验档）**；叠加“契约类加 context/rule skill、无逻辑变更过滤”。样本内 B 36.0（P 39.1/R 33.3，712k token，OCR 的 32%）；21+ 回 A′ 则 B 35.4（608k）。样本外预期 34–35.5。上线前必须：diffOnly/E 第二次生成、21+ 扩到 ≥10、repo hold-out、契约触发 precision/recall。
- 2026-12-02（总归档）：把本轮全部分析汇总到 [exp-context-impact-archive-20261202.md](exp-context-impact-archive-20261202.md)：臂总表、按文件区间效果/成本、深度规律（6–10 行/文件 ρ −0.51；11–20 E 只在深半段有效）、路由演进（无分流 → 一维文件数 → 形状路由）、工具使用、OCR 差距归因、证伪清单、200 文件生产建议、验证计划。**作为本分支当前分析的总入口。**
- 2026-12-02（C-16 设计归档）：把「低/中/高多级 + 组级工具路由」「浅组多放、深组少放」「分箱是否结合相关性」三次讨论归档为 [group-routing-and-depth-packing-20261202.md](group-routing-and-depth-packing-20261202.md)，登记 C-16（TODO）与 V0–V7 验证：G 评测 → 离线分箱模拟 → H1 纯深度分箱 → H2 强边约束 → T1 浅片工具限制 → 契约触发器 → 二次生成/hold-out。核心结论：路由单元是组；深度决定档位与容量、相关性决定边界；强边硬约束、弱边偏好、枢纽文件不聚类；浅片多放必须保住每文件 8 次工具预算。票/讨论见 [issues/C-16/ticket.md](issues/C-16/ticket.md)、[issues/C-16/discussion.md](issues/C-16/discussion.md)。
- 2026-12-02（G 臂结果）：11–20 的 21 实例跑完 G（片内平均深度 >20 走 full，否则 lite）。**G P 29.1/R 31.0/B 30.0，落在 C 27.4 与 E 34.0 之间**；vs E 池化 −4.0、配对 −2.1（6/11/4），token 1.90M 只省 20%（80%）；vs C B +1.4、token +12%。片级：full 29 片 P 31.9 vs lite 55 片 P 25.8；201 条 GT 中 120 条（59.7%）在浅文件。**「深度 → 跳 Phase 1–4」证伪**；V1 模拟：84→60 片、混装 44%、平均深度误判 12 片仅覆盖 26 GT、强边切断 71%→58%、200 文件仍 28 片。C-16 转为 H1′（全 full + 分箱 + 每文件预算）与 T1（浅片限工具、不跳阶段）。见 [c14-g-arm-report.md](c14-g-arm-report.md)。
- 2026-12-02（V4a/V4b）：11–20 的 21 实例跑完两种「六阶段 + 浅片收工具」。**V4a（浅片只读）P 30.4/R 29.2/B 29.8，配对 −1.3，token −13.5%**；但深片同配置掉 43 covered（ComfyUI 21→6、unionlabs 12→3、immich 16→9），浅片 +11，整臂不可判读。**V4b（浅片每文件 8 次）P 29.9/R 31.3/B 30.6，配对 −0.2，token −15%**；浅片 token −36%（641k→410k/片）、covered −6，深片同配置 −13，说明预算至少没有明显伤害，是唯一候选。池化 B 被少数高 GT 实例单次生成波动主导；下一步 V4c 同批浅片 1:1 随机对照，通过后再考虑采用。见 [c14-v4-arm-report.md](c14-v4-arm-report.md)。
- 2026-12-03（三段式 r1）：1–10 diffOnly（83）+ 11–20 E（21）+ 21+ C（4）跑完并 3 轮评测。108 总 **B 31.6 vs 四段式 36.0 vs OCR 34.9**；但 **1 文件 diffOnly 45.2 vs A′ 44.4（+0.8，token 347k→58k）**，2–10 同配置 −3.5、11–20 同配置 −7.6。用当前判官重评 E 原生成：34.0→34.8（判官仅 +0.8），确认 11–20 的 26.4 是**生成批次漂移**。波动按策略：full agentic（E）> diffOnly > lite（C）；按规模：11–20 池化波动最大，小桶 per-instance sd 高主要是 GT 粒度。结论：r1 不可判读，下一步只做 1 文件 13 实例 A′ vs diffOnly 同批配对（各 3 次）。见 [c14-three-stage-r1-report.md](c14-three-stage-r1-report.md)。
- 2026-12-03（外部集可行性）：分析 `D:\Project\bench\code-review-benchmark` 离线集：50 PR / 5 仓库 / 173 GT。diff 中位 7.5 文件 / 280 行 / 21k 字符，p90 957 行，最大 106 文件 / 3,293 行 / 252k 字符；11+ 占 38%。四段式估算 **86–101M token**、首轮 1.5–2.5h；106 文件 PR 需 `maxShards≥32`；判官默认 Claude/GPT，与本仓 deepseek-v4-pro 不可直接比。可以跑，但需补 base/head、5 个仓库、106 文件片数上限。见 [code-review-bench-feasibility-20261203.md](code-review-bench-feasibility-20261203.md)。
- 2026-12-03（外部集 2–10 试跑）：30 个 2–10 文件 PR 用空 repo + diffOnly 跑通：30/30 成功、127 findings、3.15M token、约 25 分钟；**file+line 127/127 落在变更 hunk（100%）**。judge `deepseek-v4-pro` 1 轮：**All P 41.7/R 55.6/B 47.7**（45/81），Core 40.9/58.7/48.2，Strict 36.2/59.4/45.0。零命中案例抽查（sentry#95633/style、sentry#92393/分页器）是内容不同，判官没有乱匹配。输出映射与判官可用；下一步 11–20（需仓库）、21+（`maxShards≥32`）。见 [code-review-bench-diffonly30-report.md](code-review-bench-diffonly30-report.md)。
- 2026-12-03（外部集官方 step3 三判官重算）：按 CRB `step3_judge_comments.py` 全矩阵语义重算 30 PR（359 golden×candidate 对/判官），修正简化口径的 FP 记账。三判官 `deepseek-v4-pro` / `glm-5.3-flash` / `MiniMax-M3.1-Flash` 各自报分：**All F1 43.8 / 45.0 / 45.8（F2 49.5 / 50.8 / 51.8）**；Core 44.3–46.4，Strict 40.9–43.2。pair 级一致率 98.6–99.4%（κ 0.945–0.978），golden 级 96.3–97.5%（κ 0.925–0.950）。简化口径 47.7 不再使用。未做 `step2_5` 语义去重，也未走 GitHub PR 管线；不是 CRB 官方 Claude/GPT 判官。见 [code-review-bench-diffonly30-report.md](code-review-bench-diffonly30-report.md) §2.1。
- 2026-12-03（CRB 完整 50 PR 三段式基准）：1–10 diffOnly / 11–20 E / 21+ C 全量跑完，50/50 成功、422 findings、60.48M token（2–10 3.15M、11–20 23.68M、21+ 33.63M）。官方 step3 全矩阵、三判官各自报分，中位数 **All P 30.5/R 67.1/F1 42.0/F2 54.1**，Core 41.7、Strict 39.1；分桶 F1/F2：2–10 45.0/50.8、11–20 43.7/59.2、21+ 38.5/55.9；1 文件 n=1 不可判。判官 pair 级全一致 98.1%、golden 级 96.0%。仓库由 GitHub API + raw 按变更文件重建 head 快照（20/20，0 missing），不是全仓 clone，E/C 应视为保守下界；未做 `step2_5` 去重。见 [code-review-bench-three-stage-50-report.md](code-review-bench-three-stage-50-report.md) 与 [C-17 discussion](issues/C-17/discussion.md)。
- 2026-12-04（E rep2 vs A′ rep2 同批）：11–20 的 21 实例，E 与 A′ 在同一时间段、同一仓库快照上背靠背交错各跑一次，3 轮判官。**E rep2 B 32.7（P 34.1/R 31.3）vs A′ rep2 28.7（P 44.8/R 21.1）：配对 ΔB +5.7（11/7/3）、池化 +4.0、ΔR +14.8、ΔP −3.5**。E rep2 vs E rep1 +3.5，A′ rep2 vs A′ rep1 −3.1；rep1 的“E vs A′ 配对 −0.9”是批次假象。逐实例 ΔB sd 20.4，95% CI −3.6～+15.0，方向明确但未达显著。结论：11–20 默认保留 E；下一步扩 repo hold-out，不再堆同一批 rep。见 [c14-e-arm-report.md](c14-e-arm-report.md) §7。
- 2026-12-04（21+ 语义分组）：按 OCR grouping prompt（仅文件元数据、≤10 文件/组）对 4 个 21+ 实例分组，每组单独跑 review-pi。**S（每组 A′/3 轮）B 30.5；S1（每组 full/1 轮、不再 4 文件切分）B 32.4**；对照 A′ 23.2、C 33.2、E 34.1、OCR 41.3。S1 vs A′ +7.1、vs C −2.3、vs E −1.5、vs OCR −5.5；S vs S1 仅 −0.2，轮次不是主因。成本 S1 19.0M > C 16.4M。结论：语义分组能救单遍但没超过 4 文件分片，21+ 缺口更像跨组契约/调用链事实，不采用为默认；登记 C-18 DONE（负结果）。见 [c14-semantic-21plus-report.md](c14-semantic-21plus-report.md)。
- 2026-12-04（21+ 候选验证，12 样本）：内部 4 + CRB 8 = 12 个 21+，对 C 的 240 条候选做 1-hop 事实校验（文件上下文 + `rg` 匹配 + keep/drop/revise）。删除 17 条（7.1%）。**内部 C 33.2 → 34.8（P 28.6→31.0、R 39.6 不变）**；CRB 官方 step3 三判官中位数 **38.5 → 38.6（P 25.3→25.7、R 80.0→78.0、F2 55.9→55.4）**，deepseek/glm/MiniMax ΔF1 +0.3/+0.2/+1.1。低风险但低收益，未达 +2pp 门槛；外部中性疑似受变更文件快照限制。不采用为默认；登记 C-19 DONE。见 [c14-candidate-verification-21plus-report.md](c14-candidate-verification-21plus-report.md)。
- 2026-12-06（diffOnly 生产误报风险）：用户质询「纯 diff 只对缺陷密度高的测评集有效，生产会产生大量误报」。事实核对：diffOnly P 44.1 vs A′ 39.8、非命中 1.84 vs 2.05 条/实例、生成 3.28 vs 3.49——benchmark 上 diffOnly 误报**不升反降**（A′ 的工具探索产生更多候选，抵消其验证收益）；盲区成立（变更行安全性依赖仓内上下文时 diffOnly 只能猜），但 clean-PR FP 对两臂都没测过。定采用前提（[final-routing-policy.md](final-routing-policy.md) §8）：30–50 个 clean PR 三臂（diffOnly / A′ / diffOnly+窄验证）FP/PR 测试；生产形态为 C-06（diff-first + 窄验证，复用 C-19 验证器）；完成前 `limits.retrieval.diffOnly` 维持默认关闭。C-06 升 P1。
- 2026-12-06（C-20 检视目标预设）：新增 `limits.reviewPriority: { mr, repo }`，取值 `precision / balanced / recall`；**缺省 mr=precision、repo=recall**，显式 balanced 恢复旧行为。precision = 单轮、关补漏、证据 drop、tips 压 P2/P3；recall = recall 提示词、3 轮、Phase 5 补扫、补漏开、tips 不压。`ResolvedConfig.repoLimits` 独立解析，全仓命令改读它；显式键优先，模板把受控键注释掉。**`diffOnly` 刻意不进 precision 预设**：测评集 P +4.3 但干净 PR 的 FP/PR 未测，保持独立路由开关。见 [ADR-0132](../../docs/adr/0132-review-priority-presets.md)。
- 2026-12-07（C-21 严格提示词 + verification 门）：12 实例（21+ 4、11–20 8；174 GT），12 并发、1 次生成、3 轮判官。baseline P 42.7/R 8.4/B 14.1（gen 32、FP/PR 1.53）；A（confirmed）**P 55.0/R 6.3/B 11.3**（gen 20、FP/PR 0.75）；B（confirmed-gated）52.6/5.7/10.3（gen 19）。A 丢 9 条 baseline GT、新增 5；B 丢 8、新增 3。B 门禁只拒绝 1 条（unverified 3.7%），模型对 verification 遵从度高。结论：严格提示词用召回换准确率，A 方向明确但单次生成不显著；B 无增量、不默认开启；baseline 的 R 上限受 32/174 生成量限制，召回杠杆在 coverage/second pass。登记 C-21 DONE。见 [quick-strict-prompt-report.md](quick-strict-prompt-report.md)。
- 2026-12-07（C-22 全量 108 P 目标第一轮）：108 实例 / 676 GT，A′ baseline 复用历史，A′+A / P0 / P+A 各 1 次生成、10 并发、3 轮判官；三臂 108/108 成功，judge 非 mock、missing 0。**A′ 41.3/25.1/31.2（gen 377）、A′+A 36.8/17.1/23.4（gen 285）、P0 45.7/17.6/25.4（gen 231）、P+A 48.5/10.7/17.5（gen 136）**。P+A 仅比 P0 +2.8pp（率差 SE≈5.4pp），分桶仅 1–5 有 +8.7pp，6–10/11–20 持平、21+ 回退；GT 命中 P0 119→P+A 72，净丢 47。A′+A 比 A′ P −4.5、R −7.9、B −7.8，净丢 54 GT。结论：严格提示词不提升全量 P；A′+A 负向；不采用 A 作为 P 优化项，不补第二次生成。登记 C-22 DONE（负结果）。见 [full108-strict-p-first-round.md](full108-strict-p-first-round.md)。
- 2026-12-14（文件数衰减与分组救回总报告）：用历史 108 / 43 大 MR / 21+ 数据重写“不分组 vs 分组”的差分主线：不分组时按文件数衰减（108 全量 B 31.7；21+ A′ B 23.2），分片 + 完整阶段在 11–20（配对 +3.4~+5.7）与 21+（+8.7~+9.4）拉回、6–10 增益在 E 与 C 间不一致；四臂/片大小离线模拟（4/6/8 文件/片）GT 锚点保留 97–100%。见 [文件数衰减与分组救回-总报告-20261214.md](文件数衰减与分组救回-总报告-20261214.md)。
- 2026-12-14（C-16 触发条件·技术报告）：文件数 vs 变更行数二维交叉显示**两个 regime**：6–10 文件内为行数悬崖（A′ B：<150 行 45.0 vs 150+ 约 19），11–20 文件内行数饱和（约 29 持平）、文件数接管；因此分流触发建议用**或逻辑**（变更行数 ~150–200 或 文件数 ~11），而非只按文件数。数据行数上限 996（108 集 0 例 >1000；v1/v2 池最大 971）限制外推；CRB 4 个 >1000 行 PR 成绩与业界池化对比见 §7.5。独立复核脚本 [lines-vs-effect-43.py](lines-vs-effect-43.py)。见 [拆片保证效果-文件数还是变更行数-技术报告-20261214.md](拆片保证效果-文件数还是变更行数-技术报告-20261214.md)。
- 2026-12-15（0/3 全漏 GT session 级解剖，C-10 39 集版）：RM-02 precision 臂 0/3 池 198 GT / 594 miss；五层漏斗 L0 49（8%）/ L1 156（26%）/ L2 222（37%，C2 自弃最大头）/ L3 16（3%）/ L4 151（25%）；一致死法 63/198（32%）；0/3 池内测试文件 GT 0 条。balanced 从 0/3 救回 33 条，其在 precision 侧主死层 L2 12 / L4 9 / L1 7。L2 三类机制：同区他问题、配额/停表效应、义务-证据纪律自弃。见 bench 侧 `evaluation/tmp-zero3-deathmode.py`。
- 2026-12-16（RM-02 稳定性三件套 + 21+ OCR 对照 + CRB 大 diff）：五臂 39×3 同口径：prompt 不改稳定性（J 全量 0.44–0.46）；skip 极化（中间态 89→71、0/3 198→212、flippy 31%→25%）；新判官下 precision 3/3 54 / 中 89 / 0/3 198 vs balanced 75/83/183（新面板下 S-09 稳定性代价未复现，基线本身随判官漂移）。21+ OCR（2 rep）vs s01（3 rep）：邻居型 24% vs 35%、flippy 6% vs 25%（“漏得确定”）。CRB 4 个 >1000 行 PR 已补 P/R/B（§7.5）。
