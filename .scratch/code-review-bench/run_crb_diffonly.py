"""Run review-pi diffOnly on the 30 external benchmark PRs (2–10 files)."""
from __future__ import annotations

import concurrent.futures
import glob
import json
import os
import re
import subprocess
import sys
import time

sys.stdout.reconfigure(encoding="utf-8")

ROOT = "D:/Project/ReviewAgent-pi"
BENCH = f"{ROOT}/.scratch/code-review-bench"
STATS = f"{BENCH}/stats.json"
TASKS = f"{BENCH}/runs"
RESULTS = f"{BENCH}/results"
LOGS = f"{BENCH}/logs"
CONFIG = os.path.expanduser("~/.PiAgent/benchmark-c14-three-small.json")
CLI = f"{ROOT}/packages/review-pi/bin/review-pi.js"


def task_id(item: dict) -> str:
    raw = f"crb_{item['owner']}_{item['repo']}_{item['id']}"
    return re.sub(r"[^A-Za-z0-9_.-]", "_", raw)


def read_audit(tid: str) -> dict:
    files = sorted(glob.glob(f"{TASKS}/{tid}/audit/*.json"), key=os.path.getmtime, reverse=True)
    if not files:
        return {}
    try:
        return json.load(open(files[0], encoding="utf-8"))
    except Exception:
        return {}


def run_one(item: dict) -> dict:
    tid = task_id(item)
    diff = item["path"]
    if not os.path.isabs(diff):
        diff = os.path.join(BENCH, diff)
    os.makedirs(LOGS, exist_ok=True)
    log_path = f"{LOGS}/{tid}.log"
    started = time.time()
    cmd = [
        "node", CLI, "review",
        "--repo", f"{BENCH}/empty-repo",
        "--mr-diff", diff,
        "--taskId", tid,
        "--tasks-dir", TASKS,
        "--config", CONFIG,
        "--no-progress",
    ]
    try:
        with open(log_path, "w", encoding="utf-8") as log:
            proc = subprocess.run(cmd, cwd=ROOT, stdout=log, stderr=subprocess.STDOUT, timeout=900)
        status = "ok" if proc.returncode == 0 else "failed"
    except subprocess.TimeoutExpired:
        status = "timeout"
    duration = time.time() - started
    findings = []
    reviews = f"{TASKS}/{tid}/runs/reviews_all.json"
    if os.path.exists(reviews):
        try:
            env = json.load(open(reviews, encoding="utf-8"))
            findings = env.get("findings") or []
        except Exception:
            findings = []
    audit = read_audit(tid)
    usage = audit.get("usage") or {}
    repair = (audit.get("coverageRepair") or {}).get("usage") or {}
    tokens = {
        k: (usage.get(k, 0) or 0) + (repair.get(k, 0) or 0)
        for k in ("inputTokens", "outputTokens", "cacheReadTokens")
    }
    payload = {
        "instance_id": tid,
        "url": item["url"],
        "source": item["source"],
        "files": item["files"],
        "lines": item["lines"],
        "chars": item["chars"],
        "gt_count": item["gt"],
        "status": status,
        "duration_seconds": round(duration, 1),
        "findings_count": len(findings),
        "findings": findings,
        "token_usage": tokens,
        "audit_path": audit.get("runId") and f"{TASKS}/{tid}/audit",
        "log": log_path,
    }
    os.makedirs(RESULTS, exist_ok=True)
    with open(f"{RESULTS}/{tid}.json", "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
    print(f"{tid}: {status} findings={len(findings)} {duration:.0f}s tokens={sum(tokens.values())}", flush=True)
    return payload


def main() -> None:
    stats = json.load(open(STATS, encoding="utf-8"))
    items = [x for x in stats if 2 <= x["files"] <= 10]
    print(f"items={len(items)}", flush=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as ex:
        list(ex.map(run_one, items))


if __name__ == "__main__":
    main()
