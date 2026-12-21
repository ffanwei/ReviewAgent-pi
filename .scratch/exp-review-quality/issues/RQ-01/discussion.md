# RQ-01 讨论

## 2026-12-21 · 初始立项（来自 CRB 三臂根因分析）

- CRB 三臂（precision/balanced/recall）显示：balanced core 召回 65.8% 高于榜一，但 precision 27.7%、FP 272（榜单头部约 50–65）；增量候选边际命中仅 5–13%。
- 70% FP 为 `valid_not_in_golden`，wrong_claim 仅 3–5%：问题在“报什么/报多少”，不在“乱说”。
- 待验证：输出选择/排序/合并层的离线仿真与真实小样本对照（见 ticket.md）。
