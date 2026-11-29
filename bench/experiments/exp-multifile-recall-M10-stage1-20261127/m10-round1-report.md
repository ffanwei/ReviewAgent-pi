# M-10 Stage 1 先行报告（judge 第 1 轮）

- 源 run：`exp-multifile-recall-M10-stage1-20261127`
- metrics：`D:\Project\bench\aacr-bench\evaluation\results\iterF91\reviewpi\exp-multifile-recall-M10-stage1-20261127\metrics_claude_20261128_104342_round_1.json`
- 口径：M-10 judge round 1；M-01 为同日重评 round 1（同一 judge 模型 / 并发）。两臂均为单轮。
- 配置：1–5 / 11–20 / 21+ baseline；6–10 semantic group + perFileEnumeration；repair on。

## 总表

| 运行 | P | R | B | 覆盖 GT | 生成 | 命中 | findings |
|---|---:|---:|---:|---:|---:|---:|---:|
| **M-10** | 34.9% | 23.6% | **28.2%** | 139/588 | 347 | 121 | 347 |
| M-01（同日 round 1） | 41.8% | 23.6% | **30.2%** | 139/588 | 280 | 117 | — |

- ΔP -6.9pp、ΔR +0.0pp、ΔB **-2.0pp**。

## 分档

| 档位 | 样本 | 分组 | 平均组数 | M-10 P/R/B | M-01 P/R/B | ΔB |
|---|---:|---:|---:|---|---|---:|
| 1-5 | 57 | 0 | 1.00 | 36.3% / 26.3% / 30.5% | 38.9% / 26.3% / 31.4% | -0.9pp |
| 6-10 | 13 | 13 | 3.08 | 31.4% / 32.4% / 31.9% | 43.8% / 22.9% / 30.0% | +1.8pp |
| 11-20 | 17 | 0 | 1.00 | 40.0% / 18.3% / 25.1% | 43.8% / 21.1% / 28.5% | -3.4pp |
| 21+ | 4 | 0 | 1.00 | 26.1% / 11.3% / 15.8% | 52.6% / 20.8% / 29.8% | -14.0pp |

## 路由检查

- 6–10 全部命中分组；1–5 / 11–20 / 21+ 全部未分组。

## 成本

| 指标 | M-10 |
|---|---:|
| 非缓存 token | 7,642,161 |
| 总 token | 67,282,481 |
| 耗时求和 | 29380s |
| 工具调用 | 2,026 |
| repair 请求 | 411 |
| repair 接受 findings | 24 |
| repair no-issue | 545 |
| repair 非缓存 token | 2,092,923 |

## 预注册门禁（先行）

| 门禁 | 实测 | 结果 |
|---|---|---|
| B ≥ 29.5 | 28.2% | FAIL |
| P ≥ 36 | 34.9% | FAIL |
| 6–10 档 B ≥ 35 | 31.9% | FAIL |
| 1–5 档 B 在 baseline ±1pp | -0.9pp | PASS |
| 11–20 档 B 在 baseline ±1pp | -3.4pp | FAIL |

**先行判定：No-Go（待 3 轮确认）**

> 本报告只含 judge 第 1 轮；M-01 为同日 round 1 重评。3 轮平均因 harness 的 asyncio.Semaphore 跨事件循环 bug 暂未完成。
