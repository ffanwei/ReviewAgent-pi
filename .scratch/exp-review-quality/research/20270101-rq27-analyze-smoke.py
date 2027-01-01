#!/usr/bin/env python3
"""Prepare and analyze RQ-27 CC-only judge + fixed-on-output counterfactual."""
from __future__ import annotations
import argparse, collections, glob, json, os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
BENCH = ROOT / "bench/reviewAgent-bench"
RD = BENCH / "work/aacr/results/v2_1/reviewpi"
DATASET = BENCH / "work/aacr/datasets/rq27-mech12.jsonl"
ARMS = {arm: RD / f"20270101-rq27-mech12-{arm}" for arm in ("off", "on")}
CC_DIR = RD / "20270101-rq27-mech12-cc-candidates"
RES = Path(__file__).resolve().parent


def norm(path): return str(path or "").replace("\\", "/").lstrip("./")
def note_of(x): return "\n".join(str(x.get(k) or "").strip() for k in ("summary", "failure_scenario") if str(x.get(k) or "").strip())
def key3(file, line, note): return (norm(file), int(line or 0), str(note or "").strip())
def candidate_key(c): return key3(c.get("file"), c.get("line"), f"{str(c.get('title') or '').strip()}\n{str(c.get('description') or '').strip()}")
def generated_key(g): return key3(g.get("path"), g.get("from_line"), g.get("note"))
def metric_file(directory): return sorted(directory.glob("metrics_claude_*.json"))[-1]
def ids(): return [json.loads(line)["instance_id"] for line in DATASET.read_text(encoding="utf-8").splitlines() if line.strip()]

def audit_for(directory, iid):
    result = json.loads((directory / f"{iid}.json").read_text(encoding="utf-8"))
    path = result.get("audit_path")
    audit = json.loads(Path(path).read_text(encoding="utf-8")) if path else {}
    return result, audit

def prepare():
    CC_DIR.mkdir(parents=True, exist_ok=True)
    mapping = {}
    counts = collections.Counter()
    for iid in ids():
        result, audit = audit_for(ARMS["on"], iid)
        cc = audit.get("candidateCompleteness") or {}
        output, records = [], []
        for item in cc.get("candidatesAudit") or []:
            c = item.get("candidate")
            if not isinstance(c, dict) or not c.get("file") or not c.get("title") or not c.get("description"):
                continue
            summary, description = str(c["title"]).strip(), str(c["description"]).strip()
            output.append({
                "file": c["file"], "line": int(c.get("line") or 0), "summary": summary,
                "failure_scenario": description, "severity": c.get("severity"),
                "category": c.get("category"), "confidence": c.get("confidence"), "rule": c.get("rule"),
            })
            records.append({"key": key3(c["file"], c.get("line"), f"{summary}\n{description}"), **item})
            counts[str(item.get("disposition"))] += 1
        pseudo = {k: result.get(k) for k in ("instance_id", "repo", "base_commit", "head_commit", "status")}
        pseudo.update({"review_output": output, "findings_count": len(output), "review_output_source": "rq27-candidate-completeness-audit"})
        (CC_DIR / f"{iid}.json").write_text(json.dumps(pseudo, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        mapping[iid] = records
    (CC_DIR / "cc-candidate-map.json").write_text(json.dumps(mapping, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    print(json.dumps({"dir": str(CC_DIR), "candidates": sum(counts.values()), "by_disposition": counts}, ensure_ascii=False, default=dict, indent=2))

def score_metrics(data, transform=None, official=False):
    findings = hits = expected = 0
    covered = set()
    for e in data["eval_res"]:
        iid = e["instance_id"]
        expected += len(e.get("comments") or [])
        comments = e.get("generated_comments") or []
        if transform is not None:
            comments = transform(iid, comments)
        local_covered = set()
        for g in comments:
            matched = {int(x) for x in (g.get("matched_gt_indices") or [])}
            findings += 1
            if official:
                hits += int(g.get("hit_new_gt") is True)
            elif matched - local_covered:
                hits += 1
            local_covered |= matched
        covered |= {(iid, idx) for idx in local_covered}
    p = hits / findings * 100 if findings else 0
    r = len(covered) / expected * 100 if expected else 0
    b = 2 * p * r / (p + r) if p + r else 0
    return {"findings": findings, "hits": hits, "covered": len(covered), "expected": expected, "P": p, "R": r, "B": b, "covered_keys": covered}

def public(score):
    return {k: round(v, 3) if isinstance(v, float) else v for k, v in score.items() if k != "covered_keys"}

def usage(directory):
    total = collections.Counter()
    cc = collections.Counter()
    for iid in ids():
        result, audit = audit_for(directory, iid)
        for k, v in (result.get("token_usage") or {}).items(): total[k] += int(v or 0)
        for k, v in ((audit.get("candidateCompleteness") or {}).get("usage") or {}).items(): cc[k] += int(v or 0)
    return dict(total), dict(cc)

def analyze():
    off_data = json.loads(metric_file(ARMS["off"]).read_text(encoding="utf-8"))
    on_data = json.loads(metric_file(ARMS["on"]).read_text(encoding="utf-8"))
    cc_data = json.loads(metric_file(CC_DIR).read_text(encoding="utf-8"))
    mapping = json.loads((CC_DIR / "cc-candidate-map.json").read_text(encoding="utf-8"))
    accepted_by_iid = {}
    for iid, records in mapping.items():
        accepted_by_iid[iid] = collections.Counter(tuple(r["key"]) for r in records if r.get("disposition") == "accepted")
    cc_comments = set()
    unmatched_accepted = []
    def without_cc(iid, comments):
        remaining = collections.Counter(accepted_by_iid.get(iid, {}))
        kept = []
        for index, g in enumerate(comments):
            key = generated_key(g)
            if remaining[key] > 0:
                remaining[key] -= 1
                cc_comments.add((iid, index))
            else:
                kept.append(g)
        unmatched_accepted.extend((iid, key) for key, n in remaining.items() if n)
        return kept
    off_score = score_metrics(off_data, official=True)
    on_official = score_metrics(on_data, official=True)
    on_score = score_metrics(on_data)
    without_score = score_metrics(on_data, without_cc)
    assert on_score["hits"] == on_official["hits"] and on_score["covered"] == on_official["covered"], (public(on_score), public(on_official))
    cc_direct = {"comments": 0, "hits": 0, "covered": set()}
    for e in on_data["eval_res"]:
        iid = e["instance_id"]
        for index, g in enumerate(e.get("generated_comments") or []):
            if (iid, index) not in cc_comments:
                continue
            cc_direct["comments"] += 1
            cc_direct["hits"] += int(g.get("hit_new_gt") is True)
            cc_direct["covered"] |= {(iid, int(x)) for x in (g.get("matched_gt_indices") or [])}
    unique_keys = on_score["covered_keys"] - without_score["covered_keys"]

    cc_by_disposition = collections.defaultdict(lambda: {"n": 0, "hits": 0, "repeat": 0, "unmatched": 0, "covered": set()})
    cc_mapping_errors = []
    for e in cc_data["eval_res"]:
        iid = e["instance_id"]
        pools = collections.defaultdict(list)
        for record in mapping.get(iid, []): pools[tuple(record["key"])].append(record)
        for g in e.get("generated_comments") or []:
            pool = pools.get(generated_key(g), [])
            record = pool.pop(0) if pool else None
            if record is None:
                cc_mapping_errors.append((iid, generated_key(g)))
                continue
            disposition = str(record.get("disposition"))
            row = cc_by_disposition[disposition]
            row["n"] += 1
            hit = g.get("hit_new_gt") is True
            matched = bool(g.get("matched_gt_indices"))
            row["hits"] += int(hit)
            row["repeat"] += int(matched and not hit)
            row["unmatched"] += int(not matched)
            row["covered"] |= {(iid, int(x)) for x in (g.get("matched_gt_indices") or [])}
    cc_judge = {}
    for disposition, row in cc_by_disposition.items():
        cc_judge[disposition] = {
            "n": row["n"], "new_hits": row["hits"], "repeat_matches": row["repeat"], "unmatched": row["unmatched"],
            "new_hit_precision": row["hits"] / row["n"] * 100 if row["n"] else 0,
            "covered_gt": len(row["covered"]),
        }
    cc_usage_total = collections.Counter()
    mechanism = collections.Counter()
    accepted_prs = set()
    for iid in ids():
        _result, audit = audit_for(ARMS["on"], iid)
        cc = audit.get("candidateCompleteness") or {}
        for key in ("candidateHunks", "eligibleHunks", "hunksSent", "requests", "failedRequests", "invalidReceipts", "candidates", "duplicateCandidates", "rejectedCandidates", "acceptedFindings", "noAdditionalIssueHunks", "needsContextHunks"):
            mechanism[key] += int(cc.get(key) or 0)
        for k, v in (cc.get("usage") or {}).items(): cc_usage_total[k] += int(v or 0)
        if cc.get("acceptedFindings"): accepted_prs.add(iid)
    off_usage, _ = usage(ARMS["off"])
    on_usage, on_cc_usage = usage(ARMS["on"])
    assert dict(cc_usage_total) == on_cc_usage
    on_total_tokens = sum(on_usage.values())
    cc_total_tokens = sum(cc_usage_total.values())
    report = {
        "caveat": "Single-round mechanism-enriched diagnostic set; not full139 effect evidence. Off/on generations are independent. CC fixed-output counterfactual isolates accepted CC contribution.",
        "dataset": {"prs": len(ids()), "gt": on_score["expected"]},
        "off": public(off_score), "on": public(on_score), "on_without_cc_fixed_output": public(without_score),
        "cc_delta_fixed_output": {
            "P": on_score["P"] - without_score["P"], "R": on_score["R"] - without_score["R"], "B": on_score["B"] - without_score["B"],
            "unique_gt": len(unique_keys), "new_hits": on_score["hits"] - without_score["hits"],
        },
        "cc_in_full_on_judge": {"comments": cc_direct["comments"], "hits": cc_direct["hits"], "covered_gt": len(cc_direct["covered"])},
        "cc_only_judge_by_disposition": cc_judge,
        "cc_mapping_errors": cc_mapping_errors,
        "unmatched_accepted_in_full_on": unmatched_accepted,
        "mechanism": dict(mechanism),
        "accepted_prs": sorted(accepted_prs),
        "token": {"off": off_usage, "on": on_usage, "cc": dict(cc_usage_total), "cc_total": cc_total_tokens, "cc_share_on_pct": cc_total_tokens / on_total_tokens * 100 if on_total_tokens else 0},
        "engineering_gates": {
            "request_success_ge_90pct": mechanism["requests"] > 0 and mechanism["failedRequests"] / mechanism["requests"] <= .1,
            "accepted_ge_5": mechanism["acceptedFindings"] >= 5,
            "accepted_pr_ge_3": len(accepted_prs) >= 3,
            "unique_gt_ge_2": len(unique_keys) >= 2,
            "cc_token_le_10pct": on_total_tokens > 0 and cc_total_tokens / on_total_tokens <= .1,
        },
    }
    (RES / "20270101-rq27-smoke-analysis.json").write_text(json.dumps(report, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    lines = [
        "# RQ-27 mech12 off/on 冒烟分析（2027-01-01）", "", "> 单轮机制富集诊断，不外推 full139；off/on 为独立生成。固定 on 输出反事实用于隔离 CC 贡献。", "",
        "| 口径 | P | R | B | findings | hits | covered GT |", "|---|---:|---:|---:|---:|---:|---:|",
    ]
    for name, score in (("off", off_score), ("on", on_score), ("on 移除 CC（固定输出）", without_score)):
        lines.append(f"| {name} | {score['P']:.2f} | {score['R']:.2f} | {score['B']:.2f} | {score['findings']} | {score['hits']} | {score['covered']} |")
    lines += ["", "## CC 固定输出贡献", "", "```json", json.dumps(report["cc_delta_fixed_output"], ensure_ascii=False, indent=2), "```", "", "## CC-only judge（含被 verifier/gate 拒绝项）", "", "```json", json.dumps(cc_judge, ensure_ascii=False, indent=2), "```", "", "## 机制与成本", "", "```json", json.dumps({"mechanism": report["mechanism"], "accepted_prs": report["accepted_prs"], "token": report["token"], "gates": report["engineering_gates"], "mapping_errors": cc_mapping_errors, "unmatched_accepted": unmatched_accepted}, ensure_ascii=False, indent=2), "```", "", "## 解释", "", "- CC-only raw/accepted/rejected 精度分开报告；重复命中不计入新命中。", "- 单轮 off/on B 差不作 go/no-go；独有 GT 来自同一 on 输出移除 CC 的反事实。", "- 工程门仅决定是否建议进入 full139 三轮，不是显著性结论。"]
    (RES / "20270101-rq27-smoke-analysis.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=("prepare", "analyze"))
    args = parser.parse_args()
    prepare() if args.action == "prepare" else analyze()
