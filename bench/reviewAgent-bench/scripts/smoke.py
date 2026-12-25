"""One-PR end-to-end smoke: generation -> official step2/2.5/3 -> score.

Picks the smallest PR in the data bundle, renders a config with the reviewer
key from .env, runs review-pi once, adapts the result to the official format,
then runs one judge through the vendored official pipeline.

This spends real model tokens (one PR + one judge pass). Use --skip-judge to
check only generation.

Usage:
  python scripts/smoke.py [--judge hy4-flash] [--skip-judge]
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parent))
import paths  # noqa: E402
import run_crb_arm  # noqa: E402

SCRIPTS = Path(__file__).resolve().parent


def run(args: list[str]) -> None:
    print("+", " ".join(args), flush=True)
    subprocess.run(args, check=True)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--config-template", default=str(paths.ROOT / "configs" / "crb-current-balanced.json"))
    ap.add_argument("--judge", default="hy4-flash")
    ap.add_argument("--skip-judge", action="store_true")
    args = ap.parse_args()

    paths.require_data()
    if not paths.CLI.exists():
        raise SystemExit(f"missing review-pi CLI: {paths.CLI} (set REVIEW_PI_ROOT or REVIEW_PI_CLI)")

    stats = json.loads(paths.STATS.read_text(encoding="utf-8"))
    item = min(stats, key=lambda x: (x.get("files") or 0, x.get("chars") or 0))
    tid = run_crb_arm.task_id(item)
    root = paths.WORK / "smoke"
    config = root / "config.json"
    run([sys.executable, "-X", "utf8", str(SCRIPTS / "render_config.py"),
         "--template", args.config_template, "--out", str(config)])

    payload = run_crb_arm.run_one(
        item,
        tasks=root / "runs",
        results=root / "results",
        logs=root / "logs",
        config=config,
        arm="smoke",
    )
    if payload["status"] != "ok":
        raise SystemExit(f"generation failed: see {payload['log']}")

    if args.skip_judge:
        print(f"smoke generation OK: {tid}, findings={payload['findings_count']}")
        return

    stage = root / "official"
    run([sys.executable, "-X", "utf8", str(SCRIPTS / "build_official_benchmark_data.py"),
         "--results-dir", str(root / "results"), "--out-dir", str(stage)])
    run([sys.executable, "-X", "utf8", str(SCRIPTS / "run_official_pipeline.py"),
         "--stage-dir", str(stage), "--models", args.judge])

    evaluations = stage / "results" / args.judge / "evaluations.json"
    if not evaluations.exists():
        raise SystemExit(f"judge finished without evaluations: {evaluations}")
    print("\nsmoke OK: generation + judging")
    print(f"  generation: {root / 'results' / (tid + '.json')}")
    print(f"  evaluations: {evaluations}")
    print(f"  logs: {root / 'logs'}")


if __name__ == "__main__":
    main()
