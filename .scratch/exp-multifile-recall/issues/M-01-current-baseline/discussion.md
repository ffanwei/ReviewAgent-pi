# M-01 讨论归档

## 2026-11-23 · 立项

- 背景：现有 v3 29.8% 是 F-02 前单遍结果；`2026-11-22-full` 23.7% 是 compact + 预算实验配置，已回退。当前默认没有 91 条成绩。
- 结论：M-01 作为所有多文件改动的基线，先跑再改；没有它，无法判断 M-03/M-04 的收益。
- 口径：同一 91 交集 / 588 GT、同一 judge、文件级语义指标；并发与 judge 轮数在 ticket 待决。
- 风险：全量成本约 53M token、数小时；先确认并发等价性再跑。

## 2026-11-23 · 开工（并发 5）

- 决定：按用户指定，实例级并发 5 跑 91 条。F-03 只证明了分片并行的墙钟/429，findings 等价性需 replay 才能证明；本 run 本身就是基线，M-03/M-04 的收益按与它成对 run 比较，不依赖“并发等价”假设。
- 口径：`iterF91` 91 条；judge `deepseek-v4-pro` 单轮（与 v3/OCR 一致）；review-pi 当前 HEAD；不传 `--rule-skill`（与 v3 基线一致）；配置 `C:/Users/Li/.PiAgent/benchmark-aacr-v2.jsonc`（仅 `limits.findingScope.enabled=false`，其余走代码默认：split 开 / `maxShardChars=120000` / `maxShards=12` / 片内 concurrency 1 / stageCompression off / evidence warn / confidence 0.3 / repair off）。
- 运行：外部 harness `D:/Project/bench/aacr-bench/evaluation/run_smoke.py --dataset …/bench/aacr-bench-v2/configs/iterF91.jsonl --baseline …/iterF91-baseline.json --concurrency 5 --timeout-minutes 30 --eval-rounds 1 --run-id m01-default-c5-20261123`。
- 产物：`D:/Project/bench/aacr-bench/evaluation/results/iterF91/reviewpi/m01-default-c5-20261123/`（结果 JSON + metrics + `.reviewpi/` 审计）；全量 `.reviewpi` 不入库，按 ADR-0033 只归档汇总。

## 2026-11-23 · 结果

- 完成：91/91 `ok`，0 failed / 0 skipped；run `m01-default-c5-20261123`，commit `742623b`。
- 全量：当前默认 P 39.6% / R 22.3% / B **28.5%**；v3 38.1 / 24.5 / 29.8；OCR 31.3 / 36.9 / 33.9。
- ΔB：当前 − v3 = −1.3pp（成对 bootstrap 95% CI −5.1 ~ +2.5，跨 0）；当前 − OCR = −5.3pp（CI −9.7 ~ −0.7）。
- **关键发现**：91 条全部无分片。实际送审 diff 最大 80,730 字符（53 文件），低于 `maxShardChars=120000`；当前默认在 iterF91 上仍是单遍基线，F-02 没有可测效果。`exclusion-analysis.json` 的 `diff_size` 是 base..head 口径，不是桥接实际使用的 merge-base diff。
- 机制：tools/文件 7.30（v3 7.42）；findings/GT 0.48（v3 0.54）；非缓存 token 4.62M（v3 6.89M）；评审总耗时 17,491s（v3 24,734s，受实例并发 5 vs 10 影响）；rounds 全部 1。
- 6 档：4–5 档 −6.2pp、6–10 档 −3.8pp 相对 v3 回退；11–20 档 +3.2pp；21+ 档 −0.3pp（仅 4 条）。仍落后 OCR 的档位主要是 4–5、6–10、21+。
- 证据：`bench/experiments/2026-11-23-m01/README.md`、`report.{json,md}`、`metrics-summary.json`、`analyze_m01.mjs`；逐样本产物在仓外。

## 2026-11-24 · 多文件退化归因

- 问题：多文件变差是“文件太多混在一起”，还是“后面的文件没读到该读的”？
- 方法：把 588 条 GT 逐条映射到 coverage 账本与 toolCallLog（get_file 范围），区分无候选、文件未打开、有候选但报错问题。
- 结论 1：主因是单遍候选枚举收缩。86.8% 的 hunk 为 not-reached；62.8% 的漏检 GT 在这些 hunk；candidate hunk 的 GT recall 40.1%，not-reached 仅 5.9%。
- 结论 2：文件未打开是第二层损失，占漏检 GT 14.9%（11+ 文件时约 31%）。已读文件 GT recall 24.9%，未读 2.9%。
- 结论 3：不是“尾部文件”问题。位置五分位的读取率从 68.2% 降到 48.7%，但 candidate 率基本平、GT recall 非单调；≥4 文件实例后半 recall 反而略高。
- 结论 4：37.0% 的漏检 GT 已在 candidate hunk，属于“看到区域但判断错”；分组/覆盖枚举不能全修。
- 反事实（上限）：只补未读文件 +2.6pp；把已读文件的 not-reached hunk 都变成 candidate +14.0pp；两者同时 +16.6pp，可接近 OCR。
- 全文：`bench/experiments/2026-11-23-m01/cause-analysis.md`；脚本 `analyze_multifile_cause.mjs`，输出 `cause.{md,json}`。

## 2026-11-24 · 复核（coverage repair）口径差异

- 问题：账本已有 not-reached，为什么还有大量 not-reached 和未读文件？是不是复核没开？
- 确认：M-01 走当前默认 `limits.coverage.repair.enabled=false`，91/91 审计均无 `coverageRepair`；v3 baseline 的配置快照覆盖 `limits.coverage.repair=true`，91/91 开启。
- 同 1,661 个 hunk：M-01 账本 candidate 219 / no-issue 0 / not-reached 1,442；v3 为 candidate 246 / no-issue 849 / not-reached 566。账本只是记录，复核才负责把 not-reached 缺口再送模型。
- 复核不是全量兜底：v3 共 630 请求、送 1,461 hunk、覆盖 896，no-issue 849 / candidate 160，最终 accepted 47 / rejected 198，仍有 566 not-reached；受 maxRequests=8、maxHunksPerRequest=6、maxChars=24k 与排序预算限制。
- 复核不解决“文件未读”：它的输入是 diff hunk 账本，不是 `get_file`；不强制打开文件。文件级覆盖要靠 M-03 逐组独立检视或显式文件覆盖要求。
- 影响：M-01 vs v3 的 ΔB 混杂复核 on→off；M-03/M-04 的 A/B 必须固定同一 repair 口径。

## 2026-11-26 · 全量 91 交集实验盘点

- 问题：除 current / v3 / OCR 三组外，本地还有哪些覆盖同一 91 交集的完整实验数据？
- 盘点：review-pi 侧真正 91 条整跑的是 v3、M-01、F-09 full（`full-20261122`）；OCR 是 113 条全集取 91 交集；旧 `aacr_bench_v2/reviewpi/arm2`（2026-11-16）是 108 条全集取 91 交集。`f07*`/`f08*`/`f18*` 都只有 10 或 20 条，`f03*` 只有 3 条，不算完整 91。
- F-09：91/91，P 36.0 / R 17.7 / B **23.7**；compact + 检索预算（3/4/40 万）、confidence 0.3、evidence warn、repair off；相对 v3 ΔB −4.6pp（CI −8.3~−1.1），已按 ADR-0116 回退，不做默认。
- 旧 arm2：91 交集 B **10.9**（P 7.8 / R 18.0），findings 1,242 条；广上下文旧 arm，precision 极低，只能作历史下界，不能与当前默认直接比较。
- 分档：F-09 在 1–5/6–10/11–15/16–20/21+ 的 B 为 26.9/26.1/20.0/**13.2**/21.9，16–20 最差；旧 arm2 为 12.5/12.8/7.8/7.4/5.4，呈近似单调下降，但 precision 只有 5–9%，不能用来证明当前代码的文件数效应。
- 证据：`bench/experiments/2026-11-23-m01/all-91-buckets.{md,json}`；脚本 `analyze_all91_buckets.mjs`。
