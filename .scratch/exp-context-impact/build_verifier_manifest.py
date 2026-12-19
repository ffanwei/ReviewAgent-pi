"""Build verifier manifest: existing findings (A'/C) + head-side excerpt + judge labels.

Outputs .scratch/exp-context-impact/verifier/manifest.jsonl
Each line: instance, arm, idx, file, line, severity, category, summary,
failure_scenario, confidence, rule, excerpt, hit_labels (3 rounds), matched_gt (3 rounds).

No model calls. Excerpts come from `git show <head_commit>:<path>` so the working
tree state does not matter.
"""
from __future__ import annotations

import glob
import json
import os
import subprocess
import sys
from collections import defaultdict

sys.stdout.reconfigure(encoding="utf-8")

EVAL = "D:/Project/bench/aacr-bench/evaluation"
R = f"{EVAL}/results/iterF91-108/reviewpi"
REPO_DIR = f"{EVAL}/repo"
ARMS = {
    "A": [f"{R}/20261202-c14-a-large43", f"{R}/20261202-c14-a-small65"],
    "C": [f"{R}/20261202-c14-c-large43", f"{R}/20261202-c14-c-small65"],
}
OUT_DIR = "D:/Project/ReviewAgent-pi/.scratch/exp-context-impact/verifier"
CONTEXT_LINES = int(sys.argv[1]) if len(sys.argv) > 1 else 40
MAX_CHARS = int(sys.argv[2]) if len(sys.argv) > 2 else 8_000
ARMS_FILTER = set(sys.argv[3].split(",")) if len(sys.argv) > 3 else {"A", "C"}
OUT_NAME = sys.argv[4] if len(sys.argv) > 4 else "manifest.jsonl"


def excerpt_around_line(text: str, line: int, ctx: int = CONTEXT_LINES) -> str:
    lines = text.split("\n")
    lines = [ln.rstrip("\r") for ln in lines]
    start = max(1, line - ctx)
    end = min(len(lines), line + ctx)
    numbered = [f"{i}: {lines[i - 1]}" for i in range(start, end + 1)]
    ex = "\n".join(numbered)
    if len(ex) > MAX_CHARS:
        ex = ex[:MAX_CHARS] + "\n…[excerpt truncated]"
    return ex


def git_show(repo: str, commit: str, path: str, cache: dict) -> str | None:
    key = (repo, commit, path)
    if key in cache:
        return cache[key]
    repo_path = os.path.join(REPO_DIR, repo.replace("/", "__"))
    if not os.path.isdir(repo_path):
        cache[key] = None
        return None
    try:
        out = subprocess.run(
            ["git", "-c", "core.longpaths=true", "show", f"{commit}:{path}"],
            cwd=repo_path,
            capture_output=True,
            timeout=120,
        )
        text = out.stdout.decode("utf-8", errors="replace") if out.returncode == 0 else None
    except Exception:
        text = None
    cache[key] = text
    return text


def load_rounds(arm_dirs: list[str]) -> dict[str, dict[int, dict]]:
    """instance -> round_no -> {gen: [...], comments: [...]}"""
    out: dict[str, dict[int, dict]] = defaultdict(dict)
    import re

    for d in arm_dirs:
        for p in sorted(glob.glob(d + "/metrics_claude_*_round_*.json")):
            m = re.search(r"_round_(\d+)\.json$", p)
            if not m:
                continue
            rn = int(m.group(1))
            for row in json.load(open(p, encoding="utf-8")).get("eval_res") or []:
                out[row["instance_id"]][rn] = row
    return out


def main() -> None:
    os.makedirs(OUT_DIR, exist_ok=True)
    rows = [json.loads(l) for l in open(f"{EVAL}/data/iterF91-108.jsonl", encoding="utf-8") if l.strip()]
    by_id = {r["instance_id"]: r for r in rows}
    cache: dict = {}
    stats = defaultdict(int)
    mismatches = []

    out_path = os.path.join(OUT_DIR, OUT_NAME)
    with open(out_path, "w", encoding="utf-8") as fh:
        for arm, dirs in ARMS.items():
            if arm not in ARMS_FILTER:
                continue
            rounds = load_rounds(dirs)
            for inst in by_id:
                if inst not in rounds:
                    stats[f"{arm}_missing_instance"] += 1
                    continue
                rmeta = by_id[inst]
                findings = None
                for d in dirs:
                    p = f"{d}/{inst}.json"
                    if os.path.exists(p):
                        findings = json.load(open(p, encoding="utf-8")).get("review_output") or []
                        break
                if findings is None:
                    stats[f"{arm}_missing_bridge"] += 1
                    continue
                rnums = sorted(rounds[inst])
                gens = [rounds[inst][rn].get("generated_comments") or [] for rn in rnums]
                if any(len(g) != len(findings) for g in gens):
                    mismatches.append((arm, inst, len(findings), [len(g) for g in gens]))
                    # align by index anyway, truncating
                for idx, f in enumerate(findings):
                    line = f.get("line") or 1
                    text = git_show(rmeta["repo"], rmeta["head_commit"], f.get("file") or "", cache)
                    excerpt = excerpt_around_line(text, line) if text else None
                    hit_labels = []
                    matched = []
                    for g in gens:
                        item = g[idx] if idx < len(g) else {}
                        hit_labels.append(bool(item.get("hit_new_gt")))
                        matched.append(sorted(item.get("matched_gt_indices") or []))
                    rec = {
                        "instance": inst,
                        "arm": arm,
                        "idx": idx,
                        "repo": rmeta["repo"],
                        "head": rmeta["head_commit"],
                        "n_gt": len(rmeta.get("reference_comments") or []),
                        "file": f.get("file"),
                        "line": line,
                        "severity": f.get("severity"),
                        "category": f.get("category"),
                        "summary": f.get("summary"),
                        "failure_scenario": f.get("failure_scenario"),
                        "confidence": f.get("confidence"),
                        "rule": f.get("rule"),
                        "excerpt": excerpt,
                        "hit_labels": hit_labels,
                        "matched_gt": matched,
                    }
                    fh.write(json.dumps(rec, ensure_ascii=False) + "\n")
                    stats[f"{arm}_findings"] += 1
                    stats[f"{arm}_no_excerpt"] += 0 if excerpt else 1
    print(dict(stats))
    print("mismatch instances:", len(mismatches))
    for m in mismatches[:5]:
        print("  ", m)
    print("manifest:", out_path)


if __name__ == "__main__":
    main()
