# exp-multifile-recall-M04-stage2-20261126

> 目的：验证“同 hunk 多根因枚举”能否把 candidate hunk 内“命中一部分 GT 仍漏其他”的 partial 漏报补上。
> 结论：**No-Go（prompt-only）**。同 hunk 多 finding 从 3 个 hunk 增到 9 个，但 +7 条 finding 只换回 +1 条覆盖 GT；candidate hunk 的 GT 覆盖率反而从 61.8% 降到 51.2%。不跑 34/91。

## 改动

- 新增 `limits.coverage.multiRootCauseEnumeration`，默认 `false`。
- 开启后只在 Phase 5 末尾追加「同 hunk 多根因枚举」检查清单：
  - 同一 hunk 内相互独立的根因分别成条；
  - 同一根因的多个症状合并；
  - 不在报出第一条后停止；
  - 不引入 no-issue，不改 Finding schema。
- 基线为当前默认（`group.enabled=false`、repair off），不叠加 Stage 4 的 semantic/perfile。

## 运行身份

| 项 | 值 |
|---|---|
| run-id | `exp-multifile-recall-M04-stage2-20261126` |
| 数据集 | `iterF91-multifile10-smoke`（10 条） |
| 配置 | `C:/Users/Li/.PiAgent/benchmark-aacr-v2-m04-multiroot.jsonc`（当前默认 + `multiRootCauseEnumeration=true`） |
| judge | 单轮，`JUDGE_CONCURRENCY=5` |
| 实例并发 | 5 |
| 结果目录 | `D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile10-smoke/reviewpi/exp-multifile-recall-M04-stage2-20261126` |
| 分析 | `analyze_m04_stage2.mjs` → `m04-stage2-report.{json,md}` |

## 质量（单轮）

| 运行 | P | R | B | 覆盖 GT | 生成 | 命中 |
|---|---:|---:|---:|---:|---:|---:|
| **M-04 multi-root** | 47.8% | 20.7% | **28.9%** | 23 | 46 | 22 |
| off（当前默认） | 48.7% | 19.8% | **28.2%** | 22 | 39 | 19 |
| Stage 4（参考，非同基线） | 30.8% | 35.1% | **32.8%** | 39 | 117 | 36 |

- ΔB vs off **+0.7pp**，ΔR **+0.9pp**，ΔP **−0.9pp**。
- 非缓存 token +8.5%，耗时基本持平。

## 分档

| 档位 | 样本 | M-04 P/R/B | off P/R/B | ΔB vs off | findings | candidate hunk | 同 hunk≥2 finding |
|---|---:|---|---|---:|---:|---:|---:|
| 21+ | 4 | 36.8% / 13.2% / 19.4% | 47.4% / 17.0% / 25.0% | **−5.6pp** | 19 | 16 | 2 |
| 11–20 | 3 | 60.0% / 23.3% / 33.5% | 50.0% / 23.3% / 31.7% | +1.8pp | 15 | 11 | 3 |
| 6–10 | 3 | 50.0% / 40.0% / 44.4% | 50.0% / 20.0% / 28.6% | +15.9pp | 12 | 8 | 4 |

6–10 的提升主要来自 alibaba（+34.9pp）和 gofr c1（+44.4pp）；21+ 被 lvgl（−11.7pp）拖累。

## 机制

| 指标 | M-04 multi-root | off | 变化 |
|---|---:|---:|---:|
| findings | 46 | 39 | +17.9% |
| findings / candidate hunk | 1.31 | 1.11 | +0.20 |
| candidate hunk | 35 | 35 | 0 |
| candidate hunk 含 GT | 24 | 20 | +4 |
| candidate hunk 无 GT | 11 | 15 | −4 |
| candidate hunk GT 覆盖 | 22/43（**51.2%**） | 21/34（**61.8%**） | −10.6pp |
| 同 hunk ≥2 finding 的 hunk | 9 | 3 | +6 |
| 同 hunk ≥2 finding 内 findings | 19 | 6 | +13 |
| 单 hunk 最大 findings | 3 | 2 | +1 |
| ±2 行重复对 | 2 | 0 | +2 |
| 非缓存 token | 658,212 | 606,642 | +8.5% |

**关键**：多根因提示确实让同一 hunk 产出更多 finding，也把更多 GT 所在 hunk 拉进了 candidate（43 vs 34），但只多覆盖 1 条 GT；新增的 7 条 finding 大多没有对应到新的 GT。候选 hunk 的 GT 覆盖率因此下降，而不是上升。

## 判读

1. **不是“无效”**：同 hunk 多 finding 的 hunk 从 3 增到 9，含 GT 的 candidate hunk 从 20 增到 24，说明模型确实开始拆根因。
2. **但转换效率不够**：+7 findings 只换 +1 covered GT；候选 GT 覆盖率 61.8%→51.2%，21+ B −5.6pp；整体 +0.7pp 落在 10 条样本噪声内。
3. **结论：No-Go，不跑 34/91**。全局 prompt 只让所有 hunk 都更容易多报，没有把“已有 candidate 但只报了一部分”的 hunk 定向补齐。
4. **下一步**：把多根因枚举从“全局提示”改成“候选 hunk 后置定向枚举”——只对已有 finding 的 candidate hunk 追问“还有没有独立根因”，避免在全量 hunk 上扩写；仍先 10 条 smoke。若不改结构，则转 candidate 精度（43% none-match）。

## 测试

- `phases.test.ts`：清单措辞与“不出现 no-issue”。
- `config.test.ts`：默认关闭、显式开启、覆盖项记录。
- `review-run.test.ts`：Phase 5 wire 含多根因段。
- 全量 `review-pi`：**1283 passed / 1 skipped**（112 files）；typecheck / build 通过。
