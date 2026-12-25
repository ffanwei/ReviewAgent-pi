# AACR-Bench v2 · RM-02 precision-skip · glm-5.4（单判官单轮）

> 生成：`zhipu/glm-5.4`（stripModelPrefix=false），`reviewPriority.mr=precision`、`repo=balanced`，
> `testFiles.skip=true`，split 5 文件/片、maxShards=15；1 rep。
> 判官：仅 `deepseek-v4-pro`（thinking disabled / max_tokens 8000），`--eval-rounds 1`。
> 框架：`reviewAgent-bench/vendor/aacr-bench`；配置 `configs/aacr-rm02-precision-skip-glm54.jsonc`。

| 数据集 | 条数 | findings | P | R | B | expected GT | matched GT | matched gen | missing |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| main | 39 | 190 | 39.5 | 23.5 | 29.5 | 341 | 80 | 75 | 0 |
| small69 | 69 | 180 | 46.1 | 25.1 | 32.5 | 335 | 84 | 83 | 0 |
| 21plus | 4 | 29 | 51.7 | 30.2 | 38.1 | 53 | 16 | 15 | 0 |

## 与历史 precision-skip（deepseek-v4.1-flash，同判官单判官口径）对照

| 数据集 | 历史 P / R / B | glm-5.4 P / R / B | 历史 findings | glm-5.4 findings |
|---|---|---|---:|---:|
| main | 39.5 / 26.7 / 31.9 | 39.5 / 23.5 / 29.5 | 213 | 190 |
| small69 | 44.6 / 29.9 / 35.8 | 46.1 / 25.1 / 32.5 | 204 | 180 |
| 21plus | 40.4 / 37.7 / 39.0 | 51.7 / 30.2 / 38.1 | 47 | 29 |

注：历史主集为 rep1–rep3 的 deepseek-v4-pro 单判官均值；当前为 1 rep。历史结果来自外部 aacr-bench 仓。
