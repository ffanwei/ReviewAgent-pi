# M-01 当前默认 91 条基线复跑

- Status: `done`
- 优先级：P0
- 分支：`exp-multifile-recall`
- 讨论归档：[discussion.md](discussion.md)

## 目标

用**当前默认配置**在 91 条交集上跑一轮，建立后续所有多文件改动的对照基线。

## 背景

- 现有 v3 baseline：91/91，P 38.1 / R 24.5 / B 29.8，但代码在 F-02 之前，审计无 `shards`，是单遍结果。
- `2026-11-22-full`：91/91，B 23.7，但配置是 compact + 检索预算实验组合，已按 ADR-0116 回退。
- 当前默认（split 开、compact/预算 off、evidence warn、confidence 0.3、repair off）**没有 91 条质量数据**。

## 方案

1. 用当前默认口径跑 91 条；并发可用 8 缩短墙钟，但需注明 findings 等价性依据。
2. judge 与 OCR 对照保持一致：`deepseek-v4-pro`，单轮；关键结论再补 3 轮。
3. 逐实例记录：文件数、hunk 数、shard 数、工具调用、token、findings、覆盖 GT、耗时。
4. 按文件数分档汇总：1 / 2–3 / 4–5 / 6–10 / 11–20 / 21+。
5. 与 v3、OCR 并排；对 ΔB 做按实例 bootstrap CI。

## 验收

- 91/91 `ok`，0 failed / 0 skipped。
- 报告包含：全量 P/R/B、6 档文件分档 P/R/B、tools/文件、findings/GT、token、shard 分布。
- 明确标注“当前默认”的配置摘要与 commit。
- 不改代码行为；只加运行与归档。

## 待决

- 并发用 1 还是 8；若用 8，先确认 findings 集合与串行等价。
- judge 单轮先跑，还是直接 3 轮。
- 是否复用同一 91 交集与 OCR 归档，避免换分母。

## 结果（2026-11-23）

- run-id `m01-default-c5-20261123`，commit `742623b`，实例并发 5，judge `deepseek-v4-pro` 单轮。
- 91/91 ok，0 failed / 0 skipped，metrics `missing_instances=0`。
- 全量：P 39.6% / R 22.3% / B **28.5%**；ΔB vs v3 −1.3pp（95% CI −5.1 ~ +2.5）；ΔB vs OCR −5.3pp（95% CI −9.7 ~ −0.7）。
- **91 条全部无分片**；实际送审 diff 最大 80,730 字符，低于 `maxShardChars=120000`。当前默认在 iterF91 上仍是单遍基线。
- 报告与复算脚本：`bench/experiments/2026-11-23-m01/`（`README.md`、`report.json`、`report.md`、`metrics-summary.json`、`analyze_m01.mjs`）。
- 原始结果、审计与日志在仓外：`D:/Project/bench/aacr-bench/evaluation/results/iterF91/reviewpi/m01-default-c5-20261123/`。
