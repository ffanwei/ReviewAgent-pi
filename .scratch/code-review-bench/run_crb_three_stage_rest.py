"""Run the remaining 20 CRB instances under the three-stage routing.

Buckets:
  files <= 10   -> three-stage arm 1   (diffOnly, config benchmark-crb-three-1.json)
  11 <= files <= 20 -> arm E           (4 files/shard, full phases)
  files >= 21  -> arm C                (4 files/shard, lite phases)

Repos are changed-files-only head snapshots from prepare_crb_repos.py.
"""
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
TASKS = f"{BENCH}/runs"
RESULTS = f"{BENCH}/results"
LOGS = f"{BENCH}/logs"
SNAPS = f"{BENCH}/repo-snapshots"
CLI = f"{ROOT}/packages/review-pi/bin/review-pi.js"
HOME = os.path.expanduser("~/.PiAgent")
CONFIGS = {
    "1": f"{HOME}/benchmark-crb-three-1.json",
    "11-20": f"{HOME}/benchmark-crb-three-11-20.json",
    "21plus": f"{HOME}/benchmark-crb-three-21plus.json",
}


def task_id(item: dict) -> str:
    raw = f"crb_{item['owner']}_{item['repo']}_{item['id']}"
    return re.sub(r"[^A-Za-z0-9_.-]", "_", raw)


def bucket(files: int) -> str:
    if files <= 10:
        return "1"
    if files <= 20:
        return "11-20"
    return "21plus"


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
    b = bucket(item["files"])
    diff = os.path.join(BENCH, item["path"])
    repo = os.path.join(SNAPS, tid)
    os.makedirs(LOGS, exist_ok=True)
    log_path = f"{LOGS}/{tid}.log"
    started = time.time()
    cmd = [
        "node", CLI, "review",
        "--repo", repo,
        "--mr-diff", diff,
        "--taskId", tid,
        "--tasks-dir", TASKS,
        "--config", CONFIGS[b],
        "--no-progress",
    ]
    try:
        with open(log_path, "w", encoding="utf-8") as log:
            proc = subprocess.run(cmd, cwd=ROOT, stdout=log, stderr=subprocess.STDOUT, timeout=2400)
        status = "ok" if proc.returncode == 0 else "failed"
    except subprocess.TimeoutExpired:
        status = "timeout"
    duration = time.time() - started
    findings = []
    reviews = f"{TASKS}/{tid}/runs/reviews_all.json"
    if os.path.exists(reviews):
        try:
            findings = (json.load(open(reviews, encoding="utf-8")).get("findings") or [])
        except Exception:
            findings = []
    audit = read_audit(tid)
    usage = audit.get("usage") or {}
    repair = (audit.get("coverageRepair") or {}).get("usage") or {}
    tokens = {k: (usage.get(k, 0) or 0) + (repair.get(k, 0) or 0)
              for k in ("inputTokens", "outputTokens", "cacheReadTokens")}
    payload = {
        "instance_id": tid,
        "url": item["url"],
        "source": item["source"],
        "files": item["files"],
        "lines": item["lines"],
        "chars": item["chars"],
        "gt_count": item["gt"],
        "bucket": b,
        "status": status,
        "duration_seconds": round(duration, 1),
        "findings_count": len(findings),
        "findings": findings,
        "token_usage": tokens,
        "log": log_path,
    }
    os.makedirs(RESULTS, exist_ok=True)
    with open(f"{RESULTS}/{tid}.json", "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)
    print(f"{tid}: bucket={b} {status} findings={len(findings)} {duration:.0f}s tokens={sum(tokens.values())}", flush=True)
    return payload


def main() -> None:
    stats = json.load(open(f"{BENCH}/stats.json", encoding="utf-8"))
    items = [x for x in stats if x["files"] <= 1 or x["files"] > 10]
    todo = []
    for x in items:
        tid = task_id(x)
        out = f"{RESULTS}/{tid}.json"
        if os.path.exists(out):
            try:
                if (json.load(open(out, encoding="utf-8")).get("status") == "ok"):
                    continue
            except Exception:
                pass
        todo.append(x)
    print(f"items={len(items)} todo={len(todo)}", flush=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=1) as ex:
        list(ex.map(run_one, todo))


if __name__ == "__main__":
    main()
