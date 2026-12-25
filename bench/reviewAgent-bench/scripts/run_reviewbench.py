"""Run review-pi on prepared ReviewBench PRs and emit judging input.

Input: `<work>/reviewbench/prepared-*.json` produced by reviewbench_prepare.py.
For each PR this runs `review-pi review` with the head checkout + diff.patch,
reads `reviews_all.json`, and writes a ReviewBench judging-input JSON file
(`<arm>/candidates/<pr_key>.json`) plus a per-PR run result.

Usage:
  python scripts/run_reviewbench.py --arm rb-smoke --config work/configs/crb-current-balanced.json --concurrency 1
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

RB_WORK = paths.REVIEWBENCH_WORK


def safe_task_id(key: str) -> str:
    return re.sub(r"[^A-Za-z0-9_.-]", "_", f"rb_{key}")


def load_prepared(path: Path) -> list[dict]:
    if not path.exists():
        raise SystemExit(f"missing prepared manifest: {path}; run scripts/reviewbench_prepare.py first")
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, list):
        raise SystemExit(f"unexpected prepared manifest shape: {path}")
    return data


def read_findings(task_dir: Path) -> list[dict]:
    path = task_dir / "runs" / "reviews_all.json"
    if not path.exists():
        raise FileNotFoundError(str(path))
    payload = json.loads(path.read_text(encoding="utf-8"))
    if isinstance(payload, list):
        return [x for x in payload if isinstance(x, dict)]
    if isinstance(payload, dict):
        findings = payload.get("findings") or []
        return [x for x in findings if isinstance(x, dict)]
    return []


def read_usage(task_dir: Path) -> dict:
    files = sorted(glob.glob(str(task_dir / "audit" / "*.json")), key=os.path.getmtime, reverse=True)
    if not files:
        return {"inputTokens": 0, "outputTokens": 0, "cacheReadTokens": 0}
    try:
        audit = json.loads(Path(files[0]).read_text(encoding="utf-8"))
    except Exception:
        return {"inputTokens": 0, "outputTokens": 0, "cacheReadTokens": 0}
    usage = audit.get("usage") or {}
    repair = (audit.get("coverageRepair") or {}).get("usage") or {}
    return {
        k: int(usage.get(k, 0) or 0) + int(repair.get(k, 0) or 0)
        for k in ("inputTokens", "outputTokens", "cacheReadTokens")
    }


def normalize_file(raw: object) -> str:
    value = str(raw or "").replace("\\", "/").strip()
    while value.startswith("./"):
        value = value[2:]
    value = value.lstrip("/")
    return value


def to_reviewbench_finding(finding: dict) -> dict | None:
    file = normalize_file(finding.get("file"))
    if not file:
        return None
    try:
        line = int(finding.get("line") or 0)
    except (TypeError, ValueError):
        line = 0
    if line <= 0:
        line = 1
    title = str(finding.get("title") or "").strip()
    description = str(finding.get("description") or "").strip()
    parts = [p for p in (title, description) if p]
    evidence = finding.get("evidence")
    if isinstance(evidence, list) and evidence:
        ev = "\n".join(f"- {str(x).strip()}" for x in evidence if str(x).strip())
        if ev:
            parts.append("Evidence:\n" + ev)
    message = "\n\n".join(parts) or "(no message)"
    return {
        "producer": "review-pi",
        "file": file,
        "start_line": line,
        "end_line": line,
        "message": message,
    }


def run_one(
    item: dict,
    arm: str,
    config: Path,
    timeout_minutes: int,
    tasks_dir: Path,
    results_dir: Path,
    candidates_dir: Path,
    logs_dir: Path,
    force: bool,
) -> dict:
    key = item["pr_key"]
    task_id = safe_task_id(key)
    result_path = results_dir / f"{key}.json"
    candidate_path = candidates_dir / f"{key}.json"
    if not force and result_path.exists() and candidate_path.exists():
        try:
            if json.loads(result_path.read_text(encoding="utf-8")).get("status") == "ok":
                return json.loads(result_path.read_text(encoding="utf-8"))
        except Exception:
            pass

    logs_dir.mkdir(parents=True, exist_ok=True)
    log_path = logs_dir / f"{key}.log"
    cmd = [
        "node", str(paths.CLI), "review",
        "--repo", item["repo_dir"],
        "--mr-diff", item["diff_path"],
        "--taskId", task_id,
        "--tasks-dir", str(tasks_dir),
        "--config", str(config),
        "--no-progress",
    ]
    started = time.time()
    status = "failed"
    error = ""
    try:
        with open(log_path, "w", encoding="utf-8") as log:
            proc = subprocess.run(
                cmd,
                cwd=str(paths.REVIEW_PI_ROOT),
                stdout=log,
                stderr=subprocess.STDOUT,
                timeout=timeout_minutes * 60,
            )
        if proc.returncode == 0:
            status = "ok"
        else:
            error = f"review-pi exit {proc.returncode}"
    except subprocess.TimeoutExpired:
        status = "timeout"
        error = f"timeout after {timeout_minutes}m"
    duration = round(time.time() - started, 2)
    task_dir = tasks_dir / task_id
    tokens = read_usage(task_dir)
    findings: list[dict] = []
    converted: list[dict] = []
    skip = {}
    if status == "ok":
        try:
            findings = read_findings(task_dir)
            converted = [c for c in (to_reviewbench_finding(f) for f in findings) if c is not None]
        except Exception as exc:
            status = "failed"
            error = f"read reviews_all.json failed: {exc}"
        try:
            run_json = json.loads((task_dir / "runs" / "run.json").read_text(encoding="utf-8"))
            skip = run_json.get("skip") or run_json.get("mrReviewSkip") or {}
        except Exception:
            pass

    if status == "ok":
        candidates_dir.mkdir(parents=True, exist_ok=True)
        candidate = {
            "pr": {
                "repo": item["repo"],
                "pr_number": item["pr_number"],
                "base": item["base"],
                "head": item["head"],
            },
            "agent": "review-pi",
            "findings": converted,
            "usage": {
                "prompt_tokens": max(0, tokens["inputTokens"]),
                "completion_tokens": max(0, tokens["outputTokens"]),
                "total_tokens": max(0, tokens["inputTokens"] + tokens["outputTokens"]),
                "cached_tokens": max(0, tokens["cacheReadTokens"]),
                "time_in_ms": int(duration * 1000),
            },
        }
        candidate_path.write_text(json.dumps(candidate, ensure_ascii=False, indent=2), encoding="utf-8")

    payload = {
        "pr_key": key,
        "task_id": task_id,
        "nwo": item["nwo"],
        "pr_number": item["pr_number"],
        "language": item.get("language"),
        "changed_lines": item.get("changed_lines"),
        "status": status,
        "duration_seconds": duration,
        "findings_count": len(findings),
        "converted_findings_count": len(converted),
        "token_usage": tokens,
        "skip": skip,
        "error": error,
        "log": str(log_path),
        "candidate": str(candidate_path) if status == "ok" else None,
    }
    results_dir.mkdir(parents=True, exist_ok=True)
    result_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(
        f"{key}: {status} findings={len(findings)} converted={len(converted)} {duration:.0f}s",
        flush=True,
    )
    return payload


def main() -> int:
    ap = argparse.ArgumentParser(description="Run review-pi on ReviewBench PRs")
    ap.add_argument("--arm", required=True)
    ap.add_argument("--config", required=True)
    ap.add_argument("--prepared", default=None, help="default work/reviewbench/prepared.json")
    ap.add_argument("--concurrency", type=int, default=1)
    ap.add_argument("--timeout-minutes", type=int, default=30)
    ap.add_argument("--limit", type=int, default=None)
    ap.add_argument("--only", action="append", default=[], help="pr_key (repeatable)")
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args()

    if not paths.CLI.exists():
        raise SystemExit(f"missing review-pi CLI: {paths.CLI} (set REVIEW_PI_ROOT or REVIEW_PI_CLI)")
    config = Path(args.config).resolve()
    if not config.exists():
        raise SystemExit(f"missing config: {config}")
    prepared_path = Path(args.prepared).resolve() if args.prepared else (RB_WORK / "prepared.json")
    items = load_prepared(prepared_path)
    if args.only:
        wanted = set(args.only)
        items = [x for x in items if x["pr_key"] in wanted]
    if args.limit is not None:
        items = items[: args.limit]
    if not items:
        raise SystemExit("no PRs selected")

    arm_dir = RB_WORK / "runs" / args.arm
    tasks_dir = arm_dir / "tasks"
    results_dir = arm_dir / "results"
    candidates_dir = arm_dir / "candidates"
    logs_dir = arm_dir / "logs"
    for d in (tasks_dir, results_dir, candidates_dir, logs_dir):
        d.mkdir(parents=True, exist_ok=True)

    print(f"arm={args.arm} items={len(items)} concurrency={args.concurrency} config={config.name}", flush=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, args.concurrency)) as ex:
        futures = [
            ex.submit(
                run_one, item, args.arm, config, args.timeout_minutes,
                tasks_dir, results_dir, candidates_dir, logs_dir, args.force,
            )
            for item in items
        ]
        results = [f.result() for f in futures]

    summary = {
        "arm": args.arm,
        "config": str(config),
        "review_pi_root": str(paths.REVIEW_PI_ROOT),
        "review_pi_cli": str(paths.CLI),
        "prepared": str(prepared_path),
        "items": len(results),
        "ok": sum(1 for r in results if r["status"] == "ok"),
        "failed": sum(1 for r in results if r["status"] == "failed"),
        "timeout": sum(1 for r in results if r["status"] == "timeout"),
        "results": results,
    }
    (arm_dir / "run-summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"summary: ok={summary['ok']} failed={summary['failed']} timeout={summary['timeout']} -> {arm_dir / 'run-summary.json'}")
    return 0 if summary["ok"] == len(results) else 1


if __name__ == "__main__":
    raise SystemExit(main())
