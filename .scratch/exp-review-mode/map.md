# exp-review-mode · 任务总表

分支：`exp/review-mode`（基线 v0.7.5 @ `8562dd8`，= main + exp/output-layout 产物目录统一）
工作区：`.claude/worktrees/exp-review-mode`
近期目标：**P/R 优先级开关**——`limits.reviewPriority: {mr, repo}`，PR 路径缺省
precision、REPO 路径缺省 balanced（第三轮定版；recall 为显式可选档），三档
`precision / balanced / recall`。

状态：`TODO / DOING / BLOCKED / DONE / DROPPED`

| ID | 任务 | 状态 | 验收证据 | 讨论 |
|---|---|---|---|---|
| RM-00 | 基座 replay 修复：断言切 `reviews_eval.json` + rule-skill trace 重录 + large-mr summary oneshot 场景级豁免 | DONE | `pnpm test:replay` 6/6（2026-12-14）；`large-mr` 报告 `ignoredOneshotMisses=1` | — |
| RM-01 | `limits.reviewPriority` 开关：六提示词变体（MR×3 + repo×3）+ 穿透 + 测试 + ADR | DONE | build 通过；1693 pass / 1 skipped；replay 6/6；六变体互异 + 实测臂字节核对；ADR-0153 | [discussion](issues/RM-01/discussion.md) |
| RM-02 | **判别实验**：precision / balanced / recall / combo 四臂 + 追加 precision-skip；主集 39×3、小集 69×1、21+ 4×1；三判官 2/3 多数 | DONE | 全部生成/判官完成；Q1/Q2 模糊、Q3 支持小 MR combo；skip 主集 P +5.3 / R −2.0 / 成本 −24%；报告 `rm02-summary.md`、`rm02-precision-vs-ocr.md`、`rm02-precision-vs-v06.md` | [discussion](issues/RM-02/discussion.md) |
| RM-03 | （后续）**两步**：① 归因前置（零成本——现有 repo 运行审计的 not-reached / 组覆盖 / 每组意见密度 → repo 缺口是覆盖型还是发射型）；② VUL4J 口径（`c21f0be`/`0d24fb0` 历史仪器）三档对照。若归因为覆盖型，repo 档位优先级让位覆盖修复（C-14 思想），ADR 赌注回落；归因后评估 repo 缺省是否翻转。**2026-12-14 用户决策：repo 缺省维持 `balanced`；测评由用户自有测评集执行，本任务暂不启动。** | TODO | 用户自测 | — |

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
- **第三轮定版**：repo 缺省 `balanced`（原 recall 收窄；recall 保留显式可选）；
  **MR recall 不加 A3**（保持 C-13 实测臂 B1/B2/B3）；**scan Phase 6 对 repo
  balanced/recall 只去「没有具体失败场景」定性判据**，保留位置与证据判据；
- **档位叙事纪律**：禁「strict→loose→recall 单调阶梯」；中大型上 recall 方向
  不利（跨族量级措辞「严格占优」已改为「方向不利、不建议默认」，同族直接比较
  待 RM-02）；recall 推荐区间 1-5 文件；数字引用遵守跨面板纪律（evidence §7.2
  ——P/R 禁止跨表横比，只有 B 近似可比）；**C-13 配置与产品缺省有代差**
  （confidence 0.3 / repair on / languageRules off / 自定义 suppress），recall
  绝对值与 tips 投影不可直接当产品承诺；
- precision 档 = 现行行为：MR 侧逐字节冻结（`SYSTEM_PROMPT` / `PHASE_INSTRUCTIONS` 往返校验测试）；
- **repo 缺省 balanced 是有意变更**（balanced 同样零实测 = 产品赌注）——必须走 ADR
  记录决策、退路（precision）与后续评测计划（RM-03 归因前置）；
- 呈现侧（confidence / severity / suppress）三档全部不动——开关只动生成侧；
- 不 cherry-pick `234a6fb` / `902b81c`（各自长在实验分支栈上）；文案从 design.md 逐字取；
- 改 system prompt / phase 指令后跑 `pnpm --filter @baize/review-pi build`；replay 是 MR lane，
  MR 缺省 precision 不改字节应 6/6，跑完确认。
