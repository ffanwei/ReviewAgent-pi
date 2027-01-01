#!/usr/bin/env python3
"""Final RQ-27 full139 analysis + prepare CC-only judge for each on round."""
from __future__ import annotations
import argparse, collections, json, random
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
BENCH = ROOT / "bench/reviewAgent-bench"
RD = BENCH / "work/aacr/results/v2_1/reviewpi"
OUT = BENCH / "results/2027-01-01-rq27-full139-validation"
RES = Path(__file__).resolve().parent
REPORTS = {(1,"on"):1,(1,"off"):2,(2,"on"):3,(2,"off"):4,(3,"on"):5,(3,"off"):6}

def norm(p): return str(p or "").replace("\\","/").lstrip("./")
def ckey(c): return (norm(c.get("file")),int(c.get("line") or 0),f"{str(c.get('title') or '').strip()}\n{str(c.get('description') or '').strip()}")
def gkey(g): return (norm(g.get("path")),int(g.get("from_line") or 0),str(g.get("note") or "").strip())
def directory(arm,r,cc=False): return RD / f"20270101-rq27-full139-r{r}-{arm}{'-cc-candidates' if cc else ''}"
def metric(arm,r,cc=False): return sorted(directory(arm,r,cc).glob("metrics_claude_*.json"))[-1]
def result_audit(arm,r,iid):
    result=json.loads((directory(arm,r)/f"{iid}.json").read_text(encoding="utf-8")); p=result.get("audit_path")
    return result,json.loads(Path(p).read_text(encoding="utf-8")) if p else {}
def ids(arm,r): return [json.loads(line)["instance_id"] for line in (BENCH/"work/aacr/product-default-run/full-mr200-datasets/full-139.jsonl").read_text(encoding="utf-8").splitlines() if line.strip()]
def report(arm,r): return json.loads((OUT/f"round-{REPORTS[(r,arm)]}-{arm}-r{r}.json").read_text(encoding="utf-8"))

def prepare():
    for r in (1,2,3):
        out=directory("on",r,True); out.mkdir(parents=True,exist_ok=True); mapping={}
        for iid in ids("on",r):
            result,audit=result_audit("on",r,iid); output=[]; records=[]
            for item in (audit.get("candidateCompleteness") or {}).get("candidatesAudit") or []:
                c=item.get("candidate")
                if not isinstance(c,dict) or not c.get("file") or not c.get("title") or not c.get("description"): continue
                summary,description=str(c["title"]).strip(),str(c["description"]).strip()
                output.append({"file":c["file"],"line":int(c.get("line") or 0),"summary":summary,"failure_scenario":description,
                               "severity":c.get("severity"),"category":c.get("category"),"confidence":c.get("confidence"),"rule":c.get("rule")})
                records.append({"key":ckey(c),**item})
            pseudo={k:result.get(k) for k in ("instance_id","repo","base_commit","head_commit","status")}
            pseudo.update({"review_output":output,"findings_count":len(output),"review_output_source":"rq27-full139-cc-audit"})
            (out/f"{iid}.json").write_text(json.dumps(pseudo,ensure_ascii=False,indent=1)+"\n",encoding="utf-8")
            mapping[iid]=records
        (out/"cc-candidate-map.json").write_text(json.dumps(mapping,ensure_ascii=False,indent=1)+"\n",encoding="utf-8")
        print(f"prepared on r{r}: {sum(len(x) for x in mapping.values())} candidates -> {out}")

def stats_for(arm,r,remove_cc=False):
    data=json.loads(metric(arm,r).read_text(encoding="utf-8")); stats={}; covered=set(); unmatched=[]
    for e in data["eval_res"]:
        iid=e["instance_id"]; accepted=collections.Counter()
        if remove_cc:
            _result,audit=result_audit(arm,r,iid)
            for item in (audit.get("candidateCompleteness") or {}).get("candidatesAudit") or []:
                if item.get("disposition")=="accepted" and isinstance(item.get("candidate"),dict): accepted[ckey(item["candidate"])]+=1
        local=set(); findings=hits=0
        for g in e.get("generated_comments") or []:
            if remove_cc and accepted[gkey(g)]>0: accepted[gkey(g)]-=1; continue
            matched={int(x) for x in (g.get("matched_gt_indices") or [])}; findings+=1
            if matched-local: hits+=1
            local|=matched
        unmatched.extend((iid,key) for key,n in accepted.items() if n)
        stats[iid]={"findings":findings,"hits":hits,"covered":len(local),"expected":len(e.get("comments") or [])}
        covered|={(iid,idx) for idx in local}
    return stats,covered,unmatched

def aggregate(per_round):
    keys=set().union(*(set(x) for x in per_round)); out={}
    for key in keys:
        out[key]={field:sum(x.get(key,{}).get(field,0) for x in per_round) for field in ("findings","hits","covered","expected")}
    return out

def metrics(stats,keys=None):
    keys=list(stats) if keys is None else keys
    f=sum(stats[k]["findings"] for k in keys); h=sum(stats[k]["hits"] for k in keys); c=sum(stats[k]["covered"] for k in keys); e=sum(stats[k]["expected"] for k in keys)
    p=h/f*100 if f else 0; rr=c/e*100 if e else 0; b=2*p*rr/(p+rr) if p+rr else 0
    return {"findings":f,"hits":h,"covered":c,"expected":e,"P":p,"R":rr,"B":b}

def bootstrap(left,right,n=2000):
    keys=sorted(set(left)&set(right)); rng=random.Random(20270101); values={k:[] for k in ("P","R","B")}
    for _ in range(n):
        sample=[rng.choice(keys) for _ in keys]; a=metrics(left,sample); b=metrics(right,sample)
        for k in values: values[k].append(a[k]-b[k])
    def ci(v): v=sorted(v); return [v[int(n*.025)],v[int(n*.975)]]
    return {k:{"mean":sum(v)/len(v),"ci95":ci(v)} for k,v in values.items()}

def stability(round_sets,expected=805):
    union=set().union(*round_sets); always=set.intersection(*round_sets); counts=collections.Counter(sum(key in s for s in round_sets) for key in union)
    return {"always_3_of_3":len(always),"exactly_2":counts[2],"exactly_1":counts[1],"union":len(union),
            "always_recall":len(always)/expected*100,"union_recall":len(union)/expected*100,"never":expected-len(union)}

def analyze():
    arm_stats={}; arm_covered={}; arm_metrics={}; cc_stats={}; cc_covered={}; cc_unique={}
    for arm in ("on","off"):
        rounds=[]; sets=[]
        for r in (1,2,3):
            s,c,_=stats_for(arm,r); rounds.append(s); sets.append(c)
        arm_stats[arm]=aggregate(rounds); arm_covered[arm]=sets; arm_metrics[arm]=metrics(arm_stats[arm])
    for r in (1,2,3):
        original,covered,_=stats_for("on",r); without,without_covered,unmatched=stats_for("on",r,True)
        cc_stats[r]=(original,without); cc_covered[r]=covered; cc_unique[r]=covered-without_covered
        if unmatched: raise RuntimeError(f"unmatched accepted on r{r}: {unmatched[:3]}")
    cc_original=aggregate([cc_stats[r][0] for r in (1,2,3)]); cc_without=aggregate([cc_stats[r][1] for r in (1,2,3)])
    per_round={arm:[report(arm,r) for r in (1,2,3)] for arm in ("on","off")}
    means={arm:{k:sum(x["score"][k] for x in per_round[arm])/3 for k in ("P","R","B")} for arm in ("on","off")}
    token_means={arm:sum(x["token_total"] for x in per_round[arm])/3 for arm in ("on","off")}
    paired=[{"round":r,**{k:report("on",r)["score"][k]-report("off",r)["score"][k] for k in ("P","R","B")}} for r in (1,2,3)]
    cc_only=collections.defaultdict(lambda:{"n":0,"hits":0,"repeat":0,"unmatched":0,"covered":set()})
    for r in (1,2,3):
        data=json.loads(metric("on",r,True).read_text(encoding="utf-8")); mapping=json.loads((directory("on",r,True)/"cc-candidate-map.json").read_text(encoding="utf-8"))
        for e in data["eval_res"]:
            iid=e["instance_id"]; pools=collections.defaultdict(list)
            for rec in mapping.get(iid,[]): pools[tuple(rec["key"])].append(rec)
            for g in e.get("generated_comments") or []:
                pool=pools.get(gkey(g),[]); rec=pool.pop(0) if pool else None
                if rec is None: raise RuntimeError(f"CC map error r{r} {iid}")
                d=str(rec.get("disposition")); row=cc_only[d]; row["n"]+=1; hit=g.get("hit_new_gt") is True; matched=bool(g.get("matched_gt_indices"))
                row["hits"]+=int(hit); row["repeat"]+=int(matched and not hit); row["unmatched"]+=int(not matched)
                row["covered"]|={(iid,int(x)) for x in (g.get("matched_gt_indices") or [])}
    cc_judge={d:{"n":x["n"],"new_hits":x["hits"],"repeat":x["repeat"],"unmatched":x["unmatched"],"new_hit_precision":x["hits"]/x["n"]*100 if x["n"] else 0,"covered_gt":len(x["covered"])} for d,x in cc_only.items()}
    cc_mechanism={k:sum(report("on",r)["cc"]["mechanism"].get(k,0) for r in (1,2,3))/3 for k in ("requests","failedRequests","candidates","acceptedFindings","rejectedCandidates","duplicateCandidates")}
    cc_token=sum(report("on",r)["cc"]["token_total"] for r in (1,2,3))/3
    result={
        "caveat":"Three alternating independent generations per arm; PR bootstrap controls clustering but not temporal/model nondeterminism. Fixed-output CC analysis is direct mechanism evidence, not independent default-rollout proof.",
        "pooled_three_rounds":{arm:{k:round(v,3) if isinstance(v,float) else v for k,v in arm_metrics[arm].items()} for arm in ("on","off")},
        "mean_of_round_scores":means,"token_mean":token_means,"paired_on_minus_off":paired,
        "on_minus_off_pr_bootstrap":bootstrap(arm_stats["on"],arm_stats["off"]),
        "stability":{arm:stability(arm_covered[arm]) for arm in ("on","off")},
        "cc_fixed_output":{"pooled_on":metrics(cc_original),"pooled_without":metrics(cc_without),
                           "on_minus_without_bootstrap":bootstrap(cc_original,cc_without),
                           "unique_gt_per_round":{str(r):len(cc_unique[r]) for r in (1,2,3)},
                           "unique_gt_union":len(set().union(*cc_unique.values())),
                           "unique_gt_all_3":len(set.intersection(*cc_unique.values()))},
        "cc_only_judge":cc_judge,"cc_mechanism_mean":cc_mechanism,"cc_token_mean":cc_token,
        "cc_token_share_on_pct":cc_token/token_means["on"]*100,
    }
    (OUT/"final-analysis.json").write_text(json.dumps(result,ensure_ascii=False,indent=1)+"\n",encoding="utf-8")
    lines=["# RQ-27 full139 三轮 on/off 最终分析", "", "> on/off 为交替独立生成；PR bootstrap 控制 PR 聚类，但不消除模型/时间波动。固定输出 CC 反事实是直接机制证据，不等于默认开启的独立端到端证明。", "",
           "## 三轮池化端到端", "", "| Arm | P | R | B | findings | hits | covered GT | token均值/轮 |", "|---|---:|---:|---:|---:|---:|---:|---:|"]
    for arm in ("on","off"):
        m=arm_metrics[arm]; lines.append(f"| {arm} | {m['P']:.2f} | {m['R']:.2f} | {m['B']:.2f} | {m['findings']/3:.1f} | {m['hits']/3:.1f} | {m['covered']/3:.1f} | {token_means[arm]/1e6:.2f}M |")
    lines += ["", "## 逐轮 on−off", "", "```json",json.dumps(paired,ensure_ascii=False,indent=2),"```", "", "## PR bootstrap（on−off）", "", "```json",json.dumps(result["on_minus_off_pr_bootstrap"],ensure_ascii=False,indent=2),"```", "", "## CC 固定输出机制", "", "```json",json.dumps(result["cc_fixed_output"],ensure_ascii=False,indent=2),"```", "", "## 稳定性", "", "```json",json.dumps(result["stability"],ensure_ascii=False,indent=2),"```", "", "## CC-only judge / 机制 / 成本", "", "```json",json.dumps({"judge":cc_judge,"mechanism":cc_mechanism,"token_mean":cc_token,"token_share_pct":result["cc_token_share_on_pct"]},ensure_ascii=False,indent=2),"```"]
    (OUT/"final-analysis.md").write_text("\n".join(lines)+"\n",encoding="utf-8")
    print(json.dumps(result,ensure_ascii=False,indent=2))

if __name__=="__main__":
    p=argparse.ArgumentParser(); p.add_argument("action",choices=("prepare","analyze")); a=p.parse_args()
    prepare() if a.action=="prepare" else analyze()
