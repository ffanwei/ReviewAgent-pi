"""Quick prompt-strictness validation on 12 large instances.

Arms (same precision preset, only promptMode differs):
  baseline: promptMode=default
  a:        promptMode=confirmed       (strict confirmed + actionable wording)
  b:        promptMode=confirmed-gated (A + verification field + Phase 6 gate)

Instances: 4 x 21+ and 8 x 11-20. One generation per arm, 3 judge rounds later.
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

EVAL = Path("D:/Project/bench/aacr-bench/evaluation")
sys.path.insert(0, str(EVAL))

from aacr_reviewpi_bridge import (  # noqa: E402
    DEFAULT_REVIEW_PI_BIN,
    ensure_repo,
    log,
    make_diff,
    map_findings,
    parse_skip,
    read_usage,
    run,
    write_result,
)
from repo_utils import clean_worktree  # noqa: E402
from schema import load_instances  # noqa: E402

ROOT = Path("D:/Project/ReviewAgent-pi")
DATASET = EVAL / "data/iterF91-108-quick-strict-12.jsonl"
REPO_DIR = EVAL / "repo"
BASE = EVAL / "results/iterF91-108/reviewpi/20261207-quick-strict"
ARMS = {
    "baseline": {
        "dir": BASE / "baseline",
        "config": Path(os.path.expanduser("~/.PiAgent/benchmark-quick-strict-baseline.jsonc")),
    },
    "a": {
        "dir": BASE / "a",
        "config": Path(os.path.expanduser("~/.PiAgent/benchmark-quick-strict-a.jsonc")),
    },
    "b": {
        "dir": BASE / "b",
        "config": Path(os.path.expanduser("~/.PiAgent/benchmark-quick-strict-b.jsonc")),
    },
}
ARM_ORDER = ("baseline", "a", "b")
NODE = "node"
TIMEOUT = 2700

_print_lock = threading.Lock()


def run_arm(instance, repo_path: Path, diff_path: Path, arm: str) -> dict:
    spec = ARMS[arm]
    arm_dir: Path = spec["dir"]
    work = arm_dir / ".reviewpi"
    tasks_root = work / "tasks"
    cwd = work / "cwd" / instance.safe_id
    cwd.mkdir(parents=True, exist_ok=True)
    tasks_root.mkdir(parents=True, exist_ok=True)
    diff_path.parent.mkdir(parents=True, exist_ok=True)
    task_id = instance.safe_id

    started = time.monotonic()
    status = "ok"
    skip_reason = None
    findings = []
    stderr_tail = ""
    rc = None
    try:
        diff_text = make_diff(repo_path, instance, diff_path)
        if not diff_text.strip():
            status, skip_reason = "skipped", "empty-diff"
        else:
            command = [
                NODE, str(DEFAULT_REVIEW_PI_BIN), "review",
                "--repo", str(repo_path),
                "--mr-diff", str(diff_path),
                "--taskId", task_id,
                "--tasks-dir", str(tasks_root),
                "--config", str(spec["config"]),
                "--no-progress",
            ]
            env = os.environ.copy()
            env.setdefault("NO_COLOR", "1")
            env.setdefault("GIT_TERMINAL_PROMPT", "0")
            proc = run(command, cwd=cwd, timeout=TIMEOUT, env=env)
            rc = proc.returncode
            stderr_tail = (proc.stderr or "")[-2000:]
            reviews_path = tasks_root / task_id / "runs" / "reviews_all.json"
            if reviews_path.is_file():
                envelope = json.loads(reviews_path.read_text(encoding="utf-8"))
                raw = envelope.get("findings") if isinstance(envelope, dict) else None
                findings = raw if isinstance(raw, list) else []
            else:
                skip_reason = parse_skip(proc.stdout or "")
                status = "skipped" if skip_reason is not None else "failed"
            if status == "ok":
                findings = map_findings(findings, repo_path)
            else:
                findings = []
    except subprocess.TimeoutExpired:
        status = "failed"
        stderr_tail = f"timeout after {TIMEOUT}s"
    except Exception as error:  # noqa: BLE001
        status = "failed"
        stderr_tail = f"{type(error).__name__}: {error}"

    duration = round(time.monotonic() - started, 1)
    usage_info = read_usage(tasks_root, task_id) if status == "ok" else {}
    payload = {
        "instance_id": instance.instance_id,
        "repo": instance.repo,
        "base_commit": instance.base_commit,
        "head_commit": instance.head_commit,
        "status": status,
        "skip_reason": skip_reason,
        "duration_seconds": duration,
        "review_output_source": "review-pi/reviews_all.json",
        "review_pi_exit_code": rc,
        "review_repo_mode": "none",
        "findings_count": len(findings),
        "review_output": findings,
        "stderr_tail": stderr_tail,
        **usage_info,
    }
    write_result(arm_dir / f"{instance.safe_id}.json", payload)
    with _print_lock:
        log(f"[{arm}] {instance.instance_id}: {status} findings={len(findings)} {duration}s")
    return {"arm": arm, "instance": instance.instance_id, "status": status,
            "findings": len(findings), "duration": duration}


def process_repo(group) -> list:
    results = []
    repo_path = ensure_repo(REPO_DIR, group[0])
    for index, instance in enumerate(group):
        pending = []
        for arm in ARM_ORDER:
            out = ARMS[arm]["dir"] / f"{instance.safe_id}.json"
            if out.exists():
                try:
                    if json.loads(out.read_text(encoding="utf-8")).get("status") == "ok":
                        continue
                except Exception:
                    pass
            pending.append(arm)
        if not pending:
            continue
        repo_path = ensure_repo(REPO_DIR, instance)
        offset = index % len(ARM_ORDER)
        order = ARM_ORDER[offset:] + ARM_ORDER[:offset]
        for arm in order:
            if arm not in pending:
                continue
            diff_path = ARMS[arm]["dir"] / ".reviewpi" / "diff" / f"{instance.safe_id}.diff"
            try:
                results.append(run_arm(instance, repo_path, diff_path, arm))
            except Exception as error:  # noqa: BLE001
                with _print_lock:
                    log(f"[{arm}] {instance.instance_id}: HARD FAIL {error}")
                results.append({"arm": arm, "instance": instance.instance_id,
                                "status": "hard-fail", "error": str(error)})
    try:
        clean_worktree(repo_path)
    except Exception:
        pass
    return results


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--concurrency", type=int, default=12)
    args = parser.parse_args()
    instances = load_instances(DATASET)
    groups = {}
    for inst in instances:
        groups.setdefault(inst.repo, []).append(inst)
    for spec in ARMS.values():
        spec["dir"].mkdir(parents=True, exist_ok=True)
    BASE.mkdir(parents=True, exist_ok=True)
    log(f"instances={len(instances)} repos={len(groups)} arms={','.join(ARM_ORDER)} concurrency={args.concurrency}")
    with ThreadPoolExecutor(max_workers=args.concurrency) as pool:
        all_results = [r for group_results in pool.map(process_repo, groups.values()) for r in group_results]
    json.dump(all_results, open(BASE / "run-summary.json", "w", encoding="utf-8"),
              ensure_ascii=False, indent=2)
    for arm in ARM_ORDER:
        rows = [r for r in all_results if r.get("arm") == arm]
        print(f"{arm}: {len(rows)} runs, ok={sum(1 for r in rows if r.get('status') == 'ok')}, "
              f"findings={sum(r.get('findings', 0) for r in rows)}")


if __name__ == "__main__":
    main()
