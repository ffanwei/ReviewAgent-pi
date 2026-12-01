"""Full 108 comparison: relaxed prompt (smoke50 + rest58) vs matched-108.

Usage:
  PYTHONIOENCODING=utf-8 python .scratch/exp-context-impact/analyze_relax_full.py
"""
import glob
import json
import os
import re
from collections import Counter
from pathlib import Path

ROOT = Path("D:/Project/bench/aacr-bench/evaluation")
SMOKE = ROOT / "results/iterF91-108/reviewpi/20261201-relax-prompt-smoke50"
REST = ROOT / "results/iterF91-108/reviewpi/20261201-relax-prompt-rest58"
BASE = ROOT / "results/iterF91-108/reviewpi/20261201-noextra-think-matched-108"
DATASET = ROOT / "data/iterF91-108.jsonl"
RUNS = (SMOKE, REST)

CAT_EN = {
    "可靠性": "reliability",
    "可维护": "maintainability",
    "可测试性": "testability",
    "可读性": "readability",
    "性能": "performance",
    "可移植": "portability",
    "安全": "security",
    "可维护性": "maintainability(invalid)",
    "兼容性": "compatibility(invalid)",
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


def finding_note(f):
    return (f.get("title") or "").strip() + "\n" + (f.get("description") or "").strip()


def reviews_all(run_dir, inst):
    p = run_dir / ".reviewpi/tasks" / inst / "runs" / "reviews_all.json"
    return json.load(open(p, encoding="utf-8")).get("findings", []) if p.exists() else []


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


def audit_for(run_dir, inst):
    fs = sorted(glob.glob(str(run_dir / ".reviewpi/tasks" / inst / "audit/*.json")))
    return json.load(open(fs[-1], encoding="utf-8")) if fs else None


def tips_projection(run_dir, R, ids):
    gen = hit = cov = exp = 0
    dropped_hits = 0
    dropped_gt = set()
    for it in R["eval_res"]:
        inst = it["instance_id"]
        if inst not in ids:
            continue
        exp += len(it.get("comments") or [])
        keep = tips_ids(run_dir, inst)
        by = {}
        for f in reviews_all(run_dir, inst):
            by[(f.get("file"), f.get("line"), norm(finding_note(f)))] = f.get("id")
        kept = []
        for gc in it.get("generated_comments") or []:
            fid = by.get((gc.get("path"), gc.get("from_line"), norm(gc.get("note"))))
            if fid in keep:
                kept.append(gc)
            elif fid is not None:
                idx = set(gc.get("matched_gt_indices") or [])
                if gc.get("hit_new_gt"):
                    dropped_hits += 1
                dropped_gt |= idx
        covered = set()
        for gc in kept:
            idx = set(gc.get("matched_gt_indices") or [])
            if idx - covered:
                hit += 1
            covered |= idx
        gen += len(kept)
        cov += len(covered)
    p = hit / gen if gen else 0.0
    r = cov / exp if exp else 0.0
    b = 2 * p * r / (p + r) if (p + r) else 0.0
    return {"gen": gen, "hit": hit, "cov": cov, "exp": exp,
            "P": round(p, 4), "R": round(r, 4), "B": round(b, 4),
            "dropped_hits": dropped_hits, "dropped_gt": len(dropped_gt)}


def main():
    rows = [json.loads(x) for x in DATASET.read_text(encoding="utf-8").splitlines()]
    ids = {r["instance_id"] for r in rows}
    order = [r["instance_id"] for r in rows]
    smoke_ids = set(json.loads(x)["instance_id"] for x in (ROOT / "data/iterF91-108-smoke50.jsonl").read_text(encoding="utf-8").splitlines())
    run_for = {inst: (SMOKE if inst in smoke_ids else REST) for inst in order}

    rounds = {run: load_rounds(run) for run in RUNS}
    base_rounds = load_rounds(BASE)

    new_rows = []
    for i in range(3):
        items = []
        for run in RUNS:
            items += [it for it in rounds[run][i]["eval_res"] if it["instance_id"] in ids]
        new_rows.append(calc(items))
    base_rows = [calc([it for it in R["eval_res"] if it["instance_id"] in ids]) for R in base_rounds]
    new_avg, base_avg = avg(new_rows), avg(base_rows)

    print("== full 108 summary (3 judge rounds) ==")
    print("base", base_avg)
    print("new ", new_avg)
    for k in ("P", "R", "B", "generated", "covered", "hits"):
        print("delta %-9s %+0.4f" % (k, new_avg[k] - base_avg[k]))

    # GT flags merged across the two run dirs
    def flags():
        out = {}
        for run in RUNS:
            for R in rounds[run]:
                for it in R["eval_res"]:
                    inst = it["instance_id"]
                    if inst not in ids:
                        continue
                    out.setdefault(inst, [False] * len(it.get("comments") or []))
                    for i, c in enumerate(it.get("comments") or []):
                        out[inst][i] = out[inst][i] or bool(c.get("file_semantic_match"))
        return out

    nf = flags()
    bf = {}
    for R in base_rounds:
        for it in R["eval_res"]:
            inst = it["instance_id"]
            if inst not in ids:
                continue
            bf.setdefault(inst, [False] * len(it.get("comments") or []))
            for i, c in enumerate(it.get("comments") or []):
                bf[inst][i] = bf[inst][i] or bool(c.get("file_semantic_match"))

    print("\n== GT coverage by type (any-round, full 108) ==")
    total = Counter(); b = Counter(); n = Counter(); gain = Counter(); loss = Counter()
    newly = []; lost = []
    for inst in order:
        it = next(x for x in rounds[run_for[inst]][0]["eval_res"] if x["instance_id"] == inst)
        for i, c in enumerate(it.get("comments") or []):
            ts = note_types(c.get("note"), c.get("path"))
            for t in ts:
                total[t] += 1
            if bf[inst][i]:
                for t in ts:
                    b[t] += 1
            if nf[inst][i]:
                for t in ts:
                    n[t] += 1
            if nf[inst][i] and not bf[inst][i]:
                for t in ts:
                    gain[t] += 1
                newly.append((inst, c.get("path"), (c.get("note") or "")[:70]))
            if bf[inst][i] and not nf[inst][i]:
                for t in ts:
                    loss[t] += 1
                lost.append((inst, c.get("path"), (c.get("note") or "")[:70]))
    labels = [t for t, _ in total.most_common()]
    print("%-16s %6s %6s %6s %6s %6s" % ("type", "total", "base", "new", "gain", "loss"))
    for t in labels:
        print("%-16s %6d %6d %6d %6d %6d" % (t, total[t], b[t], n[t], gain[t], loss[t]))
    print("newly covered", len(newly), "lost", len(lost))

    print("\n== generated findings by category/severity ==")
    for label, get_run in (("base", lambda inst: BASE), ("new", lambda inst: run_for[inst])):
        cats = Counter(); sev = Counter(); total_n = style_n = p3_n = 0
        for inst in order:
            for f in reviews_all(get_run(inst), inst):
                total_n += 1
                cats[CAT_EN.get(f.get("category"), f.get("category"))] += 1
                sev[f.get("severity")] += 1
                if f.get("category") in ("可维护", "可读性", "可测试性"):
                    style_n += 1
                if f.get("severity") == "P3":
                    p3_n += 1
        print(label, "n", total_n, "style", style_n, "P3", p3_n)
        print("  cats", cats.most_common())
        print("  sev ", sev.most_common())

    print("\n== tips projection ==")
    for label, get_run, round_list in (("base", lambda inst: BASE, base_rounds),
                                       ("new", lambda inst: run_for[inst], None)):
        rows_t = []
        for i in range(3):
            items = []
            for run in RUNS:
                items.append(tips_projection(run, rounds[run][i], ids))
            # combine raw counts across runs, then recompute P/R/B
            gen = sum(x["gen"] for x in items)
            hit = sum(x["hit"] for x in items)
            cov = sum(x["cov"] for x in items)
            exp = sum(x["exp"] for x in items)
            p = hit / gen if gen else 0
            r = cov / exp if exp else 0
            rows_t.append({"P": round(p, 4), "R": round(r, 4), "B": round(2 * p * r / (p + r), 4) if p + r else 0,
                           "gen": gen, "cov": cov, "dropped_hits": sum(x["dropped_hits"] for x in items),
                           "dropped_gt": sum(x["dropped_gt"] for x in items)})
        if label == "base":
            rows_t = [tips_projection(BASE, R, ids) for R in base_rounds]
        print(label, rows_t)
        print(label, "avg", {k: round(sum(x[k] for x in rows_t) / 3, 4) for k in ("P", "R", "B", "gen", "cov", "dropped_hits", "dropped_gt")})

    print("\n== audits / prompt / config ==")
    for label, get_run in (("base", lambda inst: BASE), ("new", lambda inst: run_for[inst])):
        cov = Counter(); gr = sev = ev = rej = 0; dig = Counter(); prompt = Counter()
        for inst in order:
            a = audit_for(get_run(inst), inst)
            if not a:
                continue
            for f in a.get("coverage", {}).get("files", []):
                for h in f.get("hunks", []):
                    cov[h.get("status")] += 1
            gr += (a.get("genericReview") or {}).get("dropped", 0)
            sev += (a.get("severityFilter") or {}).get("droppedTips", 0)
            ev += (a.get("evidenceGrounding") or {}).get("dropped", 0)
            rej += len(a.get("rejections") or [])
            dig[(a.get("config") or {}).get("digest")] += 1
            try:
                s = a["requests"][0]["messages"][0]["content"]
                prompt["relaxed" if ("允许报告任何类型" in s and "不要报测试缺失" not in s) else "original"] += 1
            except Exception:
                prompt["no_req"] += 1
        print(label, "coverage", cov.most_common(), "genericReview", gr, "severity", sev,
              "evidence", ev, "rejections", rej, "digest", dig, "prompt", prompt)

    print("\n== tokens ==")
    for label, get_run in (("base", lambda inst: BASE), ("new", lambda inst: run_for[inst])):
        tot = 0
        for inst in order:
            a = audit_for(get_run(inst), inst)
            if not a:
                continue
            u = a.get("usage") or {}
            tot += (u.get("totalTokens") or u.get("total_tokens") or
                    sum(u.get(k, 0) or 0 for k in ("inputTokens", "outputTokens", "cacheReadTokens", "cacheCreationTokens"))) or 0
        print(label, "total_tokens", tot)


if __name__ == "__main__":
    main()
