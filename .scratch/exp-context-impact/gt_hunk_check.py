"""Check whether benchmark GT comments fall inside the real MR diff hunks.

Diff source: evaluation harness generated `git diff --unified=3` per instance.
Definitions:
  - in_hunk_added_lines: entire GT range inside one hunk AND every GT line is a `+` line
  - in_hunk_partial_added: inside one hunk, some GT lines are `+` lines
  - in_hunk_context_only: inside one hunk but none of the GT lines are `+` lines
  - partial_overlap: GT range overlaps a hunk but is not fully inside one
  - outside_hunk: no overlap with any hunk
  - file_not_in_diff: GT path absent from diff
"""
import json
import os
import re
from collections import Counter

EVAL = "bench/aacr-bench-v2/data/aacr_bench_v2_eval_ok.jsonl"
DIFFDIR = ("D:/Project/bench/aacr-bench/evaluation/results/iterF91-108/reviewpi/"
           "20261201-noextra-think-matched-108/.reviewpi/diff")


def unquote(p):
    p = p.strip()
    if p.startswith('"') and p.endswith('"'):
        p = p[1:-1]
    if p.startswith("b/") or p.startswith("a/"):
        p = p[2:]
    return p


def parse_new_side(path):
    files = {}
    txt = open(path, encoding="utf-8", errors="replace").read()
    lines = txt.split("\n")
    cur = None
    hunk = None
    newline = 0
    i = 0
    while i < len(lines):
        line = lines[i]
        i += 1
        if line.startswith("diff --git "):
            cur = {"new": None, "hunks": []}
            hunk = None
            continue
        if cur is None:
            continue
        if hunk is None and line.startswith("+++ "):
            p = line[4:].strip()
            if p != "/dev/null":
                cur["new"] = unquote(p)
                files[cur["new"]] = cur["hunks"]
            continue
        if line.startswith("@@ "):
            m = re.match(r"@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@", line)
            if m:
                ns = int(m.group(3))
                nc = int(m.group(4)) if m.group(4) is not None else 1
                hunk = {"start": ns, "count": nc, "added": set(), "left": nc}
                cur["hunks"].append(hunk)
                newline = ns
            continue
        if hunk is not None:
            if hunk["left"] <= 0:
                hunk = None
                continue
            if line.startswith("+") and not line.startswith("+++"):
                hunk["added"].add(newline)
                newline += 1
                hunk["left"] -= 1
            elif line.startswith("-") and not line.startswith("---"):
                pass
            elif line.startswith(" "):
                newline += 1
                hunk["left"] -= 1
            elif line.startswith("\\"):
                pass
            else:
                hunk = None
    return files


def main():
    gt = {}
    for line in open(EVAL, encoding="utf-8"):
        d = json.loads(line)
        gt[d["instance_id"]] = d["reference_comments"]

    stats = Counter()
    details = []
    parse_fail = []
    for inst, comments in gt.items():
        dp = os.path.join(DIFFDIR, inst + ".diff")
        if not os.path.exists(dp):
            parse_fail.append(inst)
            continue
        files = parse_new_side(dp)
        for c in comments:
            path = c["path"]
            s = c["start_line"]
            e = c.get("end_line") or s
            hunks = files.get(path)
            if hunks is None:
                stats["file_not_in_diff"] += 1
                details.append(("file_not_in_diff", inst, path, s, e))
                continue
            in_hunk = False
            overlap = False
            added_all = True
            added_any = False
            mind = None
            for h in hunks:
                hs = h["start"]
                he = hs + max(h["count"], 1) - 1
                if not (e < hs or s > he):
                    overlap = True
                if s >= hs and e <= he:
                    in_hunk = True
                dist = hs - s if s < hs else s - he
                if dist >= 0:
                    mind = dist if mind is None else min(mind, dist)
                seg = set(range(s, e + 1))
                if seg & h["added"]:
                    added_any = True
                if not seg <= h["added"]:
                    added_all = False
            if in_hunk and added_all:
                stats["in_hunk_added_lines"] += 1
            elif in_hunk and added_any:
                stats["in_hunk_partial_added"] += 1
            elif in_hunk:
                stats["in_hunk_context_only"] += 1
            elif overlap:
                stats["partial_overlap"] += 1
            else:
                stats["outside_hunk"] += 1
            if not (in_hunk or overlap):
                tag = "outside+%d" % mind if mind is not None else "outside"
                details.append((tag, inst, path, s, e))
            elif overlap and not in_hunk:
                details.append(("partial", inst, path, s, e))
            elif in_hunk and not added_all:
                tag = "context_only" if not added_any else "partial_added"
                details.append((tag, inst, path, s, e))

    total = sum(stats.values())
    print("parse fail (no diff):", parse_fail)
    print("TOTAL GT", total, "across", len(gt), "instances")
    for k, v in stats.most_common():
        print("  %-24s %4d  (%.1f%%)" % (k, v, v / total * 100))
    print("\nDetails (not fully on added lines inside a hunk):")
    for d in details:
        print(" ", d)


if __name__ == "__main__":
    main()
