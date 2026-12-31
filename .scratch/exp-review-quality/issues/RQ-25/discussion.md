# RQ-25 讨论

## 2026-12-31 · 第一步离线联合分析（conf>=0.6 + 类别 + Phase 6 verdict）

- 背景：用户反馈生产 `confidence.min=0.5` 仍误报偏多；按上一轮结论先做离线联合分析，其余写入 TODO。
- 方法：复用 AACR full139 三轮（gateway nofilter）与 CRB noskip 三轮的官方 judge 结果 + audit `verification.verdicts`；按 `(file,line,title)` 映射 finding↔verdict（AACR 785/830、787/835、794/843；CRB 553/585、540/573、541/577），未匹配项全部对应 `findingSelection.unverifiedItems`（补漏未验证）；不重跑模型/judge。CRB 仍为 candidate→finding 近似映射的 core profile。
- 关键发现：最终 findings 的 matched verdict `pass` 全为 true（Phase 6 已前置硬丢 fail），`+pass` 只剔除约 5% 未验证项；可用的新信号是 `salience` 与 `reasonCode`。
- 结果（三轮均值）：
  - raw `conf>=0.6`：AACR P34.9/R26.4/B30.1（540.7 条/轮）；CRB core P28.4/R61.8/F2 50.1（379.0）。
  - `conf>=0.6 + pass + 非可读维护`：AACR P40.7/R20.1（349.0）；CRB P33.7/R51.1/F2 46.3（259.7）。
  - `conf>=0.6 + pass + 非可读维护 + sal>=0.40`：AACR P41.7/R17.0（295.3）；CRB P37.2/R45.6/F2 43.6（208.3）。
  - `conf>=0.6 + pass + 非可读维护 + sal>=0.40 + reasonCode=none`：AACR P42.7/R15.8（269.0）；CRB P38.5/R44.5/F2 43.1（195.0）。
  - `conf>=0.7 + pass + 非可读维护 + sal>=0.40`：AACR P44.9/R11.9（193.3）；CRB P47.3/R33.3/F2 35.4（118.3）。
  - CRB core F2 最优联合规则 `conf>=0.6 + pass + sal>=0.30`：P34.0/R58.9/F1 43.1/F2 51.3（299.7）。
  - AACR `conf>=0.6` 细分：P1 非可读维护+reason none P44.0%（108.3 条）、P2 同类 P40.7%（146.7）、P3 可读/可维护 style_nit P19.3%（83.0）/low_salience P27.8%（42.0）；CRB P1 非可读维护 none P59.1%。
- 结论：salience/reasonCode + 类别排除能提升 0.6 档精确率（AACR +5.8~7.8pp），但 AACR 最优仍只有 43–45%，现有信号不足以把 0.6 以上定义为“高可信”；下一步先做生产误报样本归因（TODO-1），再设计规则 v1/实验开关/灰度，不要继续盲抬置信度阈值。
- 产物：`.scratch/exp-review-quality/research/20261231-high-trust-joint-analysis.{py,md,json}`；任务待办见 `ticket.md`。

## 2026-12-31 · 生产误报样本暂缓

- 用户说明：生产误报样本无法在这里提供，TODO-1「生产误报样本归因」先暂缓；没有生产样本前不做依赖用户反馈的阈值/规则验收。
- 影响：TODO-2 的线上相关验收、TODO-4 生产灰度前需要生产样本或线上反馈；TODO-3 的实验开关可离线实现但上线验证仍需样本；TODO-6 的离线提示词/验证器校准不依赖生产样本，如继续推进可先做离线部分。
- 任务状态改为 BLOCKED（等待生产误报样本或线上反馈入口）。

## 2026-12-31 · 高可信规则 v1 制定与离线验证

- 规则：
  - **H-Strict**：`confidence>=0.6` 且 `has_verdict & pass=true` 且 `reasonCode=none` 且类别不在 {可读性, 可维护, 可维护性} 且 severity ∈ {P0,P1}
  - **H-Standard**：同上，severity ∈ {P0,P1,P2}
  - `salience>=0.4` 在 reasonCode=none 下无额外筛选；`verified` 只排除约 5% 补漏未验证项（最终 findings 的 matched verdict 全为 pass=true）。
- 离线验证（不重跑模型/judge；PR 聚类 bootstrap 1500 次；AACR 按语言分层 5 折按 PR 分组，同 PR 三轮同折）：
  - H-Strict：AACR P45.7/R7.3/B12.6，116.7 条/轮，P 95%CI [37.6,54.1]，5 折 P 27.9–65.2；CRB core P59.1/R18.6/F1 28.3/F2 21.5，55.7 条/轮，P CI [45.9,71.0]。
  - H-Standard：AACR P42.9/R15.5/B22.8，263.3 条/轮，P CI [37.8,48.4]，5 折 P 31.1–56.8；CRB core P40.0/R43.7/F1 41.7/F2 42.9，185.0 条/轮。
  - 对照 raw conf>=0.6：AACR P34.9/R26.4/B30.1（540.7 条/轮）；CRB P28.5/R61.8/F2 50.1（379.0 条/轮）。无 reasonCode 门敏感性：AACR P41.9（303.7）/CRB P38.6/F2 44.3（206.0），说明 reasonCode=none 有正向贡献。
  - AACR 分语言（H-Standard）：C++ P37.1（47.7 条/轮）、Rust P26.9（8.7）、TypeScript P39.6（48.0）、Python P48.6（37.0）、PHP P75.0（4.0，小样本）；H-Strict Rust 仅 14.3%。
- 结论：三轮逐轮方向一致且规则增益存在，但 PR 级/分语言波动大，AACR 高可信精度仍约 43–46%，不能自称“高可信已可靠”；规则只能作为候选，待生产样本/人工标注验证后再定默认，不能直接替代全部输出。TODO-2 离线部分完成。
- 产物：`.scratch/exp-review-quality/research/20261231-high-trust-rule-v1-validation.{py,md,json}`。

## 2026-12-31 · AACR vs CRB 语言分层诊断

- 数据：AACR full139 三轮 + CRB noskip 三轮；不重跑模型/judge。CRB 13 条 `language=null` 按 diff 扩展名推断（Discourse 10→Ruby、sentry 2→Python/混合、keycloak 1→Java）。
- 语言组成：AACR 10 语言（C16/C++24/C#8/Go16/Java20/JS8/PHP5/Python18/Rust5/TS19）；CRB 5 语言（TS10/Go10/Java10/Python10/Ruby10）。共享仅 Go/Java/Python/TypeScript（AACR 73/139 PR、CRB 40/50 PR）；AACR 独有 66 PR(47.5%)、CRB 独有 Ruby 10 PR(20%)。
- 语言组成不是主因：共享语言池化 AACR P/R/B 33.3/40.1/36.4（全量 32.9/38.1/35.3）、CRB core 22.0/75.0/50.6（全量 22.1/74.5/50.6）；AACR 按 CRB 共享语言 PR 重加权 33.6/40.7/36.5。
- 置信度刻度无语言偏移：各语言均置信度约 0.60–0.68；AUC 差异大：AACR 0.515(Java)–0.657(Python)，Rust 0.38（5 PR，反向）；CRB 0.614(Java)–0.727(Go)/0.762(Ruby)。低→高置信度精确率：AACR Java 30.4→25.8、Rust 25.8→17.5（反向）、Go 38.1→43.2（平）、Python 16.5→38.5、TS 27.3→37.4；CRB 共享语言 10–13→18–35（Ruby 8.1→30.5）。
- 高可信规则：H-Standard AACR 各语言 ΔP 均正（+4.2~+24.1pp），但绝对值 Rust26.9/C++37.1/TS39.6/Go45.5/Python48.6；CRB 各语言 32.7–44.9（ΔP +14.6~+20.8）。H-Strict AACR Python60.9/Go51.2/Java51.5，但 Rust14.3（−5.5pp）与 C++37.5 低；CRB 55.2–64.3。小语种样本（Rust5/C#8/PHP5，CRB 每语言10）不足以定阈值。
- 结构：Java 在两集 P3（46.0 vs 46.3%）与可读维护（41.9 vs 41.5%）几乎相同但置信度方向不同；Rust 可读维护54.1%、reasonCode=none 仅38.7%；CRB Ruby 无专门语言规则文本但 AUC .762/H-Strict P55.3。
- 结论：语言组成解释力小，benchmark GT/judge 差异为主；但语言是置信度过滤的重要分层维度。高可信规则保持全局 H-Standard/H-Strict，语言仅作分层报告/监控；不要从 5–10 PR 小语种拟合阈值；AACR Java/Rust/Go 不应仅凭 confidence 升为高可信；若要分语言阈值仅考虑 Python/TS 等样本足且方向一致的语言。
- 产物：`.scratch/exp-review-quality/research/20261231-language-stratified-diagnostic.{py,md,json}`。

## 2026-12-31 · P0 离线规则模拟（通道/抑制/高可信分层）

- 数据与口径：AACR full139 三轮 + CRB noskip 三轮，复用 judge 结果/audit，不重跑模型；三轮均值；CRB 为 core profile candidate 近似口径。当前生产默认：`confidence.min=0.5`、`genericReview.suppress=[P3 可读性/可维护]`；tips/MCP 生效，reviews_en/stdout 只受 confidence 门。
- 结果（AACR / CRB core）：
  - 生产默认 tips/MCP（conf>=0.5 + 抑制P3可读维护）：P/R/B 37.9/28.3/32.4，530.7 条/轮；CRB P/R/F1/F2 27.8/66.7/39.3/52.1，414.0 条/轮（与 P0-A 相同）。
  - 生产默认 reviews_en/stdout（conf>=0.5 未抑制）：AACR 33.3/35.2/34.2（763.0 条/轮）；CRB 23.3/72.6/35.2/51.0（539.0 条/轮）。
  - P0-A 全通道抑制 P3 可读维护（conf0.5 不变）：相对 reviews_en/stdout，AACR P +4.6pp、B −1.8、输出 −232.3 条/轮（−30%）；CRB P +4.5pp、F2 +1.1pp、输出 −125.0 条/轮（−23%）。对当前 tips/MCP 无变化。
  - P0-A+ 全通道抑制全部可读维护：相对 P0-A AACR P +0.9/B −1.0/−44.7 条；CRB P −0.3/F2 −3.2，不建议扩大。
  - 全通道 conf>=0.6 + 抑制P3可读维护：AACR 39.7/21.6/28.0（383.3 条/轮）；CRB 34.1/56.3/42.4/49.8（288.3 条/轮）。
  - P0-B H-Standard：AACR 42.9/15.5/22.8（263.3 条/轮）；CRB 39.9/43.7/41.7/42.9（185.0 条/轮）。
  - P0-C H-Strict：AACR 45.7/7.3/12.6（116.7 条/轮）；CRB 59.4/18.6/28.3/21.5（55.7 条/轮）。
  - H-Wide（P0–P3，仅排除P3可读维护）：AACR 41.6/17.5/24.6（295.0）；CRB 39.3/50.6/44.2/47.8（219.0）。
- 结论：先确认生产误报来自哪个通道；若来自 reviews_en/stdout，P0-A 是低风险止血（AACR/CRB 精度均 +4.5pp 左右、输出减 23–30%）；若来自 tips/MCP，P0-A 无变化，只能在 H-Standard/H-Strict 分层或阈值中取舍。H-Standard/H-Strict 仅作分层候选，不替代全部输出、不直接改默认；语言仍只作监控维度。
- 产物：`.scratch/exp-review-quality/research/20261231-p0-offline-rule-simulation.{py,md,json}`。

## 2026-12-31 · 通道口径修正（生产 = MCP submit，评测 = eval）

- 用户澄清：生产上报走 MCP submit（`reviews_submit.json`），评测读取 `reviews_eval.json`，上报产物是 `reviews_submit.json`。
- 代码核对（`packages/review-pi/src/cli/submit-document.ts`、`delivery.ts`）：`reviews_eval.json` = 本地过滤视图（genericReview + 置信度 + 严重级，`code` 不可读仍保留）；`reviews_submit.json` = 实际逐文件 MCP 投递集，另排除源码行不可读/片外等，是 eval 的子集（`excluded[]` 可解释差集）；`reviews_all.json` 为全量。生产按当前默认过滤规则即为：`conf>=0.5` + `genericReview` 抑制 `P3 可读性/可维护`。
- 重新解读 P0 模拟：
  - 生产基线（eval/submit 代理）为原 tips/MCP 行：AACR P/R/B 37.9/28.3/32.4（530.7 条/轮），CRB core P/R/F1/F2 27.8/66.7/39.3/52.1（414.0 条/轮）。
  - 原 reviews_en/stdout 行（conf>=0.5 未抑制，AACR 33.3/35.2/34.2、CRB 23.3/72.6/35.2/51.0）不是生产 MCP 通道，仅作本地英文输出对照。
  - **P0-A 不是生产方案**：它仅把 genericReview 抑制扩到英文 findings/stdout，生产 MCP/eval 输出零变化。
  - 生产可见选项（相对生产上报代理）：`conf>=0.6 + 抑制P3可读维护` AACR P +1.8/B −4.4/输出 −147.4 条/轮、CRB P +6.3/F2 −2.3/输出 −125.7；H-Standard AACR P +5.0/B −9.6/输出 −267.4、CRB P +12.1/F2 −9.2/输出 −229.0；H-Strict AACR P +7.8/B −19.8/输出 −414.0、CRB P +31.6/F2 −30.6/输出 −358.3；H-Wide AACR P +3.7/B −7.8/输出 −235.7、CRB P +11.5/F2 −4.3/输出 −195.0。
  - P0-A+（抑制全部可读维护，生产可见）相对生产代理 AACR P +0.9/B −1.0、CRB P −0.3/F2 −3.2，收益很小且有回退，不建议。
- 代理局限：benchmark 的 findings/audit 不含 MCP 实际投递排除（源码行不可读、片外等），上表是对 eval/submit 过滤语义的近似（近似上界）；实际 submit 精确率需线上 submit 回执或生产样本复核。
- 后续优先级调整：不再推进 P0-A；生产可见方向只剩 ①高可信分层（H-Standard/H-Strict/H-Wide 作主列表/标签候选，不直接替代全部输出）②`confidence.min` 0.5→0.6 的阈值取舍 ③新信号/证据门（TODO-6 离线可先做）或等待生产样本（TODO-1 仍 BLOCKED）。
- 产物已同步更新：`.scratch/exp-review-quality/research/20261231-p0-offline-rule-simulation.{py,md,json}`。

## 2026-12-31 · 默认配置残余 FP 归因 + 约束型规则搜索

- 目标：生产期望“尽可能保持 B 的情况下少误报”；以默认基线（`conf>=0.5` + 抑制 P3 可读/可维护）为基准，先做残余 FP 归因，再搜索满足 `ΔAACR B >= -0.5pp` 且 `ΔCRB core F2 >= -0.5pp` 的追加规则。
- 数据与口径：AACR full139 三轮 + CRB noskip 三轮，复用官方 judge/audit；离线重放 evidence grounding（同 `evidence-grounding.ts` 规则，head side，minMatchChars=30）与启发式近重复标记。CRB 归因行为判定项级映射子集（380.3/轮，官方 candidate-level findings 417.7/轮），规则指标仍用官方候选口径。
- 默认基线：AACR 537.0 条/轮、P37.6/R28.4/B32.3、FP 335/轮；CRB core P27.7/R66.9/F2 52.1（candidate-level findings 417.7/轮；归因 FP 275.3/轮）。
- 残余 FP 归因（轮均）：
  - 置信度：AACR FP 占比 0.5–0.6 30.7%、0.6–0.7 28.0%、>=0.7 41.3%；CRB 37.3%/34.1%/28.6%。高置信难例（conf>=0.7+reason none+非可读维护+有 verdict+已接地）AACR 133.0 条/轮、P50.4、FP66.0（19.7%）；CRB 85.3 条/轮、P52.0、FP41.0（14.9%）。
  - 证据：ungrounded（unverified）AACR 164.3 条/轮、P28.0、FP118.3（35.3%）；CRB 112.7 条/轮、P17.8、FP92.7（33.7%）；grounded P 42.3/31.9。
  - 近重复嫌疑：AACR 34.7 条/轮、P22.1、FP27.0（8.1%）；CRB 19.0、P22.8、FP14.7（5.3%）。
  - 残余可读/可维护（P0–P2）：AACR 44.7 条/轮、P29.1、FP31.7（9.5%）；CRB 29.7、P31.5、FP20.3（7.4%）。
  - reasonCode：AACR `none` 224.3 FP（67.0%）、low_salience 46.7（13.9%，P42.4 反而高于基线）、duplicate_root_cause 25.7（7.7%，P27.4）、无 verdict 31.3（9.4%）；CRB `none` 174.3（63.3%）、low_salience 55.0（20.0%，P11.8）、无 verdict 25.7（9.3%）、duplicate_root_cause 12.0（4.4%）、style_nit/generic 8.3（3.0%）。
  - CRB 的 P3 残余 P12.1（FP 60.3，21.9%）、可测试性 P15.3（FP 59.0，21.4%）；AACR 对应可测试性 P11.5（FP18.0，5.4%）。跨集合信号方向不一致（尤其 low_salience）。
- 约束型规则搜索（48 个候选，默认基线之上追加）：
  - 点估计通过 12 个；收益较大的：`drop TESTABILITY*`（AACR FP −7.3/轮、CRB FP −17.7/轮；ΔB +0.1、ΔF2 0.0）、`drop MAINTAINABILITY*`（−14.7/−10.0；ΔB −0.4、ΔF2 +0.1）、`drop style_nit/generic_advice`（−6.7/−8.3；ΔB −0.4、ΔF2 0.0）、`drop 证据 unverifiable`（−6.0/−3.0；ΔB −0.1、ΔF2 −0.3）、`drop TESTABILITY* + 证据 unverifiable + DOC*`（−15.7/−22.0；ΔB −0.0、ΔF2 −0.2）。
  - PR 聚类配对 bootstrap（1500 次，再要求 95%CI 下界不低于 −0.5pp）后仅 4 个稳健通过：`drop rule DOC*`、`drop 可读性类`、`drop rule READABILITY*`、`drop rule STYLE*`，但 FP 仅减少约 0.3–2.3 条/轮；`TESTABILITY*` CRB F2 CI 下界 −0.72 略超，`MAINTAINABILITY*`/`style_nit` AACR B CI 下界约 −0.62~−0.68 不足。
  - 硬删证据 unverified：FP 大降（AACR −118.3、CRB −92.7）但丢 TP 过多（ΔB −3.7、ΔF2 −4.1），不可做硬门；删 unverified 且 conf<0.7（ΔB −1.6/ΔF2 −0.6）也超约束。
- 结论：默认配置残余 FP 的高置信/已验证占比高；现有特征在约束下没有“大幅减 FP 且稳健保 B”的规则，只有极小规则（DOC/可读性/STYLE/READABILITY）稳健但量小。证据 unverified 是强 FP 信号但只能用于排序/分层/校准或生成侧降噪，不宜硬过滤。下一步建议：把 `TESTABILITY*`/`DOC*` 等作为候选小规则 shadow 验证；重点做证据门与生成侧降噪（TODO-6），以及生产 submit 反馈闭环；不改默认。
- 产物：`.scratch/exp-review-quality/research/20261231-default-residual-fp-attribution.{py,md,json}`。

## 2026-12-31 · Severity 校准离线实验

- 目的：评估只改 severity 标签（不删除 finding）的校准规则；B/F2/召回不变，观察高严重级（P0/P1）精度、严重级加权 FP 成本（P0=4/P1=3/P2=2/P3=1）与加权精确率。
- 数据：复用默认基线行（AACR full139 三轮 + CRB noskip 三轮，无重跑）；AACR finding 级，CRB core 判定项映射子集。
- 默认基线：AACR P0 11.3条/轮 P52.9、P1 133.3 P40.8、P2 329.0 P36.7、P3 63.3 P33.2；高严重级 144.7条/轮 P41.7 FP84.3/轮；weighted_precision 38.5，weighted_fp 717.3/轮。CRB P0 1.7 P20.0、P1 60.3 P52.5、P2 246.0 P26.2、P3 72.3 P12.0；高严重级 62.0条/轮 P51.6 FP30.0/轮；weighted_precision 31.1，weighted_fp 518.3/轮。
- 高严重级 FP 来源：AACR P0/P1 中 unverified 证据 P29.1（FP30.0/轮）vs grounded P47.0；无 verdict P22.7（FP5.7）；duplicate_root_cause P28.0（FP12.0）；可测试性 P11.1（FP5.3）。CRB unverified P31.2（FP11.0）vs grounded P58.7；无 verdict P15.0（FP5.7）；安全 P28.1（FP7.7）。
- 主要规则效果（AACR / CRB，高严重级 ΔFP 为每轮均值，ΔTP 为三轮合计）：
  - 证据 unverified → 降一级：高严重级 FP −30.0/−11.0，高严重级 TP −37/−15（约 −12.3/−5.0 条/轮），weighted P 38.5→40.4（+1.9）/31.1→32.5（+1.4）。
  - 价值类 reasonCode（style/generic→P3；low_salience/dup→降一级）：FP −12.7/−2.3，TP −14/−3，weighted P +0.1/+0.9。
  - 无 verdict → 降一级：FP −5.7/−5.7，TP −5/−3，weighted P +0.4/+0.7。
  - 可测试性类别 → 最高 P2：FP −5.3/−0.7，TP −2/−1，weighted P +0.2/+0.0。
  - 组合（价值类 + unverified + 无 verdict 降一级）：FP −39.0/−14.3，TP −50/−17（约 −16.7/−5.7 条/轮），weighted P +1.8/+2.4。
  - 过激规则（P0/P1 有任一信任缺口 → 最高 P2）：FP −48.3/−20.7，但 TP −68/−32（约 −22.7/−10.7 条/轮），CRB weighted P −0.2，不建议。
- 结论：证据 unverified 是 severity 校准最强单信号；价值类 reasonCode/无 verdict/可测试性类别为低成本补充；P0/P1 统一按信任缺口压到 P2 过于激进。校准不减少总 FP、不改变 B/F2，只改善高严重级误报与排序可信度；上线前需确认权重/rubric 并 shadow/灰度。
- 产物：`.scratch/exp-review-quality/research/20261231-severity-calibration-offline.{py,md,json}`。

## 2026-12-31 · evidence unverified 原因分析

- 数据：默认配置行中 `grounding=unverified` 的 findings（AACR 493 条 / 164.3 每轮 P28.0；CRB 338 条 / 112.7 每轮 P17.8）；按产品同规则重放 grounding 后，对 evidence 做清理/反引号提取/跨文件检索的启发式归因（非人工逐条审核）。
- 归因结果（AACR / CRB 占比）：
  - `format_extraction`（清理后代码其实存在于 finding head 文件，但原 evidence 是中文说明+反引号/无标准 `path:line —` 前缀/行前缀导致接地函数无法匹配）：85.2% / 78.7%。
  - `cross_file_exists`（代码存在于 evidence 引用的其他文件；产品接地只读 finding 所在文件）：6.9% / 7.7%。
  - `cross_file_code_not_found`：3.7% / 3.0%；`code_not_found`：2.2% / 5.3%；`old_or_diff_context`：1.4% / 4.4%；`prose_only`：0.6% / 0.9%。
- 结论：绝大多数 unverified 不是模型编造代码，而是 evidence 格式混合/中文说明/反引号/行前缀/跨文件引用导致接地函数假阴性；真正清理后仍找不到代码的仅约 2–5%（且含 diff 旧行、改写、路径/版本差异，不能直接等同 hallucination）。各归因队列 P 均低（约 18–29%），仍可作为弱信号，但不应把 unverified 直接理解为“编造”。
- 建议：若把 grounding 用于 severity 降级/过滤，先修复/规范 evidence 提取（去反引号/中文说明、支持 cited file 跨文件核对、处理短代码 token），再重算 unverified 精确率与 severity 校准；不要把当前 unverified 分布直接当作事实错误。
- 产物：`.scratch/exp-review-quality/research/20261231-unverified-evidence-causes.{py,md,json}`。

## 2026-12-31 · 修复 evidence grounding 提取与跨文件处理

- 修改 `packages/review-pi/src/gate/evidence-grounding.ts`：
  - 引用解析支持 `path:line —` / `path:line: ` / `path:line ` / `line N:`；解析出 citedPath；
  - 新增宽容候选提取：保留 strict segments 同时提取反引号/代码块、去掉中文说明后的代码 span、常见 diff/hunk/行号前缀；
  - 代码判定增加关键字识别，反引号短代码（如 `exit 0`）可按短代码候选匹配；
  - `groundFindingEvidence` 新增可选 `{file, readFile}`：跨文件引用优先读取 cited file；被引用文件不可读时记 `unverifiable`（而非 `unverified`）；同文件行为保持原口径；
  - `candidate-gate.ts` 的 `groundCandidate` 传入 candidate.file 与 `options.fileText` 作为 readFile。
- 默认 `evidence.mode="warn"` 未改，仍只统计不拦截；修复后可重新评估是否启用 drop/severity 降级。
- 测试：`evidence-grounding.test.ts` 14 tests、`candidate-gate.test.ts` 25 tests 通过；typecheck、build 通过；全量测试此前 157 files / 1835 passed / 1 skipped。

## 2026-12-31 · 证据核验完善：行感知匹配（#2）+ 提示词证据格式（#1）

- #2 行感知匹配（`packages/review-pi/src/gate/evidence-grounding.ts`）：
  - 解析 evidence 的 `citedLine` / `citedEndLine`（支持 `path:line —`、`path:line-range —`、`line N:`）；
  - 目标文件按行归一化，引用行 ±5 行窗口优先匹配，跨文件 citedPath 同样按 cited file 行号定位；
  - 带行号的短片段（≤ minMatchChars）只接受引用行附近命中，防止 `exit 0` 等通用片段在文件任意位置误判 grounded；长片段（可能跨行/被拼接/行号偏差）仍回退全文件前缀窗口匹配；
  - 新增 4 条单测（短片段近行命中/远处同名未命中、长片段回退、多行范围结束行），`evidence-grounding.test.ts` 18 tests 通过。
- #1 提示词证据格式（`packages/review-pi/src/loop/system-prompt.ts`、`phases.ts`）：
  - 两份系统提示新增「证据格式（evidence）」段：统一 `<仓库相对路径>:<行号>[-<结束行>] — <逐字复制的代码片段>`；
  - MR 明确要求复制应用本次变更后（head 侧）文件原文、行号用当前文件真实 1-based 行号、不要引用 diff 已删除旧代码；SCAN 要求从仓库文件原文复制；
  - 代码片段不得改写/概括/翻译/混入中文说明，解释放 description；一条 evidence 一段连续代码，多处拆多条；
  - Finding 字段说明、Schema 检查清单、MR/SCAN 完整示例中的 evidence 同步改为纯原文代码格式；
  - `system-prompt.test.ts`、`phases.test.ts` 增加格式断言；默认 `evidence.mode=warn` 未改。
- 影响提示：系统提示与 Phase 5 指令字节变化，依赖旧 prompt 的 replay trace 需要重录后再跑 replay 验证（见记忆规则）；本次未改 skill-pass 提示（既有字节冻结）。
- 验证：targeted 4 files / 78 tests 通过；typecheck、build 通过；全量测试随后复跑。

- 全量测试复跑：157 files / 1843 passed / 1 skipped；typecheck、build 通过。

## 2026-12-31 · 历史 evidence 新接地规则离线复算

- 目的：不调用模型/judge，用历史默认配置行（AACR full139 三轮 finding 级 1611 行 + CRB noskip 三轮 core 判定项 1141 行）比较旧接地重放与新版编译产物 `evidence-grounding.js`（minMatchChars=30）；同时给出 `new_full`（readFile 可读任意 head 侧文件）与 `new_diff`（只允许 PR diff 内文件，贴近生产 `buildEvidenceFileReader`）两种口径。
- 结果：
  - AACR：unverified old 493（164.3/轮）→ new_full 24（8.0/轮）/ new_diff 35（11.7/轮）；old unverified 中 469/493（95.1%）恢复 grounded（full）、455/493（92.3%）diff-only 也 grounded；old grounded 1095 条无一（0）变 unverified（full/diff）。
  - CRB：unverified old 338（112.7/轮）→ new_full/new_diff 27（9.0/轮）；311/338（92.0%）恢复 grounded；old grounded 791 条无一（0）变 unverified。
  - 精确率：新恢复 grounded cohort P 较低（AACR 27.5%、CRB 19.0%）；修复后 new_full grounded P AACR 37.9% vs unverified 37.5%（n=24），CRB 28.2% vs 3.7%（n=27）。旧 grounded/unverified 的明显 P 差（42.3 vs 28.0；31.9 vs 17.8）基本消失。
  - severity 校准复算：`证据 unverified → 降一级` 的高严重级 FP 收益从 old AACR −30.0/轮、CRB −11.0/轮，缩到 new_full AACR −1.0 / CRB 0.0、new_diff AACR −3.3 / CRB 0.0；行级 drop unverified 丢弃量从 old 164.3/轮（AACR）、112.7/轮（CRB）降到 new_diff 11.7、9.0/轮。
- 结论：多数历史 unverified 确为格式/提取假阴性；#2/#1 修复方向有效，且在三轮历史数据上未观察到旧 grounded 误杀。修复后 evidence unverified 不再是强 FP 信号，此前基于旧 unverified 的 `drop unverified`/severity 降级收益不能沿用；默认 `evidence.mode=warn` 保持。本复算不含 #1 提示词变更的生成侧影响（历史 evidence 仍为旧提示词产物）。
- 产物：`.scratch/exp-review-quality/research/20261231-evidence-grounding-recompute.{py,mjs,md,json}`。

## 2026-12-31 · 剩余 unverified 发现与归因

- 复算后剩余 unverified（去重 finding）：AACR new_full 24 条（TP 9 / FP 15）、new_diff 35 条（TP 10 / FP 25）；CRB new_full/new_diff 均 26 条（TP 1 / FP 25，对应行级 27 行因 1 条重复变体）。
- 共同特征：几乎所有剩余 evidence 都是**中文描述/符号列举/测试覆盖描述/行号引用**，没有逐字复制 head 侧连续代码片段；少数内嵌代码样片段也多为改写、省略号、diff 增删行（如 `hunk 删除行`、`+ "F",`、`properties: { - taskId, + ulid ... }`）或已删除旧代码/config 旧值，不属于新接地规则可核对范围。旧 grounded→新 unverified 为 0，说明行感知收紧未造成误杀。
- 分布：AACR new_full 剩余 24 条以 P2 为主（16）且集中在可维护/可靠性（9/10）；new_diff 多出的 11 条主要来自 diff-only 不可读的跨文件/旧代码引用（P0/P1 多）。CRB 26 条中可测试性 12、可靠性 8，TEST*/TESTABILITY 规则占多数，且几乎全为 FP；new_full 与 new_diff 完全一致。
- 结论：剩余 unverified 不代表模型编造，主要是模型未按“原文代码片段”格式提供证据（多为描述性意见/测试覆盖/旧 diff 代码）；这类意见在修复后已很少（AACR diff-only 11.7 条/轮、CRB 9.0 条/轮），且 CRB 剩余几乎全为 FP，但 AACR 仍有少量 TP，暂不宜作为硬过滤依据。完整清单见复算报告附录与 JSON `remaining_unverified`。

## 2026-12-31 · 真实小样本验证 #1 提示词证据格式

- 样本：8 个 AACR PR（browser-use/ComfyUI/immich/cline/spring-ai-alibaba/keycloak/gofr/bitcoin），使用与旧 full139 r1 相同的基准配置 `aacr-v21-gateway-v41-full139-nofilter.jsonc`，新版 worktree `review-pi` 真实调用生成模型，不改 `evidence.mode=warn`，未跑 judge。
- 结果（new prompt vs 同 8 PR old r1）：findings 28 vs 25（旧 r2/r3 为 29/30，量级正常）；evidence 条目 87 vs 88。
  - 标准 `<path>:<line> — 逐字代码>` 条目：new 81/87（93.1%），old 18/88（20.5%）；old 另有 53 条为英文/中文混合 body（`ref_body_contains_cjk`）。
  - 全部 evidence 均为标准格式的 finding：new 25/28；old 3/25。无标准格式的 finding：new 3/28（prose evidence 仍靠内联代码/backtick 抽取命中）。
  - 新 grounder：new 28/28 grounded；old 23 grounded / 1 unverified / 1 unverifiable（说明旧提示词下模型也大体有可核对证据，只是格式混合）。
  - 新 nonstandard 样例：`第 9 行：\`private int priority...\``、`新侧第 3 行改为 \`go 1.22.7\``、`src/validation.cpp:3769 ...` 描述式 evidence（仍可 grounded）。
- 另一次探索运行误用 product-default 配置（testFiles.skip=false 等）导致 findings 44 vs old 25，已废弃；已用基准配置重跑并采用上述结果。
- 结论：#1 提示词格式规范有效（标准格式比例显著提升、无必填证据缺失、无 grounded 丢失），小样本未见输出收缩；但未做 judge，不能据此断言 P/R/B/F2 不变。产物：`research/20261231-prompt-evidence-smoke-analysis-baselinecfg.{md,json}`、`research/20261231-prompt-evidence-smoke-analysis.py`。

## 2026-12-31 · 重录 replay trace 并验证 test:replay

- 因 #1 提示词（系统提示 + Phase 5 证据格式）字节变化，全部 6 个 replay trace 重录：
  - 5 个 canned 场景（core-no-finding / core-single-finding / reporting-single-finding / rule-skill-single-finding / shard-two-file）用 `run.mjs record` canned 语料重录，记录期自检全部通过；`core-no-finding` 保持 expect findings=0。
  - `large-mr` 用真网关重录（`--upstream-timeout-ms 900000`，`deepseek-v4.1-flash`）：36 interactions（35 review + 1 oneshot），exit=0，耗时约 226s；按 `expect-from-run.mjs` 更新场景 expect（findings 82、tips/MCP 路径 9 文件）；`once` 自检 PASS。
  - 首次探索对 `core-no-finding` 走真网关得到 1 finding，属于场景语义不符，已回退并用 canned 重录恢复零 finding。
- 全量 `pnpm test:replay`：6/6 PASS（core-no-finding / core-single-finding / large-mr / reporting-single-finding / rule-skill-single-finding / shard-two-file）。
- 改动文件：`packages/review-pi/testdata/traces/*.json` 与 `scripts/offline-replay/scenarios/large-mr.json`（仅测试/回放资产，未提交）。

## 2026-12-31 · 8-PR 提示词小样本 judge 对照

- 对 `20261231-prompt-evidence-smoke-baselinecfg` 的 8 个 PR，用同 baseline 配置、同 judge 模型 `deepseek-v4-pro`、同 v2.1 参考子集（22 条参考评论）跑 1 轮 judge；旧对照为 full139 r1/r2/r3 的同一 8 PR 子集。
- 结果：新提示词 smoke P 39.3 / R 50.0 / B 44.0（findings 28、命中 11、覆盖 11/22）；旧同子集 r1 48.0/54.5/51.1、r2 51.7/68.2/58.8、r3 33.3/45.5/38.5。
- 新结果低于旧 r1（P −8.7pp、R −4.5pp、B −7.1pp），但仍落在旧三轮同子集波动区间（B 38.5–58.8）内；8 PR 单轮 judge 方差大，不能判定为提示词回退，也不能证明质量提升。证据格式规范提升已在 smoke analysis 确认。
- 产物：`research/20261231-prompt-evidence-smoke-judge-compare.{py,md,json}`；新 judge metrics 在 `work/aacr/results/v2_1/reviewpi/20261231-prompt-evidence-smoke-baselinecfg/metrics_claude_20261231_140821.json`（work gitignored）。


## 2026-12-31 · TODO-6a 证据门子项收口

- 结论：保留 `evidence.mode="warn"` 作为 audit/回归监控，不启用 `drop`、不做基于 unverified 的 severity 降级、Phase 6 参考暂缓；相关代码、提示词、replay trace 与离线/小样本/judge 分析已提交（commit `11415ab`）。
- 后续推进：TODO-3 产品实验开关（presentation/MCP 路径、默认 shadow/off），等待 TODO-1 生产样本复验高可信层级。

## 2026-12-31 · TODO-3 实验开关实现

- 配置：`limits.findingSelection.trustTier`，缺省 `mode="off"`；缺省阈值对应 H-Standard（conf>=0.6、P0–P2、排除可读性/可维护、requireVerified、allowedReasonCodes=none、minSalience=0）；H-Strict 可配 `severities=["P0","P1"]`。`requireVerified` 且 Phase 6 未启用时 fail-open。
- 行为：`shadow` 只写审计；`enforce` 仅在呈现层/MCP 隐藏 standard（`reviews_eval.json`、`reviews_submit.json`、tips/MCP），`reviews_all.json` 保持全量；证据接地状态只记录进审计，不参与判定。
- 审计：顶层 `trustTier` 记录 total/high/standard/hidden 与逐条 items（tier/reasons/confidence/salience/verdict/reasonCode/evidence/hidden）。
- 验收：单测 11 passed（含 off/shadow/enforce、配置解析、reasons、证据状态合并）；typecheck/build 通过；全量 1851 passed | 1 skipped；replay 6/6 PASS。
