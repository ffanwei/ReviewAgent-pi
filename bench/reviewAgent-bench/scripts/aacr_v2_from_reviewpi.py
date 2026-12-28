"""Convert existing review-pi outputs into AACR-Bench per-instance result files.

Use this when review-pi has already been run outside the AACR bridge. The
evaluation framework expects one file per instance:
  <results-dir>/<safe_id>.json
with Claude-shaped `review_output: [{file, line, summary, failure_scenario}]`.

Expected input layout (same as the bridge's tasks root):
  <tasks-root>/<safe_id>/runs/reviews_all.json
  <tasks-root>/<safe_id>/audit/*.json          (optional, for token usage)
where safe_id = instance_id.replace("/", "__").

Then evaluate:
  python scripts/aacr_v2.py eval --results-dir <results-dir>

Usage:
  python scripts/aacr_v2_from_reviewpi.py \
      --tasks-root work/aacr/tasks --results-dir work/aacr/results/external
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parent))
import paths  # noqa: E402

AACR_ROOT = (paths.ROOT / "vendor" / "aacr-bench" / "evaluation").resolve()
sys.path.insert(0, str(AACR_ROOT))
from aacr_reviewpi_bridge import map_findings, read_usage, write_result  # noqa: E402
from schema import load_instances  # noqa: E402

# 缺省评测集（2026-12-27 起）：AACR-Bench v2.1 中本机可运行的 139 个 PR。
DEFAULT_DATASET = AACR_ROOT / "data" / "aacr_bench_v2_1_runnable.jsonl"


def convert_instance(instance: Any, tasks_root: Path, results_dir: Path) -> tuple[str, int]:
    safe_id = instance.safe_id
    task_dir = tasks_root / safe_id
    reviews_path = task_dir / "runs" / "reviews_all.json"
    out_path = results_dir / f"{safe_id}.json"

    if not reviews_path.is_file():
        payload = {
            "instance_id": instance.instance_id,
            "repo": instance.repo,
            "base_commit": instance.base_commit,
            "head_commit": instance.head_commit,
            "status": "failed",
            "skip_reason": "missing runs/reviews_all.json",
            "review_output_source": "review-pi/reviews_all.json",
            "findings_count": 0,
            "review_output": [],
            "stderr_tail": f"missing {reviews_path}",
        }
        write_result(out_path, payload)
        return "failed", 0

    try:
        envelope = json.loads(reviews_path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError) as exc:
        payload = {
            "instance_id": instance.instance_id,
            "repo": instance.repo,
            "base_commit": instance.base_commit,
            "head_commit": instance.head_commit,
            "status": "failed",
            "skip_reason": "invalid reviews_all.json",
            "review_output_source": "review-pi/reviews_all.json",
            "findings_count": 0,
            "review_output": [],
            "stderr_tail": f"{type(exc).__name__}: {exc}",
        }
        write_result(out_path, payload)
        return "failed", 0

    raw = envelope.get("findings") if isinstance(envelope, dict) else envelope
    findings = raw if isinstance(raw, list) else []
    # Findings from review-pi are repo-relative; a dummy root keeps normalization
    # limited to slash / "./" cleanup.
    mapped = map_findings(findings, Path("/__reviewpi__"))
    usage_info = read_usage(tasks_root, safe_id)
    payload = {
        "instance_id": instance.instance_id,
        "repo": instance.repo,
        "base_commit": instance.base_commit,
        "head_commit": instance.head_commit,
        "status": "ok",
        "skip_reason": None,
        "review_output_source": "review-pi/reviews_all.json",
        "findings_count": len(mapped),
        "review_output": mapped,
        **usage_info,
    }
    write_result(out_path, payload)
    return "ok", len(mapped)


def main() -> int:
    ap = argparse.ArgumentParser(description="review-pi outputs -> AACR result files")
    ap.add_argument("--dataset", default=str(DEFAULT_DATASET))
    ap.add_argument("--tasks-root", type=Path, required=True,
                    help="contains <safe_id>/runs/reviews_all.json per instance")
    ap.add_argument("--results-dir", type=Path, required=True)
    ap.add_argument("--skip-missing", action="store_true",
                    help="do not write failed files for instances without reviews_all.json")
    args = ap.parse_args()

    dataset = Path(args.dataset).resolve()
    if not dataset.is_file():
        raise SystemExit(f"missing dataset: {dataset}")
    if not args.tasks_root.is_dir():
        raise SystemExit(f"tasks root not found: {args.tasks_root}")
    args.results_dir.mkdir(parents=True, exist_ok=True)

    instances = load_instances(dataset)
    stats = {"ok": 0, "failed": 0, "skipped": 0, "findings": 0}
    for instance in instances:
        if args.skip_missing and not (args.tasks_root / instance.safe_id / "runs" / "reviews_all.json").is_file():
            stats["skipped"] += 1
            continue
        status, count = convert_instance(instance, args.tasks_root, args.results_dir)
        stats[status] += 1
        stats["findings"] += count
    print(f"instances={len(instances)} " + " ".join(f"{k}={v}" for k, v in stats.items()))
    print(f"results: {args.results_dir}")
    print(f"next: python scripts/aacr_v2.py eval --results-dir {args.results_dir}")
    return 0 if stats["failed"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
