"""S1: reuse OCR-style semantic groups, run each group with full phases + 1 round."""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

EVAL = Path("D:/Project/bench/aacr-bench/evaluation")
sys.path.insert(0, str(EVAL))
sys.path.insert(0, str(Path("D:/Project/ReviewAgent-pi/.scratch/exp-context-impact")))

from aacr_reviewpi_bridge import (  # noqa: E402
    DEFAULT_REVIEW_PI_BIN, ensure_repo, log, make_diff, map_findings, read_usage, run, write_result,
)
from repo_utils import clean_worktree  # noqa: E402
from schema import load_instances  # noqa: E402
from run_semantic_21plus import diff_blocks  # noqa: E402

DATASET = EVAL / "data/iterF91-108-three-21plus.jsonl"
REPO_DIR = EVAL / "repo"
SRC = EVAL / "results/iterF91-108/reviewpi/20261202-c14-c-large43"
OUT = EVAL / "results/iterF91-108/reviewpi/20261204-c14-s1-semantic-21plus"
CONFIG = Path(os.path.expanduser("~/.PiAgent/benchmark-c14-s.json"))
NODE = "node"
TIMEOUT = 2700


def run_group(repo: Path, subdiff: Path, task_id: str) -> dict:
    work = OUT / ".reviewpi"
    tasks_root = work / "tasks"
    cwd = work / "cwd" / task_id
    cwd.mkdir(parents=True, exist_ok=True)
    tasks_root.mkdir(parents=True, exist_ok=True)
    cmd = [NODE, str(DEFAULT_REVIEW_PI_BIN), "review", "--repo", str(repo),
           "--mr-diff", str(subdiff), "--taskId", task_id, "--tasks-dir", str(tasks_root),
           "--config", str(CONFIG), "--no-progress"]
    env = os.environ.copy(); env.setdefault("NO_COLOR", "1")
    started = time.monotonic()
    proc = run(cmd, cwd=cwd, timeout=TIMEOUT, env=env)
    duration = time.monotonic() - started
    findings = []
    reviews = tasks_root / task_id / "runs" / "reviews_all.json"
    if reviews.is_file():
        envl = json.loads(reviews.read_text(encoding="utf-8"))
        findings = envl.get("findings") if isinstance(envl, dict) else None
        findings = findings if isinstance(findings, list) else []
    return {"task_id": task_id, "status": "ok" if proc.returncode == 0 else "failed",
            "findings": findings, "duration": duration, "usage": read_usage(tasks_root, task_id),
            "stderr": (proc.stderr or "")[-800:]}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--only", default="")
    parser.add_argument("--concurrency", type=int, default=1)
    args = parser.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    for inst in load_instances(DATASET):
        if args.only and inst.instance_id not in set(args.only.split(",")):
            continue
        existing = OUT / f"{inst.safe_id}.json"
        if existing.exists():
            try:
                if json.loads(existing.read_text(encoding="utf-8")).get("status") == "ok":
                    log(f"{inst.instance_id}: already ok, skip")
                    continue
            except Exception:
                pass
        grouping = json.load(open(OUT.parent / "20261204-c14-s-semantic-21plus" / ".reviewpi/grouping" / f"{inst.safe_id}.json", encoding="utf-8"))
        repo = ensure_repo(REPO_DIR, inst)
        full_diff = SRC / ".reviewpi/diff" / f"{inst.safe_id}.diff"
        blocks = diff_blocks(full_diff.read_text(encoding="utf-8"))
        groups = grouping["groups"]
        log(f"{inst.instance_id}: {len(blocks)} blocks, {len(groups)} groups")
        jobs = []
        for gi, idxs in enumerate(groups, 1):
            sub = "".join(blocks[i]["text"] for i in idxs)
            subdiff = OUT / ".reviewpi/subdiff" / f"{inst.safe_id}__g{gi}.diff"
            subdiff.parent.mkdir(parents=True, exist_ok=True)
            subdiff.write_text(sub, encoding="utf-8")
            jobs.append((subdiff, f"{inst.safe_id}__g{gi}"))
        with ThreadPoolExecutor(max_workers=args.concurrency) as pool:
            results = list(pool.map(lambda j: run_group(repo, j[0], j[1]), jobs))
        findings = []
        tokens = {"input_tokens": 0, "output_tokens": 0, "cache_read_input_tokens": 0}
        duration = 0.0
        for r in results:
            duration += r["duration"]
            tu = (r.get("usage") or {}).get("token_usage") or {}
            for k in tokens:
                tokens[k] += tu.get(k, 0) or 0
            if r["status"] == "ok":
                findings.extend(map_findings(r["findings"], repo))
            else:
                log(f"{inst.instance_id} {r['task_id']} failed: {r['stderr'][-300:]}")
        seen, merged = set(), []
        for f in findings:
            key = (f.get("file"), f.get("line"), (f.get("title") or "")[:120])
            if key not in seen:
                seen.add(key); merged.append(f)
        payload = {
            "instance_id": inst.instance_id, "repo": inst.repo,
            "base_commit": inst.base_commit, "head_commit": inst.head_commit,
            "status": "ok", "skip_reason": None, "duration_seconds": round(duration, 1),
            "review_output_source": "review-pi/reviews_all.json (semantic groups, full/1 round)",
            "review_pi_exit_code": 0, "review_repo_mode": "none",
            "findings_count": len(merged), "review_output": merged,
            "token_usage": tokens, "semantic_groups": [len(g) for g in groups],
        }
        write_result(OUT / f"{inst.safe_id}.json", payload)
        log(f"{inst.instance_id}: findings={len(merged)} duration={duration:.0f}s tokens={sum(tokens.values())}")
        try:
            clean_worktree(repo)
        except Exception:
            pass


if __name__ == "__main__":
    main()
