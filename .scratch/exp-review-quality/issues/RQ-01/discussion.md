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

## 2026-12-21 · 应对方案讨论（语义二阶段筛选）

- 目标分两种：①产品精度目标（少误报，可接受召回下降）：元数据门控即可（conf≥0.7 等）；②榜单 F2 / 综合目标：必须“保住 golden 命中的同时砍掉 valid_not_in_golden”，需要语义层选择。
- 方案 A（主推）：全局语义选择器（post-shard，一次/PR）。在分片汇合后、tips/输出前，对全部候选 findings 做一次 critic 排序（输入：PR 摘要 + findings 的 id/title/description/evidence/file/line/rule/confidence），按 golden 特征打分（本次变更引入/加重、具体符号+失败路径+后果、维护者会要求修改），压低泛化健壮性/可观测性/设计建议/风格 nit；输出 keep/score/reason，再做 per-PR top-K 预算（3–5 条，大 PR 温和放宽）。保留 P6 做证据/位置校验，不替代。预期：在 TP 基本不变下大幅砍 FP（若 P 60% / core R≈60%，core F2≈60）。
- 方案 B（低成本组合）：生成期 prompt/rubric 对齐——把上述判据前置到 Phase 5/6 或 precision 档 scope，减少“真实但非金标”的输出；单变量实验验证。
- 方案 C（高成本增量）：多 prompt/多 rep 候选 + 语义共识投票（我们的跨臂共识：另两臂都出现时命中约 47–51% vs 均未出现 8–27%）；可做 2–3 次生成只在选择阶段合并。
- 方案 D（兜底/保底）：元数据门控（confidence + 非低价值 rule/category + per-PR rank/topK），已量化 P 32→45–58% 但掉召回，适合“精度优先”开关。
- 落地顺序：①离线用现有 1258 条 labeled findings 测试 critic prompt（与 confidence-only 比较 AUC/precision@K/官方指标仿真，零生成成本）→ ②通过后做 config 开关的全局选择器，双轨记录（selected vs all）→ ③CRB + AACR 对照与阈值/预算标定 → ④再评估 prompt 对齐与多候选共识。
- 验收建议：CRB core P 显著提升且 F2 不降（目标 P≥45–50、R≥60 或 F2≥55+），AACR F2 回退 ≤1–2pp；输出量/成本/耗时可控。
- 风险：critic 仍可能与生成器同偏；需独立 prompt 或换模型复核；过滤可能损失 Low/style/test_gap golden（注意 core 包含 doc_defect/test_gap）；避免过拟合 CRB，需 AACR/真实 PR 回放验证。

## 2026-12-21 · 离线验证语义 critic prompt（第 1 步）

- 数据：三臂已有 labeled findings 1258 条（precision 334、balanced 409、recall 515；hit=任意候选匹配 TP/EXTRA 即命中，基准命中率 33.7%）。critic 输入仅 PR 标题、变更行数、每条 finding 的 file:line/标题/描述（屏蔽代码 diff），输出 0–100 分 + verdict（must_fix/worth_mention/nit/speculative/wrong）+ 理由。
- 实验组：v1 含元数据（类别/严重度/自评置信度/规则）跑 flash（同生成模型）与 hy4-flash（独立模型）；v2 隐藏全部元数据并加强“多数 <40、只给人工评审会要求修改的少数 ≥70”约束跑 flash。三组均覆盖 1258/1258（4 组超长分别重试至 32k tokens）。
- AUC（finding 命中，precision / balanced / recall）：
  - flash v1：0.710 / 0.695 / 0.767；hy4 v1：0.728 / 0.720 / 0.774；flash v2：0.679 / 0.690 / 0.749；confidence-only：0.736 / 0.717 / 0.723。
  - 结论：precision/balanced 上 critic 不优于 confidence；仅 recall 臂 critic 明显更好（0.75–0.77 vs 0.72）。v2 隐藏元数据反而更差（元数据是有效信号，且 critic 无代码上下文）。
- 官方指标仿真（core，P/R/F2）：
  - precision 基线 31.5/58.9/50.2；critic top5（hy4）40.5/47.5/45.9 ≈ conf top5 40.6/48.1/46.4；critic top8 36.7/53.2/48.8 vs conf top8 36.3/54.4/49.5；阈值 critic≥80（hy4）49.3/43.0/44.2，低于 conf≥0.6 的 44.0/50.6/49.1（F2 口径）与 conf≥0.7 的 58.1/34.2/37.2。**无净收益**。
  - balanced 基线 27.7/65.8/51.6；critic top5 38.7/48.7/46.3 vs conf top5 39.3/50.0/47.4；top8 33.5/57.0/49.9 vs conf top8 31.9/55.1/48.1；均未超过基线 F2。**无收益**。
  - recall 基线 22.9/68.4/49.0；hy4 `critic≥70 或 conf≥0.7` 36.6/59.5/52.9（strict F2 53.4 vs 48.6，+4.8pp）；flash v1 critic≥60 core 50.5；v2 同组合 52.1。**唯一正收益场景**：recall 臂低价值尾部过滤。
- 与 FP 分类 join（flash v1 precision）：TP 均分 76.8、EXTRA 77.4、valid_not_in_golden 71.3、style_nit 38.2、speculative 50.1、duplicate 66.0、wrong_claim 45.3。critic 能压 style/speculative，但**分不开 golden 与占 FP 70% 的 valid_not_in_golden**；critic≥85 的 44 条 precision miss 多为真实 bug（2FA 备用码绕过密码、prisma 未导入、跨组织 owner 校验等）。反向低分命中包含死代码/日志字段等 golden——标注本身含噪声与不完整。
- 融合：CV logistic(critic+confidence) AUC 比 confidence-only +0.02–0.03（hy4 precision 0.756 vs 0.726、balanced 0.732 vs 0.705、recall 0.775 vs 0.702），但 within-PR topK 混合仿真 F2 未超过 confidence topK（precision core top5 约 45.8 vs 46.4）。
- 结论：第 1 步 critic prompt **未通过验收**——仅靠“PR 标题+finding 文本”的 LLM 显著性打分不能稳定超过 confidence，不建议按原方案直接做全局 critic 选择器。下一步优先：①生成期 rubric/提示对齐（减少 valid_not_in_golden，RQ-02）；②多候选共识（跨臂共识已有 47–51% vs 8–27% 区分度）；③若坚持 critic，需提供真实 diff/代码上下文并改用可比对的人工评审取舍标注；④precision 档先用便宜元数据门控（confidence≥0.6/0.7 + 非低价值 rule）作为基线。实验脚本与结果在 `%TEMP%\hdr-test\crb-critic-*`（未入库）。

## 2026-12-22 · 多候选共识 + per-PR 预算离线仿真（第 1 步续）

- 做法：以某臂 findings 为主输出，用另外两臂 findings 做“独立评审投票”——同 PR 内 title+description token Jaccard≥0.30 视为同一问题，support=0/1/2；再测 `support≥1/≥2` 门控、`(support, confidence)`/`conf+w*support` 排序、`support≥1` 后再 topK。官方指标仍用 `work/official-tier-<arm>/.../evaluations.json`。
- 命中率随 support 单调（precision：support0 14%、1 26%、2 52%；balanced 11%/30%/53%；recall 12%/30%/51%），与 2026-12-21 结论一致。
- 结果（core P/R/F2）：
  - precision：基线 31.5/58.9/50.2；`support≥1` 36.8/55.7/50.5（all F2 48.9→49.2）；`support≥2` 45.4/46.8/46.5（precision↑、F2↓）；support 排序 topK 均未超过 confidence topK（仅 `sup≥1 再 conf top8` core 50.1 vs conf top8 49.5，微弱）。
  - balanced：基线 27.7/65.8/51.6；`support≥1` **36.5/61.4/54.0（+2.4pp）**，all 28.4/62.4/50.4→37.4/58.4/52.5；`support≥2` 44.4/47.5/46.8；topK 混合最高 `support,conf top8` 51.0，仍低于基线 F2。
  - recall：基线 22.9/68.4/49.0；`support≥1` **34.5/57.6/50.8（+1.8pp）**，all 49.5（+1.1pp）；topK 无净增益。
- 阈值敏感性：th=0.25 时 balanced `support≥2` core 52.6（+1.0pp）、precision `support≥2` 51.6（+1.4pp）；th=0.35 过滤过狠，三臂 F2 均下降。收益主要来自删掉零共识低命中尾部，**共识重排/topK 未超过 confidence-only**；且这是不同 scope 的三臂互投，不是同 prompt 独立重复，生产复现需实测。
- 成本：三臂 audit usage 显示单次 review 均值 input≈66–70k、output≈49–50k、cacheRead≈719–760k tokens（50 PR/臂汇总）；若生产跑 3 次完整独立 review 做投票，生成 token 约 **3×**（额外 2 次约 +2×）；若共享同一上下文只在最终候选阶段多采样，增量会小很多但需实测。可用更便宜模型做投票、或仅对候选/高风险 PR 触发共识以控成本。
- 结论：共识门控是一个可叠加的温和增量（balanced/recall core F2 +1.8–2.4pp），但远不足以单独把 precision 拉到榜单头部；下一步仍需生成期限量/代码感知 verifier 等主方案。

## 2026-12-22 · 生产 token 约束：放弃多次评审共识，转向单次调用内选择

- 结论：用户不接受生产 token 增长（多跑 2 次评审投票约 3× tokens，淘汰共识方案作为生产主方案）。
- 下一步只做**零新增模型调用 / token 不增长**的实验：
  1. **单次生成内限额 + 显著性 prompt（首选）**：在现有 balanced 档上，用实验开关（不改缺省字节）把 Phase 5/系统范围句改为“每个 PR 最多 K 条、同根因合并、只报有具体失败路径和实质后果的本次变更问题；不报泛化防御/可观测性/设计偏好/风格文档测试缺失、不凑数”。先 K=5（后测 K=3），替换现有文案而非追加，净 prompt token 不增；输出候选减少，预计输出 token 下降。分片 PR 在汇总后由确定性 per-PR 截断兜底（0 token）。验收：同 50 PR CRB、同模型/判官、balanced 基线上 core F2 提升且 R 不明显回退（目标 core F2≥54、P≥40%），audit usage 不高于基线。
  2. **复用已有 Phase 6 验证调用做“显著性闸”**：不再新增 critic 调用；把 Phase 6 已有判 verdict 的条件扩展为拒绝泛化防御/风格/推测性/非人工会留评论的问题，带代码上下文执行（区别于离线无 diff critic）。单独成臂，与实验 1 分开归因。
  3. **兜底（0 token）**：现有 findings 上的 confidence/rule/category 门控、跨 shard 去重、per-PR topK 已在离线仿真验证，单独不能提升 F2，仅作产品精度兜底，不再单独跑生成。
- 不做的：多模型/多 prompt 评审投票、额外 critic/rerank 调用、加规则 Skill 补测（都会增加 token 或调用次数）。

## 2026-12-22 · 业界实践调研（学术/商业工具/开源实现）

- 三路网络调研（一手文档/论文为主）结论：业界没有免费午餐，但降噪手段高度收敛，且大量是**不增加 LLM 调用**的结构/提示/确定性过滤。
- 量化背景：CodeRabbit 实测 31k 评审-反馈对中 56.3% rejected（主因 invalid/redundant/out of scope/与意图不符）；Mozilla/Ubisoft RevMate 真实部署接受率仅 7–8%；SWR-Bench 最强组合 F1 19.38%，低 precision 为主因；Google AutoCommenter 80% 评论落在未修改行，changed-line 过滤后大幅收敛；Atlassian 用 53k 内部评论训练非 LLM ModernBERT ranker，CRR 40–45%。
- 可零额外调用借鉴的机制：
  1. **高信号门槛 + 允许零输出**：Ellipsis `find_bugs` 要求先证伪（找 guard/caller/约束）再报；OpenAI Codex rubric 要求“作者知道后会修”，否则宁可不报；Anthropic 官方 code-review “only HIGH SIGNAL”、confidence≥80、不确定不报；PR-Agent prompt“discrete and actionable / 不报 intentional style”。
  2. **严重度/置信度分层发布**：CodeRabbit profile quiet/chill/assertive、inline 超 20 折叠；Qodo High inline/Medium summary/Low None、低于阈值仍进 summary；Copilot severity 过滤；Ellipsis severity/confidence 1–5 双门槛。低严重度进摘要/折叠而非硬删可降噪保召回（注意 CRB judge 看 reviews_all，实验需明确 drop vs downgrade 口径）。
  3. **硬预算 + 去重**：PR-Agent `num_max_findings` 默认 6、`min_finding_confidence`；Baz “Limit comments per PR”；Ellipsis 团队自加 “at most 5”；去重按 root cause/defect+remedy 而非措辞；PR-Agent 行号/代码片段 anchor 校验、fingerprint 去重、跨轮 persistent finding state 全部确定性。
  4. **已有调用内做反驳式核验**：Kodus verifier 要求 REFUTE、默认 keep 除非有具体反证；Claude Security 默认 FALSE_POSITIVE 除非能引用 file:line 证明 source→dangerous op→无缓解；PR-Agent confidence 刻度“9–10 可见代码已确认触发场景 / 7–8 很可能 / 5–6 仅可疑”；Phase 6 现有 verdict 调用可直接加 reasonCode（wrong_claim/no_failure/generic_advice/style/out_of_hunk/not_introduced/low_value）。
  5. **仓库/团队偏好与反馈闭环（离线、非每次调用）**：CodeRabbit learnings、Qodo Relevance/Rule Miner（修复率<20% 自动停用、≥35% 恢复）、Greptile 按首尾 commit/👍👎 抑制被忽略类型但安全类永不抑制、Bito 负反馈达 3 次生成规则、Graphite 规则验收率、Baz 接受率<25% 自动关 agent。
- 需要额外调用、当前 token 约束下不采用：Anthropic code-review 并行 subagent 验证、security per-finding 二次过滤、Kodus finder→verifier→dedup→severity 多阶段、Ellipsis combine agent、Amp 每 check 独立 agent。
- 关键来源：Ellipsis docs `combine-findings`/`find-bugs`；OpenAI Codex `review/rubric.md`；Anthropic `claude-plugins-official/plugins/code-review`；PR-Agent prompts/configuration；CodeRabbit `reduce-noise`/`review-style`/`learnings`；Qodo `reduce-review-noise`/`severity-thresholds`/`relevance`；Graphite `ai-review-customization`；Greptile `controlling-nitpickiness`；Cursor Bugbot docs；Google AutoCommenter arXiv:2405.13565；Atlassian ranker blog；arXiv:2607.03316、2509.01494、2501.15134、2411.07091。
- 对齐下一步实验：Phase 5 用“作者会修 + 具体失败路径 + 硬预算”替换范围句；Phase 6 在不增调用下加反驳式核验/reasonCode；确定性后处理做行锚点、证据引用校验、根因指纹去重、per-PR topK 与严重度路由。

## 2026-12-22 · AACR 三臂 FP 分析（结果口径，同 CRB 方式）

- 数据：`work/aacr/results/iterF91-108/reviewpi/20261219-tier-{precision,balanced,recall}-dsv41-{main,small69}`（108 个唯一实例；main 39 + small69 69；21plus 为 small69 子集不重复计）。以 metrics 的 `generated_comments` 为准：`hit_new_gt=true` 计 TP，其余为 FP（含 matched_gt 但 duplicate）。三臂：precision 436 生成/176 命中/P 40.4%/FP 260；balanced 548/210/38.3%/338；recall 693/232/33.5%/461；合计 1677 生成、618 命中、1059 FP。
- 用 flash LLM（思考关闭）对 1059 条 FP 按 CRB FP taxonomy 逐条分类（8 条 recall 未打上，1.7%）：`valid_not_in_gt`（具体真实问题但 reference GT 没有）、`same_as_gt_missed`（与某条 GT 同根因但文件/位置/措辞不同导致文件级语义匹配漏掉）、`wrong_claim`、`speculative`、`style_nit`；deepseek-v4-pro 独立复核 423 条重合样本：标签完全一致 79.4%，真实问题 vs 噪声二分类一致 91.0%（precision 93.0%、balanced 94.4%、recall 87.3%）。
- FP 标签占比（占该臂 FP）：
  - precision：valid_not_in_gt 63.8%、same_as_gt_missed 23.1%、speculative 8.8%、style_nit 4.2%、wrong 0% → 真实问题合计 **86.9%**，噪声 13.1%。
  - balanced：valid_not_in_gt 53.3%、same_as_gt_missed 24.3%、speculative 15.4%、style_nit 6.5%、wrong 0.6% → 真实问题 **77.5%**，噪声 22.5%。
  - recall：valid_not_in_gt 42.7%、same_as_gt_missed 20.4%、style_nit 23.4%、speculative 11.5%、wrong 0.2% → 真实问题 **63.1%**，噪声 35.1%（8 条未标 1.7%）。
  - 全部 FP：valid_not_in_gt 543（51.3%）、same_as_gt_missed 236（22.3%）、style 141（13.3%）、speculative 128（12.1%）、wrong 3（0.3%）→ 真实问题合计 73.6%，纯噪声约 25.7%。
- 结构证据：26.5%/31.7%/35.1% 的 FP 落在完全没有任何 GT 评论的文件（文件级 judge 不可能命中）；`same_as_gt_missed` 中 67/236 在无 GT 文件；`valid_not_in_gt` 中 150/543 在无 GT 文件。各臂 FP 中 `matched_gt_indices` 非空但 `hit_new_gt=false`（重复命中 GT）分别 15/14/23 条；同一实例同 path+line 重复 finding 2/8/11 条。
- 与 CRB 对照：CRB precision FP 中 valid_not_in_golden 70.3%（balanced 61.8%、recall 47.9%）；AACR `valid_not_in_gt` 63.8%/53.3%/42.7%，再加 `same_as_gt_missed` 20–24% 后真实问题占比更高（63–87%）。两套基准 FP 结构高度一致：**大头是真实问题/同一根因但不在 reference GT 或被文件级匹配漏掉；纯错误很少**。
- 对实验 1A 的含义：
  1. 显著性问题（style/docs/test/speculative/generic）在 balanced/recall 可砍 22%/35% FP，precision 仅 13%；1A 的 prompt 预计主要改善 balanced/recall 的 AACR 精度；
  2. baseline Phase 5 明确要求“同一根因跨文件每个文件各报一条、不得折叠”，与 AACR `same_as_gt_missed`（20–24% FP）高度相关；1A 的“同根因合并为一条”直接针对这部分，是额外验证点；
  3. `valid_not_in_gt` 占 43–64% FP，且无法靠 confidence/severity 分开（见 RQ-03），AACR precision 上限受 reference GT 稀疏/覆盖范围限制，不能把 AACR P 当唯一产品目标。

## 2026-12-22 · 实验 1A / 1B（CRB balanced，prompt-only）结果归档

- 归档报告：`D:\Project\bench\reviewAgent-bench\results\2026-12-22-crb-salience-1a-1b\crb-salience-1a-1b-report.md`（汇总 `crb-salience-1a-1b-summary.json`）。
- 口径：`reviews_all` 全量（非 `reviews_eval`）；CRB 50 PR、173 golden、β=2、单判官 deepseek-v4-pro；生成 tencent/deepseek-v4.1-flash、skip=true、单 rep。`priorityExperiment=salience-1a/1b`，仅 diff+balanced 生效；无硬数量上限、额外调用、Phase 6 未变。
- 官方 core 结果：
  - baseline balanced：409 findings，`P 27.7 / R 65.8 / F2 51.6`（TP104/FP272/FN54），生成 token 41.81M；
  - **1A**（高信号“维护者会要求修改”+ confidence 刻度 + 跨文件同根因合并，<0.5 不报）：149 findings（2.98/PR），`P 48.1 / R 47.5 / F2 47.6`（TP75/FP81/FN83），token 46.11M（+10.3%）；strict 46.0/49.6/48.9，all 49.1/45.1/45.8；
  - **1B**（保留 confidence 刻度/合并，删除高信号硬门槛、取消 <0.5 硬抑制，恢复“不要因存疑而不报”）：232 findings（4.64/PR），`P 37.2 / R 54.4 / F2 49.8`（TP86/FP145/FN72），token 52.53M（+25.6%）；strict 34.7/55.4/49.5，all 38.3/52.0/48.5。
- 结论：1A precision 大涨但召回过度下降；1B 放开后新增 83 findings 只带来 core TP +11 / FP +64，F2 仍低于 baseline 1.8pp，**两轮均未达 core F2≥54 / R≥60 验收**。1A 行为比现有 precision 档（core 31.5/58.9/50.2）更严格，可作“超高精度/高信号档”候选而非 balanced 替代。
- token：整体 +10.3%/+25.6% 属适度区间，但单 PR 尾部增长明显（1A 10/50、1B 12/50 超 +50%，最高 +224%），生产化前需预算护栏。
- 判分：两臂均 50/50、0 skipped/0 errors、timeout=0；step2_5 有少量 JSON 结构重试但 0 fallback。1B 使用 dedup 15 / judge 15 并发（bench 本地 env 覆盖），判分约 68m。
- 下一步：prompt-only 路线止步；转向不增生成调用的 Phase 6 反驳式核验或确定性后处理（以 1A 高信号候选为主 + 取舍/排序），双基准与 token 约束同步验证。

## 2026-12-22 · P 档离线选择层分析与 precision-confidence 单变量实验

- 用已有 precision 臂 labeled findings 做离线选择层仿真（不重跑 judge，启发式候选映射近似口径）：baseline core `31.5 / 58.9 / 50.2`；`conf>=0.5` 33.8/58.2/50.9；`conf>=0.55` 37.7/56.3/51.3；`conf>=0.6` 44.0/50.6/49.1；`conf>=0.7` 58.1/34.2/37.2；`top5/PR by confidence` 40.3/47.5/45.8；生产过滤+`conf>=0.6`+top5 48.2/43.0/44.0；跨文件相似度合并仅 -4 FP / -1 TP（31.7/58.2/49.9）；oracle 仅保留有匹配候选的 findings 为 97.9/58.9/64.0。
- 结论：P 档单靠 confidence 阈值/排序只能做 P/R 旋钮，跨文件合并在这批数据上收益很小；选择层真正缺口仍是“语义上保住 golden 候选的同时砍掉 valid_not_in_golden”，不是再调元数据。此前决定先单独验证 P 档 confidence 概念/刻度（不移植高信号 prompt 与同根因合并）。
- P 档 `precision-confidence` 实验结果归档：`D:\Project\bench\reviewAgent-bench\results\2026-12-22-crb-precision-confidence\crb-precision-confidence-report.md`。仅改 confidence 概念/刻度后，core `TP/FN` 不变、`FP 202→237`、findings `334→364`，core `P 31.5→28.2 / R 58.9→58.9 / F1 41.1→38.1 / F2 50.2→48.3`，token `43.83M→49.23M`（+12.3%）。新刻度抬高自评分但校准变差（mean .630→.691、AUC .760→.746、0.8+ 行精度 73%→50%），阈值重放 best core F2 49.7 仍低于基线。**不保留该变体**；confidence 改为后续 Phase 6/排序的特征，选择层主线转入“Phase 6 反驳式核验 + 确定性全局取舍”。

## 2026-12-22 · “Phase 6 反驳式核验 + 确定性全局选择层”方案定稿（grilling Q1–Q15）

- 方案文档：`.scratch/exp-review-quality/research/20261222-phase6-refutation-ranking-plan.html`（决策定稿；术语同步到 `CONTEXT.md`：VerificationPack / VerificationDepth / Salience / Finding Selection / Shadow-Enforce / Confidence）。
- 范围与架构：首版只覆盖 MR diff 默认主路径（含 rule-skill 候选）；repo 扫描与 skill-only bypass。Phase 6 改为**每 shard 每轮新建独立验证会话**，复用 system prompt/工具，只注入 VerificationPack；`complete=false` / `maxRounds` 语义不变；`contextMode=history` 仅作对照。
- VerificationPack：候选字段（不含 tips）+ `verificationDepth` + 候选文件全部 diff hunks + Phase 1 摘要 / Phase 2 riskClass / Phase 4 原始事实（Context Ledger/工具结果，非模型转述；无原始结果时 notes 仅低信任背景）；不带 Phase 1–4 原始历史、Phase 3 计划和 Phase 5 推理；`contextPackMaxChars=32,000`，截断标 `contextTruncated` 并可在预算允许时升级 deep。
- 分层与裁决：L0 精确 `findingMergeKey` 去重/位置证据校验并计算 depth；light 仅当 P2/P3 + 非高风险（安全/可靠性/性能/可移植）+ confidence≥0.75 + 证据直引本文件 hunk + 无跨文件引用，其余 deep；大 PR 只放大预算。`pass` 只表示事实/来源成立，`salience` 表示评论价值；`pass=false` + 事实/来源原因（含 evidence_insufficient）硬丢，generic/style 由选择层配置丢弃，low_salience/duplicate_root_cause 不硬丢；重复根因仅同 shard 可选 `duplicateOf`，跨 shard 不自动合并。
- 选择层：分片合并后、`reviews_all` 导出前执行；内部验证元数据（不扩展公开 Finding），保守同键合并（任一 hard pass=false 丢弃，salience 取最高，depth 任一 deep 则 deep，counterEvidence 并集）；coverage-repair/未核验候选 fail-open KEEP 并标 `unverified`。首版只做精确 mergeKey 去重与 keep/drop（summary/inline 预留不启用）；配置化打分默认：salience .40 / identity confidence .20 / severity .20 / category .10 / rule_value 中性 .5 .10 − duplicate_penalty .20；`minSalience=0`、`maxPerPr=null` 首轮观察。
- 模式与实验：首轮只跑 P 档 baseline vs `phase6-refute-ranked` + `mode=shadow`，shadow 同时落 `reviews_all`（Phase 6-only）与 `reviews_shadow_selected.json` + audit（选择后）；先 10–12 个分层 PR（含极端大 PR），再全量 CRB 50 / AACR 108。验收：core P≥40/R≥55/F1≥43/F2≥50.2（目标52+），dropped TP≤5，总 token≤+15%、单 PR≤+50%，无 timeout/error/salvage 恶化；AACR 回退≤1pp。工具预算按 shard/PR 动态公式并受现有 `phase6Pool` run 级上限约束，`confidence` 保留字段/概念但生产默认沿用旧刻度，`calibrated_confidence` 首版 identity。
- 下一步：等用户另行下达“开始实现”后按方案编码；当前仅更新方案与术语，不改产品代码。

## 2026-12-22 · 方案范围扩展：首轮纳入 B / R 三档

- 用户决定：不只先跑 P，**首轮方案同时纳入 P / B / R 三档**（MR diff 默认主路径；repo 扫描与 skill-only 继续 bypass）。
- 适配口径：一套共享实现，通过 `reviewPriority.mr` 区分三档；**recall 档保留既有 Phase 6 来源语义**（`not_introduced` 不做 hard drop），否则会人为削掉 R 的召回上限；P/B 仍按事实/来源硬丢。
- 实验口径：三档各自 baseline vs `phase6-refute-ranked` + `mode=shadow`；同一批 10–12 个分层 PR 三档先筛，逐档达标后再进入各自全量 CRB 50 PR 与 AACR 108。三档均跑会产生约单档 3 倍的生成 / 判分 / Phase 6 成本，方案中明确先小样本门控，未达标档不烧全量。
- 逐档验收线（core）：P 基线 P31.5/R58.9/F1 41.1/F2 50.2 → `P≥40 / R≥55 / F1≥43 / F2≥50.2`（目标52+）；B 基线 27.7/65.8/39.0/51.6 → `P≥35 / R≥62.5 / F1≥42 / F2≥51.6`（目标54）；R 基线 22.9/68.4/34.3/49.0 → `P≥30 / R≥65 / F1≥40 / F2≥49.0`（目标51）；每档 dropped TP≤5、总 token≤+15%、单 PR≤+50%、无 timeout/error/salvage 恶化；AACR 回退≤1pp。
- 已同步更新：`.scratch/exp-review-quality/research/20261222-phase6-refutation-ranking-plan.html` §02/§05/§06/§07/§08/§09 与 `CONTEXT.md` 的 Finding Selection 术语；不改产品代码。

## 2026-12-22 · 决策落 ADR

- 将本方案登记为 `docs/adr/0157-phase6-refutation-and-finding-selection.md`（已接受，尚未实现），并更新 `docs/adr/README.md` 编号至 0157；`CONTEXT.md` 相关术语标注 ADR-0157。Decision 覆盖 P/B/R 三档范围、独立验证会话/VerificationPack、light/deep、裁决 schema、确定性选择层、confidence 保留策略与首轮验收线。

## 2026-12-23 · ADR-0157 实现完成 + CRB/AACR P 档首轮结果

- **实现**：按 ADR-0157 在 `packages/review-pi` 落地 Phase 6 反驳式核验与确定性全局选择层（全部实验开关控制、默认关闭）：
  - 新增 `contracts/verification.ts`（裁决/元数据/审计结构）、`finding/selection.ts`（`computeVerificationDepth`、`buildVerificationPack`、`applyFindingSelection`、`mergeVerificationMetadata`）；
  - 配置 `limits.priorityExperiment=phase6-refute|phase6-refute-ranked`、`limits.findingSelection`（`enabled/mode=shadow|enforce` + 打分/阈值/预算）、`limits.verification`（`contextPackMaxChars`、`deepConfidenceBelow`、`highRiskCategories`、动态工具预算）；`parse.ts`/`json-salvage.ts` 支持新裁决字段 `reasonCode/counterEvidence/salience/duplicateOf`；
  - `agent-review-loop.ts` 新增 clean-pack 独立验证会话（每 shard 每轮，仅注入 VerificationPack，不带 Phase 1–5 历史；`contextMode=history` 仅对照）、`normalizeRefuteVerdicts`、元数据对齐与 `verification` 审计；`candidate-gate.ts` 输出 `acceptedCandidateIds/acceptedVerdicts`；
  - `review-pass.ts`/`review-run.ts` 在分片合并后应用选择层（仅 `phase6-refute-ranked` + selection 启用 + MR 路径）：shadow 只写 `reviews_shadow_selected.json` + audit，不改官方输出；enforce 作用于 `reviews_all`/展示；`export/reviews.ts` 新增 `writeReviewsShadowSelected`，`audit-writer.ts` 投影 `verification`/`findingSelection`。
  - 测试：新增 5 个测试文件（`selection.test.ts`、`verification-parse.test.ts`、`config-refute.test.ts`、`refute-verification.test.ts`、`refute-selection.test.ts`）；`review-pi` 全量单测 153 文件 / 1675 用例通过，`tsc --noEmit` 与 build 配置通过；`dist` 已构建。文档同步 ADR-0157 状态、`CONTEXT.md` 与《开发指南-仓库结构与文件职责》。
- **CRB P 档全量（50 PR，单判官 deepseek-v4-pro，`phase6-refute-ranked` + `findingSelection=shadow`）**：
  - core：baseline `P 31.5 / R 58.9 / F1 41.1 / F2 50.2`（TP93/FP202/FN65）→ 实验 `P 35.0 / R 60.8 / F1 44.4 / F2 53.0`（TP96/FP178/FN62）：P +3.5pp、R +1.9pp、F1 +3.3pp、F2 +2.8pp；strict `29.9/61.9/40.3/51.0` → `33.3/64.0/43.8/54.1`；all `32.4/56.1/41.1/48.9` → `36.0/57.8/44.3/51.5`。
  - inputs：findings 334→305，shadow 选择后 297；token 43,829,446→48,359,414（+10.3%）；avg 292.8s vs 200.4s；8 个 PR token 增幅 >+50%（最高 sentry-greptile#5 2.15×、calcom#22532 2.13×、grafana#80329 1.97×）；无 timeout/error/salvage 恶化。
  - 未达验收：core P 35.0 < 40；dropped TP 13 > 5（lost baseline TP 13 / gained 16）；单 PR token 尾部超限；selection shadow 仅丢 8 条（style_nit 4、generic_advice 4），keptUnverified 0；verification 审计累计 candidates 369、light 3、deep 366、toolCalls 748、toolBudget 872、contextTruncated 6、budgetExhausted 40。官方口径只反映 Phase 6 生成变化（shadow 不改 `reviews_all`）；召回上升主因是独立生成/核验行为变化（37/50 PR 条数变动、lostTP 13/gainedTP 16），不是选择层过滤。
  - 原始官方 stage 在 bench `work/official-phase6-refute-p/`（尚未归档到 `results/`）；arm 在 `work/arms/tier-precision-phase6-refute/`。
- **AACR P 档全量（108 = main 39 + small69 69，tencent/deepseek-v4.1-flash，单判官 deepseek-v4-pro 单轮，`phase6-refute-ranked` + shadow）**：
  - 108 口径：baseline `P 40.4 / R 28.0 / Balanced 33.0` → 实验 `P 41.8 / R 29.0 / Balanced 34.2`（+1.4 / +1.0 / +1.2pp）；findings 436→431，matched GT 189→196，matched gen 176→180；missing_instances=0。
  - 分集：main `38.7 / 27.3 / 32.0`（baseline 37.8/27.0/31.5，findings 230 vs 225，matched GT 93 vs 92）；small69 `45.3 / 30.7 / 36.6`（baseline 43.1/29.0/34.7，findings 201 vs 211，matched GT 103 vs 97）。
  - 成本：token 70,520,492→76,165,034（+8.0%）；avg 252.3s vs 231.4s（+9.0%）。生成期间 main 首批 13 例因 provider `RPM limit 1200` 429 失败，降并发重试补齐（main 并发 3、small69 并发 4），最终 main 39/39、small69 69/69 全部成功。
  - 审计：verification candidates 487、light 5、deep 482、toolCalls 926、toolBudget 1071、contextTruncated 11、budgetExhausted 73；selection 431 → selected 420，dropped 11（style_nit 7、generic_advice 4），keptUnverified 0；shadow 输出 108 份。AACR 回退 ≤1pp 验收通过（无回退）。
  - 归档：`D:\Project\bench\reviewAgent-bench\results\2026-12-23-aacr-p-phase6-refute\aacr-p-phase6-refute-report.md`（含汇总 JSON、main/small69 metrics JSON）；配置模板 `configs/aacr-phase6-refute-precision-dsv41.jsonc`；bench README 历史表已登记。
- **结论与下一步**：P 档 CRB 指标方向正确（P/R/F2 均升，F2 +2.8pp）、AACR 小幅正收益且无回退，但 CRB P 档核心验收（P≥40、dropped TP≤5、单 PR token≤+50%）未达标；shadow 选择层影响很小（8/11 条），当前增益主要来自 Phase 6 独立核验。需进一步：①定位 dropped TP 13 与 8 个 token 暴涨 PR 的根因并收紧预算/深度；②决定是否进入 `mode=enforce` 或改为 B/R 档验证（方案首轮含 P/B/R 三档）；③补跑 CRB B/R 与 AACR 对照。任务保持 DOING。

## 2026-12-23 · CRB P 首轮诊断（零新增调用）

- 完整报告：[20261223-crb-p-phase6-diagnosis.md](research/20261223-crb-p-phase6-diagnosis.md)（基于 `work/arms/tier-precision-phase6-refute` vs `tier-precision` 的 evaluations/reviews/audit/session JSONL）。
- Lost TP 归因（all 唯一 golden lost 14 / gained 17；core lost 13 / gained 16）：
  - **后置拦截丢弃 5 条（全部 core）**：候选在 VerificationPack 中存在但未出现在最终 findings——calcom#14740 `sendAddGuestsEmails` 传原始 guests（2 条候选）、calcom#14943 `retryCount > 1` 不限 method 删除候选、discourse 4f8aed2 embed 候选（同时覆盖 targetOrigin 与 referer XSS 两个 golden）、grafana#94942 `db.go` 占位实现（3 条候选）。其中 calcom#14943、discourse 4f8aed2、grafana#94942 三个 run 的 dropped 全部为 `VERIFICATION_FAILED`；calcom#14740 的 8 条 dropped 为 VERIFICATION_FAILED 2 + OUT_OF_SCOPE 6（无法逐条对号，两条邮件候选均在 dropped 列表）。4 个 run 的 budgetExhausted=true、contextTruncated=false。
  - **候选保留但未被 judge 判 TP / claim 漂移 / 重复 golden 4 条（core）**：calcom#10967（同位置候选判 FP）、discourse d1c6918（拆分后匹配到其他 golden）、sentry#67876（匹配到同义重复 golden 的另一条）、grafana#90939（保留候选只覆盖 double-check 半边）。
  - **生成未产出对应候选 5 条（core 4 + speculative 1）**：sentry-greptile#5 analytics、calcom#14740 空字符串校验、calcom#14943 retryCount 并发覆盖、calcom#22532 en-US locale、calcom#8087 try/catch import（非 core）。
- 候选拦截：baseline 334 findings + 62 rejections（VERIFICATION_FAILED 23 / OUT_OF_SCOPE 27 / DUP 12，原始候选 396）→ 实验 305 + 64（VERIFICATION_FAILED 48 / OUT_OF_SCOPE 15 / DUP 1，原始候选 369）；Phase 6 硬驳回翻倍但原始生成 −27。
- Shadow/enforce：shadow 305→297 丢 8 条（`style_nit` 4 / `generic_advice` 4），按官方标签均为 FP、0 TP；若 enforce 且标签不变，core P 35.0→约 36.1、R 不变、F2 53.0→约 53.5，仍达不到 P40（需 FP 178→≤144，约再砍 34 条）。逐 finding salience/score 未落盘，无法离线仿真 minSalience/maxPerPr。
- Token：Phase 6 自身 7.70M（占实验总 token 15.9%，相当于 baseline +17.6%），非 Phase 6 阶段 40.67M vs 43.83M（−7.2%），实测净 +10.3%。8 个 >+50% PR 合计 +5.27M 中 Phase 6 占 1.71M（32%）、非 Phase 6 占 3.57M（68%，other/base=1.50），单 PR 尾差主因是生成采样/多 shard 波动；27/50 PR token 低于基线。8 个异常 PR 及逐 PR 明细见报告 §5。
- Phase 6 执行：candidates 369 = light 3（0.8%）/ deep 366（99.2%）；toolCalls 748 / toolBudget 872；audit `budgetExhausted` 40/50 run，`contextTruncated` 6/50；无 parse failure/timeout。
- 诊断建议：①先在实验开关下持久化逐候选 verdict/reasonCode/salience，否则无法调硬驳回策略；②enforce 默认不够，先 10–12 个分层 PR（4 个后置拦截 run + top token 异常 PR + 正常 PR）调阈值/保护高价值候选；③token 护栏需同时考虑 Phase 6 平均开销与生成侧尾差。

## 2026-12-23 · verdict 持久化实现 + 小样本 12 PR 验证

- 产品改动：`VerificationAudit.verdicts[]` 逐候选持久化（`id/round/shard/file/line/title/severity/category/rule/confidence/pass/reason/reasonCode/counterEvidence/salience/duplicateOf/verificationDepth/coerced/synthetic`），`coerced` 标记低价值 pass=false 被保护改写，`synthetic` 标记缺失裁决默认 KEEP；多 shard 聚合按序拼接。测试：`review-pi` 156 文件 / 1765 通过（1 skipped），类型检查与 build 通过，dist 重建。报告：`.scratch/exp-review-quality/research/20261223-crb-small12-verdicts.md`。
- 小样本：arm `work/arms/tier-precision-phase6-refute-small12`，12/12 成功（4 个后置拦截 PR + 4 个 token 异常 PR + 2 个保留未匹配 PR + 2 个对照 PR），复用原 P 配置、不改行为。合计 findings 95、candidates/verdicts 107/107、pass=false 6、coerced 0、synthetic 0；reasonCode：none 71、duplicate_root_cause 14、low_salience 13、wrong_claim 5、generic_advice 2、style_nit 1、impossible_failure_path 1；budgetExhausted 9/12、contextTruncated 1/12；token 12.48M（同 12 PR 基线 9.70M、全量 P 13.94M，波动大）。
- 6 条 pass=false 均带具体 counterEvidence（file:line/代码事实）：calcom#14740 三条 wrong_claim（MultiEmail 删除可触发长度 0；模板证据行号错/同目录模板同写法；email-manager 收件人来自 attendees 非 newGuests）、calcom#22532 一条 wrong_claim（仓储层无 deleteManyByCredential，仅 mock）、calcom#8330 一条 wrong_claim（utcOffset 方向与旧代码约定相反）、grafana#94942 一条 impossible_failure_path（enableSqlExpressions 恒 false，Execute 路径不可达，移除 go-duck 为 MR 意图）。
- 关键修正：4 个后置拦截 PR 在小样本独立生成下，golden 对应根因仍由保留候选覆盖——calcom#14740 保留 email-manager.ts:541（salience .45）、calcom#14943 3 条全保留、discourse 4f8 embed 候选 pass=true（salience .6）、grafana#94942 DB stub 候选保留（duplicate_root_cause/low_salience）；被硬驳回多为 claim 不实/过强版本。上一轮“后置拦截导致 5 core lost”应理解为候选级措辞/claim 差异，不支持一刀切保护 pass=false。
- 下一步：同一 12 PR 做带判分对照，或离线用已持久化 verdicts 做 wrong_claim 保护 / salience / maxPerPr 阈值敏感性，再决定保护策略。

## 2026-12-23 · CRB R 判分 + 小样本 12 PR 判分

- CRB R（50 PR，`phase6-refute-ranked` + shadow，judge deepseek-v4-pro，stage `work/official-phase6-refute-r`）：
  - core：基线 `22.9/68.4/34.3/49.0`（TP108/FP363/FN50）→ 实验 `22.6/63.3/33.3/46.5`（TP100/FP343/FN58）：P −0.3pp、R **−5.1pp**、F1 −1.0pp、F2 −2.5pp；strict `21.4/71.2/32.9/48.6`→`21.1/66.2/32.1/46.4`，all `23.7/65.3/34.8/48.4`→`23.6/61.3/34.1/46.5`。
  - 生成 findings 515→490；token 43.86M→48.55M（+10.7%），耗时约 +47.9%；522 条 verdict 中 hard pass=false 24（4.6%），shadow 选择 490→439（丢 51：style_nit 42 / generic_advice 9，不影响官方）。
  - 结论：Phase 6 在 recall 档**明显回退**（FP −20 但 TP −8、R −5.1pp），不建议 recall 档启用。
- 小样本 12 PR（precision 配置 + verdict 持久化，stage `work/official-phase6-refute-small12`，同 judge，12/12 完成）：
  - 同 12 PR 的 precision 基线：core `30.6/68.4/42.3/54.9`（TP26/FP59/FN12）→ 小样本实验 `34.1/76.3/47.2/61.2`（TP29/FP56/FN9）：+3.5P / +7.9R / +4.9F1 / +6.3F2；strict 基线 `28.9/70.6/41.0/54.8`→`31.7/76.5/44.8/59.6`，all `30.6/65.0/41.6/53.1`→`34.1/72.5/46.4/59.2`。
  - 同一 12 PR 的全量 P 实验跑分为 core `26.8/57.9/36.7/47.0`（TP22/FP60/FN16），显著低于小样本与基线；同配置两次独立采样在此子集差异很大，说明该子集上单次结果方差高，不能单凭小样本判定 Phase6 增益。
- 归档结果：CRB R 与 small12 原始 stage 留在 `work/`；待统一归档到 bench `results/` 并更新 README 历史表。

## 2026-12-23 · CRB R / small12 归档 + 结论汇总

- 归档：`D:\Project\bench\reviewAgent-bench\results\2026-12-23-crb-r-phase6-refute\`（报告、summary JSON、evaluations 副本）、`...\results\2026-12-23-crb-p-phase6-refute-small12\`（报告、summary JSON、evaluations 副本）；bench README 历史表已新增两行。配置模板：`configs/crb-phase6-refute-recall-dsv41.jsonc`、`configs/crb-phase6-refute-precision-dsv41.jsonc`。
- 已判分三组（+ small12 子集）汇总：
  - **CRB P 50**：core 31.5/58.9/41.1/50.2 → 35.0/60.8/44.4/53.0（+3.5/+1.9/+3.3/+2.8pp），token +10.3%；但 P<40、dropped TP 13>5、8 PR 单 PR token>+50%，未达验收。
  - **AACR P 108**：P/R/Balanced 40.4/28.0/33.0 → 41.8/29.0/34.2（+1.4/+1.0/+1.2pp），token +8.0%，无回退。
  - **CRB R 50**：core 22.9/68.4/34.3/49.0 → 22.6/63.3/33.3/46.5（P −0.3、R −5.1、F1 −1.0、F2 −2.5pp）；FP 363→343 但 TP 108→100；token +10.7%（43.86M→48.55M），平均耗时 214.9→296.8s（+38.1%）；明确回退，recall 档不采用。
  - **CRB precision small12**：同 12 PR 基线 core 30.6/68.4/42.3/54.9 → 34.1/76.3/47.2/61.2（+3.5/+7.9/+4.9/+6.3pp）；但同一 12 PR 在全量 P 实验中仅 26.8/57.9/36.7/47.0（另一轮独立生成），方差极大，不能外推。
- 结论分析：
  1. **Phase 6 作为事实核验的方向在 precision 侧有温和正收益，但量级不足以单靠它达标，且在 recall 档负收益**；三组结果可用一句话概括：precision +1~3pp（P/AACR）或子集噪声大，recall −5pp。其机制与“只硬丢事实类 pass=false、低价值 pass=true 保留、选择层 shadow 不生效”一致：CRB R 仅 24/522 hard fail（4.6%）。
  2. **选择层 shadow 未进入任何官方分数；AACR P 离线估算表明当前 `dropReasonCodes=["generic_advice","style_nit"]` 若 enforce 会丢 8 TP/9 GT，Balanced −1.2pp**，因此不能按现参数上线；需先取消无条件的 reasonCode 硬丢（至少移除 `generic_advice`），再基于持久化 verdict 的 salience/confidence 条件校准 `minSalience/maxPerPr/权重`。
  3. **成本 vs 收益**：Phase 6 平均 token +10.7%（AACR +8.0%）、耗时 CRB 约 +38–46%，`budgetExhausted` 普遍（CRB R 40/50，P 40/50），light 层触发很少（R 13/522≈2.5%）；若保留实验开关，默认应保持关闭，按 precision 场景评估启用，不作为 recall 档默认路径。
  4. **下一步**：先执行配置修正（selection dropReasonCodes 清空/收窄、保持 shadow）；待 R/small12 持久化 verdict 与官方标签对齐后做离线阈值网格；若 Phase 6 收益仍仅 1–3pp，考虑回到高信号生成/prompt 方向或仅把它作为轻量事实校验，不再加硬驳回。

## 2026-12-23 · 修正 selection dropReasonCodes 策略（默认空，保持 shadow）

- 产品默认 `limits.findingSelection.dropReasonCodes` 由 `["generic_advice","style_nit"]` 改为 `[]`（`packages/review-pi/src/shared/config-limits.ts`）：暂不按 reasonCode 无条件丢弃；`mode` 默认仍 `shadow`，`minSalience=0`、`maxPerPr=null` 不变。理由：AACR P 离线重放 shadow 丢弃 11 条中 8 条为命中/9 GT（无条件丢泛化/风格伤召回），CRB P 丢弃 8 条全 FP；待基于持久化 verdict 的 salience/confidence 条件校准后再显式开启。
- 测试/构建：新增“默认 dropReasonCodes 为空不无条件丢弃”用例、现有 reasonCode 丢弃测试改为显式配置；全量测试 `156 files / 1766 passed / 1 skipped`，`tsc --noEmit` 与 build 通过，dist 重建。
- 文档/配置同步：`CONTEXT.md` Finding Selection 术语、ADR-0157 决策与文末“修订（2026-12-23）”同步；bench 的 CRB/AACR precision+recall Phase 6 配置模板与 work 配置显式加 `"dropReasonCodes": []`、保持 `"mode": "shadow"`。

## 2026-12-23 · 基于持久化 verdict 的离线阈值校准

- 报告：[20261223-verdict-threshold-calibration.md](research/20261223-verdict-threshold-calibration.md)；脚本 `research/20261223-verdict-threshold-calibration.py`，完整网格 `research/20261223-verdict-threshold-calibration.json`（离线，无模型调用）。
- 数据与校验：CRB R 50 PR（490 条 pass=true findings）+ precision small12 12 PR（95 条）；读取 `audit.verification.verdicts[]` 并按官方 judge 的 TP/FP 标签回放。官方 step2 候选抽取与 finding 非 1:1，用保序序列对齐映射（未映射 TP/FP=0/0）；baseline 精确复现归档报告：R core `22.6/63.3/33.3/46.5`（TP100/FP343/FN58），S12 core `34.1/76.3/47.2/61.2`（TP29/FP56/FN9）。
- 关键信号：
  - `duplicate_root_cause`：R 29 条（0 TP/22 FP entries）、S12 12 条（0 TP/7 FP entries），两份数据均零 TP 损失；单独 drop 可 R P+1.2pp/F2+1.0pp、S12 P+3.1pp/F2+1.8pp。
  - `style_nit`：R 42 条中仍有 2 TP；`generic_advice`：R/S12 各 1 TP；`low_salience`：无条件 drop 会丢 R 9 TP / S12 4 TP（应交给 minSalience 阈值）。
  - `minSalience` 单独扫描：R 0.30→P 26.1/R 61.4/F2 48.3（dTP3），0.35→P 29.4/R 58.2/F2 48.7（dTP8）；S12 0.30→P 36.7/R 76.3/F2 62.8（dTP0）。
- 推荐现有配置（继续 `shadow`）：`dropReasonCodes=["duplicate_root_cause"]` + `minSalience=0.30` + `maxPerPr=null`。效果（core）：
  - R：P 22.6→27.1（+4.5）、R 63.3→61.4（−1.9）、F1 33.3→37.6、F2 46.5→49.0（+2.5）；dropped TP 3、dropped FP 82；strict/all 同步正向（strict P 21.1→25.4、F2 46.4→49.1；all P 23.6→28.1、F2 46.5→48.3）。
  - S12：P 34.1→39.7（+5.6）、R 76.3 不变、F1 47.2→52.3、F2 61.2→64.4（+3.2）；dropped TP 0、dropped FP 12；strict/all 同步正向。
  - 分档备选：recall 档可用 `minSalience=0.25`（R 仅丢 1 TP，F2 48.1）；precision 档可用 `0.35`（S12 P 41.2/R 73.7/F2 63.6，丢 1 TP；R P 30.4/R 58.2/F2 49.2，丢 8 TP），但单一 0.30 跨集更稳。
  - `maxPerPr` 不推荐：按默认 score 截断会显著损 F2（R 截 12 条 F2 47.3 < 49.0；S12 截 5 条 F2 55.0 < 61.2）。
  - 可选后续：新增 `minConfidence=0.50`（当前 selection 无此字段）叠加上方案，R 再 +1.2pp P/+0.7pp F2、S12 +1.1pp P/+0.6pp F2，无额外 TP 损失；需产品改动与更多数据验证。
- 局限：AACR P 的 run 在 verdict 持久化前，无法离线重放 minSalience；S12 是小样本且单 rep；pass=false 样本未进入 judge 标签。下一步建议以 shadow 将上述参数写入下一轮 CRB/AACR 配置，带持久化复跑确认无跨集误伤后再考虑 enforce/默认值收敛。
- 配置落地（同日）：bench 下一轮 Phase 6 的 3 个模板（`configs/{aacr,crb}-phase6-refute-precision-dsv41.jsonc`、`configs/crb-phase6-refute-recall-dsv41.jsonc`）与对应 3 个 `work/configs/*.json` 已写入 `findingSelection={enabled:true, mode:"shadow", minSalience:0.30, dropReasonCodes:["duplicate_root_cause"]}`；未改 apiKey 模板与 `work/` 密钥内容。

## 2026-12-25 · 阈值稳健性离线检查（bootstrap + LOO）

- 报告：[20261225-verdict-threshold-robustness.md](research/20261225-verdict-threshold-robustness.md)；脚本/结果 JSON：`research/20261225-verdict-threshold-robustness.{py,json}`（PR 级 paired bootstrap 5000 次 + leave-one-PR-out，core profile，无模型调用）。
- 结果：
  - `duplicate_root_cause` 单独：R ΔP +1.20 [0.53,2.24]、ΔR 0、ΔF2 +0.97 [0.46,1.73]；S12 ΔP +3.19 [1.30,6.03]、ΔR 0、ΔF2 +1.93 [0.78,3.58]；两者 LOO ΔF2 均 100% 正向、ΔR 恒 0。
  - `dup` + `minSalience=0.30`：R ΔP +4.57 [2.86,6.60]、ΔR −1.92 [−4.43,0]、ΔF2 +2.46 [0.44,4.26]（P(ΔF2>0)=0.99，LOO [2.21,2.94] 100% 正向）；S12 ΔP +5.96 [2.05,12.43]、ΔR 0、ΔF2 +3.39 [1.23,6.53]（P=1.0，LOO [2.52,3.99] 100% 正向）。
  - 阈值平台：0.25/0.30 稳健（ΔF2 CI 均 >0，0.30 P 更高）；0.35 起 R recall 显著下降（ΔR CI [−8.75,−2.04]）且两份数据 ΔF2 CI 跨 0（P=0.948/0.868）；0.40 在 S12 ΔF2 点估为负（P=0.265）。
  - `style_nit` 叠加只让 R F2 +0.07pp、多丢 0.6pp recall，S12 无变化，不启用。
- 结论：推荐参数 `minSalience=0.30 + dropReasonCodes=["duplicate_root_cause"]` 通过稳健性检查，继续 shadow；下一步跑 AACR P 带持久化独立集验证。

## 2026-12-25 · bench 仓迁入 `bench/reviewAgent-bench/`

- 来源：`D:\Project\bench\reviewAgent-bench`。迁入主仓 worktree 的 `bench/reviewAgent-bench/`，保留现有 `bench/aacr-bench-v2/`、`bench/experiments/` 历史归档不动。
- 迁入范围：原 bench 仓全部 tracked 当前工作区内容（487 文件，含未提交的 vendor/README 修改）+ 明确应归档的未跟踪配置/结果（3 个 Phase 6 配置模板、`results/2026-12-19-aacr-tier-dsv41` 两份分析、`results/2026-12-22-*`、`results/2026-12-23-*`、`CLAUDE.md`）；共 507 文件、20.29 MB。
- 排除：`.git/`、`.env`、`.venv/`、`work/`、`__pycache__/`、`node_modules/`、`review-result.json`（运行产物）；历史原始 `work/` 仍留在外部 bench 目录作为备份，不进入主仓。
- 路径/文档适配：`bench/reviewAgent-bench/scripts/paths.py` 增加 in-tree 默认 `REVIEW_PI_ROOT`（主仓根目录）；更新 bench `README.md`/`CLAUDE.md`/`bootstrap.sh`；主仓 `bench/README.md` 增加活动 harness 索引、`docs/开发指南-仓库结构与文件职责.md` 更新说明；`map.md` 归档引用改为 `bench/reviewAgent-bench/...`；研究脚本 `20261223-verdict-threshold-calibration.py` 与 `20261223-crb-small12-inspect.mjs` 改为相对主仓路径并支持 `REVIEW_BENCH_ROOT` 覆盖；bench `.gitignore` 增加 `review-result.json`。
- 验证：destination 无 `.git/.env/.venv/work/__pycache__/node_modules`；configs 模板 apiKey 均为空；Python 脚本 AST 解析通过；新 `paths.py` 解析 `REVIEW_PI_ROOT` 为当前主仓 worktree 且 `review-pi.js` 存在；嵌套 `.gitignore` 正确忽略 `work/`、`.env`、`.venv/`。外部原 bench 仓未改动，作为备份保留。
- 补充：主仓 `AGENTS.md` 与 `CLAUDE.md` 已新增 Evaluation harness (bench) 说明，同步 harness 位置、默认 `REVIEW_PI_ROOT`、忽略目录/密钥边界及历史归档只读约定。

## 2026-12-25 · AACR P 108 独立集验证（校准 shadow 参数）

- 报告/归档：`bench/reviewAgent-bench/results/2026-12-25-aacr-p-phase6-refute-calibrated/aacr-p-phase6-refute-calibrated-report.md`（summary JSON + 两份 metrics 副本；原始结果在 work 不入库）；bench README 历史表已登记。
- 配置：迁移后的 `bench/reviewAgent-bench/` harness，`configs/aacr-phase6-refute-precision-dsv41.jsonc`（`phase6-refute-ranked` + `findingSelection={enabled:true, mode:"shadow", minSalience:0.30, dropReasonCodes:["duplicate_root_cause"]}`），生成模型 tencent/deepseek-v4.1-flash，judge deepseek-v4-pro 单轮；main 并发 5 / small69 并发 8。108/108 生成+判分成功（small69 vllm 首次 429 后单实例并发 1 重试成功）；缺失样本 0。
- 官方指标（`reviews_all`，shadow 不影响）：
  - 总体 108：P 42.2 / R 29.4 / Balanced 34.7，findings 429，matched GT 199，matched gen 181，token 74.23M（相对基线 +1.8/+1.4/+1.7pp，token +5.3%；相对上次 phase6 41.8/29.0/34.2 +0.4/+0.4/+0.5pp，token −2.5%）。
  - main 39：38.8/28.2/32.7（227 findings，GT 96，gen 88）；small69 69：46.0/30.7/36.8（202 findings，GT 103，gen 93）。
  - Phase 6 审计：verdicts 496（pass=false 53 / 10.7%、pass=true 443），light 9/deep 487，toolCalls 930/budget 1070，budgetExhausted 74/108 tasks，contextTruncated 14/108 tasks，coerced/synthetic 0。
- **校准 shadow 参数验证失败（不可 enforce）**：shadow 丢 86/429（duplicate_root_cause 50、minSalience 36），其中 25 条为 judge 命中（丢 30 个唯一 GT）：duplicate_root_cause 丢 14 命中，minSalience 丢 11 命中；按 shadow selected 343 重算 P 45.5 / R 25.0 / Balanced 32.3（相对官方 +3.3/−4.4/−2.4pp）。AACR 文件级 judge 会把 duplicate_root_cause 评论计为命中，CRB R/small12 的校准结论不能推广到 AACR。
- 结论：Phase 6 本体在 AACR P 独立集仍正向（+1.8/+1.4/+1.7pp），但推荐 selection 参数不适用于 AACR P；继续保持 shadow、不切 enforce，需重新按 AACR 标签校准选择层或仅保留 Phase 6。

## 2026-12-25 · 跨 benchmark selection 规则离线校准（dropReasonCodes / minSalience / 精确去重 / maxPerPr）

- 报告/脚本/网格：`research/20261225-cross-benchmark-selection-calibration.{md,py,json}`（离线，无模型调用；合并 CRB R 490、CRB small12 95、AACR P 429 条 pass=true findings）。
- 基线校验：R `22.6/63.3/F2 46.5`（TP100/FP343/FN58，490）、S12 `34.1/76.3/F2 61.2`（TP29/FP56/FN9，95）、AACR `42.2/29.4/Balanced 34.7`（hit181/gen429/GT199/676），与归档/官方一致。
- 精确去重：三集按 `findingMergeKey` 均 0 重复键（490/95/429），当前无额外过滤收益，保留作确定性防线即可。
- 现有配置项（unconditional `dropReasonCodes` + 全局 `minSalience`）：
  - 唯一三集零 TP/hit/GT 损失的是 `minSalience=0.20`：R P 22.8/F2 46.7（−4 FP）、S12 不变、AACR P 42.3/Balanced 34.7（−1 finding），收益很小。
  - 现有网格总分最高为 `drop=[duplicate_root_cause] + minSalience=0.28`：R P26.3/R62.0/F2 48.8（dTP2/dFP69）、S12 P39.7/R76.3/F2 64.4（dTP0/dFP12），但 AACR P45.9/R26.2/Balanced 33.3（−1.4pp，丢 19 hit/22 GT）。
  - 旧校准 `drop=[duplicate_root_cause] + minSalience=0.30` 精确复现 shadow：AACR P45.5/R25.0/Balanced 32.3（丢 25 hit/30 GT，−2.4pp）；bootstrap AACR ΔBalanced −2.41 [−4.37,−0.68]，确认跨集不可推广。
- 条件规则（建议新增 `minSalienceByReasonCode`，按 reasonCode 的 `< threshold` 丢）：
  - 阈值取各码正向样本最小 salience：`duplicate_root_cause 0.30 / style_nit 0.25 / low_salience 0.22 / none 0.35`；当前三集零 dTP/dHit/dGT。
  - 完整版：R P24.0/R63.3/F2 47.7（+1.2，27 FP 被过滤）、S12 P35.4/R76.3/F2 62.0（+0.8，3 FP entries）、AACR P43.4/R29.4/Balanced 35.1（+0.4，gen 429→417，12 条全非命中）。
  - 最小核心两规则 `duplicate<0.30 + style<0.25`：R F2 47.4 / S12 62.0 / AACR Balanced 35.0，已拿到约 75%–100% 收益；完整版额外 low+none 仅多过滤 R 6 FP、AACR 3 非命中。
  - bootstrap ΔF2/Balanced：完整版 R +1.19 [0.61,1.89]、S12 +0.87 [0.00,3.02]、AACR +0.41 [0.19,0.68]。阈值贴在观测正向最小值上，需 shadow 独立集复核后再考虑 enforce。
- `maxPerPr`：默认评分排序下无任何 N 在三集同时正向；N=5/8/12 分别为 R F2 40.6/45.1/47.3、S12 55.0/57.9/61.1、AACR Balanced 30.2/32.8/34.2（dHit 40/18/5，dGT 41/19/6）；N=20 仍丢 1 hit/2 GT 且 AACR −0.3。8 组 score 权重变体也无法把截断变为无损；继续 `maxPerPr=null`。
- 结论/下一步：保持 shadow；不启用旧校准无条件规则、不启用 `maxPerPr`。若只改现有配置取 `minSalience=0.20`；若要扩大零损失过滤，先实现 `minSalienceByReasonCode`（最小核心两规则优先，完整四条为当前数据上界）并用 shadow 在新独立集验证。bench 现有 Phase 6 配置模板仍带旧 `minSalience=0.30 + duplicate_root_cause`，下一轮实验前应清回空过滤或替换为新条件规则。

## 2026-12-25 · AACR 条件阈值实现 + B 档独立验证

- 产品实现：新增 `findingSelection.minSalienceByReasonCode`（reasonCode→阈值映射，规则 `salience < max(minSalience, perCode)`；审计 reason `min_salience_by_reason:<code>:<salience>`；reasonCode 校验限定 `VERIFICATION_REASON_CODES`；默认 `{}`）。测试：`156 files / 1767 passed / 1 skipped`，typecheck/build 通过；ADR-0157 与 CONTEXT 同步。bench 新增模板 `configs/aacr-phase6-refute-balanced-dsv41.jsonc`。
- AACR B 档运行（`reviewPriority.mr=balanced`，其他与上轮 P 档 phase6 一致；selection 用 AACR P 最优条件 `duplicate_root_cause<0.30 / low_salience<0.22 / style_nit<0.28`，`mode=shadow`；生成 `tencent/deepseek-v4.1-flash`，judge `deepseek-v4-pro` 单轮；首次误用 `.env` 的 hy4-flash 判分已废弃并用 `JUDGE_MODEL=deepseek-v4-pro` 重跑）：
  - 官方 108：**P 35.4 / R 29.1 / Balanced 32.0**，findings 506，hit 179，matched GT 197，tokens 76.82M，平均 258.4s；main 39：31.6/25.5/28.2（253 findings）；small69 69：39.1/32.8/35.7（253 findings）。
  - 对比：低于 2026-12-19 B 档基线 38.3/34.2/36.1（−2.9/−5.0/−4.1pp）；也低于 P 档 phase6 42.2/29.4/34.7（−6.8/−0.3/−2.7pp）。
  - Phase 6 审计：verdicts 610，pass 541 / fail 69，coerced/synthetic 0，light 7 / deep 603，toolCalls 1103 / budget 1253，budgetExhausted 75/108，contextTruncated 16/108；pass reasonCodes none 364 / low_salience 110 / duplicate_root_cause 50 / style_nit 12 / generic_advice 4 / not_introduced 1。
  - **shadow 验证失败（P 档阈值不迁移到 B 档）**：丢 19 条（duplicate 7 全非命中；low_salience 6 中 4 命中/4 GT；style_nit 6 中 3 命中/3 GT），selected 487，hit 172，GT 190 → P 35.3 / R 28.1 / Balanced 31.3，相对官方 Balanced −0.7pp。继续 shadow，不切 enforce；若要面向 B 档需重新按 B 档校准并至少移除/收紧 low_salience、style_nit 条件规则。
- 归档：`bench/reviewAgent-bench/results/2026-12-25-aacr-b-phase6-refute-aacrcal/`（report + summary + 两份 deepseek-v4-pro metrics），bench README 历史表/目录表/配置表已更新。

## 2026-12-25 · `reviews_eval` 口径离线重算 P 档最优配置

- 报告/脚本/网格：`research/20261225-aacr-p-eval-calibration.{md,py,json}`（基于 P 档 2026-12-25 calibrated run：`reviews_all` 429 findings / `reviews_eval` 391 tips，judge deepseek-v4-pro；selection 先于呈现层过滤）。
- 基线：eval 口径 P 43.22 / R 27.66 / Balanced 33.73（gen391/hit169/GT187；all 口径 42.19/29.44/34.68）。eval 相对 all 少 38 条（genericReview 7、confidence<0.5 32，其中 1 条重叠）。
- 现有 knobs：eval 零损失最优 `minSalience=0.21/0.22`（gen388，P43.56/B33.84）；最高 Balanced `minSalience=.26/.27`（B33.87）丢 2 eval hit/2 GT。
- 条件阈值（129,024 组合穷举）eval 最优零损失：`duplicate_root_cause 0.30 / low_salience 0.22 / style_nit 0.28 / generic_advice 0.35` → eval gen381/hit169/GT187，P44.36/R27.66/Balanced34.07（P +1.14pp、B +0.34pp，0 eval 命中/GT 损失）；all 口径因 `generic_advice<.35` 丢 2 all-only 命中（confidence<0.5，不在 eval），all 为 43.77/29.14/34.99。
- 兼顾 all 的版本：去掉 `generic_advice`，eval 44.13/27.66/34.01，all 43.72/29.44/35.18（两口径零命中损失）。`maxPerPr=null` 仍最优。生产看 eval 才需要 `mode=enforce`；切 enforce 前仍需独立集 shadow 验证。

## 2026-12-25 · 产品默认切至 P 档 eval 口径最优配置

- 用户决策：`config init` 缺省模板采用 `reviews_eval` 口径 P 档离线最优配置；`priorityExperiment: "phase6-refute-ranked"`、`findingSelection:{enabled:true, mode:"enforce", minSalience:0.0, dropReasonCodes:[], maxPerPr:null, minSalienceByReasonCode:{duplicate_root_cause:0.30, low_salience:0.22, style_nit:0.28, generic_advice:0.35}}`；`confidence.min=0.5` / `severity.min=P3` / `genericReview` 呈现层过滤保持独立生效。
- 实现/同步：`DEFAULT_LIMITS` 与 `configTemplate()` 切默认并重新生成根 `PiAgent.example.jsonc`（与模板逐字节同源单测通过）；`minSalienceByReasonCode` 解析缺省合并默认表，显式配置按 key 覆盖；历史六相位/总轮次/分片计时等夹具显式钉 `priorityExperiment:"none"` 保持基线断言。文档：ADR-0157 状态与文末修订、CONTEXT 术语表同步为“2026-12-25 起 MR 默认主路径”。
- 验证：全量 `vitest run`（1767 项）、`npm run typecheck`、`npm run build` 见实施结果。回滚：`priorityExperiment:"none"` 与/或 `findingSelection.enabled:false` / `mode:"shadow"`。

## 2026-12-26 · P 档产品默认四码阈值独立 shadow 验证（未通过）

- 运行：AACR P 108（main 39 + small69 69），`phase6-refute-ranked` + 产品默认四码阈值 `{duplicate_root_cause:0.30, low_salience:0.22, style_nit:0.28, generic_advice:0.35}`、`mode=shadow`、`confidence.min=0.5`；生成 `tencent/deepseek-v4.1-flash`，judge `deepseek-v4-pro` 单轮，生成与判分并发均为 5；review-pi `25a2e50`。归档 `bench/reviewAgent-bench/results/2026-12-26-aacr-p-default-shadow/`，配置模板 `configs/aacr-phase6-refute-precision-default-shadow-dsv41.jsonc`。
- 官方（`reviews_all`）：P 42.15 / R 30.47 / Balanced 35.37，findings 446，命中 188，GT 206/676，token 72.56M，平均 226.5s；main 39.21/28.15/32.77（227 条），small69 45.21/32.84/38.04（219 条）。相对 2026-12-19 P 基线 +1.75 / +2.47 / +2.37。
- Phase 6 审计：verdicts 501，pass 458 / fail 43，light 9 / deep 449，toolCalls 951 / budget 1089，budgetExhausted 74/108，contextTruncated 12/108；pass reasonCode：none 309、low_salience 93、duplicate_root_cause 42、style_nit 10、generic_advice 4。
- shadow（离线重算，不重跑 judge / 近似口径）：丢 19 条，其中 10 条命中、损失 11 个唯一 GT。按规则：style_nit 7 条（命中 3）、duplicate_root_cause 5 条（命中 2）、generic_advice 4 条（命中 4）、low_salience 3 条（命中 1）。`reviews_eval` 口径 42.16 / 27.96 / 33.62 → 41.62 / 26.78 / 32.59。
- 结论：**未通过，四码默认阈值不可直接沿用**。`generic_advice` 规则丢弃的 4 条全部是命中，必须移除；其余阈值是 2026-12-25 单轮离线拟合的结果，每一条都贴在那一轮命中的最小 salience 上。
- 运行备注：small69 生成被主机内存压力停止一次，按并发 5 断点续跑；续跑时结果目录名过长触发 Windows 路径长度上限（bridge 读取审计报 `FileNotFoundError`），目录改名为 `20261225-p-defaultshadow-small69` 并同步结果文件里的 `audit_path` 后完成。

## 2026-12-26 · 置信度门：缺省改 0 并并入 findingSelection

- 现象：本轮 `reviews_eval` 比 `reviews_all` 少 38 条。`confidence.min=0.5` 过滤 32 条（命中 11、GT 11），genericReview 抑制 7 条（命中 5、GT 6），两项重叠 1 条；`severity.min` 与未覆盖为 0。被置信度门过滤的 32 条全部通过阶段六（`pass=true`；reasonCode：none 15、low_salience 15、duplicate_root_cause 2）。
- 取消置信度门的离线重算（不重跑 judge / 近似口径；口径为排除 genericReview 抑制项）：

| 轮次 | 置信度门 | 生成 | 命中 | P | R | Balanced |
|---|---|---:|---:|---:|---:|---:|
| 本轮 | 0.5 | 408 | 172 | 42.16 | 27.96 | 33.62 |
| 本轮 | 取消 | 439 | 183 | 41.69 | 29.59 | 34.61 |
| 上一轮（12-25 calibrated） | 0.5 | 391 | 169 | 43.22 | 27.66 | 33.73 |
| 上一轮 | 取消 | 422 | 179 | 42.42 | 29.14 | 34.55 |

- 按任务重采样 2000 次：Balanced 变化 +0.93 [0.25, 1.52]（本轮）、+0.78 [0.11, 1.39]（上一轮）；精确率变化 −0.44 [−1.52, 0.58]、−0.83 [−1.88, 0.23]。
- 信号强度（两轮合计，排除 genericReview 抑制项后 861 条、命中 362 条）：
  - confidence 分档命中率：`<0.5` 33.9%（62 条）、`0.5–0.6` 33.2%（232 条）、`0.6–0.7` 43.9%、`0.7–0.8` 46.5%、`≥0.9` 57.1%；阈值提到 0.6 时召回降到 21–22。
  - 预测命中的 AUC：confidence 0.563 / 0.579，Phase 6 salience 0.539 / 0.559。
  - Phase 6 细分字段：verificationDepth deep 42%（848 条）/ light 31%（13 条）；有 counterEvidence 39% / 无 43%；reasonCode 命中率 duplicate_root_cause 28%、style_nit 30%、low_salience 38%、none 45%、generic_advice 70%（10 条）；81% 的意见来自 budgetExhausted 任务。
- 用户决策与实现：
  - `limits.confidence.min` 缺省 0.5 → 0（`DEFAULT_LIMITS`、`config init` 模板、`PiAgent.example.jsonc`）。沿革：ADR-0052 定 0.5，ADR-0114 改 0.3，ADR-0141 改回 0.5。
  - 置信度门并入选择层：`applyFindingSelection` 新增可选入参 `minConfidence`（取 `limits.confidence.min`），`confidence < min` 时丢弃并记 `min_confidence:<confidence>`，位置在事实硬丢与 `dropReasonCodes` 之后、salience 阈值之前；单遍（`review-pass.ts`）与分片聚合（`review-run.ts`）两处调用同步传入。enforce 下被丢弃意见同步移出 `reviews_all`；shadow 下正式输出不变。选择层不生效的路径（repo 扫描、skill-only、`priorityExperiment=none`）仍在呈现层过滤。未新增配置键。
  - 不采纳「阶段六通过后更新 confidence」：到达该门的意见已全部通过阶段六，核验细分字段对命中没有区分度，得出的校准值接近常数。
- 连带影响：enforce 下全部意见被置信度门丢弃时，收尾总结由「未向平台上报任何检视意见」变为「未发现缺陷」（新增 CLI 用例覆盖；原 ADR-0056 用例显式钉 `priorityExperiment:"none"` 继续测呈现层路径）。离线回放 lane 自 25a2e50（产品缺省切到 `phase6-refute-ranked`）起 6 个场景中 5 个失败（Phase 6 请求字节与冻结 trace 不一致），本次在 `scripts/offline-replay/lib/lane.mjs` 固定 `priorityExperiment:"none"` 后恢复 6/6。
- 新口径下的四码阈值复核（两轮均要求零命中、零 GT 损失；不重跑 judge / 近似口径）：
  - 当前默认：本轮 41.23 / 28.25 / 33.53（丢 9 条命中），上一轮 43.92 / 28.85 / 34.82（丢 2 条命中），两轮合计净负。
  - 零损失上限 `{duplicate_root_cause:0.25, low_salience:0.20, style_nit:0.18, generic_advice:0}`：本轮 42.07 / 29.59 / 34.74，上一轮 42.52 / 29.14 / 34.58，相对不筛选 +0.13 / +0.03，只多去掉 4 条 / 1 条非命中；三个阈值都恰好等于观测到的命中最小 salience，没有余量。
  - 允许每轮丢 1 条命中的最优组合平均 Balanced 34.67，与零损失持平。
- 其它缺省值复核（两轮合计，同上口径）：
  - genericReview 默认规则每轮抑制 7 条，其中命中 5 条（本轮）/ 2 条（上一轮）；去掉后 Balanced +0.76 / +0.13。
  - `severity.min` 改为 P2 会使 Balanced 从 34.61 降到 30.80（本轮），不建议改；P3 命中率 39% / 31%，与 P2 的 42% / 44% 接近。
  - `maxPerPr` 维持 null。
- 验证：全量 vitest `156 files / 1772 passed / 1 skipped`，typecheck 与 build 通过，`test:replay` 6/6，根包 12 通过。文档：ADR-0157 修订（2026-12-26），ADR-0052 / ADR-0141 增加后续修订指引，CONTEXT 术语同步。

## 2026-12-26 · 两项缺省值调整：四码阈值置空、genericReview 缺省不抑制

- 用户决策与实现：
  - `findingSelection.minSalienceByReasonCode` 缺省由四码阈值改为 `{}`。选择层缺省现在只做事实硬丢、置信度门（缺省 0）与精确去重；该键仍可显式配置。
  - `limits.genericReview.suppress.rules` 缺省由「可测试性全等级 + 可读性 P3」改为 `[]`。规则形态与判定语义不变；MR 与全仓扫描都受影响，依据只来自 MR。
  - 同步 `DEFAULT_LIMITS`、`config init` 模板、`PiAgent.example.jsonc`；ADR-0157 修订补充、ADR-0140 修订、CONTEXT。
- 测试调整：原依赖缺省抑制规则的四个用例（`generic-review-policy`、`coverage-repair`、`repo-spike/run`、`review-run` 审计键序）改为显式配置规则，继续测抑制机制；新增「缺省不抑制」与「配置规则后 `genericReview` 审计键的位置」两条断言。规则为空时审计不出现 `genericReview` 键，与此前显式配置 `rules: []` 的行为一致。
- 验证：全量 vitest `156 files / 1774 passed / 1 skipped`，typecheck 与 build 通过，`test:replay` 6/6，根包 12 通过。
- 提交：置信度门并入选择层为 `6dfd209`；本段对应其后一个提交。

## 2026-12-26 · AACR balanced 档补测与选择层离线校准

- 运行：AACR balanced 档 108（main 39 + small69 69），当前默认参数（阶段六 + 选择层 enforce，阈值为空，`confidence.min=0`，不抑制 genericReview），review-pi `a834425`，生成与判分并发 5，judge `deepseek-v4-pro` 单轮。模板 `bench/reviewAgent-bench/configs/aacr-default-balanced-dsv41.jsonc`。结果目录 `work/aacr/results/iterF91-108/reviewpi/20261226-tier-b-{main,small69}`（未归档到 results）。
  - 官方：P 37.60 / R 30.18 / Balanced 33.48，findings 500，命中 188，GT 204/676，token 91.65M，平均 247.4s；main 35.60 / 29.90 / 32.50（267 条），small69 39.91 / 30.45 / 34.59（233 条）。
  - 对比基线（2026-12-19，未启用阶段六）38.3 / 34.2 / 36.1：Balanced −2.6，召回 −4.0；与 2026-12-25 的 35.4 / 29.1 / 32.0 方向一致。
  - 与同日 precision 档（42.15 / 30.47 / 35.37，446 条，命中 188）相比：balanced 多 54 条意见，命中数相同，精确率低 4.6，Balanced 低 1.9，token 多 26%。
  - 阶段六审计：verdicts 579，pass 515 / fail 64（11.1%）；fail 原因 wrong_claim 27、out_of_hunk 14、impossible_failure_path 12、not_introduced 10、evidence_insufficient 1；12-25 轮为 610 / 541 / 69（11.3%）。基线中原阶段六的 VERIFICATION_FAILED 只有 2 条（precision 档 4 条）。
- 选择层离线校准（`research/20261226-aacr-b-selection-calibration.{md,py,json}`；不重跑 judge 的离线重算，两轮联合穷举 218 万组）：
  - 两轮都不丢命中的最优为 `style_nit < 0.2`，每轮只多去掉 1 条非命中，平均 Balanced +0.03。
  - 每轮最多丢 1 条命中的最优为 `none < 0.42` + `style_nit < 0.2`，平均 +0.18，且一轮上升、另一轮下降；不限损失的最优平均 +0.20。
  - 全局 `minSalience` 最多 +0.03；`dropReasonCodes` 最多 +0.11；`maxPerPr` 任何取值都降低分数（N=20：32.93 / 31.96）；`confidence.min` 任何大于 0 的取值都降低分数（0.5：31.78 / 30.47）。
  - 原因：命中分布在整个 salience 区间，`low_salience` 与 `duplicate_root_cause` 的命中最小 salience 为 0.15，没有可安全丢弃的区间。
- 结论：balanced 档在阶段六之后，选择层的最优配置就是当前默认值；相对基线的下降来自阶段六的驳回（选择层之前）。被驳回的候选没有判分标签，无法离线评估，需通过「关闭阶段六的 balanced 档对照」或调整阶段六对 balanced 档的规则来处理。
- 进行中：recall 档（同配置，`reviewPriority.mr=recall`，模板 `aacr-default-recall-dsv41.jsonc`）；计划中：balanced 档关闭阶段六的对照（模板 `aacr-balanced-no-phase6-dsv41.jsonc`）。

## 2026-12-26 · AACR recall 档补测与三档默认参数对比

- recall 档运行：108（main 39 + small69 69），产品默认筛选参数，`reviewPriority.mr=recall`，review-pi `a834425`，生成与判分并发 5，judge `deepseek-v4-pro` 单轮。模板 `bench/reviewAgent-bench/configs/aacr-default-recall-dsv41.jsonc`。
  - 官方：P 34.46 / R 39.94 / Balanced 37.00，findings 708，命中 244，GT 270/676，token 76.94M，平均 240.2s；main 31.50 / 39.00 / 34.85（381 条），small69 37.92 / 40.90 / 39.35（327 条）。
  - 对比基线（2026-12-19）33.5 / 37.6 / 35.4：P +0.96、R +2.34、Balanced +1.60；单轮结果。CRB recall 档在 2026-12-23 为回退（core F2 49.0→46.5），recall 档证据尚不充分。
  - 阶段六审计：verdicts 742，pass 709 / fail 33（4.4%）；fail 原因 impossible_failure_path 17、wrong_claim 14、out_of_hunk 1、evidence_insufficient 1；recall 档不对 `not_introduced` 作硬性驳回。
- 三档默认参数对比（12-26 同日）：recall 37.00 > precision 35.37 > balanced 33.48；基线排序为 balanced 36.1 > recall 35.4 > precision 33.0。
  - balanced 与 precision 命中数相同（188），多 54 条意见、token 多 26%；被阶段六驳回比例 precision 8.6%、balanced 11.1%、recall 4.4%。
  - 默认参数下 `reviews_all` 与 `reviews_eval` 的意见集合逐任务一致（两档共 215 个任务）。
- 归档：`bench/reviewAgent-bench/results/2026-12-26-aacr-tier-default/`（report + summary + balanced / recall 各两份 metrics），bench README 已登记。
- 待补充：balanced 档关闭阶段六的对照（模板 `aacr-balanced-no-phase6-dsv41.jsonc`，已在 recall 档之后启动）。

## 2026-12-26 · balanced 档关闭阶段六的对照：回退来自阶段六

- 运行：balanced 档 108，`reviewPriority.mr=balanced` + `priorityExperiment=none`（关闭阶段六与选择层），其余设置与同日默认参数轮相同；review-pi `a834425`，judge `deepseek-v4-pro` 单轮。模板 `bench/reviewAgent-bench/configs/aacr-balanced-no-phase6-dsv41.jsonc`。因模型网关间歇性返回 429（上游 RPM 限流，要求等待 60 秒），该配置将 `maxRetryAfterMs` 放宽到 120000、`reviewTurnAttempts` 到 6，仅影响重试。
- 官方：P 39.93 / R 34.47 / Balanced 37.00，findings 541，命中 216，GT 233/676，token 72.27M，平均 194.1s；main 39.01 / 34.90 / 36.84（282 条），small69 40.93 / 34.03 / 37.16（259 条）。原阶段六驳回 0 条（主会话内），另有 1 条 OUT_OF_SCOPE。
- 对比：
  - 与 2026-12-19 基线（旧分支，未启用阶段六）38.3 / 34.2 / 36.1 相当（Balanced +0.9，单轮波动范围内）——当前分支的其他改动没有拉低 balanced 档。
  - 与同日同分支启用阶段六的默认参数轮 37.60 / 30.18 / 33.48 相比：少 41 条意见、少 28 条命中、少覆盖 29 条 GT，Balanced −3.52、召回 −4.29，token 少 21%（72.27M 对 91.65M）。
- 结论：balanced 档相对基线的回退来自阶段六，而不是选择层或分支上的其他改动。
- 归档：metrics 并入 `bench/reviewAgent-bench/results/2026-12-26-aacr-tier-default/`（`metrics-balanced-nophase6-{main,small69}-deepseek-v4-pro.json`），报告第 5、6 节与 bench README 已更新。
- 三档建议（待用户决策）：precision 默认启用阶段六；balanced 默认不启用；recall 证据不一致（AACR 单轮 +1.6，CRB 12-23 回退），暂不足以支持默认启用。实现上需要让阶段六的默认启用按档位区分，或由 balanced / recall 用户显式配置 `priorityExperiment=none`。

## 2026-12-26 · 阶段六缺省改为只对 precision 档启用

- 用户决策与实现：`limits.priorityExperiment` 缺省由 `phase6-refute-ranked` 改为新增取值 `phase6-refute-ranked-precision`，阶段六独立核验与选择层只在 `reviewPriority.mr=precision` 时生效；`phase6-refute` / `phase6-refute-ranked` 含义不变（三档都生效），balanced / recall 需要阶段六时显式配置。`config-limits.ts` 新增 `phase6RefuteAppliesTo` / `findingSelectionAppliesTo`，`agent-review-loop.ts`、`review-pass.ts`、`review-run.ts` 统一通过它们判断。`config init` 模板与 `PiAgent.example.jsonc` 同步。
- 测试：新增档位生效单测（三档 × 各取值、非法取值报错）与 run 级用例（缺省下 precision 档走独立核验与选择层，balanced / recall 档不走；显式 `phase6-refute-ranked` 时 balanced 档仍走）。
- 验证：全量 vitest `156 files / 1778 passed / 1 skipped`，typecheck 与 build 通过，`test:replay` 6/6，根包 12 通过。
- 文档：ADR-0157 修订（2026-12-26，阶段六缺省只对 precision 档启用）、CONTEXT 术语同步；bench 模板与 README 注明 balanced / recall 两轮是「阶段六显式开启」的结果。
- 未决：recall 档暂不默认启用阶段六，需补一轮 AACR 或 CRB 的 recall 档结果后再决定。

## 2026-12-26 · AACR recall 档第二轮：两轮均为正向，与 CRB 结论相反

- 运行：recall 档 108，配置与第一轮相同（阶段六显式开启，模板 `aacr-default-recall-dsv41.jsonc`），生成并发 2，judge `deepseek-v4-pro` 单轮；实际配置放宽重试（`maxRetryAfterMs` 120000、`reviewTurnAttempts` 6，仅影响限流时的重试）。review-pi `27c7216`。
- 官方：P 34.54 / R 38.17 / Balanced 36.26，findings 689，命中 238，GT 258/676，token 83.29M，平均 247.2s；main 33.33 / 39.00 / 35.95（363 条），small69 35.89 / 37.31 / 36.59（326 条）。
- 对比：

| recall 档 | P | R | Balanced | 意见数 | 命中 | GT | token |
|---|---:|---:|---:|---:|---:|---:|---:|
| 基线（12-19） | 33.5 | 37.6 | 35.4 | 693 | 232 | 254 | 63.50M |
| 第一轮 | 34.46 | 39.94 | 37.00 | 708 | 244 | 270 | 76.94M |
| 第二轮 | 34.54 | 38.17 | 36.26 | 689 | 238 | 258 | 83.29M |

- 两轮相对基线均为正向：Balanced +1.60 / +0.86，精确率 +0.96 / +1.04，召回 +2.34 / +0.57；token +21% / +31%。阶段六驳回 4.4% / 4.8%。
- 结论：AACR 上 recall 档启用阶段六两轮都提升，但幅度小于 precision 档，且第二轮明显小于第一轮；CRB recall 档（2026-12-23）为回退。两个评测集结论相反，是否默认启用仍未决定；建议在当前代码上复跑一轮 CRB recall 档作为依据。
- 归档：metrics 并入 `bench/reviewAgent-bench/results/2026-12-26-aacr-tier-default/`，报告与 bench README 已更新。

## 2026-12-27 · CRB recall 档复核轮：12-23 的回退未复现

- 运行：CRB 50 PR / 173 golden，`reviewPriority.mr=recall` + `priorityExperiment=phase6-refute-ranked` + 选择层 enforce（空阈值），review-pi `27c7216`，生成 `tencent/deepseek-v4.1-flash`（并发 4），单判官 `deepseek-v4-pro`。模板 `bench/reviewAgent-bench/configs/crb-default-recall-dsv41.jsonc`；实际配置放宽重试（仅影响限流时的重试）。CRB 数据包在仓内 `work/` 下解包会超出 Windows 路径长度上限（WinError 206），本轮通过 `CRB_DATA_ROOT` 沿用外部评测目录已解包的同一数据包。报告步骤需 `PYTHONUTF8=1`（官方 `score_profiles.py` 读 golden 未指定编码，Windows 默认 GBK 会报错）。
- 官方：strict 22.5 / 69.8 / F1 34.0 / F2 49.1；core 24.3 / 67.7 / 35.7 / 49.9（TP 107 / FP 334 / FN 51）；all 25.6 / 66.5 / 37.0 / 50.4。findings 514，token 53.15M，平均 267.5s。
- 对比：

| CRB recall（core） | P | R | F1 | F2 | TP / FP / FN |
|---|---:|---:|---:|---:|---|
| 基线（12-19，未启用阶段六） | 22.9 | 68.4 | 34.3 | 49.0 | 108 / 363 / 50 |
| 启用阶段六（12-23） | 22.6 | 63.3 | 33.3 | 46.5 | 100 / 343 / 58 |
| 启用阶段六（12-27 复核轮） | 24.3 | 67.7 | 35.7 | 49.9 | 107 / 334 / 51 |

- 阶段六审计：裁决 537，pass 521 / fail 16（3.0%；12-23 为 24 / 4.6%）；fail 原因 impossible_failure_path 6、wrong_claim 5、out_of_hunk 3、evidence_insufficient 2。
- 结论：CRB recall 档上阶段六的回退没有复现；两次启用阶段六的运行相差 3.4 个 core F2 点、7 条 TP，说明该档在 CRB 上的单轮结果波动较大。recall 档的全部证据：AACR 两轮均高于基线（Balanced +1.6、+0.9），CRB 一轮低于基线（−2.5）、一轮高于基线（+0.9）；token 多 10% 到 31%。
- 归档：`bench/reviewAgent-bench/results/2026-12-27-crb-r-phase6-refute-r2/`（report + summary + evaluations 副本），bench README 已登记。

## 2026-12-27 · AACR v2.1 全量 · precision 档

- 数据：加入 AACR-Bench v2.1（上游提交 `93c953c`，148 PR / 863 条参考意见，v2 经人工复核去掉 81 条参考意见、3 个 PR）；原始文件、转换后的 `aacr_bench_v2_1.jsonl`、`UPSTREAM.md`、`deps.lock` 已更新。核对上游到 v2.1 提交的改动：`judge.py` / `evaluate.py` / `config.py` / 转换脚本有改动，但不涉及评分逻辑（判官只做了事件循环隔离、完整保存理由；评测新增流式逐样本判分与缓存），因此 judge 代码未更新。
- 运行：precision 档 + 产品默认筛选参数，review-pi `27c7216`，生成 `tencent/deepseek-v4.1-flash`（并发 4 后改 2），judge `deepseek-v4-pro` 单轮。模板 `bench/reviewAgent-bench/configs/aacr-v21-default-precision-dsv41.jsonc`。运行两次被系统因内存不足停止（并发 4 与 2 各一次），用户确认后续跑；最后 11 个 PR 的仓库补拉取经本地代理完成。
- 结果：138 ok / 1 skipped / 9 failed（7 个提交上游已不存在，2 个 ClickHouse 下载失败）。官方汇总（未运行按 0 输出计）P 36.10 / R 24.60 / Balanced 29.30；可运行的 139 个 PR 离线重算 36.07 / 26.34 / 30.45；其中与旧 108 重合的 106 个为 38.41 / 28.23 / 32.54，新增的 33 个为 28.10 / 20.00 / 23.37。token 103.72M。
- 不完整情况：没有 PR 因时间预算被中止（最长 882 秒），47 个 PR 被分片，6 个用完工具调用额度，2 个输出达到长度上限。
- **运行间波动**：把 12-26 那轮 precision 档的生成结果按 v2.1 参考意见重新判分（只重新判分），同样的 106 个 PR 上为 39.73 / 31.29 / 35.01，本轮为 38.41 / 28.23 / 32.54，两轮配置等效却相差 2.5 个 Balanced 点、17 条命中。此前按 v2 上三次运行估计的「约 1 个点以内」波动偏小；单轮之间 1–2 个点的差异不足以支撑结论。
- 归档：`bench/reviewAgent-bench/results/2026-12-27-aacr-v21-full-precision/`，bench README 已登记。

## 2026-12-27 · AACR 缺省评测集切换

- 用户决策：后续 AACR 评测默认使用 v2.1 可运行子集（139 PR / 805 条参考意见），文件 `bench/reviewAgent-bench/vendor/aacr-bench/evaluation/data/aacr_bench_v2_1_runnable.jsonl`，脚本缺省值与文档已同步。细节与口径提醒见 RQ-09 2026-12-27 讨论。

## 2026-12-28 · 最近一轮 review-pi 的离线参数分析与两轮合并估算

- 问题：现有参数里有没有能提升成绩的（只做离线计算）。数据：2026-12-27 AACR v2.1 可运行集 precision 档（139 PR / 805 条参考意见，535 条意见，基线 P 36.07 / R 26.34 / Balanced 30.45）。报告 `research/20261228-aacr-v21-param-sweep.md`，脚本与网格同名。
- 单个参数（不重跑 judge 的离线重算）：
  - 降低成绩：`severity.min=P2`（−3.22）、`confidence.min=0.5`（−0.34）与 0.6（−3.88）、`minSalience≥0.25`（−0.51 到 −3.33）、任何 `dropReasonCodes` 取值（−0.14 到 −1.02）、任何 `maxPerPr` 上限（N=20 为 −0.08，N=5 为 −3.5 到 −3.9）。
  - 基本不变：`minSalience=0.20`（+0.07，去掉 3 条非命中）；丢弃单个类别或规则最好 +0.16；按原因码的 salience 阈值在全量上零命中损失的最优为 `{none: 0.4, duplicate_root_cause: 0.2, style_nit: 0.2, generic_advice: 0.3}`，+0.19，去掉 8 条非命中。
- 稳健性：`minSalience=0.20` 按 PR 重采样后 Balanced 平均 +0.04（95% 区间 0.00 到 +0.07）；按原因码的阈值用一半 PR 选、另一半评估，50 次里测试集平均 +0.00，且每次选出的最优都是「不丢任何意见」，全量上的 +0.19 属于过拟合。理想上限（去掉全部未命中）为 41.69。
- 结论：现有过滤参数都无法明显提升成绩；当前召回远低于精确率，任何明显提高精确率的过滤都会因丢失命中而降低 Balanced。
- 两轮合并的离线估算（12-26 与 12-27 两轮 precision 档，同一批 103 个有意见的 PR，612 条参考意见，均按 v2.1 判分）：单独运行为 35.44 与 32.93；按「同一文件同一行」合并后 P 38.95 / R 37.25 / Balanced 38.09（召回 +5.6，精确率基本不变，Balanced 比较好的一轮高 2.7）；只保留两轮都报出的行为 P 48.41 / R 21.90 / Balanced 30.15。两轮覆盖的参考意见分别 194 与 175 条，重合 141 条。
- 局限：合并结果是离线近似（沿用各轮判分标签，未对合并集合重新判分；按文件加行合并），且只有两轮数据；产品里实现需要把检视跑两遍，token 翻倍。

## 2026-12-28 · 只在一轮命中的参考意见：另一轮为什么没命中

- 范围：12-26（A）与 12-27（B）两轮 precision 档在 106 个共同 PR 上的参考意见覆盖（统一按 v2.1 判分）：两轮都覆盖 141 条，只在 A 轮 53 条，只在 B 轮 34 条，都没覆盖 392 条。报告 `research/20261228-aacr-v21-single-run-gt-analysis.md`，脚本与逐条数据同名。
- 对 87 条单轮覆盖的参考意见，查看另一轮在同一位置的做法（依据审计文件与判官理由）：

| 另一轮的情况 | A 独有 | B 独有 | 合计 |
|---|---:|---:|---:|
| 同一位置的候选被阶段六驳回 | 8 | 4 | 12（14%） |
| 同一位置附近报了别的意见 | 11 | 10 | 21（24%） |
| 同一文件有意见但不在该位置 | 18 | 10 | 28（32%） |
| 该文件没有任何意见，代码块未被检视 | 16 | 10 | 26（30%） |

- 细节：被驳回的原因 impossible_failure_path 9 条、wrong_claim 3 条（如 react ReactFiberHooks.js:3264、kestra TaskRunner.java:139）。「文件无意见」的 26 条中，覆盖账本原因为 no-signal 21 条、budget 5 条，分片截断 0 条；其中 21 条那一轮没有用工具查看过该文件；这些 PR 的变更文件数中位数为 13（对照 5），21 条所在 PR 被分片。单轮覆盖的参考意见里没有位于测试文件的。
- 判官波动：两轮意见标题没有完全相同的；标题相似度≥0.6、同文件、行号相差≤6 的 86 对里，两轮结论不一致 3 对（3.5%）。两轮覆盖面的差异主要来自检视结果本身不同。
- 结论：阶段六会驳回一部分真正的命中（14%）；较大的 PR 中有些文件完全没有被查看（30%），这一类最有可能通过改进检视流程解决；其余 56% 是模型发现问题能力的波动。

## 2026-12-28 · 阶段六驳回的候选价值：交给判官标注

- 方法：从核验请求（审计 `requests` 与统一会话文件里的 VerificationPack）取出被阶段六驳回的候选及其描述，单独写成结果文件，用 AACR 官方判分（deepseek-v4-pro 单轮，v2.1 参考意见）标注。脚本 `research/extract_refuted_candidates.py`；结果在 `bench/reviewAgent-bench/work/aacr/results/v2_1/refuted-judge/`（不入库）。
- 12-27 轮（139 PR）：驳回 85 条（占 635 条裁决的 13.4%），分布在 46 个 PR；判官判定命中 25 条（29%）。同一批 46 个 PR 上保留下来的意见 229 条，命中 66 条（29%）。按原因码：wrong_claim 28 条中 7 条命中、out_of_hunk 20 条中 6 条、impossible_failure_path 19 条中 7 条、not_introduced 12 条中 3 条、evidence_insufficient 6 条中 2 条。驳回的候选覆盖 28 条参考意见，其中 22 条保留意见没有覆盖。
- 12-26 轮（108 PR）：驳回 43 条（8.6%），分布在 25 个 PR；判官判定命中 15 条（35%）。同一批 PR 上保留意见 148 条，命中 46 条（31%）。按原因码：impossible_failure_path 14 条中 6 条、wrong_claim 12 条中 5 条、not_introduced 12 条中 3 条、out_of_hunk 3 条中 0 条、evidence_insufficient 2 条中 1 条。驳回的候选覆盖 16 条参考意见，其中 12 条保留意见没有覆盖。
- 结论：在该评测上，阶段六的驳回没有区分度——被驳回的候选与保留意见同样是命中或不是命中；硬性丢弃只损失召回（两轮分别为 22 条和 12 条参考意见），没有提高精确率。需要说明的是，判官按文件做语义匹配，对「位置正确但后果写错」的意见也会判为命中。后续分析见 RQ-11。
- 本次讨论产生的待办：RQ-10（保证每个代码块被检视）、RQ-11（阶段六驳回的价值与处理方式）、RQ-12（合并多轮检视结果）、RQ-13（评测重复次数）。

## 2026-12-28 · 默认评测集上的最新版 OCR 对照

- 运行：open-code-review v1.14.13（`--max-tools 30`，pipeline 并发 2），模型与网关同 review-pi（`tencent/deepseek-v4.1-flash`；OCR v1.14 默认按 Anthropic 协议调用，需设 `OCR_USE_ANTHROPIC=false`；Windows 下需给 pipeline 传 `--ocr-command` 的完整路径）。139 个 PR 全部成功，平均每个 219 秒，token 189.79M（OCR 自身统计）。
- 结果（默认评测集 139 PR / 805 条参考意见，判官 deepseek-v4-pro 单轮，离线重算）：OCR P 32.73 / R 33.29 / Balanced 33.01（721 条意见，命中 236，覆盖 268 条参考意见）；review-pi（12-27 轮）36.07 / 26.34 / 30.45（535 条，193，212）。OCR 召回高 6.9 个点、Balanced 高 2.6 个点；review-pi 精确率高 3.3 个点。两者覆盖的参考意见重合 155 条，合并后 325 条。
- 分范围：与旧 108 重合的 106 个 PR 上，OCR 33.61 对 review-pi 32.54（review-pi 的 12-26 轮在同一批 PR 上为 35.01，高于 OCR）；新增的 33 个较大 PR 上，OCR 31.14 对 review-pi 23.37。差距主要来自较大的 PR，与「较大的 PR 中部分文件未被检视」的分析一致（见 RQ-10）。
- 归档：`bench/reviewAgent-bench/results/2026-12-28-aacr-v21-ocr/`，bench README 已登记。

## 2026-12-31 · 收口：选择层已进入产品默认

- ADR-0157 的选择层已成为 MR 主路径产品默认：`priorityExperiment="precision-neutral-scope"`、`findingSelection.enforce`（含置信度门、精确 findingMergeKey 去重、逐条审计）；规则阈值经多轮校准后保持 `dropReasonCodes=[]`、`minSalienceByReasonCode={}`、`maxPerPr=null`。
- 2026-12-28 离线参数扫描结论：现有过滤参数均无法明显提升 Balanced（稳健收益至多 +0.04），继续加阈值属于过拟合；高可信分层与生产灰度已拆到 RQ-25，per-PR 预算/跨 shard 去重结论归 RQ-04。
- 结论：RQ-01 的“可复跑选择器实验报告 + 是否进入产品实现”验收已满足，标 DONE；后续不再在 RQ-01 下继续调参。

