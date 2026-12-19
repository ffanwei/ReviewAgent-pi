"""Compare recall vs recall+OCR-full-language-rules on smoke50 (3 judge rounds).

Usage:
  PYTHONIOENCODING=utf-8 python .scratch/exp-context-impact/analyze_ocr_lang_smoke50.py
"""
import glob
import json
import os
import re
from collections import Counter

ROOT = "D:/Project/bench/aacr-bench/evaluation"
BASE = ROOT + "/results/iterF91-108/reviewpi/20261201-noextra-think-matched-108"
RECALL = ROOT + "/results/iterF91-108/reviewpi/20261201-relax-prompt-smoke50"
OCR_LANG = ROOT + "/results/iterF91-108/reviewpi/20261201-recall-ocr-lang-smoke50"
DATASET = ROOT + "/data/iterF91-108-smoke50.jsonl"
IDS = {json.loads(x)["instance_id"] for x in open(DATASET, encoding="utf-8")}
CAT_EN = {
    "可靠性": "reliability",
    "可维护": "maintainability",
    "可测试性": "testability",
    "可读性": "readability",
    "性能": "performance",
    "可移植": "portability",
    "安全": "security",
}


def rounds(run):
    return [
        json.load(open(glob.glob(run + "/metrics_claude_*_round_%d.json" % r)[0], encoding="utf-8"))
        for r in (1, 2, 3)
    ]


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
    return {k: round(sum(x[k] for x in rows) / len(rows), 4)
            for k in ("P", "R", "B", "generated", "covered", "hits")}


def norm(s):
    return " ".join((s or "").split())


def finding_note(f):
    return (f.get("title") or "").strip() + "\n" + (f.get("description") or "").strip()


def reviews_all(run, inst):
    p = os.path.join(run, ".reviewpi/tasks", inst, "runs/reviews_all.json")
    return json.load(open(p, encoding="utf-8")).get("findings", []) if os.path.exists(p) else []


def tips_ids(run, inst):
    p = os.path.join(run, ".reviewpi/tasks", inst, "runs/reviews_tips_zh.json")
    if not os.path.exists(p):
        return set()
    doc = json.load(open(p, encoding="utf-8"))
    out = set()
    for group in doc:
        for tip in group.get("reviewTips", []):
            if tip.get("id"):
                out.add(tip["id"])
    return out


def tips_projection(run, R):
    gen = hit = cov = exp = dropped = 0
    for it in R["eval_res"]:
        inst = it["instance_id"]
        if inst not in IDS:
            continue
        exp += len(it.get("comments") or [])
        keep = tips_ids(run, inst)
        by = {}
        for f in reviews_all(run, inst):
            by[(f.get("file"), f.get("line"), norm(finding_note(f)))] = f.get("id")
        kept = []
        for gc in it.get("generated_comments") or []:
            fid = by.get((gc.get("path"), gc.get("from_line"), norm(gc.get("note"))))
            if fid in keep:
                kept.append(gc)
            elif fid is not None:
                dropped += 1
        covered = set()
        for gc in kept:
            idx = set(gc.get("matched_gt_indices") or [])
            if idx - covered:
                hit += 1
            covered |= idx
        gen += len(kept)
        cov += len(covered)
    p = hit / gen if gen else 0
    r = cov / exp if exp else 0
    return {"generated": gen, "covered": cov, "P": round(p, 4), "R": round(r, 4),
            "B": round(2 * p * r / (p + r), 4) if p + r else 0, "dropped": dropped}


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


def file_ext(path):
    base = (path or "").replace("\\", "/").split("/")[-1]
    if "." not in base:
        return base or "?"
    return "." + base.rsplit(".", 1)[-1].lower()


def gt_flags(run):
    out = {}
    for R in rounds(run):
        for it in R["eval_res"]:
            inst = it["instance_id"]
            if inst not in IDS:
                continue
            out.setdefault(inst, [False] * len(it.get("comments") or []))
            for i, c in enumerate(it.get("comments") or []):
                out[inst][i] |= bool(c.get("file_semantic_match"))
    return out


def main():
    runs = [("default", BASE), ("recall", RECALL), ("ocr-lang", OCR_LANG)]
    print("== reviews_all (smoke50, 3 rounds) ==")
    avgs = {}
    for name, run in runs:
        rows = [calc([it for it in R["eval_res"] if it["instance_id"] in IDS]) for R in rounds(run)]
        avgs[name] = avg(rows)
        print(name, rows, avgs[name])

    print("\n== tips projection ==")
    for name, run in runs:
        rows = [tips_projection(run, R) for R in rounds(run)]
        print(name, {k: round(sum(x[k] for x in rows) / 3, 4)
                     for k in ("P", "R", "B", "generated", "covered", "dropped")})

    print("\n== findings ==")
    for name, run in runs:
        cats = Counter()
        sev = Counter()
        n = style = p3 = 0
        for inst in IDS:
            for f in reviews_all(run, inst):
                n += 1
                cats[CAT_EN.get(f.get("category"), f.get("category"))] += 1
                sev[f.get("severity")] += 1
                if f.get("category") in ("可维护", "可读性", "可测试性"):
                    style += 1
                if f.get("severity") == "P3":
                    p3 += 1
        print(name, "n", n, "style", style, "P3", p3, "cats", cats.most_common(), "sev", sev.most_common())

    print("\n== prompt audit ==")
    for name, run in runs:
        dig = Counter()
        prompt = Counter()
        rules = Counter()
        for inst in IDS:
            fs = sorted(glob.glob(os.path.join(run, ".reviewpi/tasks", inst, "audit/*.json")))
            if not fs:
                continue
            a = json.load(open(fs[-1], encoding="utf-8"))
            dig[(a.get("config") or {}).get("digest")] += 1
            try:
                s = "\n".join(
                    (m.get("content") or "")
                    for r in a.get("requests", [])
                    for m in (r.get("messages") or [])
                )
                if "完整检视清单" in s:
                    prompt["ocr"] += 1
                elif "允许报告任何类型" in s:
                    prompt["recall"] += 1
                elif "不要报测试缺失" in s:
                    prompt["default"] += 1
                else:
                    prompt["other"] += 1
            except Exception:
                prompt["no_req"] += 1
            try:
                rules[any("<rules for=" in (m.get("content") or "")
                          for r in a.get("requests", [])
                          for m in (r.get("messages") or []))] += 1
            except Exception:
                pass
        print(name, "digest", dig, "prompt", prompt, "rules_in_request", rules)

    print("\n== GT type coverage (any-round, multi-label) ==")
    flags = {name: gt_flags(run) for name, run in runs}
    first = {name: rounds(run)[0] for name, run in runs}
    total = Counter()
    covered = {name: Counter() for name, _ in runs}
    for inst in IDS:
        for i, c in enumerate(next(x for x in first["default"]["eval_res"]
                                    if x["instance_id"] == inst)["comments"]):
            ts = note_types(c.get("note"), c.get("path"))
            for t in ts:
                total[t] += 1
                for name, _ in runs:
                    if flags[name][inst][i]:
                        covered[name][t] += 1
    print("%-16s %6s %8s %8s %8s" % ("type", "total", "default", "recall", "ocr-lang"))
    for t, _ in total.most_common():
        print("%-16s %6d %8d %8d %8d" % (t, total[t], covered["default"][t],
                                         covered["recall"][t], covered["ocr-lang"][t]))

    print("\n== covered GT by changed-file extension (recall vs ocr-lang) ==")
    ext_total = Counter()
    ext_covered = {name: Counter() for name, _ in runs}
    for inst in IDS:
        for i, c in enumerate(next(x for x in first["default"]["eval_res"]
                                    if x["instance_id"] == inst)["comments"]):
            ext = file_ext(c.get("path"))
            ext_total[ext] += 1
            for name, _ in runs:
                if flags[name][inst][i]:
                    ext_covered[name][ext] += 1
    print("%-10s %6s %8s %8s %8s %8s" % ("ext", "total", "default", "recall", "ocr-lang", "Δ(ocr-rec)"))
    for ext, total_n in ext_total.most_common(20):
        print("%-10s %6d %8d %8d %8d %+8d" % (ext, total_n, ext_covered["default"][ext],
                                              ext_covered["recall"][ext], ext_covered["ocr-lang"][ext],
                                              ext_covered["ocr-lang"][ext] - ext_covered["recall"][ext]))

    print("\n== gain/loss vs recall ==")
    gain = []
    lost = []
    for inst in IDS:
        for i, c in enumerate(next(x for x in first["default"]["eval_res"]
                                    if x["instance_id"] == inst)["comments"]):
            r = flags["recall"][inst][i]
            o = flags["ocr-lang"][inst][i]
            if o and not r:
                gain.append((inst, c.get("path"), (c.get("note") or "")[:90]))
            if r and not o:
                lost.append((inst, c.get("path"), (c.get("note") or "")[:90]))
    print("gain", len(gain), "loss", len(lost))
    for x in gain[:20]:
        print("  +", x)
    for x in lost[:20]:
        print("  -", x)


if __name__ == "__main__":
    main()
