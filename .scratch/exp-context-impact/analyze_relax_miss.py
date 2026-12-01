"""Why relaxed prompt still misses OCR-covered GT (108).

Usage:
  PYTHONIOENCODING=utf-8 python .scratch/exp-context-impact/analyze_relax_miss.py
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

rows = [json.loads(x) for x in open(DATASET, encoding="utf-8")]
ids = [r["instance_id"] for r in rows]
idset = set(ids)
smoke_ids = set(json.loads(x)["instance_id"] for x in open(ROOT + "/data/iterF91-108-smoke50.jsonl", encoding="utf-8"))
run_for = {inst: (SMOKE if inst in smoke_ids else REST) for inst in ids}


def rounds(run):
    return [json.load(open(glob.glob(run + "/metrics_claude_*_round_%d.json" % r)[0], encoding="utf-8")) for r in (1, 2, 3)]


def flags_any(runs):
    out = {}
    for run in runs:
        for R in rounds(run):
            for it in R["eval_res"]:
                inst = it["instance_id"]
                if inst not in idset:
                    continue
                out.setdefault(inst, [False] * len(it.get("comments") or []))
                for i, c in enumerate(it.get("comments") or []):
                    out[inst][i] = out[inst][i] or bool(c.get("file_semantic_match"))
    return out


OCR_ANY = {}
OCR_MAJ = {}
for k in (1, 2, 3):
    R = json.load(open(glob.glob(O91 + "/metrics_ocr_*_round_%d.json" % k)[0], encoding="utf-8"))
    for it in R["eval_res"]:
        inst = it["instance_id"]
        if inst not in idset:
            continue
        OCR_ANY.setdefault(inst, []).append([bool(c.get("file_semantic_match")) for c in it.get("comments") or []])
        OCR_MAJ.setdefault(inst, []).append([bool(c.get("file_semantic_match")) for c in it.get("comments") or []])
for it in json.load(open(O17, encoding="utf-8"))["eval_res"]:
    inst = it["instance_id"]
    if inst not in idset:
        continue
    OCR_ANY.setdefault(inst, []).append([bool(c.get("file_semantic_match")) for c in it.get("comments") or []])
    OCR_MAJ.setdefault(inst, []).append([bool(c.get("file_semantic_match")) for c in it.get("comments") or []])


def merge_flags(raw, mode):
    if mode == "any":
        return {inst: [any(v[i] for v in vals) for i in range(len(vals[0]))] for inst, vals in raw.items()}
    return {inst: [sum(v[i] for v in vals) * 2 >= len(vals) for i in range(len(vals[0]))] for inst, vals in raw.items()}


REL = flags_any([SMOKE, REST])
BM = flags_any([BASE])


def audit_for(inst):
    fs = sorted(glob.glob(os.path.join(run_for[inst], ".reviewpi/tasks", inst, "audit/*.json")))
    return json.load(open(fs[-1], encoding="utf-8")) if fs else None


AUDITS = {inst: audit_for(inst) for inst in ids}


def read_map(a):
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
    return reads


READS = {inst: read_map(a) for inst, a in AUDITS.items() if a}


def note_types(note, path):
    note = (note or "").lower()
    pth = (path or "").lower()
    typ = []
    if re.search(r"typo|spelling|format|formatting|naming|whitespace|indent|docstring|readability", note):
        typ.append("style/doc")
    if re.search(r"pre-existing|preexisting|existing code|already existed|old code|before this (pr|change)", note):
        typ.append("pre-existing")
    if re.search(r"\btest|unit test|coverage\b", note) or "/test" in pth or "spec" in pth:
        typ.append("test")
    if re.search(r"security|injection|xss|csrf|auth|sanitiz|escape", note):
        typ.append("security")
    if re.search(r"performance|slow|latency|quadratic|memory", note):
        typ.append("perf")
    if re.search(r"null|none|nil|undefined", note):
        typ.append("null")
    if re.search(r"exception|error|panic|throw|crash", note):
        typ.append("error")
    if re.search(r"race|concurren|thread|deadlock|atomic", note):
        typ.append("concurrency")
    if re.search(r"leak|close|dispose|resource|cleanup", note):
        typ.append("resource")
    if re.search(r"\bapi\b|backward|compat|contract|signature|interface", note):
        typ.append("contract")
    if re.search(r"refactor|simplif|maintainab|readab|duplicate|complex", note):
        typ.append("maintainability")
    return typ or ["other"]


def bucket_for(inst, i, g):
    path = g["path"]
    line = g.get("from_line") or 0
    line2 = g.get("to_line") or line
    a = AUDITS[inst]
    files = {f["file"]: f for f in a.get("coverage", {}).get("files", [])}
    if path not in files:
        return "not_in_diff", None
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
        rds = READS.get(inst, [])
        file_read = any(p == path for p, _ in rds)
        hs = hit["new"]["start"]
        he = hs + max(hit["new"]["count"], 1) - 1
        hunk_read = any(p == path and rng and not (rng[1] < hs or rng[0] > he) for p, rng in rds)
        if hunk_read:
            return "not_reached_hunk_read", hit
        return ("not_reached_file_read" if file_read else "not_reached_file_unread"), hit
    if st == "no-issue":
        return "no_issue", hit
    if st == "candidate":
        gen = next(x for x in rounds(run_for[inst])[0]["eval_res"] if x["instance_id"] == inst)["generated_comments"]
        same_file = [c for c in gen if c.get("path") == path]
        hs = hit["new"]["start"]
        he = hs + max(hit["new"]["count"], 1) - 1
        same_hunk = [c for c in same_file if not (c.get("to_line", 0) < hs or c.get("from_line", 0) > he)]
        if same_hunk:
            return "cand_same_hunk_other", hit
        if same_file:
            return "cand_same_file_other_hunk", hit
        return "cand_no_generated", hit
    return "other_status_" + str(st), hit


def run_mode(mode):
    ocr = merge_flags(OCR_ANY, mode)
    print("\n=== OCR mode:", mode, "===")
    for label, ours in (("matched", BM), ("relaxed", REL)):
        cnt = Counter()
        types = Counter()
        bucket_types = defaultdict(Counter)
        prompt_forbidden = Counter()
        for inst in ids:
            for i, g in enumerate(next(x for x in rounds(run_for[inst])[0]["eval_res"] if x["instance_id"] == inst)["comments"]):
                if not ocr[inst][i] or ours[inst][i]:
                    continue
                b, _ = bucket_for(inst, i, g)
                cnt[b] += 1
                ts = note_types(g.get("note"), g.get("path"))
                types.update(ts)
                bucket_types[b].update(ts)
                if "style/doc" in ts or "test" in ts:
                    prompt_forbidden[b] += 1
        print(label, "OCR-covered & ours-missed:", sum(cnt.values()))
        for k, v in cnt.most_common():
            print("  %-28s %d" % (k, v))
        print("  bucket x type:")
        for k in cnt:
            print("    %-26s %s" % (k, bucket_types[k].most_common()))
        print("  types:", types.most_common())
        print("  prompt-forbidden by bucket:", prompt_forbidden.most_common())


run_mode("any")
run_mode("majority")
