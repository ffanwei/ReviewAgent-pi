# 高可信离线联合分析：conf>=0.6 + 类别/严重度 + Phase 6 验证（2026-12-31）

> 数据：AACR full139 三轮（gateway nofilter）+ CRB noskip 三轮；全部复用既有官方 judge 输出与 audit 的 `verification.verdicts`，**不重跑模型/judge**。
> 口径：AACR 精确率=命中参考意见的 finding 占比，B=2PR/(P+R)；CRB 为 core profile 候选口径（candidate→finding 近似映射，未映射低相似候选仍按原脚本保留）。未匹配到 verdict 的 finding 视为 `unverified`，不满足 `pass`。

## verdict 覆盖

| 集/轮 | verdict matched | findings | unverified |
|---|---:|---:|---:|
| AACR r1 | 785 | 830 | 45 |
| AACR r2 | 787 | 835 | 48 |
| AACR r3 | 794 | 843 | 49 |
| CRB r1 | 553 | 585 | 32 |
| CRB r2 | 540 | 573 | 33 |
| CRB r3 | 541 | 577 | 36 |

## 规则组合（三轮均值）

| 规则 | AACR P/R/B | AACR findings/轮 | CRB core P/R/F1/F2 | CRB findings/轮 |
|---|---|---:|---|---:|
| 不过滤（基线） | 32.9/38.1/35.3 | 836.0 | 22.2/74.5/34.2/50.6 | 578.3 |
| conf>=0.6 | 34.9/26.4/30.1 | 540.7 | 28.4/61.8/39.0/50.1 | 379.0 |
| conf>=0.6 + pass | 35.1/25.4/29.5 | 511.0 | 29.3/59.9/39.4/49.6 | 355.0 |
| conf>=0.6 + pass + sal>=0.30 | 37.3/23.0/28.5 | 434.3 | 34.0/58.9/43.1/51.3 | 299.7 |
| conf>=0.6 + pass + sal>=0.40 | 39.4/19.9/26.4 | 354.3 | 37.5/52.8/43.8/48.7 | 242.3 |
| conf>=0.6 + pass + sal>=0.50 | 40.5/15.9/22.8 | 279.3 | 42.9/47.0/44.8/46.1 | 190.0 |
| conf>=0.6 + pass + 非P3可读维护 | 40.3/20.6/27.3 | 354.0 | 35.5/54.4/43.0/49.2 | 265.7 |
| conf>=0.6 + pass + 非可读维护(全severity) | 41.6/18.6/25.7 | 320.0 | 35.2/49.0/40.9/45.4 | 237.3 |
| conf>=0.6 + pass + 非可读维护 + sal>=0.30 | 41.8/18.3/25.5 | 314.3 | 35.9/48.7/41.3/45.5 | 231.3 |
| conf>=0.6 + pass + 非可读维护 + sal>=0.40 | 41.7/17.0/24.2 | 295.3 | 37.2/45.6/40.9/43.6 | 208.3 |
| conf>=0.6 + pass + 非可读维护 + sal>=0.50 | 41.7/14.4/21.4 | 253.3 | 42.3/41.6/41.9/41.7 | 168.0 |
| conf>=0.6 + pass + 非可读维护 + sal>=0.40 + reasonCode=none | 42.7/15.8/23.0 | 269.0 | 38.5/44.5/41.2/43.1 | 195.0 |
| conf>=0.6 + pass + 非可读维护 + sal>=0.40 + 非style_nit/generic/low_salience/dup | 42.7/15.8/23.0 | 269.0 | 38.5/44.5/41.2/43.1 | 195.0 |
| conf>=0.6 + pass + 非P3可读维护 + sal>=0.40 | 40.7/18.9/25.8 | 324.7 | 37.6/50.9/43.2/47.5 | 233.0 |
| conf>=0.7 + pass + 非可读维护 + sal>=0.40 | 44.9/11.9/18.8 | 193.3 | 47.3/33.3/39.1/35.4 | 118.3 |
| conf>=0.6 + 非可读维护（无验证器） | 40.7/20.1/26.8 | 349.0 | 33.7/51.1/40.6/46.3 | 259.7 |
| pass + sal>=0.50 + 非可读维护（无conf） | 39.8/16.0/22.8 | 295.3 | 37.4/46.4/41.4/44.3 | 214.0 |

## AACR 各置信度档 verdict 诊断（三轮合并）

| 区间 | findings | has verdict | pass 率 | mean salience | pass 命中率 | fail 命中率 | top reasonCode |
|---|---:|---:|---:|---:|---:|---:|---|
| <0.4 | 10 | 90% | 100% | 0.24 | 33.3% | 0.0% | [('low_salience', 4), ('style_nit', 2)] |
| 0.4-0.5 | 209 | 98% | 100% | 0.30 | 28.9% | 0.0% | [('low_salience', 90), ('style_nit', 40)] |
| 0.5-0.6 | 667 | 93% | 100% | 0.37 | 29.4% | 0.0% | [('none', 234), ('low_salience', 227)] |
| 0.6-0.7 | 605 | 93% | 100% | 0.44 | 29.7% | 0.0% | [('none', 314), ('low_salience', 119)] |
| 0.7-0.8 | 437 | 92% | 100% | 0.50 | 35.8% | 0.0% | [('none', 254), ('style_nit', 65)] |
| 0.8-0.9 | 433 | 99% | 100% | 0.59 | 40.0% | 0.0% | [('none', 297), ('style_nit', 65)] |
| 0.9+ | 147 | 98% | 100% | 0.64 | 39.6% | 0.0% | [('none', 95), ('style_nit', 32)] |

## CRB 各置信度档 verdict 诊断（三轮合并）

| 区间 | findings | has verdict | pass 率 | mean salience | top reasonCode |
|---|---:|---:|---:|---:|---|
| <0.4 | 10 | 100% | 100% | 0.28 | [('low_salience', 5), ('duplicate_root_cause', 2)] |
| 0.4-0.5 | 108 | 100% | 100% | 0.34 | [('low_salience', 48), ('none', 32)] |
| 0.5-0.6 | 480 | 94% | 100% | 0.40 | [('none', 223), ('low_salience', 144)] |
| 0.6-0.7 | 491 | 92% | 100% | 0.45 | [('none', 285), ('low_salience', 84)] |
| 0.7-0.8 | 318 | 90% | 100% | 0.50 | [('none', 196), ('low_salience', 39)] |
| 0.8-0.9 | 242 | 99% | 100% | 0.55 | [('none', 159), ('style_nit', 38)] |
| 0.9+ | 86 | 100% | 100% | 0.49 | [('none', 50), ('style_nit', 30)] |

## 说明

- **重要**：匹配到 verdict 的最终 findings 中 `pass` 全部为 true（Phase 6 已在前置把 `pass=false` 候选硬丢）；诊断表的 fail 命中率恒为空。因此 `+ pass` 本质只是排除约 5% 未匹配 verdict 的补漏保持未验证项（AACR 45–49/轮、CRB 32–36/轮，数量恰等于 `findingSelection.unverifiedItems`），当前可用的新信号主要是 `salience` 与 `reasonCode`。
- `pass` 只表示 Phase 6 事实反驳通过；`salience`/`reasonCode` 来自 Phase 6 verdict。当前默认 `findingSelection.dropReasonCodes=[]`，`low_salience`/`style_nit`/`duplicate_root_cause` 并未被丢弃。
- `conf>=0.6 + pass` 会把约 5% 未匹配到 verdict 的 finding（主要是补漏保持未验证项）排除；ACRL/CRB 的 unverified 数量见上表。
- 离线近似：AACR 有官方逐条匹配结果，可直接重算；CRB 仍依赖 candidate→finding 文本映射，且 pin 到 core profile。
