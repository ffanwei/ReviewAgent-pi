#!/usr/bin/env python3
"""Why a reference comment is hit in one review-pi run but missed in the other.

Two generation runs of the same effective configuration on the common PRs:
  A = 2026-12-26 precision run (old 108 subset, re-judged on v2.1 references)
  B = 2026-12-27 precision run (v2.1 runnable set)
For every reference comment covered by exactly one run, this script looks at
what the other run did at that location: did it propose a candidate that
Phase 6 refuted, did it report a finding nearby that the judge did not match,
did it report nothing in the file, and did the coverage ledger reach the hunk.
Offline only: no model or judge calls.
"""
from __future__ import annotations

import collections
import difflib
import glob
import json
import os
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
BENCH = ROOT / "bench" / "reviewAgent-bench"
RUNS = {
    "A": {
        "metrics": ["work/aacr/results/v2_1/rejudge/20261226-p-default-main", "work/aacr/results/v2_1/rejudge/20261226-p-default-small69"],
        "results": ["work/aacr/results/iterF91-108/reviewpi/20261225-phase6-refute-precision-defaultshadow-main",
                    "work/aacr/results/iterF91-108/reviewpi/20261225-p-defaultshadow-small69"],
    },
    "B": {
        "metrics": ["work/aacr/results/v2_1/reviewpi/20261227-p-default"],
        "results": ["work/aacr/results/v2_1/reviewpi/20261227-p-default"],
    },
}
NEAR = 5
TEST_PATH = re.compile(r"(^|/)(test|tests|__tests__|spec|testdata|e2e)/|(_test|\.test|\.spec|_spec)\.|Test\.java$|Tests?\.py$|test_.*\.py$", re.I)


def lp(p) -> str:
    s = str(os.path.abspath(p))
    return "\\\\?\\" + s if os.name == "nt" and not s.startswith("\\\\?\\") else s


def rj(p):
    return json.loads(open(lp(p), encoding="utf-8").read())


def load(run):
    evals, results = {}, {}
    for d in run["metrics"]:
        m = rj(sorted((BENCH / d).glob("metrics_*.json"))[-1])
        evals.update({e["instance_id"]: e for e in m["eval_res"]})
    for d in run["results"]:
        for f in (BENCH / d).glob("*.json"):
            if f.name.startswith("metrics_"):
                continue
            o = rj(f)
            if isinstance(o, dict) and "instance_id" in o:
                results[o["instance_id"]] = o
    return evals, results


def covered(ev):
    out = {}
    for g in ev.get("generated_comments") or []:
        if g.get("hit_new_gt"):
            for x in g.get("matched_gt_indices") or []:
                out.setdefault(x, g)
    return out


def in_range(line, lo, hi, pad=0):
    return line is not None and lo - pad <= line <= hi + pad


def analyze(miss_res, miss_ev, ref):
    """What the missing run did at the reference comment's location."""
    path, lo, hi = ref["path"], int(ref["from_line"]), int(ref["to_line"])
    out = {"test_file": bool(TEST_PATH.search(path)), "findings_in_file": 0, "near_findings": [], "refuted": [], "passed_verdicts_near": 0,
           "tool_calls_on_file": 0, "hunk_status": None, "hunk_cause": None, "sharded": False, "shard_truncated": False}
    ro = miss_res.get("review_output") or []
    near = []
    for item in ro:
        if item.get("file") != path:
            continue
        out["findings_in_file"] += 1
        if in_range(item.get("line"), lo, hi, NEAR):
            near.append(item)
    out["near_findings"] = [{"line": i.get("line"), "title": str(i.get("summary") or "")[:120], "confidence": i.get("confidence")} for i in near]
    if miss_res.get("status") != "ok":
        return out
    audit = rj(miss_res["audit_path"])
    base = os.path.basename(path)
    for v in (audit.get("verification") or {}).get("verdicts", []):
        if v.get("file") != path or not in_range(v.get("line"), lo, hi, NEAR):
            continue
        if v.get("pass"):
            out["passed_verdicts_near"] += 1
        else:
            out["refuted"].append({"line": v.get("line"), "title": str(v.get("title") or "")[:120], "reasonCode": v.get("reasonCode"),
                                   "reason": str(v.get("reason") or "")[:200]})
    for c in audit.get("toolCallLog") or []:
        if base and (base in (c.get("argumentsJson") or "") or base in (c.get("resultSummary") or "")):
            out["tool_calls_on_file"] += 1
    for f in (audit.get("coverage") or {}).get("files") or []:
        if f.get("file") != path:
            continue
        for h in f.get("hunks") or []:
            new = h.get("new") or {}
            start, count = int(new.get("start") or 0), int(new.get("count") or 0)
            if start <= hi and (start + max(count, 1)) >= lo:
                out["hunk_status"], out["hunk_cause"] = h.get("status"), h.get("cause")
    shards = audit.get("shards") or []
    if shards:
        out["sharded"] = True
        for s in shards:
            if path in (s.get("filePaths") or []):
                out["shard_truncated"] = bool(s.get("truncated")) or s.get("complete") is False
    return out


def classify(info):
    if info["refuted"]:
        return "1 提出过候选但被阶段六驳回"
    if info["near_findings"]:
        return "2 同一位置附近报了意见但未被判命中"
    if info["findings_in_file"] > 0:
        return "3 同一文件有意见但不在该位置"
    if info["hunk_status"] == "not-reached":
        return "4a 该文件没有任何意见，且所在代码块未被检视"
    return "4b 该文件没有任何意见，代码块已检视过"


def main():
    data = {k: load(v) for k, v in RUNS.items()}
    common = [i for i in data["A"][0] if i in data["B"][0]]
    rows, gt_total = [], collections.Counter()
    kinds = collections.Counter()
    for iid in common:
        ea, eb = data["A"][0][iid], data["B"][0][iid]
        ca, cb = covered(ea), covered(eb)
        for idx, ref in enumerate(ea.get("comments") or []):
            both = idx in ca and idx in cb
            kinds["both" if both else ("A-only" if idx in ca else ("B-only" if idx in cb else "neither"))] += 1
            if both or (idx not in ca and idx not in cb):
                continue
            hit_run, miss_run = ("A", "B") if idx in ca else ("B", "A")
            g = (ca if idx in ca else cb)[idx]
            info = analyze(data[miss_run][1].get(iid, {}), (data[miss_run][0])[iid], ref)
            hit_note = str(g.get("note") or "")
            sims = []
            miss_res = data[miss_run][1].get(iid, {})
            for item in miss_res.get("review_output") or []:
                if item.get("file") == ref["path"] and in_range(item.get("line"), int(ref["from_line"]), int(ref["to_line"]), NEAR):
                    sims.append(difflib.SequenceMatcher(None, hit_note, str(item.get("summary") or "") + "\n" + str(item.get("description") or "")).ratio())
            rows.append({
                "iid": iid, "gt_index": idx, "hit_run": hit_run, "path": ref["path"], "lines": [ref["from_line"], ref["to_line"]], "side": ref.get("side"),
                "gt": str(ref.get("note") or "")[:220], "hit_finding": {"line": g.get("from_line"), "note": hit_note[:220]},
                "miss_class": classify(info), "miss": info, "max_similarity": round(max(sims), 2) if sims else None,
            })
    out = {"common_prs": len(common), "gt_kinds": dict(kinds), "rows": rows}
    (HERE / "20261228-aacr-v21-single-run-gt-analysis.json").write_text(json.dumps(out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print("common PRs", len(common), "GT kinds", dict(kinds))
    for hit_run in ("A", "B"):
        sub = [r for r in rows if r["hit_run"] == hit_run]
        print(f"\n== 只在 {hit_run} 轮命中的参考意见：{len(sub)} 条（分析另一轮为什么没命中）")
        c = collections.Counter(r["miss_class"] for r in sub)
        for k in sorted(c):
            print(f"   {k:28} {c[k]:3}  ({c[k] / len(sub) * 100:.0f}%)")
        print("   测试文件中的参考意见:", sum(1 for r in sub if r["miss"]["test_file"]))
        near = [r for r in sub if r["miss_class"].startswith("2")]
        print("   类别 2 中，与命中意见文本相似度 ≥0.6 的:", sum(1 for r in near if (r["max_similarity"] or 0) >= 0.6), "/", len(near))
        print("   类别 4 中，模型查看过该文件的工具调用次数中位数:",
              sorted(r["miss"]["tool_calls_on_file"] for r in sub if r["miss_class"].startswith("4"))[len([r for r in sub if r["miss_class"].startswith('4')]) // 2]
              if any(r["miss_class"].startswith("4") for r in sub) else "-")
    allrows = rows
    print("\n全部参考意见中位于测试文件的比例: 单轮命中", round(sum(1 for r in allrows if r['miss']['test_file']) / len(allrows) * 100, 1), "%")
    print("\n== 样例")
    for hit_run in ("A", "B"):
        for cls in sorted({r["miss_class"] for r in rows}):
            ex = [r for r in rows if r["hit_run"] == hit_run and r["miss_class"] == cls][:2]
            for r in ex:
                print(f"\n[{hit_run} 轮命中 | {cls}] {r['iid']}  {r['path']}:{r['lines'][0]}-{r['lines'][1]}")
                print("   GT:", r["gt"][:200].replace("\n", " "))
                print("   命中意见:", r["hit_finding"]["note"][:200].replace("\n", " "))
                m = r["miss"]
                if m["refuted"]:
                    print("   另一轮被驳回的候选:", m["refuted"][0])
                if m["near_findings"]:
                    print("   另一轮附近的意见:", m["near_findings"][0], "文本相似度", r["max_similarity"])


if __name__ == "__main__":
    main()
