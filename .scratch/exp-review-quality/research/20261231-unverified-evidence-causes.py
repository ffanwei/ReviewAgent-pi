#!/usr/bin/env python3
"""Why are default-config findings "evidence unverified"? (2026-12-31)

Replays the same evidence-grounding rule used by the product and then inspects
unverified findings from the default-config AACR/CRB rows. Classifies each
finding into a primary cause with conservative heuristics:
  - found_same_file: cleaned code candidate (backticks / Chinese-stripped span)
    exists in the finding's head-side file -> grounding extraction/markup issue
  - found_cited_file: candidate exists in a cited *other* file -> grounder only
    reads candidate.file (cross-file limitation)
  - prose_only: no code-like candidate; evidence is Chinese prose / symbol prose
  - old_or_diff: mentions diff/old/deleted code and no head-side match
  - code_not_found: code-like candidate not found in head file or cited file
No model/judge rerun.
"""
from __future__ import annotations

import collections
import glob
import importlib.util
import json
import re
from pathlib import Path

RES = Path(__file__).resolve().parent
BENCH = Path(__file__).resolve().parents[3] / "bench/reviewAgent-bench"
CN_RE = re.compile(r"[\u4e00-\u9fff]+")
LOOSE_REF = re.compile(r"^([\w./@+\-\\]+\.[A-Za-z0-9]+):(\d+)(?:-(\d+))?\s*(?:—|–|-|:|：)?\s*(.*)$", re.S)
LINE_REF = re.compile(r"^\s*line\s*\d+(?:-\d+)?\s*[:：]\s*(.*)$", re.S)
OLD_RE = re.compile(r"diff|旧代码|旧版|原为|改动前|删除|移除|before|removed|old", re.I)


def load_mod(name, path):
    spec = importlib.util.spec_from_file_location(name, str(path))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


attr = load_mod("attr", RES / "20261231-default-residual-fp-attribution.py")


def norm_text(s):
    return re.sub(r"\s+", " ", str(s or "")).strip()


def strip_marks(s):
    return str(s or "").strip().strip("`\"'“”‘’*").strip()


def path_norm(p):
    return str(p or "").replace("\\", "/").lstrip("./")


def loose_reference(entry):
    e = str(entry or "").strip()
    m = LOOSE_REF.match(e)
    if m:
        return m.group(1), int(m.group(2)), m.group(4)
    m = LINE_REF.match(e)
    if m:
        return None, None, m.group(1)
    return None, None, e


def code_candidates(body):
    out = []
    # 1) backtick contents
    for bt in re.findall(r"`([^`]+)`", body):
        b = strip_marks(bt)
        if len(b) >= 6 and (re.search(r"[(){}\[\]=<>+\-*/&|!?:;.]", b) or re.search(r"[A-Za-z_]\w*\s*\(", b)):
            out.append(b)
    # 2) grounder segments
    for seg in attr.evidence_segments(body):
        out.append(seg)
    # 3) remove obvious line/hunk prefixes and Chinese runs, keep code-looking spans
    cleaned = re.sub(r"^\s*(?:line\s*\d+(?:-\d+)?\s*[:：]|hunk[^:：]*[:：]|diff[^:：]*[:：])\s*", "", body)
    for part in CN_RE.split(cleaned):
        p = strip_marks(part.strip(" \t\r\n,，。;；:：()（）[]【】"))
        if len(p) >= 8 and (re.search(r"[(){}\[\]=<>+\-*/&|!?:;]", p) or re.search(r"[A-Za-z_]\w*\s*[\(\.\[]", p)):
            out.append(p)
    dedup = []
    seen = set()
    for c in out:
        c = norm_text(c)
        if c and c not in seen:
            seen.add(c)
            dedup.append(c)
    return dedup


def found_in(snippet, file_text):
    if not file_text:
        return False
    nf = norm_text(file_text)
    s = norm_text(snippet)
    if not s:
        return False
    if s in nf:
        return True
    return len(s) > 30 and s[:30] in nf


def main():
    a_rich, c_rich = {}, {}
    for r in (1, 2, 3):
        a_rich[r], _ = attr.load_aacr_rich(r)
        c_rich[r], _ = attr.load_crb_rich(r)
    if attr.BLOB_READER is not None:
        attr.BLOB_READER.close()
    al, cl = attr.load_language_maps()
    a_rows, c_rows = [], []
    for r in (1, 2, 3):
        a_rows += attr.aacr_default_rows(a_rich[r], al)
        c_rows += attr.crb_default_rows(c_rich[r], cl)

    snap_root = (attr.CRB_DATA_ROOT / "repo-snapshots") if attr.CRB_DATA_ROOT is not None else None
    url_iid = {}
    for r in (1, 2, 3):
        for fp in glob.glob(str(BENCH / f"work/arms/crb-neutral-noskip-r{r}/results/*.json")):
            j = json.load(open(fp, encoding="utf-8"))
            if isinstance(j, dict) and "url" in j:
                url_iid[j["url"]] = j.get("instance_id")

    def get_text(f, path):
        path = path_norm(path)
        if not path:
            return None
        if "_repo" in f:
            return attr.aacr_file_text(f["_repo"], f["_commit"], path)
        if "_url" in f:
            iid = url_iid.get(f["_url"])
            sd = (snap_root / iid) if (snap_root is not None and iid) else None
            return attr.crb_file_text(f["_url"], sd, path)
        return None

    def analyze_row(row):
        f = row["feature"]
        f_file = path_norm(f.get("file"))
        f_base = f_file.split("/")[-1].lower()
        ev = [str(x) for x in (f.get("evidence") or [])]
        entry_info = []
        for e in ev:
            path, line, body = loose_reference(e)
            pnorm = path_norm(path) if path else None
            cited_same = False
            if pnorm:
                pl = pnorm.lower()
                cited_same = pl == f_file.lower() or pl.endswith("/" + f_file.lower()) or pl.split("/")[-1] == f_base
            cands = code_candidates(body)
            same_text = get_text(f, f_file) if cands else None
            cited_text = get_text(f, pnorm) if (cands and pnorm and not cited_same) else None
            same_hits = [c for c in cands if found_in(c, same_text)]
            cited_hits = [c for c in cands if cited_text and found_in(c, cited_text)]
            # also cited same-file path: same text is the file text already
            if pnorm and cited_same and same_hits:
                cited_hits = same_hits
            entry_info.append({
                "ref": path is not None, "path": pnorm, "line": line,
                "same": cited_same, "cross": bool(pnorm and not cited_same),
                "cands": len(cands), "same_hits": len(same_hits), "cited_hits": len(cited_hits),
                "old": bool(OLD_RE.search(e)),
            })
        # primary finding-level classification
        any_same = any(x["same_hits"] > 0 for x in entry_info)
        any_cited = any(x["cited_hits"] > 0 for x in entry_info)
        any_cands = any(x["cands"] > 0 for x in entry_info)
        any_cross = any(x["cross"] for x in entry_info)
        any_old = any(x["old"] for x in entry_info)
        if any_same:
            cause = "format_extraction"  # code actually exists in finding file
        elif any_cited:
            cause = "cross_file_exists"  # code exists in cited other file
        elif not any_cands:
            cause = "prose_only"
        elif any_old:
            cause = "old_or_diff_context"
        elif any_cross:
            cause = "cross_file_code_not_found"
        else:
            cause = "code_not_found"
        flags = {
            "no_ref_prefix": any(not x["ref"] for x in entry_info),
            "cross_file_ref": any_cross,
            "zero_code_seg": any(x["cands"] == 0 for x in entry_info),
            "all_zero_code": all(x["cands"] == 0 for x in entry_info),
            "any_backtick": any("`" in e for e in ev),
        }
        return cause, flags, entry_info

    out = {}
    for label, rows in [("AACR", a_rows), ("CRB", c_rows)]:
        un = [r for r in rows if r["feature"].get("grounding") == "unverified"]
        cause_counts = collections.defaultdict(lambda: {"n": 0, "tp": 0})
        flag_counts = collections.Counter()
        samples = collections.defaultdict(list)
        for row in un:
            cause, flags, infos = analyze_row(row)
            cause_counts[cause]["n"] += 1
            cause_counts[cause]["tp"] += int(row["hit"])
            for k, v in flags.items():
                if v:
                    flag_counts[k] += 1
            if len(samples[cause]) < 5:
                f = row["feature"]
                samples[cause].append({
                    "hit": bool(row["hit"]), "severity": f.get("severity"), "category": f.get("category"),
                    "rule": f.get("rule"), "file": f.get("file"),
                    "evidence": [str(e)[:240] for e in (f.get("evidence") or [])],
                })
        n = len(un)
        tp = sum(1 for r in un if r["hit"])
        out[label] = {
            "unverified": n, "per_round": round(n / 3, 1), "tp": tp, "fp": n - tp,
            "precision": round(tp / n * 100, 1) if n else 0.0,
            "causes": {
                k: {"n": v["n"], "n_per_round": round(v["n"] / 3, 1), "tp": v["tp"], "fp": v["n"] - v["tp"],
                    "precision": round(v["tp"] / v["n"] * 100, 1) if v["n"] else 0.0,
                    "share": round(v["n"] / n * 100, 1) if n else 0.0}
                for k, v in sorted(cause_counts.items(), key=lambda kv: -kv[1]["n"])
            },
            "flags": dict(flag_counts),
            "samples": {k: v for k, v in samples.items()},
        }

    L = []
    L.append("# evidence unverified 原因分析（2026-12-31）\n\n")
    L.append("> 数据：默认配置行（AACR full139 三轮 + CRB noskip 三轮，官方 judge 标签）；只分析 `grounding=unverified` 的 finding。unverified 定义与产品 `evidence-grounding.ts` 一致：有 evidence，但没有任何 evidence 条目的可解析代码片段能在 head 侧**finding 所在文件**中匹配。\n")
    L.append("> 本分析对每条 unverified finding 再做启发式检查：提取 backtick 内容 / 去掉中文说明后的代码片段，看代码是否其实存在于 finding 文件、是否存在于被引用的其他文件、是否只给了中文/符号描述、或确实找不到。分类为启发式，可能低估/高估；分类只看原因，不改变产品口径。\n\n")
    for label in ["AACR", "CRB"]:
        o = out[label]
        L.append(f"## {label}：unverified {o['unverified']} 条（{o['per_round']:.1f}/轮，P {o['precision']:.1f}）\n\n")
        L.append("| 主原因 | n | n/轮 | 占比 | TP | FP | P |\n|---|---:|---:|---:|---:|---:|---:|\n")
        for k, v in o["causes"].items():
            L.append(f"| {k} | {v['n']} | {v['n_per_round']:.1f} | {v['share']:.1f}% | {v['tp']} | {v['fp']} | {v['precision']:.1f} |\n")
        L.append("\n证据条目特征（可重叠）：\n\n")
        L.append("| 特征 | 条数 |\n|---|---:|\n")
        for k, v in sorted(o["flags"].items(), key=lambda kv: -kv[1]):
            L.append(f"| {k} | {v} |\n")
        L.append("\n样例：\n\n")
        for cause, arr in o["samples"].items():
            L.append(f"**{cause}**\n\n")
            for s in arr[:2]:
                L.append(f"- `{s['severity']}` {s['category']} / {s['rule']} / file `{s['file']}` / {'hit' if s['hit'] else 'FP'}；evidence: {s['evidence'][:2]}\n")
            L.append("\n")
    L.append("## 结论\n\n")
    L.append("- 这里多数 unverified 并不是“模型完全编造代码”：大量 evidence 是“路径:行号 — 中文说明 + 反引号代码片段”的混合格式，接地函数要求整段片段逐字命中，中文说明/行前缀/反引号/跨文件引用会导致无法匹配；还有一部分只是中文/符号描述，根本没有可核对代码片段。\n")
    L.append("- 真正的 `code_not_found`（清理后仍找不到、也无跨文件引用命中）需要人工抽查；其中可能包含模型改写、只写符号名、引用 diff 旧代码或文件版本差异，不能一概等同于 hallucination。\n")
    L.append("- 因此若要把 evidence grounding 用作降级/过滤信号，应先区分“格式不可核对”和“语义/代码不存在”：前者可通过 evidence 格式规范/更宽容的提取修复，后者才更接近模型证据问题。\n")
    L.append("- 产物：`research/20261231-unverified-evidence-causes.{py,md,json}`。\n")

    (RES / "20261231-unverified-evidence-causes.json").write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    (RES / "20261231-unverified-evidence-causes.md").write_text("".join(L), encoding="utf-8")
    print("wrote", RES / "20261231-unverified-evidence-causes.md")
    for label in ["AACR", "CRB"]:
        o = out[label]
        print(label, o["unverified"], o["precision"], list(o["causes"].items()))


if __name__ == "__main__":
    main()
