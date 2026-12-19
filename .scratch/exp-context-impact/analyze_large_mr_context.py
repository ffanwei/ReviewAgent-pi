"""C-14 context/budget vs OCR by changed-file count.

Compares, per file-count bucket:
- our audit: coverage not-reached causes, boundary reason, rounds, tool calls, tokens;
- OCR session: groups, files reviewed, tool calls, file reads/searches, tokens.

Usage: PYTHONIOENCODING=utf-8 python analyze_large_mr_context.py
"""
import glob
import json
import os
import re
import sys
from collections import Counter, defaultdict

sys.stdout.reconfigure(encoding="utf-8")

ROOT = "D:/Project/bench/aacr-bench/evaluation/results"
BASE = ROOT + "/iterF91-108/reviewpi/20261201-noextra-think-matched-108"
O91 = ROOT + "/iterF91/ocr/ocr-full-rejudge-20261130"
O17 = ROOT + "/iterF91-ocr-missing17/ocr/20261130-ocr-missing17/metrics_ocr_20261130_093313_rejudged.json"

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


def count_files(diff_path):
    if not os.path.exists(diff_path):
        return None
    text = open(diff_path, encoding="utf-8", errors="replace").read()
    paths = set()
    for line in text.splitlines():
        m = re.match(r"^diff --git a/(.*?) b/(.*)$", line)
        if m and m.group(2) != "/dev/null":
            paths.add(m.group(2))
    return len(paths)


# instance -> file count from the base run's diff
FILES = {}
for p in glob.glob(BASE + "/.reviewpi/diff/*.diff"):
    inst = os.path.basename(p)[:-5]
    n = count_files(p)
    if n is not None:
        FILES[inst] = n

# OCR review sessions
OCR = {}
for p in glob.glob(O91 + "/*.json"):
    inst = os.path.basename(p)[:-5]
    try:
        d = json.load(open(p, encoding="utf-8"))
    except Exception:
        continue
    r = d.get("review") or {}
    if not r:
        continue
    groups = r.get("groups") or []
    tcs = r.get("tool_calls") or {}
    by_tool = tcs.get("by_tool") or {}
    OCR[inst] = {
        "files_reviewed": (r.get("summary") or {}).get("files_reviewed"),
        "comments": len(r.get("comments") or []),
        "groups": len(groups),
        "max_group_files": max((len(g.get("files") or []) for g in groups), default=0),
        "avg_group_files": (sum(len(g.get("files") or []) for g in groups) / len(groups)) if groups else 0,
        "tool_calls": tcs.get("total"),
        "file_read": by_tool.get("file_read"),
        "code_search": by_tool.get("code_search"),
        "input_tokens": (r.get("summary") or {}).get("input_tokens"),
        "total_tokens": (r.get("summary") or {}).get("total_tokens"),
    }

# our audits
OUR = {}
for ap in glob.glob(BASE + "/.reviewpi/tasks/*/audit/*.json"):
    inst = os.path.basename(os.path.dirname(os.path.dirname(ap)))
    a = json.load(open(ap, encoding="utf-8"))
    cov = a.get("coverage") or {}
    counts = cov.get("counts") or {}
    by_cause = counts.get("byCause") or {}
    usage = a.get("usage") or {}
    OUR[inst] = {
        "hunks": counts.get("hunks"),
        "candidate": counts.get("candidate"),
        "no_issue": counts.get("noIssue"),
        "not_reached": counts.get("notReached"),
        "budget": by_cause.get("budget"),
        "no_signal": by_cause.get("no-signal"),
        "truncated_cause": by_cause.get("truncated"),
        "rounds": a.get("rounds"),
        "tool_calls": a.get("toolCalls"),
        "input_tokens": usage.get("inputTokens"),
        "cache_read": usage.get("cacheReadTokens"),
        "output_tokens": usage.get("outputTokens"),
        "boundary": (a.get("mrBoundary") or {}).get("reason"),
    }

labels = [b[0] for b in BUCKETS]
stats = {b: {"n": 0, "our": defaultdict(float), "ocr": defaultdict(float),
             "ocr_n": 0, "boundary": Counter(), "causes": Counter()} for b in labels}

for inst, n in FILES.items():
    b = bucket_of(n)
    s = stats[b]
    s["n"] += 1
    o = OUR.get(inst)
    if o:
        for k in ("hunks", "candidate", "no_issue", "not_reached", "budget", "no_signal",
                  "truncated_cause", "rounds", "tool_calls", "input_tokens", "cache_read",
                  "output_tokens"):
            v = o.get(k)
            if isinstance(v, (int, float)):
                s["our"][k] += v
        s["boundary"][str(o.get("boundary"))] += 1
        for k in ("budget", "no_signal", "truncated_cause"):
            if o.get(k):
                s["causes"][k] += o[k]
        s["our"]["hunk_inst"] += 1 if o.get("hunks") else 0
    r = OCR.get(inst)
    if r:
        s["ocr_n"] += 1
        for k in ("files_reviewed", "comments", "groups", "max_group_files", "avg_group_files",
                  "tool_calls", "file_read", "code_search", "input_tokens", "total_tokens"):
            v = r.get(k)
            if isinstance(v, (int, float)):
                s["ocr"][k] += v

print("%-6s %3s %3s %5s %7s %7s %7s %7s %7s | %7s %7s %7s %7s %7s" % (
    "files", "n", "ocr", "hunks", "NR%", "budget%", "noSig%", "rounds", "tool", "O_tool",
    "O_read", "O_search", "groups", "files/grp"))
for b in labels:
    s = stats[b]
    if not s["n"]:
        continue
    n = s["n"]
    hunks = s["our"]["hunks"] or 0
    nr = s["our"]["not_reached"] or 0
    budget = s["our"]["budget"] or 0
    nosig = s["our"]["no_signal"] or 0
    oto = s["ocr"]["tool_calls"] or 0
    oread = s["ocr"]["file_read"] or 0
    osearch = s["ocr"]["code_search"] or 0
    og = s["ocr"]["groups"] or 0
    ofr = s["ocr"]["files_reviewed"] or 0
    print("%-6s %3d %3d %5.0f %7.1f %7.1f %7.1f %7.1f %7.1f | %7.1f %7.1f %7.1f %7.1f %7.1f" % (
        b, n, s["ocr_n"], hunks / n if n else 0,
        100 * nr / hunks if hunks else 0,
        100 * budget / hunks if hunks else 0,
        100 * nosig / hunks if hunks else 0,
        s["our"]["rounds"] / n if n else 0,
        s["our"]["tool_calls"] / n if n else 0,
        oto / s["ocr_n"] if s["ocr_n"] else 0,
        oread / s["ocr_n"] if s["ocr_n"] else 0,
        osearch / s["ocr_n"] if s["ocr_n"] else 0,
        og / s["ocr_n"] if s["ocr_n"] else 0,
        ofr / s["ocr_n"] if s["ocr_n"] else 0,
    ))

print("\nBoundary reasons by bucket:")
for b in labels:
    s = stats[b]
    if s["n"]:
        print(" ", b, dict(s["boundary"]))

print("\nNot-reached cause totals by bucket:")
for b in labels:
    s = stats[b]
    if s["n"]:
        print(" ", b, dict(s["causes"]))

print("\nToken / session size by bucket (our avg vs OCR avg per instance):")
print("%-6s %10s %10s %10s %10s %10s %10s" % (
    "files", "our_in", "our_cache", "our_out", "ocr_in", "ocr_total", "ocr_files"))
for b in labels:
    s = stats[b]
    if not s["n"]:
        continue
    n = s["n"]
    on = s["ocr_n"] or 1
    print("%-6s %10.0f %10.0f %10.0f %10.0f %10.0f %10.1f" % (
        b,
        (s["our"]["input_tokens"] or 0) / n,
        (s["our"]["cache_read"] or 0) / n,
        (s["our"]["output_tokens"] or 0) / n,
        (s["ocr"]["input_tokens"] or 0) / on,
        (s["ocr"]["total_tokens"] or 0) / on,
        (s["ocr"]["files_reviewed"] or 0) / on,
    ))
