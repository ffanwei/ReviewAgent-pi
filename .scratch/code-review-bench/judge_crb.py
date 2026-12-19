"""Judge review-pi findings against code-review-bench golden comments.

Uses the same JUDGE_* endpoint as the aacr evaluation pipeline (deepseek-v4-pro by default)
and the benchmark's judge prompt. First version: one judge round, All-category profile.
"""
from __future__ import annotations

import concurrent.futures
import glob
import json
import os
import re
import sys
from collections import defaultdict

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


def main() -> None:
    load_dotenv(os.path.join(EVAL, ".env"))
    client = OpenAI(
        base_url=os.getenv("JUDGE_BASE_URL"),
        api_key=os.getenv("JUDGE_API_KEY"),
    )
    model = os.getenv("JUDGE_MODEL", "")
    print(f"judge model: {model}", flush=True)
    golden = load_golden()
    files = sorted(glob.glob(RESULTS + "/*.json"))

    def judge_pair(gc: str, cand: str) -> bool:
        resp = client.chat.completions.create(
            model=model,
            temperature=0,
            messages=[{"role": "user", "content": PROMPT.format(golden_comment=gc, candidate=cand)}],
        )
        return bool(parse_json(resp.choices[0].message.content or "").get("match"))

    def judge_pr(path: str) -> dict:
        payload = json.load(open(path, encoding="utf-8"))
        url = payload.get("url")
        gcs = golden.get(url) or []
        findings = payload.get("findings") or []
        matched_gc: set[int] = set()
        matched_findings = 0
        details = []
        for f in findings:
            cand = candidate_text(f)
            hit = None
            for i, gc in enumerate(gcs):
                try:
                    if judge_pair(gc.get("comment", ""), cand):
                        hit = i
                        matched_gc.add(i)
                        break
                except Exception as e:
                    print("judge error", payload["instance_id"], i, e, flush=True)
            if hit is not None:
                matched_findings += 1
            details.append({
                "title": f.get("title"),
                "file": f.get("file"),
                "line": f.get("line"),
                "matched_golden": hit,
            })
        nf = len(findings)
        ng = len(gcs)
        return {
            "instance_id": payload["instance_id"],
            "url": url,
            "findings": nf,
            "golden": ng,
            "matched_findings": matched_findings,
            "matched_golden": len(matched_gc),
            "precision": matched_findings / nf if nf else 0,
            "recall": len(matched_gc) / ng if ng else 0,
            "details": details,
        }

    out = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as ex:
        for r in ex.map(judge_pr, files):
            out.append(r)
            print(
                f"{r['instance_id']}: findings={r['findings']} matched={r['matched_findings']} "
                f"golden={r['golden']} covered={r['matched_golden']}",
                flush=True,
            )
    tf = sum(r["findings"] for r in out)
    tm = sum(r["matched_findings"] for r in out)
    tg = sum(r["golden"] for r in out)
    tc = sum(r["matched_golden"] for r in out)
    P = tm / tf if tf else 0
    R = tc / tg if tg else 0
    B = 2 * P * R / (P + R) if P + R else 0
    summary = {
        "instances": len(out),
        "findings": tf,
        "matched_findings": tm,
        "golden": tg,
        "covered_golden": tc,
        "P": P,
        "R": R,
        "B": B,
        "judge_model": model,
        "per_instance": out,
    }
    json.dump(summary, open(f"{BENCH}/judge_summary.json", "w", encoding="utf-8"), ensure_ascii=False, indent=2)
    print(f"\nP={100*P:.1f}% R={100*R:.1f}% B={100*B:.1f}% findings={tf} covered={tc}/{tg}", flush=True)


if __name__ == "__main__":
    main()
