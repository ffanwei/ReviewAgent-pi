#!/usr/bin/env python3
"""Run full139 RQ-11 rejectPolicy=enforce control round (10/8/5 fallback) + judge."""
from __future__ import annotations
import glob, json, os, re, subprocess, sys, time
from pathlib import Path

BENCH = Path(__file__).resolve().parents[3] / "bench" / "reviewAgent-bench"
PY = r"D:/Project/bench/reviewAgent-bench/.venv/Scripts/python.exe"
ENV = {**os.environ,
       "REVIEW_BENCH_ENV": "D:/Project/bench/reviewAgent-bench/.env",
       "JUDGE_MODEL": "deepseek-v4-pro",
       "JUDGE_INSTANCE_CONCURRENCY": "8",
       "JUDGE_CONCURRENCY": "8"}
DATASET = "work/aacr/product-default-run/full-mr200-datasets/full-139.jsonl"
CONFIG = "work/configs/aacr-v21-gateway-v41-rq11-enforce.jsonc"
REPO_DIR = "D:/Project/bench/aacr-bench/evaluation/repo"
RESULTS_DIR = "work/aacr/results/v2_1/reviewpi/20261231-rq11-enforce-full139-r1"
RATE_RE = re.compile(r"(429|rate\s*limit|too\s+many\s+requests|限流)", re.I)

def log(msg): print(time.strftime("[%H:%M:%S]"), msg, flush=True)

def rate_limited(results_dir):
    hits = []
    for f in glob.glob(str(BENCH / results_dir / "*.json")):
        if Path(f).name.startswith("metrics_"): continue
        try: d = json.load(open(f, encoding="utf-8"))
        except Exception: continue
        if d.get("status") == "failed" and RATE_RE.search(str(d.get("stderr_tail") or "")):
            hits.append(Path(f).name)
    return hits

def run_review(conc):
    cmd = [PY, "-X", "utf8", "scripts/aacr_v2.py", "review",
           "--dataset", DATASET, "--results-dir", RESULTS_DIR,
           "--config", CONFIG, "--repo-dir", REPO_DIR, "--concurrency", str(conc)]
    log(f"review concurrency={conc}")
    rc = subprocess.run(cmd, cwd=str(BENCH), env=ENV).returncode
    hits = rate_limited(RESULTS_DIR)
    log(f"review exit={rc} rate_limit_failed={len(hits)}")
    return hits

def run_judge(conc):
    env = {**ENV, "JUDGE_INSTANCE_CONCURRENCY": str(conc), "JUDGE_CONCURRENCY": str(conc)}
    cmd = [PY, "-X", "utf8", "scripts/aacr_v2.py", "eval",
           "--dataset", DATASET, "--results-dir", RESULTS_DIR, "--eval-rounds", "1"]
    log(f"judge concurrency={conc}")
    subprocess.run(cmd, cwd=str(BENCH), env=env)
    mfs = sorted(glob.glob(str(BENCH / RESULTS_DIR / "metrics_claude_*.json")))
    if not mfs: return 0
    m = json.load(open(mfs[-1], encoding="utf-8"))
    s = json.dumps(m, ensure_ascii=False)
    return s.count("Connection error") + s.count("评估过程出错")

def main():
    conc = 10
    while True:
        hits = run_review(conc)
        if not hits: break
        if conc > 8: conc = 8
        elif conc > 5: conc = 5
        log(f"rate limit detected; wait 1800s then retry concurrency={conc}")
        time.sleep(1800)
    for conc in (8, 4, 2):
        errs = run_judge(conc)
        log(f"judge errors={errs}")
        if errs == 0: break
        time.sleep(60)
    log("ALL DONE")

if __name__ == "__main__":
    main()
