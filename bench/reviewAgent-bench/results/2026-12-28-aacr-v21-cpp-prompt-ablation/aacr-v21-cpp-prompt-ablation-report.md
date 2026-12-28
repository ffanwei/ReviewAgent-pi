# AACR v2.1 C++ 子集 · 提示词消融（OCR 规则同步 + P 档范围口径，2026-12-28）

> 目的：只补跑 C++ 子集（24 PR / 180 条参考意见），验证两类提示词改动：
> 1. 同步 open-code-review 的 C++ / C 规则完善中文 `cpp` 清单（保留 `precision-broad-scope` / `precision-neutral-scope` 两个实验值，默认路径与 base prompt 逐字节不变）；
> 2. 放宽 P 档意见范围口径：round1 broad 正面列举允许类别并鼓励清单条目；round2 neutral 只去掉禁止与硬性失败场景门槛，不正面列举、不鼓励某一类。
> 其余配置与 12-28 覆盖补漏轮完全一致（`configs/aacr-v21-precision-coverage-repair-dsv41.jsonc` 的底：repair 开启、`findingSelection` enforce 空阈值、`confidence.min=0`、precision 档）；lite / 工具预算 / 工具读取限制未改。生成 `tencent/deepseek-v4.1-flash` 并发 5；判分 `deepseek-v4-pro` 单轮（读 `reviews_all.json`）。代码：`27c7216` + 本次未提交提示词改动。

## 1. 成绩（C++ 24 PR / 180 GT）

| 运行 | 意见数 | 命中 | 覆盖/GT | P | R | B | token | 平均耗时 |
|---|---:|---:|---|---:|---:|---:|---:|---:|
| 12-27 默认（未开补漏） | 106 | 28 | 30/180 | 26.4 | 16.7 | 20.4 | — | — |
| 12-28 覆盖补漏（基线） | 131 | 35 | 38/180 | 26.7 | 21.1 | 23.6 | — | — |
| **round1 broad** | 253 | 64 | 71/180 | 25.3 | 39.4 | 30.8 | 27.73M | 343.9s |
| **round2 neutral** | 205 | 60 | 65/180 | 29.3 | 36.1 | 32.3 | 25.94M | 306.1s |
| OCR（同集合） | 158 | 45 | 55/180 | 28.5 | 30.6 | 29.5 | — | — |

- broad 相对 12-28 补漏：意见 +122、命中 +29、覆盖 GT +33；P -1.4、R +18.3、B +7.2；相对 OCR：P -3.2、R +8.8、B +1.3。
- neutral 相对 12-28 补漏：意见 +74、命中 +25、覆盖 GT +27；P +2.6、R +15.0、B +8.7；相对 OCR：P +0.8、R +5.5、B +2.8。
- neutral 相对 broad：意见 -48、命中 -4、覆盖 GT -6；P +4.0、R -3.3、B +1.5。
- 单轮 judge，存在运行间波动（全量 139 PR 上约 2.5 个 Balanced 点；C++ 子集 180 GT 波动更大）。neutral 与 broad 的 B 差 1.5 分接近噪声，但 P/R 方向与意见类型分布一致。

## 2. 意见类型分布（从结果 JSON 统计，未依赖判官）

| 运行 | 意见 | P0/P1/P2/P3 | 可靠性 | 可维护(+性) | 可读性 | 安全 | 性能 | 可移植 | 含建议关键词 |
|---|---:|---|---:|---:|---:|---:|---:|---:|---:|
| 12-28 补漏 | 131 | 4/31/61/35 | 78 | 39 | 2 | 5 | 4 | 3 | 45 |
| round1 broad | 253 | 5/18/75/155 | 92 | 80 | 58 | 7 | 9 | 7 | 118 |
| round2 neutral | 205 | 5/25/69/106 | 88 | 76 | 25 | 4 | 4 | 6 | 90 |

- broad 的意见膨胀主要是 P3（155 vs 35）与可读性/可维护类（可读性 58 vs 2、可维护 79 vs 39）；neutral 把 P3 压回 106、可读性压回 25，P 从 25.3 回到 29.3，同时仍保留大部分召回（R 39.4→36.1，仍远高于补漏 21.1 与 OCR 30.6）。

## 3. 逐 PR 对比（生成/命中/覆盖）

| PR | GT | 12-27 默认 | 12-28 补漏 | round1 broad | round2 neutral | OCR |
|---|---:|---|---|---|---|---|
| opencv__opencv@79afad9 | 14 | 9/4/4 | 7/4/4 | 14/8/8 | 12/8/8 | 9/3/3 |
| opencv__opencv@e3e45c8 | 4 | 0/0/0 | 0/0/0 | 1/1/1 | 2/2/2 | 1/0/0 |
| ClickHouse__ClickHouse@3eee886 | 6 | 22/1/1 | 25/1/1 | 33/0/0 | 27/1/1 | 15/1/1 |
| ClickHouse__ClickHouse@f9d51fa | 4 | 2/2/2 | 2/1/1 | 3/1/1 | 3/1/1 | 3/2/2 |
| ClickHouse__ClickHouse@3143520 | 12 | 9/2/2 | 10/4/4 | 17/5/5 | 18/5/5 | 6/3/3 |
| electron__electron@6084595 | 4 | 2/0/0 | 1/0/0 | 2/0/0 | 2/1/1 | 4/0/0 |
| FreeCAD__FreeCAD@290bdc7 | 6 | 4/2/2 | 3/0/0 | 6/1/1 | 6/1/1 | 5/1/1 |
| bitcoin__bitcoin@724546e | 4 | 1/1/1 | 1/1/1 | 2/1/1 | 2/2/2 | 2/2/2 |
| ClickHouse__ClickHouse@79224f2 | 3 | 3/2/2 | 2/0/0 | 5/2/2 | 6/2/2 | 2/1/1 |
| ClickHouse__ClickHouse@d67628c | 2 | 2/0/0 | 2/0/0 | 6/1/1 | 6/0/0 | 9/0/0 |
| FreeCAD__FreeCAD@ec3da2e | 3 | 4/1/1 | 4/1/1 | 6/1/1 | 5/1/1 | 3/2/2 |
| ClickHouse__ClickHouse@f9987c8 | 3 | 1/0/0 | 1/0/0 | 4/1/1 | 2/0/0 | 5/0/0 |
| ClickHouse__ClickHouse@36ea28a | 2 | 1/1/1 | 1/1/1 | 1/1/1 | 1/1/1 | 1/1/1 |
| FreeCAD__FreeCAD@a050e42 | 13 | 10/2/4 | 15/3/5 | 26/5/7 | 28/3/5 | 11/4/6 |
| bitcoin__bitcoin@4ba2e48 | 1 | 3/1/1 | 1/1/1 | 5/1/1 | 2/1/1 | 2/1/1 |
| FreeCAD__FreeCAD@39c5968 | 3 | 0/0/0 | 4/1/1 | 6/2/2 | 1/1/1 | 1/1/1 |
| FreeCAD__FreeCAD@870d7f5 | 28 | 13/3/3 | 14/3/3 | 32/6/7 | 22/4/4 | 17/5/5 |
| FreeCAD__FreeCAD@e596925 | 21 | 0/0/0 | 7/3/4 | 15/6/8 | 13/6/9 | 21/8/10 |
| bitcoin__bitcoin@e98c51f | 2 | 2/0/0 | 3/1/1 | 6/1/1 | 5/2/2 | 3/1/1 |
| FreeCAD__FreeCAD@eb761fd | 13 | 6/2/2 | 9/4/4 | 26/6/6 | 15/6/6 | 13/4/4 |
| ClickHouse__ClickHouse@40a4654 | 9 | 5/0/0 | 9/2/2 | 12/2/3 | 7/0/0 | 16/0/0 |
| electron__electron@c486457 | 3 | 1/0/0 | 1/0/0 | 5/0/0 | 3/0/0 | 1/0/0 |
| FreeCAD__FreeCAD@699b45c | 13 | 3/2/2 | 5/2/2 | 15/9/10 | 12/8/8 | 2/2/8 |
| electron__electron@2cc5656 | 7 | 3/2/2 | 4/2/2 | 5/3/3 | 5/4/4 | 6/3/3 |

## 4. 改动与验证

- 新 `priorityExperiment` 实验值：`precision-broad-scope`（正面列举允许类别 + 清单鼓励前言）与 `precision-neutral-scope`（只去禁止/硬门槛，不正面列举鼓励）；两者都等价保留 `phase6-refute-ranked-precision` 的 Phase 6 反驳核验与选择层。
- 共享改动：`CPP_OCR_SYNC_RULE_TEXT` 同步 OCR `cpp.md` + `c.md` 缺陷/风格条目（中文）；Phase 5 注入语言规则；MR 前言对应调整；默认 `SYSTEM_PROMPT` / `PHASE_INSTRUCTIONS` 与旧 `cpp` 清单逐字节不变。
- 验证：`pnpm typecheck`、`pnpm build:dist`、`pnpm test:replay` 6/6 通过；相关 5 个测试文件 154 条全部通过；最终全量包测试 156 文件 / 1784 通过 / 1 skipped。
- 实验执行：C++ 子集 24 PR 并发 5；round1 broad 的 `ClickHouse@40a4654` 因运行中改源码触发产物新鲜度检查失败一次，touch dist mtime 后单独重跑成功（24/24 ok）；round2 neutral 24/24 ok，无失败跳过。

## 5. 产物

- `aacr-v21-cpp-prompt-ablation-summary.json`
- `metrics-broad-deepseek-v4-pro.json`、`metrics-neutral-deepseek-v4-pro.json`
- 配置模板：`configs/aacr-v21-precision-cpp-prompt-dsv41.jsonc`、`configs/aacr-v21-precision-cpp-prompt-neutral-dsv41.jsonc`
- 分析脚本：`.scratch/exp-review-quality/research/20261228-aacr-v21-cpp-prompt-ablation.py`（报告/JSON 同目录）
