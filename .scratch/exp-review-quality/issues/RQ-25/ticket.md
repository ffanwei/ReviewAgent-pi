# RQ-25（生产降噪）0.6 高可信门控：离线联合分析、误报归因与灰度

- 来源：2026-12-31 生产反馈「`confidence.min=0.5` 误报仍偏多」；要求先跑离线联合分析，其余步骤写入 TODO。
- 目标：在生产 `limits.confidence.min=0.6` 的前提下，用非置信度信号（severity/category、Phase 6 verdict 的 salience/reasonCode、证据门、校准）组成“高可信层级”，让 0.6 以上可信度可验证地更高，尤其是 AACR。

## 第一步：离线联合分析（已完成，2026-12-31）

数据：AACR full139 三轮（gateway nofilter）+ CRB noskip 三轮；不重跑模型/judge；复用 `work/` 既有结果与 audit 的 `verification.verdicts`。
产物：`.scratch/exp-review-quality/research/20261231-high-trust-joint-analysis.{py,md,json}`。

关键结果：
- 最终 findings 中匹配到 verdict 的 `pass` 全为 true（Phase 6 已前置硬丢 `pass=false`）；未匹配 verdict 约 5%（AACR 45–49/轮、CRB 32–36/轮）恰为 `findingSelection.unverifiedItems`（补漏未验证项）。因此 `+pass` 本质只是剔除未验证项，真正可用的新信号是 `salience` / `reasonCode`。
- raw `conf>=0.6`：AACR P34.9 / R26.4 / B30.1（540.7 条/轮）；CRB core P28.4 / R61.8 / F2 50.1（379.0）。
- `conf>=0.6 + pass + 非可读维护`：AACR P40.7 / R20.1 / B26.8（349.0）；CRB P33.7 / R51.1 / F2 46.3（259.7）。
- `conf>=0.6 + pass + 非可读维护 + sal>=0.40`：AACR P41.7 / R17.0 / B24.2（295.3）；CRB P37.2 / R45.6 / F2 43.6（208.3）。
- `conf>=0.6 + pass + 非可读维护 + sal>=0.40 + reasonCode=none`：AACR P42.7 / R15.8 / B23.0（269.0）；CRB P38.5 / R44.5 / F2 43.1（195.0）。
- `conf>=0.7 + pass + 非可读维护 + sal>=0.40`：AACR P44.9 / R11.9 / B18.8（193.3）；CRB P47.3 / R33.3 / F2 35.4（118.3）。
- CRB core F2 最优联合规则：`conf>=0.6 + pass + sal>=0.30` → P34.0 / R58.9 / F1 43.1 / F2 51.3（299.7），高于基线 50.6；但 AACR 同规则 P37.3 / B28.5。
- 2026-12-31 细分（AACR `conf>=0.6`，三轮均值）：P1 非可读维护+reason none P44.0%（108.3 条），P2 同类 P40.7%（146.7），P3 可读/可维护 style_nit P19.3%（83.0） / low_salience P27.8%（42.0）；CRB 对应 P1 非可读维护 none P59.1%（44.0）、P3 可读/可维护 style_nit P14.0%（47.7）。

结论：现有 salience/reasonCode 有增益，但仍不足以让 `conf>=0.6` 达到高可信（AACR 最优约 43–45%，仍有一半以上 judge 未命中）；不能只靠继续抬阈值或现有 verifier 字段，需补生产误报归因与更强校准/证据门。

## 高可信规则 v1（离线验证完成，2026-12-31）

- **H-Strict**：`confidence>=0.6` 且 `has_verdict & pass=true` 且 `reasonCode=none` 且类别不在 {可读性, 可维护, 可维护性} 且 severity ∈ {P0,P1}
- **H-Standard**：同上，severity ∈ {P0,P1,P2}
- 依据：`pass` 在最终 findings 中恒为 true（Phase 6 已前置硬丢 fail），`verified` 仅排除约 5% 补漏 `unverifiedItems`；`salience>=0.4` 在 `reasonCode=none` 下无额外筛选，故 v1 不设 salience 阈值。
- 离线验证（AACR full139 三轮 + CRB noskip 三轮，不重跑模型/judge，按 PR bootstrap 1500 次 + 5 折分组 + 分语言）：详见 `research/20261231-high-trust-rule-v1-validation.{md,json,py}`。
  - H-Strict：AACR P45.7/R7.3/B12.6（116.7 条/轮，P 95%CI [37.6,54.1]；5折 27.9–65.2）；CRB core P59.1/R18.6/F1 28.3/F2 21.5（55.7 条/轮，P CI [45.9,71.0]）。分语言 AACR 波动大（Rust 14.3%、C++ 37.5%、Python 60.9%）。
  - H-Standard：AACR P42.9/R15.5/B22.8（263.3 条/轮，P CI [37.8,48.4]；5折 31.1–56.8）；CRB core P40.0/R43.7/F1 41.7/F2 42.9（185.0 条/轮）。
  - 对照 raw `conf>=0.6`：AACR P34.9（540.7 条/轮）、CRB P28.5/F2 50.1（379 条/轮）：H-Standard 提升 AACR 精度约 +8pp，但 CRB F2 放大代价明显；H-Strict 精度更高但量少/召回低。
  - 结论：规则三轮逐轮方向一致，但 PR/语言/折波动大、AACR 高可信精度仍仅约 43–46%；只能作为候选规则，不能宣称已可靠，必须等生产样本/人工标注验证后再定默认，不要直接替代全部输出。

## 待办（TODO）

- [ ] **TODO-1 生产误报样本归因（BLOCKED / 暂缓，2026-12-31：用户说明生产误报样本无法在这里提供）**：抽取当前生产 `confidence.min=0.5` 输出 100–200 条（覆盖各语言/仓库），标注用户认为的误报；按 confidence/severity/category/readMaint/Phase 6 salience+reasonCode/evidence/language 拆因，统计每类误报占比与真实采纳率。产出：归因表 + 主要误报模式清单。
- [x] **TODO-2 高可信规则 v1 与离线验证（离线部分 2026-12-31 完成；线上验收仍需生产样本）**：结合 TODO-1 与 AACR/CRB 三轮，定义 `trust tier`（至少排除 P3 可读/可维护；P0/P1 非可读维护优先；加入 salience/reasonCode/证据匹配；评估 per-category/per-language 校准）；明确判断标准（例如高可信子集精确率、输出量、B/F2 损失），并做留出集/多轮验证，避免规则过拟合。
- [x] **TODO-3 产品实现实验开关（2026-12-31 实现；验收：单测 11 passed / 全量 1851 passed / typecheck+build / replay 6/6）**：`limits.findingSelection.trustTier` 增加 `off/shadow/enforce`（缺省 off，不改全局默认；benchmark 配置保持 `confidence.min=0`），按 confidence/severity/category/Phase 6 verdict/reasonCode/salience 判定 high/standard，证据接地仅入审计；`enforce` 只作用于 presentation/MCP（`reviews_eval.json`/`reviews_submit.json`/tips），`reviews_all.json` 保持全量；审计顶层 `trustTier` 记录逐条 tier、原因、confidence、salience、verdict、reasonCode、evidence、hidden。
- [ ] **TODO-4 生产小流量灰度**：灰度 `confidence.min=0.6` + 高可信 gate（对照当前默认 0.5），观察用户反馈/误报投诉/采纳率/输出量/延迟；定义成功与回滚条件，按语言/category 监控。
- [ ] **TODO-5 默认收敛与文档**：灰度有效后更新默认配置、`config init` 模板、`PiAgent.example.jsonc`、ADR-0157 修订与测试；无效则进入 TODO-6。
- [x] **TODO-6a evidence grounding 验证与收口（2026-12-31 完成，commit `11415ab`）**：
  - 历史 evidence 离线复算（AACR full139 三轮 + CRB noskip 三轮）：修复提取/行感知/跨文件后，AACR unverified 493→new_diff 35、CRB 338→27；旧 grounded → 新 unverified 为 0；旧 unverified 恢复 grounded 95.1%/92.0%；修复后 grounded/unverified 的精确率差基本消失（AACR 37.9 vs 37.5，CRB 28.2 vs 3.7）。
  - 真实 8 PR 小样本（基准配置）：新提示词 findings 28（旧 r1 25、r2/r3 29/30）；标准格式 evidence 条目 81/87（旧 18/88），全部标准格式 finding 25/28（旧 3/25），新 grounder 28/28 grounded（旧 23 grounded/1 unverified/1 unverifiable）。
  - 8 PR judge 对照（deepseek-v4-pro，22 GT）：新 P39.3/R50.0/B44.0；旧同子集 r1 48.0/54.5/51.1、r2 51.7/68.2/58.8、r3 33.3/45.5/38.5；落在旧三轮波动内，不能判定回退/提升（单轮 8 PR 方差大）。
  - 结论：evidence grounding 保留 `evidence.mode="warn"` 作为 audit/回归监控；**不启用 `drop`，不做基于 unverified 的 severity 降级；Phase 6 参考信号暂缓**。6 个 replay trace 已重录，`pnpm test:replay` 6/6 PASS。
- [ ] **TODO-6 提示词/验证器校准备选（证据门子项见 TODO-6a；剩余 confidence 刻度 / Phase 6 salience 校准未做）**：若现有信号不足，改进 confidence 刻度提示词或 Phase 6 salience/证据判定，做离线+灰度对照；不要盲目把阈值升到 0.65+。

## 验收

- 每个 TODO 有产出文件/数据或代码提交；生产灰度有对照数据与明确是否采纳默认的结论。
