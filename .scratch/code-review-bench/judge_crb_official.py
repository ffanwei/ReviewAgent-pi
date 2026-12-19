"""Re-score the 30-PR diffOnly run with CRB official step3 matching semantics.

Differences from judge_crb.py:
- full golden x candidate matrix (no break at first match)
- TP counts matched golden comments, not matched findings
- FP = candidates that matched no golden at all
- profile scoring follows offline/analysis/score_profiles.py:
  P = tp_in_profile / (tp_in_profile + fp_all), R = tp_in_profile / golden_in_profile

No semantic candidate dedup (step2_5) is applied; each review-pi finding is one candidate.
Usage:
  python judge_crb_official.py --model deepseek-v4-pro
  python judge_crb_official.py --model glm-5.3-flash
  python judge_crb_official.py --model MiniMax-M3.1-Flash
Judge calls are cached per model so reruns are free.
"""
from __future__ import annotations

import argparse
import concurrent.futures
import glob
import json
import os
import re
import sys
import threading
import time

from dotenv import load_dotenv
from openai import OpenAI

sys.stdout.reconfigure(encoding="utf-8")

ROOT = "D:/Project/ReviewAgent-pi"
BENCH = f"{ROOT}/.scratch/code-review-bench"
RESULTS = f"{BENCH}/results"
GOLDEN = "D:/Project/bench/code-review-benchmark/offline/golden_comments"
EVAL = "D:/Project/bench/aacr-bench/evaluation"

PROMPT = """You are evaluating AI code review tools.
Determine if the candidate issue matches the golden (expected) comment.

Golden Comment (the issue we're looking for):
{golden_comment}

Candidate Issue (from the tool's review):
{candidate}

Instructions:
- Determine if the candidate identifies the SAME underlying issue as the golden comment
- Accept semantic matches - different wording is fine if it's the same problem
- Focus on whether they point to the same bug, concern, or code issue

Respond with ONLY a JSON object:
{{"reasoning": "brief explanation", "match": true/false, "confidence": 0.0-1.0}}"""

PROFILES = {
    "strict": {"bug", "security", "concurrency", "data", "api"},
    "core": {"bug", "security", "concurrency", "data", "api", "perf", "test_gap", "doc_defect"},
    "all": {"bug", "security", "concurrency", "data", "api", "perf", "test_gap", "doc_defect", "style", "speculative"},
}

_lock = threading.Lock()


def load_golden() -> dict[str, list[dict]]:
    out: dict[str, list[dict]] = {}
    for p in glob.glob(GOLDEN + "/*.json"):
        for e in json.load(open(p, encoding="utf-8")):
            url = e.get("original_url") or e.get("url")
            out[url] = e.get("comments") or []
    return out


def parse_json(text: str) -> dict:
    text = text.strip()
    m = re.search(r"\{.*\}", text, re.S)
    if not m:
        return {}
    try:
        return json.loads(m.group(0))
    except Exception:
        return {}


def candidate_text(f: dict) -> str:
    title = str(f.get("title") or "").strip()
    desc = str(f.get("description") or "").strip()
    tips = (f.get("tips") or {}).get("review") or ""
    return "\n".join(x for x in (title, desc, tips) if x)


def fbeta(p: float, r: float, beta: float) -> float:
    b2 = beta * beta
    den = b2 * p + r
    return (1 + b2) * p * r / den if den else 0.0


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--model", default=os.getenv("JUDGE_MODEL", "deepseek-v4-pro"))
    parser.add_argument("--concurrency", type=int, default=6)
    parser.add_argument("--results-dir", default=RESULTS)
    parser.add_argument("--tag", default="")
    args = parser.parse_args()
    suffix = f"_{args.tag}" if args.tag else ""

    load_dotenv(os.path.join(EVAL, ".env"))
    client = OpenAI(base_url=os.getenv("JUDGE_BASE_URL"), api_key=os.getenv("JUDGE_API_KEY"))
    model = args.model
    tag = re.sub(r"[^A-Za-z0-9_.-]", "_", model)
    cache_path = f"{BENCH}/judge_official_cache_{tag}{suffix}.json"
    out_path = f"{BENCH}/judge_official_summary_{tag}{suffix}.json"
    print(f"judge model: {model}", flush=True)
    golden = load_golden()
    cache: dict[str, dict] = {}
    if os.path.exists(cache_path):
        cache = json.load(open(cache_path, encoding="utf-8"))
    print(f"cache entries: {len(cache)} -> {cache_path}", flush=True)

    items = []
    tasks = []
    for path in sorted(glob.glob(args.results_dir + "/*.json")):
        payload = json.load(open(path, encoding="utf-8"))
        url = payload.get("url")
        gcs = golden.get(url) or []
        findings = payload.get("findings") or []
        items.append((payload, gcs, findings))
        for gi, gc in enumerate(gcs):
            for fi, f in enumerate(findings):
                key = f"{payload['instance_id']}||{gi}||{fi}"
                if key not in cache:
                    tasks.append((key, gc.get("comment", ""), candidate_text(f)))

    print(f"instances={len(items)} pairs={sum(len(g)*len(f) for _, g, f in items)} to_judge={len(tasks)}", flush=True)

    def judge_one(task: tuple[str, str, str]) -> tuple[str, dict]:
        key, gc, cand = task
        last = None
        for attempt in range(4):
            try:
                resp = client.chat.completions.create(
                    model=model,
                    temperature=0,
                    messages=[{"role": "user", "content": PROMPT.format(golden_comment=gc, candidate=cand)}],
                )
                parsed = parse_json(resp.choices[0].message.content or "")
                if "match" not in parsed:
                    raise ValueError(f"unparseable judge output: {(resp.choices[0].message.content or '')[:200]}")
                return key, {
                    "match": bool(parsed.get("match")),
                    "confidence": parsed.get("confidence", 0),
                    "reasoning": parsed.get("reasoning", ""),
                }
            except Exception as e:  # retry transient API/parse failures
                last = e
                time.sleep(1.5 * (attempt + 1))
        raise RuntimeError(f"judge failed for {key}: {last}")

    done = 0
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.concurrency) as ex:
        futures = [ex.submit(judge_one, t) for t in tasks]
        for fut in concurrent.futures.as_completed(futures):
            key, result = fut.result()
            with _lock:
                cache[key] = result
                done += 1
                if done % 40 == 0:
                    json.dump(cache, open(cache_path, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
                    print(f"judged {done}/{len(tasks)}", flush=True)
    json.dump(cache, open(cache_path, "w", encoding="utf-8"), ensure_ascii=False, indent=1)

    per_instance = []
    totals = {name: {"tp": 0, "fp": 0, "fn": 0} for name in PROFILES}
    for payload, gcs, findings in items:
        iid = payload["instance_id"]
        cand_matched = [False] * len(findings)
        golden_matched = [False] * len(gcs)
        for gi in range(len(gcs)):
            for fi in range(len(findings)):
                r = cache[f"{iid}||{gi}||{fi}"]
                if r["match"]:
                    cand_matched[fi] = True
                    golden_matched[gi] = True
        fp = sum(1 for m in cand_matched if not m)
        row = {
            "instance_id": iid,
            "files": payload.get("files"),
            "findings": len(findings),
            "golden": len(gcs),
            "matched_golden": sum(golden_matched),
            "matched_findings": sum(cand_matched),
            "fp": fp,
            "profiles": {},
        }
        for name, cats in PROFILES.items():
            tp_in = sum(1 for gi, gc in enumerate(gcs) if golden_matched[gi] and gc.get("category") in cats)
            fn_in = sum(1 for gi, gc in enumerate(gcs) if gc.get("category") in cats and not golden_matched[gi])
            totals[name]["tp"] += tp_in
            totals[name]["fp"] += fp
            totals[name]["fn"] += fn_in
            p = tp_in / (tp_in + fp) if tp_in + fp else 0.0
            r = tp_in / (tp_in + fn_in) if tp_in + fn_in else 0.0
            row["profiles"][name] = {
                "p": p, "r": r, "f1": fbeta(p, r, 1), "f2": fbeta(p, r, 2),
                "tp": tp_in, "fp": fp, "fn": fn_in,
            }
        per_instance.append(row)

    summary = {"judge_model": model, "instances": len(items), "profiles": {}}
    print()
    print(f"{'profile':8} {'P':>7} {'R':>7} {'F1':>7} {'F2':>7}  {'TP':>4} {'FP':>4} {'FN':>4}")
    for name in ("all", "core", "strict"):
        t = totals[name]
        p = t["tp"] / (t["tp"] + t["fp"]) if t["tp"] + t["fp"] else 0.0
        r = t["tp"] / (t["tp"] + t["fn"]) if t["tp"] + t["fn"] else 0.0
        summary["profiles"][name] = {
            "P": p, "R": r, "F1": fbeta(p, r, 1), "F2": fbeta(p, r, 2), **t,
        }
        print(f"{name:8} {100*p:6.1f}% {100*r:6.1f}% {100*fbeta(p,r,1):6.1f}% {100*fbeta(p,r,2):6.1f}%  {t['tp']:4d} {t['fp']:4d} {t['fn']:4d}")

    summary["per_instance"] = per_instance
    json.dump(summary, open(out_path, "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    print(f"\nwrote {out_path}", flush=True)


if __name__ == "__main__":
    main()
