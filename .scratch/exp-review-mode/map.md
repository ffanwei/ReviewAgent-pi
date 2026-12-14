# exp-review-mode · 任务总表

分支：`exp/review-mode`（基线 v0.7.5 @ `8562dd8`，= main + exp/output-layout 产物目录统一）
工作区：`.claude/worktrees/exp-review-mode`
近期目标：**P/R 优先级开关**——`limits.reviewPriority: {mr, repo}`，PR 路径缺省 P 优先、
REPO 路径缺省 R 优先，三档 `precision / balanced / recall`。

状态：`TODO / DOING / BLOCKED / DONE / DROPPED`

| ID | 任务 | 状态 | 验收证据 | 讨论 |
|---|---|---|---|---|
| RM-01 | `limits.reviewPriority` 开关：六提示词变体（MR×3 + repo×3）+ 穿透 + 测试 + ADR | TODO | 见 ticket.md 验收清单 | [discussion](issues/RM-01/discussion.md) |
| RM-02 | （后续）**判别实验**：三臂拆 C-13 归因混淆——loose / C-13 recall 原句 / loose+类型闸组合，39×3 协议；**另加 1-5 桶对照**（balanced vs recall 的地盘之争——recall 中大型 B 净负、小 MR +13 R 均为间接） | TODO | 预注册判据待定 | — |
| RM-03 | （后续）**两步**：① 归因前置（零成本——现有 repo 运行审计的 not-reached / 组覆盖 / 每组意见密度 → repo 缺口是覆盖型还是发射型）；② VUL4J 口径（`c21f0be`/`0d24fb0` 历史仪器）三档对照。若归因为覆盖型，repo 档位优先级让位覆盖修复（C-14 思想），ADR 赌注回落 | TODO | ①零成本即可做 | — |

## 方案与证据入口（同步自 exp-stability / exp-context-impact）

- **方案**（文件级修改清单 + 逐字文案抄写源 + repo 新文案草案）：
  `issues/RM-01/design.md`
- **测试数据与结论**（S-09 / C-13 实测数字 + 五条结论 + 抄写源 commit）：
  `issues/RM-01/evidence.md`
- 完整报告（跨 worktree 可读）：
  - S-09：`D:/Project/ReviewAgent-pi/.claude/worktrees/exp-stability/.scratch/exp-stability/data/reports/20261214-s09-result.md`
  - P/R 杠杆清单：同目录 `20261214-pr-lever-inventory.md`
  - C-13：`D:/Project/ReviewAgent-pi/.scratch/exp-context-impact/relax-prompt-full108.md`

## 纪律

- **方案 B 定版（2026-12-14）**：三档全做 + 数据状态标注（evidence §7.1/§7.4 进
  ADR）；**禁假配置值**（「balanced 静默复用 precision」已否决——假配置值会污染
  后续所有 balanced 档数据）；若需裁档顺序为 P+B 首发、R 延后；
- **档位叙事纪律**：禁「strict→loose→recall 单调阶梯」（中大型上 recall 被
  balanced 严格占优）；recall 推荐区间 1-5 文件；数字引用遵守跨面板纪律
  （evidence §7.2——P/R 禁止跨表横比，只有 B 近似可比）；
- precision 档 = 现行行为：MR 侧逐字节冻结（`SYSTEM_PROMPT` / `PHASE_INSTRUCTIONS` 往返校验测试）；
- **repo 缺省 recall 是有意变更**（未实测文案设为缺省 = 产品赌注）——必须走 ADR
  记录决策、退路与后续评测计划（RM-03 归因前置）；
- 呈现侧（confidence / severity / suppress）三档全部不动——开关只动生成侧；
- 不 cherry-pick `234a6fb` / `902b81c`（各自长在实验分支栈上）；文案从 design.md 逐字取；
- 改 system prompt / phase 指令后跑 `pnpm --filter @baize/review-pi build`；replay 是 MR lane，
  MR 缺省 precision 不改字节应 6/6，跑完确认。
