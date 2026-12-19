"""Extract OCR-only covered GT that matched-108 missed, with language / bucket / note.

Data sources (external benchmark repo):
- matched-108: evaluation/results/iterF91-108/reviewpi/20261201-noextra-think-matched-108
- OCR 91 rejudge: evaluation/results/iterF91/ocr/ocr-full-rejudge-20261130
- OCR missing 17: evaluation/results/iterF91-ocr-missing17/ocr/20261130-ocr-missing17
- raw benchmark: benchmark/AACR-Bench/v2/positive_samples.json
"""
import glob
import json
import os
import re
from collections import Counter, defaultdict

ROOT = "D:/Project/bench/aacr-bench/evaluation"
RES = ROOT + "/results"
MP = RES + "/iterF91-108/reviewpi/20261201-noextra-think-matched-108"
OP = RES + "/iterF91/ocr/ocr-full-rejudge-20261130"
P17 = RES + "/iterF91-ocr-missing17/ocr/20261130-ocr-missing17/metrics_ocr_20261130_093313_rejudged.json"
RAW = ROOT + "/benchmark/AACR-Bench/v2/positive_samples.json"
EVAL_OK = "D:/Project/ReviewAgent-pi/bench/aacr-bench-v2/data/aacr_bench_v2_eval_ok.jsonl"
OUT = "D:/Project/ReviewAgent-pi/.scratch/exp-context-impact/ocr_prompt_gap.json"

M_ROUNDS = [
    json.load(open(glob.glob(MP + "/metrics_claude_*_round_%d.json" % r)[0], encoding="utf-8"))
    for r in (1, 2, 3)
]
M = {it["instance_id"]: it for it in M_ROUNDS[0]["eval_res"]}
MFLAGS = {}
for inst in M:
    MFLAGS[inst] = [
        [bool(c.get("file_semantic_match")) for c in
         next(x for x in R["eval_res"] if x["instance_id"] == inst)["comments"]]
        for R in M_ROUNDS
    ]

O91 = {}
for r in (1, 2, 3):
    d = json.load(open(glob.glob(OP + "/metrics_ocr_*_round_%d.json" % r)[0], encoding="utf-8"))
    for it in d["eval_res"]:
        O91.setdefault(it["instance_id"], []).append(it)
O17 = {it["instance_id"]: it for it in json.load(open(P17, encoding="utf-8"))["eval_res"]}

OFLAGS = {}
for inst in M:
    if inst in O91:
        OFLAGS[inst] = [[bool(c.get("file_semantic_match")) for c in it["comments"]] for it in O91[inst]]
    else:
        OFLAGS[inst] = [[bool(c.get("file_semantic_match")) for c in O17[inst]["comments"]]]


def covered(flags, inst, i, mode="any"):
    fs = flags[inst]
    if mode == "any":
        return any(r[i] for r in fs)
    return sum(r[i] for r in fs) * 2 >= len(fs)


AROOT = MP + "/.reviewpi/tasks"


def load_audit(inst):
    fs = glob.glob(AROOT + "/" + inst + "/audit/*.json")
    return None if not fs else json.load(open(sorted(fs)[-1], encoding="utf-8"))


AUDITS = {inst: load_audit(inst) for inst in M}

# instance -> raw benchmark context labels
RAW_BY_COMMIT = {(x["source_commit"], x["target_commit"]): x for x in json.load(open(RAW, encoding="utf-8"))}
EVAL_ROWS = {}
for line in open(EVAL_OK, encoding="utf-8"):
    d = json.loads(line)
    EVAL_ROWS[d["instance_id"]] = d


def context_of(inst, comment):
    row = EVAL_ROWS.get(inst)
    if row is None:
        return "?"
    raw = RAW_BY_COMMIT.get((row["base_commit"], row["head_commit"]))
    if raw is None:
        return "?"
    for rc in raw["comments"]:
        if (rc.get("path") == comment.get("path")
                and rc.get("from_line") == (comment.get("from_line") or comment.get("start_line"))
                and (rc.get("to_line") or rc.get("from_line")) == (comment.get("to_line") or comment.get("from_line"))):
            return rc.get("context", "?")
    return "?"


OCR_EXT = {
    ".java": "java", ".go": "go",
    ".ts": "typescript", ".tsx": "typescript", ".js": "typescript",
    ".jsx": "typescript", ".mjs": "typescript", ".cjs": "typescript",
    ".py": "python", ".pyi": "python", ".ipynb": "python",
    ".c": "c", ".h": "cpp", ".cc": "cpp", ".cpp": "cpp",
    ".cxx": "cpp", ".hpp": "cpp", ".hxx": "cpp", ".hh": "cpp",
    ".rs": "rust", ".cs": "csharp", ".php": "php", ".phtml": "php",
    ".kt": "kotlin", ".kts": "kotlin", ".swift": "swift", ".scala": "scala",
    ".rb": "ruby", ".dart": "dart", ".lua": "lua", ".vue": "vue",
    ".svelte": "svelte", ".sh": "shell", ".bash": "shell", ".sql": "sql",
    ".m": "objc_matlab", ".mm": "objc", ".ets": "arkts", ".astro": "astro",
    ".fs": "fsharp", ".fsi": "fsharp", ".fsx": "fsharp",
    ".jl": "julia", ".R": "r", ".r": "r", ".tf": "terraform", ".bicep": "bicep",
    ".nix": "nix", ".hs": "haskell", ".nim": "nim", ".nu": "nushell",
    ".elm": "elm", ".zig": "zig", ".thrift": "thrift", ".sol": "solidity",
    ".vy": "vyper", ".rego": "rego", ".ps1": "powershell",
    ".clj": "clojure", ".cljs": "clojure", ".cljc": "clojure", ".edn": "clojure",
    ".md": "markdown", ".yml": "yaml", ".yaml": "yaml", ".json": "json",
    ".toml": "toml", ".lock": "lock", ".xml": "xml", ".proto": "protobuf",
}


def lang_of(path):
    base = os.path.basename(path)
    if base == "Cargo.lock":
        return "lock"
    ext = os.path.splitext(base)[1]
    return OCR_EXT.get(ext, OCR_EXT.get(ext.lower(), "other"))


TARGET = []
for inst in M:
    n = len(M[inst]["comments"])
    for i in range(n):
        if covered(OFLAGS, inst, i, "majority") and not covered(MFLAGS, inst, i, "any"):
            g = M[inst]["comments"][i]
            path = g.get("path", "")
            TARGET.append({
                "instance_id": inst,
                "index": i,
                "path": path,
                "from_line": g.get("from_line"),
                "to_line": g.get("to_line"),
                "note": g.get("note", ""),
                "context": context_of(inst, g),
                "language": lang_of(path),
                "bucket": None,
            })

# Recompute the same buckets as analyze_recall_miss.py
for rec in TARGET:
    inst = rec["instance_id"]
    a = AUDITS[inst]
    path = rec["path"]
    line = rec["from_line"] or 0
    line2 = rec["to_line"] or line
    files = {f["file"]: f for f in a.get("coverage", {}).get("files", [])}
    if path not in files:
        rec["bucket"] = "not_in_diff"
        continue
    hunks = files[path]["hunks"]
    hit = None
    for h in hunks:
        s = h["new"]["start"]
        e = s + max(h["new"]["count"], 1) - 1
        if not (line2 < s or line > e):
            hit = h
            break
    if hit is None:
        def dist(h):
            s = h["new"]["start"]
            e = s + max(h["new"]["count"], 1) - 1
            return (s - line) if line < s else (line - e) if line > e else 0
        hit = min(hunks, key=dist)
    st = hit.get("status")
    if st == "not-reached":
        # reads
        reads = []
        for t in a.get("toolCallLog", []):
            if t.get("name") != "review.get_file":
                continue
            try:
                args = json.loads(t.get("argumentsJson") or "{}")
            except Exception:
                continue
            p = args.get("path") or ""
            rs = t.get("resultSummary") or ""
            m = re.search(r"Lines (\d+)-(\d+) of (\d+)", rs)
            rng = (int(m.group(1)), int(m.group(2))) if m else None
            reads.append((p, rng))
        file_read = any(p == path for p, _ in reads)
        hs = hit["new"]["start"]
        he = hs + max(hit["new"]["count"], 1) - 1
        hunk_read = any(p == path and rng and not (rng[1] < hs or rng[0] > he) for p, rng in reads)
        rec["bucket"] = ("not_reached_hunk_read" if hunk_read else
                         "not_reached_file_read" if file_read else "not_reached_file_unread")
    elif st == "no-issue":
        rec["bucket"] = "no_issue"
    elif st != "candidate":
        rec["bucket"] = "other_status_" + str(st)
    else:
        gen = M[inst].get("generated_comments", [])
        same_file = [c for c in gen if c.get("path") == path]
        hs = hit["new"]["start"]
        he = hs + max(hit["new"]["count"], 1) - 1
        same_hunk = [c for c in same_file if not (c.get("to_line", 0) < hs or c.get("from_line", 0) > he)]
        if same_hunk:
            rec["bucket"] = "cand_same_hunk_other"
        elif same_file:
            rec["bucket"] = "cand_same_file_other_hunk"
        else:
            rec["bucket"] = "cand_no_generated"

json.dump(TARGET, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
print("targets:", len(TARGET))
print("languages:", Counter(r["language"] for r in TARGET).most_common())
print("context:", Counter(r["context"] for r in TARGET).most_common())
print("buckets:", Counter(r["bucket"] for r in TARGET).most_common())
print("wrote", OUT)
