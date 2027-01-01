# exp/review-quality · 任务总表

分支：`exp/review-quality`
工作区：`.claude/worktrees/exp-review-quality`
状态：`TODO / DOING / BLOCKED / DONE / DROPPED`

## 当前目标与决策基线（2027-01-01）

目标：**P/R/B/F1 尽量同时提高，MR 更偏 P，真正的 `--repo` 全仓模式更偏 R；跨轮结果更稳定，token 更低。**

当前统一依据：`research/20270101-review-quality-bottleneck-deep-analysis.md`。

- 最大漏报已不是 hunk 未送达：shadow full139 中 `not-reached` 仅约 2.3 个未覆盖 GT/轮；**candidate hunk 有 292.7 个未覆盖 GT/轮**，需做兄弟缺陷补检。
- 固定 shadow 输出反事实：相对 enforce，shadow **P −0.05pp / R +2.40pp / B +0.94pp**；保持默认 shadow，不恢复事实型 fail 的无差别硬丢。
- full139 baseline 三轮稳定覆盖仅 189/805 GT，124 个 GT 只覆盖一次；候选供给/语义漂移比总分极差更严重。
- 当前 shadow 每轮约 91.53M token：Phase 5 53.66M、Phase 6 19.61M；补漏+验证旧口径换算仅占完整 run 约 1.85%，跨文件装箱不再优先。
- MR 分片与 repo 分组即时上报分别是 ADR-0045/0117 的刻意设计，保留流式交付；近期 full139 全局 selection dropped 为 0，不能把理论口径差当现实 P0。当前实际契约问题是 repo 配置/resume、raw/effective verdict、路径修复顺序和审计血缘。
- CRB 是 PR-diff 召回代理，**不是**真正 repo-mode 验收。

## 当前执行队列（按依赖顺序，不同时展开）

| 顺序 | ID | 下一步 | 验收重点 |
|---:|---|---|---|
| 1 | RQ-27 | DONE：实现与full139验证收口，默认off；后续若继续，优先同一main/repair输出的CC配对重放与RQ-29增量选择 | 端到端不支持开启；固定输出R+1.65/B+0.53、token0.87%；证据见final-analysis |
| 2 | RQ-26 | 暂缓；保留 MR/repo 流式上报，后续修 repo runtime/resume、raw/effective verdict、路径修复与统一 lineage | repo fresh/resume 一致；raw/effective verdict 可追溯；即时上报时点不变 |
| 3 | RQ-11 | 基于 raw/effective verdict 做一次有界纠错实验；repair 逐候选 verdict 持久化 | 不恢复 enforce 硬门；纠错前后事实准确性、P/R/B、token |
| 4 | RQ-29 | 离线模拟同根因多位置聚合；目标别过滤只在留出 PR 复验 | 唯一 GT 覆盖不丢；MR P/R/B+F0.5，召回代理 P/R/F1/F2 |
| 5 | RQ-30 | 确定性门前移、全局 PR 验证预算、选择性 deep verification | 质量不降；Phase 5/6 token、验证后拒绝数、上下文尾部 |
| 6 | RQ-28 | RQ-26 后建立真正 repo-mode 质量/稳定性验收 | fresh/resume、priority 生效、P/R/稳定性/token；不得拿 CRB 代替 |

RQ-14/RQ-15 是保留的高价值大 MR 专项；RQ-02/RQ-20/RQ-21/RQ-22 为 P2 backlog，不进入当前第一轮实施。

## 任务总表

| ID | 任务 | 状态 | 当前结论 / 验收证据 | 讨论 |
|---|---|---|---|---|
| RQ-01 | 输出选择层：排序、预算、去重 | DONE | selection 已进 MR 默认；多轮参数扫描无稳健增益，per-PR 上限见 RQ-04；后续根因聚合转 RQ-29 | [discussion](issues/RQ-01/discussion.md) · [ticket](issues/RQ-01/ticket.md) |
| RQ-02 | 收紧 balanced/recall 的“存疑也报/放开类型”提示 | TODO | P2 保留：旧 CRB 证据显示新增主要是 style/speculative FP；不是当前 precision-neutral 主链第一优先，实验须单变量 | [discussion](issues/RQ-02/discussion.md) · [ticket](issues/RQ-02/ticket.md) |
| RQ-03 | 置信度校准与发布门控 | DONE | 多轮 AACR/CRB 均无优于不过滤的全局阈值；confidence 仅作弱排序/分层信号，不再抬全局硬门 | [discussion](issues/RQ-03/discussion.md) · [ticket](issues/RQ-03/ticket.md) |
| RQ-04 | per-PR 数量预算与精确去重 | DONE | `maxPerPr=null`；任意 N 均伤召回/AACR。原“模糊合并不实施”不等同否定有结构的多位置根因聚合，后者转 RQ-29 | [discussion](issues/RQ-04/discussion.md) · [ticket](issues/RQ-04/ticket.md) |
| RQ-05 | P6 来源闸对 moved code 的放宽 | DROPPED | 2027-01-01：主 refute 已默认 shadow，不再做 moved-code 特判放宽；普通 MR/repo/repair 的来源语义由 RQ-26/RQ-11 统一，避免局部补丁 | [discussion](issues/RQ-05/discussion.md) · [ticket](issues/RQ-05/ticket.md) |
| RQ-06 | evidence grounding 严格/丢弃对照 | DONE | 新提取后 AACR unverified 493→35、CRB 338→27，旧 grounded 0 误杀；保持 `warn`，不 drop/降级 | [discussion](issues/RQ-06/discussion.md) · [ticket](issues/RQ-06/ticket.md) |
| RQ-07 | 判分与产品输出通道口径 | DONE | benchmark 固定读 reviews_all；2027-01-01 新发现的真实 submit/MCP 时序问题转 RQ-26 | [discussion](issues/RQ-07/discussion.md) · [ticket](issues/RQ-07/ticket.md) |
| RQ-08 | 规则 Skill / skill-only 与更强模型变量补测 | DROPPED | 2027-01-01：原任务混合外部产品形态与模型变量；生产只可用 flash 白名单，且当前通用链瓶颈已有更强证据，不在本分支继续投入 | [discussion](issues/RQ-08/discussion.md) · [ticket](issues/RQ-08/ticket.md) |
| RQ-09 | 数据/工装噪声与 testFiles.skip | DONE | 默认 AACR 139/805；三轮与 judge error 报告规范已建立。新 judge Match/indices 异常和配置钉死纳入 RQ-26 观测契约 | [discussion](issues/RQ-09/discussion.md) · [ticket](issues/RQ-09/ticket.md) |
| RQ-10 | 文件/hunk 覆盖回执与补漏保障 | DONE | 严格回执、needs-context、candidate-rejected、cap 取消已实现（476e467）；target12 流程覆盖 96.6%。2027-01-01 复核确认 not-reached 已收口，语义完整性转 RQ-27；旧 +4.1pp R/−4.7% token 不是单变量净效应 | [discussion](issues/RQ-10/discussion.md) · [ticket](issues/RQ-10/ticket.md) |
| RQ-11 | Phase 6 / repair 验证器的价值、稳定与纠错 | DOING | 270 驳回补标 P31.5%；179 个 shadow 放行 fail 新命中 58，固定输出 shadow R+2.40/B+0.94。保持 shadow；下一步 raw/effective verdict、一次有界纠错、repair 逐候选审计，不做更多工具预算/全局 enforce | [discussion](issues/RQ-11/discussion.md) · [ticket](issues/RQ-11/ticket.md) |
| RQ-12 | 合并多轮完整检视以提高召回 | DROPPED | 2027-01-01：完整多轮 union 约 3 倍成本并增加 FP，共识交集又伤 B；不再做默认 ensemble，目标化第二意见由 RQ-27 取代 | [discussion](issues/RQ-12/discussion.md) · [ticket](issues/RQ-12/ticket.md) |
| RQ-13 | 运行波动与重复次数规范 | DONE | 每配置至少三轮、均值/极差约定已建立；新稳定 GT/候选集合指标纳入后续任务验收 | [discussion](issues/RQ-13/discussion.md) · [ticket](issues/RQ-13/ticket.md) |
| RQ-14 | 大 MR lite 档召回偏低 | TODO | P1 保留：lite 6 PR 旧对照 B −8.4 vs OCR，C++/Go 大 PR 有工具预算耗尽；需 lite 关/开同配置三轮，不与兄弟补检混改 | [discussion](issues/RQ-14/discussion.md) · [ticket](issues/RQ-14/ticket.md) |
| RQ-15 | 单遍大文件输出截断导致零意见 | TODO | P1 保留：FreeCAD@e596925 曾 7/7 hunk output-truncated、0 findings；2027 漏报榜仍突出。先修确定性的截断/分批输出，不用语义补检掩盖 | [discussion](issues/RQ-15/discussion.md) · [ticket](issues/RQ-15/ticket.md) |
| RQ-16 | Python / TypeScript / JavaScript 召回差距 | DROPPED | 2027-01-01：原语言召回表述已过时；JS 翻正，Python/Rust 召回不低于 OCR，而主要差 P，TS 差距也非通用语言阈值问题。候选漂移/完整性归 RQ-27，FP/根因聚合归 RQ-29 | [discussion](issues/RQ-16/discussion.md) · [ticket](issues/RQ-16/ticket.md) |
| RQ-17 | C++ neutral scope 与 OCR 规则同步 | DONE | neutral 已转正并多语言同步（0586a10），多轮质量高于旧口径；后续大 C++ 问题由 RQ-14/RQ-15/RQ-27 处理 | [discussion](issues/RQ-17/discussion.md) · [ticket](issues/RQ-17/ticket.md) |
| RQ-18 | 工具输出长行与检索窗口边界 | DONE | 单行/search 命中窗口已修（8bce38e），质量持平、上下文成本下降 | [discussion](issues/RQ-18/discussion.md) · [ticket](issues/RQ-18/ticket.md) |
| RQ-19 | 通用软检查点转正与三区压缩 | DROPPED | 2027-01-01：软检查点有 token/tools 降低但 B −1.6、无稳定质量增益；放弃通用转正和高风险三区压缩。保留现有默认 off；确定性预算/离群保护并 RQ-30 | [discussion](issues/RQ-19/discussion.md) · [ticket](issues/RQ-19/ticket.md) |
| RQ-20 | get_file 重复读取与导航粒度 | TODO | P2 保留：旧 r2 多 1,394 次同路径读取；先做合理扩读/无效重读归因，再进 RQ-30 成本实验，不直接改默认 | [discussion](issues/RQ-20/discussion.md) · [ticket](issues/RQ-20/ticket.md) |
| RQ-21 | search_code 上下文、分页与空结果反馈 | TODO | P2 保留：空结果/分页仍有工具可用性问题，但当前没有独立质量收益证据；不进入第一轮 | [discussion](issues/RQ-21/discussion.md) · [ticket](issues/RQ-21/ticket.md) |
| RQ-22 | 符号/调用链工具语言覆盖 | TODO | P2 保留：Rust/C#/PHP 等仍回退 search_code；先作为语言分层观测，不从小样本拟合专门方案 | [discussion](issues/RQ-22/discussion.md) · [ticket](issues/RQ-22/ticket.md) |
| RQ-23 | VerificationPack 与验证工具预算 | DONE | pack 截断离线 82/634→0/634、默认 64k（RQ-23 提交）；剩余“perPr 非全局/验证顺序”转 RQ-30 | [discussion](issues/RQ-23/discussion.md) · [ticket](issues/RQ-23/ticket.md) |
| RQ-24 | cacheBreak 跨会话误报 | DROPPED | 2027-01-01 作为独立任务关闭，**修复工作并入 RQ-26**：按 session/phase 比较并补回归测试；不是判定误报合理 | [discussion](issues/RQ-24/discussion.md) · [ticket](issues/RQ-24/ticket.md) |
| RQ-25 | 0.6 高可信硬门与生产灰度 | DROPPED | 2027-01-01：H-Standard/H-Strict AACR P 仅约 43–46%且召回大降，生产样本又不可用；放弃 0.6 硬门/灰度路线，trustTier 保持 off。根因聚合与目标别呈现转 RQ-29 | [discussion](issues/RQ-25/discussion.md) · [ticket](issues/RQ-25/ticket.md) |
| RQ-26 | P1 repo runtime/resume、verdict/audit 血缘与流式交付口径契约 | TODO | 暂缓，先做 RQ-27；MR/repo 即时上报保留。后续只修实际配置/血缘问题并测条件性差集，不做末尾统一上报。吸收 RQ-24 | [discussion](issues/RQ-26/discussion.md) · [ticket](issues/RQ-26/ticket.md) |
| RQ-27 | P1 candidate hunk 兄弟缺陷与高风险语义完整性 | DONE | 实现与full139交替三轮完成，默认off。端到端on−off P−2.07/R+0.12/B−1.23，不支持开启；固定输出CC R+1.65/B+0.53（CI正）、token0.87%，机制有价值但稳定性未改善。最终证据 `bench/reviewAgent-bench/results/2027-01-01-rq27-full139-validation/final-analysis.md`；后续RQ-29/RQ-11 | [discussion](issues/RQ-27/discussion.md) · [ticket](issues/RQ-27/ticket.md) |
| RQ-28 | P1 真正 repo-mode 质量、配置与稳定性验收 | TODO | 依赖 RQ-26；建立 repo 全仓 fresh/resume 数据集和指标，CRB 不得替代 | [discussion](issues/RQ-28/discussion.md) · [ticket](issues/RQ-28/ticket.md) |
| RQ-29 | P1 同根因多位置聚合与目标别呈现/过滤 | TODO | 精确去重不足；根因合并须保留所有位置且不丢唯一 GT。MR/召回代理工作点只在留出集复验，取代 RQ-25 的全局 0.6 硬门 | [discussion](issues/RQ-29/discussion.md) · [ticket](issues/RQ-29/ticket.md) |
| RQ-30 | P1 Phase 5/6 有效成本、确定性门前移与 PR 级预算 | TODO | Phase 5/6 占当前 run 约 80%；验证后确定性拒绝 35–85.7/轮。吸收 RQ-19 的离群防护和 RQ-20 的成本验证，不做补漏装箱优先项目 | [discussion](issues/RQ-30/discussion.md) · [ticket](issues/RQ-30/ticket.md) |

## 本轮放弃/合并原则

- **假设证伪或净收益为负**：RQ-12 完整多轮合并、RQ-19 通用软检查点/压缩、RQ-25 全局 0.6 硬门。
- **问题表述已过时**：RQ-16 语言召回差距；当前主要是语义完整性、候选漂移、FP/重复。
- **被更通用的契约取代**：RQ-05 moved-code 特判；RQ-24 独立 cacheBreak 任务并入 RQ-26。
- **非当前产品路线**：RQ-08 的 skill-only/更强模型混合补测。
- DROPPED 不代表删除历史证据；所有讨论保留，新方向通过 successor task 接续。

## 背景入口

- **当前总分析与实验顺序**：`research/20270101-review-quality-bottleneck-deep-analysis.md`
- 固定输出 shadow/enforce：`research/20270101-shadow-fixed-output-counterfactual.md`
- 覆盖后语义漏斗：`research/20270101-post-rq10-coverage-gt-leakage.md`
- 跨轮稳定性：`research/20270101-cross-round-stability.md`
- OCR 互补性：`research/20270101-ocr-coverage-complementarity.md`
- Phase token：`research/20270101-phase-token-attribution.md`
- 源码过滤/输出契约：`research/20270101-review-pipeline-filter-code-analysis.md`
- 历史根因分析：`bench/reviewAgent-bench/results/2026-12-19-crb-tier-dsv41/crb-tier-root-cause-analysis.md`
- 评测约定：`bench/reviewAgent-bench/README.md`
