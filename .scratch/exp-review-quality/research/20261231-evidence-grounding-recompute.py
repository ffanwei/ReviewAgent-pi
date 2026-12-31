#!/usr/bin/env python3
"""Offline recompute of historical evidence grounding with the updated product rule (2026-12-31).

Compares the old grounding replay (same-file strict segment matching, as used
in prior offline reports) with the updated compiled `evidence-grounding.ts`
(line-aware matching + relaxed extraction + cross-file readFile) on the same
default-configuration findings from AACR full139 3 rounds + CRB noskip 3
rounds. No model/judge rerun.

Two new modes:
  - new_full: readFile may read any cited head-side file in the snapshot/repo;
  - new_diff_only: readFile only allows files present in the PR diff, matching
    production `buildEvidenceFileReader` in `run/review-pass.ts`.

Also recomputes the grounding-dependent severity calibration rules and the
row-level effect of dropping unverified evidence.
"""
from __future__ import annotations

import collections
import glob
import importlib.util
import json
import re
import subprocess
import tempfile
import time
from pathlib import Path

RES = Path(__file__).resolve().parent
ROUNDS = (1, 2, 3)
STATUSES = ("grounded", "unverified", "unverifiable")
MAX_FILE_BYTES = 2_000_000
MIN_MATCH_CHARS = 30

EVIDENCE_REFERENCE = re.compile(
    r"^(.*?):(\d+)(?:-(\d+))?(?:\s*(?:—|–|-|:|：)\s*|\s+)(.+)$", re.S
)
LINE_REFERENCE = re.compile(r"^\s*line\s+(\d+)(?:-(\d+))?\s*[:：]?\s*(.+)$", re.I | re.S)
DIFF_PLUS = re.compile(r"^\+\+\+ b/(.+?)(?:\t.*)?$")
DIFF_GIT = re.compile(r"^diff --git a/.+? b/(.+)$")


def load_mod(name, path):
    spec = importlib.util.spec_from_file_location(name, str(path))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


attr = load_mod("attr", RES / "20261231-default-residual-fp-attribution.py")
sev = load_mod("sev", RES / "20261231-severity-calibration-offline.py")


def path_norm(p):
    s = str(p or "").strip().replace("\\", "/")
    s = re.sub(r"^(?:\./)+", "", s)
    return s.lstrip("/")


def cited_path_of(entry):
    t = str(entry or "").strip()
    if LINE_REFERENCE.match(t):
        return None
    m = EVIDENCE_REFERENCE.match(t)
    if m is None:
        return None
    p = (m.group(1) or "").strip()
    return p or None


def parse_diff_paths(diff_text):
    out = set()
    plus = set()
    for line in diff_text.splitlines():
        m = DIFF_PLUS.match(line)
        if m:
            p = path_norm(m.group(1))
            if p and p != "/dev/null":
                plus.add(p)
            continue
        m = DIFF_GIT.match(line)
        if m:
            p = path_norm(m.group(1))
            if p:
                out.add(p)
    return plus or out


def load_rich():
    a_rich, c_rich = {}, {}
    a_stats, c_stats = {}, {}
    for r in ROUNDS:
        print(f"loading AACR round {r}...", flush=True)
        a_rich[r], a_stats[r] = attr.load_aacr_rich(r)
        print(f"loading CRB round {r}...", flush=True)
        c_rich[r], c_stats[r] = attr.load_crb_rich(r)
    return a_rich, c_rich, a_stats, c_stats


def build_rows(a_rich, c_rich):
    a_rows, c_rows = [], []
    for r in ROUNDS:
        for e in a_rich[r]:
            for gi, g in enumerate(e["gens"]):
                f = g["feature"]
                if f is None or not attr.default_keep(f):
                    continue
                a_rows.append({
                    "label": "AACR", "round": r, "iid": e["instance_id"],
                    "gen_index": gi, "feature": f, "hit": bool(g["hit"]),
                    "old_grounding": f.get("grounding"),
                })
        for url, rec in c_rich[r].items():
            ev = rec["eval"]
            if ev.get("skipped"):
                continue
            kept_idx = [
                i for i, mi in enumerate(rec["mapping"])
                if mi is not None and attr.default_keep(rec["findings"][mi])
            ]
            text_to_idx = collections.defaultdict(list)
            for i in kept_idx:
                text_to_idx[rec["cands"][i]].append(i)
            core = attr.crb_sweep.PROFILES["core"]
            for t in ev.get("true_positives", []):
                if (t.get("category") or "") not in core:
                    continue
                idxs = text_to_idx.get(t.get("matched_candidate"), [])
                if not idxs:
                    continue
                mi = rec["mapping"][idxs[0]]
                if mi is not None:
                    f = rec["findings"][mi]
                    c_rows.append({
                        "label": "CRB", "round": r, "url": url,
                        "feature": f, "hit": True, "old_grounding": f.get("grounding"),
                    })
            for text in {x["candidate"] for x in ev.get("false_positives", [])}:
                idxs = text_to_idx.get(text, [])
                if not idxs:
                    continue
                mi = rec["mapping"][idxs[0]]
                if mi is not None:
                    f = rec["findings"][mi]
                    c_rows.append({
                        "label": "CRB", "round": r, "url": url,
                        "feature": f, "hit": False, "old_grounding": f.get("grounding"),
                    })
    return a_rows, c_rows


def main():
    t0 = time.time()
    a_rich, c_rich, a_stats, c_stats = load_rich()
    a_rows, c_rows = build_rows(a_rich, c_rich)
    print(f"rows: AACR={len(a_rows)} CRB={len(c_rows)} (load {time.time()-t0:.1f}s)", flush=True)

    # CRB url -> instance_id + snapshot dir + diff file
    url_iid = {}
    for r in ROUNDS:
        for fp in glob.glob(str(attr.BENCH / f"work/arms/crb-neutral-noskip-r{r}/results/*.json")):
            j = json.load(open(fp, encoding="utf-8"))
            if isinstance(j, dict) and "url" in j:
                url_iid[j["url"]] = j.get("instance_id")
    snapshot_root = (attr.CRB_DATA_ROOT / "repo-snapshots") if attr.CRB_DATA_ROOT is not None else None
    crb_diff_by_url = {}
    rows_json = (attr.CRB_DATA_ROOT / "rows.json") if attr.CRB_DATA_ROOT is not None else None
    if rows_json is not None and rows_json.exists():
        for x in json.load(open(rows_json, encoding="utf-8")):
            if x.get("url") and x.get("path"):
                crb_diff_by_url[x["url"]] = attr.CRB_DATA_ROOT / x["path"]

    # AACR PR -> diff file paths (for production-like diff-only reader)
    a_changed_cache = {}
    a_result_cache = {}
    a_diff_failures = 0

    def aacr_result(round_no, iid):
        key = (round_no, iid)
        if key not in a_result_cache:
            fp = attr.joint.A_RD / f"20261230-p-gateway-v41-full139-nofilter-r{round_no}" / f"{iid}.json"
            try:
                a_result_cache[key] = json.load(open(fp, encoding="utf-8"))
            except Exception:
                a_result_cache[key] = None
        return a_result_cache[key]

    def aacr_changed_paths(round_no, iid):
        res = aacr_result(round_no, iid)
        if not res:
            return set()
        cache_key = (res.get("repo"), res.get("base_commit"), res.get("head_commit"))
        if cache_key in a_changed_cache:
            return a_changed_cache[cache_key]
        repo = str(res.get("repo") or "")
        repo_dir = (attr.AACR_REPO / repo.replace("/", "__")) if attr.AACR_REPO is not None else None
        changed = set()
        if repo_dir is not None and repo_dir.exists() and res.get("base_commit") and res.get("head_commit"):
            try:
                cp = subprocess.run(
                    ["git", "-C", str(repo_dir), "diff", "--name-only", "-z",
                     res["base_commit"], res["head_commit"]],
                    capture_output=True, timeout=60,
                )
                if cp.returncode == 0:
                    for raw in cp.stdout.decode("utf-8", "replace").split("\0"):
                        p = path_norm(raw)
                        if p:
                            changed.add(p)
            except Exception:
                nonlocal a_diff_failures
                a_diff_failures += 1
        a_changed_cache[cache_key] = changed
        return changed

    text_cache = {}

    def get_text(row, path):
        """Head-side file text with production 2MB cap; None when unavailable."""
        p = path_norm(path)
        if not p:
            return None
        f = row["feature"]
        if row["label"] == "AACR":
            repo = f.get("_repo")
            commit = f.get("_commit")
            if not repo or not commit:
                return None
            key = ("A", repo, commit, p)
        else:
            url = f.get("_url") or row.get("url")
            if not url:
                return None
            key = ("C", url, p)
        if key in text_cache:
            return text_cache[key]
        if row["label"] == "AACR":
            text = attr.aacr_file_text(f.get("_repo"), f.get("_commit"), p)
        else:
            url = f.get("_url") or row.get("url")
            iid = url_iid.get(url)
            sd = (snapshot_root / iid) if (snapshot_root is not None and iid) else None
            text = attr.crb_file_text(url, sd, p)
        if text is not None and len(text.encode("utf-8")) > MAX_FILE_BYTES:
            text = None
        text_cache[key] = text
        return text

    diff_cache = {}

    def changed_paths(row):
        if row["label"] == "AACR":
            return aacr_changed_paths(row["round"], row["iid"])
        url = row.get("url") or row["feature"].get("_url")
        if url in diff_cache:
            return diff_cache[url]
        diff_path = crb_diff_by_url.get(url)
        changed = set()
        if diff_path is not None and diff_path.is_file():
            try:
                changed = parse_diff_paths(diff_path.read_text(encoding="utf-8", errors="replace"))
            except Exception:
                changed = set()
        diff_cache[url] = changed
        return changed

    blobs = []
    blob_ids = {}
    blob_bytes = [0]

    def blob_id(text):
        if text is None:
            return None
        if text in blob_ids:
            return blob_ids[text]
        idx = len(blobs)
        blobs.append(text)
        blob_ids[text] = idx
        blob_bytes[0] += len(text)
        return idx

    records = []
    cited_stats = collections.Counter()
    all_rows = a_rows + c_rows
    for idx, row in enumerate(all_rows):
        f = row["feature"]
        f_file = f.get("file")
        file_text = get_text(row, f_file)
        if file_text is None:
            cited_stats["missing_file_text"] += 1
        changed = changed_paths(row)
        evidence = [str(x) for x in (f.get("evidence") or [])]
        cited_full, cited_diff = {}, {}
        for e in evidence:
            cp = cited_path_of(e)
            if not cp:
                continue
            cp_norm = path_norm(cp)
            cited_stats["entries_with_cited_path"] += 1
            if cp in cited_full:
                continue
            text = get_text(row, cp_norm)
            if text is None:
                cited_stats["cited_unreadable"] += 1
                continue
            cited_stats["cited_readable"] += 1
            cited_full[cp] = blob_id(text)
            if cp_norm in changed:
                cited_diff[cp] = cited_full[cp]
                cited_stats["cited_in_diff"] += 1
            else:
                cited_stats["cited_not_in_diff"] += 1
        records.append({
            "id": idx,
            "file": f_file,
            "evidence": evidence,
            "fileBlob": blob_id(file_text),
            "citedFull": cited_full,
            "citedDiff": cited_diff,
            "_changed_count": len(changed),
        })
    print(
        f"prepared {len(records)} records, blobs={len(blobs)} ({blob_bytes[0]/1e6:.1f}M chars), "
        f"cited={dict(cited_stats)}, aacr_diff_failures={a_diff_failures}",
        flush=True,
    )

    node_script = RES / "20261231-evidence-grounding-recompute.mjs"
    payload = {"minMatchChars": MIN_MATCH_CHARS, "blobs": blobs, "records": records}
    tmp = tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8")
    try:
        json.dump(payload, tmp, ensure_ascii=False)
        tmp.close()
        print("running compiled grounder...", flush=True)
        cp = subprocess.run(
            ["node", str(node_script), tmp.name],
            capture_output=True, text=True, encoding="utf-8", timeout=600,
        )
        if cp.returncode != 0:
            raise RuntimeError(f"node grounder failed rc={cp.returncode}: {cp.stderr[:2000]}")
        if cp.stderr.strip():
            print("node stderr:", cp.stderr[:1000], flush=True)
        results = json.loads(cp.stdout)
    finally:
        try:
            Path(tmp.name).unlink(missing_ok=True)
        except Exception:
            pass
    assert len(results) == len(records), (len(results), len(records))
    for row, res in zip(all_rows, results):
        row["new_full"] = res["full"]["status"]
        row["new_diff"] = res["diff"]["status"]
        row["new_full_matched"] = res["full"]["matchedEntries"]
        row["new_diff_matched"] = res["diff"]["matchedEntries"]
    if attr.BLOB_READER is not None:
        attr.BLOB_READER.close()

    def summarize(rows):
        out = {}
        for mode in ("old_grounding", "new_full", "new_diff"):
            by_status = {s: {"n": 0, "tp": 0, "fp": 0} for s in STATUSES}
            for row in rows:
                s = row[mode]
                if s not in by_status:
                    by_status[s] = {"n": 0, "tp": 0, "fp": 0}
                by_status[s]["n"] += 1
                if row["hit"]:
                    by_status[s]["tp"] += 1
                else:
                    by_status[s]["fp"] += 1
            out[mode] = {
                s: {
                    "n": v["n"], "per_round": round(v["n"] / len(ROUNDS), 1),
                    "tp": v["tp"], "fp": v["fp"],
                    "precision": round(v["tp"] / v["n"] * 100, 1) if v["n"] else 0.0,
                }
                for s, v in by_status.items()
            }
        return out

    def summaries_by_round(rows):
        out = {}
        for mode in ("old_grounding", "new_full", "new_diff"):
            rounds = {}
            for r in ROUNDS:
                sub = [row for row in rows if row["round"] == r]
                counts = {s: {"n": 0, "tp": 0, "fp": 0} for s in STATUSES}
                for row in sub:
                    s = row[mode]
                    if s in counts:
                        counts[s]["n"] += 1
                        counts[s]["tp" if row["hit"] else "fp"] += 1
                rounds[str(r)] = counts
            out[mode] = rounds
        return out

    def transitions(rows, mode):
        trans = collections.Counter()
        for row in rows:
            trans[f"{row['old_grounding']}->{row[mode]}"] += 1
        return dict(sorted(trans.items(), key=lambda kv: -kv[1]))

    def sample_row(row):
        f = row["feature"]
        return {
            "round": row["round"], "hit": bool(row["hit"]),
            "severity": f.get("severity"), "category": f.get("category"),
            "rule": f.get("rule"), "file": f.get("file"), "line": f.get("line"),
            "old": row["old_grounding"], "new_full": row["new_full"], "new_diff": row["new_diff"],
            "evidence": [str(e)[:300] for e in (f.get("evidence") or [])[:3]],
        }

    def full_row(row):
        f = row["feature"]
        return {
            "round": row["round"], "hit": bool(row["hit"]),
            "severity": f.get("severity"), "category": f.get("category"),
            "rule": f.get("rule"), "file": f.get("file"), "line": f.get("line"),
            "old": row["old_grounding"], "new_full": row["new_full"], "new_diff": row["new_diff"],
            "new_full_matched": row.get("new_full_matched"),
            "new_diff_matched": row.get("new_diff_matched"),
            "title": str(f.get("title") or "")[:500],
            "description": str(f.get("description") or "")[:800],
            "evidence": [str(e)[:1200] for e in (f.get("evidence") or [])],
            "iid": row.get("iid") or row.get("url"),
        }

    def unique_remaining(rows, mode_key):
        grouped = {}
        for row in rows:
            if row.get(mode_key) != "unverified":
                continue
            f = row["feature"]
            key = (f.get("file"), f.get("line"), f.get("rule"), " || ".join(str(e) for e in (f.get("evidence") or [])))
            g = grouped.get(key)
            if g is None:
                g = full_row(row)
                g["rounds"] = []
                g["hit_rounds"] = []
                grouped[key] = g
            g["rounds"].append(row["round"])
            if row["hit"]:
                g["hit_rounds"].append(row["round"])
        out = list(grouped.values())
        for g in out:
            g["rounds"] = sorted(g["rounds"])
            g["hit_rounds"] = sorted(g["hit_rounds"])
        return out

    out = {
        "meta": {
            "generated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
            "grounder_impl": "packages/review-pi/dist/gate/evidence-grounding.js",
            "minMatchChars": MIN_MATCH_CHARS,
            "rounds": list(ROUNDS),
            "aacr_rows": len(a_rows), "crb_rows": len(c_rows),
            "cited_stats": dict(cited_stats),
            "aacr_diff_failures": a_diff_failures,
            "notes": {
                "old": "prior offline strict same-file replay (attr.py ground_evidence)",
                "new_full": "new compiled grounder; readFile allows any head-side file",
                "new_diff": "new compiled grounder; readFile only files in PR diff (production buildEvidenceFileReader)",
            },
        },
        "AACR": {}, "CRB": {},
    }

    for label, rows in (("AACR", a_rows), ("CRB", c_rows)):
        out[label] = {
            "rows": len(rows),
            "rows_per_round": round(len(rows) / len(ROUNDS), 1),
            "summary": summarize(rows),
            "by_round": summaries_by_round(rows),
            "transitions": {
                "full": transitions(rows, "new_full"),
                "diff": transitions(rows, "new_diff"),
            },
            "samples": {
                "unverified_to_grounded_full": [
                    sample_row(r) for r in rows
                    if r["old_grounding"] == "unverified" and r["new_full"] == "grounded"
                ][:8],
                "grounded_to_unverified_full": [
                    sample_row(r) for r in rows
                    if r["old_grounding"] == "grounded" and r["new_full"] == "unverified"
                ][:8],
                "grounded_to_unverified_diff": [
                    sample_row(r) for r in rows
                    if r["old_grounding"] == "grounded" and r["new_diff"] == "unverified"
                ][:8],
                "unverified_to_unverifiable_full": [
                    sample_row(r) for r in rows
                    if r["old_grounding"] == "unverified" and r["new_full"] == "unverifiable"
                ][:5],
                "still_unverified_full": [
                    sample_row(r) for r in rows
                    if r["old_grounding"] == "unverified" and r["new_full"] == "unverified"
                ][:5],
            },
            "remaining_unverified": {
                "full": [full_row(r) for r in rows if r["new_full"] == "unverified"],
                "diff": [full_row(r) for r in rows if r["new_diff"] == "unverified"],
                "unique_full": unique_remaining(rows, "new_full"),
                "unique_diff": unique_remaining(rows, "new_diff"),
            },
        }

    # Severity calibration recompute under each grounding definition
    calib_out = {}
    rule_names = [
        "基线（不校准）",
        "证据 unverified → 降一级",
        "P0/P1 且证据 unverified → 最高 P2",
        "P0/P1 且证据非 grounded → 降一级",
        "组合：价值类 + 证据 unverified 降一级",
        "组合：价值类 + unverified + 无 verdict 降一级",
        "组合：P0/P1 有任一信任缺口 → 最高 P2",
    ]
    rules = dict(sev.calibration_rules())
    for label, rows in (("AACR", a_rows), ("CRB", c_rows)):
        calib_out[label] = {}
        for mode in ("old_grounding", "new_full", "new_diff"):
            for row in rows:
                row["feature"]["grounding"] = row[mode]
            calib_out[label][mode] = {}
            for name in rule_names:
                m = sev.metrics(rows, rules[name])
                calib_out[label][mode][name] = {
                    "high_fp": m["high_fp"], "high_fp_per_round": round(m["high_fp"] / len(ROUNDS), 1),
                    "high_tp": m["high_tp"], "high_precision": m["high_precision"],
                    "weighted_precision": m["weighted_precision"],
                    "precision": m["precision"], "n": m["n"],
                }
    out["severity_calibration"] = calib_out

    # Row-level effect of dropping unverified (not official B/F2; diagnostic)
    drop_out = {}
    for label, rows in (("AACR", a_rows), ("CRB", c_rows)):
        drop_out[label] = {}
        for mode in ("old_grounding", "new_full", "new_diff"):
            kept = [r for r in rows if r[mode] != "unverified"]
            drop = [r for r in rows if r[mode] == "unverified"]
            ktp = sum(1 for r in kept if r["hit"])
            dtp = sum(1 for r in drop if r["hit"])
            drop_out[label][mode] = {
                "kept_n": len(kept), "kept_tp": ktp, "kept_fp": len(kept) - ktp,
                "kept_precision": round(ktp / len(kept) * 100, 1) if kept else 0.0,
                "dropped_n": len(drop), "dropped_n_per_round": round(len(drop) / len(ROUNDS), 1),
                "dropped_tp": dtp, "dropped_fp": len(drop) - dtp,
                "dropped_tp_per_round": round(dtp / len(ROUNDS), 1),
                "dropped_fp_per_round": round((len(drop) - dtp) / len(ROUNDS), 1),
            }
    out["drop_unverified_row_level"] = drop_out

    (RES / "20261231-evidence-grounding-recompute.json").write_text(
        json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8"
    )

    L = []
    L.append("# 历史 evidence 新接地规则离线复算（2026-12-31）\n\n")
    L.append(
        "> 数据：默认配置行（AACR full139 三轮 + CRB noskip 三轮，官方 judge 标签；不重跑模型/judge）。"
        "AACR 为 finding 级行，CRB 为 core 判定项映射子集（与既有归因报告同口径）。"
        f"新接地规则直接加载编译产物 `packages/review-pi/dist/gate/evidence-grounding.js`，minMatchChars={MIN_MATCH_CHARS}。\n\n"
    )
    L.append("三种口径：\n\n")
    L.append("- `old`：旧离线重放（严格同文件片段匹配，与既有报告一致）；\n")
    L.append("- `new_full`：新规则 + `readFile` 可读任意 head 侧文件（文件存在时的提取/跨文件修复上限）；\n")
    L.append("- `new_diff`：新规则 + `readFile` 只允许读本 PR diff 中出现的文件（与生产 `buildEvidenceFileReader` 一致，当前生产形态）。\n\n")
    L.append(f"引用文件统计：{dict(cited_stats)}；AACR git diff 失败 {a_diff_failures} 次。\n\n")

    for label in ("AACR", "CRB"):
        o = out[label]
        L.append(f"## {label}（{o['rows']} 行，{o['rows_per_round']:.1f}/轮）\n\n")
        L.append("### 接地状态分布\n\n")
        L.append("| 口径 | grounded n(/轮) | P | unverified n(/轮) | P | unverifiable n(/轮) | P |\n")
        L.append("|---|---:|---:|---:|---:|---:|---:|\n")
        for mode, mlabel in (("old_grounding", "old"), ("new_full", "new_full"), ("new_diff", "new_diff")):
            s = o["summary"][mode]
            def cell(st):
                x = s.get(st, {"n": 0, "per_round": 0, "precision": 0})
                return f"{x['n']} ({x['per_round']:.1f}) | {x['precision']:.1f}"
            L.append(
                f"| {mlabel} | {cell('grounded')} | {cell('unverified')} | {cell('unverifiable')} |\n"
            )
        L.append("\n### 转移矩阵（old → new）\n\n")
        for mode_key, mlabel in (("full", "new_full"), ("diff", "new_diff")):
            L.append(f"**{mlabel}**\n\n")
            L.append("| 转移 | n | n/轮 | TP | FP | P |\n|---|---:|---:|---:|---:|---:|\n")
            for k, n in o["transitions"][mode_key].items():
                old_s, new_s = k.split("->", 1)
                sub = [r for r in (a_rows if label == "AACR" else c_rows)
                       if r["old_grounding"] == old_s and r[mode_key == "full" and "new_full" or "new_diff"] == new_s]
                tp = sum(1 for r in sub if r["hit"])
                L.append(f"| {old_s} → {new_s} | {n} | {n/len(ROUNDS):.1f} | {tp} | {n-tp} | {tp/n*100:.1f} |\n")
            L.append("\n")
        L.append("### 三轮分轮分布\n\n")
        L.append("| 口径 | r1 grounded/unverified/unverifiable | r2 | r3 |\n|---|---|---|---|\n")
        for mode, mlabel in (("old_grounding", "old"), ("new_full", "new_full"), ("new_diff", "new_diff")):
            cells = []
            for r in ("1", "2", "3"):
                c = o["by_round"][mode][r]
                cells.append(f"{c['grounded']['n']}/{c['unverified']['n']}/{c['unverifiable']['n']}")
            L.append(f"| {mlabel} | " + " | ".join(cells) + " |\n")
        L.append("\n### 样例\n\n")
        sample_titles = {
            "unverified_to_grounded_full": "旧 unverified → 新 grounded（full）",
            "grounded_to_unverified_full": "旧 grounded → 新 unverified（full，行感知/提取变化导致的误杀候选）",
            "grounded_to_unverified_diff": "旧 grounded → 新 unverified（diff-only）",
            "unverified_to_unverifiable_full": "旧 unverified → 新 unverifiable（full）",
            "still_unverified_full": "仍为 unverified（full）",
        }
        for key, title in sample_titles.items():
            arr = o["samples"].get(key) or []
            if not arr:
                continue
            L.append(f"**{title}**（前 {min(len(arr), 3)} 条）\n\n")
            for s in arr[:3]:
                ev = " || ".join(s["evidence"])[:260]
                L.append(
                    f"- r{s['round']} {'TP' if s['hit'] else 'FP'} `{s['severity']}` {s['category']} / {s['rule']} "
                    f"`{s['file']}:{s['line']}`；old={s['old']} full={s['new_full']} diff={s['new_diff']}；evidence: {ev}\n"
                )
            L.append("\n")

    L.append("## 依赖 ground 信号的 severity 校准复算\n\n")
    L.append("| 集合 | 口径 | 规则 | 高严重级 FP(/轮) | 高严重级 TP | 高严重级 P | weighted P |\n|---|---|---|---:|---:|---:|---:|\n")
    for label in ("AACR", "CRB"):
        for mode, mlabel in (("old_grounding", "old"), ("new_full", "new_full"), ("new_diff", "new_diff")):
            for name in rule_names:
                m = calib_out[label][mode][name]
                L.append(
                    f"| {label} | {mlabel} | {name} | {m['high_fp_per_round']:.1f} | {m['high_tp']} | "
                    f"{m['high_precision']:.1f} | {m['weighted_precision']:.1f} |\n"
                )
    L.append("\n## 行级 drop unverified 诊断（非官方 B/F2）\n\n")
    L.append("| 集合 | 口径 | 保留 n | 保留 P | 丢弃 n(/轮) | 丢弃 TP(/轮) | 丢弃 FP(/轮) |\n|---|---|---:|---:|---:|---:|---:|\n")
    for label in ("AACR", "CRB"):
        for mode, mlabel in (("old_grounding", "old"), ("new_full", "new_full"), ("new_diff", "new_diff")):
            m = drop_out[label][mode]
            L.append(
                f"| {label} | {mlabel} | {m['kept_n']} | {m['kept_precision']:.1f} | {m['dropped_n_per_round']:.1f} | "
                f"{m['dropped_tp_per_round']:.1f} | {m['dropped_fp_per_round']:.1f} |\n"
            )

    L.append("\n## 剩余 unverified 全量清单（去重后）\n\n")
    for label in ("AACR", "CRB"):
        for mode_key, mlabel in (("unique_full", "new_full"), ("unique_diff", "new_diff")):
            arr = out[label]["remaining_unverified"][mode_key]
            L.append(f"### {label} · {mlabel}（{len(arr)} 条去重 finding）\n\n")
            L.append("| 轮次 | 判定 | 严重级/类别 | rule | file:line | evidence |\n|---|---|---|---|---|---|\n")
            for g in arr:
                rounds_txt = ",".join(f"r{x}" for x in g["rounds"])
                hit_txt = "TP" if g["hit_rounds"] else "FP"
                if g["hit_rounds"] and len(g["hit_rounds"]) < len(g["rounds"]):
                    hit_txt = f"TP/FP({','.join('r'+str(x) for x in g['hit_rounds'])})"
                ev = " || ".join(g["evidence"])[:450].replace("\n", " ").replace("|", "\\|")
                title = " ".join(g.get("title", "").split())[:120]
                L.append(
                    f"| {rounds_txt} | {hit_txt} | {g['severity']}/{g['category']} | {g['rule']} | "
                    f"`{g['file']}:{g['line']}` | {title} — {ev} |\n"
                )
            L.append("\n")

    L.append("\n## 结论与口径提醒\n\n")
    for label in ("AACR", "CRB"):
        s = out[label]["summary"]
        t = out[label]["transitions"]
        old_u = s["old_grounding"]["unverified"]["n"]
        full_u = s["new_full"]["unverified"]["n"]
        diff_u = s["new_diff"]["unverified"]["n"]
        full_g = t["full"].get("unverified->grounded", 0)
        diff_g = t["diff"].get("unverified->grounded", 0)
        mis_full = t["full"].get("grounded->unverified", 0)
        mis_diff = t["diff"].get("grounded->unverified", 0)
        old_g = s["old_grounding"]["grounded"]["n"]
        L.append(
            f"- **{label}**：unverified {old_u}（{old_u/len(ROUNDS):.1f}/轮）→ new_full {full_u}（{full_u/len(ROUNDS):.1f}/轮）/ "
            f"new_diff {diff_u}（{diff_u/len(ROUNDS):.1f}/轮）；旧 unverified 中 {full_g}/{old_u}（{full_g/old_u*100:.1f}%）恢复 grounded（full）、"
            f"{diff_g}/{old_u}（{diff_g/old_u*100:.1f}%）在 diff-only 下也 grounded；旧 grounded {old_g} 条中变为 unverified 的为 "
            f"full {mis_full} / diff {mis_diff}。\n"
        )
    a_s, c_s = out["AACR"]["summary"], out["CRB"]["summary"]
    a_t, c_t = out["AACR"]["transitions"], out["CRB"]["transitions"]
    a_newly_g = [r for r in a_rows if r["old_grounding"] == "unverified" and r["new_full"] == "grounded"]
    c_newly_g = [r for r in c_rows if r["old_grounding"] == "unverified" and r["new_full"] == "grounded"]
    a_ng_p = sum(1 for r in a_newly_g if r["hit"]) / len(a_newly_g) * 100 if a_newly_g else 0.0
    c_ng_p = sum(1 for r in c_newly_g if r["hit"]) / len(c_newly_g) * 100 if c_newly_g else 0.0
    L.append(
        f"- 新恢复 grounded 的 cohort 精确率：AACR {a_ng_p:.1f}%、CRB {c_ng_p:.1f}%（低于旧 grounded 的 "
        f"{a_s['old_grounding']['grounded']['precision']:.1f}% / {c_s['old_grounding']['grounded']['precision']:.1f}%）。"
        f"修复后 AACR grounded P {a_s['new_full']['grounded']['precision']:.1f}% vs unverified P {a_s['new_full']['unverified']['precision']:.1f}%（n={a_s['new_full']['unverified']['n']}），"
        f"CRB grounded P {c_s['new_full']['grounded']['precision']:.1f}% vs unverified P {c_s['new_full']['unverified']['precision']:.1f}%（n={c_s['new_full']['unverified']['n']}）。\n"
    )
    L.append(
        "- **用途结论**：旧 unverified 的强 FP 信号主要来自格式假阴性；修复后 unverified 极少（AACR diff-only 约 11.7/轮、CRB 9.0/轮），"
        "且 AACR 新旧 status 的精确率差基本消失、CRB 剩余 unverified 样本量太小且 P 极低。此前基于旧 unverified 的 "
        "`drop unverified` / `unverified 降一级` 收益不能直接沿用；severity 校准表已显示收益大幅缩水。\n"
    )
    L.append(
        "- **口径**：`new_full` 是文件可读时的上限；`new_diff` 才接近当前生产 `buildEvidenceFileReader`（跨文件且不在 diff 内的引用会变成 "
        "`unverifiable` fail-open）。本复算只验证接地代码规则，不包含 #1 提示词格式变更的生成侧影响；历史 evidence 仍是旧提示词产物。\n"
    )
    L.append("- 默认 `evidence.mode=warn` 仍不改变输出；若后续考虑 `drop` 或 severity 降级，请以 `new_diff` 口径与剩余 unverified 样本为准。\n")
    L.append("- 产物：`research/20261231-evidence-grounding-recompute.{py,mjs,md,json}`。\n")

    (RES / "20261231-evidence-grounding-recompute.md").write_text("".join(L), encoding="utf-8")
    print("wrote", RES / "20261231-evidence-grounding-recompute.md", f"({time.time()-t0:.1f}s)")
    for label in ("AACR", "CRB"):
        s = out[label]["summary"]
        print(label, {k: {st: v["n"] for st, v in s[k].items()} for k in s})
        print(" transitions full", out[label]["transitions"]["full"])
        print(" transitions diff", out[label]["transitions"]["diff"])


if __name__ == "__main__":
    main()
