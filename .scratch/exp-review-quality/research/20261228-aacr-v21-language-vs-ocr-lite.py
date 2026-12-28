#!/usr/bin/env python3
"""AACR v2.1 runnable (139 PR / 805 GT): per-language review-pi vs OCR,
and the lite-mode breakdown (which PRs ran lite, lite vs full by language).
Offline only from existing result JSONs / judge metrics / audits.

lite detection: top-level audit.lite (single-pass) or any shard audit
audit/shards/s*/run-*/*.json with .lite (sharded run).
"""
from __future__ import annotations

import collections
import glob
import json
import os
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
BENCH = ROOT / "bench/reviewAgent-bench"
RAW = BENCH / "vendor/aacr-bench/evaluation/benchmark/AACR-Bench/v2.1/positive_samples.json"
RP_DIR = BENCH / "work/aacr/results/v2_1/reviewpi/20261227-p-default"
RP_METRICS = RP_DIR / "metrics_claude_20261227_175115.json"
OCR_METRICS = BENCH / "work/aacr/results/v2_1/ocr/20261227-ocr-v1.14.13/metrics_ocr_20261228_131404.json"


def rj(p):
    return json.loads(Path(p).read_text(encoding="utf-8"))


def load_eval(p):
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


def score(keys, d):
    keys = [k for k in keys if k in d]
    g = sum(d[k]["gen"] for k in keys)
    h = sum(d[k]["hit"] for k in keys)
    c = sum(d[k]["cov"] for k in keys)
    t = sum(d[k]["gt"] for k in keys)
    p = h / g if g else 0.0
    r = c / t if t else 0.0
    return {"n": len(keys), "gen": g, "hit": h, "cov": c, "gt": t,
            "P": round(p * 100, 1), "R": round(r * 100, 1), "B": round(100 * 2 * p * r / (p + r), 1) if p + r else 0.0}


def lite_info(iid: str) -> dict:
    p = RP_DIR / f"{iid}.json"
    if not p.exists():
        return {"lite": False}
    j = rj(p)
    ap = j.get("audit_path")
    if not ap or not os.path.exists(ap):
        return {"lite": False}
    a = rj(ap)
    out = {"lite": bool(a.get("lite")), "trigger": (a.get("lite") or {}).get("trigger"),
           "shards": len(a.get("shards") or []), "trunc": a.get("truncationReasons") or []}
    if not out["lite"]:
        for f in sorted(glob.glob(os.path.join(os.path.dirname(ap), "shards", "s*", "run-*", "*.json"))):
            sa = rj(f)
            if sa.get("lite"):
                out["lite"] = True
                out["trigger"] = sa["lite"].get("trigger")
                break
    return out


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

    rp = load_eval(RP_METRICS)
    ocr = load_eval(OCR_METRICS)
    ids = sorted(k for k in rp if k in ocr and lang.get(k))
    lite = {k: lite_info(k) for k in ids}
    lite_ids = [k for k in ids if lite[k]["lite"]]

    out = {"total": {}, "by_language": [], "lite_prs": [], "lite_vs_full": {}}
    out["total"] = {"rp": score(ids, rp), "ocr": score(ids, ocr),
                    "lite_prs": len(lite_ids)}
    by = collections.defaultdict(list)
    for k in ids:
        by[lang[k]].append(k)
    for lg in sorted(by, key=lambda l: -sum(rp[k]["gt"] for k in by[l])):
        ks = by[lg]
        r, o = score(ks, rp), score(ks, ocr)
        lk = [k for k in ks if lite[k]["lite"]]
        fk = [k for k in ks if not lite[k]["lite"]]
        out["by_language"].append({
            "language": lg, "pr": len(ks), "gt": r["gt"], "lite_prs": len(lk),
            "rp": r, "ocr": o, "dB": round(r["B"] - o["B"], 1),
            "lite": {"rp": score(lk, rp), "ocr": score(lk, ocr)} if lk else None,
            "full": {"rp": score(fk, rp), "ocr": score(fk, ocr)},
        })
    for k in lite_ids:
        out["lite_prs"].append({"iid": k, "language": lang[k], "change_line_count": (meta.get(k) or {}).get("change_line_count"),
                                "trigger": lite[k]["trigger"], "rp": rp[k], "ocr": ocr[k]})
    full_ids = [k for k in ids if not lite[k]["lite"]]
    out["lite_vs_full"] = {"lite": {"rp": score(lite_ids, rp), "ocr": score(lite_ids, ocr)},
                           "full": {"rp": score(full_ids, rp), "ocr": score(full_ids, ocr)}}

    (HERE / "20261228-aacr-v21-language-vs-ocr-lite.json").write_text(
        json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")

    L = ["# AACR v2.1 runnable（139 PR / 805 GT）：按语言 review-pi vs OCR + lite 拆分\n",
         "数据：2026-12-27 precision 档默认配置 run（`20261227-p-default`）与 OCR v1.14.13 run（`20261227-ocr-v1.14.13`），"
         "共同 139 PR / 805 GT，judge deepseek-v4-pro 单轮。离线重算，无重跑。\n"]
    t = out["total"]
    L.append(f"总体：review-pi {t['rp']['P']:.1f}/{t['rp']['R']:.1f}/{t['rp']['B']:.1f} vs OCR "
             f"{t['ocr']['P']:.1f}/{t['ocr']['R']:.1f}/{t['ocr']['B']:.1f}（B {t['rp']['B']-t['ocr']['B']:+.1f}pp）；"
             f"lite 触发 {t['lite_prs']} / 139 PR。\n")
    L.append("| 语言 | PR | GT | lite PR | review-pi P/R/B | OCR P/R/B | ΔB(rp−ocr) |")
    L.append("|---|---:|---:|---:|---|---|---:|")
    for row in out["by_language"]:
        r, o = row["rp"], row["ocr"]
        L.append(f"| {row['language']} | {row['pr']} | {row['gt']} | {row['lite_prs']} | "
                 f"{r['P']:.1f}/{r['R']:.1f}/{r['B']:.1f} | {o['P']:.1f}/{o['R']:.1f}/{o['B']:.1f} | {row['dB']:+.1f} |")
    L.append("")
    L.append("## lite vs full（全语言合计 + 有 lite 的语言）\n")
    L.append("| 分组 | PR | GT | review-pi P/R/B | OCR P/R/B |")
    L.append("|---|---:|---:|---|---|")
    for name, g in (("lite", out["lite_vs_full"]["lite"]), ("full", out["lite_vs_full"]["full"])):
        r, o = g["rp"], g["ocr"]
        L.append(f"| {name} | {r['n']} | {r['gt']} | {r['P']:.1f}/{r['R']:.1f}/{r['B']:.1f} | {o['P']:.1f}/{o['R']:.1f}/{o['B']:.1f} |")
    L.append("")
    for lg in ("C++", "Go", "C"):
        row = next(x for x in out["by_language"] if x["language"] == lg)
        if row["lite"]:
            lr, lo = row["lite"]["rp"], row["lite"]["ocr"]
            fr, fo = row["full"]["rp"], row["full"]["ocr"]
            L.append(f"- {lg}：lite {lr['n']} PR/{lr['gt']} GT → RP {lr['P']:.1f}/{lr['R']:.1f}/{lr['B']:.1f} vs OCR "
                     f"{lo['P']:.1f}/{lo['R']:.1f}/{lo['B']:.1f}；full {fr['n']} PR/{fr['gt']} GT → RP "
                     f"{fr['P']:.1f}/{fr['R']:.1f}/{fr['B']:.1f} vs OCR {fo['P']:.1f}/{fo['R']:.1f}/{fo['B']:.1f}")
    L.append("")
    L.append("## lite PR 明细\n")
    L.append("| PR | 语言 | 变更行 | 触发 | RP 命/生/覆 | OCR 命/生/覆 |")
    L.append("|---|---|---:|---|---|---|")
    for r in out["lite_prs"]:
        a, b = r["rp"], r["ocr"]
        L.append(f"| {r['iid']} | {r['language']} | {r['change_line_count']} | {r['trigger']} | "
                 f"{a['hit']}/{a['gen']}/{a['cov']} | {b['hit']}/{b['gen']}/{b['cov']} |")
    L.append("")
    L.append("lite 触发规则：`limits.lite.mode=auto`，`dispatchFiles > 20` 触发（`minChangedLines=0` 不按行数触发）；"
             "lite 跳过 Phase 1–4、只跑 Phase 5/6、固定 1 轮，且用 lite 工具预算（约 48 calls/片 vs fullShard 64）。")
    (HERE / "20261228-aacr-v21-language-vs-ocr-lite.md").write_text("\n".join(L) + "\n", encoding="utf-8")
    print(json.dumps({"total": t, "lite_vs_full": out["lite_vs_full"], "lite_prs": out["lite_prs"]}, ensure_ascii=False, indent=1))
    for row in out["by_language"]:
        print(row["language"], row["pr"], row["gt"], "lite", row["lite_prs"], "rp", row["rp"]["P"], row["rp"]["R"], row["rp"]["B"], "ocr", row["ocr"]["P"], row["ocr"]["R"], row["ocr"]["B"], "dB", row["dB"])


if __name__ == "__main__":
    main()
