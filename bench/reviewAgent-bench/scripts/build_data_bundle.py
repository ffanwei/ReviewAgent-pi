"""Build the self-contained CRB offline data bundle.

Input is a prepared CRB working directory containing:
  diffs/*.diff
  repo-snapshots/<task-id>/...   (git repos; .git is excluded from the bundle)
  stats.json
  rows.json

Output (default data/crb-offline/):
  diffs.zip
  repo-snapshots.zip
  stats.json
  rows.json
  manifest.json   (sha256 + counts; bootstrap verifies before extracting)

The snapshots are zipped without .git so the bundle can live in a normal git
repository (nested git repos would become gitlinks). bootstrap re-initializes
a throwaway git repo in every extracted snapshot.

Usage:
  python scripts/build_data_bundle.py --source <prepared-crb-dir> [--out data/crb-offline]
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import zipfile
from datetime import date
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")

ROOT = Path(__file__).resolve().parents[1]


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def write_zip(zip_path: Path, base: Path, patterns: list[str], skip_git: bool) -> int:
    count = 0
    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for pattern in patterns:
            for path in sorted(base.glob(pattern)):
                if not path.is_file():
                    continue
                rel = path.relative_to(base)
                if skip_git and ".git" in rel.parts:
                    continue
                zf.write(path, rel.as_posix())
                count += 1
    return count


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", required=True, help="prepared CRB directory")
    ap.add_argument("--out", default=str(ROOT / "data" / "crb-offline"))
    args = ap.parse_args()

    src = Path(args.source).resolve()
    out = Path(args.out).resolve()
    out.mkdir(parents=True, exist_ok=True)

    stats_src = src / "stats.json"
    rows_src = src / "rows.json"
    for p in (stats_src, rows_src, src / "diffs", src / "repo-snapshots"):
        if not p.exists():
            raise SystemExit(f"missing {p}")

    diffs_zip = out / "diffs.zip"
    snaps_zip = out / "repo-snapshots.zip"
    n_diffs = write_zip(diffs_zip, src, ["diffs/*.diff"], skip_git=False)
    n_snaps = write_zip(snaps_zip, src, ["repo-snapshots/**/*"], skip_git=True)

    import shutil

    shutil.copy2(stats_src, out / "stats.json")
    shutil.copy2(rows_src, out / "rows.json")

    stats = json.loads(stats_src.read_text(encoding="utf-8"))
    manifest = {
        "bundle": "crb-offline",
        "created": date.today().isoformat(),
        "source_dir": str(src),
        "prs": len(stats),
        "diffs": n_diffs,
        "snapshots": n_snaps,
        "snapshot_git": "excluded; bootstrap re-initializes a throwaway git repo",
        "files": {
            name: {"bytes": (out / name).stat().st_size, "sha256": sha256(out / name)}
            for name in ("diffs.zip", "repo-snapshots.zip", "stats.json", "rows.json")
        },
    }
    (out / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({k: manifest[k] for k in ("prs", "diffs", "snapshots")}, ensure_ascii=False))
    for name, meta in manifest["files"].items():
        print(f"{name:24s} {meta['bytes']:>10,} B  {meta['sha256'][:16]}…")


if __name__ == "__main__":
    main()
