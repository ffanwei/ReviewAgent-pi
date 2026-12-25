# 官方判分包的运维补丁（不改判分逻辑）

已改为 **vendor**：官方 step2 / step2_5 / step3 / `score_profiles.py` 与 golden
comments 现在位于 `vendor/crb-official/`，运行时不再从外部仓复制。

唯一改动是批大小与单次调用超时，详见
[`vendor/crb-official/PATCHES.md`](../vendor/crb-official/PATCHES.md)：

| 文件 | 常量 | 官方值 | 本仓值 | 原因 |
|---|---|---:|---:|---|
| `step2_extract_comments.py` | `BATCH_SIZE` | 50 | 20 | 降低并发/内存与网关压力 |
| `step2_extract_comments.py` | `LLM_CALL_TIMEOUT` | （SDK 缺省 600） | 900 | 显式单次调用超时（client `timeout=`）；高峰延迟余量（2026-12-19） |
| `step2_5_dedup_candidates.py` | `BATCH_SIZE` | 30 | 10 | 同上 |
| `step2_5_dedup_candidates.py` | `LLM_CALL_TIMEOUT` | 30 | 900 | 判官模型更慢；30s 会把 31/48 个 review 打成 all-singletons 回退；600→900 为高峰余量（2026-12-19） |
| `step3_judge_comments.py` | `BATCH_SIZE` | 20 | 10 | 同上 |
| `step3_judge_comments.py` | `LLM_CALL_TIMEOUT` | 30 | 600 | 同上；单 pair 调用通常远低于此，留足余量；300→600 为高峰余量（2026-12-19） |
| `step3_judge_comments.py` | `REVIEW_TIMEOUT` | 1800 | 3600 | 单个 review 评估上限 30→60 分钟，避免慢判官窗口下 review 超时（2026-12-19） |

**不改**：`JUDGE_PROMPT`、system message、full golden×candidate 矩阵、TP/FP/FN
口径、`analysis/score_profiles.py`、`EvaluationState` 状态机。

上游来源与 commit 见 [`vendor/crb-official/UPSTREAM.md`](../vendor/crb-official/UPSTREAM.md)。
