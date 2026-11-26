# M-04 覆盖驱动候选枚举

- Status: `dropped`
- 优先级：P1
- 分支：`exp-multifile-recall`
- 讨论归档：[discussion.md](discussion.md)

## 目标

让每个文件/组在检视结束时必须给出**候选或结构化 no-issue 回执**，用覆盖账本驱动枚举，减少“看过了但没报”的漏报。

## 背景

- 覆盖账本 `notReached` 比例不随文件数单调上升，但 recall 明显下降：问题不只是“没打开文件”，而是“打开了也没形成候选”。
- v3 findings/样本增长慢于 GT/样本；多文件下模型倾向只报最显眼的几条。
- 现成机制：覆盖账本三态、补看（默认关）、证据门、候选门。

## 方案（候选）

1. 每个文件/组结束时，要求逐文件回执：`candidate`（带证据）或 `no-issue`（带简短理由/证据）。
2. 用账本 `not-reached` 驱动第二轮枚举；只对 `no-signal` 缺口发请求，沿用补看的预算上限。
3. 不做固定“六项镜头”清单；按文件内容与规则 Skill 生成候选，避免按 GT 类别过拟合。
4. 候选仍过现有候选门与 Evidence Gate；`no-issue` 不得由提示词自报无证据。
5. 先离线验证回执覆盖率，再小样本 A/B。

## 验收

- 文件级回执覆盖率提升；`not-reached` 缺口下降。
- 6+ 文件子集 recall 提升；precision 回退 ≤2pp；全量 B 不回退。
- 无伪造证据；无证据候选被拒绝的计数可审计。
- token/请求有上限，补看不接近全量重扫。

## Stage 1 结果（2026-11-24）

- 形态：复用 per-group coverage repair；每组 pass 独立 8 请求预算。
- 覆盖：candidate hunk 24.4%（旧 9.9%）；no-issue 58.2%（旧 0）；not-reached 17.3%（旧 90.1%）；回执覆盖 82.7%。
- 质量：P 27.7 / R 36.9 / B 31.6；旧 P 48.7 / R 19.8 / B 28.2。
- repair 贡献：143 请求 / 0.684M 非缓存 token（18.6%）；8 条 CR findings，仅 **1 条命中 GT（12.5%）**；rejected 29。
- 近似 group-only：去掉 CR findings 后 P 28.6 / R 36.0 / B 31.9，略高于 group+repair。
- 结论：repair 是“覆盖账本工具”，不是 recall 工具；默认不值得开关。precision 仍是主要风险。
- 证据：`bench/experiments/exp-multifile-recall-M03-stage1-20261124/README.md`、`repair-contribution.json`。

## Stage 2 结果（2026-11-24，group-only 无 repair）

- 未开 repair 时：candidate hunk 15.8%，no-issue 0，not-reached 84.2%；回执覆盖仍低。
- precision 归因：on 346 条中 70 条同行重复、91 条 ±2 行近重复；grounded-only 过滤 B 25.0、conf≥0.5 B 28.0，均伤 recall。
- 输出层 ±2 行去重后单轮 B 33.6（+4.3pp vs off），但 precision 36.3 仍低于 off 46.1。
- 结论：**repair 是覆盖账本工具，不是 recall/precision 工具**；当前不进默认。M-04 若继续，目标是结构化 no-issue 账本，而不是追 B。
- 证据：`bench/experiments/exp-multifile-recall-M03-stage2-20261124/README.md`。

## 待决

- `no-issue` 是否必须带 evidence，还是允许“已读但无问题”的结构化声明。
- 逐文件回执与逐组回执的粒度取舍。
- 补看开启的默认值：继续 off，还是仅在多文件组内开。
- 如何避免“为了回执而编 no-issue”。
- repair 若继续：先明确账本用途与精度指标，不再用 Overall B 作为主验收。

## 11–20 归因（2026-11-25，Stage 4 审计）

- 方法：零模型，把 11–20 的 175 GT 映射到 coverage hunk，并从 shard session 读取 `review_get_file` 调用范围。
- Stage 4：读取文件率 **89.1%**；漏检 125 条中，未读文件仅 **4（3.2%）**，读了但 hunk `not-reached` **78（62.4%）**，hunk candidate 但未报 **43（34.4%）**。
- files5：未读 8（6.0%）/ 读了但 not-reached 83（61.9%）/ candidate 未报 42（31.3%）。
- off：未读 43（31.6%）/ 读了但 not-reached 61（44.9%）/ candidate 未报 22（16.2%）。
- candidate hunk 的 GT recall 也只有 46.9%（Stage 4）；not-reached hunk 12.8%。
- 结论：多文件形态已经“读到文件”，瓶颈是 **hunk 没有进入候选判断**。M-04 的逐 hunk candidate/no-issue 回执是对症的；repair 仍然不是。
- 理论上限：若 78 条 not-reached GT 都进入 candidate，按当前 candidate recall 折算约 +36 GT（+20.6pp recall）；实际会受 precision/成本约束。
- 证据：`bench/experiments/exp-multifile-recall-M03-stage4-semantic-perfile-20261125/cause-11-20.md`。

## Stage 1 结果（2026-11-26，逐 hunk 回执 smoke）

- 实现：`limits.coverage.hunkEnumeration`（默认 off）；Phase 5 列出本遍 hunk，要求每个 hunk 给 candidate / no-issue；no-issue 写回覆盖账本。
- 10 条 smoke：回执覆盖率 81.5%（candidate 23.6% + no-issue 58.0% + not-reached 18.5%）。
- 质量：P 32.7 / R 33.3 / B 33.0；Stage 4 为 30.8 / 35.1 / 32.8。ΔB +0.2pp，R −1.8pp。
- 风险：no-issue hunk 内 27 条 GT 只覆盖 1 条，**26 条 GT 被 no-issue 埋掉**；多数理由写“行为等价”，不是“不确定”。
- 结论：**no-issue 写回路线否决，不上 34/91**。逐 hunk 枚举没有提高 candidate 率，只新增了一条把 GT 标成无问题的路径。
- 证据：`bench/experiments/exp-multifile-recall-M04-stage1-20261125/m04-smoke-report.md`。

## Candidate 未报归因（2026-11-26）

- Stage 4 34 条：198 个 candidate hunk；含 GT 105 个；candidate hunk 内 GT 190、覆盖 90（47.4%）。
- findings 298，平均 1.51 条/candidate hunk；93/198（47.0%）candidate hunk 没有 GT。
- 100 条未报 GT：57% 是“命中一部分仍漏其他”（同 hunk 多 GT，报了 1–2 条就停）；43% 是“finding 与该 hunk 的 GT 完全不对应”。
- 下一步：同 hunk 多根因枚举（打 57% partial），或先治理 candidate 选择/范围（47% 无 GT + 43% none-match）；不再做 no-issue。
- 证据：`bench/experiments/exp-multifile-recall-M03-stage4-semantic-perfile-20261125/candidate-miss-report.md`。

## 下一步（2026-11-26，Stage 2 选择）

- 选择：先做 **同 hunk 多根因枚举**，目标是 57% 的 partial 未报 GT；candidate 选择/精度作为并行的第二杠杆，不在本轮混入。
- 形态：新增 `limits.coverage.multiRootCauseEnumeration`（默认 off）。开启后只在 Phase 5 追加一段“同一 hunk 内所有独立根因分别成条”的检查清单；不拆会话、不改 Finding schema、不引入 no-issue 回写。
- 基线：当前默认（`group.enabled=false`、repair off），这样结论可直接用于产品默认，而不是只对 Stage 4 生效。
- 验收：10 条 smoke 先看 candidate 数、同 hunk 多 finding 比例与 recall；通过后 34 条成对 2–3 轮 judge，要求 6+ 子集 recall 提升、precision 回退 ≤2pp、全量 B 不回退；未过不跑 91。
- 风险：prompt-only 可能只增加重复候选而不增加覆盖；smoke 同时记录 findings/hunk、±2 行重复与 candidate hunk 无 GT 比例。

## Stage 2 实现（2026-11-26）

- 开关：`limits.coverage.multiRootCauseEnumeration`，默认 `false`；配置快照记录该键。
- 行为：开启后 Phase 5 末尾追加「同 hunk 多根因枚举」清单；要求同一 hunk 内相互独立的根因分别成条，同一根因的多个症状合并；不拆会话、不改 Finding schema、不写 no-issue。
- 测试：`phases.test.ts` 覆盖清单措辞；`config.test.ts` 覆盖默认关闭/显式开启；`review-run.test.ts` 验证 Phase 5 wire 含该段。
- smoke：run-id `exp-multifile-recall-M04-stage2-20261126`，10 条 `iterF91-multifile10-smoke`，配置 `C:/Users/Li/.PiAgent/benchmark-aacr-v2-m04-multiroot.jsonc`（当前默认 + 该开关），judge 单轮，实例并发 5。
- 分析：`bench/experiments/exp-multifile-recall-M04-stage2-20261126/analyze_m04_stage2.mjs`；对照 off 用 M-01 同 10 条，Stage 4 仅作参考。

## Stage 2 结果（2026-11-26，同 hunk 多根因 prompt）

- 10 条 smoke：P 47.8 / R 20.7 / **B 28.9**；off 48.7 / 19.8 / 28.2；ΔB +0.7pp、ΔR +0.9pp、ΔP −0.9pp；非缓存 token +8.5%。
- 机制：同 hunk ≥2 finding 的 hunk 3→9，同 hunk 多 finding 内 findings 6→19；含 GT 的 candidate hunk 20→24，无 GT 的 candidate hunk 15→11。
- 但：candidate hunk GT 覆盖 21/34（61.8%）→22/43（51.2%）；+7 findings 只换 +1 covered GT；21+ B −5.6pp；6–10 +15.9pp 主要来自 2 条样本。
- 结论：**prompt-only 全局多根因枚举 No-Go，不跑 34/91**。它让模型更愿意拆条，但没有把“已有 candidate 但只报一部分”的 hunk 定向补齐。
- 下一步：改为 **candidate hunk 后置定向枚举**——只对已有 finding 的 candidate hunk 追问“还有没有独立根因”，不全局扩写；仍先 10 条 smoke。若不改结构，转 candidate 精度（43% none-match）。
- 证据：`bench/experiments/exp-multifile-recall-M04-stage2-20261126/README.md`、`m04-stage2-report.{json,md}`。

## Candidate 精度归因（2026-11-26，零模型 91 条）

- 当前默认 280 findings / 111 命中；169 条未命中：45.0% 在无 GT hunk，36.1% 在有 GT 但未命中，18.9% 是同 hunk 的额外 findings；±2 行重复仅 6.5%，无 evidence 0，低置信 13.6%。
- 过滤模拟：±2 去重 −0.1pp、confidence≥0.5 −1.4pp、排除 P3 −1.9pp、只留可靠性/安全 −4.5pp；唯一正向是排除「可测试性」+0.6pp、叠加测试路径 +0.7pp（丢 1 条命中 / 1 个 GT）。
- 其他：每实例/每文件/每 10 行 cap 全部负向；title 去重 0 条；270/280 findings 本来就在新增行，changed-line scope −0.3~−0.5pp。
- 结论：**candidate 精度没有可用的机械杠杆，不启动 34/91 A/B**。主要“未命中”是 GT 外问题或同 hunk 另一问题，硬过滤是在追不完整 GT，不是产品精度。
- 若产品明确不报测试类建议，可把「可测试性」/测试路径排除作为独立产品规则（+0.6~0.7pp）；否则这条线收口。
- 证据：`bench/experiments/exp-multifile-recall-M04-stage2-20261126/candidate-precision-attribution.md` 及其脚本。

## Stage 3 实现（2026-11-26，候选 hunk 定向枚举）

- 开关：`limits.coverage.candidateHunkEnumeration`，默认 `false`。
- 行为：Phase 5 主候选产出后，若存在已有候选，追加一次同会话定向补漏：
  - 只列已有候选（file:line title）；
  - 只问这些候选所在 hunk 是否还有未被覆盖的独立根因；
  - 不扩到其他 hunk，不要求 no-issue，不回写账本；
  - 新增候选按原候选门/Evidence Gate 合并。
- 与 Stage 2 的区别：Stage 2 是 Phase 5 全局清单，Stage 3 是候选后的窄范围追问。
- 测试：`agent-review-loop.test.ts` 覆盖“只对已有候选 hunk 追问 + 新增 1 条合并”；`config.test.ts` 覆盖默认关闭/显式开启。
- 10 条 smoke：run-id `exp-multifile-recall-M04-stage3-20261126`，配置 `benchmark-aacr-v2-m04-candidate-hunk.jsonc`（当前默认 + 该开关），judge 单轮，实例并发 5。

## Stage 3 结果（2026-11-26，候选 hunk 定向枚举）

- 10 条 smoke：P 41.1 / R 22.5 / **B 29.1**；off 48.7 / 19.8 / 28.2；ΔB +0.9pp、ΔR +2.7pp、ΔP −7.6pp。
- 机制：同 hunk ≥2 finding 的 hunk 3→8，candidate hunk 含 GT 20→24；但 +17 findings 只换 +3 covered GT，candidate hunk GT 覆盖率 61.8%→58.5%，±2 重复 0→6。
- 分档：6–10 +19.7pp（alibaba/gofr c1 拉动）、11–20 −6.3pp、21+ +0.1pp。
- 结论：**No-Go，不跑 34/91**。precision 回退 −7.6pp 超过 ≤2pp 门禁，转换率太低。
- M-04 三条形态（no-issue 回执、全局多根因 prompt、候选 hunk 定向枚举）均已失败，按 DROPPED 收口。
- 证据：`bench/experiments/exp-multifile-recall-M04-stage3-20261126/README.md`、`m04-stage3-report.{json,md}`。
