# M-05 讨论归档

## 2026-11-23 · 立项

- 背景：全量 B 掩盖文件分档退化；小分箱样本少，单轮 judge 噪声大。
- 结论：M-05 建固定多文件子集与分档门禁，所有 M-03/M-04 改动按成对 run + CI 验收。
- 边界：子集只按文件数/规模选，不按 GT 类别或“我们表现好”的样本选；避免重蹈 F-06 过拟合。
- 依赖：M-01 的当前默认基线与同一 91 交集；M-05 与 M-01 一起定义子集，避免事后挑样本。
- 风险：子集太小导致 CI 过宽；门禁过严挡住有效改动。先记录，不急于卡死。

## 2026-11-24 · 冻结子集

- 决定：先冻结固定子集再做 M-02/M-03/M-04，避免事后挑样本。
- 规则：按 M-01 off run 的覆盖账本文件数 ≥ 6；分桶 6–10 / 11–20 / 21+，全取，共 34 条 / 333 GT。
- 基线（M-01 off，单轮 judge）：P 43.5 / R 20.7 / B 28.1；分桶 B 30.0 / 27.7 / 25.0。
- 命名：`exp-multifile-recall-M05-stage0-20261124`；子集 `bench/aacr-bench-v2/configs/iterF91-multifile34.jsonl`。
- 证据：`bench/experiments/exp-multifile-recall-M05-stage0-20261124/`（`select_subset.mjs`、`subset-manifest.json`、`subset-baseline.json`）。
- 后续：M-02 Stage 0 零模型分组；M-04/M-03 原型；Stage 2 成对 A/B 用 3 轮 judge。

## 2026-11-26 · 阻塞：等 M-04 新形态

- 状态改 **BLOCKED**：不跑正式 3 轮/91 成对，等待 M-04 多根因枚举产出新形态。
- 已就绪：34 条子集、manifest、基线、runner、报告模板。
- 解锁条件：M-04 10 条 smoke 通过 → 34 条成对 3 轮 → 门禁通过 → 才跑 91。
- 开跑前必须写死：judge 轮数与回归阈值（−1pp / −2pp）。

## 2026-11-26 · M-06 收口后仍 BLOCKED

- M-06 Stage 1 top-K not-reached 二遍 10 条 smoke 为 No-Go（B −1.1pp、P −9.8pp、选中 GT 检出率 10.7%），不跑 34/91。
- M-06 已按 DROPPED 收口，能力保留默认 off。
- M-05 没有新的默认开形态可验证，保持 **BLOCKED**；34 条子集、manifest、基线、runner 与报告模板继续保留。
- 若后续出现新的默认开候选（任何 recall/coverage 杠杆），再按“10 smoke → 34 成对 3 轮 → 91 成对”的门禁启动。
