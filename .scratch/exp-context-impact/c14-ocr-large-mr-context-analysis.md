# C-14 大 MR 差距：OCR 的分组/预算 vs 我们的单遍覆盖

> 日期：2026-12-01
> 数据：`2026-12-01-noextra-think-matched-108`（default，108 条 / 676 GT）vs OCR 108（91×3 + missing17，同一 676 GT）；文件数取自各实例的 `diff --git` 唯一新侧路径。
> 复算：`.scratch/exp-context-impact/analyze_large_mr_context.py`、`analyze_filecount_gap.py`
> 关联：C-14、`ocr-gap-by-filecount.md`

## 1. 结论

**不是「OCR 一次 prompt 里的 diff 比我们多」，而是 OCR 把大 MR 拆成多个语义组，每组一个独立 sub-agent，各自有 plan、tool loop 和预算；我们整包一次 review，覆盖补漏只有 8 次请求 / 24k 字符的硬上限。**

三条事实：

1. **我们的 diff 没有被截断**：各文件数桶的 `not-reached` 原因里 `truncated = 0`；lvgl 实例 `truncated=false`。`mrBoundary` 的 `too-many-files` 只是**降级标注**，不裁输入。
2. **大 MR 的 not-reached 主因是 `budget`**：11–20 桶 60.0%、21+ 桶 77.4% 的 hunk 未覆盖原因是 `budget`，来自 coverage repair 的请求/字符上限（`maxRequests=8`、`maxChars=24000`），不是 diff 缺失。
3. **我们的上下文/工具使用量远低于 OCR，而且不随文件数增长**：get_file 稳定在 ~10–15 次/实例；OCR 的 file_read 从 30 涨到 155 次/实例，code_search 从 31 涨到 196 次/实例。大 MR 上 OCR 输入 token 是我们的 7–9 倍。

一句话：**我们不是「读得少」这么简单——我们根本没读那么多（工具调用不扩展），而 OCR 读得多是因为分组后每组都能独立多轮读；瓶颈是单遍 + 覆盖补漏预算，不是 diff 输入被裁掉。**

## 2. 按文件数的数据

| 文件数 | 实例 | 平均 hunk/实例 | 我方 not-reached | 其中 budget | no-signal | 我方轮次 | 我方 get_file | OCR file_read | 我方 search | OCR search | 我方输入+cache | OCR 输入 | OCR 组数 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 13 | 8 | 17.3% | 0% | 17.3% | 1.0 | 9.7 | 20.1 | 7.0 | 26.3 | 0.34M | 1.01M | 1.0 |
| 2 | 14 | 6 | 30.8% | 0% | 30.8% | 1.1 | 10.9 | 14.7 | 7.7 | 16.0 | 0.41M | 0.71M | 1.0 |
| 3 | 16 | 4 | 12.9% | 0% | 12.9% | 1.0 | 11.1 | 16.5 | 7.5 | 18.3 | 0.35M | 0.71M | 1.0 |
| 4 | 8 | 12 | 27.6% | 0% | 27.6% | 1.0 | 9.5 | 24.0 | 7.0 | 28.3 | 0.41M | 1.73M | 1.1 |
| 5 | 14 | 14 | 41.0% | 0% | 41.0% | 1.0 | 11.9 | 30.0 | 8.1 | 30.6 | 0.53M | 1.58M | 1.9 |
| **6–10** | 18 | 21 | 30.4% | 9.4% | 21.0% | 1.0 | 14.7 | 38.7 | 9.6 | 37.4 | 0.63M | 1.81M | 2.6 |
| **11–20** | 21 | 36 | **70.6%** | **60.0%** | 10.6% | 1.0 | 12.9 | 74.4 | 10.1 | 83.1 | 0.54M | 3.92M | 4.1 |
| **21+** | 4 | 63 | **85.3%** | **77.4%** | 7.9% | 1.0 | 20.5 | 155.2 | 18.5 | 195.5 | 1.08M | 10.02M | 5.5 |

- 我方 `get_file` 在 1–20 文件之间几乎不增长（9.7 → 12.9），OCR `file_read` 从 20 涨到 74；21+ 时 OCR 是 155。
- 我方输入+cache 在 11–20 桶约 0.54M，OCR 3.92M；21+ 我方 1.08M，OCR 10.02M。
- OCR 组数随文件数增长（1.9 → 2.6 → 4.1 → 5.5），每组平均文件数 2.3 → 2.4 → 3.7 → 2.8；从来没有一个 sub-agent 看完整的大 MR。
- 11–20 桶 `mrBoundary` 20/21 例 `too-many-files`，21+ 3/4 例；但 `truncated` 原因恒为 0。边界标注与 not-reached 强相关，但**不是裁输入**。

## 3. OCR 的代码：分组 + 子代理

- `internal/agent/grouping.go`：
  - `GROUPING_MIN_FILES = 4`、`GROUPING_BUNDLE_LINE_THRESHOLD = 200`：≥4 文件时先判断行数；行数超过阈值走 LLM 语义分组，否则打包。
  - `maxFilesPerGroup = 10`：任何组超过 10 文件会被 `enforceMaxFilesPerGroup` 再切开。
  - `enforceGroupTokenBudget`：组内 diff 超 token 上限时退化为逐文件组。
  - 分组结果 `FileGroup` 进入 `dispatchSubtasks`，每组一个 sub-agent；`MaxConcurrency` 缺省 8，组间并发。
- `grouping_task_system.md`：按模块/生产者-消费者/i18n 变体/同目录同关注点分组；每个文件恰好一个组；每组最多 10 文件。
- `main_task_system.md` 的 **Strict Focus Rules**：
  - “Review every file listed in `<review_files>` individually.”
  - “Before calling `task_done`, confirm you have given every `<file>` its own pass.”
  - 每个组在自己的提示里只看到本组文件，天然是 ≤10（实际 2–7）个文件的小上下文。
- 每组还有自己的 plan 阶段（`PLAN_MODE_LINE_THRESHOLD=50`、`PLAN_MODE_GROUP_LINE_THRESHOLD=100`）和完整 tool loop。

OCR 的 `maxFilesPerGroup=10` 和我们的 `maxFiles=10` 数值相同，但语义完全不同：**OCR 是把 >10 切开、每组独立跑；我们是把 >10 标成 degraded、仍在一遍里跑。**

## 4. 会话对照：lvgl@e526b2a（35 文件 / 67 hunk）

### 我方

- coverage：35 文件 / 67 hunk；candidate 6、no-issue 4、**not-reached 57（85%）**；原因 `budget 50` + `no-signal 7`。
- 1 轮（`maxRounds=3`，实际 1 轮结束）；42 次工具调用；`get_file` 约 20 次；输入 32.7k + cache 1.12M，输出 24.6k。
- coverage repair：`requests=8`（上限），`hunksSent=11`，`hunksCovered=4`，`skippedByBudget=50`；6 个补漏候选全被拒。
- `truncated=false`，`mrBoundary=boundary-unmeasurable`；diff 没有被裁。

### OCR

- 34 文件、**8 个语义组**：6 / 1 / 6 / 7 / 2 / 4 / 5 / 3 文件；单组最多 7 文件，平均 4.25。
- 37 条评论；**431 次工具调用**：file_read 189、code_search 206、file_find 16、file_read_diff 8、code_comment 12。
- 输入 7.44M token、输出 186k、总 7.63M；耗时 5m37s。
- 每个组独立 plan + tool loop；组间并发（缺省 8）。

**同一个 MR，OCR 走 8 个小上下文、431 次工具调用；我们走 1 个大上下文、42 次工具调用，覆盖补漏最多 8 次请求。** 差距不是 diff 输入少，而是探索/覆盖的预算和分解方式。

## 5. 为什么差距从 5 个文件开始

- OCR 的分组阈值是 **4 文件**。5 文件桶 OCR 平均 1.9 组、每组 2.3 文件；6–10 桶 2.6 组、每组 2.4 文件。我们从 5 文件起仍是一遍。
- 5 文件桶的 gap 还小（R +2.6pp），因为行数可能没超过 200、OCR 也可能打包；6–10 桶 gap +6.9pp，11–20 +8.0pp，21+ +26.4pp。
- 5–10 桶我方 not-reached 主要是 `no-signal`（41% / 21%），即模型在一遍里没产出候选；11+ 转成 `budget`（60% / 77%），即 coverage repair 被上限截住。两种都指向同一件事：**单遍 + 固定预算不能覆盖大 MR**。

## 6. 对 C-14 的建议

1. **做 diff 侧的变更切片**：≥4 文件时按文件/变更符号切片，每组 ≤10（目标 2–6）文件，每组一个独立检视 pass，各自带覆盖账本和预算。最小可行版是**按文件顺序切片**，不引入 LLM 语义分组（本分支边界明确“不做文件-语义分组重跑”，M-03 已失败；语义分组若要做，应作为 C-05 重新评估，而不是顺手加）。不要只把 `maxFiles` 从 10 调大——那只会去掉告警，不会增加覆盖。
2. **覆盖补漏按组/按 hunk 预算**：现在全局 `maxRequests=8` / `maxChars=24000` 是硬顶；应按组或按 hunk 数缩放，或每组独立 repair。注意 exp-repo-review 的 cap8 vs cap16 实验：提高 cap 有收益但成本高，且 77 个 budget hunk 只换 1 条明确 GT，**单靠加 cap 收益有限**。
3. **提示词加“每个文件/每个 hunk 都要过一遍”的纪律**：OCR 的 Strict Focus Rules 是正面要求；我们目前靠事后 coverage ledger + repair，模型没有“必须覆盖”的显式指令。
4. **把 boundary 超界当作分组信号**：`too-many-files` 目前只标 degraded；应触发分组/分片，而不是继续单遍。
5. **度量**：按组统计 not-reached；C-14 验收保持“11–20、21+ 的 not-reached 显著下降；R 对 OCR 差距缩小 ≥5pp”，但要预期主要收益来自分组/预算，不是 boundary 数值。

## 7. 限制

- 21+ 只有 4 个实例（lvgl 37、ollama 23、gofr 24、typescript-go 53），结论以 11–20（21 例 / 201 GT）为主。
- OCR 的 `file_read`/`code_search` 是总调用数，可能包含同一文件的重复读取和跨组重复；不能等同于唯一上下文量，但能反映探索强度。
- OCR 的 `files_reviewed` 在 21+ 平均 18.5，也不是“每个文件都读”；它的优势是分组后的**分配**，不是绝对全覆盖。
- 两边架构不同（我们六阶段单 pass + coverage repair；OCR 分组 sub-agent + 组内 plan/tool loop），不是单因素 A/B。
