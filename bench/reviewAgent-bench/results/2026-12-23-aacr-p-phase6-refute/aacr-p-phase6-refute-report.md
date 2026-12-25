# AACR-Bench v2 · precision · phase6-refute-ranked shadow 补测归档（2026-12-23）

> 口径：AACR-Bench v2 iterF91-108（main 39 + small69 69 = 108），模型 `tencent/deepseek-v4.1-flash`（`stripModelPrefix=false`），`reviewPriority.mr=precision`，`testFiles.skip=true`，split 5 文件/片、maxShards=15；单 rep、单判官 `deepseek-v4-pro`（thinking disabled / max_tokens 8000）、`--eval-rounds 1`。
> 实验开关：`limits.priorityExperiment=phase6-refute-ranked` + `limits.findingSelection={ enabled: true, mode: "shadow" }`；其余同 2026-12-19 AACR precision 基线。
> 配置模板：`configs/aacr-phase6-refute-precision-dsv41.jsonc`；基线归档：`results/2026-12-19-aacr-tier-dsv41/`（precision 臂）。
> 官方 eval 读取 `reviews_all.json`（全量 findings）；`findingSelection=shadow` 不改变该文件，只额外落 `reviews_shadow_selected.json` 与审计。

## 1. 总体结果（108 = main 39 + small69 69）

| 臂 | P | R | Balanced | 生成意见 | 命中 GT / 676 | 命中生成 / 生成 | token |
|---|---:|---:|---:|---:|---:|---:|---:|
| precision 基线 | 40.4 | 28.0 | 33.0 | 436 | 189 | 176 | 70.52M |
| **phase6-refute-ranked** | **41.8** | **29.0** | **34.2** | 431 | 196 | 180 | 76.17M |
| 变化 | **+1.4pp** | **+1.0pp** | **+1.2pp** | −5 | +7 | +4 | **+8.0%** |

Balanced 为官方 P/R 调和平均口径。

## 2. 分桶明细

| 臂 | 数据集 | 条数 | findings | P | R | Balanced | expected GT | matched GT | matched gen | 缺失 | token |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| precision 基线 | main | 39 | 225 | 37.8 | 27.0 | 31.5 | 341 | 92 | 85 | 0 | 35.12M |
| phase6-refute | main | 39 | 230 | **38.7** | **27.3** | **32.0** | 341 | 93 | 89 | 0 | 37.80M |
| precision 基线 | small69 | 69 | 211 | 43.1 | 29.0 | 34.7 | 335 | 97 | 91 | 0 | 35.40M |
| phase6-refute | small69 | 69 | 201 | **45.3** | **30.7** | **36.6** | 335 | 103 | 91 | 0 | 38.36M |

## 3. 成本与运行完整性

- 总 token：**76,165,034 vs 70,520,492（+8.0%）**；平均单 PR 耗时 252.3s vs 231.4s（+9.0%）。
- 生成：main 39/39 ok、small69 69/69 ok；eval 缺失样本 0。
- 生成首轮 main 遇到 13 个网关 429 限流失败（`RPM limit 1200`、服务端要求 60s 重试退避超过客户端 30s 上限），随后断点续跑（main 并发 3、small69 并发 4）全部补齐；不是逻辑失败。
- 判分：单判官单轮，main 39 + small69 69 全部完成；判分耗时约 main 2.6 分钟、small69 2.7 分钟（judge 请求统计：main 187、small69 185）。

## 4. 核验与 shadow 选择层观察（108 个任务审计汇总）

- Phase 6：候选 487（light 5 / deep 482），工具调用 926 / 动态预算合计 1071；`budgetExhausted` shard 73 个，`contextTruncated` shard 11 个。
- shadow 选择层：官方 `reviews_all` 431 条 → shadow selected **420 条**（−11：style_nit 7、generic_advice 4）；保持未核验保留 0 条。shadow 选择后结果尚未单独跑官方 eval。

## 5. 结论

- 与 2026-12-19 AACR P 基线相比，P/R/Balanced 均小幅提升（+1.4/+1.0/+1.2pp），无回退；总 token +8.0%，处于预算线内。
- 提升幅度有限；与 CRB P 单轮结果方向一致，但需注意两轮为独立生成采样，非同一候选集回放。
- 产物：`metrics-phase6-refute-main-deepseek-v4-pro.json`、`metrics-phase6-refute-small69-deepseek-v4-pro.json`、`aacr-p-phase6-refute-summary.json`；原始生成与审计在 `work/aacr/results/iterF91-108/reviewpi/20261223-phase6-refute-precision-dsv41-{main,small69}/`（不入库）。
