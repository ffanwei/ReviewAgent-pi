# 放宽提示词 smoke50（2026-12-01）

- **分支**：`exp-context-impact`
- **假设**：C-12 的 24 条（全量）测试/文档/命名/格式类 GT 主要被提示词的「类型禁令」压掉；先只放宽提示词，不动 gate / 配置，看召回与 precision 的交换。
- **口径**：`iterF91-108` 前 50 条（321 GT），review-pi 单次生成 + 3 轮判官；对照 = matched-108 同 50 条同 3 轮。

## 1. 改动（仅提示词）

匹配的 matched-108 有效配置 digest = `a5487a76aeb3`；本实验配置文件 `~/.PiAgent/benchmark-aacr-v2-relax-prompt-50.json` 由该次审计的 effective values 重建，`config show` digest 相同（`reviewer.apiKey` 从既有 noextra 配置复制，未打印）。所有 `limits.*` / 模型 / 关思考 / findingScope / genericReview 与 matched-108 一致。

提示词改动：

| 文件 | 改动 |
|---|---|
| `packages/review-pi/src/loop/system-prompt.ts` | 删除「且由本次变更引入或加重」「不要报仓库本来存在、测试缺失、文档/注释/命名/格式」；改为允许任何类型，但仍要求 diff hunk 位置与具体失败场景 |
| `packages/review-pi/src/loop/phases.ts` | Phase 5 同步放宽；Phase 6 删除「不是本次变更引入或加重 → pass=false」，保留 hunk / diff 证据条件 |
| `packages/review-pi/src/gate/independent-verifier.ts` | 证伪器不再因 style / doc / test / pre-existing 类型本身拒绝；仍检查证据是否被 excerpt 支持 |
| `packages/review-pi/src/run/coverage-repair.ts` | 补漏允许任何类型；删除「纯格式/注释/重命名 → no-issue」的自动安全条件，改为正面证明无可报告问题 |
| `packages/review-pi/src/run/coverage-repair-verify.ts` | 补漏证伪器不因问题类型拒绝 |

未改：`findingScope`（仍 enabled / ±10）、`genericReview.suppress`（P3 可维护/可读性/可测试性，仅呈现层）、`limits.testFiles.skip=false`、`mrFilter`、`coverage.repair` 预算、`confidence.min=0.3`、`severity.min=P3`。

## 2. 数据与基线

- 数据集：`evaluation/data/iterF91-108-smoke50.jsonl`（`iterF91-108.jsonl` 前 50 行，321 GT）。
- 基线：matched-108 同 50 条、同 3 轮判官，见 `evaluation/metrics/iterF91-108-smoke50-baseline.json`。
  - P **43.58%**，R **25.65%**，B **32.29%**；generated 179 / covered 82.33。
- 提示词禁止类型 GT（style/doc + test）在这 50 条中 **46 条**，matched 已覆盖 **14 条** → 理论上限新增 32 GT，R 上限约 **+10pp**（不含生成噪声）。

## 3. 运行

```bash
cd D:/Project/bench/aacr-bench/evaluation
PYTHONIOENCODING=utf-8 python run_smoke.py \
  --dataset data/iterF91-108-smoke50.jsonl \
  --results-root results/iterF91-108/reviewpi \
  --run-id 20261201-relax-prompt-smoke50 \
  --config C:/Users/Li/.PiAgent/benchmark-aacr-v2-relax-prompt-50.json \
  --concurrency 10 --timeout-minutes 30 --eval-rounds 3 \
  --baseline metrics/iterF91-108-smoke50-baseline.json
```

结果目录：`evaluation/results/iterF91-108/reviewpi/20261201-relax-prompt-smoke50`；日志：`evaluation/relax-prompt-smoke50.log`。

## 4. 结果（3 轮真实判官，2026-12-01）

> 首次评测误用系统 Python（缺 `python-dotenv`）导致 judge 静默 mock；已用 `evaluation/.venv` 只重跑 eval，`judge_mock=false`。mock 产物在 `metrics_mock/`，不用于结论。

| 口径 | P | R | B | generated | covered GT |
|---|---:|---:|---:|---:|---:|
| matched-108 同 50（reviews_all） | 43.58 | 25.65 | 32.29 | 179 | 82.33 |
| 放宽提示词（reviews_all） | **33.64** | **36.24** | **34.89** | 324 | 116.33 |
| Δ | −9.94pp | **+10.59pp** | **+2.60pp** | +145 | +34.00 |
| matched-108 同 50（tips 投影） | 45.86 | 23.78 | 31.32 | 157 | 76.33 |
| 放宽提示词（tips 投影） | 40.38 | **28.76** | **33.59** | 213 | 92.33 |
| Δ（tips） | −5.48pp | **+4.98pp** | **+2.27pp** | +56 | +16.00 |

### 4.1 GT 类型（any-round，50 条 321 GT）

| 类型 | total | matched | 放宽 | gain | loss |
|---|---:|---:|---:|---:|---:|
| other | 102 | 24 | 36 | 17 | 5 |
| error | 88 | 21 | 28 | 12 | 5 |
| null | 81 | 20 | 28 | 13 | 5 |
| maintainability | 36 | 5 | 11 | 7 | 1 |
| contract | 35 | 10 | 16 | 8 | 2 |
| style/doc | 34 | 10 | 14 | 6 | 2 |
| performance | 30 | 5 | 10 | 7 | 2 |
| concurrency | 18 | 9 | 8 | 1 | 2 |
| resource | 16 | 5 | 5 | 3 | 3 |
| test | 14 | 4 | 7 | 3 | 0 |
| security | 9 | 1 | 3 | 2 | 0 |
| pre-existing | 2 | 0 | 1 | 1 | 0 |
| **合计新增 / 丢失** |  |  |  | **53** | **18** |

- 提示词直接目标（style/doc + test 并集）：46 条，matched 覆盖 14，放宽后覆盖 **21**（gain 9 / loss 2）。
- 召回增益不止风格类：other/error/null/contract/perf/maintainability 合计新增约 64 条（去重前），说明放宽「引入/加重」与证伪器的类型判断后，模型整体更少自我审查。
- 代价：324 finding（+81%），P3 137（+105），可维护/可读性/可测试性 147（+109）；tips 层丢弃 111 条 P3 风格类，其中 23 条命中 GT、覆盖 12 条唯一 GT。

### 4.2 覆盖率与成本

- coverage hunk：not-reached 426（base 467）、candidate 229（138）、no-issue 197（247）；repair/主链更愿意产出候选。
- token：26.91M vs 25.03M（+7.5%）；review 墙钟 9,243s vs 9,023s（+2.4%）。
- 判官稳定：3 轮 hits 均 109，covered 116/117/116。

### 4.3 决定

**建议续跑剩余 58 条**：50 条 smoke 上 reviews_all R +10.6pp、B +2.6pp；产品 tips 口径 R +5.0pp、B +2.3pp，且增益跨 error/null/contract/perf，不是单靠风格类噪声。precision 代价真实（reviews_all −10pp；tips −5.5pp），但按主目标 recall 与 B 都为正。全量 108 用于确认剩余 58 条是否同向，并给 C-12 一个完整证据。
