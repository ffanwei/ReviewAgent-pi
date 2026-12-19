"""OCR vs explicit-recall gap by changed-file count (full 108).

Usage:
  PYTHONIOENCODING=utf-8 python .scratch/exp-context-impact/analyze_filecount_gap.py
"""
import glob
import json
import os
import re
from collections import Counter, defaultdict

ROOT = "D:/Project/bench/aacr-bench/evaluation"
SMOKE = ROOT + "/results/iterF91-108/reviewpi/20261201-relax-prompt-smoke50"
REST = ROOT + "/results/iterF91-108/reviewpi/20261201-relax-prompt-rest58"
BASE = ROOT + "/results/iterF91-108/reviewpi/20261201-noextra-think-matched-108"
O91 = ROOT + "/results/iterF91/ocr/ocr-full-rejudge-20261130"
O17 = ROOT + "/results/iterF91-ocr-missing17/ocr/20261130-ocr-missing17/metrics_ocr_20261130_093313_rejudged.json"
DATASET = ROOT + "/data/iterF91-108.jsonl"

ROWS = [json.loads(x) for x in open(DATASET, encoding="utf-8")]
IDS = [r["instance_id"] for r in ROWS]
IDSET = set(IDS)
SMOKE_IDS = set(json.loads(x)["instance_id"] for x in open(ROOT + "/data/iterF91-108-smoke50.jsonl", encoding="utf-8"))
RUN_FOR = {inst: (SMOKE if inst in SMOKE_IDS else REST) for inst in IDS}

BUCKETS = [
    ("1", lambda n: n == 1),
    ("2", lambda n: n == 2),
    ("3", lambda n: n == 3),
    ("4", lambda n: n == 4),
    ("5", lambda n: n == 5),
    ("6-10", lambda n: 6 <= n <= 10),
    ("11-20", lambda n: 11 <= n <= 20),
    ("21+", lambda n: n >= 21),
]


def bucket_of(n):
    for label, pred in BUCKETS:
        if pred(n):
            return label
    return "?"


def file_counts():
    out = {}
    for run in (SMOKE, REST):
        for p in glob.glob(run + "/.reviewpi/diff/*.diff"):
            inst = os.path.basename(p)[:-5]
            text = open(p, encoding="utf-8", errors="replace").read()
            paths = set()
            for line in text.splitlines():
                m = re.match(r"^diff --git a/(.*?) b/(.*)$", line)
                if m and m.group(2) != "/dev/null":
                    paths.add(m.group(2))
            out[inst] = len(paths)
    return out


FILES = file_counts()


def load_rounds(run):
    return [json.load(open(glob.glob(run + "/metrics_claude_*_round_%d.json" % r)[0], encoding="utf-8")) for r in (1, 2, 3)]


def calc(items):
    exp = sum(len(it.get("comments") or []) for it in items)
    gen = sum(len(it.get("generated_comments") or []) for it in items)
    hit = sum(sum(1 for g in (it.get("generated_comments") or []) if g.get("hit_new_gt")) for it in items)
    cov = sum(sum(1 for c in (it.get("comments") or []) if c.get("file_semantic_match")) for it in items)
    p = hit / gen if gen else 0
    r = cov / exp if exp else 0
    b = 2 * p * r / (p + r) if p + r else 0
    return {"expected": exp, "generated": gen, "hits": hit, "covered": cov,
            "P": round(p, 4), "R": round(r, 4), "B": round(b, 4)}


def avg(rows):
    keys = ["expected", "generated", "hits", "covered", "P", "R", "B"]
    return {k: round(sum(x[k] for x in rows) / len(rows), 4) for k in keys}


def main():
    print("file-count distribution:", Counter(FILES.values()).most_common())
    print("bucket counts:", Counter(bucket_of(FILES[i]) for i in IDS).most_common())

    base_rounds = load_rounds(BASE)
    recall_rounds = {run: load_rounds(run) for run in (SMOKE, REST)}
    ocr91 = [json.load(open(glob.glob(O91 + "/metrics_ocr_*_round_%d.json" % r)[0], encoding="utf-8")) for r in (1, 2, 3)]
    ocr17 = json.load(open(O17, encoding="utf-8"))

    per_round = {"default": [], "recall": [], "ocr": []}
    for ri in range(3):
        default_items = [it for it in base_rounds[ri]["eval_res"] if it["instance_id"] in IDSET]
        recall_items = []
        for run in (SMOKE, REST):
            recall_items += [it for it in recall_rounds[run][ri]["eval_res"] if it["instance_id"] in IDSET]
        ocr_items = [it for it in ocr91[ri]["eval_res"] if it["instance_id"] in IDSET] + [
            it for it in ocr17["eval_res"] if it["instance_id"] in IDSET
        ]
        for name, items in (("default", default_items), ("recall", recall_items), ("ocr", ocr_items)):
            grouped = defaultdict(list)
            for it in items:
                grouped[bucket_of(FILES[it["instance_id"]])].append(it)
            per_round[name].append({b: calc(v) for b, v in grouped.items()})

    avg_by = {}
    for name, rounds in per_round.items():
        labels = set().union(*(r.keys() for r in rounds))
        avg_by[name] = {b: avg([r[b] for r in rounds if b in r]) for b in labels}

    print("\n== R / B by changed-file count (full 108, 3-round avg) ==")
    print("%-6s %4s %5s %8s %8s %8s %8s %8s %8s" % (
        "files", "inst", "GT", "def R", "rec R", "OCR R", "rec-OCR", "rec B", "OCR B"))
    totals = {name: {"expected": 0, "covered": 0, "generated": 0, "hits": 0} for name in ("default", "recall", "ocr")}
    for label, _ in BUCKETS:
        insts = [i for i in IDS if bucket_of(FILES[i]) == label]
        if not insts:
            continue
        gt = avg_by["recall"][label]["expected"]
        for name in totals:
            for k in totals[name]:
                totals[name][k] += avg_by[name][label][k]
        print("%-6s %4d %5.0f %8.4f %8.4f %8.4f %+8.4f %8.4f %8.4f" % (
            label, len(insts), gt,
            avg_by["default"][label]["R"], avg_by["recall"][label]["R"], avg_by["ocr"][label]["R"],
            avg_by["ocr"][label]["R"] - avg_by["recall"][label]["R"],
            avg_by["recall"][label]["B"], avg_by["ocr"][label]["B"]))
    def metrics(t):
        p = t["hits"] / t["generated"] if t["generated"] else 0
        r = t["covered"] / t["expected"] if t["expected"] else 0
        b = 2 * p * r / (p + r) if p + r else 0
        return {"P": p, "R": r, "B": b}

    overall = {name: metrics(totals[name]) for name in totals}
    print("%-6s %4d %5.0f %8.4f %8.4f %8.4f %+8.4f %8.4f %8.4f" % (
        "ALL", len(IDS), totals["recall"]["expected"],
        overall["default"]["R"], overall["recall"]["R"], overall["ocr"]["R"],
        overall["ocr"]["R"] - overall["recall"]["R"],
        overall["recall"]["B"], overall["ocr"]["B"]))
    print("ALL P: default %.4f  recall %.4f  OCR %.4f" % (
        overall["default"]["P"], overall["recall"]["P"], overall["ocr"]["P"]))
    print("ALL B: default %.4f  recall %.4f  OCR %.4f" % (
        overall["default"]["B"], overall["recall"]["B"], overall["ocr"]["B"]))

    print("\n== P by changed-file count ==")
    print("%-6s %4s %8s %8s %8s" % ("files", "inst", "def P", "rec P", "OCR P"))
    for label, _ in BUCKETS:
        insts = [i for i in IDS if bucket_of(FILES[i]) == label]
        if not insts:
            continue
        print("%-6s %4d %8.4f %8.4f %8.4f" % (
            label, len(insts), avg_by["default"][label]["P"], avg_by["recall"][label]["P"], avg_by["ocr"][label]["P"]))

    print("\n== covered GT: recall vs OCR ==")
    print("%-6s %8s %8s %8s" % ("files", "recall", "OCR", "OCR-rec"))
    gap_sum = 0
    for label, _ in BUCKETS:
        if label not in avg_by["recall"]:
            continue
        rc = avg_by["recall"][label]["covered"]
        oc = avg_by["ocr"][label]["covered"]
        gap_sum += oc - rc
        print("%-6s %8.2f %8.2f %+8.2f" % (label, rc, oc, oc - rc))
    print("sum gap", round(gap_sum, 2))


if __name__ == "__main__":
    main()
