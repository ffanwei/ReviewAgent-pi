# CRB precision · phase6-refute-ranked 首轮诊断（2026-12-23）

> 诊断对象：CRB P 50 PR 实验臂 `work/arms/tier-precision-phase6-refute` vs 基线 `work/arms/tier-precision`，官方判分 `work/official-phase6-refute-p` vs `work/official-tier-precision`（judge deepseek-v4-pro）。
> 本次诊断全部基于已落盘产物（`evaluations.json`、`reviews_all.json`、`reviews_shadow_selected.json`、`audit/*.json`、session JSONL 中的 `VerificationPack` 与 `llm.response` usage），**未新增模型调用**。

## 1. 总体差异

- 官方 core：baseline `P 31.5 / R 58.9 / F1 41.1 / F2 50.2`（TP93/FP202/FN65）→ 实验 `P 35.0 / R 60.8 / F1 44.4 / F2 53.0`（TP96/FP178/FN62）。
- 按 per-PR 唯一 golden 对齐（all 口径）：matched golden 97→100（gained 17 / lost 14）；core 口径 lost 13 / gained 16（差 1 条非 core：lost 中的 speculative 与 gained 中的 style 各 1 条）。
- 生成候选：baseline findings 334 + rejections 62 = 396；实验 findings 305 + rejections 64 = 369（原始候选 −27，−6.8%）。Sentry-greptile#5（24→20）、calcom#14740（11→12）、calcom#14943（3→2）等生成集合本身已变化。
- 逐 PR 贡献：TP 净增最大的为 keycloak#36880（+3）、sentry#94376（+2）、calcom#10967（+2）；TP 净减最大的为 calcom#14740（−2）、calcom#14943（−2），sentry#67876、grafana#90939、grafana#94942、calcom#8087 等各 −1。

## 2. Lost TP（14 条，core 13 条）归因

| 归因 | 条数（core / all） | 明细 |
|---|---:|---|
| Phase 6 / 候选后置拦截丢弃（候选在 VerificationPack 中存在，但未出现在最终 findings） | 5 / 5 | calcom#14740 `sendAddGuestsEmails` 传原始 guests（2 条候选）；calcom#14943 `retryCount > 1` 删除条件不限 method；discourse commit 4f8aed2 `postMessage targetOrigin`（同一条候选同时覆盖 targetOrigin 与 referer XSS 两个 golden）；grafana#94942 `pkg/expr/sql/db.go` 占位实现（3 条候选） |
| 候选保留，但 judge 判为 FP / claim 漂移 / golden 重复匹配 | 4 / 4 | calcom#10967：同一 `EventManager.ts:119` 候选保留但未判 TP（被列入 FP）；discourse d1c6918：record_for_host 与迁移归一化被拆成候选，分别匹配到其他 golden，原“迁移原始值未归一化”golden 落空；sentry#67876：保留候选匹配到同义重复 golden 的另一条；grafana#90939：保留候选只覆盖 double-check 半边，error-handling 半边 golden 落空 |
| 生成阶段未产出对应候选（不在 VerificationPack 中） | 4 / 5 | sentry-greptile#5 analytics-before-flag；calcom#14740 空字符串初始数组校验；calcom#14943 retryCount 并发覆盖；calcom#22532 硬编码 en-US locale；calcom#8087 try/catch import（Low speculative，非 core） |

结论：core lost 13 = 后置拦截 5 + 保留未匹配 4 + 生成未产出 4。**约 1/3 的 core lost 来自后置核验/拦截（含 Phase 6 硬驳回），而不是纯采样波动**。

后置拦截的 4 个 run：

- calcom#14740：pack 20 → findings 12（dropped 8）；`rejections`：VERIFICATION_FAILED 2、OUT_OF_SCOPE 6。两条发送邮件候选均在 dropped 列表（落盘审计没有逐候选 verdict 原因，无法区分具体属于哪类拒绝）。
- calcom#14943：pack 3 → findings 2（dropped 1）；`rejections`：VERIFICATION_FAILED 1（唯一 dropped 即删除条件候选）。
- discourse 4f8aed2：pack 19 → findings 18（dropped 1）；`rejections`：VERIFICATION_FAILED 1（唯一 dropped 即 embed 候选，覆盖两个 golden）。
- grafana#94942：pack 4 → findings 1（dropped 3）；`rejections`：VERIFICATION_FAILED 3（均为 DB stub 相关）。
- 这 4 个 run 的 `verification.budgetExhausted` 均为 true；但全部 50 个 run 中 40 个为 true，不能单独把原因归到预算耗尽。4 个 run 的 `contextTruncated` 均为 false。

## 3. 候选拦截结构

| | baseline | 实验 |
|---|---:|---:|
| 原始候选（findings + rejections） | 396 | 369 |
| 最终 findings | 334 | 305 |
| VERIFICATION_FAILED | 23 | 48 |
| OUT_OF_SCOPE | 27 | 15 |
| DUPLICATE_ID | 12 | 1 |
| 合计 rejections | 62 | 64 |

新 Phase 6 把 `VERIFICATION_FAILED` 从 23 条提高到 48 条（+25，约 2.1×），同时 `OUT_OF_SCOPE` 与 `DUPLICATE_ID` 减少；总 rejections 基本持平（62→64）。**新增硬驳回是否是净收益，取决于其中 FP/TP 比例；至少 5 条 core lost TP 卡在这里。**

## 4. Shadow 选择层 / enforce 预估

- shadow 选择 305→297，drop 8 条：`style_nit` 4、`generic_advice` 4，全部为 P3 低置信（0.35–0.88）；按官方标签与实验结果对齐，**8 条均为 FP，0 条 TP**（8 个 run 各 1 条）。
- 若直接 `mode=enforce`（其余默认参数不变）且判分标签不变：core P 35.0→约 36.1（+1.1pp）、R 60.8 不变、F2 53.0→约 53.5；all P 36.0→约 37.0。距离 core P≥40 仍差约 4pp。
- 以 TP96 不变计算，core P=40 需要 FP 从 178 降到 ≤144（需再砍 ≈34 条 FP）；当前 shadow 只砍了 8 条。**enforce 默认配置单独不足以达标。**
- 逐 finding 的 `salience` / `score` 没有落盘（只有 `droppedItems` 的 8 条带 score），因此无法离线仿真 minSalience / maxPerPr 阈值对 TP/FP 的影响；需要先在审计或实验输出中持久化逐候选 verdict 理由与 salience，或做小样本重跑。

## 5. Token / 时长与 Phase 6 成本

- 总 token：43,829,446 → 48,359,414（+4,529,968，+10.3%）。
- Phase 6 注入的 token（session `llm.response` 按 phase 汇总）：**7,695,300，占实验总 token 15.9%**，相当于基线的 **+17.6%**；其余阶段 40,673,514 vs 基线 43,829,446（**−7.2%**，独立采样波动）。本窗口实测净 +10.3% 低于 Phase 6 自身开销，是因为非 Phase 6 生成恰好更省 token。
- 8 个 PR 单 PR 增幅 >+50%（top 8 合计 baseline 7.12M → 12.39M，+5.27M）；其中 Phase 6 贡献 +1.71M（32%），非 Phase 6 阶段贡献 +3.57M（68%，other/base=1.50）。另有 27/50 个 PR token 低于基线，整体单 PR 方差很大。

| PR | baseline token | 实验 token | 倍数 | Phase 6 token | Phase 6 占实验 | 非 Phase 6 / baseline |
|---|---:|---:|---:|---:|---:|---:|
| sentry#95633 | 295,044 | 633,233 | 2.15× | 211,340 | 33.4% | 1.43× |
| calcom#22532 | 1,186,946 | 2,523,886 | 2.13× | 249,974 | 9.9% | 1.92× |
| grafana#80329 | 117,111 | 230,206 | 1.97× | 47,410 | 20.6% | 1.56× |
| sentry#94376 | 253,050 | 434,142 | 1.72× | 150,396 | 34.6% | 1.12× |
| discourse 060cda7 | 780,712 | 1,334,694 | 1.71× | 255,162 | 19.1% | 1.38× |
| keycloak#37038 | 2,808,226 | 4,591,061 | 1.63× | 193,518 | 4.2% | 1.57× |
| calcom#10967 | 1,354,938 | 2,144,793 | 1.58× | 493,258 | 23.0% | 1.22× |
| keycloak#36880 | 323,111 | 499,876 | 1.55× | 105,982 | 21.2% | 1.22× |

- 结论：**单 PR 增幅 >+50% 主要来自 Phase 5/整体生成采样波动（大 PR、多 shard），Phase 6 只占约 1/3；但 Phase 6 平均开销约 +17.6% baseline，若生产要求总 token ≤+15%，仅靠总预算不够，需要压 Phase 6 或加生成侧护栏。**

## 6. Phase 6 核验执行情况

- `verification.candidates` 369：light 3（0.8%）、deep 366（99.2%）；绝大多数候选走 deep。
- `toolCalls` 748 / `toolBudget` 872；`budgetExhausted` 40/50 run（80%）；`contextTruncated` 6/50 run。
- `contextTruncated` 的 6 个 run 中 lost TP 0 / gained TP 1，未见截断直接导致 TP 丢失；budget 分组：40 个 budgetExhausted run lost 12 / gained 17，10 个未耗尽 run lost 2 / gained 0。
- 未发现 timeout / parse failure（Phase 6 `parseFail` 0）；所有 run 最终都有 findings/审计。

## 7. 诊断结论与下一步建议

1. **优先修复可观测性再调策略**：当前审计不落盘逐候选 `verdict/reasonCode/salience/counterEvidence`，导致无法判断 5 条 core lost 是 `wrong_claim`、`not_introduced`、`out_of_hunk` 还是其他；建议先补审计持久化（实验开关下），再决定硬驳回保护/降级策略。
2. **enforce 单独不够**：默认 shadow 只去掉 8 条 FP（core P +1.1pp），要到 P40 需要再砍 ≈34 条 FP；在无 salience 落盘前不建议直接全量 enforce。可先用 10–12 个分层 PR（包含 4 个后置拦截 run + top token 异常 PR + 正常 PR）做小样本阈值实验。
3. **硬驳回需保护高价值候选**：5 条 core lost 对应候选均有明确 golden；其中 3 个 run（calcom#14943、discourse 4f8aed2、grafana#94942）的全部 dropped 为 `VERIFICATION_FAILED`，calcom#14740 的 8 条 dropped 中有 2 条 `VERIFICATION_FAILED` + 6 条 `OUT_OF_SCOPE`（无法逐条对号）；rescue 策略应覆盖 `out_of_hunk`/`not_introduced`/`evidence_insufficient` 与高置信/高风险候选，而不是一刀切 `pass=false` 硬丢。
4. **Token 护栏要双向**：Phase 6 平均约 +17.6% baseline，且 light 层几乎未触发（3/369）；若压总成本可调 L0 条件或动态预算，同时单 PR token 尾差主要由生成采样驱动，需考虑生成侧上限或接受与基线配对评估。
