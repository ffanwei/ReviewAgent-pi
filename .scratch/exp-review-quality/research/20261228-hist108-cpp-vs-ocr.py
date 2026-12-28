#!/usr/bin/env python3
"""Why the historical iterF91-108 C++ gap vs OCR was small, while the v2.1
default set shows a large C++ gap. Offline only from existing judge metrics.

Pieces:
  1. old 108 C++ subset (14 PR / 80 GT, v2 refs): repair_on / repair_off / OCR
  2. audit attribution of repair_on C++ findings into main (F###) vs
     coverage-repair candidates (CR###) and their covered GT
  3. v2.1 runnable C++ (24 PR / 180 GT) split into the 14 shared old PRs and
     the 10 added PRs (6 of them >=300 changed lines: the "big6")
  4. hunk examination status (coverage ledger) of v2.1 C++ ref comments
  5. where the big6 came from: old v2 arm2 result statuses
"""
from __future__ import annotations

import collections
import json
import os
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
BENCH = ROOT / "bench/reviewAgent-bench"
RAW = BENCH / "vendor/aacr-bench/evaluation/benchmark/AACR-Bench/v2.1/positive_samples.json"
RESULTS = Path(os.environ.get("AACR_RESULTS", "D:/Project/bench/aacr-bench/evaluation/results"))
V2_RESULTS = Path(os.environ.get("AACR_V2_RESULTS", "D:/Project/bench/aacr-bench/evaluation/results/aacr_bench_v2/reviewpi/arm2"))

OLD_RP = [
    (RESULTS / "iterF91/reviewpi/20261129-product-repair", RESULTS / "iterF91/reviewpi/20261129-product-repair/metrics_claude_20261129_204629_rejudged.json"),
    (RESULTS / "iterF91-ocr-missing17/reviewpi/20261130-reviewpi-missing17", RESULTS / "iterF91-ocr-missing17/reviewpi/20261130-reviewpi-missing17/metrics_claude_20261130_102928_rejudged.json"),
]
OLD_OFF = RESULTS / "iterF91-108/reviewpi/20261130-repair-off-108/metrics_claude_20261130_193152_rejudged.json"
OLD_OCR91 = [RESULTS / f"iterF91/ocr/ocr-full-rejudge-20261130/metrics_ocr_20261130_{ts}_round_{i}.json"
             for i, ts in ((1, "213223"), (2, "215505"), (3, "222036"))]
OLD_OCR17 = RESULTS / "iterF91-ocr-missing17/ocr/20261130-ocr-missing17/metrics_ocr_20261130_093313_rejudged.json"

NEW_RP = BENCH / "work/aacr/results/v2_1/reviewpi/20261227-p-default/metrics_claude_20261227_175115.json"
NEW_OCR = BENCH / "work/aacr/results/v2_1/ocr/20261227-ocr-v1.14.13/metrics_ocr_20261228_131404.json"
COVERAGE = HERE / "20261228-aacr-v21-language-coverage.json"
BIG6 = ["ClickHouse__ClickHouse@3143520", "ClickHouse__ClickHouse@3eee886", "FreeCAD__FreeCAD@870d7f5",
        "FreeCAD__FreeCAD@a050e42", "FreeCAD__FreeCAD@e596925", "FreeCAD__FreeCAD@eb761fd"]


def rj(p):
    return json.loads(Path(p).read_text(encoding="utf-8"))


def load_eval(p: Path) -> dict:
    out = {}
    for x in rj(p)["eval_res"]:
        g = x.get("generated_comments") or []
        out[x["instance_id"]] = {
            "gen": len(g),
            "hit": sum(1 for y in g if y.get("hit_new_gt")),
            "cov": len({m for y in g for m in (y.get("matched_gt_indices") or [])}),
            "gt": len(x.get("comments") or []),
        }
    return out


def avg_of(dicts) -> dict:
    out = {}
    for iid in dicts[0]:
        out[iid] = {k: sum(d[iid][k] for d in dicts) / len(dicts) for k in ("gen", "hit", "cov", "gt")}
    return out


def score(ids, d) -> dict:
    ids = [k for k in ids if k in d]
    g = sum(d[k]["gen"] for k in ids)
    h = sum(d[k]["hit"] for k in ids)
    c = sum(d[k]["cov"] for k in ids)
    t = sum(d[k]["gt"] for k in ids)
    p = h / g if g else 0.0
    r = c / t if t else 0.0
    return {"pr": len(ids), "gen": round(g, 1), "hit": round(h, 1), "cov": round(c, 1), "gt": int(round(t)),
            "P": round(p * 100, 1), "R": round(r * 100, 1), "B": round(100 * 2 * p * r / (p + r), 1) if p + r else 0.0}


def normpath(p) -> str:
    return str(p or "").replace("\\", "/").lstrip("./")


def main():
    lang, meta = {}, {}
    for s in rj(RAW):
        m = re.search(r"github\.com/([^/]+/[^/]+)/pull/(\d+)", s.get("githubPrUrl") or "")
        repo = m.group(1) if m else "?"
        for c in (s["source_commit"], s["target_commit"]):
            iid = f"{repo.replace('/', '__')}@{c[:7]}"
            lang[iid] = s.get("project_main_language") or "?"
            meta[iid] = s
    lang.setdefault("astral-sh__uv@61b521f", "Rust")
    lang.setdefault("gofr-dev__gofr@b9cdcbb", "Go")

    old_rp = {}
    for d, mp in OLD_RP:
        old_rp.update(load_eval(mp))
    old_off = load_eval(OLD_OFF)
    old_ocr = avg_of([load_eval(p) for p in OLD_OCR91])
    old_ocr.update(load_eval(OLD_OCR17))
    new_rp = load_eval(NEW_RP)
    new_ocr = load_eval(NEW_OCR)

    old_cpp = sorted(k for k in old_rp if lang.get(k) == "C++")
    new_cpp = sorted(k for k in new_rp if lang.get(k) == "C++" and k in new_ocr)
    shared = [k for k in new_cpp if k in old_rp]
    added = [k for k in new_cpp if k not in old_rp]
    big = [k for k in added if k in BIG6]
    small = [k for k in added if k not in BIG6]

    out = {"old_cpp": {}, "new_cpp": {}, "big6_prs": [], "hunk_status": {}, "old_v2_status": {}}
    out["old_cpp"] = {"all14": {"repair_on": score(old_cpp, old_rp), "repair_off": score(old_cpp, old_off),
                                "ocr": score(old_cpp, old_ocr)}}
    out["new_cpp"] = {"all24": {"rp": score(new_cpp, new_rp), "ocr": score(new_cpp, new_ocr)},
                      "shared14": {"rp": score(shared, new_rp), "ocr": score(shared, new_ocr),
                                   "old_rp_v2gt": score(shared, old_rp), "old_ocr_v2gt": score(shared, old_ocr)},
                      "added10": {"rp": score(added, new_rp), "ocr": score(added, new_ocr)},
                      "big6": {"rp": score(big, new_rp), "ocr": score(big, new_ocr)},
                      "small4": {"rp": score(small, new_rp), "ocr": score(small, new_ocr)}}

    # old repair attribution on C++ (main F### vs CR###)
    main_cov, cr_cov = set(), set()
    cr_rows = []
    m_gen = m_hit = c_gen = c_hit = 0
    for d, mp in OLD_RP:
        ev = {x["instance_id"]: x for x in rj(mp)["eval_res"]}
        for fn in sorted(os.listdir(d)):
            if not fn.endswith(".json") or fn.startswith("metrics_"):
                continue
            res = rj(d / fn)
            if res.get("status") != "ok" or lang.get(res["instance_id"]) != "C++":
                continue
            iid = res["instance_id"]
            audit = rj(res["audit_path"])
            fs = audit.get("findings") or []
            idx = collections.defaultdict(list)
            for f in fs:
                idx[(normpath(f["file"]), f["line"])].append(f)
            for g in ev[iid].get("generated_comments") or []:
                key = (normpath(g.get("path")), g.get("from_line"))
                cand = list(idx.get(key, []))
                if not cand:
                    cand = [f for f in fs if str(g.get("path", "")).endswith(str(f["file"])) and f["line"] == g.get("from_line")]
                if len(cand) > 1:
                    note = str(g.get("note") or "")
                    sc = [1 if (str(c.get("title") or "") in note or note.startswith(str(c.get("title") or "")[:12])) else 0 for c in cand]
                    f = cand[sc.index(1)] if sum(sc) == 1 else None
                else:
                    f = cand[0] if cand else None
                hit = bool(g.get("hit_new_gt"))
                cov = {(iid, int(m)) for m in (g.get("matched_gt_indices") or [])} if hit else set()
                if f is not None and str(f["id"]).startswith("CR"):
                    c_gen += 1
                    c_hit += int(hit)
                    cr_cov |= cov
                    cr_rows.append({"iid": iid, "id": f["id"], "hit": hit, "matched": len(g.get("matched_gt_indices") or []),
                                    "title": str(f.get("title"))[:60]})
                else:
                    m_gen += 1
                    m_hit += int(hit)
                    main_cov |= cov
    out["old_cpp"]["repair_attribution"] = {
        "main": {"gen": m_gen, "hit": m_hit, "cov": len(main_cov)},
        "repair": {"gen": c_gen, "hit": c_hit, "cov": len(cr_cov)},
        "repair_hits": cr_rows,
    }

    for k in sorted(new_cpp, key=lambda k: -(meta.get(k) or {}).get("change_line_count", 0)):
        a, b = new_rp[k], new_ocr[k]
        out["big6_prs"].append({"iid": k, "change_line_count": (meta.get(k) or {}).get("change_line_count"),
                                "group": "big6" if k in BIG6 else ("shared14" if k in shared else "small4"),
                                "rp": a, "ocr": b, "old_rp_gen": (old_rp.get(k) or {}).get("gen")})

    # hunk examination status from the v2.1 coverage ledger
    cov_rows = rj(COVERAGE)["rows"]
    def status_counts(ids):
        c = collections.Counter()
        for r in cov_rows:
            if r["iid"] not in ids:
                continue
            if not r.get("in_diff"):
                c["not_in_diff"] += 1
            else:
                c[r.get("status") or "?"] += 1
                if r.get("cause"):
                    c[f"cause:{r['cause']}"] += 1
        return dict(c)
    out["hunk_status"] = {"big6": status_counts(set(big)), "shared14": status_counts(set(shared)),
                          "small4": status_counts(set(small))}

    # old v2 arm2 statuses for the big6
    for k in BIG6:
        p = V2_RESULTS / f"{k}.json"
        if p.exists():
            j = rj(p)
            out["old_v2_status"][k] = {"status": j.get("status"), "skip_reason": j.get("skip_reason")}
        else:
            out["old_v2_status"][k] = None

    (HERE / "20261228-hist108-cpp-vs-ocr.json").write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")

    def f(s):
        return f"{s['P']:.1f}/{s['R']:.1f}/{s['B']:.1f} (gen {s['gen']:.0f}, hit {s['hit']:.0f}, cov {s['cov']:.0f}, gt {s['gt']})"

    L = ["# 为什么历史 108 的 C++ 与 OCR 差距不大（离线）\n"]
    L.append("- 旧 108 C++（14 PR / 80 GT，v2 参考意见）：repair_on " + f(out["old_cpp"]["all14"]["repair_on"]) +
             "；repair_off " + f(out["old_cpp"]["all14"]["repair_off"]) + "；OCR " + f(out["old_cpp"]["all14"]["ocr"]))
    at = out["old_cpp"]["repair_attribution"]
    L.append(f"- 旧 C++ repair_on 的 audit 归因：主检视 {at['main']['hit']}/{at['main']['gen']} 命中，覆盖 {at['main']['cov']} GT；"
             f"补漏 {at['repair']['hit']}/{at['repair']['gen']} 命中，覆盖 {at['repair']['cov']} GT：" +
             "；".join(f"{r['iid']} {r['id']} hit={r['hit']} matched={r['matched']}" for r in at["repair_hits"]))
    L.append("- 旧 108 C++ 14 条的变更行数中位数 99，最大 498（全为中小 PR）。")
    L.append("")
    L.append("| v2.1 runnable C++ 分组 | PR | GT | review-pi | OCR |")
    L.append("|---|---:|---:|---|---|")
    for name, key in (("全部 24 PR", "all24"), ("旧 108 已有的 14 PR（同 PR 新口径）", "shared14"),
                      ("v2.1 新增的 10 PR", "added10"), ("　其中大 PR 6 条（≥300 行）", "big6"),
                      ("　其中小 PR 4 条", "small4")):
        g = out["new_cpp"][key]
        L.append(f"| {name} | {g['rp']['pr']} | {g['rp']['gt']} | {f(g['rp'])} | {f(g['ocr'])} |")
    L.append("")
    L.append("- 同 14 个 PR 在旧 108 口径（v2 GT）：review-pi " + f(out["new_cpp"]["shared14"]["old_rp_v2gt"]) +
             "；OCR " + f(out["new_cpp"]["shared14"]["old_ocr_v2gt"]))
    L.append("- v2.1 C++ 各 PR 明细：\n")
    L.append("| PR | 变更行 | 组 | GT | RP 命/生/覆 | OCR 命/生/覆 |")
    L.append("|---|---:|---|---:|---|---|")
    for r in out["big6_prs"]:
        L.append(f"| {r['iid']} | {r['change_line_count']} | {r['group']} | {r['rp']['gt']} | "
                 f"{r['rp']['hit']:.0f}/{r['rp']['gen']:.0f}/{r['rp']['cov']:.0f} | "
                 f"{r['ocr']['hit']:.0f}/{r['ocr']['gen']:.0f}/{r['ocr']['cov']:.0f} |")
    L.append("")
    L.append("## v2.1 C++ 参考意见所在 hunk 的检视状态\n")
    L.append("| 分组 | " + " | ".join(sorted(set().union(*[set(v) for v in out["hunk_status"].values()]))) + " |")
    L.append("|---|" + "---|" * len(sorted(set().union(*[set(v) for v in out["hunk_status"].values()]))))
    keys = sorted(set().union(*[set(v) for v in out["hunk_status"].values()]))
    for name, sc in out["hunk_status"].items():
        L.append(f"| {name} | " + " | ".join(str(sc.get(k, 0)) for k in keys) + " |")
    L.append("")
    L.append("## 这 6 条大 C++ PR 在旧 v2 review-pi arm2 里的状态\n")
    for k, v in out["old_v2_status"].items():
        L.append(f"- {k}: {v}")
    (HERE / "20261228-hist108-cpp-vs-ocr.md").write_text("\n".join(L) + "\n", encoding="utf-8")

    print(json.dumps({"old_cpp": out["old_cpp"], "new_cpp": {k: {kk: (vv["P"], vv["R"], vv["B"], vv["gen"], vv["hit"], vv["cov"], vv["gt"]) for kk, vv in v.items() if isinstance(vv, dict)} for k, v in out["new_cpp"].items()}, "hunk_status": out["hunk_status"], "old_v2_status": out["old_v2_status"]}, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
