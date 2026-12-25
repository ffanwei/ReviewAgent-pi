"""Prepare ReviewBench PR snapshots and diffs.

ReviewBench ships golden findings and PR metadata, but not repository
checkouts. This script fetches each selected PR's base/head from the
review-bench mirror into a cache that the official judge can also reuse
(`<work>/repos/<owner>__<repo>/<head8>`), checks out HEAD, and writes the
three-dot diff to `<work>/diffs/<pr_key>.patch`.

Usage:
  python scripts/reviewbench_prepare.py --set test --min-changed-lines 1000 --max-changed-lines 3000 --limit 1
  python scripts/reviewbench_prepare.py --set test --pr-key owner_repo_123-abcd1234
  python scripts/reviewbench_prepare.py --set full
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parent))
import paths  # noqa: E402

RB_ROOT = paths.REVIEWBENCH_ROOT
RB_WORK = paths.REVIEWBENCH_WORK
REPOS = RB_WORK / "repos"
DIFFS = RB_WORK / "diffs"
PREPARED = RB_WORK / "prepared.json"


def git(args: list[str], cwd: Path | None = None, check: bool = True, capture: bool = False):
    env = os.environ.copy()
    env.setdefault("GIT_LFS_SKIP_SMUDGE", "1")
    env.setdefault("GIT_TERMINAL_PROMPT", "0")
    proc = subprocess.run(
        ["git", *args],
        cwd=str(cwd) if cwd else None,
        env=env,
        stdout=subprocess.PIPE if capture else subprocess.DEVNULL,
        stderr=subprocess.PIPE if capture else subprocess.DEVNULL,
    )
    if check and proc.returncode != 0:
        err = proc.stderr.decode("utf-8", "replace").strip() if capture else ""
        raise RuntimeError(f"git {' '.join(args)} failed ({proc.returncode}) {err}".strip())
    return proc


def has_commits(repo: Path, *shas: str) -> bool:
    for sha in shas:
        proc = git(["-C", str(repo), "cat-file", "-e", f"{sha}^{{commit}}"], check=False)
        if proc.returncode != 0:
            return False
    return True


def pr_key(entry: dict) -> str:
    nwo = entry["nwo"].replace("/", "_")
    return f"{nwo}_{entry['pr_number']}-{entry['head'][:8]}"


def load_manifest(set_name: str) -> list[dict]:
    path = RB_ROOT / ("corpus/test/test.json" if set_name == "test" else "corpus/manifest.json")
    if not path.exists():
        raise SystemExit(f"missing ReviewBench manifest: {path}")
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, list):
        raise SystemExit(f"unexpected manifest shape: {path}")
    return data


def select_entries(entries: list[dict], args: argparse.Namespace) -> list[dict]:
    selected = list(entries)
    if args.pr_key:
        wanted = set(args.pr_key)
        selected = [e for e in selected if pr_key(e) in wanted]
    if args.index is not None:
        idx = set(args.index)
        selected = [e for i, e in enumerate(entries) if i in idx]
    if args.min_changed_lines is not None:
        selected = [
            e for e in selected
            if int(e.get("lines_added", 0)) + int(e.get("lines_removed", 0)) >= args.min_changed_lines
        ]
    if args.max_changed_lines is not None:
        selected = [
            e for e in selected
            if int(e.get("lines_added", 0)) + int(e.get("lines_removed", 0)) <= args.max_changed_lines
        ]
    if args.limit is not None:
        selected = selected[: args.limit]
    return selected


def ensure_repo(entry: dict, mirror_org: str) -> Path:
    nwo = entry["nwo"]
    owner, repo = nwo.split("/", 1)
    base, head = entry["base"], entry["head"]
    repo_dir = REPOS / f"{owner}__{repo}" / head[:8]
    mirror = f"https://github.com/{mirror_org}/{owner}_{repo}.git"
    upstream = f"https://github.com/{nwo}.git"

    if (repo_dir / ".git").exists():
        try:
            current = git(["-C", str(repo_dir), "rev-parse", "HEAD"], capture=True).stdout.decode().strip()
            status = git(["-C", str(repo_dir), "status", "--porcelain"], capture=True).stdout.decode().strip()
            if current == head and status == "" and has_commits(repo_dir, base, head):
                return repo_dir
        except Exception:
            pass
        shutil.rmtree(repo_dir, ignore_errors=True)

    repo_dir.mkdir(parents=True, exist_ok=True)
    git(["init", "-q"], cwd=repo_dir)
    git(["-C", str(repo_dir), "remote", "add", "origin", mirror])
    git(["-C", str(repo_dir), "remote", "add", "upstream", upstream])

    if not has_commits(repo_dir, base, head):
        git(["-C", str(repo_dir), "fetch", "-q", "--filter=blob:none", "origin", base, head], check=False)
    if not has_commits(repo_dir, base, head):
        git(
            ["-C", str(repo_dir), "fetch", "-q", "--filter=blob:none", "upstream", base, f"pull/{entry['pr_number']}/head"],
            check=False,
        )
    if not has_commits(repo_dir, base, head):
        git(["-C", str(repo_dir), "fetch", "-q", "--filter=blob:none", "upstream", base, head], check=False)
    if not has_commits(repo_dir, base, head):
        raise RuntimeError(f"could not fetch {nwo} base={base[:8]} head={head[:8]} from mirror/upstream")

    git(["-C", str(repo_dir), "checkout", "-q", "--force", "--detach", head])
    git(["-C", str(repo_dir), "clean", "-qfdx"])
    return repo_dir


def main() -> int:
    ap = argparse.ArgumentParser(description="Prepare ReviewBench snapshots and diffs")
    ap.add_argument("--set", dest="set_name", choices=("test", "full"), default="test")
    ap.add_argument("--pr-key", action="append", default=[], help="exact PR key (owner_repo_number-head8)")
    ap.add_argument("--index", type=int, action="append", default=None, help="manifest index (repeatable)")
    ap.add_argument("--min-changed-lines", type=int, default=None)
    ap.add_argument("--max-changed-lines", type=int, default=None)
    ap.add_argument("--limit", type=int, default=None)
    ap.add_argument("--mirror-org", default=os.getenv("MIRROR_ORG", "review-bench"))
    ap.add_argument("--force", action="store_true", help="re-fetch selected PRs even if already prepared")
    args = ap.parse_args()

    entries = select_entries(load_manifest(args.set_name), args)
    if not entries:
        raise SystemExit("no ReviewBench PRs selected")

    REPOS.mkdir(parents=True, exist_ok=True)
    DIFFS.mkdir(parents=True, exist_ok=True)
    prepared_path = PREPARED if args.set_name == "full" else RB_WORK / f"prepared-{args.set_name}.json"
    existing: dict[str, dict] = {}
    if prepared_path.exists() and not args.force:
        try:
            for item in json.loads(prepared_path.read_text(encoding="utf-8")):
                existing[item["pr_key"]] = item
        except Exception:
            existing = {}

    out: list[dict] = []
    for pos, entry in enumerate(entries, 1):
        key = pr_key(entry)
        repo_dir = REPOS / entry["nwo"].replace("/", "__") / entry["head"][:8]
        diff_path = DIFFS / f"{key}.patch"
        changed = int(entry.get("lines_added", 0)) + int(entry.get("lines_removed", 0))
        print(f"[{pos}/{len(entries)}] {key} changed_lines={changed} ...", flush=True)
        try:
            if args.force or not (repo_dir / ".git").exists() or not diff_path.exists():
                repo_dir = ensure_repo(entry, args.mirror_org)
                diff = git(
                    ["-C", str(repo_dir), "diff", "--no-ext-diff", "--no-textconv", "--no-color", f"{entry['base']}...{entry['head']}"],
                    capture=True,
                ).stdout
                diff_path.write_bytes(diff)
            item = {
                "pr_key": key,
                "nwo": entry["nwo"],
                "repo": entry["repo"],
                "pr_number": int(entry["pr_number"]),
                "base": entry["base"],
                "head": entry["head"],
                "title": entry.get("title", ""),
                "body": entry.get("body", ""),
                "language": entry.get("language"),
                "files_changed": int(entry.get("files_changed", 0)),
                "lines_added": int(entry.get("lines_added", 0)),
                "lines_removed": int(entry.get("lines_removed", 0)),
                "changed_lines": changed,
                "repo_dir": str(repo_dir.resolve()),
                "diff_path": str(diff_path.resolve()),
            }
            out.append(item)
            existing[key] = item
            print(f"    ok repo={repo_dir} diff={diff_path.stat().st_size} bytes", flush=True)
        except Exception as exc:
            print(f"    FAILED: {exc}", file=sys.stderr, flush=True)

    prepared_path.parent.mkdir(parents=True, exist_ok=True)
    prepared_path.write_text(json.dumps(list(existing.values()), ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"prepared {len(out)} PR(s); manifest -> {prepared_path}")
    return 0 if len(out) == len(entries) else 1


if __name__ == "__main__":
    raise SystemExit(main())
