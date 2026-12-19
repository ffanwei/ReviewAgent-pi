"""Classify the 121 OCR-only missed GT against OCR vs our prompt coverage.

Heuristic labels; the report should be read as a keyword-based triage, not a
semantic judge. Clear examples are manually verified in the report.
"""
import json
import re
from collections import Counter, defaultdict

T = json.load(open("D:/Project/ReviewAgent-pi/.scratch/exp-context-impact/ocr_prompt_gap.json", encoding="utf-8"))

# Ordered primary-category patterns. First match = primary category.
CATS = [
    ("typo", r"\btypo|spelling|misspell"),
    ("dead_code", r"dead code|unused|never used|not used anywhere|unreachable|never read|commented-out"),
    ("const_correctness", r"const correctness|should be marked `?const`?|marked `?const`?|casts? away const|const qualifier"),
    ("duplicate", r"duplicate|duplication|shared helper|extract(ed)? (a )?(shared )?(helper|utility)|reusable helper|centrali[sz]e|restoring the spread|creates code duplication|largely duplicates"),
    ("naming_style", r"\bnaming\b|rename|misleading.*name|name .*implies|label.*implies|readability|style issue|style-only|naming preference"),
    ("comment_doc", r"jsdoc|docstring|@deprecated|documentation comment|comments? (should|must)"),
    ("test", r"missing test|test coverage|add (a )?test|unit test|flaky test|test case|test cases"),
    ("hardcoding", r"hardcod|magic number"),
    ("null", r"\bnull\b|\bnone\b|\bnil\b|undefined|npe|optional|missing key|keyerror|isset|empty string|non-nil"),
    ("boundary", r"boundary|off-by-one|out[- ]of[- ]bounds|overflow|underflow|index|range|slice|truncat|wrap around|buffer|2\^32|1000x"),
    ("error", r"error|exception|panic|throw|catch|ignored|swallow|traceback|unwrap|expect\(|fatal|exit|rejection"),
    ("resource", r"leak|close|dispose|resource|cleanup|free\(|malloc|defer|with statement|observer|subscription|timer|ticker|handle|cancel"),
    ("concurrency", r"race|concurren|thread|deadlock|mutex|\block(ed|ing)?\b|atomic|goroutine|async|await|promise|channel|sync|spawn|yield|reactive"),
    ("performance", r"performance|n\+1|quadratic|o\(n\^2\)|inefficient|slow|optimi|parallel|inside (the )?loop|in a loop|cache|expensive"),
    ("security", r"security|injection|xss|csrf|auth|sanitiz|escape|traversal|ssrf|secret|token|password|deserializ|eval|exec|pickle|unsafe|permission|path"),
    ("contract_type", r"contract|api|signature|breaking|backward|compat|interface|return type|schema|protobuf|field name|serialization|deserialization|type mismatch|cast|type hint|annotation|nullable|generic|type checking"),
    ("maintainability", r"refactor|simplif|maintainab|redundant|unnecessary|encapsulat|extract|inline|logical inconsistency|inconsistent"),
    ("logic", r"logic|incorrect|wrong|bug|behavior change|regression|edge case|consisten|duplicate"),
    ("other", r"."),
]

# Categories OCR's language doc explicitly covers (section-level reading, 2026-12-01).
OCR_SECTIONS = {
    "java": {"typo", "dead_code", "null", "boundary", "error", "performance", "concurrency", "logic"},
    "typescript": {"typo", "dead_code", "duplicate", "comment_doc", "hardcoding", "naming_style",
                   "null", "error", "concurrency", "performance", "security", "contract_type", "logic"},
    "python": {"typo", "dead_code", "null", "boundary", "error", "resource", "performance",
               "concurrency", "security", "logic"},
    "go": {"error", "null", "resource", "concurrency", "boundary", "security", "test", "performance", "logic"},
    "c": {"typo", "naming_style", "resource", "boundary", "security", "logic"},
    "cpp": {"typo", "dead_code", "resource", "error", "const_correctness", "performance", "logic"},
    "rust": {"typo", "dead_code", "null", "boundary", "error", "resource", "concurrency",
             "performance", "security", "contract_type", "logic"},
    "php": {"null", "boundary", "error", "resource", "performance", "security", "contract_type", "logic"},
    # svelte / shell have no dedicated doc -> default.md
    "svelte": {"null", "boundary", "error", "resource", "performance", "security", "maintainability", "test", "logic"},
    "shell": {"null", "boundary", "error", "resource", "performance", "security", "maintainability", "test", "logic"},
}
OUR_LANGS = {"java", "typescript", "python", "go", "cpp"}
# Categories our language checklists cover per language (defect-oriented subset).
OUR_SECTIONS = {
    "java": {"null", "boundary", "error", "concurrency", "resource", "performance", "security", "contract_type", "logic"},
    "typescript": {"null", "error", "concurrency", "resource", "performance", "security", "boundary", "logic", "contract_type"},
    "python": {"null", "boundary", "error", "resource", "performance", "concurrency", "security", "logic"},
    "go": {"error", "null", "resource", "concurrency", "boundary", "security", "performance", "logic", "contract_type"},
    "cpp": {"resource", "null", "boundary", "error", "concurrency", "performance", "security", "logic"},
}
FORBIDDEN_BY_OUR_RUN_PROMPT = {"typo", "naming_style", "comment_doc", "hardcoding"}

# Curated labels used by the report. Index = position in ocr_prompt_gap.json
# (the order produced by extract_ocr_prompt_gap.py).
NO_LANG = {4, 5, 6, 7, 8, 9, 10, 11, 31, 32, 33, 71, 73, 74, 112, 116}
OCR_ONLY = {13, 42, 67, 68, 77, 101, 36, 81, 24}
OURS_FORBIDDEN = {21, 53, 85}
CROSS_FILE = {2, 3, 14}
TEST_CODE = {100, 111}
MANUAL = {}
for i in NO_LANG:
    MANUAL[i] = "no_language_rule"
for i in OCR_ONLY:
    MANUAL[i] = "ocr_only_rule"
for i in OURS_FORBIDDEN:
    MANUAL[i] = "ours_forbidden"
for i in CROSS_FILE:
    MANUAL[i] = "cross_file_scope"
for i in TEST_CODE:
    MANUAL[i] = "test_code_quality"


def primary(note):
    low = (note or "").lower()
    for name, pat in CATS:
        if re.search(pat, low):
            return name
    return "other"


rows = []
for idx, r in enumerate(T):
    cat = primary(r["note"])
    lang = r["language"]
    if cat in FORBIDDEN_BY_OUR_RUN_PROMPT:
        status = "forbidden_by_ours"
    elif lang not in OUR_LANGS:
        status = "no_language_rule"
    elif cat in OUR_SECTIONS[lang]:
        status = "covered_by_both"
    else:
        status = "missing_from_ours"
    ocr_has = cat in OCR_SECTIONS.get(lang, set())
    rows.append({**r, "cat": cat, "status": status, "ocr_has": ocr_has,
                 "manual_label": MANUAL.get(idx, "not_prompt_gap")})

print("manual labels:", Counter(r["manual_label"] for r in rows).most_common())

print("status:", Counter(r["status"] for r in rows).most_common())
print("\nstatus x lang:")
for st in ["forbidden_by_ours", "no_language_rule", "missing_from_ours", "covered_by_both"]:
    c = Counter(r["language"] for r in rows if r["status"] == st)
    print(" ", st, dict(c))
print("\nprimary categories:", Counter(r["cat"] for r in rows).most_common())
print("\nGAP rows (forbidden / no language / missing):")
for r in rows:
    if r["status"] in ("forbidden_by_ours", "no_language_rule", "missing_from_ours"):
        print(f"[{r['status']:16s}] [{r['cat']:16s}] ocr_has={r['ocr_has']!s:5s} {r['language']:11s} {r['path'].split('/')[-1]}:{r['from_line']} — {r['note'][:110]}".replace("\n", " "))

json.dump(rows, open("D:/Project/ReviewAgent-pi/.scratch/exp-context-impact/ocr_prompt_gap_classified.json", "w", encoding="utf-8"), ensure_ascii=False, indent=2)
