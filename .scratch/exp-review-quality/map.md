# exp/review-quality · 任务总表

分支：`exp/review-quality`（基线 `dev` @ `4492e12`，含 `exp/review-mode` 检视优先级三档 ADR-0155 与 `exp/session-swimlane`；2026-12-21 从 dev 最新创建）
工作区：`.claude/worktrees/exp-review-quality`

近期目标：**检视准确率 / 召回率优化**——降低未匹配/低价值输出量，建立输出取舍与排序层。依据：CRB 三臂根因分析（`reviewAgent-bench` 归档 `results/2026-12-19-crb-tier-dsv41/crb-tier-root-cause-analysis.md`）显示 balanced core 召回 65.8% 已高于榜一，而 precision 仅 27.7%（FP 272 vs 榜单头部 50–65）；约 70% FP 为 `valid_not_in_golden`，三臂边际命中仅 5–13%。

状态：`TODO / DOING / BLOCKED / DONE / DROPPED`

| ID | 任务 | 状态 | 验收证据 | 讨论 |
|---|---|---|---|---|
| RQ-01 | H1（高）输出选择层：显著性/价值排序 + per-PR 预算 + 合并去重 | DOING | ADR-0157 已实现（实验开关默认关闭，全量测试通过）；CRB P 50 PR（shadow）：core P 31.5→35.0、R 58.9→60.8、F1 41.1→44.4、F2 50.2→53.0，token +10.3%，但 P<40、dropped TP 13>5、8 PR 单 PR token>+50%，未达验收；AACR P 108：P 40.4→41.8、R 28.0→29.0、Balanced 33.0→34.2，token +8.0%，无回退；CRB R 50：core 22.9/68.4/34.3/49.0→22.6/63.3/33.3/46.5（R −5.1pp，明显回退）；小样本 12 PR 判分：同 12 PR core 30.6/68.4/42.3/54.9→34.1/76.3/47.2/61.2，但全量 P 同子集 26.8/57.9/36.7/47.0（方差大）；R/small12 已归档至 bench results 并登记 README；已修正 selection 默认 `dropReasonCodes=[]`（不再无条件丢 generic_advice/style_nit）、保持 shadow，测试/typecheck/build 通过；已完成持久化 verdict 离线阈值校准（报告 `research/20261223-verdict-threshold-calibration.md`）：推荐 shadow 配置 `dropReasonCodes=["duplicate_root_cause"] + minSalience=0.30`，R core P 22.6→27.1/R 63.3→61.4/F2 46.5→49.0（dTP3），S12 P 34.1→39.7/R 76.3/F2 61.2→64.4（dTP0），`maxPerPr` 无益，AACR P 无持久化 verdict 待复跑验证；下一轮 3 套 Phase6 CRB/AACR precision+recall 配置模板与 work 配置已写入推荐 shadow 参数（`minSalience=0.30`, `dropReasonCodes=["duplicate_root_cause"]`）；已完成离线稳健性检查（bootstrap 5000 + LOO）：`dup+sal0.30` R ΔF2 +2.46 [0.44,4.26]/S12 +3.39 [1.23,6.53]，LOO 均 100% 正向，0.35+ 不稳；AACR P 108 独立集验证（2026-12-25）：官方 42.2/29.4/34.7（基线 +1.8/+1.4/+1.7，token +5.3%），但 calibrated shadow 若 enforce 会丢 25 命中/30 GT、Balanced −2.4pp（duplicate_root_cause 丢 14 命中、minSalience 丢 11），**不能 enforce**，保持 shadow 并按 AACR 标签重校准；已完成跨 benchmark selection 离线校准（报告 `research/20261225-cross-benchmark-selection-calibration.md`）：三集 `findingMergeKey` 均 0 重复；现有配置仅 `minSalience=0.20` 三集无损但收益小（R −4 FP/AACR −1 gen），旧校准 `dup+0.30` AACR −2.4pp/丢 25 hit/30 GT 不可用；建议新增 `minSalienceByReasonCode` 条件规则，完整零损失版 `{duplicate_root_cause:0.30, style_nit:0.25, low_salience:0.22, none:0.35}` 得 R F2 46.5→47.7（−27 FP）、S12 61.2→62.0（−3 FP entries）、AACR Balanced 34.7→35.1（−12 非命中，0 hit/GT 损失），最小核心 `dup<0.30+style<0.25` 已得约 75%–100% 收益；`maxPerPr` 任意 N 均伤 recall/AACR，继续 null；需 shadow 独立集验证后加字段；已实现 `minSalienceByReasonCode`（全量测试 1767 通过，typecheck/build 通过）并在 AACR B 档独立验证（2026-12-25）：官方 35.4/29.1/32.0，findings 506，低于 B 档基线 38.3/34.2/36.1 与 P 档 phase6 42.2/29.4/34.7；P 档条件 shadow 丢 19 条中 7 命中/7 GT、Balanced 32.0→31.3（−0.7pp），**不可迁移 B 档，保持 shadow 不 enforce**；归档 `results/2026-12-25-aacr-b-phase6-refute-aacrcal/`；已按 `reviews_eval` 口径重算 P 档最优并将产品默认切至 `phase6-refute-ranked` + `findingSelection.enforce` + 四码条件阈值（`config init` 与 `PiAgent.example.jsonc` 同步，ADR-0157/CONTEXT 已更新；回滚 `priorityExperiment:"none"` / `mode:"shadow"`）；2026-12-26 独立 shadow 验证四码默认阈值**未通过**（官方 42.15/30.47/35.37；shadow 丢 19 条中 10 条命中，`reviews_eval` 口径 Balanced 33.62→32.59，`generic_advice` 规则丢弃的 4 条全部命中；归档 `bench/reviewAgent-bench/results/2026-12-26-aacr-p-default-shadow/`），四码阈值缺省待重定；已将 `limits.confidence.min` 缺省 0.5→0 并由 findingSelection 在 MR 主路径执行（不重跑 judge 的离线重算：取消该门后 Balanced +0.93 / +0.78；全量测试 1772 通过、回放 lane 6/6；ADR-0157 修订 2026-12-26）；2026-12-26 用户决策：`minSalienceByReasonCode` 缺省改为 `{}`、`genericReview.suppress.rules` 缺省改为 `[]`（不重跑 judge 的离线重算支持；全量测试 1774 通过、回放 lane 6/6；ADR-0157 / ADR-0140 修订） | [discussion](issues/RQ-01/discussion.md) · [ticket](issues/RQ-01/ticket.md) |
| RQ-02 | H2（中）收紧“存疑也报/放开类型”提示（balanced/recall 负收益） | TODO | — | [discussion](issues/RQ-02/discussion.md) · [ticket](issues/RQ-02/ticket.md) |
| RQ-03 | H3（中）置信度校准与发布门控 | DONE | CRB/AACR confidence 校准与阈值对照完成（12-22）；1A/1B 与 P 档 `precision-confidence` 均验证单靠刻度/阈值不达 F2 验收（P 档 core F2 50.2→48.3，新刻度 AUC .760→.746；归档见下）；2026-12-26 复核：AACR P 两轮 confidence AUC 0.563/0.579，`limits.confidence.min` 缺省改为 0 并由选择层执行 | [discussion](issues/RQ-03/discussion.md) · [ticket](issues/RQ-03/ticket.md) |
| RQ-04 | H4（高）per-PR 数量预算与跨 shard 去重/合并 | TODO | — | [discussion](issues/RQ-04/discussion.md) · [ticket](issues/RQ-04/ticket.md) |
| RQ-05 | H5（中）P6 来源闸对 moved code 的放宽 | TODO | — | [discussion](issues/RQ-05/discussion.md) · [ticket](issues/RQ-05/ticket.md) |
| RQ-06 | H6（中低）evidence grounding 严格/丢弃对照 | TODO | — | [discussion](issues/RQ-06/discussion.md) · [ticket](issues/RQ-06/ticket.md) |
| RQ-07 | H7（中）判分/产品口径统一（reviews_all vs reviews_eval） | TODO | 2026-12-26：置信度门缺省改 0 并由 findingSelection 在 MR 主路径执行，`reviews_all` 与 `reviews_eval` 的置信度口径分叉已消除（当轮运行原为 446 条对 408 条）；同日 genericReview 缺省规则改为空后，缺省配置下两份产物的意见集合一致；分叉只在用户显式配置 genericReview 规则或 `severity.min` 时出现 | [discussion](issues/RQ-07/discussion.md) · [ticket](issues/RQ-07/ticket.md) |
| RQ-08 | H8（低/外部依赖）规则 Skill / skill-only 路径与模型变量补测 | TODO | — | [discussion](issues/RQ-08/discussion.md) · [ticket](issues/RQ-08/ticket.md) |
| RQ-09 | H9（低/工装）数据与工装噪声、testFiles.skip 口径 | TODO | — | [discussion](issues/RQ-09/discussion.md) · [ticket](issues/RQ-09/ticket.md) |

## 背景入口

- 根因分析：`bench/reviewAgent-bench\results\2026-12-19-crb-tier-dsv41\crb-tier-root-cause-analysis.md`
- AACR 三臂 FP 分析：`bench/reviewAgent-bench\results\2026-12-19-aacr-tier-dsv41\aacr-tier-fp-analysis.md`
- 1A/1B 实验归档：`bench/reviewAgent-bench\results\2026-12-22-crb-salience-1a-1b\crb-salience-1a-1b-report.md`
- P 档 precision-confidence 归档：`bench/reviewAgent-bench\results\2026-12-22-crb-precision-confidence\crb-precision-confidence-report.md`
- Phase 6 反驳式核验+确定性选择方案定稿：[20261222-phase6-refutation-ranking-plan.html](research/20261222-phase6-refutation-ranking-plan.html) · ADR-0157：`docs/adr/0157-phase6-refutation-and-finding-selection.md`
- AACR P 档 Phase 6 归档：`bench/reviewAgent-bench\results\2026-12-23-aacr-p-phase6-refute\aacr-p-phase6-refute-report.md`（CRB P 原始官方 stage 在 bench `work/official-phase6-refute-p/`，待归档）
- CRB P 首轮诊断：[20261223-crb-p-phase6-diagnosis.md](research/20261223-crb-p-phase6-diagnosis.md)
- CRB verdict 持久化 + 小样本 12 PR：[20261223-crb-small12-verdicts.md](research/20261223-crb-small12-verdicts.md)
- CRB R Phase 6 归档：`bench/reviewAgent-bench\results\2026-12-23-crb-r-phase6-refute\crb-r-phase6-refute-report.md`
- CRB precision small12 归档：`bench/reviewAgent-bench\results\2026-12-23-crb-p-phase6-refute-small12\crb-p-phase6-refute-small12-report.md`
- 三臂对照：`bench/reviewAgent-bench\results\2026-12-19-crb-tier-dsv41\crb-tier-3arm-comparison.md`
- 评测约定：`bench/reviewAgent-bench\README.md`
- 业界调研报告：[研究/业界 AI Code Review 降噪实践](research/20261222-industry-ai-code-review-noise-reduction.md)
