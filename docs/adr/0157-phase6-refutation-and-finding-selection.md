# 0157. Phase 6 反驳式核验与确定性全局选择层（P/B/R 三档）

**状态**：已接受（2026-12-22，用户决策；已实现；2026-12-25 起切为 MR 默认主路径，2026-12-26 起缺省只对 precision 档启用，见文末修订）
**范围**：MR diff 默认主路径（precision / balanced / recall 三档，含 rule-skill 候选）；repo 扫描与 skill-only 首版 bypass。不改默认生成提示词、公开 `Finding` 契约、现有 `complete=false` / `maxRounds` 语义、呈现侧过滤口径。
**依据**：`.scratch/exp-review-quality/research/20261222-phase6-refutation-ranking-plan.html`、`20261222-phase6-refutation-global-ranking-industry.md`；CRB 1A/1B 与 `precision-confidence` 归档报告。

## Context

现有 CRB 实验表明：prompt-only 收紧/放宽（1A/1B）只能在 P/R 间移动，且 `precision-confidence` 单独重写 confidence 概念/刻度只带来分数通胀与更多 FP（TP/FN 不变、FP 202→237、core F2 50.2→48.3），不能靠提示词/自评分完成取舍。

需要同时解决三件事：

1. Phase 6 目前与 Phase 1–5 共用同一 Agent 会话历史，候选带着“自己刚提出的结论/自我论证”进入核验，存在自证偏差；只看 finding 文本的离线 critic 又缺少 diff/代码上下文，实测未超过 confidence。
2. 需要可解释的“事实有效性”与“是否值得评论”两层裁决；低价值不能误杀真实缺陷，也不能用高 confidence 免检。
3. 分片合并后缺少确定性的全局排序/预算/取舍；同时必须守住 token 与工具调用成本（总量小幅增长可接受，单 PR 不得无界 +50% 以上）。

## Decision

1. **首版范围与配置**
   - 覆盖 MR diff 默认主路径的 `reviewPriority.mr = precision | balanced | recall` 三档（含并入主 Phase 6 的 rule-skill 候选）；repo 扫描与 `--skill-only` 首版 bypass。
   - 通过 `limits.priorityExperiment = phase6-refute | phase6-refute-ranked` 与 `limits.findingSelection.enabled / mode` 实验开关控制；首版全部缺省关闭，2026-12-25 起默认切至 `phase6-refute-ranked` + `enforce`（见文末修订），仍可一键回滚。
   - **recall 档保留既有 Phase 6 来源语义**：`not_introduced` 不作 hard drop；precision / balanced 保留来源硬丢，避免用统一来源闸削掉 R 的召回上限。三档共享同一套实现，通过 `reviewPriority.mr` 区分 Phase 6 来源判据。
2. **Phase 6 独立验证会话与 VerificationPack**
   - 每个 shard 每轮新建独立验证会话，复用同一套 system prompt / 工具；种子只含结构化 `VerificationPack`，不携带 Phase 1–4 原始对话与 Phase 5 推理/自证历史。`contextMode=clean-pack` 默认，`history` 仅作对照。
   - `VerificationPack` 包含：候选字段 `id / file / line / title / description / evidence / severity / confidence / rule / verificationDepth`（**不含 `tips`**）；Phase 1 简短摘要、Phase 2 `riskClass`、Phase 4 原始检索事实（优先 Context Ledger / 工具结果，模型 notes 仅低信任背景）、候选文件全部 diff hunk；上限 `contextPackMaxChars=32,000`，超限优先保留候选锚定 hunk，标 `contextTruncated=true`，工具预算允许时升级 deep。
   - 保留现有 `complete=false` 与 `maxRounds` 语义：验证会话返回未完成时仍按现有轮次规则进入下一轮，不修改解析/续轮规则。
3. **三层核验与动态工具预算**
   - L0（0 token，全部候选）：`file:line` 落在 diff hunk/允许范围、evidence 合法、精确 `findingMergeKey` 去重、计算 `verificationDepth`。
   - light 仅当同时满足：P2/P3、非高风险类别、`confidence >= deepConfidenceBelow(0.75)`、证据直引候选文件 hunk/位置、无跨文件证据引用；其余全部 deep（P0/P1、高风险类别 `{安全, 可靠性, 性能, 可移植}`、`riskClass=High`、低 confidence、跨文件依赖、证据不直接/无法判定）。
   - 大 PR 只通过 `sizeBonus` 放大预算，不单独强制所有候选 deep。
   - 工具预算：每 shard `clamp(2 + ceil(1.5 × D), 4, 12) + sizeBonus`（small ≤5 files=0、medium 6–15 files=4、large >15 files 或 >500 lines=8）；每 PR `min(30, 6 + 2 × D_total)`；单候选 1–2 次、高风险最多 3 次。现有 `tool-budget.ts` 的 `phase6Pool` 作为 run 级硬上限，与 shard/PR 子预算取更小值；多候选共享查询按唯一工具查询计数；超限默认 KEEP 并审计 `budgetExhausted=true`。
4. **Phase 6 裁决 schema**
   - 保留 `pass / reason / complete`；新增可选字段 `reasonCode / counterEvidence / salience / duplicateOf`；解析、salvage、repair 必须保留新字段。缺失 `reasonCode` 视为 `none`；缺失/非法 `salience` 排序时回退 confidence 并留痕。
   - **`pass` 只表示事实/证据/来源是否成立；`salience` 只表示是否值得维护者评论**。低价值不改变 `pass`。
   - `pass=false` + 事实/来源不成立（`wrong_claim / impossible_failure_path / evidence_insufficient / out_of_hunk`，P/B 另含 `not_introduced`）→ 硬丢；`generic_advice / style_nit` 可由选择层配置 `dropReasonCodes` 丢弃（**默认配置暂为空，见文末修订**）；`low_salience / duplicate_root_cause` 不硬丢，只作评分/预算信号。`duplicateOf` 仅同 shard 可选，跨 shard 不自动合并。
   - 旧格式 `pass=false` 路径兼容；默认 KEEP，只有具体反证才 DROP。
5. **确定性全局选择层（findingSelection）**
   - 分片合并后、`reviews_all` 导出前执行；0 模型调用，纯 TypeScript 确定性逻辑。验证元数据为内部数据，不扩展公开 `Finding` 契约。
   - 内部元数据按 `findingMergeKey` 关联并穿过路径修复；同键多条保守合并：任一 hard `pass=false` → 丢弃，否则 `pass=true`；`salience` 取最高；任一条 deep 则 deep；`counterEvidence` 并集。coverage-repair 等未核验候选默认 KEEP，审计标 `unverified=true`，排序 salience 回退 confidence。
   - 首版只做精确 `findingMergeKey` 去重和 `keep / drop`；不做跨文件/跨 shard 模糊根因合并；`inline / summary` 路由字段预留但不启用。
   - 评分默认（可配置）：`0.40 salience + 0.20 calibrated_confidence(identity=旧刻度 confidence) + 0.20 severity_weight + 0.10 core_category_bonus + 0.10 rule_value_bonus − duplicate_penalty`。默认值：severity P0=1.0/P1=0.8/P2=0.2/P3=0；core category 安全/可靠性/性能=1.0、可测试性/可移植=0.5、可维护/可读性=0；rule_value 首版全 0.5 中性；`duplicate_root_cause` penalty=0.20；tie-break：score→severity→confidence→file/line→id。
   - 首轮 `minSalience=0`、`maxPerPr=null`，先观察硬 drop/去重/排序；后续再测 3/5/8 预算。`shadow` 不改变正式输出，只落 `reviews_shadow_selected.json + selection audit`；`enforce` 才把选择结果作为 `reviews_all` 及 tips/summary 输入。
6. **confidence 保留与校准**
   - 保留 `Finding.confidence` 字段与概念语义（事实成立且由本次变更引入/加重的确定性，不是严重度/修复把握）。
   - 生产默认继续沿用旧刻度提示词，不把 `precision-confidence` 数值刻度合入；`calibrated_confidence` 首版 identity，后续用离线标签拟合校准映射；`deepConfidenceBelow` 绑定刻度/校准版本。confidence 仅作辅助路由/排序特征，不作独立硬门控。
7. **实验与验收**
   - P/B/R 三档各自 baseline vs `phase6-refute-ranked` + `mode=shadow`；同一批 10–12 个分层 PR（小/中/大，含至少 1 个极端大 PR）三档先筛；逐档达标后才跑各自 CRB 50 PR → AACR 108；三档全量成本约为单档 3 倍，先小样本门控。
   - 逐档 core 验收线：
     - P（baseline P31.5/R58.9/F1 41.1/F2 50.2）：`P≥40 / R≥55 / F1≥43 / F2≥50.2`（目标 52+）；
     - B（baseline P27.7/R65.8/F1 39.0/F2 51.6）：`P≥35 / R≥62.5 / F1≥42 / F2≥51.6`（目标 54）；
     - R（baseline P22.9/R68.4/F1 34.3/F2 49.0）：`P≥30 / R≥65 / F1≥40 / F2≥49.0`（目标 51）。
   - 每档 dropped TP ≤5；总 token 相对各自基线 ≤+15%；单 PR ≤+50%；无 timeout/error/salvage 恶化；AACR P/R/B 回退 ≤1pp。
   - 未达标不进入产品默认。

## Consequences

### 正面

- Phase 6 通过独立验证会话 + VerificationPack 真正隔离 Phase 5 自证立场，同时保留 diff/代码事实，避免退化成无上下文 critic；
- 事实有效性与评论价值分离，`reasonCode` / `counterEvidence` / `salience` 可解释、可离线回放；
- 选择层 0 模型调用，可确定性回放与审计；`shadow` 双轨一次生成可分离 Phase 6 与选择层收益；
- recall 档保留来源语义，允许在同一框架下比较 P/B/R 三档，避免用 precision 的来源闸人为削掉 R 上限。

### 风险与限制

1. **独立验证会话成本**：deep 工具轮次会新增模型请求与 token；三档首轮实验成本约 3 倍，由小样本门控降低风险；`phase6Pool` 与动态子预算取更小值，超限默认 KEEP。
2. **salience 自评分偏差**：与 confidence 类似，Phase 6 自报 salience 可能通胀；必须通过 shadow/CRB/AACR 与 dropped-TP 监控验证，权重可配置，rule_value 首版保持中性。
3. **元数据丢失/错配**：路径修复会改变 `findingMergeKey`；内部元数据必须随修复保持关联，同键冲突按保守规则合并，未核验候选 fail-open。
4. **跨文件根因合并未解决**：首版只做精确 `findingMergeKey`；模糊相似度跨文件合并收益小且误合并风险高，列为后续能力。
5. **R 档收益不确定性**：R 相对 B 多 106 条 findings 仅多 4 条 core TP（3.8% 边际命中），但多 91 条 FP；R 首轮以独立验收线评估，不预设一定优于 B。
6. **summary 路由未实现**：首版只有 keep/drop，`inline / summary` 预留字段；产品 summary findings 载体确定后再启用。
7. **兼容与回滚**：新字段全部可选，旧 `pass` 路径/旧格式可回放；`priorityExperiment` / `findingSelection.mode` 缺省关闭可回滚。

### 不做什么

- 不新增 critic / verifier 二次生成阶段或 panel 投票；
- 不把 Phase 1–4 原始对话或 Phase 5 推理历史带入验证会话；
- 不用低价值/风格/泛化原因把 `pass` 置 false；
- 不做跨文件模糊相似度根因合并；
- 不用高 confidence 或 salience 直接免检；
- 不改变 repo 扫描 / skill-only / 现有 `complete` 续轮语义；
- 不把 `precision-confidence` 数值刻度合入默认提示词。

## 修订（2026-12-23，首轮 P/R + 小样本校准）

- CRB R 50 PR 判分明显回退（core R 68.4→63.3、F2 49.0→46.5），Phase 6 仅保留为 precision 场景候选，recall 档不启用。
- `findingSelection.dropReasonCodes` 默认由 `["generic_advice","style_nit"]` 改为 `[]`：AACR P 离线重放显示 shadow 丢弃 11 条中 8 条为命中（覆盖 9 GT，enforce 估算 Balanced 34.2→33.0），CRB P 丢弃 8 条全为 FP；无条件按原因码丢弃不可取，待基于持久化 `verification.verdicts[]`（salience/reasonCode/counterEvidence）做条件化校准后再由配置显式启用。
- `findingSelection.mode` 默认及实验配置继续保持 `shadow`；选择层结果不进入 `reviews_all`/官方判分。

## 修订（2026-12-25，AACR 条件阈值）

- 新增可选配置 `findingSelection.minSalienceByReasonCode`（reasonCode → 0–1 阈值；缺省 `{}`）：对指定 reasonCode 取 `max(minSalience, 该码阈值)` 作为下限，仍按 `salience < threshold` 丢弃、等于阈值保留；审计 reason 记为 `min_salience_by_reason:<code>:<salience>`。默认不改变既有行为，reasonCode 必须属于 `VERIFICATION_REASON_CODES`。
- 跨 benchmark 离线校准（CRB R / CRB small12 / AACR P 108）：无条件按 reasonCode 丢弃或全局 `minSalience` 无法在三集同时获益（CRB 把 `duplicate_root_cause` 视为 FP，AACR 部分计为命中）；AACR 目标下的零损失最优条件阈值为 `duplicate_root_cause<0.30`、`low_salience<0.22`、`style_nit<0.28`（严格 `<`），在 AACR P 上估算 P 43.7 / R 29.4 / Balanced 35.2（gen 429→414，0 hit / 0 GT 损失）。该结论先以 `shadow` 在 AACR B 档独立 run 验证，未验证前不切 `enforce`。


## 修订（2026-12-25，产品默认切至 P 档 eval 口径最优）

- 2026-12-25 P 档 `reviews_eval` 口径离线校准（`.scratch/exp-review-quality/research/20261225-aacr-p-eval-calibration.md`）：eval 基线 gen 391 / hit 169 / GT 187，P 43.22 / R 27.66 / Balanced 33.73；加入 `generic_advice: 0.35` 的零损失条件阈值后 eval gen 381 / hit 169 / GT 187，P 44.36 / R 27.66 / Balanced 34.07（all-scope 43.77 / 29.14 / 34.99）。`maxPerPr=null` 最优。
- 产品默认（`DEFAULT_LIMITS`、`config init` 模板、根 `PiAgent.example.jsonc`）切至：`priorityExperiment: "phase6-refute-ranked"`；`findingSelection.enabled: true`、`mode: "enforce"`、`minSalience: 0.0`、`dropReasonCodes: []`、`maxPerPr: null`、`minSalienceByReasonCode: { duplicate_root_cause: 0.30, low_salience: 0.22, style_nit: 0.28, generic_advice: 0.35 }`。
- `minSalienceByReasonCode` 解析时缺省合并上述默认表，用户显式配置按 key 覆盖（前一条修订中的“缺省 `{}`”被本修订取代）。呈现层 `confidence.min=0.5` / `severity.min=P3` / `genericReview` 过滤仍独立生效，只影响 `reviews_eval.json` / tips，不改变 `reviews_all.json` 与 selection 阈值。
- 保留一键回滚：配置 `priorityExperiment: "none"` 与/或 `findingSelection.enabled: false`（或 `mode: "shadow"`）回到旧路径；历史单测以显式钉 `priorityExperiment: "none"` 维持旧六相位夹具。

## 修订（2026-12-26，置信度门并入选择层，缺省关闭）

- **上一修订的四码条件阈值未通过独立验证**（AACR P 108 独立生成，`mode=shadow`，judge `deepseek-v4-pro`；归档 `bench/reviewAgent-bench/results/2026-12-26-aacr-p-default-shadow/`）：官方（`reviews_all`）P 42.15 / R 30.47 / Balanced 35.37；shadow 丢弃 19 条，其中 10 条为 judge 命中，`reviews_eval` 口径由 42.16 / 27.96 / 33.62 降至 41.62 / 26.78 / 32.59。`generic_advice < 0.35` 丢弃的 4 条全部是命中。阈值由单轮离线拟合得到、贴在观测到的命中最小 salience 上，不可直接作为产品缺省；缺省值待按本修订后的口径重新确定（见 `.scratch/exp-review-quality/issues/RQ-01/discussion.md` 2026-12-26 各段）。
- **`limits.confidence.min` 缺省由 0.5 改为 0**（不过滤）。沿革：ADR-0052 定 0.5，ADR-0114 改 0.3，ADR-0141 改回 0.5，本修订改 0。依据（同两轮 AACR P 108）：`confidence < 0.5` 的 62 条 judge 命中率 33.9%，与被保留的 0.5–0.6 档（232 条，33.2%）相同；预测命中的 AUC，原始 confidence 0.56–0.58、Phase 6 salience 0.54–0.56。取消该门后（口径为排除 genericReview 抑制项）：本轮 P 41.69 / R 29.59 / Balanced 34.61（原 42.16 / 27.96 / 33.62），上一轮 42.42 / 29.14 / 34.55（原 43.22 / 27.66 / 33.73）；按任务重采样，Balanced 变化为 +0.93 [0.25, 1.52] 与 +0.78 [0.11, 1.39]，精确率变化在噪声范围内。
- **置信度门并入选择层**：`findingSelection` 生效的 MR diff 主路径（`priorityExperiment=phase6-refute-ranked` 且 `findingSelection.enabled`）上，由 `applyFindingSelection` 执行 `confidence < limits.confidence.min` 的丢弃，审计原因记为 `min_confidence:<confidence>`，顺序在事实硬丢与 `dropReasonCodes` 之后、salience 阈值之前。`enforce` 下被丢弃的意见同时移出 `reviews_all.json`；`shadow` 下只体现在 `reviews_shadow_selected.json` 与选择审计，正式输出不变。选择层不生效的路径（repo 扫描、skill-only，以及 `priorityExperiment=none` 或 `findingSelection.enabled=false`）仍在呈现层过滤，语义不变（ADR-0052 / ADR-0056）。
- **目的**：消除置信度门造成的 `reviews_all` 与 `reviews_eval` 口径分叉（本轮 446 条对 408 条），使读取 `reviews_all` 的评测与读取 tips 的生产口径一致，并让每条被丢弃的意见都有逐条审计。不新增配置键。
- **不采纳「阶段六通过后更新 confidence」**：到达置信度门的意见已全部 `pass=true`；核验深度（98.5% 为 deep）、是否有 `counterEvidence`、`reasonCode` 与 salience 对 judge 命中都缺乏区分度，由此得到的校准值接近常数，等同于取消过滤却抬高了显示数值。`Finding.confidence` 的语义与取值保持不变。
- **连带影响**：`enforce` 下全部意见被置信度门丢弃时，`reviews_all` 为空，收尾总结走「未发现缺陷」模板（此前为「未向平台上报任何检视意见」）；ADR-0056 的逐文件空 `reviewTips: []` 上报不变。离线回放 lane（`scripts/offline-replay`）固定 `priorityExperiment: "none"`，冻结 trace 不随产品缺省切换而失配。
- **回滚**：配置 `limits.confidence.min: 0.5` 即恢复过滤（此时在 MR diff 主路径上由选择层执行）。
- **同日后续决策：`findingSelection.minSalienceByReasonCode` 缺省改为 `{}`**（用户决策）。在取消置信度门后的口径下重算（两轮均要求零命中、零 GT 损失；不重跑 judge 的离线重算）：不设阈值时 P 41.69 / R 29.59 / Balanced 34.61（本轮）与 42.42 / 29.14 / 34.55（上一轮）；原四码缺省为 41.23 / 28.25 / 33.53（丢 9 条命中）与 43.92 / 28.85 / 34.82（丢 2 条命中）；两轮零损失的上限 `{ duplicate_root_cause: 0.25, low_salience: 0.20, style_nit: 0.18 }` 为 42.07 / 29.59 / 34.74 与 42.52 / 29.14 / 34.58，只多去掉 4 条 / 1 条非命中，且三个阈值都等于观测到的命中最小 salience，没有余量。因此缺省不再按原因码设阈值，选择层缺省只做事实硬丢、置信度门（缺省 0）与精确去重；`minSalienceByReasonCode` 仍可显式配置，解析结果只含用户给出的键（不再与缺省表合并）。同日另一项缺省调整 `genericReview.suppress.rules` 改为空，见 ADR-0140 修订。

## 修订（2026-12-26，阶段六缺省只对 precision 档启用）

- **决策**（用户决策）：`limits.priorityExperiment` 缺省由 `phase6-refute-ranked` 改为新增取值 `phase6-refute-ranked-precision`，阶段六独立核验与选择层只在 `reviewPriority.mr=precision` 时生效。`phase6-refute` / `phase6-refute-ranked` 的含义不变，仍对三档生效；balanced / recall 需要阶段六时显式配置。`config init` 模板与 `PiAgent.example.jsonc` 同步。
- **依据**（AACR-Bench v2 iterF91-108，v2 数据集，judge `deepseek-v4-pro` 单轮；归档 `bench/reviewAgent-bench/results/2026-12-26-aacr-tier-default/`，precision 档见 `2026-12-26-aacr-p-default-shadow/`）：

| 档位 | 未启用阶段六 | 启用阶段六 | Balanced 变化 |
|---|---|---|---|
| precision | 33.0（12-19 基线） | 35.37（12-26）；另两次为 34.2、34.7 | +1.2 到 +2.4，三次一致 |
| balanced | 37.00（12-26，同分支关闭阶段六）；36.1（12-19 基线） | 33.48（12-26）；另一次为 32.0 | −3.5（同日同分支）；−2.6 到 −4.1 对基线 |
| recall | 35.4（12-19 基线） | 37.00（12-26，单轮） | +1.6；CRB recall 档此前为回退（core F2 49.0 降到 46.5） |

- **balanced 档**：同日同分支下，启用阶段六少 41 条意见、少 28 条命中，召回低 4.3 个点，token 多 27%；阶段六之后的选择层参数无法弥补（离线校准任何配置收益不超过 0.2 个 Balanced 点）。关闭阶段六的成绩与基线相当，说明回退来自阶段六本身。
- **recall 档**：AACR 上单轮为正向，但幅度接近运行之间的波动，且 CRB 上为回退，证据不一致，暂不默认启用。
- **实现**：`config-limits.ts` 新增 `phase6RefuteAppliesTo` 与 `findingSelectionAppliesTo`，`agent-review-loop.ts`、`review-pass.ts`、`review-run.ts` 统一通过它们判断是否启用，不再直接比较 `priorityExperiment === "phase6-refute-ranked"`。repo 扫描与 skill-only 仍然 bypass。
- **回滚**：配置 `limits.priorityExperiment: "phase6-refute-ranked"` 即对三档都启用阶段六。

## 修订（2026-12-28，P 档缺省提示词切换为 precision-neutral-scope）

- **决策**（用户决策）：`limits.priorityExperiment` 缺省由 `phase6-refute-ranked-precision` 改为 `precision-neutral-scope`。默认 MR precision 档沿用阶段六反驳核验 + 选择层（与 `phase6-refute-ranked-precision` 等价，仅 precision 档生效），同时启用 neutral 的 P 档范围句（去掉“不要报测试缺失、文档/注释/命名/格式类建议”等禁止与“必须有具体失败场景”的硬门槛，但不在提示词中正面列举允许类别）和同步 open-code-review 的中文 C++ 清单（`CPP_OCR_SYNC_RULE_TEXT`）。`config init` 模板与 `PiAgent.example.jsonc` 同步；旧行为可显式配置 `phase6-refute-ranked-precision`，实验取值 `precision-broad-scope` 保留用于对照。
- **依据**：AACR-Bench v2.1 C++ 子集（24 PR / 180 GT，judge `deepseek-v4-pro` 单轮，`repair` 开启）提示词消融：12-28 补漏轮 C++ 26.7/21.1/23.6（131 条、35 命中、38 GT）；round1 broad（正面列举允许类别 + 清单鼓励）253 条、64 命中、71 GT，25.3/39.4/30.8（P3 155 条）；round2 neutral 205 条、60 命中、65 GT，29.3/36.1/32.3（相对补漏 P +2.6 / R +15.0 / B +8.7；相对 OCR 28.5/30.6/29.5，P +0.8 / R +5.5 / B +2.8；相对 broad P +4.0 / R −3.3 / B +1.5）。单轮、180 GT，存在运行间波动；其他语言待全量验证。归档 `bench/reviewAgent-bench/results/2026-12-28-aacr-v21-cpp-prompt-ablation/`，讨论见 `.scratch/exp-review-quality/issues/RQ-17/discussion.md`。
- **回滚**：配置 `limits.priorityExperiment: "phase6-refute-ranked-precision"` 恢复旧提示词口径；`"none"` 关闭阶段六/选择层并回到 base prompt（回放 lane 已固定 `"none"`）。

## 修订（2026-12-29，全量多语言与 CRB 验证）

- **多语言语言清单同步**：`typescript` / `python` / `go` / `java` 中文清单同步 open-code-review 对应规则，新增 `rust` 清单；`cpp` 沿用 12-28 同步版（详见 ADR-0118 修订）。语言清单仅在 Phase 5 注入；默认 `priorityExperiment=precision-neutral-scope` 与 neutral P 档范围句覆盖 MR precision 档。
- **AACR v2.1 可运行子集（139 PR / 805 GT，repair 开启，judge `deepseek-v4-pro` 单轮）**：
  - 10 语言子集拼接：889 条 / 290 命中 / 覆盖 319 GT，P 32.6 / R 39.6 / B 35.8（token 104.42M）；
  - 完整 139 PR 单轮两次：第 1 次 904 / 287 / 312，31.7 / 38.8 / 34.9（106.71M）；第 2 次 867 / 279 / 311，32.2 / 38.6 / 35.1（108.58M）。完整两轮 B 相差 0.2，三次聚合结果极差 0.9；逐 PR 生成数仅 43/139 相同，存在单 PR 波动。
  - 同配置关闭 repair（`enabled=false`）：814 / 251 / 279，30.8 / 34.7 / 32.6（104.25M）；repair 开启相对关闭 B +2.5（第 2 次）/ +2.3（第 1 次），token 约 +4%。
  - 对照同集合 OCR：721 / 236 / 268，32.7 / 33.3 / 33.0（189.79M）；neutral 三次 B 为 OCR +1.9 ~ +2.8，token 约为 OCR 的 55%–57%。
- **离线过滤参数复核（不重跑 judge）**：当前 889 条拼接结果上，除 `findingSelection.dropReasonCodes=["style_nit"]` 微弱 +0.2 B（噪声内）外，`minSalience`、`minSalienceByReasonCode`、`maxPerPr`、`confidence.min`、按 severity/category 或建议关键词过滤都会降低 B；保持缺省不过滤。
- **CRB offline 50 PR（neutral 配置 + CRB 口径放宽 boundary/mrSkip=null、maxShards=40、repair 开启；`deepseek-v4-pro` 单判官）**：501 findings、44.90M token、均时 200s；strict 21.8/68.3/F2 47.9、core 23.3/65.2/F2 47.9、all 24.8/64.7/F2 49.0。相对 12-19 precision 基线（strict F2 50.9 / core 50.2 / all 48.9）strict −3.0、core −2.3、all +0.1；同样是召回上升、精确率下降，且基线为旧代码口径，非单变量对照。
- 归档：`bench/reviewAgent-bench/results/2026-12-29-aacr-v21-neutral-language-full/`、`bench/reviewAgent-bench/results/2026-12-29-crb-precision-neutral/`。

## 修订（2026-12-29，生产默认 `confidence.min=0.55` + P3 可读性/可维护抑制）

- **决策**（用户决策）：`limits.confidence.min` 缺省由 0 改为 **0.55**，并配合 ADR-0140 修订后的
  `genericReview.suppress.rules` 缺省（P3 可读性/可维护）作为生产降噪默认；`config init` 模板与
  `PiAgent.example.jsonc` 同步。置信度门在选择层生效的 MR diff 主路径上由 findingSelection 执行
  （`enforce` 下移出 `reviews_all`），其余路径仍只在呈现层过滤。
- **依据**（同集合 AACR v2.1 neutral 离线复算，不重跑 judge）：完整 r2 从 867 条 → 458 条
  （P 32.2→40.0、R 38.6→25.7、B 35.1→31.3）；r1 从 904→480 条（P 38.5、R 25.3、B 30.6）；
  10 语言拼接从 889→479 条（P 40.3、R 26.7、B 32.1）。CRB neutral 50 PR 离线复算（近似映射）：
  501→303 条，core F2 47.9→51.7、strict 52.7、all 50.3（单独 0.55 为 core 50.1，单独 P3 过滤为
  core 50.2）。相比当前 neutral 默认意见量约减半、精确率升至约 40%，代价是 AACR 召回与 B 明显下降；
  与 12-27 旧生产默认（535 条 / P 36.1 / R 26.3 / B 30.5）相比，意见更少、P 更高、B 略高。
- **口径说明**：上一段 2026-12-29 全量验证中的“保持缺省不过滤”是 **AACR B 最优**结论；本修订按
  生产用户误报接受度优先调整默认，不改变该评测事实。进行 benchmark/召回评测时应显式配置
  `limits.confidence.min: 0` 并将 `genericReview.suppress.rules: []`，以恢复 unfiltered 口径。
- **回滚**：`limits.confidence.min: 0`（并清空 genericReview 缺省规则）即恢复 2026-12-26/12-28 口径。

## 修订（2026-12-30，生产默认 `confidence.min=0.55` → `0.5`）

- **决策**（用户决策）：`limits.confidence.min` 缺省由 0.55 调整为 **0.5**；`config init` 模板与
  `PiAgent.example.jsonc` 同步。保持 0.5 档（Medium 下限）及以上意见，仅过滤 0.5 以下的 Low/低置信意见；
  `genericReview.suppress.rules` 等其它默认不变。
- **依据**（官方 DeepSeek `deepseek-flash` 全量 139 PR 三轮、`deepseek-v4-pro` judge 1 轮、
  `testFiles.skip=true` + `mrSkip` 200/60000；在 filtered 结果上只对 `min_confidence` 丢弃项增量补判）：
  0.55 过滤后平均 findings 671 / P 33.1 / R 30.4 / B 31.7；不过滤平均 874 / P 31.3 / R 37.1 / B 34.0；
  阈值 0.50 推算平均 799 / P 32.1 / R 34.8 / B 33.4（与不过滤仍差 0.6pp，但比 0.55 高 1.7pp）。
  0.55 恰好切掉大量 confidence=0.50 的有效意见，是三轮里明显的负收益断点；0.5 在控制意见量
  （约减 8.5%）与保留召回之间折中。
- **口径说明**：0.4 及以下几乎等同不过滤（平均 B≈34.0）；benchmark/召回评测若需完全 unfiltered 口径，
  仍应显式配置 `limits.confidence.min: 0`。
- **回滚**：`limits.confidence.min: 0`（不过滤）或 `0.55`（回到 2026-12-29 口径）。

## 修订（2026-12-31，RQ-23 VerificationPack 与验证预算）

- `limits.verification.contextPackMaxChars` 缺省 32,000 → **64,000**。依据（历史 AACR full139 网关三轮的 634 个可重建 VerificationPack 离线模拟，不重跑模型/judge）：超限时改为优先保留候选锚定 hunk/关键事实并按候选置信度选 hunk，32k 下截断 26/25/28；48k 下 3/6/3；64k 下 0/0/0。平均 pack 约 21.3k 字符，64k 仅影响极少数超长 pack，token 增量很小。
- `buildVerificationPack` 超限路径优先候选行覆盖/最近 hunk（候选按严重度/置信度排序），单个超大 hunk 截取候选行附近窗口；fast path（未超限）保持原字节输出。
- Phase 6 工具预算正式纳入 `toolBudgetPerCandidate` / `toolBudgetPerCandidateHighRisk`（高风险：riskClass=High、高风险类别/规则前缀、P0–P1；deep 候选按 2/3 次累计），并与 shard/PR 预算取更小值；预算耗尽前（剩余 ≤20% 且 ≤2 次）通过 `agent.steer()` 注入收敛提示，硬耗尽行为不变（默认 KEEP 并审计 `budgetExhausted=true`）。

