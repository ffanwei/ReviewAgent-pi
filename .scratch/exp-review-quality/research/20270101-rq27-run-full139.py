#!/usr/bin/env python3
"""RQ-27 full139 on/off alternating 3 rounds; judge + archive report after each round."""
from __future__ import annotations
import collections, glob, json, os, re, subprocess, sys, time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
BENCH = ROOT / "bench/reviewAgent-bench"
RD = BENCH / "work/aacr/results/v2_1/reviewpi"
OUT = BENCH / "results/2027-01-01-rq27-full139-validation"
DATASET = "work/aacr/product-default-run/full-mr200-datasets/full-139.jsonl"
REPO_DIR = "D:/Project/bench/aacr-bench/evaluation/repo"
SEQUENCE = [(1, "on", 1), (2, "off", 1), (3, "on", 2), (4, "off", 2), (5, "on", 3), (6, "off", 3)]
ENV = {**os.environ, "REVIEW_BENCH_ENV": "D:/Project/bench/reviewAgent-bench/.env",
       "REVIEW_PI_ROOT": str(ROOT), "REVIEW_PI_CLI": str(ROOT / "packages/review-pi/bin/review-pi.js"),
       "JUDGE_MODEL": "deepseek-v4-pro", "JUDGE_INSTANCE_CONCURRENCY": "8", "JUDGE_CONCURRENCY": "8", "PYTHONUTF8": "1"}
RATE = re.compile(r"(429|rate\s*limit|too\s+many\s+requests|限流)", re.I)
OOM = re.compile(r"(out of memory|oom|内存不足|cannot allocate|allocation failed)", re.I)
TRANSIENT = re.compile(r"(connection error|connection reset|connection aborted|temporarily unavailable|timed out|timeout)", re.I)

def log(msg): print(time.strftime("[%H:%M:%S]"), msg, flush=True)
def results_dir(arm, rnd): return f"work/aacr/results/v2_1/reviewpi/20270101-rq27-full139-r{rnd}-{arm}"
def abs_results(arm, rnd): return BENCH / results_dir(arm, rnd)
def report_path(seq, arm, rnd, ext): return OUT / f"round-{seq}-{arm}-r{rnd}.{ext}"
def norm(path): return str(path or "").replace("\\", "/").lstrip("./")
def candidate_key(c): return (norm(c.get("file")), int(c.get("line") or 0), f"{str(c.get('title') or '').strip()}\n{str(c.get('description') or '').strip()}")
def generated_key(g): return (norm(g.get("path")), int(g.get("from_line") or 0), str(g.get("note") or "").strip())

def result_rows(directory):
    rows = []
    for file in glob.glob(str(directory / "*.json")):
        if Path(file).name.startswith("metrics_") or Path(file).name.startswith("rq27-"): continue
        try: rows.append(json.load(open(file, encoding="utf-8")))
        except Exception: pass
    return rows

def review_state(arm, rnd):
    rows = result_rows(abs_results(arm, rnd))
    counts = collections.Counter(str(row.get("status")) for row in rows)
    failed = [(str(row.get("instance_id")), str(row.get("stderr_tail") or "")) for row in rows if row.get("status") == "failed"]
    return counts, failed

def run_review(arm, rnd):
    directory = results_dir(arm, rnd)
    concurrency = int(os.environ.get("RQ27_REVIEW_CONCURRENCY", "10"))
    transient_retries = 0
    _counts, initial_failed = review_state(arm, rnd)
    if initial_failed and all(TRANSIENT.search(text) for _name, text in initial_failed):
        concurrency = 8
        log(f"{arm} r{rnd}: resume existing transient failures at concurrency=8")
    while True:
        counts, failed = review_state(arm, rnd)
        if counts["ok"] + counts["skipped"] == 139 and not failed:
            log(f"{arm} r{rnd}: review already complete ok={counts['ok']} skipped={counts['skipped']}")
            return
        cmd = [sys.executable, "-X", "utf8", "scripts/aacr_v2.py", "review", "--dataset", DATASET,
               "--results-dir", directory, "--config", f"work/configs/aacr-v21-gateway-v41-rq27-{arm}.jsonc",
               "--repo-dir", REPO_DIR, "--concurrency", str(concurrency)]
        log(f"{arm} r{rnd}: review start concurrency={concurrency}")
        started = time.time()
        rc = subprocess.run(cmd, cwd=str(BENCH), env=ENV).returncode
        counts, failed = review_state(arm, rnd)
        log(f"{arm} r{rnd}: review exit={rc} ok={counts['ok']} skipped={counts['skipped']} failed={len(failed)} elapsed={time.time()-started:.0f}s")
        if rc == 0 and counts["ok"] + counts["skipped"] == 139 and not failed:
            (abs_results(arm, rnd) / "rq27-run-state.json").write_text(json.dumps({"review_seconds": time.time()-started, "review_concurrency": concurrency}, indent=1), encoding="utf-8")
            return
        text = "\n".join(item[1] for item in failed)
        if RATE.search(text) and concurrency > 5:
            concurrency = 8 if concurrency > 8 else 5
            log(f"{arm} r{rnd}: rate limit; wait 1800s then resume concurrency={concurrency}")
            time.sleep(1800); continue
        if OOM.search(text) and concurrency > 1:
            concurrency -= 1
            log(f"{arm} r{rnd}: OOM; wait 300s then resume concurrency={concurrency}")
            time.sleep(300); continue
        if TRANSIENT.search(text) and transient_retries < 4:
            transient_retries += 1
            concurrency = 8 if concurrency > 8 else 5
            log(f"{arm} r{rnd}: transient connection failure; wait 300s then resume concurrency={concurrency} retry={transient_retries}/4")
            time.sleep(300); continue
        for name, stderr in failed[:3]: log(f"failure {name}: {stderr[-500:]}")
        raise RuntimeError(f"{arm} r{rnd} review failed rc={rc} counts={dict(counts)}")

def latest_metrics(arm, rnd):
    files = sorted(abs_results(arm, rnd).glob("metrics_claude_*.json"))
    return files[-1] if files else None

def judge_errors(path):
    data = json.loads(path.read_text(encoding="utf-8"))
    text = json.dumps(data, ensure_ascii=False)
    return text.count("Connection error") + text.count("评估过程出错"), data

def run_judge(arm, rnd):
    existing = latest_metrics(arm, rnd)
    if existing is not None:
        errors, _ = judge_errors(existing)
        if errors == 0:
            log(f"{arm} r{rnd}: judge already complete {existing.name}")
            return existing
    for concurrency in (8, 4, 2):
        env = {**ENV, "JUDGE_INSTANCE_CONCURRENCY": str(concurrency), "JUDGE_CONCURRENCY": str(concurrency)}
        cmd = [sys.executable, "-X", "utf8", "scripts/aacr_v2.py", "eval", "--dataset", DATASET,
               "--results-dir", results_dir(arm, rnd), "--eval-rounds", "1"]
        log(f"{arm} r{rnd}: judge start concurrency={concurrency}")
        subprocess.run(cmd, cwd=str(BENCH), env=env)
        path = latest_metrics(arm, rnd)
        if path is None: raise RuntimeError(f"{arm} r{rnd}: no metrics")
        errors, _ = judge_errors(path)
        log(f"{arm} r{rnd}: judge {path.name} errors={errors}")
        if errors == 0: return path
        if concurrency == 2: raise RuntimeError(f"{arm} r{rnd}: judge errors={errors}")
        time.sleep(60)

def audit_for(directory, iid, result=None):
    result = result or json.loads((directory / f"{iid}.json").read_text(encoding="utf-8"))
    path = result.get("audit_path")
    return result, json.loads(Path(path).read_text(encoding="utf-8")) if path else {}

def score(data, remove_cc=False):
    findings = hits = expected = 0
    covered = set()
    unmatched = []
    for e in data["eval_res"]:
        iid = e["instance_id"]
        expected += len(e.get("comments") or [])
        accepted = collections.Counter()
        if remove_cc:
            directory = abs_results("on", score.current_round)
            result, audit = audit_for(directory, iid)
            for item in (audit.get("candidateCompleteness") or {}).get("candidatesAudit") or []:
                if item.get("disposition") == "accepted" and isinstance(item.get("candidate"), dict):
                    accepted[candidate_key(item["candidate"])] += 1
        local = set()
        for g in e.get("generated_comments") or []:
            if remove_cc and accepted[generated_key(g)] > 0:
                accepted[generated_key(g)] -= 1
                continue
            matched = {int(x) for x in (g.get("matched_gt_indices") or [])}
            findings += 1
            if matched - local: hits += 1
            local |= matched
        if remove_cc:
            unmatched.extend((iid, key) for key, n in accepted.items() if n)
        covered |= {(iid, idx) for idx in local}
    p = hits / findings * 100 if findings else 0
    r = len(covered) / expected * 100 if expected else 0
    b = 2 * p * r / (p + r) if p + r else 0
    return {"findings": findings, "hits": hits, "covered": len(covered), "expected": expected,
            "P": p, "R": r, "B": b, "covered_keys": covered, "unmatched_accepted": unmatched}

def public(s): return {k: round(v, 3) if isinstance(v, float) else v for k, v in s.items() if k not in ("covered_keys", "unmatched_accepted")}

def write_round_report(seq, arm, rnd, metrics_path):
    errors, data = judge_errors(metrics_path)
    if errors: raise RuntimeError("cannot report judge errors")
    directory = abs_results(arm, rnd)
    rows = result_rows(directory)
    usage = collections.Counter()
    cc = collections.Counter()
    cc_usage = collections.Counter()
    accepted_prs = set()
    for row in rows:
        for k, v in (row.get("token_usage") or {}).items(): usage[k] += int(v or 0)
        if arm == "on":
            _r, audit = audit_for(directory, row["instance_id"], row)
            audit_cc = audit.get("candidateCompleteness") or {}
            for key in ("candidateHunks", "eligibleHunks", "hunksSent", "requests", "failedRequests", "invalidReceipts", "candidates", "duplicateCandidates", "rejectedCandidates", "acceptedFindings", "noAdditionalIssueHunks", "needsContextHunks"):
                cc[key] += int(audit_cc.get(key) or 0)
            for k, v in (audit_cc.get("usage") or {}).items(): cc_usage[k] += int(v or 0)
            if audit_cc.get("acceptedFindings"): accepted_prs.add(row["instance_id"])
    score.current_round = rnd
    on_score = score(data)
    report = {"sequence": seq, "arm": arm, "round": rnd, "model": "tencent/deepseek-v4.1-flash", "judge": "deepseek-v4-pro",
              "dataset": "full139", "metrics": metrics_path.name, "review_status": dict(collections.Counter(str(r.get("status")) for r in rows)),
              "score": public(on_score), "token_usage": dict(usage), "token_total": sum(usage.values()),
              "results_dir": results_dir(arm, rnd)}
    state_file = directory / "rq27-run-state.json"
    if state_file.exists(): report.update(json.loads(state_file.read_text(encoding="utf-8")))
    if arm == "on":
        score.current_round = rnd
        without = score(data, remove_cc=True)
        report["cc"] = {"mechanism": dict(cc), "usage": dict(cc_usage), "token_total": sum(cc_usage.values()),
                        "accepted_prs": sorted(accepted_prs),
                        "without_fixed_output": public(without),
                        "fixed_delta": {"P": on_score["P"]-without["P"], "R": on_score["R"]-without["R"], "B": on_score["B"]-without["B"],
                                        "new_hits": on_score["hits"]-without["hits"], "unique_gt": len(on_score["covered_keys"]-without["covered_keys"])},
                        "unmatched_accepted": without["unmatched_accepted"]}
    OUT.mkdir(parents=True, exist_ok=True)
    report_path(seq, arm, rnd, "json").write_text(json.dumps(report, ensure_ascii=False, indent=1)+"\n", encoding="utf-8")
    lines = [f"# RQ-27 full139 · sequence {seq} · {arm} r{rnd}", "", "> 每轮 review 后立即 judge；单轮不作默认转正结论。", "",
             f"- results: `{results_dir(arm, rnd)}`", f"- metrics: `{metrics_path.name}`", f"- status: `{report['review_status']}`", "",
             "| P | R | B | findings | hits | covered GT | token |", "|---:|---:|---:|---:|---:|---:|---:|",
             f"| {on_score['P']:.2f} | {on_score['R']:.2f} | {on_score['B']:.2f} | {on_score['findings']} | {on_score['hits']} | {on_score['covered']} | {report['token_total']} |"]
    if arm == "on": lines += ["", "## CC 机制与固定输出反事实", "", "```json", json.dumps(report["cc"], ensure_ascii=False, indent=2), "```"]
    report_path(seq, arm, rnd, "md").write_text("\n".join(lines)+"\n", encoding="utf-8")
    update_index()
    log(f"{arm} r{rnd}: REPORT {report_path(seq, arm, rnd, 'md').name} P={on_score['P']:.1f} R={on_score['R']:.1f} B={on_score['B']:.1f}")

def update_index():
    reports = []
    for seq, arm, rnd in SEQUENCE:
        path = report_path(seq, arm, rnd, "json")
        if path.exists(): reports.append(json.loads(path.read_text(encoding="utf-8")))
    lines = ["# RQ-27 full139 on/off alternating validation", "", "Order: on r1 → off r1 → on r2 → off r2 → on r3 → off r3. Reports are written after each judged round.", "",
             "| Seq | Arm | P | R | B | findings | hits | GT | token | CC unique GT | CC token |", "|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|"]
    for r in reports:
        cc = r.get("cc") or {}
        lines.append(f"| {r['sequence']} | {r['arm']} r{r['round']} | {r['score']['P']:.2f} | {r['score']['R']:.2f} | {r['score']['B']:.2f} | {r['score']['findings']} | {r['score']['hits']} | {r['score']['covered']} | {r['token_total']} | {cc.get('fixed_delta',{}).get('unique_gt','—')} | {cc.get('token_total','—')} |")
    lines += ["", "Single-round on/off differences include independent generation noise. CC fixed-output deltas are the direct mechanism evidence; final three-round means/stability follow after all six rounds."]
    (OUT / "README.md").write_text("\n".join(lines)+"\n", encoding="utf-8")

def main():
    for seq, arm, rnd in SEQUENCE:
        log(f"SEQUENCE {seq}/6: {arm} r{rnd}")
        run_review(arm, rnd)
        metrics = run_judge(arm, rnd)
        write_round_report(seq, arm, rnd, metrics)
    log("ALL SIX ROUNDS REVIEW+JUDGE+REPORTS DONE")

if __name__ == "__main__": main()
