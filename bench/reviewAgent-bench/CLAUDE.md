# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this repository is

Evaluation harness for the ReviewAgent (`review-pi`) code-review product. It is **not** the product code. It benchmarks `review-pi` against two independent benchmarks:

- **CRB (Code Review Bench)**: 50 offline PRs / 173 golden comments, official judge pipeline vendored under `vendor/crb-official/`. Scored with `analysis/score_profiles.py` profiles `strict / core / all` (F1 and F2 with β=2; leaderboard Overall = F2).
- **AACR-Bench v2 / v2.1**: framework vendored under `vendor/aacr-bench/evaluation/`. Scored by an LLM judge. **Default dataset since 2026-12-27: `data/aacr_bench_v2_1_runnable.jsonl`** (139 PRs / 805 reference comments = the runnable part of v2.1); `scripts/aacr_v2.py` uses it when `--dataset` is omitted. The older sets stay available for reproducing history and are not comparable with the default set: full v2 (151), full v2.1 (148), and the old `iterF91-108` split (`main` 39 + `small69` 69, v2 references). Judge code was not updated for v2.1 because upstream's scoring semantics did not change (see `vendor/aacr-bench/UPSTREAM.md`).
- **ReviewBench**: GitHub `review-bench/ReviewBench` 219 PRs (25-PR test set), golden under `vendor/reviewbench/golden/`; official Node/tsx judge under `vendor/reviewbench/scripts/eval/`. Repos/diffs are fetched on demand into `work/reviewbench/` by `scripts/reviewbench_prepare.py`.

External dependency is the `review-pi` CLI. This harness lives at `ReviewAgent-pi/bench/reviewAgent-bench/`, and `scripts/paths.py` defaults `REVIEW_PI_ROOT` to the enclosing `ReviewAgent-pi` checkout (falling back to a sibling checkout / `work/review-pi`); select a branch/worktree via `REVIEW_PI_ROOT`/`REVIEW_PI_CLI`.

`README.md` is the authoritative, detailed reference (flows, historical results tables, config table, data layering/naming conventions) — read the relevant section before running experiments or archiving results.

## Commands

Use the repo venv: `.venv/Scripts/python.exe` (Windows) / `.venv/bin/python` (POSIX). All scripts take `-X utf8` friendly paths and `sys.path` includes `scripts/`, so run them as `python scripts/<name>.py` from the repo root.

```bash
# Environment setup / self-check
powershell -ExecutionPolicy Bypass -File bootstrap.ps1   # or ./bootstrap.sh: venv + deps + data extract + doctor
python scripts/doctor.py [--online]                      # checks Python/Node/CLI/data/config/creds; never prints keys
python scripts/smoke.py --judge hy4-flash [--skip-judge] # 1-PR end-to-end smoke; spends real tokens

# CRB flow
python scripts/render_config.py --template configs/<cfg> --out work/configs/<cfg>
python scripts/run_crb_arm.py --arm <arm> --config work/configs/<cfg> --concurrency 8
python scripts/build_official_benchmark_data.py --results-dir work/arms/<arm>/results --out-dir work/official
python scripts/run_official_pipeline.py --stage-dir work/official --models deepseek-v4-pro hy4-flash MiniMax-M3.1-Flash
python scripts/assemble_official_report.py --stage-dir work/official --results-dir work/arms/<arm>/results --label "<label>" --out work/arms/<arm>/report.md
python scripts/compare_arms.py [--a <summary.json>] [--b <summary.json>] --out <report.md>

# ReviewBench flow
python scripts/reviewbench_prepare.py --set test [--min-changed-lines 1000 --max-changed-lines 3000 --limit 1]
python scripts/run_reviewbench.py --arm <arm> --config work/configs/<cfg> --prepared work/reviewbench/prepared-test.json
python scripts/reviewbench_judge.py --arm <arm> --provider openai --model <judge-model>
python scripts/reviewbench_report.py --arm <arm>

# AACR flow
python scripts/aacr_v2.py review --dataset <jsonl> --results-dir <dir> --config work/configs/<cfg> [--repo-dir D:/Project/bench/aacr-bench/evaluation/repo] --concurrency 4
python scripts/aacr_v2.py eval --dataset <jsonl> --results-dir <dir> --eval-rounds 1
python scripts/aacr_v2.py all --results-dir <dir> --config work/configs/<cfg>
# Separate-path conversion when review-pi already ran outside the bridge:
python scripts/aacr_v2_from_reviewpi.py --tasks-root <tasks-root> --results-dir <dir>
```

There is no test suite, linter, or build step in this repo. Verification is via `doctor.py`, `smoke.py`, and comparing judge outputs.

## Architecture / key mechanics

- **Central path resolution** — `scripts/paths.py` is imported by every script and reads shell env vars at import time: `CRB_ROOT`, `CRB_DATA_BUNDLE`, `CRB_DATA_ROOT`, `REVIEW_BENCH_WORK`, `REVIEW_PI_ROOT`, `REVIEW_PI_CLI`, `REVIEW_BENCH_ENV`, `REVIEW_BENCH_PY`. Path vars come from the **shell env**; model credentials come from `.env` (parsed per-script). `require_data()` / `require_crb()` fail fast with actionable messages.
- **CRB generation** (`run_crb_arm.py`) invokes `review-pi review --repo <head snapshot> --mr-diff <diff> --config <cfg>` per PR; outputs land in `work/arms/<arm>/{runs,results,logs}` and results are read from `runs/reviews_all.json`. Resume skips entries whose `results/*.json` has `status=ok`. `render_config.py` is text substitution (preserves JSONC comments) injecting the reviewer key/baseUrl into a template — note it also overrides `model.default` if `.env` has `REVIEW_MODEL` set.
- **CRB judging** — `build_official_benchmark_data.py` adapts our results into the official `benchmark_data.json` (tool name `review-pi`). `run_official_pipeline.py` runs per judge model: `step2_extract_comments` → `step2_5_dedup_candidates` → `step3_judge_comments` → `analysis/score_profiles.py --all-profiles --beta 2`, setting `PYTHONPATH=vendor/crb-official` and `MARTIAN_MODEL/BASE_URL/API_KEY`. Vendored steps differ from upstream only in batch sizes/timeouts (`vendor/crb-official/PATCHES.md`, `scripts/../patches/official-pipeline.md`); do not change judging logic. `assemble_official_report.py` reuses official `score_profiles` for report generation.
- **AACR bridge** — `vendor/aacr-bench/evaluation/aacr_reviewpi_bridge.py` runs `review-pi` against repo clones and writes Claude-schema result files `<safe_id>.json` (`review_output: [{file, line, summary, failure_scenario}]`, `safe_id = instance_id.replace("/", "__")`), mapping from `reviews_all.json` findings (`summary=title`, `failure_scenario=description`, path normalized). `aacr_v2.py eval` runs `python -m pipeline run --stage eval --reviewer claude`; `--reviewer claude` is only the result-schema name — the actual judge is `JUDGE_MODEL` from `.env`, no Claude CLI is used. Vendored AACR changes vs upstream are documented in `vendor/aacr-bench/UPSTREAM.md` (env-based CLI path, `AACR_ENV_FILE`/`REVIEW_BENCH_ENV`).
- **Evaluation reads `reviews_all.json`, not `reviews_eval.json`** (the latter is a presentation-filtered subset; offline comparisons using it are approximations, not re-judged results).
- **Data bundle** — `data/crb-offline/` is a self-contained zip bundle verified by `extract_data.py` (sha256 manifest); snapshots carry no `.git` and get a throwaway `git init` on extraction because review-pi needs a worktree.

## Repo conventions and data boundaries

- **Edit/commit:** `scripts/`, `configs/`, `vendor/`, `data/` (bundle), `results/`, `deps.lock`, `README.md` are tracked. Never commit `.env`, `work/` (rendered configs with keys, runs, judge caches, logs, extracted data), or per-run artifacts. `configs/` templates must keep `apiKey` empty.
- **New experiment flow** (README "评测系统与数据管理规范"): define config template in `configs/` (and dates dir in `results/YYYY-MM-DD-<主题>/`) → render to `work/configs/` → run into `work/` → judge via official pipeline → archive report/summary JSON/key metrics into `results/`, add a row to the README history tables. Offline recomputes/refilters must be labeled "不重跑 judge / 近似口径".
- **Vendor patches:** keep vendor diffs minimal and record any constant changes in `vendor/*/UPSTREAM.md` / `PATCHES.md` and `deps.lock`. Model ids with `/` (e.g. `tencent/deepseek-v4.1-flash`) generally require `reviewer.stripModelPrefix=false`.
- **Historical results** live in `results/` (tracked) and local raw artifacts in `work/` (gitignored); the README history tables are the canonical index. When citing scores always state benchmark, subset, judge model, rounds, review-pi commit and read口径 (`reviews_all` vs `reviews_eval`).
