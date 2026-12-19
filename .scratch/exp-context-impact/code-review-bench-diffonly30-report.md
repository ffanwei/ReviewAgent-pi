# code-review-bench：2–10 文件 diffOnly 30 PR 试跑报告（2026-12-03）

> 目的：用外部集 `D:\Project\bench\code-review-benchmark` 的 2–10 文件 PR 验证三件事：
> 1) `review-pi` 输出能否映射成 benchmark 候选；2) 判官能否跨中英文语义匹配；3) 成本/时间。
> 数据：30 个 2–10 文件 PR（外部集 50 个中的 30 个），81 条 golden comment。
> 配置：`~/.PiAgent/benchmark-c14-three-small.json`（`diffOnly=true`、`maxRounds=3`、六阶段但无工具）。
> 运行：空 repo（不读工作树）、4 并发、`--no-progress`。

## 1. 生成结果

| 项 | 值 |
|---|---|
| PR 数 | 30 / 30 成功，0 失败 |
| finding 总数 | **127**（2–10 条/PR） |
| token 总量 | **3.15M**（105k/PR） |
| 墙钟 | 约 25 分钟（4 并发） |
| path + line 落在变更 hunk 内 | **127 / 127（100%）** |
| 空 title/description | 0 |

输出映射结论：`reviews_all.json` 的 `file` / `line` / `title` / `description` 可以直接映射成 benchmark 的候选（`path` / `line` / `body`），不需要额外解析。

## 2. 判官结果

判官：`deepseek-v4-pro`，使用 benchmark 原始 `JUDGE_PROMPT`，1 轮，候选文本 = title + description + tips.review。

| 口径 | P | R | B | 命中 finding | 覆盖 golden |
|---|---:|---:|---:|---:|---:|
| **All**（173 类全含） | **41.7%** | **55.6%** | **47.7%** | 53 / 127 | 45 / 81 |
| **Core**（排除 style/speculative） | **40.9%** | **58.7%** | **48.2%** | 52 / 127 | 44 / 75 |
| **Strict**（只含 bug/security/concurrency/data/api） | **36.2%** | **59.4%** | **45.0%** | 46 / 127 | 38 / 64 |

- 召回在 Strict/Core 反而更高，因为外部集不少 golden 是 style / test_gap / doc_defect / speculative；本仓提示词本来就抑制这些类型。
- 精确率 36–42%，说明有相当一部分 finding 不在 golden 里；不一定是误报，也可能是 golden 未覆盖的真实问题，需人工抽样确认。

## 2.1 官方 step3 全矩阵三判官重算（2026-12-03 补）

上一节的 47.7 是简化匹配：每条 finding 命中第一条 golden 就 break，P = 命中 finding 数 / 全部 finding。CRB 官方 `step3_judge_comments.py` 不是这个口径，因此按官方语义重算：

- **全矩阵**：每条 golden × 每条 candidate 都判一次（30 PR、127 findings、81 golden，共 359 对/判官）；
- candidate 命中任一 golden 即非 FP；TP 记**被覆盖的 golden 数**，不是命中 finding 数；
- FP = 没有命中任何 golden 的 candidate；
- profile 口径按 `score_profiles.py`：P = `tp_in/(tp_in+fp_all)`，R = `tp_in/(tp_in+fn_in)`；
- 未做官方 `step2_5` 语义去重（review-pi findings 本身已按内容去重），也未走 GitHub PR 评论管线。

判官按固定口径：`deepseek-v4-pro`、`glm-5.3-flash`、`MiniMax-M3.1-Flash`；每个判官独立跑完整矩阵、各自报分，不平均。

| 判官 | profile | P | R | F1 | F2 | TP/FP/FN |
|---|---|---:|---:|---:|---:|---|
| deepseek-v4-pro | All | 36.7% | 54.3% | 43.8% | 49.5% | 44/76/37 |
| deepseek-v4-pro | Core | 36.1% | 57.3% | 44.3% | 51.3% | 43/76/32 |
| deepseek-v4-pro | Strict | 32.1% | 56.2% | 40.9% | 48.9% | 36/76/28 |
| glm-5.3-flash | All | 37.8% | 55.6% | 45.0% | 50.8% | 45/74/36 |
| glm-5.3-flash | Core | 37.3% | 58.7% | 45.6% | 52.6% | 44/74/31 |
| glm-5.3-flash | Strict | 32.7% | 56.2% | 41.4% | 49.2% | 36/74/28 |
| MiniMax-M3.1-Flash | All | 38.3% | 56.8% | 45.8% | 51.8% | 46/74/35 |
| MiniMax-M3.1-Flash | Core | 37.8% | 60.0% | 46.4% | 53.7% | 45/74/30 |
| MiniMax-M3.1-Flash | Strict | 33.9% | 59.4% | 43.2% | 51.6% | 38/74/26 |
| **中位数** | **All** | **37.8%** | **55.6%** | **45.0%** | **50.8%** | — |
| **中位数** | **Core** | **37.3%** | **58.7%** | **45.6%** | **52.6%** | — |
| **中位数** | **Strict** | **32.7%** | **56.2%** | **41.4%** | **49.2%** | — |

判官一致性：

| 层级 | 两两一致率 | Cohen's κ | 三判官全一致 |
|---|---|---:|---:|
| pair（359 对） | 98.6% / 99.4% / 98.6% | 0.945 / 0.978 / 0.946 | 98.3% |
| golden 覆盖（81 条） | 96.3% / 97.5% / 96.3% | 0.925 / 0.950 / 0.925 | 95.1% |

补充：2/3 多数投票（非官方 ensemble）All P 37.5 / R 55.6 / F1 44.8 / F2 50.7。

与简化口径的差异：All F1 从 47.7 降到 **43.8–45.8**，主要因为官方把 74–76 条未命中任何 golden 的 candidate 全部计入 FP，P 从 41.7 降到 36.7–38.3；R 基本不变（54.3–56.8 对 55.6）。三判官之间分数极稳（All F1 极差 2.0pp），说明判官不是这次不确定性的主要来源。

**对外表述**：外部 offline 子集（30 PR / 81 golden），官方 step3 匹配语义 + 三个跨厂商判官，All 口径 F1 43.8–45.8、F2 49.5–51.8；不是 CRB 官方 Claude/GPT 三判官，也不是 leaderboard 成绩。

产物：`judge_official_summary_<model>.json`、`judge_official_cache_<model>.json`、`judge_official_compare.json`；脚本 `judge_crb_official.py`、`compare_judges_official.py`。

## 3. 与内部集 2–10 的对比

| 集 | PR 数 | GT | P | R | B |
|---|---:|---:|---:|---:|---:|
| 本仓 iterF91-108 2–10（diffOnly） | 70 | 378 | 45.0% | 31.0% | 36.7% |
| 外部 code-review-bench 2–10（本报告） | 30 | 81 | 41.7% | 55.6% | 47.7% |

外部集召回明显更高、精度略低。差异主要不是模型变好，而是：

- 外部 golden 是人工精选的高信号问题，每 PR 2–5 条，密度低；
- 本仓 2–10 的 378 条 GT 里包含大量难例/稀疏问题；
- 判官不同（deepseek-v4-pro vs 本仓内部判官）且只跑 1 轮；
- 本仓 R 的分母是 file_semantic_match/expected，外部是 semantic match/所有 golden。

**不能把 47.7 直接和 leaderboard 比**；要和 leaderboard 对齐，需用 benchmark 的 Claude/GPT 判官和 3 轮。

## 4. 零命中 PR 抽查

5 个 PR 为 0 命中：cal.com#22345、discourse commit 267d8be、sentry#92393、sentry#95633、grafana#107534。

抽查结论：判官不是“见谁都匹配”：

- cal.com#22345：golden 是 Low bug（不可达分支）+ Medium speculative；我们的 3 条是 `ANY(${array})` 空数组、测试覆盖等，确实不是同一问题。
- sentry#95633：golden 是 style（magic number 50）和 doc_defect（docstring 不匹配）；我们是队列失败重试、背压、shutdown 等 bug，判官判不匹配合理。
- sentry#92393：golden 是分页器负 offset/日期 TypeError；我们的 7 条是 Redis ZSet span buffer，内容确实不同。

## 5. 结论

1. **输出映射通过**：127/127 的 file+line 在变更 hunk 内，格式可直接喂 benchmark。
2. **判官可用且稳定**：跨中文 finding / 英文 golden 能正确匹配；零命中案例经抽查是内容不同，不是判官失效。官方 step3 全矩阵下三判官 All F1 43.8–45.8，pair 级一致率 ≥98.6%、golden 级 ≥96.3%。
3. **成本低于预估**：3.15M token（105k/PR），比可行性报告的 4.5–6M 低；30 个 PR 约 25 分钟。
4. **外部 2–10 可以跑**；但对外比较需统一判官/匹配口径，内部比较要注意 GT 口径不同。官方 step3 口径应以 43.8–45.8（F1）/ 49.5–51.8（F2）为准，不再使用简化口径的 47.7。
5. 下一步：11–20（11 个，需要仓库）和 21+（8 个，先把 `maxShards` 提到 32，单独处理 106 文件 PR）。

## 6. 产物

| 类型 | 路径 |
|---|---|
| 生成结果 | `.scratch/code-review-bench/results/*.json`（30 个） |
| 原始 reviews | `.scratch/code-review-bench/runs/<taskId>/runs/reviews_all.json` |
| 日志 | `.scratch/code-review-bench/logs/*.log` |
| 判官汇总（简化） | `.scratch/code-review-bench/judge_summary.json` |
| 判官汇总（官方 step3，三判官） | `.scratch/code-review-bench/judge_official_summary_{deepseek-v4-pro,glm-5.3-flash,MiniMax-M3.1-Flash}.json` |
| 三判官对比 | `.scratch/code-review-bench/judge_official_compare.json` |
| 运行脚本 | `.scratch/code-review-bench/run_crb_diffonly.py` |
| 判官脚本（简化） | `.scratch/code-review-bench/judge_crb.py` |
| 判官脚本（官方 step3） | `.scratch/code-review-bench/judge_crb_official.py`、`compare_judges_official.py` |
| 外部集 | `D:\Project\bench\code-review-benchmark\offline` |
