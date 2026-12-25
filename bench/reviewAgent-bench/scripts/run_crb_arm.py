"""Run one CRB arm (product scheme) for 50 PRs.

Usage:
  python run_crb_arm.py --arm precision-noskip --config configs/crb-precision-noskip.json

Arm outputs go to work/arms/<arm>/{runs,results,logs}. Diffs and head snapshots
are read from work/crb-offline (extracted by bootstrap/extract_data.py).
Resume skips results with status=ok.
"""
from __future__ import annotations

import argparse
import concurrent.futures
import glob
import json
import os
import re
import subprocess
import sys
import time
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")

sys.path.insert(0, str(Path(__file__).resolve().parent))
import paths  # noqa: E402

ROOT = paths.REVIEW_PI_ROOT
SRC_BENCH = paths.DATA_ROOT
BENCH = paths.WORK
STATS = paths.STATS
SNAPS = paths.SNAPSHOTS
CLI = paths.CLI


def task_id(item: dict) -> str:
    raw = f"crb_{item['owner']}_{item['repo']}_{item['id']}"
    return re.sub(r"[^A-Za-z0-9_.-]", "_", raw)


def bucket(files: int) -> str:
    if files <= 1:
        return "1"
    if files <= 10:
        return "2-10"
    if files <= 20:
        return "11-20"
    return "21+"


def read_audit(tasks: Path, tid: str) -> dict:
    files = sorted(glob.glob(str(tasks / tid / "audit" / "*.json")), key=os.path.getmtime, reverse=True)
    if not files:
        return {}
    try:
        return json.load(open(files[0], encoding="utf-8"))
    except Exception:
        return {}


def read_findings(tasks: Path, tid: str) -> list:
    path = tasks / tid / "runs" / "reviews_all.json"
    if not path.exists():
        return []
    try:
        payload = json.load(open(path, encoding="utf-8"))
        return payload if isinstance(payload, list) else (payload.get("findings") or [])
    except Exception:
        return []


def run_one(item: dict, tasks: Path, results: Path, logs: Path, config: Path, arm: str) -> dict:
    tid = task_id(item)
    diff = SRC_BENCH / item["path"]
    repo = SNAPS / tid
    if not repo.is_dir():
        raise RuntimeError(f"missing repo snapshot for {tid}: {repo}")
    logs.mkdir(parents=True, exist_ok=True)
    log_path = logs / f"{tid}.log"
    started = time.time()
    cmd = [
        "node", str(CLI), "review",
        "--repo", str(repo),
        "--mr-diff", str(diff),
        "--taskId", tid,
        "--tasks-dir", str(tasks),
        "--config", str(config),
        "--no-progress",
    ]
    try:
        with open(log_path, "w", encoding="utf-8") as log:
            proc = subprocess.run(cmd, cwd=ROOT, stdout=log, stderr=subprocess.STDOUT, timeout=3600)
        status = "ok" if proc.returncode == 0 else "failed"
    except subprocess.TimeoutExpired:
        status = "timeout"
    duration = time.time() - started
    findings = read_findings(tasks, tid)
    audit = read_audit(tasks, tid)
    usage = audit.get("usage") or {}
    repair = (audit.get("coverageRepair") or {}).get("usage") or {}
    tokens = {k: (usage.get(k, 0) or 0) + (repair.get(k, 0) or 0) for k in ("inputTokens", "outputTokens", "cacheReadTokens")}
    run_json = {}
    try:
        run_json = json.load(open(tasks / tid / "runs" / "run.json", encoding="utf-8"))
    except Exception:
        pass
    values = (audit.get("config") or {}).get("values") or {}
    payload = {
        "arm": arm,
        "instance_id": tid,
        "url": item["url"],
        "source": item["source"],
        "files": item["files"],
        "lines": item["lines"],
        "chars": item["chars"],
        "gt_count": item["gt"],
        "bucket": bucket(item["files"]),
        "status": status,
        "duration_seconds": round(duration, 1),
        "findings_count": len(findings),
        "findings": findings,
        "token_usage": tokens,
        "shards": audit.get("shards"),
        "skip": run_json.get("skip") or run_json.get("mrReviewSkip") or {},
        "review_priority": values.get("limits.reviewPriority.mr"),
        "test_files_skip": values.get("limits.testFiles.skip"),
        "mr_skip_max_files": values.get("limits.mrSkip.maxFiles"),
        "log": str(log_path),
    }
    results.mkdir(parents=True, exist_ok=True)
    json.dump(payload, open(results / f"{tid}.json", "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    print(f"{tid}: {status} findings={len(findings)} {duration:.0f}s tokens={sum(tokens.values())}", flush=True)
    return payload


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--arm", required=True)
    ap.add_argument("--config", required=True)
    ap.add_argument("--concurrency", type=int, default=8)
    args = ap.parse_args()
    paths.require_data()
    if not CLI.exists():
        raise SystemExit(f"missing review-pi CLI: {CLI} (set REVIEW_PI_ROOT or REVIEW_PI_CLI)")

    arm_dir = BENCH / "arms" / args.arm
    tasks = arm_dir / "runs"
    results = arm_dir / "results"
    logs = arm_dir / "logs"
    config = Path(args.config).resolve()
    if not config.exists():
        raise SystemExit(f"missing config: {config}")

    stats = json.load(open(STATS, encoding="utf-8"))
    todo = []
    done = 0
    for item in stats:
        out = results / f"{task_id(item)}.json"
        if out.exists():
            try:
                if json.load(open(out, encoding="utf-8")).get("status") == "ok":
                    done += 1
                    continue
            except Exception:
                pass
        todo.append(item)
    print(f"arm={args.arm} items={len(stats)} done={done} todo={len(todo)} concurrency={args.concurrency}", flush=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.concurrency) as ex:
        list(ex.map(lambda item: run_one(item, tasks, results, logs, config, args.arm), todo))


if __name__ == "__main__":
    main()
