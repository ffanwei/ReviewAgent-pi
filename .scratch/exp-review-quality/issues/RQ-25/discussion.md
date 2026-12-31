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
