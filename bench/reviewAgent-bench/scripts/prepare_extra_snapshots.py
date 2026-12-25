"""Build head snapshots for the CRB PRs that have none yet.

The product scheme exposes repo tools, so every PR needs a worktree. The
2026-12-03 three-stage run only prepared snapshots for files<=1 or >10; this
script fills the remaining 2-10 PRs using the same method (GitHub API head
resolve + raw.githubusercontent.com per changed file + tiny git repo).

Existing snapshot dirs are left untouched.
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
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
sys.path.insert(0, str(Path(__file__).resolve().parent))
import paths  # noqa: E402

SRC_BENCH = str(paths.DATA_ROOT)
SNAPS = f"{SRC_BENCH}/repo-snapshots"
STATS = f"{SRC_BENCH}/stats.json"
OUT_MANIFEST = str(paths.WORK / "snapshots-extra-manifest.json")
TOKEN = os.getenv("GITHUB_TOKEN", "")


def api(url: str) -> dict:
    req = urllib.request.Request(
        url, headers={"Accept": "application/vnd.github+json", "User-Agent": "crb-snapshot"}
    )
    if TOKEN:
        req.add_header("Authorization", f"Bearer {TOKEN}")
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def resolve(item: dict) -> tuple[str, str]:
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
            paths.append(p[2:] if p.startswith("b/") else p)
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
    diff_text = open(os.path.join(SRC_BENCH, item["path"]), encoding="utf-8", errors="replace").read()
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
        cwd=dest,
        check=False,
    )
    return {"task_id": tid, "head": head, "repo": repo, "files": len(paths), "fetched": ok, "missing": missing}


def main() -> None:
    stats = json.load(open(STATS, encoding="utf-8"))
    todo = []
    for item in stats:
        d = os.path.join(SNAPS, task_id(item))
        has_files = os.path.isdir(d) and any(
            files for _, _, files in os.walk(d) if files
        )
        if not has_files:
            todo.append(item)
    print(f"instances={len(stats)} missing_snapshots={len(todo)}", flush=True)
    out = []
    for item in todo:
        try:
            r = build(item)
            out.append(r)
            print(f"{r['task_id']}: {r['fetched']}/{r['files']} files, missing={len(r['missing'])}", flush=True)
        except Exception as e:
            print(f"{task_id(item)}: FAILED {type(e).__name__}: {e}", flush=True)
            out.append({"task_id": task_id(item), "error": str(e)})
    json.dump(out, open(OUT_MANIFEST, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    print(f"wrote {OUT_MANIFEST}", flush=True)


if __name__ == "__main__":
    main()
