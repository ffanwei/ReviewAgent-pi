"""Compare relaxed-prompt smoke50 against matched-108 same 50.

Usage:
  PYTHONIOENCODING=utf-8 python .scratch/exp-context-impact/analyze_relax_prompt.py
"""
import glob
import json
import os
import re
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path("D:/Project/bench/aacr-bench/evaluation")
NEW = ROOT / "results/iterF91-108/reviewpi/20261201-relax-prompt-smoke50"
BASE = ROOT / "results/iterF91-108/reviewpi/20261201-noextra-think-matched-108"
DATASET = ROOT / "data/iterF91-108-smoke50.jsonl"
CAT_EN = {
    "可靠性": "reliability",
    "可维护": "maintainability",
    "可测试性": "testability",
    "可读性": "readability",
    "性能": "performance",
    "可移植": "portability",
    "安全": "security",
    "可维护性": "maintainability(invalid)",
}


def load_rounds(run_dir):
    paths = [glob.glob(str(run_dir / ("metrics_claude_*_round_%d.json" % r)))[0] for r in (1, 2, 3)]
    return [json.load(open(p, encoding="utf-8")) for p in paths]


def calc(items):
    exp = sum(len(it.get("comments") or []) for it in items)
    gen = sum(len(it.get("generated_comments") or []) for it in items)
    hit = sum(sum(1 for g in (it.get("generated_comments") or []) if g.get("hit_new_gt")) for it in items)
    cov = sum(sum(1 for c in (it.get("comments") or []) if c.get("file_semantic_match")) for it in items)
    p = hit / gen if gen else 0.0
    r = cov / exp if exp else 0.0
    b = 2 * p * r / (p + r) if (p + r) else 0.0
    return {"expected": exp, "generated": gen, "hits": hit, "covered": cov,
            "P": round(p, 4), "R": round(r, 4), "B": round(b, 4)}


def avg(rows):
    keys = ["expected", "generated", "hits", "covered", "P", "R", "B"]
    return {k: round(sum(x[k] for x in rows) / len(rows), 4) for k in keys}


def norm(s):
    return " ".join((s or "").split())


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


def gt_flags(run_dir, ids):
    """instance -> per-GT any-round matched bool."""
    rounds = load_rounds(run_dir)
    flags = {}
    for it in rounds[0]["eval_res"]:
        if it["instance_id"] not in ids:
            continue
        flags[it["instance_id"]] = [False] * len(it.get("comments") or [])
    for R in rounds:
        for it in R["eval_res"]:
            if it["instance_id"] not in ids:
                continue
            for i, c in enumerate(it.get("comments") or []):
                flags[it["instance_id"]][i] = flags[it["instance_id"]][i] or bool(c.get("file_semantic_match"))
    return flags


def audit_for(run_dir, inst):
    fs = sorted(glob.glob(str(run_dir / ".reviewpi/tasks" / inst / "audit/*.json")))
    return json.load(open(fs[-1], encoding="utf-8")) if fs else None


def reviews_all(run_dir, inst):
    p = run_dir / ".reviewpi/tasks" / inst / "runs" / "reviews_all.json"
    if not p.exists():
        return []
    return json.load(open(p, encoding="utf-8")).get("findings", [])


def tips_ids(run_dir, inst):
    p = run_dir / ".reviewpi/tasks" / inst / "runs" / "reviews_tips_zh.json"
    if not p.exists():
        return set()
    doc = json.load(open(p, encoding="utf-8"))
    out = set()
    for group in doc:
        for tip in group.get("reviewTips", []):
            if tip.get("id"):
                out.add(tip["id"])
    return out


def main():
    rows = [json.loads(x) for x in DATASET.read_text(encoding="utf-8").splitlines()]
    ids = {r["instance_id"] for r in rows}
    order = [r["instance_id"] for r in rows]

    new_rounds = load_rounds(NEW)
    base_rounds = load_rounds(BASE)
    new_rows = []
    base_rows = []
    for R in new_rounds:
        new_rows.append(calc([it for it in R["eval_res"] if it["instance_id"] in ids]))
    for R in base_rounds:
        base_rows.append(calc([it for it in R["eval_res"] if it["instance_id"] in ids]))
    new_avg = avg(new_rows)
    base_avg = avg(base_rows)

    print("== 50-instance summary (3 judge rounds) ==")
    print("base", base_rows)
    print("base avg", base_avg)
    print("new ", new_rows)
    print("new  avg", new_avg)
    for k in ("P", "R", "B", "generated", "covered", "hits"):
        print("delta %-9s %+0.4f" % (k, new_avg[k] - base_avg[k]))

    print("\n== GT coverage by type (any-round) ==")
    nf = gt_flags(NEW, ids)
    bf = gt_flags(BASE, ids)
    type_total = Counter()
    type_new = Counter()
    type_base = Counter()
    type_gain = Counter()
    type_loss = Counter()
    newly = []
    lost = []
    for it in new_rounds[0]["eval_res"]:
        inst = it["instance_id"]
        if inst not in ids:
            continue
        for i, c in enumerate(it.get("comments") or []):
            types = note_types(c.get("note"), c.get("path"))
            for t in types:
                type_total[t] += 1
            if nf[inst][i]:
                for t in types:
                    type_new[t] += 1
            if bf[inst][i]:
                for t in types:
                    type_base[t] += 1
            if nf[inst][i] and not bf[inst][i]:
                for t in types:
                    type_gain[t] += 1
                newly.append((inst, c.get("path"), (c.get("note") or "")[:80]))
            if bf[inst][i] and not nf[inst][i]:
                for t in types:
                    type_loss[t] += 1
                lost.append((inst, c.get("path"), (c.get("note") or "")[:80]))
    labels = [t for t, _ in type_total.most_common()]
    print("%-16s %6s %6s %6s %6s %6s" % ("type", "total", "base", "new", "gain", "loss"))
    for t in labels:
        print("%-16s %6d %6d %6d %6d %6d" % (t, type_total[t], type_base[t], type_new[t], type_gain[t], type_loss[t]))
    print("newly covered", len(newly), "lost", len(lost))
    for x in newly[:15]:
        print("  +", x)
    for x in lost[:15]:
        print("  -", x)

    print("\n== generated findings by category/severity ==")
    for label, run_dir in (("base", BASE), ("new", NEW)):
        cats = Counter()
        sev = Counter()
        n = 0
        style_n = 0
        p3_n = 0
        for inst in order:
            for f in reviews_all(run_dir, inst):
                n += 1
                cats[CAT_EN.get(f.get("category"), f.get("category"))] += 1
                sev[f.get("severity")] += 1
                if f.get("category") in ("可维护", "可读性", "可测试性"):
                    style_n += 1
                if f.get("severity") == "P3":
                    p3_n += 1
        print(label, "n", n, "style/maintainability", style_n, "P3", p3_n)
        print("  cats", cats.most_common())
        print("  sev ", sev.most_common())

    print("\n== tips projection drops ==")
    for label, run_dir in (("base", BASE), ("new", NEW)):
        dropped = Counter()
        total = 0
        for inst in order:
            findings = reviews_all(run_dir, inst)
            keep = tips_ids(run_dir, inst)
            for f in findings:
                total += 1
                if f.get("id") not in keep:
                    dropped[(CAT_EN.get(f.get("category"), f.get("category")), f.get("severity"))] += 1
        print(label, "findings", total, "dropped", sum(dropped.values()), dropped.most_common(8))

    print("\n== audits: coverage / drops / config / prompt ==")
    for label, run_dir in (("base", BASE), ("new", NEW)):
        cov = Counter()
        gr = 0
        sev = 0
        ev = 0
        rej = 0
        digest = None
        prompt_ok = False
        for inst in order:
            a = audit_for(run_dir, inst)
            if not a:
                continue
            for f in a.get("coverage", {}).get("files", []):
                for h in f.get("hunks", []):
                    cov[h.get("status")] += 1
            gr += (a.get("genericReview") or {}).get("dropped", 0)
            sev += (a.get("severityFilter") or {}).get("droppedTips", 0)
            ev += (a.get("evidenceGrounding") or {}).get("dropped", 0)
            rej += len(a.get("rejections") or [])
            digest = digest or (a.get("config") or {}).get("digest")
            try:
                sysmsg = a["requests"][0]["messages"][0]["content"]
                if "允许报告任何类型" in sysmsg and "不要报测试缺失" not in sysmsg:
                    prompt_ok = True
            except Exception:
                pass
        print(label, "coverage", cov.most_common(), "genericReview", gr, "severity", sev,
              "evidence", ev, "rejections", rej, "digest", digest, "relaxed_prompt_seen", prompt_ok)

    print("\n== tokens / duration ==")
    for label, run_dir in (("base", BASE), ("new", NEW)):
        tot = 0
        dur = 0.0
        for inst in order:
            p = run_dir / (inst + ".json")
            if not p.exists():
                continue
            d = json.load(open(p, encoding="utf-8"))
            tot += ((d.get("token_usage") or {}).get("total_tokens") or 0)
            dur += d.get("duration_seconds") or 0
        print(label, "total_tokens", tot, "duration_s", round(dur, 1))


if __name__ == "__main__":
    main()
