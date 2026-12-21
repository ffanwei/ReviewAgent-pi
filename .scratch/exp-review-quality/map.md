# exp/review-quality · 任务总表

分支：`exp/review-quality`（基线 `dev` @ `4492e12`，含 `exp/review-mode` 检视优先级三档 ADR-0155 与 `exp/session-swimlane`；2026-12-21 从 dev 最新创建）
工作区：`.claude/worktrees/exp-review-quality`

近期目标：**检视准确率 / 召回率优化**——降低未匹配/低价值输出量，建立输出取舍与排序层。依据：CRB 三臂根因分析（`reviewAgent-bench` 归档 `results/2026-12-19-crb-tier-dsv41/crb-tier-root-cause-analysis.md`）显示 balanced core 召回 65.8% 已高于榜一，而 precision 仅 27.7%（FP 272 vs 榜单头部 50–65）；约 70% FP 为 `valid_not_in_golden`，三臂边际命中仅 5–13%。

状态：`TODO / DOING / BLOCKED / DONE / DROPPED`

| ID | 任务 | 状态 | 验收证据 | 讨论 |
|---|---|---|---|---|
| RQ-01 | H1（高）输出选择层：显著性/价值排序 + per-PR 预算 + 合并去重 | TODO | — | [discussion](issues/RQ-01/discussion.md) · [ticket](issues/RQ-01/ticket.md) |
| RQ-02 | H2（中）收紧“存疑也报/放开类型”提示（balanced/recall 负收益） | TODO | — | [discussion](issues/RQ-02/discussion.md) · [ticket](issues/RQ-02/ticket.md) |
| RQ-03 | H3（中）置信度校准与发布门控 | TODO | — | [discussion](issues/RQ-03/discussion.md) · [ticket](issues/RQ-03/ticket.md) |
| RQ-04 | H4（高）per-PR 数量预算与跨 shard 去重/合并 | TODO | — | [discussion](issues/RQ-04/discussion.md) · [ticket](issues/RQ-04/ticket.md) |
| RQ-05 | H5（中）P6 来源闸对 moved code 的放宽 | TODO | — | [discussion](issues/RQ-05/discussion.md) · [ticket](issues/RQ-05/ticket.md) |
| RQ-06 | H6（中低）evidence grounding 严格/丢弃对照 | TODO | — | [discussion](issues/RQ-06/discussion.md) · [ticket](issues/RQ-06/ticket.md) |
| RQ-07 | H7（中）判分/产品口径统一（reviews_all vs reviews_eval） | TODO | — | [discussion](issues/RQ-07/discussion.md) · [ticket](issues/RQ-07/ticket.md) |
| RQ-08 | H8（低/外部依赖）规则 Skill / skill-only 路径与模型变量补测 | TODO | — | [discussion](issues/RQ-08/discussion.md) · [ticket](issues/RQ-08/ticket.md) |
| RQ-09 | H9（低/工装）数据与工装噪声、testFiles.skip 口径 | TODO | — | [discussion](issues/RQ-09/discussion.md) · [ticket](issues/RQ-09/ticket.md) |

## 背景入口

- 根因分析：`D:\Project\bench\reviewAgent-bench\results\2026-12-19-crb-tier-dsv41\crb-tier-root-cause-analysis.md`
- 三臂对照：`D:\Project\bench\reviewAgent-bench\results\2026-12-19-crb-tier-dsv41\crb-tier-3arm-comparison.md`
- 评测约定：`D:\Project\bench\reviewAgent-bench\README.md`
