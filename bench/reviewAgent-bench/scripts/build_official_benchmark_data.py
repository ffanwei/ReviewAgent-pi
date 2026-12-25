"""Adapter: review-pi results -> CRB official benchmark_data.json.

Feeds our tool into the official offline pipeline as a regular tool named
`review-pi`: one review per PR, one review comment per finding. The official
step2 then extracts candidates, step2_5 dedups, step3 judges with the official
prompt/matrix, and analysis/score_profiles.py scores with official profiles.

Usage:
  python build_official_benchmark_data.py --results-dir <our results> --out-dir <staging>
"""
from __future__ import annotations

import argparse
import glob
import json
import os
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import paths  # noqa: E402

GOLDEN_DIR = str(paths.CRB_ROOT / "golden_comments")
TOOL = "review-pi"


def golden_entries() -> dict[str, dict]:
    out: dict[str, dict] = {}
    for path in glob.glob(os.path.join(GOLDEN_DIR, "*.json")):
        for entry in json.load(open(path, encoding="utf-8")):
            key = entry.get("original_url") or entry.get("url")
            out[key] = entry
    return out


def finding_body(f: dict) -> str:
    title = str(f.get("title") or "").strip()
    desc = str(f.get("description") or "").strip()
    tips = (f.get("tips") or {}).get("review") or ""
    return "\n\n".join(x for x in (title, desc, tips) if x)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--results-dir", required=True)
    ap.add_argument("--out-dir", required=True)
    args = ap.parse_args()

    golden = golden_entries()
    results = {}
    for path in glob.glob(os.path.join(args.results_dir, "*.json")):
        payload = json.load(open(path, encoding="utf-8"))
        results[payload["instance_id"]] = payload

    data = {}
    unmatched = []
    for iid, payload in sorted(results.items()):
        url = payload.get("url")
        entry = golden.get(url)
        if entry is None:
            unmatched.append((iid, url))
            continue
        comments = entry.get("comments") or []
        review_comments = []
        for f in payload.get("findings") or []:
            body = finding_body(f)
            if not body:
                continue
            review_comments.append(
                {
                    "body": body,
                    "path": f.get("file"),
                    "line": f.get("line"),
                }
            )
        data[url] = {
            "original_url": url,
            "pr_title": entry.get("pr_title"),
            "golden_comments": [
                {
                    "comment": c.get("comment"),
                    "severity": c.get("severity"),
                    "category": c.get("category"),
                }
                for c in comments
            ],
            "reviews": [
                {
                    "tool": TOOL,
                    "repo_name": "",
                    "pr_url": url,
                    "review_comments": review_comments,
                }
            ],
        }

    if unmatched:
        print("UNMATCHED results (url not in golden):")
        for x in unmatched:
            print(" ", x)

    os.makedirs(os.path.join(args.out_dir, "results"), exist_ok=True)
    out_path = os.path.join(args.out_dir, "results", "benchmark_data.json")
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)

    # score_profiles.py loads golden categories from <results_dir>/../golden_comments
    dst_golden = os.path.join(args.out_dir, "golden_comments")
    if not os.path.isdir(dst_golden):
        shutil.copytree(GOLDEN_DIR, dst_golden)

    total_findings = sum(len(v["reviews"][0]["review_comments"]) for v in data.values())
    total_golden = sum(len(v["golden_comments"]) for v in data.values())
    print(
        f"wrote {out_path}\nPRs={len(data)} findings={total_findings} golden={total_golden} "
        f"unmatched={len(unmatched)}"
    )


if __name__ == "__main__":
    main()
