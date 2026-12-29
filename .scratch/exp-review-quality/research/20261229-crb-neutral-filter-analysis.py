#!/usr/bin/env python3
"""Offline filter analysis for CRB offline 50 PR · precision neutral (2026-12-29).

Uses official step3 judge outputs (evaluations/candidates/dedup_groups) from
work/official-precision-neutral-r1/results/deepseek-v4-pro and re-scores
filtered candidate subsets WITHOUT re-running the judge.

Caveat: official step2 extracts candidates from the concatenated review text
with an LLM, so candidates are not guaranteed 1:1 with findings. We map
candidates to findings with char-bigram cosine + monotonic sequence alignment
(comment order), threshold 0.2; unmapped (3/495) are always kept. This is an
approximate counterfactual, not an official re-judge.
"""
from __future__ import annotations
import collections, glob, json, math, re, statistics
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
BENCH = ROOT / "bench/reviewAgent-bench"
OFFICIAL = BENCH / "work/official-precision-neutral-r1/results/deepseek-v4-pro"
ARM = BENCH / "work/arms/precision-neutral-r1"
PROFILES = {
    "strict": {"bug", "security", "concurrency", "data", "api"},
    "core": {"bug", "security", "concurrency", "data", "api", "perf", "test_gap", "doc_defect"},
    "all": {"bug", "security", "concurrency", "data", "api", "perf", "test_gap", "doc_defect", "style", "speculative"},
}

def norm(p):
    return str(p or "").replace("\\", "/").lstrip("./")

def bigrams(s):
    s = re.sub(r"[^\w\u4e00-\u9fff]", "", re.sub(r"\s+", "", str(s).lower()))
    return collections.Counter(s[i:i+2] for i in range(len(s)-1))

def sim(a, b):
    ca, cb = bigrams(a), bigrams(b)
    if not ca or not cb:
        return 0.0
    return sum(v * cb.get(k, 0) for k, v in ca.items()) / math.sqrt(sum(v*v for v in ca.values()) * sum(v*v for v in cb.values()))

def align(scores):
    C, F = len(scores), len(scores[0])
    neg = -1e9
    dp = [[neg] * F for _ in range(C)]
    par = [[None] * F for _ in range(C)]
    for j in range(F):
        dp[0][j] = scores[0][j]
    for i in range(1, C):
        best, bj = neg, None
        for j in range(F):
            if dp[i-1][j] > best:
                best, bj = dp[i-1][j], j
            dp[i][j] = best + scores[i][j]
            par[i][j] = bj
    j = max(range(F), key=lambda k: dp[C-1][k])
    out = [j]
    for i in range(C-1, 0, -1):
        j = par[i][j]
        out.append(j)
    out.reverse()
    return out

def load_records(mapping_mode="monotonic"):
    find_by_url = {}
    for f in glob.glob(str(ARM / "results/*.json")):
        j = json.load(open(f, encoding="utf-8"))
        if "url" not in j:
            continue
        tid = j["instance_id"]
        aud = json.load(open(sorted(glob.glob(str(ARM / f"runs/{tid}/audit/*.json")))[-1], encoding="utf-8"))
        vv = (aud.get("verification") or {}).get("verdicts") or []
        vmap = {}
        for v in vv:
            vmap[(v.get("shard", 1), norm(v.get("file")), int(v.get("line") or 0), str(v.get("title") or ""))] = v
        fs = []
        for x in j.get("findings") or []:
            v = vmap.get((x.get("shard", 1), norm(x.get("file")), int(x.get("line") or 0), str(x.get("title") or "")))
            x = dict(x)
            x["salience"] = (v or {}).get("salience")
            x["reasonCode"] = (v or {}).get("reasonCode")
            fs.append(x)
        find_by_url[j["url"]] = fs
    cand = json.load(open(OFFICIAL / "candidates.json", encoding="utf-8"))
    ev = json.load(open(OFFICIAL / "evaluations.json", encoding="utf-8"))
    dd = json.load(open(OFFICIAL / "dedup_groups.json", encoding="utf-8"))
    records = {}
    sims = []
    unmapped = 0
    for url, cs in cand.items():
        fs = find_by_url.get(url, [])
        cands = [c["text"] for c in cs["review-pi"]]
        ftexts = [(x.get("title") or "") + "\n" + (x.get("description") or "") for x in fs]
        mapping = []
        if fs and cands:
            scores = [[sim(c, t) for t in ftexts] for c in cands]
            mp = align(scores) if mapping_mode == "monotonic" else [max(range(len(fs)), key=lambda j: scores[i][j]) for i in range(len(cands))]
            for i, j in enumerate(mp):
                s = scores[i][j]
                sims.append(s)
                if s >= 0.2:
                    mapping.append(j)
                else:
                    mapping.append(None)
                    unmapped += 1
        else:
            mapping = [None] * len(cands)
            unmapped += len(cands)
        e = ev[url]["review-pi"]
        groups = dd.get(url, {}).get("review-pi")
        text_idx = collections.defaultdict(list)
        for i, t in enumerate(cands):
            text_idx[t].append(i)
        gid = {}
        if groups:
            for k, g in enumerate(groups):
                for i in g:
                    if i < len(cands):
                        gid[i] = k
        else:
            for i in range(len(cands)):
                gid[i] = i
        records[url] = {"findings": fs, "cands": cands, "mapping": mapping, "eval": e, "text_idx": text_idx, "gid": gid}
    stats = {"candidates": sum(len(r["cands"]) for r in records.values()),
             "findings": sum(len(r["findings"]) for r in records.values()),
             "mapped": sum(1 for r in records.values() for m in r["mapping"] if m is not None),
             "unmapped_low_sim": unmapped,
             "sim_min": round(min(sims), 3) if sims else 0,
             "sim_median": round(statistics.median(sims), 3) if sims else 0,
             "sim_mean": round(statistics.mean(sims), 3) if sims else 0}
    return records, stats

def score(records, pred, profile="core"):
    tp = fp = fn = 0
    for url, r in records.items():
        e = r["eval"]
        if e.get("skipped"):
            continue
        kept = {i for i in range(len(r["cands"]))
                if r["mapping"][i] is None or pred(r["findings"][r["mapping"][i]], url, r["mapping"][i])}
        groups_kept = {r["gid"][i] for i in kept}
        for t in e.get("true_positives", []):
            idxs = r["text_idx"].get(t.get("matched_candidate"), [])
            alive = any(r["gid"][i] in groups_kept for i in idxs)
            cat = t.get("category") or ""
            if cat in PROFILES[profile]:
                if alive:
                    tp += 1
                else:
                    fn += 1
        for f in e.get("false_negatives", []):
            if (f.get("category") or "") in PROFILES[profile]:
                fn += 1
        fp_texts = {x["candidate"] for x in e.get("false_positives", [])}
        for t in fp_texts:
            if any(i in kept for i in r["text_idx"].get(t, [])):
                fp += 1
    p = tp / (tp + fp) if tp + fp else 0
    rr = tp / (tp + fn) if tp + fn else 0
    f1 = 2 * p * rr / (p + rr) if p + rr else 0
    f2 = 5 * p * rr / (4 * p + rr) if 4 * p + rr else 0
    return {"TP": tp, "FP": fp, "FN": fn, "P": round(p*100,1), "R": round(rr*100,1),
            "F1": round(f1*100,1), "F2": round(f2*100,1)}

def main():
    records, stats = load_records()
    print("mapping stats:", stats)
    # baseline check
    print("baseline:", {p: score(records, lambda x, *_: True, p) for p in PROFILES})
    def maxpred(key, K):
        allowed = {}
        for url, r in records.items():
            fs = r["findings"]
            order = sorted(range(len(fs)), key=lambda i: (key(fs[i]), str(fs[i].get("id"))), reverse=True)
            allowed[url] = set(order[:K])
        return lambda x, url, idx: idx in allowed[url]
    def pscore(x):
        sev = {"P0": 1, "P1": 0.8, "P2": 0.2, "P3": 0}
        core = {"安全": 1, "可靠性": 1, "性能": 1, "可测试性": 0.5, "可移植": 0.5}
        sal = x.get("salience") if x.get("salience") is not None else 0.5
        return 0.4 * sal + 0.2 * (x.get("confidence") or 0) + 0.2 * sev.get(x.get("severity"), 0) + 0.1 * core.get(x.get("category"), 0) + 0.05
    filters = [
        ("不过滤（现状）", lambda x, *_: True),
        ("conf>=0.50", lambda x, *_: (x.get("confidence") or 0) >= 0.50),
        ("conf>=0.55", lambda x, *_: (x.get("confidence") or 0) >= 0.55),
        ("conf>=0.60", lambda x, *_: (x.get("confidence") or 0) >= 0.60),
        ("conf>=0.65", lambda x, *_: (x.get("confidence") or 0) >= 0.65),
        ("conf>=0.70", lambda x, *_: (x.get("confidence") or 0) >= 0.70),
        ("conf>=0.75", lambda x, *_: (x.get("confidence") or 0) >= 0.75),
        ("conf>=0.80", lambda x, *_: (x.get("confidence") or 0) >= 0.80),
        ("severity 丢 P3（保留 P0-P2）", lambda x, *_: x.get("severity") != "P3"),
        ("severity 只保留 P0-P1", lambda x, *_: x.get("severity") in ("P0", "P1")),
        ("category 丢 可维护/可读性", lambda x, *_: x.get("category") not in ("可维护", "可维护性", "可读性")),
        ("category 只保留 可靠性/安全/性能", lambda x, *_: x.get("category") in ("可靠性", "安全", "性能")),
        ("丢 style_nit", lambda x, *_: x.get("reasonCode") != "style_nit"),
        ("丢 low_salience", lambda x, *_: x.get("reasonCode") != "low_salience"),
        ("丢 duplicate_root_cause", lambda x, *_: x.get("reasonCode") != "duplicate_root_cause"),
        ("丢 generic_advice", lambda x, *_: x.get("reasonCode") != "generic_advice"),
        ("丢 style_nit + duplicate_root_cause", lambda x, *_: x.get("reasonCode") not in ("style_nit", "duplicate_root_cause")),
        ("丢 style_nit + duplicate + generic_advice", lambda x, *_: x.get("reasonCode") not in ("style_nit", "duplicate_root_cause", "generic_advice")),
        ("丢 low_salience + style_nit", lambda x, *_: x.get("reasonCode") not in ("low_salience", "style_nit")),
        ("minSalience>=0.20（缺失保留）", lambda x, *_: x.get("salience") is None or x.get("salience") >= 0.20),
        ("minSalience>=0.30（缺失保留）", lambda x, *_: x.get("salience") is None or x.get("salience") >= 0.30),
        ("minSalience>=0.40（缺失保留）", lambda x, *_: x.get("salience") is None or x.get("salience") >= 0.40),
        ("minSalience>=0.50（缺失保留）", lambda x, *_: x.get("salience") is None or x.get("salience") >= 0.50),
        ("丢 style_nit + duplicate + conf>=0.55", lambda x, *_: x.get("reasonCode") not in ("style_nit", "duplicate_root_cause") and (x.get("confidence") or 0) >= 0.55),
        ("丢 style_nit + conf>=0.55", lambda x, *_: x.get("reasonCode") != "style_nit" and (x.get("confidence") or 0) >= 0.55),
        ("丢 style_nit + duplicate + sal>=0.30", lambda x, *_: x.get("reasonCode") not in ("style_nit", "duplicate_root_cause") and (x.get("salience") is None or x.get("salience") >= 0.30)),
        ("maxPerPr=3（按 confidence）", maxpred(lambda x: x.get("confidence") or 0, 3)),
        ("maxPerPr=5（按 confidence）", maxpred(lambda x: x.get("confidence") or 0, 5)),
        ("maxPerPr=7（按 confidence）", maxpred(lambda x: x.get("confidence") or 0, 7)),
        ("maxPerPr=10（按 confidence）", maxpred(lambda x: x.get("confidence") or 0, 10)),
        ("maxPerPr=5（按选择评分）", maxpred(pscore, 5)),
        ("maxPerPr=7（按选择评分）", maxpred(pscore, 7)),
        ("maxPerPr=10（按选择评分）", maxpred(pscore, 10)),
        ("丢 style_nit + duplicate + minSal>=0.30", lambda x, *_: x.get("reasonCode") not in ("style_nit", "duplicate_root_cause") and (x.get("salience") is None or x.get("salience") >= 0.30)),
    ]
    rows = []
    for name, pred in filters:
        c, s, a = score(records, pred, "core"), score(records, pred, "strict"), score(records, pred, "all")
        rows.append({"name": name, "core": c, "strict": s, "all": a})
        print(f"| {name} | {c['TP']} | {c['FP']} | {c['FN']} | {c['P']:.1f} | {c['R']:.1f} | {c['F1']:.1f} | {c['F2']:.1f} | {s['F2']:.1f} | {a['F2']:.1f} |")
    out = {"mapping": stats, "filters": rows}
    # sensitivity check with argmax mapping
    records2, stats2 = load_records("argmax")
    keyfilters = {
        "不过滤": (lambda x, *_: True),
        "conf>=0.55": (lambda x, *_: (x.get("confidence") or 0) >= 0.55),
        "丢 style_nit": (lambda x, *_: x.get("reasonCode") != "style_nit"),
        "丢 style_nit + duplicate": (lambda x, *_: x.get("reasonCode") not in ("style_nit", "duplicate_root_cause")),
        "丢 style_nit + conf>=0.55": (lambda x, *_: x.get("reasonCode") != "style_nit" and (x.get("confidence") or 0) >= 0.55),
        "丢 style_nit + duplicate + conf>=0.55": (lambda x, *_: x.get("reasonCode") not in ("style_nit", "duplicate_root_cause") and (x.get("confidence") or 0) >= 0.55),
        "丢 P3": (lambda x, *_: x.get("severity") != "P3"),
    }
    sens = {name: score(records2, pred, "core") for name, pred in keyfilters.items()}
    out["mapping_alt_argmax"] = stats2
    out["sensitivity_argmax_core"] = sens
    (Path(__file__).parent / "20261229-crb-neutral-filter-analysis.json").write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print("argmax sensitivity:", {k: v["F2"] for k, v in sens.items()})

if __name__ == "__main__":
    main()
