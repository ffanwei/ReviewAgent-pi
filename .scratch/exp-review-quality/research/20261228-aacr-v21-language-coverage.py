#!/usr/bin/env python3
"""Why reference comments in C++ and TypeScript PRs are covered less.

Data: AACR default dataset (v2.1 runnable set, 139 PR / 805 reference comments),
review-pi run 2026-12-27 (precision, product defaults) and the OCR v1.14.13 run,
both judged by deepseek-v4-pro.

For every reference comment this script records the main language of its PR,
whether its file is part of the reviewed diff (coverage ledger) or was excluded,
the ledger status of the hunk it points at, and whether each tool covered it.
Offline only: no model or judge calls.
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
RP_DIR = BENCH / "work/aacr/results/v2_1/reviewpi/20261227-p-default"
OCR_DIR = BENCH / "work/aacr/results/v2_1/ocr/20261227-ocr-v1.14.13"
RAW = BENCH / "vendor/aacr-bench/evaluation/benchmark/AACR-Bench/v2.1/positive_samples.json"
TEST_PATH = re.compile(r"(^|/)(test|tests|__tests__|spec|testdata|e2e|testing)/|(_test|\.test|\.spec|_spec)\.|Test\.java$|Tests?\.py$|test_.*\.py$|/test_[^/]*\.(c|cc|cpp|h|hpp)$", re.I)
NON_CODE = re.compile(r"\.(md|txt|json|ya?ml|xml|lock|csv|svg|png|jpg|po|pot|xlf|toml|ini|cfg|proto|snap)$|(^|/)(package-lock\.json|Cargo\.lock|go\.sum|uv\.lock)$", re.I)
SOFT = re.compile(r"\b(test|tests|testing|coverage|comment|comments|doc|docs|document|documentation|typo|naming|rename|rename|constant|magic number|nullable|type hint|typing|annotation|unused|dead code|import|include|header|namespace|format|lint|style)\b", re.I)


def lp(p) -> str:
    s = str(os.path.abspath(p))
    return "\\\\?\\" + s if os.name == "nt" and not s.startswith("\\\\?\\") else s


def rj(p):
    return json.loads(open(lp(p), encoding="utf-8").read())


def covered(evals):
    out = {}
    for iid, ev in evals.items():
        for g in ev.get("generated_comments") or []:
            if g.get("hit_new_gt"):
                for x in g.get("matched_gt_indices") or []:
                    out.setdefault((iid, x), g)
    return out


def main():
    lang = {}
    for s in json.loads(RAW.read_text(encoding="utf-8")):
        m = re.search(r"github\.com/([^/]+/[^/]+)/pull/(\d+)", s.get("githubPrUrl") or "")
        repo = m.group(1) if m else "?"
        for c in (s["source_commit"], s["target_commit"]):
            lang[f"{repo.replace('/', '__')}@{c[:7]}"] = s.get("project_main_language") or "?"
    rp_evals = {e["instance_id"]: e for e in rj(sorted(RP_DIR.glob("metrics_*.json"))[-1])["eval_res"]}
    ocr_evals = {e["instance_id"]: e for e in rj(sorted(OCR_DIR.glob("metrics_*.json"))[-1])["eval_res"]}
    rp_cov, ocr_cov = covered(rp_evals), covered(ocr_evals)
    rows = []
    for f in RP_DIR.glob("*.json"):
        if f.name.startswith("metrics_"):
            continue
        res = rj(f)
        if res.get("status") != "ok":
            continue
        iid = res["instance_id"]
        audit = rj(res["audit_path"])
        cov = audit.get("coverage") or {}
        files = {x.get("file"): x for x in cov.get("files") or []}
        excluded = {x.get("file"): x.get("reason") for x in cov.get("excluded") or [] if isinstance(x, dict)}
        finding_files = {x.get("file") for x in audit.get("findings") or []}
        tools = " ".join(str(c.get("argumentsJson") or "") + str(c.get("resultSummary") or "") for c in audit.get("toolCallLog") or [])
        for idx, ref in enumerate(rp_evals[iid].get("comments") or []):
            path, lo, hi = ref["path"], int(ref["from_line"]), int(ref["to_line"])
            status, cause = None, None
            entry = files.get(path)
            if entry is not None:
                for h in entry.get("hunks") or []:
                    new = h.get("new") or {}
                    start, count = int(new.get("start") or 0), int(new.get("count") or 0)
                    if start <= hi and (start + max(count, 1)) >= lo:
                        status, cause = h.get("status"), h.get("cause")
            base = os.path.basename(path)
            rows.append({
                "iid": iid, "idx": idx, "lang": lang.get(iid, "?"), "path": path, "lines": [lo, hi], "side": ref.get("side"),
                "text": str(ref.get("note") or ""), "in_diff": entry is not None, "excluded": excluded.get(path) if entry is None else None,
                "status": status if entry is not None else "excluded", "cause": cause,
                "test_file": bool(TEST_PATH.search(path)), "non_code": bool(NON_CODE.search(path)),
                "rp": (iid, idx) in rp_cov, "ocr": (iid, idx) in ocr_cov,
                "file_has_finding": path in finding_files,
                "file_touched_by_tool": bool(base) and base in tools,
                "soft": bool(SOFT.search(str(ref.get("note") or "")[:200])),
            })
            rows[-1]["bucket"] = ("文件被过滤掉(" + str(rows[-1]["excluded"]) + ")") if rows[-1]["excluded"] else (
                "文件不在本次检视的 diff 里" if entry is None else (
                "该代码块产出了意见" if status == "candidate" else (
                    "该代码块没有任何检视信号" if status == "not-reached" and cause == "no-signal" else (
                        "模型输出被截断" if cause == "output-truncated" else (
                            "工具调用额度用完" if cause == "budget" else f"代码块状态 {status}({cause})")))))
    out = {"rows": rows}
    (HERE / "20261228-aacr-v21-language-coverage.json").write_text(json.dumps(out, ensure_ascii=False) + "\n", encoding="utf-8")
    groups = {"C++": "C++", "TypeScript": "TypeScript", "JavaScript": "JavaScript", "其他": None}
    for label, want in groups.items():
        rs = [r for r in rows if (lang.get(r["iid"]) == want if want else lang.get(r["iid"]) not in ("C++", "TypeScript", "JavaScript"))]
        if not rs:
            continue
        n = len(rs)
        prs = len({r["iid"] for r in rs})
        print(f"\n===== {label}: {prs} 个 PR，{n} 条参考意见")
        print(f"  review-pi 覆盖 {sum(r['rp'] for r in rs)}（{sum(r['rp'] for r in rs) / n * 100:.0f}%） | OCR 覆盖 {sum(r['ocr'] for r in rs)}（{sum(r['ocr'] for r in rs) / n * 100:.0f}%） | 两者都覆盖 {sum(r['rp'] and r['ocr'] for r in rs)}")
        where = collections.Counter(r["bucket"] for r in rs)
        print("  参考意见所在位置的检视情况:")
        for k, v in where.most_common():
            sub = [r for r in rs if r["bucket"] == k]
            print(f"     {k:34} {v:3}（{v / n * 100:3.0f}%）| review-pi 覆盖 {sum(r['rp'] for r in sub):3} | OCR 覆盖 {sum(r['ocr'] for r in sub):3}")
        print(f"  位于测试文件的参考意见: {sum(r['test_file'] for r in rs)}（{sum(r['test_file'] for r in rs) / n * 100:.0f}%）| 位于非代码文件: {sum(r['non_code'] for r in rs)} | 提到测试、文档、命名、类型、格式等词的: {sum(r['soft'] for r in rs)}（{sum(r['soft'] for r in rs) / n * 100:.0f}%）")
        unc = [r for r in rs if not r["rp"]]
        print(f"  review-pi 未覆盖的 {len(unc)} 条里: 文件有任何意见的 {sum(r['file_has_finding'] for r in unc)}，文件被工具查看过的 {sum(r['file_touched_by_tool'] for r in unc)}，被 OCR 覆盖的 {sum(r['ocr'] for r in unc)}")
    print("\n===== 样例：review-pi 未覆盖、所在文件没有任何意见的参考意见")
    for label in ("C++", "TypeScript"):
        rs = [r for r in rows if lang.get(r["iid"]) == label and not r["rp"] and not r["file_has_finding"] and not r["non_code"]]
        print(f"  -- {label}（{len(rs)} 条，列前 8 条）")
        for r in rs[:8]:
            print(f"     {r['iid']} {r['path'].split('/')[-1]}:{r['lines'][0]}  {r['text'][:150]}")
    print("\n===== 样例：review-pi 未覆盖、但所在文件有意见的参考意见")
    for label in ("C++", "TypeScript"):
        rs = [r for r in rows if lang.get(r["iid"]) == label and not r["rp"] and r["file_has_finding"]]
        print(f"  -- {label}（{len(rs)} 条，列前 6 条）")
        for r in rs[:6]:
            print(f"     {r['iid']} {r['path'].split('/')[-1]}:{r['lines'][0]}  {r['text'][:150]}")


if __name__ == "__main__":
    main()
