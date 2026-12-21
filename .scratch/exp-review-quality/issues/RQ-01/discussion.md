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
