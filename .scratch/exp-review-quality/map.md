# exp/review-quality · 任务总表

分支：`exp/review-quality`（基线 `dev` @ `4492e12`，含 `exp/review-mode` 检视优先级三档 ADR-0155 与 `exp/session-swimlane`；2026-12-21 从 dev 最新创建）
工作区：`.claude/worktrees/exp-review-quality`

近期目标：**检视准确率 / 召回率优化**——降低未匹配/低价值输出量，建立输出取舍与排序层。依据：CRB 三臂根因分析（`reviewAgent-bench` 归档 `results/2026-12-19-crb-tier-dsv41/crb-tier-root-cause-analysis.md`）显示 balanced core 召回 65.8% 已高于榜一，而 precision 仅 27.7%（FP 272 vs 榜单头部 50–65）；约 70% FP 为 `valid_not_in_golden`，三臂边际命中仅 5–13%。

状态：`TODO / DOING / BLOCKED / DONE / DROPPED`

| ID | 任务 | 状态 | 验收证据 | 讨论 |
|---|---|---|---|---|
| — | 待立项（候选方向见 CRB 根因分析 §9 H1–H9） | — | — | — |

## 背景入口

- 根因分析：`D:\Project\bench\reviewAgent-bench\results\2026-12-19-crb-tier-dsv41\crb-tier-root-cause-analysis.md`
- 三臂对照：`D:\Project\bench\reviewAgent-bench\results\2026-12-19-crb-tier-dsv41\crb-tier-3arm-comparison.md`
- 评测约定：`D:\Project\bench\reviewAgent-bench\README.md`
