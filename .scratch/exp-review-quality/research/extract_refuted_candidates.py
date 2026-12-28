#!/usr/bin/env python3
"""Extract the candidates that Phase 6 refuted (pass=false) from a review-pi run
and write them as an AACR result directory, so the official judge can label them.

Refuted candidates never reach reviews_all.json, so they are never judged in a
normal run. Their full text is available in the VerificationPack that was sent to
the independent verification session (audit `requests[].wireBody`).

Usage: python extract_refuted_candidates.py <run results dir> [<run results dir> ...] --out <out dir>
"""
from __future__ import annotations

import argparse
import glob
import json
import os
from pathlib import Path

DECODER = json.JSONDecoder()


def lp(p) -> str:
    s = str(os.path.abspath(p))
    return "\\\\?\\" + s if os.name == "nt" and not s.startswith("\\\\?\\") else s


def rj(p):
    return json.loads(open(lp(p), encoding="utf-8").read())


def packs_in(audit):
    """Every VerificationPack JSON object sent to the verifier, keyed by (round, candidate id)."""
    out = {}
    for req in audit.get("requests") or []:
        try:
            body = json.loads(req.get("wireBody") or "{}")
        except json.JSONDecodeError:
            continue
        for msg in body.get("messages") or []:
            if msg.get("role") != "user":
                continue
            text = str(msg.get("content") or "")
            if '"candidates"' not in text:
                continue
            i = text.find("{")
            while i != -1:
                try:
                    obj, end = DECODER.raw_decode(text[i:])
                except json.JSONDecodeError:
                    obj = None
                    end = 0
                if isinstance(obj, dict) and isinstance(obj.get("candidates"), list):
                    for cand in obj["candidates"]:
                        if isinstance(cand, dict) and cand.get("id"):
                            # 核验请求可能来自不同轮次或分片会话：同一 id 以文件和行号区分。
                            out.setdefault((cand["id"], cand.get("file"), cand.get("line")), cand)
                    i = text.find("{", i + end)
                    continue
                i = text.find("{", i + 1)
    return out


def add_pack_text(text, out):
    """Collect candidates from every JSON object with a `candidates` array inside `text`."""
    i = text.find("{")
    while i != -1:
        try:
            obj, end = DECODER.raw_decode(text[i:])
        except json.JSONDecodeError:
            obj, end = None, 0
        if isinstance(obj, dict) and isinstance(obj.get("candidates"), list):
            for cand in obj["candidates"]:
                if isinstance(cand, dict) and cand.get("id"):
                    out.setdefault((cand["id"], cand.get("file"), cand.get("line")), cand)
            i = text.find("{", i + end)
            continue
        i = text.find("{", i + 1)


def packs_in_session(runs_dir):
    """Shard sessions do not appear in the top-level audit `requests`; their LLM
    requests (including the VerificationPack) are in the unified session file."""
    out = {}
    for path in glob.glob(os.path.join(runs_dir, "session-*.jsonl")):
        with open(lp(path), encoding="utf-8") as handle:
            for line in handle:
                if '"llm.request"' not in line or "candidates" not in line:
                    continue
                try:
                    event = json.loads(line)
                except json.JSONDecodeError:
                    continue
                payload = event.get("payload") or {}
                for msg in payload.get("messages") or []:
                    if msg.get("role") == "user":
                        add_pack_text(str(msg.get("content") or ""), out)
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("run_dirs", nargs="+")
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    total = hit_text = 0
    missing_text = 0
    for d in args.run_dirs:
        for f in glob.glob(os.path.join(d, "*.json")):
            if os.path.basename(f).startswith("metrics_"):
                continue
            res = rj(f)
            if not isinstance(res, dict) or res.get("status") != "ok":
                continue
            audit = rj(res["audit_path"])
            fails = [v for v in (audit.get("verification") or {}).get("verdicts", []) if not v.get("pass")]
            if not fails:
                continue
            runs_dir = os.path.dirname(lp(res["audit_path"])).replace(os.sep + "audit", os.sep + "runs")
            packs = packs_in_session(runs_dir)
            if not packs:
                packs = packs_in(audit)
            review_output = []
            for v in fails:
                total += 1
                cand = packs.get((v.get("id"), v.get("file"), v.get("line")))
                if cand is None:
                    missing_text += 1
                    cand = {"description": ""}
                else:
                    hit_text += 1
                review_output.append({
                    "file": v.get("file"), "line": v.get("line"), "summary": v.get("title"),
                    "failure_scenario": cand.get("description") or "",
                    "severity": v.get("severity"), "category": v.get("category"),
                    "confidence": v.get("confidence"), "rule": v.get("rule"),
                    "reasonCode": v.get("reasonCode"), "round": v.get("round"),
                })
            payload = {
                "instance_id": res["instance_id"], "status": "ok",
                "review_output_source": "review-pi/phase6-refuted-candidates",
                "review_output": review_output,
            }
            (out / f"{res['instance_id']}.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"refuted candidates {total}; with description {hit_text}; without {missing_text}; instances written {len(list(out.glob('*.json')))}")


if __name__ == "__main__":
    main()
