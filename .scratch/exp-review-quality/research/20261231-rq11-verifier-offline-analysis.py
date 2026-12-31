#!/usr/bin/env python3
"""RQ-11 offline analysis: Phase 6 verifier + repair verifier rejection/value/stability.

No model or judge calls. Reads existing AACR full139 3-round and target12 audits/judge metrics.
"""
from __future__ import annotations
import collections, glob, json, re, sys
from pathlib import Path

sys.stdout.reconfigure(encoding="utf-8")
HERE = Path(__file__).resolve().parent
BENCH = HERE.parents[2] / "bench/reviewAgent-bench"

FULL = [(r, f"work/aacr/results/v2_1/reviewpi/20261230-p-official-flash-skiptest-c5-r{r}",
         f"results/2026-12-30-aacr-v21-official-flash-3rounds/metrics-round-{r}-unfiltered-deepseek-v4-pro.json") for r in (1, 2, 3)]
TARGET = [(r, f"work/aacr/results/v2_1/reviewpi/20261231-rq10-target12-gateway-r{r}") for r in (1, 2, 3)]
TARGET_TOOL = ("toolver", "work/aacr/results/v2_1/reviewpi/20261231-rq10-toolverify-target12-gateway-r3")

def norm(s): return re.sub(r"\s+", "", str(s or "")).lower()
def bigrams(s): return {s[i:i+2] for i in range(len(s)-1)} or {s}
def jac(a, b):
    A, B = bigrams(norm(a)), bigrams(norm(b))
    return len(A & B) / len(A | B) if A | B else 0.0

def load_round(root, metric_file=None):
    ev = {}
    mf = None
    if metric_file is not None:
        mf = BENCH / metric_file
    else:
        cands = sorted(glob.glob(str(BENCH / root / "metrics_claude_*.json")))
        if cands:
            mf = Path(cands[-1])
    if mf is not None:
        m = json.load(open(mf, encoding="utf-8"))
        ev = {e["instance_id"]: e for e in m.get("eval_res") or []}
    rows = []; tasks = []
    for af in glob.glob(str(BENCH / root / ".reviewpi/tasks/*/audit/*.json")):
        a = json.load(open(af, encoding="utf-8"))
        iid = a.get("caseId")
        v = a.get("verification") or {}
        comments = (ev.get(iid) or {}).get("comments") or []
        for x in v.get("verdicts") or []:
            line = x.get("line")
            hit = near = False
            for c in comments:
                if c.get("path") != x.get("file"):
                    continue
                lo = c.get("from_line")
                hi = c.get("to_line") or lo
                if lo is None or line is None:
                    continue
                if lo <= line <= hi: hit = True
                if lo - 5 <= line <= hi + 5: near = True
            rows.append({
                "iid": iid, "id": x.get("id"), "file": x.get("file"), "line": line,
                "title": x.get("title"), "severity": x.get("severity"), "category": x.get("category"),
                "rule": x.get("rule"), "pass": bool(x.get("pass")),
                "reasonCode": x.get("reasonCode") or "none",
                "depth": x.get("verificationDepth") or "none",
                "gt_hit": hit, "gt_near": near,
            })
        cr = a.get("coverageRepair") or {}
        rv = cr.get("verification") or {}
        tasks.append({
            "iid": iid,
            "candidates": cr.get("candidates") or 0,
            "accepted": cr.get("acceptedFindings") or 0,
            "rejected": cr.get("rejectedCandidates") or 0,
            "rv_accepted": rv.get("accepted") or 0,
            "rv_rejected": rv.get("rejected") or 0,
            "rv_failed": rv.get("failedRequests") or 0,
            "rv_unverified": rv.get("unverified") or 0,
            "rv_toolCalls": rv.get("toolCalls") or 0,
            "rv_usage": rv.get("usage") or {},
            "budgetExhausted": bool(v.get("budgetExhausted")),
            "contextTruncated": bool(v.get("contextTruncated")),
        })
    return rows, tasks

def summarize(rows, tasks):
    c = collections.Counter(); rc = collections.Counter(); depth = collections.Counter()
    for x in rows:
        c["total"] += 1
        c["pass" if x["pass"] else "fail"] += 1
        if not x["pass"]: rc[x["reasonCode"]] += 1
        depth[x["depth"]] += 1
        if x["pass"]:
            c["pass_gt_hit"] += x["gt_hit"]; c["pass_gt_near"] += x["gt_near"]
        else:
            c["fail_gt_hit"] += x["gt_hit"]; c["fail_gt_near"] += x["gt_near"]
    t = collections.Counter()
    for x in tasks:
        for k in ("candidates", "accepted", "rejected", "rv_accepted", "rv_rejected", "rv_failed", "rv_unverified", "rv_toolCalls"):
            t[k] += x[k]
        for k, v in (x.get("rv_usage") or {}).items():
            if isinstance(v, (int, float)): t["usage_" + k] += v
        t["tasks"] += 1
        t["budgetExhausted"] += int(x["budgetExhausted"])
        t["contextTruncated"] += int(x["contextTruncated"])
    return {"verdicts": dict(c), "reasonCodes": dict(rc), "depth": dict(depth), "repair": dict(t)}

def flips(rows_by_round):
    """Cross-round candidate matching: same iid+file, title bigram Jaccard >= 0.5."""
    flat = []
    for r, rows in rows_by_round:
        for x in rows:
            flat.append({**x, "round": r})
    used = set(); pairs = []; flip_rows = []
    for i, a in enumerate(flat):
        if i in used: continue
        for j in range(i + 1, len(flat)):
            if j in used: continue
            b = flat[j]
            if a["round"] == b["round"] or a["iid"] != b["iid"] or a["file"] != b["file"]: continue
            if jac(a["title"], b["title"]) >= 0.5:
                used.add(j); pairs.append((a, b))
                if a["pass"] != b["pass"]: flip_rows.append((a, b))
                break
    return {"pairs": len(pairs), "flips": len(flip_rows), "flip_rate": round(len(flip_rows) / len(pairs) * 100, 1) if pairs else 0.0,
            "examples": [{"iid": a["iid"], "file": a["file"], "line": a["line"],
                          "r1": a["round"], "p1": a["pass"], "rc1": a["reasonCode"],
                          "r2": b["round"], "p2": b["pass"], "rc2": b["reasonCode"],
                          "title_a": str(a["title"] or "")[:100], "title_b": str(b["title"] or "")[:100]}
                         for a, b in flip_rows[:10]]}

def main():
    out = {"full139": {"rounds": {}, "totals": {}}, "target12": {"rounds": {}, "totals": {}}, "target12_tool": {}}
    full_rows = []
    for r, root, mf in FULL:
        rows, tasks = load_round(root, mf)
        full_rows.append((r, rows))
        out["full139"]["rounds"][str(r)] = summarize(rows, tasks)
    # totals
    all_rows = [x for _, rows in full_rows for x in rows]
    # need tasks combined; reload summary aggregated by combining dicts
    total = collections.Counter()
    for r in out["full139"]["rounds"].values():
        for sec in ("verdicts", "reasonCodes", "depth", "repair"):
            total.update(r[sec])
    out["full139"]["totals"] = dict(total)
    out["full139"]["flips"] = flips(full_rows)

    trows = []
    for r, root in TARGET:
        rows, tasks = load_round(root)
        trows.append((r, rows))
        out["target12"]["rounds"][str(r)] = summarize(rows, tasks)
    out["target12"]["flips"] = flips(trows)
    tr, tt = load_round(TARGET_TOOL[1])
    out["target12_tool"] = summarize(tr, tt)

    (HERE / "20261231-rq11-verifier-offline-analysis.json").write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")

    L = []
    L.append("# RQ-11 验证器离线分析（2026-12-31）\n\n")
    L.append("数据：2026-12-30 官方 DeepSeek flash full139 三轮 + RQ-10 target12 三轮/工具验证器 r3；纯离线重放 audits 与已有 judge metrics，不调用模型/judge。GT 位置重叠是 `path + 行号` 代理，不是判官命中。\n\n")
    def line_sec(title, obj):
        v = obj["verdicts"]; p = v.get("pass", 0); f = v.get("fail", 0); total = v.get("total", 0)
        L.append(f"{title}: verdicts {total}，pass {p}，fail {f}（{f/total*100:.1f}%）；"
                 f"pass GT 精确位置重叠 {obj['verdicts'].get('pass_gt_hit',0)}/{p} ({obj['verdicts'].get('pass_gt_hit',0)/max(1,p)*100:.1f}%)，"
                 f"fail GT 精确位置重叠 {obj['verdicts'].get('fail_gt_hit',0)}/{f} ({obj['verdicts'].get('fail_gt_hit',0)/max(1,f)*100:.1f}%)；"
                 f"depth={obj['depth']}；reasonCode={obj['reasonCodes']}\n\n")
    L.append("## 1. 阶段六（主检视）验证器\n\n")
    for r in ("1", "2", "3"):
        line_sec(f"full139 r{r}", out["full139"]["rounds"][r])
    fl = out["full139"]["flips"]
    L.append(f"- 跨轮候选匹配（同 iid+file，标题 bigram Jaccard≥0.5）：匹配 {fl['pairs']} 对，判定翻转 {fl['flips']} 对（{fl['flip_rate']}%）。\n")
    for ex in fl["examples"][:5]:
        L.append(f"  - {ex['iid']} {ex['file']}:{ex['line']} r{ex['r1']} pass={ex['p1']}({ex['rc1']}) vs r{ex['r2']} pass={ex['p2']}({ex['rc2']}) — {ex['title_a'][:60]}\n")
    L.append("\n## 2. 补漏验证器（coverageRepair.verification）\n\n")
    for r in ("1", "2", "3"):
        rep = out["full139"]["rounds"][r]["repair"]
        cand = rep.get("candidates", 0); acc = rep.get("accepted", 0); rv_acc = rep.get("rv_accepted", 0); rv_rej = rep.get("rv_rejected", 0)
        L.append(f"- full139 r{r}: 补漏候选 {cand}，采纳 {acc}（{acc/max(1,cand)*100:.1f}%）；rv accepted {rv_acc} / rejected {rv_rej} / failed {rep.get('rv_failed',0)} / unverified {rep.get('rv_unverified',0)}\n")
    L.append("\n## 3. target12 对照（base 三轮 vs 工具验证器 r3）\n\n")
    for r in ("1", "2", "3"):
        line_sec(f"target12 base r{r}", out["target12"]["rounds"][r])
        rep = out["target12"]["rounds"][r]["repair"]
        L.append(f"  - 补漏候选 {rep.get('candidates',0)}，采纳 {rep.get('accepted',0)}（{rep.get('accepted',0)/max(1,rep.get('candidates',0))*100:.1f}%），rv rejected {rep.get('rv_rejected',0)}，rv failed {rep.get('rv_failed',0)}\n")
    tf = out["target12"]["flips"]
    L.append(f"- target12 跨轮匹配 {tf['pairs']} 对，翻转 {tf['flips']} 对（{tf['flip_rate']}%）。\n\n")
    line_sec("target12 工具验证器 r3", out["target12_tool"])
    rep = out["target12_tool"]["repair"]
    L.append(f"  - 补漏候选 {rep.get('candidates',0)}，采纳 {rep.get('accepted',0)}（{rep.get('accepted',0)/max(1,rep.get('candidates',0))*100:.1f}%），rv toolCalls {rep.get('rv_toolCalls',0)}，rv usage input {rep.get('usage_inputTokens',0)} output {rep.get('usage_outputTokens',0)} cacheRead {rep.get('usage_cacheReadTokens',0)}\n")
    L.append("\n## 4. 初步发现\n\n")
    L.append("1. **阶段六驳回率约 9.3%**（2893 verdicts：2623 pass / 270 fail）；GT 位置重叠：pass 988/2623=37.7%、fail 104/270=38.5%，几乎相同，位置代理显示阶段六驳回缺乏区分度。reasonCode 合计：wrong_claim 107、not_introduced 69、impossible_failure_path 51、out_of_hunk 36、evidence_insufficient 7；跨轮同候选翻转 13/203（6.4%）。\n")
    L.append("2. **补漏验证器拒绝率远高于阶段六**：full139 三轮候选 633 / 采纳 113（17.9%），rv rejected 520（82.1%），failed 0；target12 base 接受率约 12.6%。补漏验证器只读 hunk、不能查上下文且要求“不需要未给出的上下文就能成立”，解释其高拒绝率。\n")
    L.append("3. **工具开关实验（target12 r3）没有提高接受率**（13/121=10.7%），toolCalls 611、验证器 usage≈2.99M，成本上升 15.7%；结论是工具不是主要瓶颈。\n")
    L.append("4. 限制：补漏验证器的逐候选 verdict 理由未持久化到 audit，只能看 aggregate accepted/rejected；本次 GT 重叠是位置代理，非判官标注；若需精确“驳回价值”需对驳回候选补 judge 或补 audit verdicts。\n")
    L.append("5. 下一步：稳定阶段六验证器（固定/校准 reasonCode 标准、翻转复核、阈值/多轮策略）+ 让补漏验证器与阶段六共享判定口径；再决定驳回候选降权保留/shadow，而不是直接丢。\n")
    (HERE / "20261231-rq11-verifier-offline-analysis.md").write_text("".join(L), encoding="utf-8")
    print("wrote", HERE / "20261231-rq11-verifier-offline-analysis.md")

if __name__ == "__main__":
    main()
