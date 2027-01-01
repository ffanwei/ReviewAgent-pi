# Vendored AACR-Bench evaluation framework + v2 dataset

Source: <https://github.com/alibaba/aacr-bench>
Commit: `c6486859e14b686b3c2aa0176ac8376cc9b72e07` (2026-11-14, feat/dataset-v1-v2-layout)
License: Apache-2.0 (see `LICENSE`)

## What is vendored

- `evaluation/` core framework: `pipeline.py`, `schema.py`, `config.py`, `repo_utils.py`, `evaluate.py`, `judge.py`
- `evaluation/aacr_reviewpi_bridge.py`: review-pi → framework result-file bridge
- `evaluation/converters/aacr_bench.py`: AACR JSON → standard JSONL converter
- `evaluation/reviewers/`, `evaluation/hooks/`, `evaluation/mcp_*_finding_server.py`: OCR/Claude/Codex reviewers (not needed for review-pi eval, kept for completeness)
- `evaluation/report_aacr.py`, `evaluation/postprocess_aacr.py`: report / result cleanup helpers
- `evaluation/benchmark/AACR-Bench/v2/`: raw v2 `positive_samples.json` + `.meta.json` (sha256 `2e83975a…3010ba`)
- `evaluation/data/aacr_bench_v2.jsonl`: converted standard dataset, 151 instances (527 KB)
- `evaluation/benchmark/AACR-Bench/v2.1/`: raw v2.1 `positive_samples.json` + `.meta.json` (sha256 `68a15f30…93b4d1`), added 2026-12-27 from upstream commit `93c953cb5abf6bebe2c24871fd9a8000c865e84d` ("feat(dataset): add AACR-Bench v2.1"); upstream keeps the raw file under `dataset/v2.1/`, it is stored here next to v2. v2.1 = v2 with 81 reference comments removed after human review and 3 PRs dropped (148 PRs / 863 reference comments)
- `evaluation/data/aacr_bench_v2_1_runnable.jsonl`: **local derived subset, not an upstream file** (added 2026-12-27): the 139 PRs of v2.1 that review-pi could run on this machine (138 ok + 1 with no reviewable files; 805 reference comments), filtered from `aacr_bench_v2_1.jsonl`. Default AACR dataset for `scripts/aacr_v2.py` since 2026-12-27. The 9 excluded PRs: 7 whose commits no longer exist upstream and 2 whose repository download failed
- `evaluation/data/aacr_bench_v2_1.jsonl`: converted v2.1 standard dataset, 148 instances (converted with the vendored converter `--input benchmark/AACR-Bench/v2.1/positive_samples.json --validate`); instance ids and commits of the 148 PRs are identical to v2

Not vendored: `.venv`, `.env`, `results/`, `metrics/`, `repo/` clone cache, calibration/iteration datasets, benchmark configs, and experiment-specific `tmp-*` scripts.

## Judge / evaluation code vs the v2.1 upstream commit

The vendored framework stays at `c648685`. Between that commit and the v2.1 commit (`93c953c`, 6 commits) upstream changed `evaluation/judge.py`, `evaluate.py`, `config.py`, `converters/aacr_bench.py`, `pipeline.py`, `repo_utils.py` and the reviewer adapters, but **not the scoring semantics**: `judge.py` only reorganises the semaphore / LLM client per event loop, adds a persistent judge loop and stores the full `judge_reason` instead of the first 500 characters; `evaluate.py` adds streaming per-instance evaluation with a shard cache and keeps the same `evaluate_file_level_semantics` + `compute_cr_statistics` calls (upstream documents the aggregated metrics as field-for-field identical); `config.py` adds an `instances/` result layout with a fallback to the flat layout; the converter only adds `--version`. The vendored judge was therefore not updated for v2.1; only the dataset was added.

## Local changes vs upstream

- `aacr_reviewpi_bridge.py`: removed the hard-coded `D:/Project/ReviewAgent-pi/...` CLI path; default CLI now resolves from `REVIEW_PI_CLI` / `REVIEW_PI_ROOT` / sibling `../ReviewAgent-pi` (same convention as `scripts/paths.py`). Default repo clone cache points to `work/aacr/repo` instead of `evaluation/repo`.
- `aacr_reviewpi_bridge.py`: `read_usage` adds independent one-shot `coverageRepair.usage` and RQ-27 `candidateCompleteness.usage` to Agent usage; `token_usage_breakdown` keeps `agent` / `coverage_repair` / `candidate_completeness` separate so enabled experiments cannot under-report token cost.
- `evaluate.py`: judge `.env` now loaded from `AACR_ENV_FILE` / `REVIEW_BENCH_ENV` (defaults to `evaluation/.env`), so the shared `reviewAgent-bench/.env` is used.
- Everything else is upstream code unchanged.

## Usage

Prefer the repo wrapper `scripts/aacr_v2.py` (see root README). The framework's native workflow is still:

```bash
cd vendor/aacr-bench/evaluation
python -m pipeline run --stage eval --reviewer claude \
  --dataset data/aacr_bench_v2.jsonl \
  --results-dir <absolute results dir>
```

`--reviewer claude` is used only for the result schema (the bridge writes Claude-shaped
`review_output: [{file, line, summary, failure_scenario}]`); no Claude CLI is invoked in
the `eval` stage.
