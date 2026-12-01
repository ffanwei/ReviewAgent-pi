"""离线用 reviews_tips_zh.json 口径重算 matched-108 的 P/R/B。

不重新调用判官：把每轮 metrics 的逐条生成评论按 finding id 过滤到 tips 实际包含
的 finding，再重放「命中新 GT」规则。前提：同一 finding 的判官匹配记录在 tips
投影下不变（tips 是 finding 的展示投影）。

用法：PYTHONIOENCODING=utf-8 python .scratch/exp-context-impact/analyze_tips_metrics.py
"""
import glob
import json
import os
from collections import Counter

RUN = ("D:/Project/bench/aacr-bench/evaluation/results/iterF91-108/"
       "reviewpi/20261201-noextra-think-matched-108")
TASKS = RUN + "/.reviewpi/tasks"
ROUND_PATHS = [glob.glob(RUN + "/metrics_claude_*_round_%d.json" % r)[0] for r in (1, 2, 3)]
ROUNDS = [json.load(open(p, encoding="utf-8")) for p in ROUND_PATHS]


def norm(s):
    return " ".join((s or "").split())


def finding_note(f):
    return (f.get("title") or "").strip() + "\n" + (f.get("description") or "").strip()


def load_tips_ids(inst):
    p = os.path.join(TASKS, inst, "runs", "reviews_tips_zh.json")
    if not os.path.exists(p):
        return set()
    doc = json.load(open(p, encoding="utf-8"))
    ids = set()
    for group in doc:
        for tip in group.get("reviewTips", []):
            if tip.get("id"):
                ids.add(tip["id"])
    return ids


def load_reviews_all(inst):
    p = os.path.join(TASKS, inst, "runs", "reviews_all.json")
    if not os.path.exists(p):
        return []
    return json.load(open(p, encoding="utf-8")).get("findings", [])


def f1(p, r):
    return round(2 * p * r / (p + r), 3) if (p + r) > 0 else 0.0


total_expected = 0
orig = []
tips = []
map_unmatched = Counter()
dup_keys = 0

for ri, R in enumerate(ROUNDS):
    gen_notes = 0
    hits = 0
    covered = 0
    expected = 0
    for item in R["eval_res"]:
        inst = item["instance_id"]
        gts = item.get("comments", [])
        expected += len(gts)
        findings = load_reviews_all(inst)
        # id by exact note key
        by_note = {}
        for f in findings:
            k = (f.get("file"), f.get("line"), norm(finding_note(f)))
            if k in by_note:
                dup_keys += 1
            by_note[k] = f.get("id")
        tip_ids = load_tips_ids(inst)
        kept = []
        for gc in item.get("generated_comments", []):
            k = (gc.get("path"), gc.get("from_line"), norm(gc.get("note")))
            fid = by_note.get(k)
            if fid is None:
                map_unmatched[inst] += 1
                # conservative: keep with synthetic id so it counts as generated/no-match
                kept.append((None, gc))
            elif fid in tip_ids:
                kept.append((fid, gc))
        cov = set()
        for fid, gc in kept:
            idx = set(gc.get("matched_gt_indices") or [])
            new = idx - cov
            if new:
                hits += 1
            cov |= idx
        gen_notes += len(kept)
        covered += len(cov)
    p = round(hits / gen_notes, 3) if gen_notes else 0.0
    r = round(covered / expected, 3) if expected else 0.0
    tips.append({"round": ri + 1, "generated": gen_notes, "hits": hits,
                 "covered": covered, "expected": expected,
                 "P": p, "R": r, "B": f1(p, r)})
    s = R["summary"]
    orig.append({"round": ri + 1, "generated": s["generated_notes"],
                 "hits": s["matched_generated_notes"],
                 "covered": s["matched_file_semantic_notes"],
                 "expected": s["expected_notes"],
                 "P": s["file_semantic_match_rate"],
                 "R": s["file_semantic_recall_rate"],
                 "B": s["balanced_score"]})

print("== original (reviews_all) ==")
for x in orig:
    print(x)
print("\n== tips projection ==")
for x in tips:
    print(x)

def avg(rows, k):
    return round(sum(x[k] for x in rows) / len(rows), 4)

print("\n== average ==")
print("reviews_all:", {"P": avg(orig, "P"), "R": avg(orig, "R"), "B": avg(orig, "B"),
                       "generated": avg(orig, "generated"), "covered": avg(orig, "covered")})
print("tips       :", {"P": avg(tips, "P"), "R": avg(tips, "R"), "B": avg(tips, "B"),
                       "generated": avg(tips, "generated"), "covered": avg(tips, "covered")})
print("\nmap unmatched generated comments:", sum(map_unmatched.values()), "duplicate note keys:", dup_keys)
