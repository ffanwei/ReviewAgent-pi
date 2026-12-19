"""Prepare head snapshots for the remaining 20 CRB instances.

The benchmark ships diffs and golden comments, not repositories. GitHub git
clone is unreachable from this environment, but the REST API and
raw.githubusercontent.com are. For each instance we:
  1. resolve head SHA / head repo via the PR API (commits use their own SHA);
  2. parse changed paths from the benchmark .diff;
  3. fetch each changed path at head from raw.githubusercontent.com;
  4. initialise a tiny git repo so review-pi's repo tools have a worktree.

This is a changed-files-only head snapshot, not a full repository clone.
"""
from __future__ import annotations

import concurrent.futures
import json
import os
import re
import subprocess
import sys
import urllib.parse
import urllib.request

sys.stdout.reconfigure(encoding="utf-8")

ROOT = "D:/Project/ReviewAgent-pi"
BENCH = f"{ROOT}/.scratch/code-review-bench"
SNAPS = f"{BENCH}/repo-snapshots"
STATS = f"{BENCH}/stats.json"
TOKEN = os.getenv("GITHUB_TOKEN", "")


def api(url: str) -> dict:
    req = urllib.request.Request(url, headers={"Accept": "application/vnd.github+json", "User-Agent": "crb-snapshot"})
    if TOKEN:
        req.add_header("Authorization", f"Bearer {TOKEN}")
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def resolve(item: dict) -> tuple[str, str]:
    """Return (head_sha, raw_repo_full_name)."""
    if item["kind"] == "commit":
        return item["id"], f"{item['owner']}/{item['repo']}"
    d = api(f"https://api.github.com/repos/{item['owner']}/{item['repo']}/pulls/{item['id']}")
    return d["head"]["sha"], (d["head"].get("repo") or {}).get("full_name") or f"{item['owner']}/{item['repo']}"


def changed_paths(diff_text: str) -> list[str]:
    paths = []
    for line in diff_text.splitlines():
        if line.startswith("+++ "):
            p = line[4:].strip()
            if p == "/dev/null":
                continue
            if p.startswith("b/"):
                p = p[2:]
            paths.append(p)
    return list(dict.fromkeys(paths))


def fetch_raw(repo: str, sha: str, path: str) -> bytes | None:
    url = f"https://raw.githubusercontent.com/{repo}/{sha}/{urllib.parse.quote(path)}"
    req = urllib.request.Request(url, headers={"User-Agent": "crb-snapshot"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            data = r.read()
        if b"\x00" in data[:4096]:
            return None
        return data
    except Exception:
        return None


def task_id(item: dict) -> str:
    raw = f"crb_{item['owner']}_{item['repo']}_{item['id']}"
    return re.sub(r"[^A-Za-z0-9_.-]", "_", raw)


def build(item: dict) -> dict:
    tid = task_id(item)
    diff_path = os.path.join(BENCH, item["path"])
    diff_text = open(diff_path, encoding="utf-8", errors="replace").read()
    head, repo = resolve(item)
    dest = os.path.join(SNAPS, tid)
    os.makedirs(dest, exist_ok=True)
    paths = changed_paths(diff_text)
    ok, missing = 0, []
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
        futs = {ex.submit(fetch_raw, repo, head, p): p for p in paths}
        for fut in concurrent.futures.as_completed(futs):
            p = futs[fut]
            data = fut.result()
            if data is None:
                missing.append(p)
                continue
            out = os.path.join(dest, p)
            os.makedirs(os.path.dirname(out), exist_ok=True)
            with open(out, "wb") as f:
                f.write(data)
            ok += 1
    subprocess.run(["git", "init", "-q"], cwd=dest, check=False)
    subprocess.run(["git", "add", "-A"], cwd=dest, check=False)
    subprocess.run(
        ["git", "-c", "user.email=crb@local", "-c", "user.name=crb", "commit", "-qm", "snapshot"],
        cwd=dest, check=False,
    )
    return {"task_id": tid, "head": head, "repo": repo, "files": len(paths), "fetched": ok, "missing": missing}


def main() -> None:
    stats = json.load(open(STATS, encoding="utf-8"))
    todo = [x for x in stats if x["files"] <= 1 or x["files"] > 10]
    os.makedirs(SNAPS, exist_ok=True)
    print(f"instances={len(todo)}", flush=True)
    out = []
    for item in todo:
        try:
            r = build(item)
            out.append(r)
            print(f"{r['task_id']}: {r['fetched']}/{r['files']} files, missing={len(r['missing'])}", flush=True)
        except Exception as e:
            print(f"{task_id(item)}: FAILED {type(e).__name__}: {e}", flush=True)
            out.append({"task_id": task_id(item), "error": str(e)})
    json.dump(out, open(f"{BENCH}/repo-snapshots-manifest.json", "w", encoding="utf-8"), ensure_ascii=False, indent=2)


if __name__ == "__main__":
    main()
