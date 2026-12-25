# AACR-Bench v2 · 三档对照（reviewPriority.mr = precision / balanced / recall）· tencent/deepseek-v4.1-flash（单判官单轮）

> 生成：`tencent/deepseek-v4.1-flash`（`stripModelPrefix=false`），`testFiles.skip=true`，split 5 文件/片、maxShards=15；
> `reviewPriority` = 三臂唯一变量（`mr` ∈ {precision, balanced, recall}；`repo=balanced` 固定），1 rep。
> 配置：`configs/aacr-tier-{precision,balanced,recall}-dsv41.jsonc`（其余参数同 RM-02 模板）。
> 基线 review-pi：`fix/0.8-stability`（= dev + ADR-0155 三档开关；`REVIEW_PI_CLI` 指向该 worktree）。
> 判官：仅 `deepseek-v4-pro`（thinking disabled / max_tokens 8000），`--eval-rounds 1`。
> 框架：`reviewAgent-bench/vendor/aacr-bench`；读取口径：`reviews_all.json`（全量 findings）。
> 日期：2026-12-19；run 前缀 `work/aacr/results/iterF91-108/reviewpi/20261219-tier-<arm>-dsv41-<bucket>/`。

## 108 整体（main 39 + small69 69）

| 臂 | P | R | B | 生成意见 | 覆盖 GT / 676 | token（生成） |
|---|---:|---:|---:|---:|---:|---:|
| precision | 40.4 | 28.0 | 33.0 | 436 | 189 | 70.5M |
| balanced | 38.3 | 34.2 | 36.1 | 548 | 231 | 67.1M |
| recall | 33.5 | 37.6 | 35.4 | 693 | 254 | 63.5M |

## 分桶明细

| 臂 | 数据集 | 条数 | findings | P | R | B | expected GT | matched GT | matched gen | 缺失 | token |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| precision | main | 39 | 225 | 37.8 | 27.0 | 31.5 | 341 | 92 | 85 | 0 | 35.1M |
| precision | small69 | 69 | 211 | 43.1 | 29.0 | 34.7 | 335 | 97 | 91 | 0 | 35.4M |
| precision | 21plus | 4 | 39 | 41.0 | 30.2 | 34.8 | 53 | 16 | 16 | 0 | 10.5M |
| balanced | main | 39 | 280 | 36.4 | 32.8 | 34.5 | 341 | 112 | 102 | 0 | 37.0M |
| balanced | small69 | 69 | 268 | 40.3 | 35.5 | 37.7 | 335 | 119 | 108 | 0 | 30.1M |
| balanced | 21plus | 4 | 47 | 31.9 | 32.1 | 32.0 | 53 | 17 | 15 | 0 | 10.6M |
| recall | main | 39 | 366 | 32.5 | 39.0 | 35.5 | 341 | 133 | 119 | 0 | 34.3M |
| recall | small69 | 69 | 327 | 34.6 | 36.1 | 35.3 | 335 | 121 | 113 | 0 | 29.1M |
| recall | 21plus | 4 | 58 | 36.2 | 43.4 | 39.5 | 53 | 23 | 21 | 0 | 10.3M |

## 读法

- **同条件三臂对照（同路由 / 同 skip / 同判官 / 1 rep）**：
  - precision：P 最高 40.4、R 最低 28.0、B 33.0；balanced：B 最高 36.1（P 38.3 / R 34.2）；recall：R 最高 37.6（P 33.5）、B 35.4。
  - 方向与档位语义一致：档位越宽 → findings 越多（436 → 548 → 693，+26% / +59%）→ P 降、R 升；B 上 balanced 最高。
- **与 RM-02 历史（deepseek-v4.1-flash 裸名 = 火山路由，3 reps 均值，skip=false；另设 precision-skip 臂）**：
  - 唯一同 skip 口径的历史臂是 **precision-skip**（420 findings，P 42.0 / R 28.3 / B 33.8）——本次 precision（skip）为 436 / 40.4 / 28.0 / 33.0，量级接近（B −0.8pp）；
  - 本次 balanced（skip）B 36.1 vs 历史 balanced（noskip）34.6；本次 recall（skip）B 35.4 vs 历史 recall（noskip）31.6——**skip 维度与路由维度均与历史不同，只作参考**；
  - tencent 路由的 findings 密度低于火山路由（如 recall 693 vs 906，−23%），同向抬 P 压 R。
- 单 rep / 单判官，存在采样与判官方差；跨路由比较需谨慎。

## 复跑判分（追加轮次，不重跑生成）

生成产物（`results/*.json` + `.reviewpi/`）留在 `work/` 下；eval 只读它们。追加 2 轮判分（共 3 轮、框架各轮落 `_round_N` metrics 并给均值）：

```bash
cd D:/Project/bench/reviewAgent-bench
JUDGE_MODEL=deepseek-v4-pro .venv/Scripts/python.exe scripts/aacr_v2.py eval \
  --dataset vendor/aacr-bench/evaluation/data/iterF91-108-c14def.jsonl \
  --results-dir work/aacr/results/iterF91-108/reviewpi/20261219-tier-<arm>-dsv41-main --eval-rounds 3
# （small69 用 iterF91-108-small69.jsonl，21plus 用 iterF91-108-21plus.jsonl；arm ∈ precision|balanced|recall）
```

注意：框架无轮间复用——`--eval-rounds 3` 会把第 1 轮也重新判一遍（判官有随机性）；单轮判分很快（每桶 0.4–5 分钟）。
