# M-06 Stage 0：not-reached hunk 可分离性诊断

- 数据：Stage 4 34 条 / 333 GT；run `D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile34/reviewpi/exp-multifile-recall-M03-stage4-20261125`
- not-reached hunk：945 个；含 GT：112 个；GT 总数：141
- 特征只用第一遍结束后可获得的信息；GT 只作标签。

## 单特征 AUC / top-K

| 特征 | AUC | top10% GT recall | top20% | top30% | top30% precision |
|---|---:|---:|---:|---:|---:|
| logChanged | 0.591 | 24.1% | 37.6% | 43.3% | 15.1% |
| logTextChars | 0.577 | 21.3% | 33.3% | 39.7% | 14.4% |
| logFileHunks | 0.347 | 24.1% | 42.6% | 51.8% | 19.4% |
| fileIndexFrac | 0.449 | 12.8% | 22.0% | 35.5% | 14.4% |
| hunkIndexFrac | 0.513 | 14.2% | 28.4% | 36.2% | 15.1% |
| candidateInFile | 0.490 | 17.0% | 29.1% | 37.6% | 12.7% |
| isTest | 0.407 | 16.3% | 28.4% | 45.4% | 16.5% |
| isDoc | 0.499 | 16.3% | 24.1% | 38.3% | 13.7% |
| isConfig | 0.499 | 16.3% | 24.1% | 38.3% | 13.7% |
| security | 0.439 | 19.1% | 34.8% | 45.4% | 16.2% |
| error | 0.491 | 14.2% | 30.5% | 38.3% | 13.7% |
| nullish | 0.539 | 15.6% | 30.5% | 44.7% | 15.5% |
| resource | 0.490 | 16.3% | 24.1% | 38.3% | 13.7% |
| concurrency | 0.523 | 14.9% | 29.1% | 35.5% | 13.4% |
| boundary | 0.523 | 12.8% | 24.8% | 39.0% | 14.4% |
| serialization | 0.499 | 12.8% | 19.9% | 34.0% | 12.3% |

## 组合分（leave-one-instance-out）

| 形态 | AUC | top10% GT recall | top20% | top30% | top30% precision |
|---|---:|---:|---:|---:|---:|
| logistic LOO | 0.703 | 26.2% | 46.1% | 56.0% | 21.5% |

## 随机基线

- top10%：GT recall 10.0%；top20%：20.0%；top30%：30.0%（随机选中比例）。

## 判定

- **通过**：LOO top30% 覆盖 >50% not-reached GT，值得做 Stage 1 top-K 二次检视。

## 特征说明

- `logChanged`：hunk 增删行数；`logTextChars`：hunk 文本长度；`logFileHunks`：同文件 hunk 数。
- `fileIndexFrac` / `hunkIndexFrac`：在 diff/文件中的相对位置。
- `candidateInFile`：同文件是否已有 candidate。
- `isTest` / `isDoc` / `isConfig`：路径类型。
- 其余为通用风险关键词命中（安全/错误/空值/资源/并发/边界/序列化），不使用 GT 类别。
