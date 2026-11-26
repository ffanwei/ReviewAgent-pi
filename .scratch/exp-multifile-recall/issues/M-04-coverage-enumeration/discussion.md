# M-04 讨论归档

## 2026-11-23 · 立项

- 背景：多文件下 recall 低，但 `notReached` 没有单调上升；说明“看过了没报”是独立问题。
- 结论：M-04 做逐文件/逐组的显式回执与覆盖驱动枚举；不采用 F-06 式固定镜头清单。
- 边界：候选仍过候选门与 Evidence Gate；`no-issue` 必须有结构化依据，不能变成“编已阅”。
- 依赖：M-02 的分组、M-03 的逐组路径；先离线验证回执覆盖，再开模型 A/B。
- 风险：回执请求增加 token；补看接近全量重扫；`no-issue` 被滥用。

## 2026-11-24 · Stage 1 原型（复用 per-group repair）

- 结论：Stage 1 不新造回执协议，先复用现有 `coverage.repair`；
- 与 v3 单遍 repair 的差别：M-03 分组后每个 pass 各自有补漏预算，缺口不再被一个大 MR 的 8 请求上限集中消耗；
- 回执形态：repair 的 one-shot prompt 已要求每个 hunk 二选一（candidate / no-issue + reason），候选仍过候选门与 Evidence Gate；
- 边界：这不是最终的“主检视上下文内逐 hunk 回执”，只是 Stage 1 机制验证；若有效，Stage 2 再把 checklist 放进组上下文；
- 成本护栏：`maxRequests=8` / `maxHunksPerRequest=6` / `maxChars=24k` 不变；分组后请求数会随组数增加，需要量 token/墙钟。
- 下一步：10 条 smoke 的 candidate/no-issue 回执覆盖与 recall；不按 GT 类别调 prompt。

## 2026-11-24 · Stage 1 结果

- 回执覆盖：candidate 24.4% + no-issue 58.2% = 82.7%；旧 9.9%。
- not-reached：90.1% → 17.3%。
- repair：143 请求 / 0.684M 非缓存 token（占 18.6%）；8 条 CR findings，仅 1 条命中 GT（12.5%）；rejected 29。
- 近似 group-only（去掉 CR）：P 28.6 / R 36.0 / B 31.9，略高于 group+repair 的 B 31.6。
- 结论：repair 的边际 GT 价值接近零；主要产出是 no-issue 账本。Stage 2 先 group-only；repair 只在覆盖账本需要时再开。
- precision 是主要风险（27.7% vs 48.7%）；单独做 confidence/证据门实验，不混进 M-04 结论。

## 2026-11-24 · Stage 2：repair 关闭与 precision 归因

- group-only 34 条：candidate 15.8%、no-issue 0、not-reached 84.2%；回执覆盖没有因为分组自动变好。
- precision 损失归因：重复候选 70 同行 / 91 ±2 行（off 0 / 1）；grounded-only B 25.0、conf≥0.5 B 28.0、in-diff B 29.0，均不如“同文件 ±2 行去重”B 33.6。
- 因此 M-04 的两个候选解释都不成立：
  - “未接地候选导致 precision 低”不成立——grounded 过滤掉 103 条 unverified，但其中含大量真 GT，recall −8pp；
  - “低置信度候选导致 precision 低”不成立——conf≥0.5 只删 29 条，B 反降。
- repair 若继续，只应作为 `no-issue` 账本能力评估，不应再以 Overall B 为主验收。
- 证据：`bench/experiments/exp-multifile-recall-M03-stage2-20261124/{filter-sweep,filtered-judge}.md`。

## 2026-11-25 · Stage 4 的 11–20 归因：瓶颈是 hunk 未进入候选

- 方法：零模型；GT → coverage hunk 状态 + shard session 的 get_file 行范围。Stage 4 round2、files5 round2、off round3，11–20 各 175 GT。
- Stage 4：读文件率 89.1%；漏检 125 条 = 未读 4（3.2%）+ 读了但 not-reached 78（62.4%）+ candidate 未报 43（34.4%）。
- files5：未读 8（6.0%）+ not-reached 83（61.9%）+ candidate 未报 42（31.3%）。
- off：未读 43（31.6%）+ not-reached 61（44.9%）+ candidate 未报 22（16.2%）。
- candidate hunk GT recall：Stage 4 46.9%、files5 46.2%、off 55.4%；not-reached hunk 只有 5–13%。
- 判读：分组把“读文件”做起来了（89% vs off 46%），但没有把“读到的 hunk 变成候选”。这直接支持 M-04 的逐 hunk 回执，而不是继续调分组/语义分组/去重。
- 下一步形态：同一组 pass 内列出本组 hunk，要求每 hunk 给 candidate 或 no-issue（一行理由），输出 schema 不变；先 10 条 smoke 验证回执真实性，再 34 条 A/B。
- 证据：`bench/experiments/exp-multifile-recall-M03-stage4-semantic-perfile-20261125/cause-11-20.md`。

## 2026-11-26 · Stage 1 逐 hunk 回执：no-issue 埋 GT

- 10 条 smoke：candidate 23.6%、no-issue 58.0%、not-reached 18.5%；回执覆盖率 81.5%。
- 质量 P 32.7 / R 33.3 / B 33.0，vs Stage 4 30.8 / 35.1 / 32.8；candidate 率没有上升。
- no-issue hunk 内 27 条 GT 仅覆盖 1 条，26 条被埋；抽查理由多为“行为等价”，不是“不确定”。
- 结论：逐 hunk 回执若把 no-issue 当账本状态，会直接损失 recall；该形态否决，不上 34。
- 后续 candidate 未报归因：198 个 candidate hunk 内 190 GT、覆盖 90（47.4%）；100 条未报 GT 中 57% 是 partial（同 hunk 多 GT，只报了一部分），43% 是 none-match（报了另一个问题）。47% 的 candidate hunk 无 GT。
- 下一步不是回执：要么同 hunk 多根因枚举，要么治理 candidate 选择/范围。

## 2026-11-26 · 下一实验：同 hunk 多根因枚举

- 选择：先做“同 hunk 多根因枚举”，暂不做 candidate 选择/精度。理由：57% 的未报 GT 是 partial，直接对应“同一 hunk 只报 1–2 条就停”；这是最大的可回收块。
- 形态：`limits.coverage.multiRootCauseEnumeration=false` 默认；开启后 Phase 5 追加检查清单，要求同一 hunk 内相互独立的根因分别成条，同一根因的多个症状合并；不拆会话、不改 Finding schema、不写 no-issue。
- 基线：当前默认（group off、repair off），使结论可直接用于产品默认；不叠加 Stage 4 的 semantic/perfile，避免混入分组效应。
- 验收：10 条 smoke 看 candidate 数、同 hunk 多 finding 比例、±2 行重复、candidate hunk 无 GT 比例；通过后 34 条成对 2–3 轮，要求 6+ 子集 recall 提升、precision 回退 ≤2pp、全量 B 不回退；未过不跑 91。
- 风险：prompt-only 可能只增加重复/低质候选；若 smoke 显示只增 findings 不增覆盖，下一轮转 candidate 选择/精度，而不是继续加提示词。

## 2026-11-26 · Stage 2 同 hunk 多根因 prompt：No-Go

- 10 条 smoke：B 28.9 vs off 28.2（+0.7pp），R +0.9pp，P −0.9pp；token +8.5%。
- 机制有动：同 hunk ≥2 finding 的 hunk 3→9，含 GT 的 candidate hunk 20→24，无 GT 的 candidate hunk 15→11。
- 但转换差：candidate hunk GT 覆盖 61.8%→51.2%；+7 findings 只 +1 covered GT；21+ B −5.6pp；6–10 +15.9pp 由 alibaba/gofr c1 两条拉动。
- 结论：全局 prompt 只让所有 hunk 更容易多报，没有定向补齐 partial；**No-Go，不跑 34/91**。
- 下一步：候选 hunk 后置定向枚举（只对已有 finding 的 candidate hunk 追问独立根因），仍 10 smoke；否则转 candidate 精度（43% none-match）。

## 2026-11-26 · Candidate 精度：过滤没有杠杆

- 91 条当前默认：280 findings / 111 命中；169 条未命中中 45% 在无 GT hunk、36% 在有 GT hunk 但问题对不上、19% 是同 hunk 额外 findings。
- 机械过滤全部不划算：去重 −0.1pp、confidence −1.4pp、排 P3 −1.9pp、只留可靠性/安全 −4.5pp；cap 与 changed-line scope 也负向。
- 唯一正向：排除「可测试性」+0.6pp，叠加测试路径 +0.7pp，代价 1 条命中 / 1 个 GT。收益太小，不值得 34/91。
- 判断：candidate 精度不是重复/低置信问题，主要是 GT 不完整与同 hunk 另一问题；硬过滤会伤真问题。**不启动 candidate 精度 A/B**；若产品明确不报测试类建议，再单独立规则。

## 2026-11-26 · Stage 3 候选 hunk 定向枚举

- 形态：`limits.coverage.candidateHunkEnumeration` 默认 off；Phase 5 主候选产出后，只对已有候选所在的 hunk 追加一次同会话追问，要求补充未被已有候选覆盖的独立根因；不扩到其他 hunk，不写 no-issue。
- 与 Stage 2 的区别：Stage 2 是 Phase 5 全局“同 hunk 多根因”清单；Stage 3 是候选后的窄范围追问，目标是减少全局提示带来的噪声。
- 10 条 smoke：run-id `exp-multifile-recall-M04-stage3-20261126`，当前默认 + 该开关，单轮 judge，实例并发 5。
- 判读：candidate hunk GT 覆盖是否上升；新增 findings 是否命中新 GT；±2 重复与 precision 是否可控；未过不跑 34/91。

## 2026-11-26 · Stage 3 候选 hunk 定向枚举：No-Go

- 10 条 smoke：B 29.1 vs off 28.2（+0.9pp），R +2.7pp，P −7.6pp。
- 机制有动：同 hunk ≥2 finding 3→8，candidate hunk 含 GT 20→24；但 +17 findings 只 +3 covered GT，candidate hunk GT 覆盖率 61.8%→58.5%，±2 重复 0→6。
- 分档：6–10 +19.7pp（alibaba/gofr c1 拉动），11–20 −6.3pp，21+ +0.1pp。
- 结论：precision 回退超过 ≤2pp 门禁，转换率太低，**No-Go，不跑 34/91**。
- M-04 三条形态全部失败，按 **DROPPED** 收口；后续只剩 not-reached 覆盖这条结构性路线。
