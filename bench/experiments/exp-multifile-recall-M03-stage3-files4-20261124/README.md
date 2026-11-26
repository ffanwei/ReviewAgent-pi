# exp-multifile-recall-M03-stage3-files4-20261124 · maxFilesPerGroup=4

> 目的：Stage 2 发现 11–20 的 5 文件组 candidate 率只有 11.3%，而 3–4 文件组约 20–24%。本实验只把 `maxFilesPerGroup` 从 5 改成 4，验证“消除 5 文件组”能否修复 11–20 回退。
> 结论：**cap4 生效，但没有修复质量，反而更贵。** files4 B 26.2 vs files5 28.5（Δ −2.2pp，CI −5.6 ~ +1.2）；11–20 B 22.9，仍比 off 低 6.7pp。11–20 candidate 只从 14.0% 升到 16.2%，recall 反而略降。**不应把 cap4 作为默认。**

## 运行身份

| 项 | 值 |
|---|---|
| run-id | `exp-multifile-recall-M03-stage3-files4-20261124` |
| 配置 | `benchmark-aacr-v2-group-only-files4.jsonc`（仅 `maxFilesPerGroup` 5→4） |
| 分组 | directory / maxGroupChars 120k / maxGroups 16 / repair off |
| 样本 | 34 条 / 333 GT |
| review 并发 | 2（首轮）/ 1（补 typescript-go） |
| judge | round 1：分 9 块（4/4/…/2），每块独立进程、`JUDGE_CONCURRENCY=1`，最后合并；round 2 未跑 |
| 代码 | `742623b` + group wiring 未提交改动 |

> 分块 judge 是为绕开系统内存回收：整轮连续跑会在写 metrics 前被杀。分块后每块落盘，最多损失一块。

## 质量（round 1）

| 运行 | P | R | B | 覆盖 GT | 生成 | 命中 |
|---|---:|---:|---:|---:|---:|---:|
| files4 | 23.5% | 29.7% | **26.2%** | 99 | 375 | 88 |
| files5（2 轮） | 26.6% | 30.6% | **28.5%** | 102 | 346 | 92 |
| off（3 轮） | 46.1% | 21.5% | **29.3%** | 71.7 | 131 | 60.3 |
| files4 + ±2 去重（重放） | 28.4% | 27.0% | 27.7% | 90 | 278 | 79 |

- files4 vs off：ΔB **−3.1pp**，95% CI −8.3 ~ +2.6pp。
- files4 vs files5：ΔB **−2.2pp**，95% CI −5.6 ~ +1.2pp。
- 去重也救不回来：27.7 仍低于 files5 未过滤的 28.5。

## 分档

| 档位 | files4 B | files5 B | off B | files4 ΔB vs off | 去重后 B |
|---|---:|---:|---:|---:|---:|
| 6–10 | 32.3% | 35.5% | 30.0% | +2.2pp | 34.2% |
| 11–20 | 22.9% | 23.6% | 29.6% | **−6.7pp** | 22.9% |
| 21+ | 25.6% | 29.1% | 26.9% | −1.3pp | 31.0% |

- 三档都没有超过 files5；11–20 仍是最大缺口。

## 机制与成本

| 指标 | files4 | files5 | 倍数/差值 |
|---|---:|---:|---:|
| 组数 | 160 | 136 | 1.18x |
| 5 文件组 | 0 | 70 | — |
| 4 文件组 | 95 | 11 | — |
| candidate hunk | 17.0% | 15.8% | +1.2pp |
| not-reached hunk | 83.0% | 84.2% | −1.2pp |
| tools / 文件 | 11.19 | 9.42 | 1.19x |
| findings | 375 | 346 | 1.08x |
| ±2 行重复 | 98 | 91 | +7 |
| 非缓存 token | 8,135,263 | 6,933,410 | **1.17x** |
| 总 token | 113,921,375 | 98,703,650 | 1.15x |
| 耗时求和 | 11,924s | 10,815s | 1.10x |

11–20 的 candidate 率：

| | files4 | files5 |
|---|---:|---:|
| 组数 | 80 | 67 |
| candidate | **16.2%** | **14.0%** |

- 只提升 2.2pp，远低于旧 3–4 文件组观察到的 20–24%；说明“组更小”本身不是产出提升的充分条件。
- files4 多出 18% 组、17% token、8% findings，但 recall 从 30.6% 降到 29.7%。

## 结论

1. **cap4 没有修复 11–20**：B 22.9，仍比 off 低 6.7pp；candidate 只 +2.2pp，recall 未升。
2. **之前“3–4 文件组更好”是选择性/混杂**：现有 3–4 文件组的构成与 cap4 新拆出的 4 文件组不同；不能把组大小当因果。
3. **cap4 成本更高**：组数 +18%、非缓存 token +17%、耗时 +10%，质量还略降；不作为默认。
4. **去重仍必要但不够**：files4 + 去重 B 27.7，仍低于 files5 未过滤 28.5。
5. 下一步不应继续调组大小；应转向：
   - 组内每文件/每 hunk 的枚举与输出纪律（M-04 的真正形态）；
   - 或语义分组（OCR 式）在同等组大小下提高组内相关性；
   - 保留 ±2 行去重作为独立后处理。

## 限制

- files4 只有 **1 轮 judge**；files5 2 轮、off 3 轮。B 的 CI 跨 0，但成本/机制证据足以否决 cap4 作为默认。
- judge 分 9 块独立进程后合并 eval_res；每块内 judge 逻辑与整轮一致。
- 代码含未提交 group wiring；files4 与 files5 同一代码树。

## 产物

- `stage3-report.{json,md}`：质量、分档、机制、成本、去重
- `judge-chunks/`：9 个块数据集、块 metrics、manifest
- `merge_judge_chunks.mjs` / `analyze_stage3.mjs`
- `runs/files4/`：34 条结果、合并 metrics、块 metrics、审计摘要、manifest
