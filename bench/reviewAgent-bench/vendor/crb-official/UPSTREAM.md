# Vendored CRB official code

Source: <https://github.com/withmartian/code-review-benchmark>
Commit: `23a35d0d64f7de5a68e5679da08414e0edacea9b` (2026-11-20)
License: MIT (see `LICENSE`)

Only the offline judge/scoring path is vendored; download/export/label steps
(`step0`, `step1`, `step4`, `step5`, speed analysis) are omitted.

| Path | Purpose |
|---|---|
| `code_review_benchmark/step2_extract_comments.py` | extract candidate issues from review comments |
| `code_review_benchmark/step2_5_dedup_candidates.py` | group duplicate candidates |
| `code_review_benchmark/step3_judge_comments.py` | golden × candidate match matrix |
| `analysis/score_profiles.py` | strict/core/all profiles, P/R/F1/F2 |
| `golden_comments/*.json` | 50 PRs / 173 golden comments (5 repos) |

## Local changes

The three step modules differ from upstream only in batch sizes and per-call
timeouts, so slower OpenAI-compatible judge models do not fall back to
all-singletons. See `PATCHES.md` for the exact constants. The matching prompt,
matrix semantics and scoring code are unchanged.

## Running

The modules resolve `results/` relative to the current directory and read
`MARTIAN_MODEL` / `MARTIAN_BASE_URL` / `MARTIAN_API_KEY`. `scripts/run_official_pipeline.py`
sets all of these and points `PYTHONPATH` at this directory.
