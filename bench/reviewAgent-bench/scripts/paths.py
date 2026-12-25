"""Central path resolution for the CRB harness.

Every script imports this module instead of hard-coding machine paths, so the
repo can be cloned and bootstrapped on another machine without edits.

Environment variables (all optional):
  CRB_ROOT           vendored official CRB code      default <repo>/vendor/crb-official
  CRB_DATA_BUNDLE    checked-in data bundle          default <repo>/data/crb-offline
  CRB_DATA_ROOT      extracted working data          default <repo>/work/crb-offline
  REVIEW_BENCH_WORK  runs/arms/official/logs root    default <repo>/work
  REVIEW_PI_ROOT     review-pi checkout              default enclosing repo root when in-tree,
                                                     else sibling ../ReviewAgent-pi, else work/review-pi
  REVIEW_PI_CLI      CLI entry override              default <REVIEW_PI_ROOT>/packages/review-pi/bin/review-pi.js
  REVIEW_BENCH_ENV   credentials .env                default <repo>/.env
  REVIEW_BENCH_PY    python for official modules     default current interpreter
  REVIEWBENCH_ROOT   vendored ReviewBench checkout   default <repo>/vendor/reviewbench
  REVIEWBENCH_WORK   ReviewBench work cache          default <repo>/work/reviewbench

Relative env values are resolved against the repository root.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def _env_path(name: str, default: Path) -> Path:
    raw = os.getenv(name)
    if not raw:
        return default.resolve()
    path = Path(raw).expanduser()
    if not path.is_absolute():
        path = ROOT / path
    return path.resolve()


def _default_review_pi_root() -> Path:
    # In-tree location: <ReviewAgent-pi>/bench/reviewAgent-bench.
    enclosing = ROOT.parents[1]
    if (enclosing / "packages" / "review-pi" / "bin" / "review-pi.js").exists():
        return enclosing.resolve()
    sibling = ROOT.parents[1] / "ReviewAgent-pi"
    if sibling.exists():
        return sibling.resolve()
    return (ROOT / "work" / "review-pi").resolve()


CRB_ROOT = _env_path("CRB_ROOT", ROOT / "vendor" / "crb-official")
DATA_BUNDLE = _env_path("CRB_DATA_BUNDLE", ROOT / "data" / "crb-offline")
DATA_ROOT = _env_path("CRB_DATA_ROOT", ROOT / "work" / "crb-offline")
WORK = _env_path("REVIEW_BENCH_WORK", ROOT / "work")
REVIEW_PI_ROOT = _env_path("REVIEW_PI_ROOT", _default_review_pi_root())
CLI = _env_path("REVIEW_PI_CLI", REVIEW_PI_ROOT / "packages" / "review-pi" / "bin" / "review-pi.js")
ENV_FILE = _env_path("REVIEW_BENCH_ENV", ROOT / ".env")
PY = Path(os.getenv("REVIEW_BENCH_PY", sys.executable)).expanduser().resolve()

REVIEWBENCH_ROOT = _env_path("REVIEWBENCH_ROOT", ROOT / "vendor" / "reviewbench")
REVIEWBENCH_WORK = _env_path("REVIEWBENCH_WORK", WORK / "reviewbench")

STATS = DATA_ROOT / "stats.json"
DIFFS = DATA_ROOT / "diffs"
SNAPSHOTS = DATA_ROOT / "repo-snapshots"


def require_data() -> None:
    """Fail early with an actionable message when bootstrap was not run."""
    missing = [p for p in (STATS, DIFFS, SNAPSHOTS) if not p.exists()]
    if missing:
        joined = "\n  ".join(str(p) for p in missing)
        raise SystemExit(
            "CRB working data is missing:\n  "
            + joined
            + "\nRun bootstrap first (it extracts data/crb-offline/*.zip into work/crb-offline), "
            "or set CRB_DATA_ROOT to an already extracted directory."
        )


def require_crb() -> None:
    if not (CRB_ROOT / "code_review_benchmark" / "step2_extract_comments.py").exists():
        raise SystemExit(
            f"missing vendored CRB code under {CRB_ROOT}; "
            "run bootstrap, or set CRB_ROOT to the official offline/ checkout."
        )
