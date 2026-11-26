# exp-multifile-recall-M03-stage2-20261124 · 34 条 group-only 与候选去重

> 目的：在冻结的 34 条 6+ 文件子集上，判断 M-03 分组在**不加 repair**时的真实收益，并区分 precision 崩塌是“分组只会多报垃圾”还是“分组有效但重复候选”。
> 结论：**未过滤的 group-only 没过 B 门禁（B 28.5 vs off 29.3，ΔB −0.9pp）；但重复候选是 precision 损失的主因。输出层 ±2 行去重后，单轮确认 B 33.6（+4.3pp vs off），recall 31.2%。11–20 档仍回退，正式 3 轮与全量 91 尚未跑。**

## 运行身份

| 项 | on：group-only | off：M-01 默认 |
|---|---|---|
| run-id | `exp-multifile-recall-M03-stage2-20261124` | `exp-multifile-recall-M03-stage2-off-20261124` |
| review 来源 | 本次新跑，34/34 | 复用 M-01 `m01-default-c5-20261123` 的 34 条 |
| 配置 | `benchmark-aacr-v2-group-only.jsonc` | `benchmark-aacr-v2.jsonc` |
| 分组 | `enabled=true` / directory / maxFilesPerGroup=5 | `enabled=false` |
| repair | off | off |
| 实例并发 | 3（首轮）/ 2（续跑） | 5（M-01） |
| judge | 2 轮（round 3 未完成） | 3 轮独立重评 |
| 样本 | 34 条 / 333 GT（6–10 13 + 11–20 17 + 21+ 4） | 同左 |
| 代码 | `742623b` + group wiring 未提交改动 | 同左 |

> on 的 round 3 因系统内存压力被停止；round 1/2 一致，未补。harness 的 `asyncio.Semaphore` 跨 event loop bug 与规避见讨论归档。

## 未过滤 group-only（2 轮平均）

| 运行 | P | R | B | 覆盖 GT | 生成 | 命中 |
|---|---:|---:|---:|---:|---:|---:|
| group-only | 26.6% | 30.6% | **28.5%** | 102.0 | 346.0 | 92.0 |
| M-01 off | 46.1% | 21.5% | **29.3%** | 71.7 | 131.0 | 60.3 |

- ΔB **−0.9pp**，成对 bootstrap 95% CI −6.0 ~ +4.4pp（5000 次）。
- ΔR +9.1pp，ΔP −19.5pp。
- 分档：6–10 **+5.5pp**；11–20 **−6.0pp**；21+ +2.3pp。
- 机制：136 组（均值 4.0/样本）；candidate hunk 15.8%；not-reached 84.2%；tools/文件 9.42；findings/GT 1.04。
- 结论：**分组确实把 recall 拉起来，但未过滤时 B 不升，不能直接上全量。**

## 成本

| 指标 | group-only | M-01 off | 倍数 | vs OCR 34 条 |
|---|---:|---:|---:|---:|
| 非缓存 token | 6,933,410 | 2,076,404 | **3.34x** | **0.39x** |
| 总 token（含缓存） | 98,703,650 | 26,665,076 | 3.70x | 0.74x |
| 评审耗时求和 | 10,815s | 7,257s | 1.49x | 0.93x |

- 相对自己的单遍基线约 3.3x 非缓存 token；相对 OCR 仍只有 0.39x 非缓存 / 0.74x 含缓存。
- 耗时求和接近 OCR（0.93x）；实例并发与组内并发会影响墙钟，这里只看求和。

## 归因：重复候选

同一批结果里，同一实例、同一文件、同一行/±2 行的候选：

| | 生成意见 | 同行重复 | ±2 行近重复 |
|---|---:|---:|---:|
| off | 131 | **0** | 1 |
| group-only | 346 | **70** | **91** |

- 分组新增的 215 条意见中，约 91 条位置高度重叠；off 单遍几乎没有。
- 说明 precision 崩塌主要不是“低置信度/未接地候选”，而是**同一问题被多个组或多次枚举重复输出**。

## 零模型过滤扫描

方法：judge 的每条生成意见带 `matched_gt_indices`，且逐条判定相互独立；对任意过滤子集可按原顺序重放“新命中”，精确重算 P/R/B。未过滤重放与 round1 完全一致（P 26.9 / R 30.9 / B 28.8）。

扫描维度：confidence 阈值、evidence grounded、同行/±1/±2/±3/±5/文本相似去重、in-diff、severity。

| 过滤 | R1 P | R1 R | R1 B | R2 B | 生成 | 命中 | 覆盖 GT | ΔB vs off |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **±2 行去重（severity 优先）** | 35.2% | 30.0% | **32.4%** | 31.9% | 256 | 90 | 100 | **+3.1pp** |
| 同行去重 | 33.0% | 30.3% | 31.6% | 30.9% | 276 | 91 | 101 | +2.3pp |
| ±2 行去重 + conf≥0.5 | 36.4% | 27.6% | 31.4% | 30.8% | 231 | 84 | 92 | +2.1pp |
| 仅 conf≥0.5 | 27.4% | 28.5% | 28.0% | 27.4% | 317 | 87 | 95 | −1.3pp |
| 仅 grounded | 28.2% | 22.5% | 25.0% | 25.0% | 241 | 68 | 75 | −4.3pp |
| in-diff | 27.3% | 30.9% | 29.0% | 28.4% | 341 | 93 | 103 | −0.3pp |

- **去重是唯一同时保 recall、把 B 拉起来的过滤器**；confidence/grounded/in-diff 单独使用都不够。
- grounded 过滤删掉 103 条 `unverified`，但其中含大量真 GT，recall 掉 8pp，说明“未接地”不能当 false positive 代理。

## 过滤后真实 judge 确认（1 轮）

| arm | 生成 | 命中 | 覆盖 GT | P | R | B | ΔB vs off |
|---|---:|---:|---:|---:|---:|---:|---:|
| **±2 行去重（severity 优先）** | 256 | 93 | 104 | **36.3%** | **31.2%** | **33.6%** | **+4.3pp** |
| 同行去重 | 276 | 93 | 102 | 33.7% | 30.6% | 32.1% | +2.8pp |

±2 行去重分档：

| 档位 | P/R/B | 生成 | 命中 | 覆盖 GT | off B | ΔB |
|---|---|---:|---:|---:|---:|---:|
| 6–10 | 48.1 / 42.9 / **45.3** | 81 | 39 | 45 | 30.0 | **+15.3pp** |
| 11–20 | 30.6 / 22.9 / **26.2** | 121 | 37 | 40 | 29.6 | **−3.4pp** |
| 21+ | 31.5 / 35.8 / **33.5** | 54 | 17 | 19 | 26.9 | +6.7pp |

- 真实 B 比离线预测高（33.6 vs 32.4），属于 judge 采样漂移；方向一致。
- 去重后覆盖 GT 104，不低于未过滤的 103，说明删掉的重复候选几乎不承载独立 GT。

## 11–20 回退归因

详见 `analyze-11-20-cause.md`；核心结论：

- **81% 的 hunk 在 5 文件组**（515/636），这些组只把 **11.3%** 的 hunk 变成 candidate；3–4 文件组是 20–24%。
- 5 文件组承载 **123/175（70%）的 GT**，只覆盖 22 条（17.9%）；对照 6–10 的 5 文件组，candidate 率 21.1%、GT 覆盖 33.3%。
- 分组把 candidate GT 从 56 提到 77，只多覆盖 **6** 条；candidate 内 GT 命中率从 51.8% 降到 45.5%。candidate 扩了，但新增 candidate 大多没有 GT。
- **61.2% 的组零命中**；18 个 1–2 文件小组产出 29 条意见只覆盖 4 条 GT。
- FreeCAD 一个文件丢 6 条 GT（off 一条宽口径 finding 命中 6 条），单独约 −1.0pp；去掉它 11–20 仍 −5pp。
- 38 条 ±2 行重复（24%）；去重后 B 26.2（止血 +2.6pp），仍低于 off 3.4pp。
- 多出来的量主要是可靠性（+64）和可维护（+15）；P1/P2 precision 也下降，不是只有 P3 噪声。

**解释**：11–20 不是“分组只会多报垃圾”，而是“5 文件组没有把每文件覆盖做起来 + GT 密度低”。分组增加了 candidate 与输出，但新增输出大多落在 GT-free hunk；precision 下降快于 recall 上升。

**下一步优先实验**：先验证分组键，结果是否定的——同质/混合 d2 的 5 文件组产出没有一致差异；directory2 会把 11–20 组数从 66 拉到 99、1 文件组 12→44；language 与当前接近；diff-order 更混合。因此不改 keyMode，直接试 `maxFilesPerGroup=4`（同实例配对：5 文件组 candidate 10.2%/GT 覆盖 13.8%，3–4 文件组 22.4%/34.9%）。OCR 的 10 只是硬上限：它 11–20 实际平均 3.23 文件/组、62.3% 组 ≤3；我们 55.2% 的组正好是 5。再处理 1–2 文件小组；保留去重，不先加 repair/confidence 门。

## 判读

1. **M-03 未过滤形态不达标**：B 28.5 对 off 29.3，ΔB −0.9pp，CI 跨 0，不能直接进全量。
2. **分组的 recall 收益真实**，但被重复候选的 precision 损失抵消；重复集中在同文件 ±2 行。
3. **输出层 ±2 行去重（severity→confidence）** 是目前最好的产品形态：B 33.6，+4.3pp vs off，+5.1pp vs 未过滤 group-only。
4. **precision 仍低于 off**（36.3 vs 46.1，−9.8pp），M-04 原定“precision 回退 ≤2pp”门禁仍未满足；需要决定是修改门禁为“B 提升 + recall 提升”，还是继续做 precision。
5. **11–20 档仍回退**（−3.4pp），是当前最明确的残留问题；全量 91 前必须先解释或修复，否则会稀释整体收益。
6. confidence/grounded 不是 precision 的解药；M-04 的 repair 也不承担 precision 职责。

## 限制

- on 只有 2 轮 judge，过滤 arm 只有 1 轮；off 为 3 轮。正式 3 轮口径未完成。
- 34 条子集、333 GT；21+ 仅 4 条，分档结论噪声大。
- 去重规则在**本子集**上未伤 recall；可能误删相邻但不同的问题，全量需复核。
- 去重尚未进产品代码；当前只是结果目录上的后处理实验。
- 代码含未提交 group wiring；off review 复用 M-01，代码树相同但非同一次运行。

## 产物

- `stage2-report.{json,md}`：未过滤 group-only vs off，含分档、成本、逐样本
- `filter-sweep.{json,md}`：零模型过滤扫描全表与分布
- `filtered-judge.{json,md}`：两个过滤 arm 的真实 judge 确认与分档
- `analyze-11-20.md` / `analyze-11-20.json`：11–20 逐实例与档位机制
- `analyze-11-20-groups.md` / `analyze-11-20-groups.json`：GT-hunk 状态、组大小产出
- `analyze-11-20-cause.md`：11–20 回退的归因报告
- `sweep_filters.mjs` / `build_filtered_results.mjs` / `analyze_filtered_judge.mjs` / `analyze_stage2.mjs` / `analyze_11_20.mjs` / `analyze_11_20_groups.mjs`

复现：

```bash
# 零模型扫描
node bench/experiments/exp-multifile-recall-M03-stage2-20261124/sweep_filters.mjs

# 生成过滤结果目录
node bench/experiments/exp-multifile-recall-M03-stage2-20261124/build_filtered_results.mjs

# 过滤后 judge（外部 harness，1 轮）
cd D:/Project/bench/aacr-bench/evaluation
JUDGE_CONCURRENCY=2 ./.venv/Scripts/python.exe run_smoke.py \
  --run-id exp-multifile-recall-M03-stage2-filt-window2sev-20261124 \
  --dataset D:/Project/ReviewAgent-pi/bench/aacr-bench-v2/configs/iterF91-multifile34.jsonl \
  --baseline D:/Project/ReviewAgent-pi/bench/aacr-bench-v2/metrics/configs/iterF91-baseline.json \
  --skip-review --eval-rounds 1

# 汇总
node bench/experiments/exp-multifile-recall-M03-stage2-20261124/analyze_filtered_judge.mjs
```

## 下一步

1. **产品化去重**：在最终 findings 合并/输出阶段加入同文件 ±2 行去重（保留 severity 高、再 confidence 高），审计记录被删 ID 与理由。
2. **解释 11–20 回退**：看组数/组键、重复率、每组的有效 finding 与 GT 命中；可能需要调整 `maxFilesPerGroup` 或组键。
3. **正式口径**：过滤形态补 3 轮 judge；全量 91 条回归，确认 B 不回退 >2pp。
4. **M-04**：repair 只在需要 no-issue 账本时再开；不要用它背 precision。
