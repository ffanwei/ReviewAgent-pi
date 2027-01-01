#!/usr/bin/env python3
"""Run RQ-27 mech12 off/on reviews sequentially (6 concurrency), then judge both."""
from __future__ import annotations
import glob, json, os, re, subprocess, sys, time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
BENCH = ROOT / "bench/reviewAgent-bench"
DATASET = "work/aacr/datasets/rq27-mech12.jsonl"
REPO_DIR = "D:/Project/bench/aacr-bench/evaluation/repo"
RESULTS = {arm: f"work/aacr/results/v2_1/reviewpi/20270101-rq27-mech12-{arm}" for arm in ("off", "on")}
ENV = {
    **os.environ,
    "REVIEW_BENCH_ENV": "D:/Project/bench/reviewAgent-bench/.env",
    "REVIEW_PI_ROOT": str(ROOT),
    "REVIEW_PI_CLI": str(ROOT / "packages/review-pi/bin/review-pi.js"),
    "JUDGE_MODEL": "deepseek-v4-pro",
    "JUDGE_INSTANCE_CONCURRENCY": "4",
    "JUDGE_CONCURRENCY": "4",
    "PYTHONUTF8": "1",
}
RATE = re.compile(r"(429|rate\s*limit|too\s+many\s+requests|限流)", re.I)
OOM = re.compile(r"(out of memory|oom|内存不足|cannot allocate|allocation failed)", re.I)

def log(message: str) -> None:
    print(time.strftime("[%H:%M:%S]"), message, flush=True)

def failures(results_dir: str) -> list[tuple[str, str]]:
    out = []
    for file in glob.glob(str(BENCH / results_dir / "*.json")):
        if Path(file).name.startswith("metrics_"):
            continue
        try:
            data = json.load(open(file, encoding="utf-8"))
        except Exception:
            continue
        if data.get("status") == "failed":
            out.append((Path(file).name, str(data.get("stderr_tail") or "")))
    return out

def run_review(arm: str) -> None:
    results_dir = RESULTS[arm]
    concurrency = 6
    while True:
        cmd = [sys.executable, "-X", "utf8", "scripts/aacr_v2.py", "review",
               "--dataset", DATASET, "--results-dir", results_dir,
               "--config", f"work/configs/aacr-v21-gateway-v41-rq27-{arm}.jsonc",
               "--repo-dir", REPO_DIR, "--concurrency", str(concurrency)]
        log(f"{arm}: review start concurrency={concurrency}")
        started = time.time()
        rc = subprocess.run(cmd, cwd=str(BENCH), env=ENV).returncode
        failed = failures(results_dir)
        ok = 0
        for file in glob.glob(str(BENCH / results_dir / "*.json")):
            if Path(file).name.startswith("metrics_"):
                continue
            try:
                ok += json.load(open(file, encoding="utf-8")).get("status") == "ok"
            except Exception:
                pass
        log(f"{arm}: review exit={rc} ok={ok}/12 failed={len(failed)} elapsed={time.time()-started:.0f}s")
        if rc == 0 and ok == 12 and not failed:
            return
        text = "\n".join(item[1] for item in failed)
        if RATE.search(text) and concurrency > 4:
            concurrency -= 1
            log(f"{arm}: rate limit; wait 1800s then resume concurrency={concurrency}")
            time.sleep(1800)
            continue
        if OOM.search(text) and concurrency > 1:
            concurrency -= 1
            log(f"{arm}: OOM; wait 300s then resume concurrency={concurrency}")
            time.sleep(300)
            continue
        for name, stderr in failed[:3]:
            log(f"{arm}: failure {name}: {stderr[-500:]}")
        raise RuntimeError(f"{arm} review failed rc={rc} ok={ok} failed={len(failed)}")

def run_judge(arm: str) -> None:
    for concurrency in (4, 2):
        env = {**ENV, "JUDGE_INSTANCE_CONCURRENCY": str(concurrency), "JUDGE_CONCURRENCY": str(concurrency)}
        cmd = [sys.executable, "-X", "utf8", "scripts/aacr_v2.py", "eval",
               "--dataset", DATASET, "--results-dir", RESULTS[arm], "--eval-rounds", "1"]
        log(f"{arm}: judge start concurrency={concurrency}")
        subprocess.run(cmd, cwd=str(BENCH), env=env)
        files = sorted(glob.glob(str(BENCH / RESULTS[arm] / "metrics_claude_*.json")))
        if not files:
            raise RuntimeError(f"{arm}: no judge metrics")
        data = json.load(open(files[-1], encoding="utf-8"))
        text = json.dumps(data, ensure_ascii=False)
        errors = text.count("Connection error") + text.count("评估过程出错")
        log(f"{arm}: judge metrics={Path(files[-1]).name} errors={errors}")
        if errors == 0:
            return
        if concurrency == 2:
            raise RuntimeError(f"{arm}: judge still has {errors} errors")
        time.sleep(60)

def main() -> None:
    run_review("off")
    run_review("on")
    run_judge("off")
    run_judge("on")
    log("RQ27 OFF/ON REVIEW+JUDGE DONE")

if __name__ == "__main__":
    main()
