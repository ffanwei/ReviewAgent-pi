"""Extract and verify the checked-in CRB data bundle.

The bundle stores snapshots without .git (so it can live in this git repo).
This script re-initializes a throwaway git repo in every snapshot after
extraction; review-pi's repo tools expect a worktree.

Usage:
  python scripts/extract_data.py [--bundle data/crb-offline] [--out work/crb-offline] [--force]
"""
from __future__ import annotations

import argparse
import hashlib
import json
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")

ROOT = Path(__file__).resolve().parents[1]


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def verify(bundle: Path, manifest: dict) -> None:
    for name, meta in manifest.get("files", {}).items():
        path = bundle / name
        if not path.exists():
            raise SystemExit(f"missing bundle file: {path}")
        actual = sha256(path)
        if actual != meta["sha256"]:
            raise SystemExit(f"sha256 mismatch for {name}: {actual} != {meta['sha256']}")


def init_git(snapshot: Path) -> None:
    if (snapshot / ".git").exists():
        return
    subprocess.run(["git", "init", "-q"], cwd=snapshot, check=True)
    subprocess.run(["git", "-c", "core.longpaths=true", "add", "-A"], cwd=snapshot, check=True)
    subprocess.run(
        ["git", "-c", "core.longpaths=true", "-c", "user.email=bench@local", "-c", "user.name=bench",
         "commit", "-qm", "snapshot"],
        cwd=snapshot,
        check=True,
    )


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--bundle", default=str(ROOT / "data" / "crb-offline"))
    ap.add_argument("--out", default=str(ROOT / "work" / "crb-offline"))
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--no-git", action="store_true")
    args = ap.parse_args()

    bundle = Path(args.bundle).resolve()
    out = Path(args.out).resolve()
    manifest = json.loads((bundle / "manifest.json").read_text(encoding="utf-8"))
    verify(bundle, manifest)

    if out.exists() and not args.force:
        required = [out / "stats.json", out / "diffs", out / "repo-snapshots"]
        if not all(p.exists() for p in required):
            raise SystemExit(f"{out} is incomplete; rerun with --force")
        print(f"{out} exists; verifying only (use --force to re-extract)")
    else:
        if out.exists():
            shutil.rmtree(out)
        out.mkdir(parents=True)
        for name in ("diffs.zip", "repo-snapshots.zip"):
            print(f"extracting {name} …")
            with zipfile.ZipFile(bundle / name) as zf:
                zf.extractall(out)
        for name in ("stats.json", "rows.json"):
            shutil.copy2(bundle / name, out / name)

    stats = json.loads((out / "stats.json").read_text(encoding="utf-8"))
    snapshots = sorted(p for p in (out / "repo-snapshots").iterdir() if p.is_dir())
    if not args.no_git:
        for snap in snapshots:
            init_git(snap)
    print(f"ready: {out}")
    print(f"  PRs={len(stats)} diffs={len(list((out / 'diffs').glob('*.diff')))} snapshots={len(snapshots)}")
    print(f"  git snapshots: {'skipped' if args.no_git else 'initialized'}")


if __name__ == "__main__":
    main()
