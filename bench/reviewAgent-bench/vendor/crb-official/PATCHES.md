# Local changes vs upstream `23a35d0`

Only operational constants changed; no judging logic.

| File | Constant | Upstream | Here | Why |
|---|---|---:|---:|---|
| `code_review_benchmark/step2_extract_comments.py` | `BATCH_SIZE` | 50 | 20 | lower concurrency / gateway pressure |
| `code_review_benchmark/step2_extract_comments.py` | `LLM_CALL_TIMEOUT` | (SDK default 600) | 900 | explicit per-call timeout (client `timeout=`); peak-hour latency headroom (2026-12-19) |
| `code_review_benchmark/step2_5_dedup_candidates.py` | `BATCH_SIZE` | 30 | 10 | same |
| `code_review_benchmark/step2_5_dedup_candidates.py` | `LLM_CALL_TIMEOUT` | 30 | 900 | our judges are slower; 30s forced 31/48 reviews into all-singletons; raised 600→900 for peak-hour headroom (2026-12-19) |
| `code_review_benchmark/step3_judge_comments.py` | `BATCH_SIZE` | 20 | 10 | same |
| `code_review_benchmark/step3_judge_comments.py` | `LLM_CALL_TIMEOUT` | 30 | 600 | same; individual pair calls are usually far below this; raised 300→600 for peak-hour headroom (2026-12-19) |
| `code_review_benchmark/step3_judge_comments.py` | `REVIEW_TIMEOUT` | 1800 | 3600 | per-review evaluation cap 30→60 min; avoid timed-out reviews during slow judge windows (2026-12-19) |

**Unchanged:** `JUDGE_PROMPT`, system message, full golden×candidate matrix,
TP/FP/FN semantics, `analysis/score_profiles.py`, `EvaluationState`.

Observed effect (2026-12-16): step2_5 fallbacks 31/48 at 30s → 7/48 at 180s →
2/48 at 300s; step3 completed 50/50 reviews with 0 errors for all three judges.

2026-12-19: timeouts widened for peak-hour judge latency (user-requested);
the judged-result logic and score semantics are unchanged.

Reproduce the diff:

```bash
git -C <code-review-benchmark> diff 23a35d0 -- \
  offline/code_review_benchmark/step2_extract_comments.py \
  offline/code_review_benchmark/step2_5_dedup_candidates.py \
  offline/code_review_benchmark/step3_judge_comments.py
```
