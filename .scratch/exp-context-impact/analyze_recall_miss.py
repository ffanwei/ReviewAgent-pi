"""OCR-covered vs matched-108 missed GT: cause attribution.

Data sources (local benchmark repo, not the product repo):
- matched-108 run: evaluation/results/iterF91-108/reviewpi/20261201-noextra-think-matched-108
- OCR 91 rejudge: evaluation/results/iterF91/ocr/ocr-full-rejudge-20261130
- OCR missing 17: evaluation/results/iterF91-ocr-missing17/ocr/20261130-ocr-missing17
"""
import glob
import json
import re
from collections import Counter, defaultdict

ROOT = "D:/Project/bench/aacr-bench/evaluation/results"
MP = ROOT + "/iterF91-108/reviewpi/20261201-noextra-think-matched-108"
OP = ROOT + "/iterF91/ocr/ocr-full-rejudge-20261130"
P17 = ROOT + "/iterF91-ocr-missing17/ocr/20261130-ocr-missing17/metrics_ocr_20261130_093313_rejudged.json"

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
O17 = {it["instance_id"]: it for it in
       json.load(open(P17, encoding="utf-8"))["eval_res"]}

OFLAGS = {}
for inst in M:
    if inst in O91:
        OFLAGS[inst] = [
            [bool(c.get("file_semantic_match")) for c in it["comments"]]
            for it in O91[inst]
        ]
    else:
        OFLAGS[inst] = [
            [bool(c.get("file_semantic_match")) for c in O17[inst]["comments"]]
        ]


def covered(flags, inst, i, mode="any"):
    fs = flags[inst]
    if mode == "any":
        return any(r[i] for r in fs)
    return sum(r[i] for r in fs) * 2 >= len(fs)


AROOT = MP + "/.reviewpi/tasks"


def load_audit(inst):
    fs = glob.glob(AROOT + "/" + inst + "/audit/*.json")
    if not fs:
        return None
    return json.load(open(sorted(fs)[-1], encoding="utf-8"))


AUDITS = {inst: load_audit(inst) for inst in M}
print("audits missing", sum(v is None for v in AUDITS.values()))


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
    pth = path.lower()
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


for ocr_mode in ("majority", "any"):
    target = []
    for inst in M:
        n = len(M[inst]["comments"])
        for i in range(n):
            if covered(OFLAGS, inst, i, ocr_mode) and not covered(MFLAGS, inst, i, "any"):
                target.append((inst, i))
    print("\nOCR(%s) covered & matched-108 missed: %d" % (ocr_mode, len(target)))
    if ocr_mode != "majority":
        continue

    cnt = Counter()
    ex = defaultdict(list)
    types = Counter()
    bucket_of = {}
    bucket_types = defaultdict(Counter)
    prompt_forbidden = Counter()
    for inst, i in target:
        g = M[inst]["comments"][i]
        path = g["path"]
        a = AUDITS[inst]
        line = g.get("from_line") or 0
        line2 = g.get("to_line") or line
        ntypes = note_types(g.get("note"), path)
        for t in ntypes:
            types[t] += 1
        files = {f["file"]: f for f in a.get("coverage", {}).get("files", [])}
        if path not in files:
            bucket = "not_in_diff"
            cnt[bucket] += 1
            ex[bucket].append((inst, path, (g.get("note") or "")[:100]))
        else:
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
            rds = READS.get(inst, [])
            file_read = any(p == path for p, _ in rds)
            hs = hit["new"]["start"]
            he = hs + max(hit["new"]["count"], 1) - 1
            hunk_read = any(
                p == path and rng and not (rng[1] < hs or rng[0] > he)
                for p, rng in rds
            )
            if st == "not-reached":
                bucket = "not_reached_hunk_read" if hunk_read else (
                    "not_reached_file_read" if file_read else "not_reached_file_unread")
                cnt[bucket] += 1
                ex[bucket].append((inst, path, (g.get("note") or "")[:90]))
            elif st == "no-issue":
                bucket = "no_issue"
                cnt[bucket] += 1
                ex[bucket].append((inst, path, (g.get("note") or "")[:90],
                                   hit.get("reason", "")[:80]))
            elif st != "candidate":
                bucket = "other_status_" + str(st)
                cnt[bucket] += 1
            else:
                gen = M[inst]["generated_comments"]
                same_file = [c for c in gen if c.get("path") == path]
                same_hunk = [
                    c for c in same_file
                    if not (c.get("to_line", 0) < hs or c.get("from_line", 0) > he)
                ]
                if same_hunk:
                    bucket = "cand_same_hunk_other"
                    cnt[bucket] += 1
                    ex[bucket].append((
                        inst, path, (g.get("note") or "")[:90],
                        [(c.get("note", "")[:60], c.get("judge_reason", "")[:110])
                         for c in same_hunk[:2]],
                    ))
                elif same_file:
                    bucket = "cand_same_file_other_hunk"
                    cnt[bucket] += 1
                    ex[bucket].append((
                        inst, path, (g.get("note") or "")[:90],
                        [c.get("note", "")[:60] for c in same_file[:2]],
                    ))
                else:
                    bucket = "cand_no_generated"
                    cnt[bucket] += 1
                    ex[bucket].append((inst, path, (g.get("note") or "")[:90],
                                       hit.get("findingIds")))
        bucket_of[(inst, i)] = bucket
        bucket_types[bucket].update(ntypes)
        if "style/doc" in ntypes or "test" in ntypes:
            prompt_forbidden[bucket] += 1

    print("\nCAUSE BREAKDOWN")
    for k, v in cnt.most_common():
        print("  %s: %d" % (k, v))
    print("\nGT TYPE (multi-label):", types.most_common())
    print("\nPROMPT-FORBIDDEN (style/doc or test) per bucket:")
    for k, v in sorted(prompt_forbidden.items(), key=lambda x: -x[1]):
        print("  %s: %d / %d" % (k, v, cnt[k]))
    print("\nBUCKET x GT TYPE")
    labels = [t for t, _ in types.most_common()]
    print("  %-28s %s" % ("bucket", " ".join("%-13s" % t for t in labels)))
    for b in cnt:
        print("  %-28s %s" % (b, " ".join("%-13d" % bucket_types[b][t] for t in labels)))

    dropped = Counter()
    inst_with_drop = Counter()
    for inst, a in AUDITS.items():
        if not a:
            continue
        gr = (a.get("genericReview") or {}).get("dropped", 0)
        sev = (a.get("severityFilter") or {}).get("droppedTips", 0)
        tips = (a.get("tipsFilter") or {}).get("droppedTips", 0)
        ev = (a.get("evidenceGrounding") or {}).get("dropped", 0)
        rej = len(a.get("rejections") or [])
        for name, v in (("genericReview", gr), ("severityFilter", sev),
                        ("tipsFilter", tips), ("evidenceGrounding", ev),
                        ("rejections", rej)):
            dropped[name] += v
            if v:
                inst_with_drop[name] += 1
    print("\nOUTPUT-LAYER FILTER DROPS across 108 (judged source = reviews_all.json):")
    for k in dropped:
        print("  %s: %d findings, in %d instances" % (k, dropped[k], inst_with_drop[k]))
    for k in cnt:
        if cnt[k]:
            print("\n-- examples %s --" % k)
            for row in ex[k][:4]:
                print(" ", row)
