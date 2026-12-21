# RQ-01 讨论

## 2026-12-21 · 初始立项（来自 CRB 三臂根因分析）

- CRB 三臂（precision/balanced/recall）显示：balanced core 召回 65.8% 高于榜一，但 precision 27.7%、FP 272（榜单头部约 50–65）；增量候选边际命中仅 5–13%。
- 70% FP 为 `valid_not_in_golden`，wrong_claim 仅 3–5%：问题在“报什么/报多少”，不在“乱说”。
- 待验证：输出选择/排序/合并层的离线仿真与真实小样本对照（见 ticket.md）。

## 2026-12-21 · 榜单工具对照（官方 offline 数据反推）

- 来源：`code-review-benchmark/offline/results/anthropic_claude-opus-4-5-20251101/{evaluations,candidates}.json` + `benchmark_data.json`（21 个榜单工具，同一 50 PR / 173 golden）。
- 关键发现：榜单前五（core）：Qodo Deep P67.1/R64.6，Cubic Dev 61.5/65.8，Augment 59.5/65.2，Qodo 55.4/62.0，GitHub Copilot 38.5/66.5。它们候选量仅 **3.0–3.6/PR**（中位 3；TP/PR 2.04–2.08、FP/PR 1.0–1.4）；Copilot 为 6.0 候选/PR（P 38.5），CodeRabbit 6.4/PR（P 32.6）。R≥50% 的工具里 corr(候选/PR, precision) = **−0.90**；全部 21 工具 corr(候选/PR, FP/PR)=0.97。
- 对比我们（core，deepseek-v4-pro 判官）：balanced 8.36 候选/PR、TP/PR 2.08（与 Top 工具持平）、FP/PR 5.44；precision 6.62/1.86/4.04；recall 10.3/2.16/7.26（TP/PR 超过所有榜单工具，但 FP 7.26）。
- 大 PR（sentry-greptile#5，106 文件/3293 行）：Qodo Deep 仅 2 候选（2 TP），Cubic 4（2 TP），Augment 5（3 TP），Devin 4（2 TP）；我们 precision 24 / balanced 30 / recall 29 候选（core TP 3–4）。
- 含义：Top 工具并非“更能找到 golden”（TP/PR 上限≈2 大家差不多），而是**只报约 3 条/PR、把 FP 控制在 1/PR 左右**；我们多出的 5–7 条候选几乎全部变成 FP。单纯按置信度截断到 3–6 条只能到 P≈46%/R≈33%（选择质量不如它们），说明需要“显著性选择 + 数量预算”两层一起做（见 RQ-04）。
- 待验证：离线复刻“Top 工具式 3 条/PR 选择”的上界与可学习排序特征；补测规则。

## 2026-12-21 · Golden GT 特征与当前 findings 的筛选信号

- Golden GT 特征（173 条）：长度均值 230 / 中位 214 字符；类别 bug 94（54%）/concurrency 14/api 13/security 11/doc_defect 9/data 7/perf 6/test_gap 4/style 10/speculative 5；severity High 54/Medium 61/Low 46/Critical 12；68% 含代码标识符，60% 含失败/后果类关键词；仅 18 条含反引号、3 条写行号。三臂合计匹配：85 条三臂全中、42 条目中 1–2 臂、46 条全未中（style 8、test_gap 4 居多；含测试文件 11 + 92393 错标 4 不可达）。
- 当前 findings 的“命中信号”（hit=该 finding 至少有一条候选被 judge 匹配；池化基准 424/1258=33.7%）：
  - confidence：≥0.8 命中 70%（precision 76%），0.7–0.8 43%，0.6–0.7 31%，0.5–0.6 20%，<0.5 10%；
  - severity：P1 62%，P2 34%，P3 16%；
  - rule 家族：ASYNC 78%、CONCURRENCY 65%、CORRECTNESS 48%、AUTHZ 48%、OBSERVABILITY 47%；MAINTAINABILITY 11%、READABILITY 5%、PERF 13%、PERFORMANCE 14%；
  - 类别：可靠性 41%、安全 37% vs 可维护 18%、性能 17%、可读性 19%；
  - PR 内置信度排名第 1 的 finding 命中 63%/65%/54%（precision/balanced/recall），rank 11+ 仅 17–25%；800+ 行 PR 命中 19%；
  - 经验筛选切片：conf≥0.7 & P1 66%；conf≥0.7 & 非低价值 rule 59%；conf≥0.7 & 非低价值类&rule 58%；conf<0.6 17%；低价值 rule 17%；
  - 跨臂共识（与另两臂 finding 相似度阈 0.25–0.3）：两臂都出现时命中约 47–51%，两臂都无则 8–27%（可供多 prompt/多 rep 候选共识使用）。
- 离线筛选模拟（precision 臂）：conf≥0.7 → all P58.5/R31.8/F2 35.0（core 58.1/34.2/37.2）；conf≥0.6 & 非低价值 rule → all 46.0/43.4/43.9（core 45.3/46.2/46.0）；“conf≥0.7 或 (≥0.6 & core 类 & 非低价值 rule)” → core 44.7/45.6/45.4，balanced core 39.4/45.1/43.8，recall strict F2 51.9（基线 48.6）。
- 线性 logistic（置信度/严重度/类别/rule/长度/rank/PR 特征，按 PR 分组 CV）：AUC 0.66–0.74，未超过 confidence-only 的 0.72–0.74；说明**仅靠元数据无法分开 valid_not_in_golden 与 golden**，需要语义二阶段筛选（“人工评审者会不会留评论” critic）或多候选共识。
