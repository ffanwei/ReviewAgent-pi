# 2026-11-23 · M-01 当前默认 91 条基线

> 目的：给 exp-multifile-recall 的所有多文件改动提供“当前默认”对照基线。
> 结论先说：**当前默认 B 28.5%，与 v3 的 29.8% 统计上不可区分；91 条里没有任何一条触发分片**，因此这份基线仍是单遍结果，F-02 分片在本样本集上没有可测效果。

## 运行身份

| 项 | 值 |
|---|---|
| run-id | `m01-default-c5-20261123` |
| review-pi commit | `742623b937b2d7f4ae2aa8a13f2bedb3a3088102` |
| 数据集 | `bench/aacr-bench-v2/configs/iterF91.jsonl`（91 条 / 588 GT） |
| 配置 | `C:/Users/Li/.PiAgent/benchmark-aacr-v2.jsonc`（审计 digest `4225886446cd`） |
| 配置覆盖键 | `limits.findingScope.enabled=false`、`model.default=deepseek-v4.1-flash`、`reviewer.{apiKey,baseUrl,contextWindow,maxOutputTokens}` |
| judge | `deepseek-v4-pro`，单轮，`JUDGE_CONCURRENCY=10` |
| 规则 Skill | 未装载（与 v3 基线一致） |
| 实例并发 | 5（外部 harness `run_smoke.py --concurrency 5`） |
| 产物 | `D:/Project/bench/aacr-bench/evaluation/results/iterF91/reviewpi/m01-default-c5-20261123/`（仓外，按 ADR-0033 不入库） |

当前默认的其余参数走代码默认值（`packages/review-pi/src/shared/config-limits.ts`）：split 开 / `maxShardChars=120000` / `maxShards=12` / 片内 `concurrency=1`；`stageCompression=off`；`evidence.mode=warn`；`confidence.min=0.3`；`coverage.repair=off`；`retrieval` 全 0。

## 验收

- 91 / 91 `ok`，0 failed / 0 skipped，metrics `missing_instances=0`。
- 全量、6 档文件数、tools/文件、findings/GT、token、shard 分布均已产出。

## 全量结果

| 运行 | 样本 / GT | P | R | B | 覆盖 GT | 生成意见 | 命中生成 |
|---|---:|---:|---:|---:|---:|---:|---:|
| **当前默认** | 91 / 588 | 39.6% | 22.3% | **28.5%** | 131 | 280 | 111 |
| v3 baseline | 91 / 588 | 38.1% | 24.5% | 29.8% | 144 | 320 | 122 |
| OCR | 91 / 588 | 31.3% | 36.9% | 33.9% | 217 | 601 | 188 |

成对 bootstrap（5000 次，按实例有放回）：

- ΔB 当前 − v3：**−1.3pp**，95% CI **−5.1pp ~ +2.5pp**（跨 0，不可区分）
- ΔB 当前 − OCR：**−5.3pp**，95% CI **−9.7pp ~ −0.7pp**（当前显著落后）

## 按文件数（分桶固定取 v3 覆盖账本）

| 文件数 | 样本 / GT | 当前 P/R/B | v3 P/R/B | OCR P/R/B | ΔB 当前−v3 | ΔB 当前−OCR |
|---|---:|---|---|---|---:|---:|
| 1 | 11 / 37 | 56.5 / 40.5 / **47.2** | 50.0 / 43.2 / 46.4 | 41.2 / 40.5 / 40.9 | +0.8 | +6.4 |
| 2–3 | 25 / 103 | 31.8 / 23.3 / **26.9** | 32.4 / 24.3 / 27.7 | 30.3 / 28.2 / 29.2 | −0.8 | −2.3 |
| 4–5 | 21 / 115 | 33.3 / 20.0 / **25.0** | 36.9 / 27.0 / 31.2 | 28.9 / 39.1 / 33.3 | −6.2 | −8.3 |
| 6–10 | 13 / 105 | 43.8 / 22.9 / **30.0** | 43.8 / 27.6 / 33.9 | 34.2 / 43.8 / 38.4 | −3.8 | −8.4 |
| 11–20 | 17 / 175 | 42.2 / 20.6 / **27.7** | 34.8 / 18.9 / 24.5 | 27.7 / 33.7 / 30.4 | +3.2 | −2.8 |
| 21+ | 4 / 53 | 47.4 / 17.0 / **25.0** | 38.5 / 18.9 / 25.3 | 36.8 / 43.4 / 39.9 | −0.3 | −14.9 |

单位 %；ΔB 为 pp。分桶漂移 0 条（当前 arm 的覆盖文件数与 v3 完全一致）。

## 机制

| 指标 | 当前默认 | v3 baseline |
|---|---:|---:|
| tools / 文件（逐实例均值） | 7.30 | 7.42 |
| findings / GT | 0.48 | 0.54 |
| 非缓存 token | 4,618,886 | 6,888,985 |
| 总 token（含缓存读） | 54,396,038 | 53,104,139 |
| 评审总耗时 | 17,491s | 24,734s |
| rounds | 91 条全部 1 轮 | 90 条 1 轮 / 1 条 2 轮 |
| 分片分布 | **91 条全部无分片** | 91 条全部无分片 |

## 关键发现

1. **没有一条触发分片**。实际送审 diff 最大 **80,730 字符**（`microsoft__typescript-go@b970689`，53 个文件），低于 `maxShardChars=120000`；91 条全部走单遍路径。`exclusion-analysis.json` 里的 `diff_size`（最大 9.9MB）不是桥接实际使用的 merge-base diff，不能用来判断分片。
2. **当前默认与 v3 统计上不可区分，但比较口径混杂**：B 差 −1.3pp 的 CI 跨 0；但 v3 的配置快照把 `limits.coverage.repair` 覆盖为 **on**，本 run 走默认 **off**。因此 ΔB 同时包含复核开关与代码 commit 差异，不能当作纯 F-02/代码结论。
3. **仍落后 OCR 5.3pp**，且 CI 不跨 0；差距仍在 recall（22.3% vs 36.9%），precision 反而更高（39.6% vs 31.3%）。
4. **文件数问题独立于字符预算**：单条 diff 在 120k 字符内可塞下 53 个文件；tools/文件 7.30，findings/GT 0.48，输出仍不随 GT 扩张。下一步 M-02 按文件数分组是必要的，不能只靠现有字符分片。
5. **多文件退化归因**：86.8% 的 hunk 没有产生 candidate，62.8% 的漏检 GT 落在 no-candidate hunk；“文件从未被打开”只解释 14.9% 的漏检。详见 [`cause-analysis.md`](cause-analysis.md)。

## 数据与复算

- 逐样本结果、`.reviewpi/` 审计、日志（仓外）：
  `D:/Project/bench/aacr-bench/evaluation/results/iterF91/reviewpi/m01-default-c5-20261123/`
- metrics：同目录 `metrics_claude_20261123_222812.json`
- 汇总脚本：`bench/experiments/2026-11-23-m01/analyze_m01.mjs`
- 归因脚本：`analyze_multifile_cause.mjs`；输出 `cause.md` / `cause.json`；结论 `cause-analysis.md`
- 复核收益估算：`estimate_repair_effect.mjs`；输出 `repair-estimate.{md,json}`（用 v3 repair-on 近似，非纯 A/B）
- 本目录 `report.json` / `report.md` 为脚本输出；`metrics-summary.json` 只存 summary，不含逐样本。
- 全部同 91 交集 arm 的分档：`analyze_all91_buckets.mjs` → `all-91-buckets.{md,json}`；除 current/v3/OCR 外，补 F-09 full（91 条整跑）与旧 arm2（108 条全集 ∩ 91）。

## 限制

- 单轮 judge；小分桶（21+ 只有 4 条 / 53 GT）噪声大。
- v3 与当前 run 的代码 commit 不同；且 v3 配置覆盖了 `limits.coverage.repair=true`，本 run 为默认 false（91/91 审计均无 `coverageRepair`）。两次比较同时混入复核开关，不能归因到单一改动。
- v3 配置覆盖 true 时，同 1661 个 hunk 的账本为 candidate 246 / no-issue 849 / not-reached 566；本 run 为 candidate 219 / no-issue 0 / not-reached 1442。复核开启会把大量 not-reached 转成 no-issue，但 v3 只接受了 47 条补漏 finding，仍有 566 个 not-reached。
- 实例并发 5（v3 为 10）；未证明 findings 集合与串行等价，本 run 作为基线本身使用，M-03/M-04 需与它成对比较。
- 指标为文件级语义匹配，不校验行号；GT 约 77% 来自 AI 评论。
