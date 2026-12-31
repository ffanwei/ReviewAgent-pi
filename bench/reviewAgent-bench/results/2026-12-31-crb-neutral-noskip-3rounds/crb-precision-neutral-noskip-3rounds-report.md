# CRB offline 50 PR · precision-neutral noskip · 3 rounds
- 配置：`crb-precision-neutral-noskip.jsonc`（上一轮 `crb-precision-neutral-dsv41` 仅将 `testFiles.skip` 从 `true` 改为 `false`；`mrSkip.maxFiles/maxChangedLines=null`、`boundary.maxFiles/maxDiffLines=null`、`split.maxShards=40`、`confidence.min=0`、repair `8/24000` 不变）
- 生成：`tencent/deepseek-v4.1-flash`，并发 5，每轮 50/50 ok，skip=0，`test_files_skip=false`，judge 错误 0

## 每轮成绩（官方 judge deepseek-v4-pro，β=2）

| round | strict P/R/F2 | core P/R/F2 | all P/R/F2 | all TP/FP/FN | findings | test findings | token | 均时(s) |
|---|---|---|---|---|---|---|---|---|
| r1 | 19.9/74.8/48.2 | 22.0/74.7/50.5 | 23.0/72.3/50.6 | 125/419/48 | 585 | 92 | 45.96M | 219 |
| r2 | 18.3/67.6/43.9 | 20.6/69.0/46.9 | 22.0/68.8/48.3 | 119/421/54 | 573 | 91 | 45.83M | 224 |
| r3 | 21.7/79.9/52.0 | 23.9/79.7/54.4 | 25.2/78.0/55.0 | 135/401/38 | 577 | 89 | 46.96M | 213 |
| **均值** | **19.9/74.1/48.0** | **22.1/74.5/50.6** | **23.4/73.0/51.3** | **126.3/413.7/46.7** | **578.3** | **90.7** | **46.25M** | **219** |

## 与上一轮（skip=true 单轮）对照

| 指标 | 上一轮 skip=true | 本轮 noskip 均值 | Δ |
|---|---:|---:|---:|
| strict F2 | 47.9 | 48.0 | +0.1 |
| core F2 | 47.9 | 50.6 | +2.7 |
| all F2 | 49.0 | 51.3 | +2.3 |
| findings | 501 | 578.3 | +77.3 |
| test findings | 0 | 90.7 | +90.7 |
| token | 44.90M | 46.25M | +3.0% |
| 均时(s) | 200 | 219 | +9.5% |

- 轮间波动明显：strict F2 43.9–52.0（极差 8.1pp）、core 46.9–54.4、all 48.3–55.0；r2 低于 skip 基线，r1/r3 高于基线。
