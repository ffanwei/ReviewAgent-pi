"""Run AACR-Bench (default dataset: v2.1 runnable set) with review-pi + the vendored evaluation framework.

Two stages, mirroring the AACR framework:
  review : run review-pi through aacr_reviewpi_bridge.py (writes <safe_id>.json)
  eval   : LLM-judge the result files (pipeline run --stage eval --reviewer claude)

`eval` only reads the result files; review-pi does not need to be installed if
you already produced results (e.g. with scripts/aacr_v2_from_reviewpi.py).

Typical flow (from reviewAgent-bench):
  python scripts/aacr_v2.py review --results-dir work/aacr/results/v2-arm1 --config <cfg> --concurrency 4
  python scripts/aacr_v2.py eval   --results-dir work/aacr/results/v2-arm1 --eval-rounds 3

Or `all` to run both.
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

AACR_ROOT = (paths.ROOT / "vendor" / "aacr-bench" / "evaluation").resolve()
# 缺省评测集（2026-12-27 起）：AACR-Bench v2.1 中本机可运行的 139 个 PR。
# 全量 v2（151）、全量 v2.1（148）与旧的 iterF91-108 子集仍在 data/ 下，用 --dataset 显式指定。
AACR_DATASET = AACR_ROOT / "data" / "aacr_bench_v2_1_runnable.jsonl"
DEFAULT_RESULTS = (paths.WORK / "aacr" / "results" / "reviewpi").resolve()
DEFAULT_REPO_DIR = (paths.WORK / "aacr" / "repo").resolve()


def load_env_file(path: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    if not path.exists():
        return out
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        if line.startswith("export "):
            line = line[len("export ") :]
        key, _, value = line.partition("=")
        out[key.strip()] = value.strip().strip("'\"")
    return out


def child_env() -> dict[str, str]:
    env = os.environ.copy()
    for key, value in load_env_file(paths.ENV_FILE).items():
        env.setdefault(key, value)
    env.setdefault("PYTHONUTF8", "1")
    env.setdefault("REVIEW_BENCH_ENV", str(paths.ENV_FILE))
    return env


def check_aacr() -> None:
    if not AACR_DATASET.exists():
        raise SystemExit(f"missing AACR dataset: {AACR_DATASET}")
    if not (AACR_ROOT / "pipeline.py").exists():
        raise SystemExit(f"missing vendored AACR framework: {AACR_ROOT}")


def run_review(args: argparse.Namespace) -> int:
    results_dir = Path(args.results_dir).resolve()
    cmd = [
        sys.executable,
        "-X", "utf8",
        str(AACR_ROOT / "aacr_reviewpi_bridge.py"),
        "--dataset", str(Path(args.dataset).resolve()),
        "--results-dir", str(results_dir),
        "--repo-dir", str(Path(args.repo_dir).resolve()),
        "--review-pi-bin", str(paths.CLI),
        "--review-repo-mode", args.review_repo_mode,
        "--concurrency", str(args.concurrency),
        "--timeout-minutes", str(args.timeout_minutes),
    ]
    if args.config:
        cmd += ["--config", str(Path(args.config).resolve())]
    if args.limit is not None:
        cmd += ["--limit", str(args.limit)]
    if args.only:
        cmd += ["--only", args.only]
    if args.force:
        cmd += ["--force"]
    if args.prepare_only:
        cmd += ["--prepare-only"]
    for skill in args.rule_skill or []:
        cmd += ["--rule-skill", str(Path(skill).resolve())]
    print("+", " ".join(cmd), flush=True)
    return subprocess.run(cmd, cwd=str(AACR_ROOT), env=child_env()).returncode


def run_eval(args: argparse.Namespace) -> int:
    results_dir = Path(args.results_dir).resolve()
    if not results_dir.is_dir():
        raise SystemExit(f"results dir not found: {results_dir}")
    cmd = [
        sys.executable,
        "-X", "utf8",
        "-m", "pipeline", "run",
        "--stage", "eval",
        "--reviewer", "claude",
        "--dataset", str(Path(args.dataset).resolve()),
        "--results-dir", str(results_dir),
        "--eval-rounds", str(args.eval_rounds),
        "--line-k", str(args.line_k),
    ]
    if args.use_deprecated_score:
        cmd += ["--use-deprecated-score"]
    print("+", " ".join(cmd), flush=True)
    return subprocess.run(cmd, cwd=str(AACR_ROOT), env=child_env()).returncode


def base_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(add_help=False)
    p.add_argument("--dataset", default=str(AACR_DATASET))
    p.add_argument("--results-dir", default=str(DEFAULT_RESULTS))
    return p


def main() -> int:
    ap = argparse.ArgumentParser(description="AACR-Bench v2 runner for review-pi")
    sub = ap.add_subparsers(dest="cmd", required=True)

    pr = sub.add_parser("review", parents=[base_parser()], help="run review-pi via bridge")
    pr.add_argument("--config", default=None, help="review-pi JSONC config")
    pr.add_argument("--concurrency", type=int, default=4)
    pr.add_argument("--timeout-minutes", type=int, default=30)
    pr.add_argument("--repo-dir", default=str(DEFAULT_REPO_DIR))
    pr.add_argument("--review-repo-mode", choices=("none", "empty", "changed-files"), default="none")
    pr.add_argument("--limit", type=int, default=None)
    pr.add_argument("--only", default=None)
    pr.add_argument("--force", action="store_true")
    pr.add_argument("--prepare-only", action="store_true")
    pr.add_argument("--rule-skill", action="append", default=[])
    pr.set_defaults(func=run_review)

    pe = sub.add_parser("eval", parents=[base_parser()], help="judge existing result files")
    pe.add_argument("--eval-rounds", type=int, default=1)
    pe.add_argument("--line-k", type=int, default=1)
    pe.add_argument("--use-deprecated-score", action="store_true")
    pe.set_defaults(func=run_eval)

    pa = sub.add_parser("all", parents=[base_parser()], help="review then eval")
    pa.add_argument("--config", default=None)
    pa.add_argument("--concurrency", type=int, default=4)
    pa.add_argument("--timeout-minutes", type=int, default=30)
    pa.add_argument("--repo-dir", default=str(DEFAULT_REPO_DIR))
    pa.add_argument("--review-repo-mode", choices=("none", "empty", "changed-files"), default="none")
    pa.add_argument("--limit", type=int, default=None)
    pa.add_argument("--only", default=None)
    pa.add_argument("--force", action="store_true")
    pa.add_argument("--prepare-only", action="store_true")
    pa.add_argument("--rule-skill", action="append", default=[])
    pa.add_argument("--eval-rounds", type=int, default=1)
    pa.add_argument("--line-k", type=int, default=1)
    pa.add_argument("--use-deprecated-score", action="store_true")

    args = ap.parse_args()
    check_aacr()
    if args.cmd == "review":
        return run_review(args)
    if args.cmd == "eval":
        return run_eval(args)
    rc = run_review(args)
    if rc != 0:
        return rc
    return run_eval(args)


if __name__ == "__main__":
    raise SystemExit(main())
