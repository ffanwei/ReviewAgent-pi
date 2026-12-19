# code-review-bench：完整 50 PR 三段式基准（2026-12-03）

> 目的：把 CRB offline 全量 50 个 PR 按三段式路由跑完，与已完成的 2–10 子集合并，形成一次可对外引用的完整外部基准。
>
> 数据：50 PR / 173 golden，6 个仓库。
> 生成模型：`deepseek-v4.1-flash`（生产白名单内）。
> 判官：`deepseek-v4-pro`、`glm-5.3-flash`、`MiniMax-M3.1-Flash`；官方 step3 全矩阵语义，各自报分，不平均。

## 1. 三段式路由与配置

| 文件数 | 臂 | 配置 | 关键参数 |
|---|---|---|---|
| 1–10 | diffOnly | `benchmark-crb-three-1.json` | `diffOnly=true`，不暴露工具；1 文件实际只有 1 个实例 |
| 11–20 | E | `benchmark-crb-three-11-20.json` | 4 文件/片、`minFilesToSplit=11`、`maxShardChars=60k`、`maxShards=40`、full 六阶段、`maxRounds=1` |
| 21+ | C | `benchmark-crb-three-21plus.json` | 4 文件/片、`minFilesToSplit=21`、lite、`maxShards=40`、`maxRounds=1` |

生成并发 4；每个分片内部 `split.concurrency=2`。单实例超时 40 分钟。

**仓库口径**：benchmark 不提供仓库，GitHub `git clone` 在当前环境不可达；用 GitHub API + `raw.githubusercontent.com` 按每个 PR 的变更文件重建了 **head 快照**（20/20 实例全部拉取成功，0 missing）。这是“变更文件级快照”，不是全仓 clone；E/C 的工具只能读变更文件及其同目录内容，跨文件/调用链上下文弱于真实仓库。结果应视为该快照口径下的三段式基准。

## 2. 生成结果

| 项 | 值 |
|---|---|
| PR 数 | **50 / 50 成功，0 失败** |
| findings 总数 | **422** |
| token 总量 | **60,481,769** |
| 实例时长合计 | 17,103 秒（并发 4，实际墙钟更短） |
| 空 title/description | 0 |

分桶：

| 文件数 | PR 数 | findings | token | 平均时长 |
|---|---:|---:|---:|---:|
| 1 | 1 | 2 | 27,716 | 56s |
| 2–10 | 30 | 127 | 3,150,355 | 243s |
| 11–20 | 11 | 116 | 23,676,961 | 357s |
| 21+ | 8 | 177 | 33,626,737 | 731s |
| **合计** | **50** | **422** | **60,481,769** | **342s** |

21+ 的 token 主要由大 PR 驱动：106 文件的 `sentry-greptile#5` 单实例 44 findings、12.73M token；48 文件的 `keycloak#37429` 12 findings、3.18M token。

## 3. 判官结果（官方 step3 口径）

匹配语义：golden × candidate 全矩阵；candidate 命中任一 golden 即非 FP；TP 记被覆盖 golden 数；FP = 未命中任何 golden 的 candidate；profile 口径按 `score_profiles.py`。未做 `step2_5` 语义去重。

### 3.1 全量 50 PR

| 判官 | profile | P | R | F1 | F2 | TP/FP/FN |
|---|---|---:|---:|---:|---:|---|
| deepseek-v4-pro | All | 30.1% | 67.1% | 41.5% | 53.8% | 116/270/57 |
| deepseek-v4-pro | Core | 29.1% | 70.3% | 41.2% | 54.8% | 111/270/47 |
| deepseek-v4-pro | Strict | 26.6% | 70.5% | 38.7% | 53.0% | 98/270/41 |
| glm-5.3-flash | All | 30.5% | 67.1% | 42.0% | 54.1% | 116/264/57 |
| glm-5.3-flash | Core | 29.6% | 70.3% | 41.7% | 55.1% | 111/264/47 |
| glm-5.3-flash | Strict | 27.1% | 70.5% | 39.1% | 53.4% | 98/264/41 |
| MiniMax-M3.1-Flash | All | 31.0% | 68.8% | 42.7% | 55.3% | 119/265/54 |
| MiniMax-M3.1-Flash | Core | 30.1% | 72.2% | 42.5% | 56.4% | 114/265/44 |
| MiniMax-M3.1-Flash | Strict | 27.6% | 72.7% | 40.0% | 54.8% | 101/265/38 |
| **中位数** | **All** | **30.5%** | **67.1%** | **42.0%** | **54.1%** | — |
| **中位数** | **Core** | **29.6%** | **70.3%** | **41.7%** | **55.1%** | — |
| **中位数** | **Strict** | **27.1%** | **70.5%** | **39.1%** | **53.4%** | — |

**完整三段式基准：All F1 42.0 / F2 54.1；Core F1 41.7 / F2 55.1；Strict F1 39.1 / F2 53.4。**

判官一致性：

| 层级 | 两两一致率 | Cohen's κ | 三判官全一致 |
|---|---|---:|---:|
| pair（1,991 对） | 98.7% / 98.7% / 98.8% | 0.923 / 0.919 / 0.930 | 98.1% |
| golden 覆盖（173 条） | 97.7% / 97.1% / 97.1% | 0.948 / 0.934 / 0.934 | 96.0% |

2/3 多数投票（非官方 ensemble）与中位数几乎相同：All 30.5/67.1/42.0/54.1。

### 3.2 分桶（All profile，F1 / F2）

| 文件数 | deepseek-v4-pro | glm-5.3-flash | MiniMax-M3.1-Flash | 中位数 P/R/F1/F2 |
|---|---|---|---|---|
| 1 | 50.0 / 50.0 | 50.0 / 50.0 | 50.0 / 50.0 | 50.0/50.0/50.0/50.0（n=1，不可判） |
| 2–10 | 43.8 / 49.5 | 45.0 / 50.8 | 45.8 / 51.8 | 37.8/55.6/45.0/50.8 |
| 11–20 | 43.7 / 59.2 | 42.6 / 57.5 | 44.0 / 59.4 | 30.4/77.5/43.7/59.2 |
| 21+ | 37.7 / 55.2 | 38.5 / 55.9 | 38.9 / 56.8 | 25.3/80.0/38.5/55.9 |
| **全部** | **41.5 / 53.8** | **42.0 / 54.1** | **42.7 / 55.3** | **30.5/67.1/42.0/54.1** |

分桶规律：

- **召回随规模上升**：2–10 R 55.6 → 11–20 77.5 → 21+ 80.0。分片让大 MR 的每个文件都有机会被看到，21+ 的召回不再是瓶颈。
- **精确率随规模下降**：37.8 → 30.4 → 25.3。大 MR 输出更多 finding（21+ 177 条 vs 2–10 127 条），其中相当一部分不在稀疏 golden 里；这不等于全是误报，但会压低 P。
- **F1 缓慢下降**：45.0 → 43.7 → 38.5；**F2 在 11–20 最高（59.2）**，因为 F2 更重召回，11–20 的 R/F1 平衡最好。
- 1 文件只有 1 个 PR（grafana#90939，2 条 golden），50/50 没有统计意义，不能据此判断单文件路由。

## 4. 与 2–10 子集基线的关系

此前 30 个 2–10 PR 的官方 step3 三判官结果为 All F1 43.8–45.8；本次合并后 2–10 桶仍是 **43.8–45.8（F1）/ 49.5–51.8（F2）**，没有漂移。50 个整体降到 42.0，是 11–20/21+ 的 P 更低所致，不是 2–10 回退。

因此引用时应区分：

- 只谈 2–10：**All F1 45.0 / F2 50.8（中位数）**
- 谈完整三段式 50 PR：**All F1 42.0 / F2 54.1（中位数）**

## 5. 结论与限制

1. **完整三段式基准已建立**：50/50 成功，All F1 42.0、F2 54.1；分桶 F1 45.0 / 43.7 / 38.5。
2. **大 MR 的主要收益是召回**：11–20 R 77.5、21+ R 80.0，显著高于 2–10 的 55.6；代价是 P 降到 25–30%。
3. **判官非常稳定**：1,991 对三判官全一致 98.1%，golden 覆盖全一致 96.0%；三判官 F1 极差 ≤1.2pp。
4. **最大限制是仓库快照**：只含变更文件，E/C 的工具上下文弱于真实仓库；这会更不利于 E/C，因此 11–20/21+ 的数字应视为偏保守的下界，不能当作全仓上限。
5. **未做官方 `step2_5` 去重**：422 条 finding 按原样作为 candidate；若做语义去重，P 可能上升、F1 略升。
6. **判官不是 CRB 官方 Claude/GPT 三判官**：是三个跨厂商模型，结论只能写“官方 step3 匹配语义”，不能写“官方 leaderboard 成绩”。

## 6. 产物

| 类型 | 路径 |
|---|---|
| 生成结果（50 个） | `.scratch/code-review-bench/results/*.json` |
| 仓库快照 | `.scratch/code-review-bench/repo-snapshots/<taskId>/` |
| 快照清单 | `.scratch/code-review-bench/repo-snapshots-manifest.json` |
| 判官汇总（三模型） | `.scratch/code-review-bench/judge_official_summary_<model>.json` |
| 三判官对比 | `.scratch/code-review-bench/judge_official_compare.json` |
| 分桶/成本汇总 | `.scratch/code-review-bench/crb_three_stage_summary.json` |
| 生成脚本 | `.scratch/code-review-bench/run_crb_three_stage_rest.py` |
| 快照脚本 | `.scratch/code-review-bench/prepare_crb_repos.py` |
| 判官脚本 | `.scratch/code-review-bench/judge_crb_official.py`、`compare_judges_official.py`、`summarize_crb_three_stage.py` |
| 外部集 | `D:\Project\bench\code-review-benchmark\offline` |
