# iterF91 · 扩到 108 条：review-pi vs OCR（2026-11-30）

## 判官修正（2026-11-30）

> 判官思考实际未关，空回包被静默计为未命中；review-pi 91 组补判 19 条、OCR 91 组补判 39 条、OCR 17 组补判 4 条，按官方去重口径重算。
> **修正后：review-pi P 39.5 / R 25.9 / B 31.3；OCR P 32.5 / R 37.3 / B 34.7**（下表为修正前原始记录）。


> **数据版本：`v0.7.0_repair_on`**（review-pi v0.7.0，产品缺省 + coverage repair 开启）
> 分支 `exp-repo-review` · review-pi `deepseek-v4.1-flash`（产品缺省 + coverage repair）· OCR `open-code-review v1.13.10` · 判官 `deepseek-v4-pro`
> 原始产物：
> - review-pi 91：`evaluation/results/iterF91/reviewpi/20261129-product-repair/`
> - review-pi 17：`evaluation/results/iterF91-ocr-missing17/reviewpi/20261130-reviewpi-missing17/`
> - OCR 17：`evaluation/results/iterF91-ocr-missing17/ocr/20261130-ocr-missing17/`（含 retry3 / retry-dotnet 合并）
> - OCR 91：`bench/aacr-bench-v2/ocr/full/`（2026-11-16）

## 目的

原来的对比集是 91 条 = review-pi ok ∩ OCR 有结果。它条件在「双方都成功」上，
回答不了「review-pi 能跑、OCR 当时没跑」的 17 条。本次把 OCR 与 review-pi 都在这
17 条上补齐（review-pi 用今天配置重跑，不沿用 11-16 的旧数字），得到 **108 例 / 676 GT**。

## 数据版本 `v0.7.0_repair_on` 的参数

| 项 | 值 |
|---|---|
| 产品 | review-pi **v0.7.0**（`exp-repo-review` 分支构建） |
| 配置来源 | `~/.PiAgent/PiAgent2.jsonc` 副本，仅改 `limits.coverage.repair.enabled=true` |
| 模型 | `deepseek-v4.1-flash`；`reviewer.maxOutputTokens=null`（网关缺省 32768）；fallback off |
| 轮次 | `limits.loop.maxRounds=3`；phase5Sweep off；stageCompression off |
| findingScope | `enabled=true`, `contextLines=10` |
| 阈值 | `confidence.min=0.3`；`severity.min=P3` |
| 测试文件 | `testFiles.skip=false` |
| 建议类抑制 | `genericReview.suppress={P3, 可维护/可读性/可测试性}`（仅呈现层，`reviews_all` 保留全量） |
| 边界 | `boundary.maxFiles=10`, `maxDiffChars=1,000,000`, `maxDiffLines=2,000` |
| 分片 | `split.enabled=true`, `maxShards=12`, `maxShardChars=120,000` |
| **coverage repair** | **`enabled=true`**, `maxRequests=8`, `maxChars=24,000`, `maxHunksPerRequest=6` |
| MR 过滤 | `excludeGlobs=["**/*.lock","**/fixtures/**","**/*.snap"]` |
| 语言规则 | `languageRules.mr=false` |
| 重试 / 超时 | `retry.maxAttempts=3`；`timeouts.reviewTurnMs=180000` |
| 并发 / 单例上限 | 10 并发；review 超时 30 分钟（91 条那轮）/ 45 分钟（17 条这轮） |
| 判官 | `deepseek-v4-pro`，`file_semantic`，`line_k=1`，1 round |
| OCR | `open-code-review v1.13.10`，`--max-tools 30`（OCR 下限自动抬到 50），concurrency 8 |

完整的机器可读配置在 `metrics.json` 的 `version` / `configuration` 字段。

## 组成与排除

| 状态 | 条数 | GT |
|---|---:|---:|
| AACR-Bench v2 全量 | 151 | 944 |
| **纳入对比（双方均有今日成绩）** | **108** | **676** |
| 超大 diff：review-pi 跳过（OCR 跑了其中 21 条） | 29 | 186 |
| 失败：commit 上游不可达（双方都没法跑） | 9 | — |
| 失败：1800s 超时（review-pi 11-16；OCR 只有 1 条有成绩） | 4 | 18 |
| no-reviewable-files | 1 | — |

补跑中的环境问题（均已解决，不影响结论）：

- 3 条 OCR 在 `git diff` 懒加载 blob 时被网络重置 → 带代理重跑成功；
- `dotnet@742f022` OCR `git checkout` 报 `Filename too long` → 仓内 `core.longpaths=true` 后成功。

## 结果

| 指标 | review-pi | OCR | 差 |
|---|---:|---:|---:|
| Precision | **37.2%** | 30.6% | +6.6pp |
| Recall | 24.1% | **35.2%** | −11.1pp |
| Balanced | 29.3% | **32.7%** | −3.4pp |
| 生成意见 | 387 | 684 | −43% |
| 命中生成意见 | 144 | 209 | |
| 覆盖 GT | 163 / 676 | 238 / 676 | −75 |

逐实例 B：review-pi **40 胜 / 49 负 / 19 平**，人均 B 30.0 vs 31.4。

### 新增 17 条单独看

| | review-pi | OCR |
|---|---:|---:|
| P / R / B | 34.0 / 19.3 / 24.6 | 25.3 / 23.9 / 24.6 |
| 生成意见 | 50 | 83 |
| GT | 88 | 88 |

这 17 条上 B 打平；我们精准度高 8.7pp，OCR 召回高 4.6pp。

### 与 91 条子集对比

| | 91 条 | 108 条 |
|---|---|---|
| review-pi P/R/B | 37.7 / 24.8 / 29.9 | 37.2 / 24.1 / 29.3 |
| OCR P/R/B | 31.3 / 36.9 / 33.9 | 30.6 / 35.2 / 32.7 |
| B 差距 | 4.0pp | **3.4pp** |

扩样后两边都略降，OCR 降得更多，差距收窄 0.6pp——原 91 条没有明显偏袒任何一方。

## 成本

| | review-pi | OCR | 倍数 |
|---|---:|---:|---:|
| 总 token（含缓存） | 64.7M | 239.1M | 3.7× 省 |
| 计费口径（非缓存输入 + 输出） | **8.43M** | **32.89M** | **3.9× 省** |
| review 耗时（逐例求和） | 32,383s | 32,710s | 持平 |
| 每 1 个 B 分的计费 token | 0.29M | 1.01M | 3.5× 便宜 |
| repair 占输出 token | 45.6%（17 条这批） | — | — |

## GT 去向拆解（676 个）

| 去向 | review-pi | OCR |
|---|---:|---:|
| 已覆盖 | 163（24.1%） | 238（35.2%） |
| 文件碰过、没命中 | 256（37.9%） | 293（43.3%） |
| **文件根本没碰** | **257（38.0%）** | **145（21.4%）** |
| 碰过的文件内 GT 覆盖率 | 38.9% | 44.8% |

召回缺口两半：一半是「没铺到」（我们 38% 的 GT 在从未给过意见的文件里），
一半是「铺到了但同一文件里报得不够多」。

## 口径警告

1. 108 条仍条件在「review-pi 能跑通」上；按 151 端到端、缺失记 0：
   **review-pi P 37.2 / R 17.3 / B 23.6**，OCR P 30.3 / R 29.6 / B 29.9。差距 6.3pp。
2. 22 条 OCR 跑过、我们跳过的样本（21 超大 diff + 1 超时）OCR B 32.4；把它们算进来
   OCR 的 B 约 33.6（+0.9pp）。所以 108 口径对 OCR 约 −1pp。
3. 4 条超时双方都缺（OCR 有 1 条），18 个 GT；补上对总分影响 ±0.5pp。
4. 单轮 LLM judge，±2–4pp 属正常噪声。

## 复现

```bash
cd /d/Project/bench/aacr-bench/evaluation
set -a && . ./.env && set +a

# OCR 17 条（锁 v1.13.10；网络失败项带代理重跑）
./.venv/Scripts/python.exe -m pipeline run --stage review --reviewer ocr \
  --dataset data/iterF91-ocr-missing17.jsonl --run-id 20261130-ocr-missing17 \
  --concurrency 5 --timeout-minutes 60 \
  --ocr-command "D:/Project/bench/aacr-bench/evaluation/.tools/node_modules/.bin/ocr.cmd"
./.venv/Scripts/python.exe -m pipeline run --stage eval --reviewer ocr \
  --dataset data/iterF91-ocr-missing17.jsonl \
  --results-dir results/iterF91-ocr-missing17/ocr/20261130-ocr-missing17 --eval-rounds 1

# review-pi 17 条（产品缺省 + repair）
REVIEW_PI_BIN=".../packages/review-pi/bin/review-pi.js" ./.venv/Scripts/python.exe run_smoke.py \
  --dataset data/iterF91-ocr-missing17.jsonl \
  --baseline "D:/Project/ReviewAgent-pi/bench/aacr-bench-v2/metrics/configs/iterF91-baseline.json" \
  --run-id 20261130-reviewpi-missing17 --config "<PiAgent2 副本 + coverage.repair.enabled=true>" \
  --concurrency 10 --timeout-minutes 45 --eval-rounds 1
```

## 文件索引

| 路径 | 内容 |
|---|---|
| `metrics.json` | 108 条汇总、token、GT 拆解、覆盖账本、预算分组、排除清单、逐实例行 |
| `gt-coverage-analysis.md` | GT 文件覆盖率分析：51.6% hunk 未检视、32 个预算实例占 68% 未碰 GT、杠杆排序 |
| `../2026-11-29-iterF91-product-repair/` | 91 条那轮的完整记录 |
