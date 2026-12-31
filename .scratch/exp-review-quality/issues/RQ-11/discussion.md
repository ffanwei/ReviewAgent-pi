# RQ-11 讨论

## 2026-12-28 · 初始立项（来自两轮检视差异分析与离线参数分析）

- 来源：2026-12-28 把阶段六驳回的候选单独交给判官标注；以及「只在一轮命中的参考意见」归因中 14% 属于候选被阶段六驳回。
- 证据（AACR v2.1 参考意见，判官 deepseek-v4-pro 单轮）：12-27 轮驳回 85 条（占裁决 13.4%），其中 25 条（29%）被判定为命中，同一批 PR 上保留下来的意见命中率也是 29%；12-26 轮驳回 43 条（8.6%），其中 15 条（35%）被判为命中，保留意见为 31%。若保留这些候选，12-27 轮可多覆盖 22 条参考意见，12-26 轮可多覆盖 12 条。按原因码：失败路径不成立 19 条中 7 条命中（37%），结论与代码不符 28 条中 7 条（25%）。
- 解读：在这个评测上，阶段六的驳回没有区分度——被驳回的候选与保留下来的意见同样可能是命中。逐条查看还发现，被驳回的候选多数是「位置正确、后果写错」，核验模型判错的是少数。
- 待分析：关闭阶段六硬性丢弃后的精确率与召回变化；「后果不成立时保留并降级」；只对事实核验、按档位区分（balanced 档以事实加后果交由作者确认为设计目的）；对「失败路径不成立」的驳回再复核；让生成侧更保守地描述后果。
- 验证：每个方案至少跑三轮（同一配置两轮可相差 2.5 个 Balanced 点），同时关注用户会读到的描述是否仍然准确。
- 验收：各方案的召回、精确率、Balanced 与 token 对照报告，以及对后果错误的意见如何处理的说明。

- 待办：见 ticket.md。

## 2026-12-31 · 补漏验证器配工具 experiment（target12）

- 假设：补漏候选拒绝率 87.4%，因为补漏验证器只读 hunk、不能查上下文且要求“不需要未给出的上下文就能成立”；给验证器配工具后应能提高接受率、兜底主检视漏报。
- 实现：补漏验证器支持 Agent + 工具（get_file/search_code/get_symbol/find_references），工具预算 8 次/单元，耗尽通过 steer 提示收口；审计补 usage/toolCalls；配置开关 `limits.coverage.repair.verifyWithTools` 默认 **false**。
- target12 r3（网关 tencent/deepseek-v4.1-flash，thinking off，judge deepseek-v4-pro 单轮，0 error）：
  - 补漏候选 121，验证接受 13（10.7%），baseline 三轮均值 12.6%；failedRequests 1；toolCalls 611。
  - 验证器 usage：input 660k + output 55k + cacheRead 2.28M ≈ 2.99M；总 token 23.08M vs baseline 三轮均 19.95M（+15.7%）。
  - judge：P35.3/R31.4/B33.2（findings 116，命中 41，覆盖 GT 44/140）；baseline 三轮均 P31.5/R32.4/B32.0（131/41.3/45.3）。
  - 首轮 8 并发 judge 遇 Connection error（84/84 失败），4 并发重试仍 64 error，再次重试 0 error 后得到上述结果。
- 结论：配工具未提高接受率，成本明显上升；judge 单轮 P +2.2/R −1.0/B +1.2 落在波动内，不能归因。默认关闭 `verifyWithTools`。
- 后续：RQ-11 需要分析验证器判定标准/稳定性（阶段六 + 补漏验证器），以及 needs-context unresolved 的闭环；本实验仅完成工具假设证伪。

## 2026-12-31 · 验证器离线分析（full139 三轮 + target12）

- 数据：2026-12-30 官方 flash full139 三轮 + RQ-10 target12 三轮/工具验证器 r3；纯离线，不调用模型/judge；产物 `research/20261231-rq11-verifier-offline-analysis.{py,md,json}`。
- 阶段六（主检视）验证器：
  - 2893 verdicts：pass 2623 / fail 270（9.3%）；reasonCode：wrong_claim 107、not_introduced 69、impossible_failure_path 51、out_of_hunk 36、evidence_insufficient 7。
  - GT 位置重叠代理：pass 988/2623（37.7%）vs fail 104/270（38.5%），几乎相同 → 驳回缺乏区分度（位置代理，非判官命中）。
  - 跨轮同候选（同 iid+file、标题 bigram≥0.5）匹配 203 对，判定翻转 13 对（6.4%），例：elasticsearch TestSnapshotCases r1 fail(out_of_hunk) vs r3 pass；hyperswitch checkout r1 pass vs r2 fail(not_introduced)。
  - budgetExhausted 268/414 tasks、contextTruncated 67/414（均为 RQ-23 前配置）。
- 补漏验证器：
  - full139 三轮补漏候选 633，采纳 113（17.9%），rv rejected 520（82.1%），failed 0；远高于阶段六驳回率（9.3%）。target12 base 三轮接受率 11.8%/13.1%/12.9%（均 12.6%）。
  - 工具开关 r3 接受率 13/121（10.7%），toolCalls 611，验证器 usage≈2.99M，总 token 23.08M（+15.7%），未提高接受率。
  - 限制：补漏验证器逐候选 verdict 理由未持久化，只能看 aggregate；GT 为位置代理。
- 发现：阶段六驳回与通过候选 GT 位置重叠率相同（驳回无区分度），且存在跨轮翻转；补漏验证器拒绝率过高（82%），工具不是瓶颈。下一步：固定/校准 reasonCode 判定标准、对翻转候选复核/多轮策略、统一阶段六与补漏验证器口径，评估驳回候选降权保留/shadow。

## 2026-12-31 · 阶段六驳回候选判官补标（full139 三轮，deepseek-v4-pro）

- 方法：从 full139 官方 flash 三轮 audit 提取 `verification.verdicts[pass=false]` 候选（原 VerificationPack 文本），写成 AACR result 目录并用 deepseek-v4-pro 单轮 judge；映射 270/270 对齐。产物 `research/20261231-rq11-refuted-judge-analysis.{py,md,json}`。
- 总结果：270 条驳回候选，命中 GT 85 条，**精确率 31.5%**（r1 27/89=30.3%、r2 30/98=30.6%、r3 28/83=33.7%）；保留候选官方 unfiltered 精确率 30.3%/31.6%/32.1%，基本一致。
- 按 reasonCode：`wrong_claim` 35/107=32.7%、`not_introduced` 18/69=26.1%、`impossible_failure_path` 22/51=43.1%、`out_of_hunk` 8/36=22.2%、`evidence_insufficient` 2/7=28.6%。
- 按 severity：P0 1/2=50.0%、P1 13/27=48.1%、P2 46/146=31.5%、P3 25/95=26.3%。
- 结论：阶段六驳回在当前口径无区分度，硬丢会损失约三分之一命中候选；`out_of_hunk` 命中率最低但仍有 8 条命中，`impossible_failure_path` 最高（43.1%）；P1 驳回命中率高于 P2/P3。建议不按 severity 直接丢弃，`out_of_hunk` 可保留硬丢，其余 reasonCode 降权保留/shadow/二次复核。
- 限制：单轮 judge 补标、非端到端重跑 P/R/B，reasonCode 来自阶段六模型。

## 2026-12-31 · rejectPolicy=shadow full139 网关三轮验证

- 实现：新增 `limits.verification.rejectPolicy`（`shadow` 默认 / `enforce`）；`shadow` 下阶段六仍运行并记录 verdicts/reasonCode，但 `pass=false` 不硬丢，gate/selection 不再 `pass_false` 丢弃；`enforce` 保持原行为。配置 `work/configs/aacr-v21-gateway-v41-rq11-shadow.jsonc`（基于 gateway full139 配置，显式 shadow）。
- 执行：full139 网关 `tencent/deepseek-v4.1-flash` 连续 3 轮，10 并发，未触发 rate-limit；judge `deepseek-v4-pro` 0 error。
- 结果（每轮 / 均值）：
  - r1 P30.9/R39.6/B34.7，findings 916/hits 283/covered 319，token 88.09M，time 28,242s
  - r2 P32.1/R40.9/B36.0，findings 919/hits 295/covered 329，token 97.33M，time 29,394s
  - r3 P31.4/R38.9/B34.7，findings 896/hits 281/covered 313，token 89.17M，time 28,346s
  - 均值 P31.5/R39.8/B35.1，findings 910.3/hits 286.3/covered 320.3，token 91.53M，time 28,661s
  - 基线 gateway full139 三轮：P32.9/R38.1/B35.3，findings 836/hits 274.7/covered 307，token 85.69M，time 24,876s
  - 相对基线：P −1.4pp、R +1.7pp、B −0.2pp、findings +8.9%、hits +4.2%、covered +4.3%、token +6.8%、time +15.2%。
- 机制验证：shadow 审计 VERIFICATION_FAILED 0，仍拒 OUT_OF_SCOPE/SCHEMA_INVALID；pass=false 候选确实保留。r2 有单任务 FreeCAD@eb761fd SCHEMA_INVALID 104 的离群（其余轮 0），是结果噪声之一。
- 结论：shadow 机械生效，但 full139 三轮端到端未提升 B（−0.2pp），精度下降、召回上升、成本增加 6.8%；与离线“补标驳回候选精确率≈保留”预期不一致（实际命中增益低于预测），并叠加 RQ-10/RQ-23 代码变更。当前证据不足以把 shadow 作为默认改进；是否保留默认 shadow 或回退 enforce 需用户决策。
- 代码状态：rejectPolicy 实现已改，未提交。

## 2026-12-31 · rejectPolicy=enforce full139 对照（同代码 1 轮）

- 配置：`work/configs/aacr-v21-gateway-v41-rq11-enforce.jsonc`（与 shadow 轮仅 rejectPolicy 不同：enforce），full139 网关 `tencent/deepseek-v4.1-flash` 1 轮，10 并发无限流，judge deepseek-v4-pro 0 error。
- 结果：P30.8/R35.5/B33.0，findings 854 / hits 263 / covered 286，token 90.69M，time 28,903s；audit verification candidates 931 / pass 835 / fail 96，补漏候选 331 / 采纳 53。
- 对比同代码 shadow 三轮均值：P31.5/R39.8/B35.1（910.3/286.3/320.3，91.53M/28,661s）→ shadow 相对 enforce 单轮 B +2.1pp、R +4.3pp、P +0.7pp、token +0.9%；但 enforce 单轮落在原 gateway 三轮基线 B35.1/36.6/34.1（均35.3）之下（B33.0），单轮 × 当前代码改动（RQ-10/RQ-23）叠加噪声大，不能严格归因。
- 结论：在本次同代码样本中 shadow 优于 enforce（尤其召回），但 enforce 单轮偏低且存在轮次/代码混杂；需多轮 enforce 才能给出统计结论。当前默认 rejectPolicy 暂保持 shadow（待用户决策/多轮确认）。
