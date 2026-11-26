# M-06 Stage 0：not-reached 可分离性诊断（M-01 91 条）

- 数据：M-01 91 条 / 588 GT；run `D:/Project/bench/aacr-bench/evaluation/results/iterF91/reviewpi/m01-default-c5-20261123`
- not-reached hunk：1442 个；含 GT：228 个；GT 总数：305
- 特征只用第一遍结束后可获得的信息；GT 只作标签。

## 单特征 AUC / top-K

| 特征 | AUC | top10% GT recall | top20% | top30% | top30% precision |
|---|---:|---:|---:|---:|---:|
| logChanged | 0.638 | 26.6% | 42.6% | 51.1% | 23.8% |
| logTextChars | 0.615 | 24.9% | 38.4% | 45.9% | 21.7% |
| logFileHunks | 0.348 | 18.0% | 31.1% | 48.5% | 24.9% |
| fileIndexFrac | 0.515 | 14.1% | 22.6% | 28.9% | 14.1% |
| hunkIndexFrac | 0.506 | 17.4% | 29.2% | 35.4% | 18.7% |
| candidateInFile | 0.478 | 5.9% | 17.0% | 36.7% | 17.6% |
| isTest | 0.428 | 3.6% | 19.7% | 38.4% | 19.4% |
| isDoc | 0.489 | 3.6% | 15.7% | 29.2% | 14.8% |
| isConfig | 0.492 | 3.6% | 15.7% | 29.2% | 14.8% |
| security | 0.488 | 6.9% | 17.7% | 31.8% | 17.1% |
| error | 0.499 | 6.9% | 18.0% | 29.2% | 15.7% |
| nullish | 0.535 | 13.1% | 28.5% | 33.4% | 16.4% |
| resource | 0.492 | 3.0% | 16.4% | 29.5% | 15.0% |
| concurrency | 0.542 | 8.5% | 26.9% | 32.5% | 17.3% |
| boundary | 0.531 | 17.0% | 27.2% | 34.1% | 17.1% |
| serialization | 0.513 | 15.4% | 21.0% | 27.5% | 14.3% |

## 组合分（leave-one-instance-out）

| 形态 | AUC | top10% GT recall | top20% | top30% | top30% precision |
|---|---:|---:|---:|---:|---:|
| logistic LOO | 0.744 | 29.8% | 48.2% | 63.6% | 31.9% |

## 按实例 top-K（实际部署形态）

| 形态 | top10% GT recall | top20% | top30% | top30% precision |
|---|---:|---:|---:|---:|
| logistic LOO / 每实例 | 31.8% | 51.1% | 61.0% | 27.6% |
| logChanged / 每实例 | — | — | 57.4% | 25.3% |
| logFileHunks / 每实例 | — | — | 39.0% | 18.3% |
| security / 每实例 | — | — | 28.9% | 15.3% |

## 按实例 top30% 的分档（logistic LOO）

| 档位 | not-reached hunk | 含 GT hunk | GT | 选中 hunk | 选中 GT | GT recall | precision |
|---|---:|---:|---:|---:|---:|---:|---:|
| 1-5 | 399 | 71 | 90 | 145 | 53 | 58.9% | 28.3% |
| 6-10 | 224 | 39 | 60 | 73 | 46 | 76.7% | 38.4% |
| 11-20 | 584 | 87 | 119 | 182 | 66 | 55.5% | 24.7% |
| 21+ | 235 | 31 | 36 | 71 | 21 | 58.3% | 22.5% |

## 随机基线

- top10%：GT recall 10.0%；top20%：20.0%；top30%：30.0%（随机选中比例）。

## 判定

- **通过**：每实例 LOO top30% 覆盖 >50% not-reached GT，值得做 Stage 1 top-K 二次检视。

## 特征说明

- `logChanged`：hunk 增删行数；`logTextChars`：hunk 文本长度；`logFileHunks`：同文件 hunk 数。
- `fileIndexFrac` / `hunkIndexFrac`：在 diff/文件中的相对位置。
- `candidateInFile`：同文件是否已有 candidate。
- `isTest` / `isDoc` / `isConfig`：路径类型。
- 其余为通用风险关键词命中（安全/错误/空值/资源/并发/边界/序列化），不使用 GT 类别。
