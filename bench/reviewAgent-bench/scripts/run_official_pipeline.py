"""Run the CRB official judge pipeline once per judge model.

Per model (same number of runs as the official benchmark: one per judge):
  step2_extract_comments -> step2_5_dedup_candidates -> step3_judge_comments
  -> analysis/score_profiles.py --all-profiles --beta 2

Uses the vendored official package under vendor/crb-official with our
OpenAI-compatible judge models. Input is <stage>/results/benchmark_data.json
(built by build_official_benchmark_data.py). Credentials come from
REVIEW_BENCH_ENV (.env by default).
"""
from __future__ import annotations

import argparse
import os
import subprocess
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")

sys.path.insert(0, str(Path(__file__).resolve().parent))
import paths  # noqa: E402

BENCH = paths.WORK
STAGE = BENCH / "official"
OFFLINE = paths.CRB_ROOT
SCORE = OFFLINE / "analysis" / "score_profiles.py"
PY = paths.PY
ENV_FILE = paths.ENV_FILE
TOOL = "review-pi"
MODELS = ["deepseek-v4-pro", "hy4-flash", "MiniMax-M3.1-Flash"]


def read_env() -> dict[str, str]:
    if not ENV_FILE.exists():
        raise SystemExit(f"missing credentials file: {ENV_FILE} (copy .env.example to .env)")
    out: dict[str, str] = {}
    for raw in ENV_FILE.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        if line.startswith("export "):
            line = line[len("export ") :]
        key, _, value = line.partition("=")
        out[key.strip()] = value.strip().strip("'\"")
    return out


def safe_model_name(model: str) -> str:
    """Match the official step modules' results directory naming."""
    return model.strip().replace("/", "_")


def run_step(stage: Path, model: str, name: str, args: list[str], env: dict[str, str]) -> None:
    log_path = stage / "logs" / f"{safe_model_name(model)}-{name}.log"
    print(f"[{model}] {name} -> {log_path.name}", flush=True)
    with open(log_path, "w", encoding="utf-8") as log:
        proc = subprocess.run(args, cwd=stage, env=env, stdout=log, stderr=subprocess.STDOUT)
    if proc.returncode != 0:
        print(f"[{model}] {name} FAILED exit={proc.returncode}", flush=True)
        tail = log_path.read_text(encoding="utf-8", errors="replace").splitlines()[-20:]
        print("\n".join(tail))
        raise SystemExit(1)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--models", nargs="*", default=MODELS)
    ap.add_argument("--stage-dir", default=str(STAGE))
    args = ap.parse_args()
    stage = Path(args.stage_dir).resolve()
    paths.require_crb()

    if not (stage / "results" / "benchmark_data.json").exists():
        raise SystemExit(f"missing {stage / 'results' / 'benchmark_data.json'}")
    (stage / "logs").mkdir(parents=True, exist_ok=True)
    creds = read_env()
    base_url = creds["JUDGE_BASE_URL"]
    api_key = creds["JUDGE_API_KEY"]

    for model in args.models:
        env = os.environ.copy()
        env.update(
            {
                "PYTHONPATH": str(OFFLINE),
                "MARTIAN_MODEL": model,
                "MARTIAN_BASE_URL": base_url,
                "MARTIAN_API_KEY": api_key,
            }
        )
        run_step(stage, model, "step2", [str(PY), "-X", "utf8", "-u", "-m", "code_review_benchmark.step2_extract_comments", "--tool", TOOL], env)
        run_step(stage, model, "step2_5", [str(PY), "-X", "utf8", "-u", "-m", "code_review_benchmark.step2_5_dedup_candidates", "--tool", TOOL], env)
        run_step(stage, model, "step3", [str(PY), "-X", "utf8", "-u", "-m", "code_review_benchmark.step3_judge_comments", "--tool", TOOL], env)
        run_step(
            stage,
            model,
            "score",
            [
                str(PY),
                "-X",
                "utf8",
                "-u",
                str(SCORE),
                "--results-dir",
                str(stage / "results"),
                "--model",
                safe_model_name(model),
                "--all-profiles",
                "--beta",
                "2",
            ],
            env,
        )
        print(f"[{model}] done", flush=True)

    print("all models done", flush=True)


if __name__ == "__main__":
    main()
