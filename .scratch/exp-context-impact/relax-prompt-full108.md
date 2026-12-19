# 放宽提示词 full108（2026-12-01）

- **分支**：`exp-context-impact`
- **问题**：只放宽提示词的类型 / 来源禁令，能否提升 recall？代价多大？
- **数据**：`iterF91-108` 全 108 条 / 676 GT；50 条 smoke（前 50）+ 58 条续跑（后 58），同一配置、同一放宽提示词、各自 3 轮真实判官；按 per-instance 合并为 108。
- **对照**：matched-108（同 108 条、同 3 轮真实判官）。
- **口径**：`reviews_all.json`（benchmark 判官真源）+ `reviews_tips_zh.json` 离线 tips 投影（产品可见面）。
- **配置**：`~/.PiAgent/benchmark-aacr-v2-relax-prompt-50.json`，digest `a5487a76aeb3`，与 matched-108 完全一致；未动 gate / findingScope / genericReview / 关思考 / 预算。

## 1. 结果

| 口径 | P | R | B | generated | covered GT |
|---|---:|---:|---:|---:|---:|
| matched-108（reviews_all） | 41.29 | 25.05 | 31.18 | 377 | 169.33 |
| 放宽提示词（reviews_all） | **30.12** | **34.02** | **31.95** | 686 | 230.00 |
| Δ | −11.17pp | **+8.97pp** | **+0.77pp** | +309 | +60.67 |
| matched-108（tips 投影） | 42.69 | 22.29 | 29.28 | 335 | 150.67 |
| 放宽提示词（tips 投影） | 36.05 | **28.06** | **31.55** | 467 | 189.67 |
| Δ（tips） | −6.64pp | **+5.77pp** | **+2.27pp** | +132 | +39.00 |

- reviews_all：recall 大幅上升，precision 大幅下降，B 仅微升；新增 309 条 finding 只多 51 个命中，**边际 precision ≈ 16.5%**。
- tips：产品可见面仍有 **R +5.8pp / B +2.3pp**；`genericReview` 丢掉 219 条 P3 风格类，其中 38 条命中 GT、覆盖 21 条唯一 GT，但净覆盖仍 +39。
- 子集异质：smoke50 B **+2.60pp**（32.29→34.89）；rest58 B **−0.90pp**（30.17→29.27）。full B 为正主要靠 smoke50。

## 2. GT 类型（any-round，full 108 / 676 GT）

| 类型 | total | matched | 放宽 | gain | loss |
|---|---:|---:|---:|---:|---:|
| other | 210 | 52 | 67 | 28 | 13 |
| error | 194 | 50 | 60 | 25 | 15 |
| null | 152 | 40 | 43 | 20 | 17 |
| style/doc | 72 | 21 | 26 | 10 | 5 |
| contract | 61 | 15 | 22 | 11 | 4 |
| maintainability | 60 | 6 | 17 | 13 | 2 |
| performance | 60 | 12 | 24 | 16 | 4 |
| test | 57 | 13 | 17 | 7 | 3 |
| concurrency | 48 | 19 | 20 | 5 | 4 |
| resource | 46 | 13 | 18 | 11 | 6 |
| security | 21 | 5 | 9 | 4 | 0 |
| pre-existing | 5 | 1 | 2 | 1 | 0 |
| **合计** |  |  |  | **104** | **45** |

- 召回增益不是风格类单点：other/error/null/perf/contract/maintainability 都有明显新增；风格/测试类（style/doc + test）只解释其中一部分。
- 代价是 **45 条丢失**（base 已覆盖、new 未覆盖），净增约 59 条唯一 GT；生成噪声与判官选择都参与。
- 提示词改动同时去掉了「由本次变更引入或加重」与证伪器的类型判断，因此**不能把召回增益单独归因给「允许报告测试/文档/命名/格式」**；这是本实验最大的未拆分项。

## 3. 生成与成本

| 指标 | matched | 放宽 | Δ |
|---|---:|---:|---:|
| findings 总数 | 377 | 686 | +81.9% |
| P3 | 66 | 277 | +211 |
| 可维护/可读性/可测试性 | 81 | 313 | +232 |
| coverage candidate hunk | 300 | 506 | +206 |
| coverage no-issue hunk | 618 | 492 | −126 |
| coverage not-reached | 1,023 | 943 | −80 |
| 计费 token | 55.96M | 62.15M | +11.1% |
| review 墙钟 | 20,343s | 21,253s | +4.5% |

- 候选变多、no-issue 变少，说明提示词与补漏/证伪门确实更愿意产出意见；代价主要是 P3 风格类。
- 配置未变，成本上升来自生成更多 finding 与 repair/验证请求，不是 gate 或上下文扩大。

## 4. 解释与建议

1. **recall 目标上是正结果**：full 108 R +9.0pp、covered +60.7；tips R +5.8pp。对「召回优先」的场景，这是目前最强的单杠杆。
2. **B / precision 上不是无条件正结果**：full B 仅 +0.8pp，rest58 B 甚至 −0.9pp；新增 finding 的边际 precision 只有 ~16.5%。如果产品以 B 或 precision 为硬门，不能直接设为默认。
3. **建议作为独立 recall 模式（C-12），不设为默认**：保留当前放宽提示词，产品侧以开关/模式暴露；默认仍用当前提示词。
4. **下一刀应拆因**：分别测
   - 只放宽「类型禁令」（保留「引入/加重」）；
   - 只放宽「引入/加重」（保留类型禁令）；
   看哪一项贡献了 error/null/perf/contract 的增益，哪一项只带来 P3 风格噪声。当前 full 结果不能回答这个问题。
5. **tips 口径需要产品决策**：放宽后 219 条 P3 风格类被 `genericReview.suppress` 丢掉，其中 21 条唯一 GT 是产品不可见的；如果产品 recall 是目标，需评估是否调整 suppress 规则（会进一步牺牲产品面 precision）。

## 5. 限制

1. 50 + 58 两次生成合并，不是单次 108 生成；同一配置/提示词，但生成随机性与运行时段不同。full 指标按 per-instance 合并，判官 per-instance 独立。
2. tips 是离线投影（按 finding id 过滤），不是用 tips 文本重新判官；C-11 的结论仍需真实重判。
3. 首次 eval 因系统 Python 缺 `python-dotenv` 静默 mock；已用 `.venv` 重跑，最终 `judge_mock=false`，mock 产物在 `metrics_mock/`。
4. 提示词的多个改动（system / phase5 / phase6 / 两个证伪器 / repair）一起生效，未逐项消融。
5. 判官 3 轮稳定（full hits 逐轮一致），但生成只 1 次；<1pp 的 B 差异不应过度解读。

## 6. 对比 OCR 108

OCR 108 = OCR 91 条 3 轮重评 + missing17 单轮修正判官（`ocr-full-rejudge-20261130` + `20261130-ocr-missing17/..._rejudged.json`），全 108 条 / 676 GT。

| 系统 | P | R | B | generated | covered GT | 总 token |
|---|---:|---:|---:|---:|---:|---:|
| OCR 108 | **32.55** | **37.62** | **34.90** | 684 | **254.33** | 239.10M |
| matched-108 | 41.29 | 25.05 | 31.18 | 377 | 169.33 | 55.96M |
| 放宽提示词 | 30.12 | 34.02 | 31.95 | 686 | 230.00 | 62.15M |

- 相对 OCR：放宽后 **R 差 3.60pp**（matched 差 12.57pp），**B 差 2.95pp**（matched 差 3.72pp），P 由 +8.74pp 变为 **−2.43pp**。
- 召回缺口关闭约 **71%**（12.57→3.60pp）；B 缺口只关闭约 **21%**；precision 回吐约 11pp。
- 生成条数已与 OCR 接近（686 vs 684），但命中少 16 条：OCR 每条 finding 的命中率更高（32.55% vs 30.12%）。
- 成本：总 token **62.15M vs 239.10M（26%）**；非缓存 token 我方 108 条 **6.85M**，OCR 仅 91 条已 **29.81M**。即使放宽后，仍是明显更便宜的系统。

### 6.1 覆盖矩阵（any-round，676 GT）

| | 我方覆盖 | 我方未覆盖 |
|---|---:|---:|
| **OCR 覆盖** | 167 | **100** |
| **OCR 未覆盖** | 68 | 341 |

- OCR-only 从 matched 的 **132** 降到 **100**；ours-only 从 **42** 升到 **68**；both 134→167，neither 379→341。
- 剩余 OCR-only 100 条的类型：other 32、null 31、error 26、style/doc 12、perf 10、resource 10、maintainability 7、contract 6、concurrency 6、test 6、security 4。
- 说明：放宽后已经能在 OCR 也覆盖的 167 条之外，额外抓到 68 条 OCR 漏掉的 GT；但仍有 100 条 OCR 能抓、我方抓不到，且集中在 other/null/error（89/100）。

### 6.2 tips 口径 vs OCR

OCR 没有 tips 投影，下面是「我方产品可见 tips」对「OCR 原始 findings」的跨层对比，不是严格同层；若给 OCR 也套同等的 P3 抑制，其 precision 会升、recall 会降。

| 口径 | P | R | B | generated | covered GT |
|---|---:|---:|---:|---:|---:|
| OCR 原始 | **32.55** | **37.62** | **34.90** | 684 | **254.33** |
| 我方 reviews_all | 30.12 | 34.02 | 31.95 | 686 | 230.00 |
| 我方 tips | **36.05** | 28.06 | 31.55 | 467 | 189.67 |
| matched tips | 42.69 | 22.29 | 29.28 | 335 | 150.67 |

- tips vs OCR：P **+3.50pp**、R **−9.56pp**、B **−3.35pp**、covered −64.7。
- tips vs 我方 reviews_all：P **+5.93pp**、R **−5.96pp**、B **−0.40pp**、covered −40.3；`genericReview` 丢 219 条 finding、21 条唯一 GT。
- tips vs matched tips：P −6.64pp、R **+5.77pp**、B **+2.27pp**、covered +39。
- 相对 OCR 的 R 缺口：matched tips 15.33pp → 放宽 tips 9.56pp（关闭约 38%）；B 缺口 5.62→3.35pp（关闭约 40%）。
- 覆盖矩阵（tips vs OCR any-round）：both 142、OCR-only **125**、tips-only 48、neither 361。tips 的主要损失是 OCR 能抓而我方产品面不显示；剩余 125 条 OCR-only 不是 tips 过滤造成的，而是检测本身没抓到。
- 按 GT 类型（多标签计数）：OCR / reviews_all / tips 分别为 null 65/43/36、other 77/66/55、error 67/60/54、maintainability 17/17/7、style/doc 31/26/18、test 15/17/13。tips 损失最重的是 null、other、error、style/doc 与 maintainability。



## 7. C-13 实现：`limits.promptMode`

- 配置：`"limits": { "promptMode": "default" | "recall" | "recall-neutral" }`，缺省 `"default"`。
- `default`：`SYSTEM_PROMPT`、`PHASE_INSTRUCTIONS`、`independent-verifier`、`coverage-repair`、`coverage-repair-verify` 全部走原字节；默认路径不因本次改动漂移。
- `recall`：只替换 MR 的范围句 / 类型禁令：
  - `RECALL_SYSTEM_PROMPT`（system 的「检视范围与证据锚点」）；
  - `RECALL_PHASE_INSTRUCTIONS`（Phase 5 范围句 + Phase 6 来源判定）；
  - recall 版 `independent-verifier` / `coverage-repair` / `coverage-repair-verify`。
- `recall-neutral`：同样放宽来源，但不禁止也不主动提风格/测试/文档类；smoke50 结果 P 34.27 / R 29.08 / B 31.46，低于 default 与 recall，不采用。见 [recall-neutral-smoke50.md](recall-neutral-smoke50.md)。
- repo / scan 模式不启用 recall 文案。
- 配置模板与 `PiAgent.example.jsonc` 已加该键；`config show` 可看到 `limits.promptMode`。
- 验证：`pnpm --filter @baize/review-pi test` **1481 pass / 1 skipped**；`pnpm build:dist` 通过。
- 注意：`pnpm test:replay` 仍失败，原因是既有 trace 的 system 为 2913 字符、当前默认提示为 3322 字符（`tips-style` 既有漂移，不是本次 promptMode 改动）；需要重录 trace 才能恢复 replay。

## 8. 复算

```bash
cd D:/Project/ReviewAgent-pi
PYTHONIOENCODING=utf-8 python .scratch/exp-context-impact/analyze_relax_full.py
```

产物：

- `evaluation/results/iterF91-108/reviewpi/20261201-relax-prompt-smoke50`
- `evaluation/results/iterF91-108/reviewpi/20261201-relax-prompt-rest58`
- `evaluation/relax-prompt-rest58.log`
- 基线：`evaluation/metrics/iterF91-108-rest58-baseline.json`、`iterF91-108-smoke50-baseline.json`
