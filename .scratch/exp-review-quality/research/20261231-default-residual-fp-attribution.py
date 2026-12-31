#!/usr/bin/env python3
"""Default-config residual FP attribution + constrained rule search (2026-12-31).

Baseline = current production code defaults:
  confidence >= 0.5 AND NOT (severity == P3 AND category in {可读性, 可维护})
  (genericReview suppresses P3 可读性/可维护; severity.min=P3 is a no-op).

Data: AACR full139 3 rounds (gateway nofilter) + CRB noskip 3 rounds, official
judge outputs + audit verdicts, no model/judge rerun. CRB candidate->finding
mapping is approximate (same as prior offline sweeps).

Adds per-finding evidence grounding replay (same deterministic rules as
packages/review-pi/src/gate/evidence-grounding.ts; minMatchChars=30) against
head-side snapshots, and a heuristic near-duplicate flag. Rule search keeps
only rules that reduce FP while AACR B and CRB core F2 drop <= 0.5pp.
"""
from __future__ import annotations

import collections
import glob
import importlib.util
import json
import os
import random
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
BENCH = ROOT / "bench/reviewAgent-bench"
RES = Path(__file__).resolve().parent
ROUNDS = (1, 2, 3)
LANG_ORDER = ["c", "cpp", "csharp", "go", "java", "javascript", "php", "python", "rust", "typescript"]
READ_CATS = ("可读性", "可维护", "可维护性")
DEFAULT_READ = ("可读性", "可维护")
FP_TOL = 0.5  # pp allowed B / F2 drop


def load_mod(name, path):
    spec = importlib.util.spec_from_file_location(name, str(path))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


joint = load_mod("joint", RES / "20261231-high-trust-joint-analysis.py")
val = load_mod("val", RES / "20261231-high-trust-rule-v1-validation.py")
crb_sweep = joint.crb_sweep


# ---------------- evidence grounding (port of evidence-grounding.ts) ----------------
EVIDENCE_REFERENCE = re.compile(r"^(.*?):\d+(?:-\d+)?\s+(?:—|–|-)\s+(.+)$", re.S)


def _looks_like_code(text):
    if len(text) < 8:
        return False
    return bool(re.search(r"[(){}\[\]=<>+\-*/&|!?:;]", text) or re.search(r"[A-Za-z_]\w*\s*\(", text))


def _norm_ws(text):
    return re.sub(r"\s+", " ", text).strip()


def evidence_segments(entry):
    m = EVIDENCE_REFERENCE.match(entry.strip())
    body = m.group(2) if m else entry
    out = []
    for seg in re.split(r"\r?\n|;|\.{3,}|…", body):
        seg = re.sub(r"^[\s`\"'*\-•]+", "", seg)
        seg = re.sub(r"[\s`\"']+$", "", seg)
        seg = _norm_ws(seg)
        if _looks_like_code(seg):
            out.append(seg)
    return out


def ground_evidence(evidence, file_text, min_chars=30):
    entries = [e for e in (evidence or []) if isinstance(e, str) and e.strip()]
    if file_text is None:
        return "unverifiable"
    nf = _norm_ws(file_text)
    window = max(8, min(200, int(min_chars)))
    for entry in entries:
        for seg in evidence_segments(entry):
            needle = seg if len(seg) <= window else seg[:window]
            if needle in nf:
                return "grounded"
    return "unverified"


class GitBlobReader:
    """Batch git cat-file --batch reader for AACR head-side files."""

    def __init__(self, repo_root):
        self.repo_root = Path(repo_root)
        self.procs = {}
        self.cache = {}

    @staticmethod
    def _read_exact(stream, n):
        buf = bytearray()
        while len(buf) < n:
            chunk = stream.read(n - len(buf))
            if not chunk:
                break
            buf += chunk
        return bytes(buf)

    def read(self, repo, commit, path):
        key = (repo, commit, path)
        if key in self.cache:
            return self.cache[key]
        repo_dir = self.repo_root / repo.replace("/", "__")
        proc = self.procs.get(repo_dir)
        if proc is None:
            if not repo_dir.exists():
                self.cache[key] = None
                return None
            proc = subprocess.Popen(
                ["git", "-C", str(repo_dir), "cat-file", "--batch"],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            )
            self.procs[repo_dir] = proc
        try:
            proc.stdin.write(f"{commit}:{path}\n".encode("utf-8"))
            proc.stdin.flush()
            header = proc.stdout.readline()
        except Exception:
            self.cache[key] = None
            return None
        text = None
        if b" blob " in header:
            try:
                size = int(header.split()[2])
                data = self._read_exact(proc.stdout, size)
                self._read_exact(proc.stdout, 1)
                text = data.decode("utf-8", "replace")
            except Exception:
                text = None
        self.cache[key] = text
        return text

    def close(self):
        for proc in self.procs.values():
            try:
                proc.stdin.close()
                proc.terminate()
            except Exception:
                pass
        self.procs.clear()


def resolve_dir(env_name, candidates):
    if os.getenv(env_name):
        p = Path(os.getenv(env_name))
        if p.exists():
            return p
    for p in candidates:
        if p.exists():
            return p
    return None


# ---------------- feature helpers ----------------
def conf(f):
    return f.get("confidence") or 0.0


def cat(f):
    return str(f.get("category") or "")


def is_readmaint(f):
    return cat(f) in READ_CATS


def is_p3_readmaint(f):
    return f.get("severity") == "P3" and cat(f) in DEFAULT_READ


def default_keep(f):
    return conf(f) >= 0.5 and not is_p3_readmaint(f)


def reason(f):
    return f.get("reasonCode")


def salience(f):
    s = f.get("salience")
    return float(s) if isinstance(s, (int, float)) else None


def rule_prefix(f):
    return str(f.get("rule") or "").split("-")[0]


def conf_bin(f):
    c = conf(f)
    if c < 0.5:
        return "<0.5"
    if c < 0.6:
        return "0.5-0.6"
    if c < 0.7:
        return "0.6-0.7"
    if c < 0.8:
        return "0.7-0.8"
    if c < 0.9:
        return "0.8-0.9"
    return "0.9-1.0"


def sal_bin(f):
    s = salience(f)
    if s is None:
        return "无(未验证)"
    if s < 0.4:
        return "<0.4"
    if s < 0.6:
        return "0.4-0.6"
    return ">=0.6"


def reason_bucket(f):
    rc = reason(f)
    if f.get("has_verdict") is not True or rc is None:
        return "无 verdict"
    if rc in ("none",):
        return "none"
    return str(rc)


def dup_flag_cluster(items, text_of, key_of, conf_of):
    """Mark lower-ranked near-duplicate findings in one PR/URL.

    items: list of dicts/objects with feature; returns set of indices marked duplicate.
    Conservative heuristic: same file & abs line<=5 & (same rule or sim>=0.5), or
    sim>=0.8 anywhere in the PR.
    """
    order = sorted(range(len(items)), key=lambda i: (-conf_of(items[i]), i))
    reps = []
    dup = set()
    for i in order:
        f = items[i]
        my_text = text_of(i)
        hit = False
        for j, rep_text in reps:
            g = items[j]
            if key_of(f) == key_of(g):
                hit = True
                break
            sim = crb_sweep.sim(my_text, rep_text)
            if sim >= 0.8:
                hit = True
                break
            if str(f.get("file") or "") == str(g.get("file") or "") and abs(int(f.get("line") or 0) - int(g.get("line") or 0)) <= 5:
                if (f.get("rule") or "") == (g.get("rule") or "") or sim >= 0.5:
                    hit = True
                    break
        if hit:
            dup.add(i)
        else:
            reps.append((i, my_text))
    return dup


# ---------------- AACR rich loader ----------------
AACR_REPO = resolve_dir("AACR_REPO_DIR", [
    Path("D:/Project/bench/aacr-bench/evaluation/repo"),
    BENCH / "work/aacr/repo",
])
BLOB_READER = GitBlobReader(AACR_REPO) if AACR_REPO is not None else None
AACR_FILE_CACHE = {}


def aacr_file_text(repo, commit, path):
    key = (repo, commit, path)
    if key in AACR_FILE_CACHE:
        return AACR_FILE_CACHE[key]
    text = None
    if BLOB_READER is not None:
        text = BLOB_READER.read(repo, commit, path)
    AACR_FILE_CACHE[key] = text
    return text


def load_aacr_rich(r):
    metrics = json.load(open(joint.A_METRICS / f"metrics-round-{r}-deepseek-v4-pro.json", encoding="utf-8"))
    rd = joint.A_RD / f"20261230-p-gateway-v41-full139-nofilter-r{r}"
    entries = []
    unmapped_gen = 0
    missing_ground_text = 0
    for e in metrics["eval_res"]:
        iid = e["instance_id"]
        res = json.load(open(rd / f"{iid}.json", encoding="utf-8"))
        audit = json.load(open(res["audit_path"], encoding="utf-8")) if res.get("audit_path") else {}
        vmap = collections.defaultdict(list)
        for v in (audit.get("verification") or {}).get("verdicts") or []:
            vmap[(joint.norm(v.get("file")), int(v.get("line") or 0), str(v.get("title") or "").strip())].append(v)
        audit_findings = {}
        for af in audit.get("findings") or []:
            k = (joint.norm(af.get("file")), int(af.get("line") or 0), str(af.get("title") or "").strip())
            audit_findings[k] = af
        repo = res.get("repo")
        commit = res.get("head_commit")
        pool = collections.defaultdict(list)
        for x in res.get("review_output") or []:
            key = (joint.norm(x.get("file")), int(x.get("line") or 0), str(x.get("summary") or "").strip())
            arr = vmap.get(key, [])
            v = arr[0] if arr else None
            af = audit_findings.get(key)
            evidence = (af or {}).get("evidence") if af else []
            file_text = aacr_file_text(repo, commit, joint.norm(x.get("file")))
            if file_text is None:
                missing_ground_text += 1
            feat = {
                "confidence": x.get("confidence"),
                "severity": x.get("severity"),
                "category": x.get("category"),
                "rule": x.get("rule"),
                "file": joint.norm(x.get("file")),
                "line": int(x.get("line") or 0),
                "grounding": ground_evidence(evidence, file_text),
                "evidence": list(evidence or []),
                "_repo": repo,
                "_commit": commit,
                "evidence_count": len(evidence or []),
                **joint.verdict_features(v),
            }
            gkey = (joint.note_of(x), joint.norm(x.get("file")), int(x.get("line") or 0))
            pool[gkey].append({"feature": feat, "text": joint.note_of(x)})
        gens = []
        for g in e.get("generated_comments") or []:
            gkey = (g.get("note"), joint.norm(g.get("path")), int(g.get("from_line") or 0))
            item = pool[gkey].pop(0) if pool[gkey] else None
            if item is None:
                unmapped_gen += 1
            gens.append({
                "feature": item["feature"] if item else None,
                "text": item["text"] if item else str(g.get("note") or ""),
                "hit": g.get("hit_new_gt") is True,
                "matched": g.get("matched_gt_indices") or [],
            })
        entries.append({"instance_id": iid, "expected_gt": len(e.get("comments") or []), "gens": gens})
    # duplicate-suspect flag among default-kept gens in this PR
    for e in entries:
        kept = [(idx, g) for idx, g in enumerate(e["gens"]) if g["feature"] is not None and default_keep(g["feature"])]
        items = [g["feature"] for _, g in kept]
        texts = [g["text"] for _, g in kept]
        dup = dup_flag_cluster(
            items,
            lambda i: texts[i],
            lambda f: (f.get("file"), f.get("line"), f.get("rule")),
            lambda f: conf(f),
        )
        for pos, (idx, g) in enumerate(kept):
            g["feature"]["dup_suspect"] = pos in dup
        for idx, g in enumerate(e["gens"]):
            if g["feature"] is not None and "dup_suspect" not in g["feature"]:
                g["feature"]["dup_suspect"] = False
    stats = {
        "round": r,
        "prs": len(entries),
        "generated": sum(len(e["gens"]) for e in entries),
        "unmapped_generated": unmapped_gen,
        "missing_grounding_file": missing_ground_text,
    }
    return entries, stats


# ---------------- CRB rich loader ----------------
CRB_DATA_ROOT = resolve_dir("CRB_DATA_ROOT", [
    BENCH / "work/crb-offline",
    Path("D:/Project/bench/reviewAgent-bench/work/crb-offline"),
])
CRB_FILE_CACHE = {}


def crb_file_text(url, snapshot_dir, path):
    key = (url, path)
    if key in CRB_FILE_CACHE:
        return CRB_FILE_CACHE[key]
    text = None
    if snapshot_dir is not None:
        fp = snapshot_dir / path
        if fp.is_file():
            try:
                text = fp.read_text(encoding="utf-8", errors="replace")
            except Exception:
                text = None
    CRB_FILE_CACHE[key] = text
    return text


def load_crb_rich(r):
    records, _, _ = joint.enrich_crb_round(r)
    arm = BENCH / f"work/arms/crb-neutral-noskip-r{r}/results"
    instance_by_url = {}
    for f in glob.glob(str(arm / "*.json")):
        j = json.load(open(f, encoding="utf-8"))
        if "url" in j:
            instance_by_url[j["url"]] = j.get("instance_id")
    snapshot_root = (CRB_DATA_ROOT / "repo-snapshots") if CRB_DATA_ROOT is not None else None
    stats = {"round": r, "finding_rows": 0, "missing_grounding_file": 0}
    for url, rec in records.items():
        iid = instance_by_url.get(url)
        snap_dir = (snapshot_root / iid) if (snapshot_root is not None and iid) else None
        findings = rec["findings"]
        # attach grounding + text
        for f in findings:
            evidence = f.get("evidence")
            path = joint.norm(f.get("file"))
            text = crb_file_text(url, snap_dir, path) if path else None
            if text is None:
                stats["missing_grounding_file"] += 1
            f["grounding"] = ground_evidence(evidence, text)
            f["evidence"] = list(evidence or [])
            f["_url"] = url
            f["evidence_count"] = len(evidence or [])
            f["_text"] = (f.get("title") or "") + "\n" + (f.get("description") or "")
            stats["finding_rows"] += 1
        kept = [(idx, f) for idx, f in enumerate(findings) if default_keep(f)]
        items = [f for _, f in kept]
        texts = [f["_text"] for _, f in kept]
        dup = dup_flag_cluster(
            items,
            lambda i: texts[i],
            lambda f: (f.get("file"), f.get("line"), f.get("rule")),
            lambda f: conf(f),
        )
        for pos, (idx, f) in enumerate(kept):
            f["dup_suspect"] = pos in dup
        for f in findings:
            if "dup_suspect" not in f:
                f["dup_suspect"] = False
    return records, stats


def load_language_maps():
    a = {}
    for lang in LANG_ORDER:
        p = BENCH / f"work/aacr/datasets/aacr_bench_v2_1_{lang}.jsonl"
        for line in p.read_text(encoding="utf-8").splitlines():
            if line.strip():
                a[json.loads(line)["instance_id"]] = lang
    c = {}
    stats_path = (CRB_DATA_ROOT / "stats.json") if CRB_DATA_ROOT is not None else None
    if stats_path and stats_path.exists():
        for x in json.load(open(stats_path, encoding="utf-8")):
            lang = x.get("language")
            if not lang:
                lang = {"discourse": "ruby", "sentry": "python", "keycloak": "java"}.get(x["repo"], "unknown")
            c[x["url"]] = lang.lower()
    return a, c


# ---------------- attribution rows ----------------
def aacr_default_rows(entries, lang_map):
    rows = []
    for e in entries:
        for g in e["gens"]:
            f = g["feature"]
            if f is None or not default_keep(f):
                continue
            rows.append({"feature": f, "hit": bool(g["hit"]), "lang": lang_map.get(e["instance_id"], "unknown")})
    return rows


def crb_default_rows(records, lang_map):
    """Official TP/FP judgement items mapped to findings (core TP, all FP)."""
    rows = []
    other = 0
    for url, rec in records.items():
        e = rec["eval"]
        if e.get("skipped"):
            continue
        # candidate text -> kept candidate indices (default-kept finding)
        kept_idx = [
            i for i, mi in enumerate(rec["mapping"])
            if mi is not None and default_keep(rec["findings"][mi])
        ]
        text_to_idx = collections.defaultdict(list)
        for i in kept_idx:
            text_to_idx[rec["cands"][i]].append(i)
        lang = lang_map.get(url, "unknown")
        core = crb_sweep.PROFILES["core"]
        for t in e.get("true_positives", []):
            if (t.get("category") or "") not in core:
                continue
            text = t.get("matched_candidate")
            idxs = text_to_idx.get(text, [])
            if not idxs:
                continue
            mi = rec["mapping"][idxs[0]]
            if mi is not None:
                rows.append({"feature": rec["findings"][mi], "hit": True, "lang": lang})
        fp_texts = {x["candidate"] for x in e.get("false_positives", [])}
        for text in fp_texts:
            idxs = text_to_idx.get(text, [])
            if not idxs:
                continue
            mi = rec["mapping"][idxs[0]]
            if mi is not None:
                rows.append({"feature": rec["findings"][mi], "hit": False, "lang": lang})
    return rows


def agg_rows(rows, keyfn):
    d = collections.defaultdict(lambda: {"n": 0, "tp": 0, "fp": 0})
    for row in rows:
        k = keyfn(row)
        d[k]["n"] += 1
        if row["hit"]:
            d[k]["tp"] += 1
        else:
            d[k]["fp"] += 1
    return d


def table_rows(rows, keyfn, order=None, min_n=1):
    d = agg_rows(rows, keyfn)
    total_fp = sum(v["fp"] for v in d.values())
    out = []
    for k, v in d.items():
        if v["n"] < min_n:
            continue
        out.append({
            "key": str(k), "n": v["n"], "n_per_round": round(v["n"] / 3, 1),
            "tp": v["tp"], "fp": v["fp"], "fp_per_round": round(v["fp"] / 3, 1),
            "precision": round(v["tp"] / v["n"] * 100, 1) if v["n"] else 0.0,
            "fp_share": round(v["fp"] / total_fp * 100, 1) if total_fp else 0.0,
        })
    if order is not None:
        rank = {str(x): i for i, x in enumerate(order)}
        out.sort(key=lambda x: (rank.get(x["key"], 999), -x["n"]))
    else:
        out.sort(key=lambda x: (-x["fp"], x["key"]))
    return out


def top_rule_rows(rows, min_n=12, limit=15):
    d = agg_rows(rows, lambda r: str(r["feature"].get("rule") or ""))
    total_fp = sum(v["fp"] for v in d.values())
    out = []
    for k, v in d.items():
        if v["n"] < min_n:
            continue
        out.append({
            "rule": k, "n": v["n"], "n_per_round": round(v["n"] / 3, 1),
            "tp": v["tp"], "fp": v["fp"], "fp_per_round": round(v["fp"] / 3, 1),
            "precision": round(v["tp"] / v["n"] * 100, 1),
            "fp_share": round(v["fp"] / total_fp * 100, 1) if total_fp else 0.0,
        })
    out.sort(key=lambda x: (-x["fp"], -x["n"]))
    return out[:limit]


def cohorts(rows):
    total_fp = sum(1 for r in rows if not r["hit"])
    defs = [
        ("confidence 0.5–0.6", lambda f: 0.5 <= conf(f) < 0.6),
        ("confidence 0.6–0.7", lambda f: 0.6 <= conf(f) < 0.7),
        ("confidence >=0.7", lambda f: conf(f) >= 0.7),
        ("residual 可读/可维护（P0–P2）", lambda f: is_readmaint(f) and f.get("severity") != "P3"),
        ("P3 残余（非可读维护）", lambda f: f.get("severity") == "P3" and not is_readmaint(f)),
        ("reasonCode=duplicate_root_cause", lambda f: reason(f) == "duplicate_root_cause"),
        ("reasonCode=low_salience", lambda f: reason(f) == "low_salience"),
        ("reasonCode=style_nit/generic_advice", lambda f: reason(f) in ("style_nit", "generic_advice")),
        ("无 verdict（未验证）", lambda f: f.get("has_verdict") is not True),
        ("证据 ungrounded（unverified）", lambda f: f.get("grounding") == "unverified"),
        ("证据不可核对（unverifiable）", lambda f: f.get("grounding") == "unverifiable"),
        ("近重复嫌疑（启发式）", lambda f: bool(f.get("dup_suspect"))),
        ("高置信难例：conf>=0.7 + reason none + 非可读维护 + 有 verdict + 已接地",
         lambda f: conf(f) >= 0.7 and reason(f) == "none" and not is_readmaint(f)
         and f.get("has_verdict") is True and f.get("grounding") == "grounded"),
    ]
    out = []
    for label, fn in defs:
        sub = [r for r in rows if fn(r["feature"])]
        n = len(sub)
        tp = sum(1 for r in sub if r["hit"])
        fp = n - tp
        out.append({
            "cohort": label, "n": n, "n_per_round": round(n / 3, 1), "tp": tp, "fp": fp,
            "fp_per_round": round(fp / 3, 1), "precision": round(tp / n * 100, 1) if n else 0.0,
            "fp_share": round(fp / total_fp * 100, 1) if total_fp else 0.0,
        })
    return out


# ---------------- rule search ----------------
def rule_specs():
    base = default_keep
    def keep(pred):
        return lambda f: base(f) and pred(f)
    def has_sal_lt(t):
        return lambda f: salience(f) is None or salience(f) >= t
    def rc_not_in(vals):
        return lambda f: reason(f) not in vals
    specs = [
        ("默认基线（conf>=0.5 + 抑制P3可读/可维护）", base),
        ("conf>=0.55", keep(lambda f: conf(f) >= 0.55)),
        ("conf>=0.60", keep(lambda f: conf(f) >= 0.60)),
        ("conf>=0.65", keep(lambda f: conf(f) >= 0.65)),
        ("conf>=0.70", keep(lambda f: conf(f) >= 0.70)),
        ("drop P3 残余（severity>=P2）", keep(lambda f: f.get("severity") != "P3")),
        ("drop 全部可读/可维护", keep(lambda f: not is_readmaint(f))),
        ("drop 可维护类", keep(lambda f: cat(f) != "可维护")),
        ("drop 可读性类", keep(lambda f: cat(f) != "可读性")),
        ("drop 可测试性类", keep(lambda f: cat(f) != "可测试性")),
        ("drop 可测试性/可维护/可维护性", keep(lambda f: cat(f) not in ("可测试性", "可维护", "可维护性"))),
        ("drop rule MAINTAINABILITY*", keep(lambda f: rule_prefix(f) != "MAINTAINABILITY")),
        ("drop rule READABILITY*", keep(lambda f: rule_prefix(f) != "READABILITY")),
        ("drop rule STYLE*", keep(lambda f: rule_prefix(f) != "STYLE")),
        ("drop rule TEST*", keep(lambda f: rule_prefix(f) != "TEST")),
        ("drop rule TESTABILITY*", keep(lambda f: rule_prefix(f) != "TESTABILITY")),
        ("drop rule DOC*", keep(lambda f: rule_prefix(f) != "DOC")),
        ("drop reasonCode != none（保留未验证）", keep(lambda f: reason(f) in (None, "none"))),
        ("只保留 reasonCode=none", keep(lambda f: reason(f) == "none")),
        ("drop duplicate_root_cause", keep(lambda f: reason(f) != "duplicate_root_cause")),
        ("drop low_salience", keep(lambda f: reason(f) != "low_salience")),
        ("drop style_nit/generic_advice", keep(lambda f: reason(f) not in ("style_nit", "generic_advice"))),
        ("drop low_salience/dup/style/generic", keep(rc_not_in(("low_salience", "duplicate_root_cause", "style_nit", "generic_advice")))),
        ("drop salience<0.4", keep(has_sal_lt(0.4))),
        ("drop salience<0.5", keep(has_sal_lt(0.5))),
        ("drop salience<0.6", keep(has_sal_lt(0.6))),
        ("drop 无 verdict", keep(lambda f: f.get("has_verdict") is True)),
        ("drop 证据 unverified", keep(lambda f: f.get("grounding") != "unverified")),
        ("只保留证据 grounded", keep(lambda f: f.get("grounding") == "grounded")),
        ("drop 证据 unverifiable", keep(lambda f: f.get("grounding") != "unverifiable")),
        ("drop 近重复嫌疑", keep(lambda f: not f.get("dup_suspect"))),
        ("drop dup_root + 近重复", keep(lambda f: reason(f) != "duplicate_root_cause" and not f.get("dup_suspect"))),
        ("drop unverified + dup_root", keep(lambda f: f.get("grounding") != "unverified" and reason(f) != "duplicate_root_cause")),
        ("drop unverified + low_salience/dup/style/generic", keep(lambda f: f.get("grounding") != "unverified" and reason(f) not in ("low_salience", "duplicate_root_cause", "style_nit", "generic_advice"))),
        ("drop 可测试性 + dup/style/generic", keep(lambda f: cat(f) != "可测试性" and reason(f) not in ("duplicate_root_cause", "style_nit", "generic_advice"))),
        ("drop dup_root + conf>=0.55", keep(lambda f: reason(f) != "duplicate_root_cause" and conf(f) >= 0.55)),
        ("drop 可维护类 + conf>=0.55", keep(lambda f: cat(f) != "可维护" and conf(f) >= 0.55)),
        ("drop unverified 且 conf<0.6", keep(lambda f: not (f.get("grounding") == "unverified" and conf(f) < 0.6))),
        ("drop unverified 且 conf<0.7", keep(lambda f: not (f.get("grounding") == "unverified" and conf(f) < 0.7))),
        ("drop unverified 且 conf<0.8", keep(lambda f: not (f.get("grounding") == "unverified" and conf(f) < 0.8))),
        ("drop low_salience 且 conf<0.7", keep(lambda f: not (reason(f) == "low_salience" and conf(f) < 0.7))),
        ("drop low_salience 且 conf<0.6", keep(lambda f: not (reason(f) == "low_salience" and conf(f) < 0.6))),
        ("drop TESTABILITY* + DOC*", keep(lambda f: rule_prefix(f) not in ("TESTABILITY", "DOC"))),
        ("drop TESTABILITY* + 证据 unverifiable", keep(lambda f: rule_prefix(f) != "TESTABILITY" and f.get("grounding") != "unverifiable")),
        ("drop TESTABILITY* + 证据 unverifiable + DOC*", keep(lambda f: rule_prefix(f) not in ("TESTABILITY", "DOC") and f.get("grounding") != "unverifiable")),
        ("drop TESTABILITY* + style_nit/generic_advice", keep(lambda f: rule_prefix(f) != "TESTABILITY" and reason(f) not in ("style_nit", "generic_advice"))),
        ("drop TESTABILITY* + unverified 且 conf<0.7", keep(lambda f: rule_prefix(f) != "TESTABILITY" and not (f.get("grounding") == "unverified" and conf(f) < 0.7))),
        ("drop MAINTAINABILITY* + style_nit/generic_advice", keep(lambda f: rule_prefix(f) != "MAINTAINABILITY" and reason(f) not in ("style_nit", "generic_advice"))),
    ]
    return specs


def eval_rule(specs, a_rich, c_rich):
    out = []
    for name, pred in specs:
        a_pr = {r: val.aacr_pr_round(a_rich[r], pred) for r in ROUNDS}
        a_sum = val.aggregate_rounds(a_pr)
        a_pool = val.aacr_metrics(a_sum)
        a_rounds = {str(r): val.aacr_metrics(a_pr[r]) for r in ROUNDS}
        c_pr = {r: val.crb_pr_round(c_rich[r], pred, "core") for r in ROUNDS}
        c_sum = val.aggregate_crb_rounds(c_pr)
        c_pool = val.crb_metrics(c_sum)
        c_rounds = {str(r): val.crb_metrics(c_pr[r]) for r in ROUNDS}
        out.append({
            "name": name, "pred": pred,
            "aacr_pool": a_pool, "aacr_rounds": a_rounds, "aacr_pr": a_pr, "aacr_sum": a_sum,
            "crb_pool": c_pool, "crb_rounds": c_rounds, "crb_pr": c_pr, "crb_sum": c_sum,
        })
    return out


def paired_bootstrap(base, rule, dataset, n=1500, seed=42):
    rng = random.Random(seed)
    if dataset == "aacr":
        keys = sorted(set(base["aacr_sum"]) | set(rule["aacr_sum"]))
    else:
        keys = sorted(set(base["crb_sum"]) | set(rule["crb_sum"]))
    deltas = []
    for _ in range(n):
        idx = [rng.choice(keys) for _ in keys]
        if dataset == "aacr":
            def metric(res):
                s = val.aacr_metrics({k: res["aacr_sum"].get(k, {"findings": 0, "hits": 0, "covered": 0, "expected": 0}) for k in idx})
                return s["B"]
            deltas.append(metric(rule) - metric(base))
        else:
            def metric(res):
                s = val.crb_metrics({k: res["crb_sum"].get(k, {"TP": 0, "FP": 0, "FN": 0, "findings": 0}) for k in idx})
                return s["F2"]
            deltas.append(metric(rule) - metric(base))
    deltas.sort()
    return [round(deltas[int(len(deltas) * 0.025)], 2), round(deltas[int(len(deltas) * 0.975)], 2)]


def fmt(x):
    return f"{x:.1f}"


def main():
    print("loading rich data (with evidence grounding replay)...", flush=True)
    a_rich, a_stats = {}, {}
    c_rich, c_stats = {}, {}
    for r in ROUNDS:
        a_rich[r], a_stats[r] = load_aacr_rich(r)
        c_rich[r], c_stats[r] = load_crb_rich(r)
        print(f"  r{r}: AACR {a_stats[r]['generated']} findings, ground-missing {a_stats[r]['missing_grounding_file']}; CRB {c_stats[r]['finding_rows']} findings, ground-missing {c_stats[r]['missing_grounding_file']}", flush=True)
    if BLOB_READER is not None:
        BLOB_READER.close()
    a_lang, c_lang = load_language_maps()

    # attribution rows (pooled over 3 rounds)
    a_rows = []
    c_rows = []
    for r in ROUNDS:
        a_rows.extend(aacr_default_rows(a_rich[r], a_lang))
        c_rows.extend(crb_default_rows(c_rich[r], c_lang))
    for label, rows in [("AACR", a_rows), ("CRB", c_rows)]:
        print(f"{label} default rows: {len(rows)} ({len(rows)/3:.1f}/round), TP {sum(1 for r in rows if r['hit'])}, FP {sum(1 for r in rows if not r['hit'])}", flush=True)

    def attr_pack(rows):
        total_n = len(rows)
        total_tp = sum(1 for r in rows if r["hit"])
        return {
            "rows": total_n, "rows_per_round": round(total_n / 3, 1),
            "tp": total_tp, "tp_per_round": round(total_tp / 3, 1),
            "fp": total_n - total_tp, "fp_per_round": round((total_n - total_tp) / 3, 1),
            "precision": round(total_tp / total_n * 100, 1) if total_n else 0.0,
            "cohorts": cohorts(rows),
            "by_confidence": table_rows(rows, lambda r: conf_bin(r["feature"]), ["<0.5", "0.5-0.6", "0.6-0.7", "0.7-0.8", "0.8-0.9", "0.9-1.0"]),
            "by_severity": table_rows(rows, lambda r: str(r["feature"].get("severity")), ["P0", "P1", "P2", "P3"]),
            "by_category": table_rows(rows, lambda r: cat(r["feature"])),
            "by_reason": table_rows(rows, lambda r: reason_bucket(r["feature"])),
            "by_salience": table_rows(rows, lambda r: sal_bin(r["feature"]), ["<0.4", "0.4-0.6", ">=0.6", "无(未验证)"]),
            "by_grounding": table_rows(rows, lambda r: str(r["feature"].get("grounding")), ["grounded", "unverified", "unverifiable"]),
            "by_dup": table_rows(rows, lambda r: "疑似重复" if r["feature"].get("dup_suspect") else "非重复"),
            "by_language": table_rows(rows, lambda r: r["lang"]),
            "by_depth": table_rows(rows, lambda r: str(r["feature"].get("verificationDepth"))),
            "by_counter": table_rows(rows, lambda r: "有 counterEvidence" if r["feature"].get("counter_evidence_len") else "无 counterEvidence"),
            "top_rules": top_rule_rows(rows),
        }

    a_attr = attr_pack(a_rows)
    c_attr = attr_pack(c_rows)

    # rule search
    specs = rule_specs()
    results = eval_rule(specs, a_rich, c_rich)
    base = results[0]
    base_a, base_c = base["aacr_pool"], base["crb_pool"]
    base_a_fp = base_a["findings"] - base_a["hits"]
    base_c_fp = base_c["FP"]
    for res in results:
        a, c = res["aacr_pool"], res["crb_pool"]
        res["delta"] = {
            "aacr_P": round(a["P"] - base_a["P"], 1),
            "aacr_R": round(a["R"] - base_a["R"], 1),
            "aacr_B": round(a["B"] - base_a["B"], 1),
            "aacr_dTP": round((a["hits"] - base_a["hits"]) / 3, 1),
            "aacr_dFP": round(((a["findings"] - a["hits"]) - base_a_fp) / 3, 1),
            "aacr_dn": round((a["findings"] - base_a["findings"]) / 3, 1),
            "crb_P": round(c["P"] - base_c["P"], 1),
            "crb_R": round(c["R"] - base_c["R"], 1),
            "crb_F2": round(c["F2"] - base_c["F2"], 1),
            "crb_dTP": round((c["TP"] - base_c["TP"]) / 3, 1),
            "crb_dFP": round((c["FP"] - base_c["FP"]) / 3, 1),
            "crb_dn": round((c["findings"] - base_c["findings"]) / 3, 1),
        }
        res["passes_constraint"] = res["delta"]["aacr_B"] >= -FP_TOL and res["delta"]["crb_F2"] >= -FP_TOL
        res["a_acr_round_dB"] = {str(r): round(res["aacr_rounds"][str(r)]["B"] - base["aacr_rounds"][str(r)]["B"], 1) for r in ROUNDS}
        res["c_round_dF2"] = {str(r): round(res["crb_rounds"][str(r)]["F2"] - base["crb_rounds"][str(r)]["F2"], 1) for r in ROUNDS}
    passing = sorted([r for r in results[1:] if r["passes_constraint"]], key=lambda r: (r["delta"]["aacr_dFP"] + r["delta"]["crb_dFP"]))
    # most FP reduction overall (even if not passing)
    by_fp = sorted(results[1:], key=lambda r: (r["delta"]["aacr_dFP"] + r["delta"]["crb_dFP"]))
    # bootstrap top passing + top FP reducers (unique)
    boot_targets = []
    for r in passing + [x for x in by_fp[:5] if x not in passing]:
        if r not in boot_targets:
            boot_targets.append(r)
    for res in boot_targets:
        res["bootstrap_delta"] = {
            "aacr_dB_ci95": paired_bootstrap(base, res, "aacr"),
            "crb_dF2_ci95": paired_bootstrap(base, res, "crb"),
        }
    robust_passing = []
    for res in passing:
        b = res.get("bootstrap_delta", {})
        ac = b.get("aacr_dB_ci95", [-999, 999])
        cc = b.get("crb_dF2_ci95", [-999, 999])
        res["robust_pass"] = res["passes_constraint"] and ac[0] >= -FP_TOL and cc[0] >= -FP_TOL
        if res["robust_pass"]:
            robust_passing.append(res)

    # ---------------- markdown ----------------
    L = []
    L.append("# 默认配置残余 FP 归因 + 约束型规则搜索（2026-12-31）\n\n")
    L.append("> 数据：AACR full139 三轮（gateway nofilter）+ CRB noskip 三轮；复用已有官方 judge 与 audit verdict，不重跑模型/judge。\n")
    L.append("> 默认基线（当前生产代码缺省）：`confidence>=0.5` 且不满足（`severity=P3` 且 `category ∈ {可读性, 可维护}`），即 confidence.min=0.5 + genericReview 抑制 P3 可读/可维护；`severity.min=P3` 等价于不裁严重级。\n")
    L.append("> 归因口径：AACR 为官方 finding 级逐条判定；CRB 为 core profile 的判定项级（TP golden/FP 文本→candidate→finding 近似映射，三轮合并后计数/3 为每轮均值）。证据接地按 `evidence-grounding.ts` 同规则离线重放（代码片段至少命中 head 侧文件一处；minMatchChars=30）。近重复为启发式（同 PR/URL 内同文件 ±5 行且同 rule 或文本相似，或文本相似≥0.8），仅作诊断。\n")
    L.append(f"> 约束：规则相对默认基线必须满足 `ΔAACR B >= -{FP_TOL}pp` 且 `ΔCRB core F2 >= -{FP_TOL}pp`，按 FP 减少量排序；Δ 为三轮池化指标差、ΔTP/ΔFP 为每轮均值差。\n\n")

    L.append("## 1. 默认基线 FP 总量\n\n")
    L.append("| 集合 | 默认保留/轮 | TP/轮 | FP/轮 | P |\n|---|---:|---:|---:|---:|\n")
    for label, attr in [("AACR", a_attr), ("CRB core（判定项级）", c_attr)]:
        L.append(f"| {label} | {attr['rows_per_round']:.1f} | {attr['tp_per_round']:.1f} | {attr['fp_per_round']:.1f} | {attr['precision']:.1f} |\n")
    L.append("\n说明：CRB core 归因行为“官方判定项（core TP + 全部 FP）→candidate→finding 映射成功”的判定项级子集，"
             "部分未被候选文本覆盖或多候选共用的 finding 不进入归因行（因此归因行 380.3/轮 < 官方 candidate-level findings 417.7/轮）；"
             "官方 candidate-level 指标（用于第 3 节规则搜索）默认值为 "
             f"P {base_c['P']:.1f}/R {base_c['R']:.1f}/F2 {base_c['F2']:.1f}，AACR 默认 P {base_a['P']:.1f}/R {base_a['R']:.1f}/B {base_a['B']:.1f}。\n\n")

    L.append("## 2. 残余 FP 归因\n\n")
    L.append("### 2.1 关键 FP 队列（可重叠，fp_per_round 为每轮均值）\n\n")
    L.append("| 队列 | 轮均 n | TP | FP/轮 | P | 占总 FP 比例 |\n|---|---:|---:|---:|---:|---:|\n")
    for label, attr in [("AACR", a_attr), ("CRB core", c_attr)]:
        for row in attr["cohorts"]:
            L.append(f"| {label} · {row['cohort']} | {row['n_per_round']:.1f} | {row['tp']} | {row['fp_per_round']:.1f} | {row['precision']:.1f} | {row['fp_share']:.1f}% |\n")

    def table_md(title, attr_a, attr_c, key):
        L.append(f"\n### {title}\n\n")
        L.append("| 取值 | AACR n/轮 | AACR P | AACR FP/轮 | AACR FP 占比 | CRB n/轮 | CRB P | CRB FP/轮 | CRB FP 占比 |\n|---|---:|---:|---:|---:|---:|---:|---:|---:|\n")
        da = {x["key"]: x for x in attr_a[key]}
        dc = {x["key"]: x for x in attr_c[key]}
        keys = list(da.keys()) + [k for k in dc.keys() if k not in da]
        # preserve order from AACR list first, then others
        for k in keys:
            ra, rc = da.get(k), dc.get(k)
            def c3(r, f):
                return f"{r[f]:.1f}" if r else "—"
            L.append(
                f"| {k} | {c3(ra,'n_per_round')} | {c3(ra,'precision')} | {c3(ra,'fp_per_round')} | {c3(ra,'fp_share')}% | "
                f"{c3(rc,'n_per_round')} | {c3(rc,'precision')} | {c3(rc,'fp_per_round')} | {c3(rc,'fp_share')}% |\n"
            )

    table_md("2.2 按置信度区间", a_attr, c_attr, "by_confidence")
    table_md("2.3 按严重级", a_attr, c_attr, "by_severity")
    table_md("2.4 按类别", a_attr, c_attr, "by_category")
    table_md("2.5 按 Phase 6 reasonCode / 无 verdict", a_attr, c_attr, "by_reason")
    table_md("2.6 按 salience", a_attr, c_attr, "by_salience")
    table_md("2.7 按证据接地状态", a_attr, c_attr, "by_grounding")
    table_md("2.8 按近重复嫌疑", a_attr, c_attr, "by_dup")
    table_md("2.9 按语言", a_attr, c_attr, "by_language")
    table_md("2.10 按 verificationDepth", a_attr, c_attr, "by_depth")
    table_md("2.11 按 counterEvidence", a_attr, c_attr, "by_counter")

    L.append("\n### 2.12 Top FP 规则（三轮合并，n>=12）\n\n")
    L.append("| 集合 | rule | n/轮 | TP | FP/轮 | P | FP 占比 |\n|---|---|---:|---:|---:|---:|---:|\n")
    for label, attr in [("AACR", a_attr), ("CRB core", c_attr)]:
        for row in attr["top_rules"]:
            L.append(f"| {label} | {row['rule']} | {row['n_per_round']:.1f} | {row['tp']} | {row['fp_per_round']:.1f} | {row['precision']:.1f} | {row['fp_share']:.1f}% |\n")

    L.append("\n## 3. 约束型规则搜索\n\n")
    L.append("规则均在默认基线之上追加筛选。`AACR FP/CRB FP` 为每轮均值减少量（正=少误报）；`ΔB/ΔF2` 为池化指标差；`pass` 表示同时满足 ΔB≥−0.5 且 ΔF2≥−0.5。\n\n")
    L.append("### 3.1 全部候选规则（按是否通过约束、再按 FP 减少量排序）\n\n")
    ordered = sorted(results[1:], key=lambda r: (not r["passes_constraint"], r["delta"]["aacr_dFP"] + r["delta"]["crb_dFP"]))
    L.append("| 规则 | AACR P/R/B | ΔTP/ΔFP/轮 | ΔB | CRB P/R/F2 | ΔTP/ΔFP/轮 | ΔF2 | pass |\n|---|---|---|---:|---|---|---|---:|\n")
    for res in [base] + ordered:
        a, c, d = res["aacr_pool"], res["crb_pool"], res["delta"]
        L.append(
            f"| {res['name']} | {a['P']:.1f}/{a['R']:.1f}/{a['B']:.1f} | {d['aacr_dTP']:+.1f}/{d['aacr_dFP']:+.1f} | {d['aacr_B']:+.1f} | "
            f"{c['P']:.1f}/{c['R']:.1f}/{c['F2']:.1f} | {d['crb_dTP']:+.1f}/{d['crb_dFP']:+.1f} | {d['crb_F2']:+.1f} | {'✓' if res['passes_constraint'] else '—'} |\n"
        )

    L.append("\n### 3.2 通过约束的候选（按两集 FP 减少总量排序）\n\n")
    if not passing:
        L.append("**没有任何候选同时满足 ΔB≥−0.5 且 ΔF2≥−0.5。**\n\n")
    else:
        L.append("| 规则 | AACR P/R/B | ΔB | ΔTP/ΔFP/轮 | CRB P/R/F2 | ΔF2 | ΔTP/ΔFP/轮 | 逐轮 ΔB (r1/r2/r3) | 逐轮 ΔF2 (r1/r2/r3) |\n|---|---|---:|---|---|---:|---|---|---|\n")
        for res in passing:
            a, c, d = res["aacr_pool"], res["crb_pool"], res["delta"]
            L.append(
                f"| {res['name']} | {a['P']:.1f}/{a['R']:.1f}/{a['B']:.1f} | {d['aacr_B']:+.1f} | {d['aacr_dTP']:+.1f}/{d['aacr_dFP']:+.1f} | "
                f"{c['P']:.1f}/{c['R']:.1f}/{c['F2']:.1f} | {d['crb_F2']:+.1f} | {d['crb_dTP']:+.1f}/{d['crb_dFP']:+.1f} | "
                f"{'/'.join(f'{res['a_acr_round_dB'][str(r)]:+.1f}' for r in ROUNDS)} | {'/'.join(f'{res['c_round_dF2'][str(r)]:+.1f}' for r in ROUNDS)} |\n"
            )
    L.append("\n### 3.3 未通过约束但 FP 降幅最大的候选（前 10）\n\n")
    L.append("| 规则 | AACR ΔB | AACR ΔTP/ΔFP/轮 | CRB ΔF2 | CRB ΔTP/ΔFP/轮 |\n|---|---:|---|---:|---|\n")
    fail_sorted = sorted([r for r in results[1:] if not r["passes_constraint"]], key=lambda r: (r["delta"]["aacr_dFP"] + r["delta"]["crb_dFP"]))[:10]
    for res in fail_sorted:
        d = res["delta"]
        L.append(f"| {res['name']} | {d['aacr_B']:+.1f} | {d['aacr_dTP']:+.1f}/{d['aacr_dFP']:+.1f} | {d['crb_F2']:+.1f} | {d['crb_dTP']:+.1f}/{d['crb_dFP']:+.1f} |\n")

    if boot_targets:
        L.append("\n### 3.4 重点候选的 PR 聚类配对 bootstrap（1500 次）\n\n")
        L.append("`稳健通过` = 点估计通过约束且 ΔAACR B / ΔCRB F2 的 95%CI 下界均不低于 −0.5pp。\n\n")
        L.append("| 规则 | ΔAACR B 95%CI | ΔCRB F2 95%CI | 点估计 pass | 稳健通过 |\n|---|---|---|---|---|\n")
        for res in boot_targets:
            b = res.get("bootstrap_delta", {})
            L.append(f"| {res['name']} | {b.get('aacr_dB_ci95')} | {b.get('crb_dF2_ci95')} | {'✓' if res['passes_constraint'] else '—'} | {'✓' if res.get('robust_pass') else '—'} |\n")

    L.append("\n## 4. 结论\n\n")
    L.append(f"- 默认基线保留量：AACR {base_a['findings']/3:.1f} 条/轮（P {base_a['P']:.1f}/R {base_a['R']:.1f}/B {base_a['B']:.1f}），CRB core candidate-level findings {base_c['findings']/3:.1f} 条/轮（P {base_c['P']:.1f}/R {base_c['R']:.1f}/F2 {base_c['F2']:.1f}）；残余 FP 中仍有相当比例来自高置信/已验证意见，说明单纯抬阈值不是高效手段。\n")
    L.append(f"- 在 ΔB/ΔF2 ≥ −{FP_TOL}pp 点估计约束下，通过候选共 **{len(passing)}** 个；再要求 ΔB/ΔF2 的 95%CI 下界也不低于 −{FP_TOL}pp 后，**稳健通过 {len(robust_passing)} 个**（{', '.join(r['name'] for r in robust_passing) if robust_passing else '无'}）。\n")
    L.append("- 含义：点估计收益较大的 `drop TESTABILITY*`（AACR FP −7.3/轮、CRB FP −17.7/轮，ΔB +0.1、ΔF2 0.0）AACR CI 通过，但 CRB F2 的 95%CI 下界 −0.72 略低于 −0.5pp，按最严稳健标准不算通过；`MAINTAINABILITY*`、`style_nit/generic_advice` 的 AACR B CI 下界也低于 −0.5pp。真正做到稳健通过的只有 `drop DOC*`、`drop 可读性类`、`drop READABILITY*`、`drop STYLE*` 等极小规则，FP 仅减少约 0.3–2.3 条/轮，收益有限。\n")
    L.append("- 证据接地：`grounding=unverified` 的精确率明显低于 `grounded`（AACR 28.0 vs 42.3；CRB 17.8 vs 31.9），但硬删 unverified 损失过多 TP（AACR ΔB −3.7、CRB ΔF2 −4.1），不能做硬门；即使只删 unverified 且 conf<0.6（ΔB −0.6/ΔF2 −0.4）也略超约束。它更适合作为排序/分层或置信度校准信号。\n")
    L.append("- 门槛/类别交互：`drop unverified 且 conf<0.7`（ΔB −1.6/ΔF2 −0.6）、`drop low_salience 且 conf<0.7`（ΔB −2.8/ΔF2 −0.1）均不能同时保 B/F2；CRB 的 P3 残余（P 12.1%）、可测试性（P 15.3%）、low_salience（P 11.8%）FP 密集，但 AACR 的 low_salience P 42.4%，跨集合同一刀切规则会互相抵消。\n")
    L.append("- 归因要点：置信度 0.5–0.6 仍是最大 FP 来源，但压低它必伤召回；可重点看 `reasonCode`、残余可读/可维护、证据 ungrounded、近重复及可测试性类别的 FP 占比与 TP 代价；CRB 的 P3 残余/可测试性/low_salience 精确率明显偏低，但 AACR 的 low_salience 精确率反而较高，跨集合规则需谨慎。\n")
    L.append("- 证据接地与近重复为离线重放/启发式：证据接地只针对 finding.evidence 的代码片段能否在 head 文件定位，不等于语义正确；近重复可能与真实重复不完全一致。规则搜索结果需用实验开关/shadow 和生产 submit 反馈验证后再改默认。\n")
    L.append("- 产物：`research/20261231-default-residual-fp-attribution.{py,md,json}`。\n")

    out = {
        "baseline": {
            "definition": "confidence>=0.5 AND NOT(severity==P3 AND category in {可读性,可维护})",
            "constraint_tolerance_pp": FP_TOL,
            "aacr": base_a, "crb_core": base_c,
        },
        "data_stats": {"aacr": a_stats, "crb": c_stats},
        "attribution": {"aacr": a_attr, "crb": c_attr},
        "rules": [{k: v for k, v in res.items() if k not in ("pred", "aacr_pr", "aacr_sum", "crb_pr", "crb_sum")} for res in results],
        "passing_rules": [res["name"] for res in passing],
    }
    (RES / "20261231-default-residual-fp-attribution.json").write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    (RES / "20261231-default-residual-fp-attribution.md").write_text("".join(L), encoding="utf-8")
    print("wrote", RES / "20261231-default-residual-fp-attribution.md")
    print(f"passing rules: {len(passing)}")
    for res in passing[:10]:
        print(" PASS", res["name"], res["delta"])


if __name__ == "__main__":
    main()
