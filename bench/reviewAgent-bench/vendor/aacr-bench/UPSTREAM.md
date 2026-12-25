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

Not vendored: `.venv`, `.env`, `results/`, `metrics/`, `repo/` clone cache, calibration/iteration datasets, benchmark configs, and experiment-specific `tmp-*` scripts.

## Local changes vs upstream

- `aacr_reviewpi_bridge.py`: removed the hard-coded `D:/Project/ReviewAgent-pi/...` CLI path; default CLI now resolves from `REVIEW_PI_CLI` / `REVIEW_PI_ROOT` / sibling `../ReviewAgent-pi` (same convention as `scripts/paths.py`). Default repo clone cache points to `work/aacr/repo` instead of `evaluation/repo`.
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
