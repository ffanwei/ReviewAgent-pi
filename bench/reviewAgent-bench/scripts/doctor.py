"""Preflight check for the CRB harness.

Verifies Python deps, vendored CRB, extracted data, review-pi CLI and .env
keys. Never prints secret values. Exit code 1 when a required check fails.

Usage:
  python scripts/doctor.py [--online]
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import urllib.request
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parent))
import paths  # noqa: E402

OK, WARN, FAIL = "OK", "WARN", "FAIL"
results: list[tuple[str, str, str]] = []


def add(level: str, name: str, detail: str = "") -> None:
    results.append((level, name, detail))


def read_dotenv(path: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    if not path.exists():
        return out
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        if line.startswith("export "):
            line = line[len("export ") :]
        key, _, value = line.partition("=")
        out[key.strip()] = value.strip().strip("'\"")
    return out


def check_python() -> None:
    if sys.version_info < (3, 10):
        add(FAIL, "python", f"{sys.version.split()[0]} (need >=3.10)")
        return
    add(OK, "python", sys.version.split()[0])
    for mod in ("openai", "tqdm"):
        try:
            __import__(mod)
            add(OK, f"import {mod}", "")
        except Exception as exc:
            add(FAIL, f"import {mod}", str(exc))


def check_node() -> None:
    node = shutil.which("node")
    if not node:
        add(FAIL, "node", "not found on PATH")
        return
    try:
        version = subprocess.run([node, "--version"], capture_output=True, text=True, timeout=20).stdout.strip()
        add(OK, "node", version)
    except Exception as exc:
        add(FAIL, "node", str(exc))


def check_crb() -> None:
    required = [
        paths.CRB_ROOT / "code_review_benchmark" / "step2_extract_comments.py",
        paths.CRB_ROOT / "code_review_benchmark" / "step2_5_dedup_candidates.py",
        paths.CRB_ROOT / "code_review_benchmark" / "step3_judge_comments.py",
        paths.CRB_ROOT / "analysis" / "score_profiles.py",
    ]
    missing = [str(p) for p in required if not p.exists()]
    if missing:
        add(FAIL, "vendor/crb-official", "missing: " + ", ".join(missing))
        return
    golden = list((paths.CRB_ROOT / "golden_comments").glob("*.json"))
    entries = 0
    comments = 0
    for path in golden:
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            entries += len(data)
            comments += sum(len(x.get("comments") or []) for x in data)
        except Exception:
            pass
    add(OK, "vendor/crb-official", f"modules present; golden PRs={entries} comments={comments}")


def check_data() -> None:
    if not paths.STATS.exists():
        add(FAIL, "data", f"missing {paths.STATS}; run bootstrap/extract_data.py")
        return
    stats = json.loads(paths.STATS.read_text(encoding="utf-8"))
    diffs = list(paths.DIFFS.glob("*.diff"))
    snaps = [p for p in paths.SNAPSHOTS.iterdir() if p.is_dir()] if paths.SNAPSHOTS.exists() else []
    no_git = [p.name for p in snaps if not (p / ".git").exists()]
    add(OK, "data", f"PRs={len(stats)} diffs={len(diffs)} snapshots={len(snaps)}")
    if no_git:
        add(WARN, "snapshot .git", f"{len(no_git)} missing (repo tools may degrade): {', '.join(no_git[:5])}")


def check_aacr() -> None:
    root = paths.ROOT / "vendor" / "aacr-bench" / "evaluation"
    required = [
        root / "pipeline.py",
        root / "evaluate.py",
        root / "aacr_reviewpi_bridge.py",
        root / "data" / "aacr_bench_v2.jsonl",
        root / "benchmark" / "AACR-Bench" / "v2" / "positive_samples.json",
    ]
    missing = [str(p) for p in required if not p.exists()]
    if missing:
        add(FAIL, "vendor/aacr-bench", "missing: " + ", ".join(missing))
        return
    lines = sum(1 for line in (root / "data" / "aacr_bench_v2.jsonl").read_text(encoding="utf-8").splitlines() if line.strip())
    add(OK, "vendor/aacr-bench", f"framework present; v2 instances={lines}")


def check_reviewbench() -> None:
    root = paths.REVIEWBENCH_ROOT
    required = [
        root / "package.json",
        root / "scripts" / "eval" / "eval.ts",
        root / "corpus" / "manifest.json",
        root / "corpus" / "test" / "test.json",
    ]
    missing = [str(p) for p in required if not p.exists()]
    if missing:
        add(FAIL, "vendor/reviewbench", "missing: " + ", ".join(missing))
        return
    golden = list((root / "golden").glob("*.json"))
    manifest = json.loads((root / "corpus" / "manifest.json").read_text(encoding="utf-8"))
    test_set = json.loads((root / "corpus" / "test" / "test.json").read_text(encoding="utf-8"))
    add(OK, "vendor/reviewbench", f"manifest={len(manifest)} test={len(test_set)} golden={len(golden)}")
    tsx = root / "node_modules" / "tsx" / "dist" / "cli.mjs"
    if not tsx.exists():
        add(WARN, "reviewbench judge deps", f"missing {tsx}; run `npm ci` in {root}")
    else:
        add(OK, "reviewbench judge deps", "node_modules/tsx present")


def check_env() -> None:
    if not paths.ENV_FILE.exists():
        add(FAIL, ".env", f"missing {paths.ENV_FILE}; copy .env.example and fill it")
        return
    dotenv = read_dotenv(paths.ENV_FILE)
    for key in ("REVIEWER_API_KEY", "JUDGE_BASE_URL", "JUDGE_API_KEY"):
        value = os.getenv(key) or dotenv.get(key) or ""
        add(OK if value else FAIL, key, "set" if value else "missing")
    add(OK, ".env", str(paths.ENV_FILE))


def check_configs() -> None:
    templates = sorted((paths.ROOT / "configs").glob("*.json*"))
    if not templates:
        add(WARN, "configs", "no templates found")
        return
    leaks = []
    for path in templates:
        text = path.read_text(encoding="utf-8")
        m = re.search(r'"apiKey"\s*:\s*"([^"]*)"', text)
        if m and m.group(1):
            leaks.append(path.name)
    if leaks:
        add(FAIL, "config secrets", "non-empty apiKey in templates: " + ", ".join(leaks))
    else:
        add(OK, "config templates", f"{len(templates)} files, apiKey empty")


def check_review_pi() -> None:
    if not paths.CLI.exists():
        add(FAIL, "review-pi CLI", f"missing {paths.CLI}; set REVIEW_PI_ROOT or REVIEW_PI_CLI")
        return
    add(OK, "review-pi CLI", str(paths.CLI))
    pkg = paths.REVIEW_PI_ROOT / "packages" / "review-pi" / "package.json"
    if pkg.exists():
        version = json.loads(pkg.read_text(encoding="utf-8")).get("version", "?")
        add(OK, "review-pi version", str(version))


def check_online() -> None:
    dotenv = read_dotenv(paths.ENV_FILE)
    base = (os.getenv("JUDGE_BASE_URL") or dotenv.get("JUDGE_BASE_URL") or "").rstrip("/")
    key = os.getenv("JUDGE_API_KEY") or dotenv.get("JUDGE_API_KEY") or ""
    model = os.getenv("JUDGE_MODEL") or dotenv.get("JUDGE_MODEL") or "hy4-flash"
    if not base or not key:
        add(WARN, "judge online", "skipped (JUDGE_BASE_URL/JUDGE_API_KEY missing)")
        return
    payload = json.dumps({"model": model, "messages": [{"role": "user", "content": "ping"}], "max_tokens": 1}).encode()
    req = urllib.request.Request(
        base + "/chat/completions",
        data=payload,
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {key}"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            add(OK, "judge online", f"{model} HTTP {resp.status}")
    except Exception as exc:
        add(FAIL, "judge online", f"{model}: {exc}")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--online", action="store_true", help="send one 1-token judge request")
    args = ap.parse_args()

    check_python()
    check_node()
    check_crb()
    check_aacr()
    check_reviewbench()
    check_data()
    check_env()
    check_configs()
    check_review_pi()
    if args.online:
        check_online()

    width = max(len(name) for _, name, _ in results)
    for level, name, detail in results:
        print(f"[{level:4s}] {name:{width}s}  {detail}")
    failed = sum(1 for level, _, _ in results if level == FAIL)
    warned = sum(1 for level, _, _ in results if level == WARN)
    print(f"\n{len(results)} checks: {len(results)-failed-warned} OK, {warned} warn, {failed} fail")
    if failed:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
