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
