import json, glob, os
from collections import defaultdict

BASE = r'D:\Project\bench\aacr-bench\evaluation\results\iterF91-108\reviewpi'
ARMS = {
    'Aprime': os.path.join(BASE, '20261202-c14-a-large43'),
    'C_lite': os.path.join(BASE, '20261202-c14-c-large43'),
    'E_full': os.path.join(BASE, '20261202-c14-e-large6-10-21plus'),
}
IDS = [
    'ollama__ollama@b6002f6',
    'lvgl__lvgl@e526b2a',
    'gofr-dev__gofr@2c0c099',
    'microsoft__typescript-go@b970689',
]

def load_metrics(arm_dir):
    files = sorted(glob.glob(os.path.join(arm_dir, 'metrics_claude_*_round_1.json')))
    if not files:
        files = sorted(glob.glob(os.path.join(arm_dir, 'metrics_claude_*_round_*.json')))
    d = json.load(open(files[0], encoding='utf-8'))
    return {e['instance_id']: e for e in d['eval_res']}, os.path.basename(files[0])

def load_findings(arm_dir, iid):
    p = os.path.join(arm_dir, iid + '.json')
    if not os.path.exists(p):
        return []
    d = json.load(open(p, encoding='utf-8'))
    return d.get('review_output') or []

def norm_cat(x):
    return x or ''

def join_meta(generated, findings):
    # queue per (path,line), assign in order
    q = defaultdict(list)
    for f in findings:
        q[(f.get('file'), int(f.get('line') or 0))].append(f)
    out = []
    for c in generated:
        key = (c.get('path'), int(c.get('from_line') or 0))
        meta = q[key].pop(0) if q.get(key) else None
        out.append((c, meta))
    return out

def metrics(rows, expected, pred):
    kept = [(c,m) for c,m in rows if pred(c,m)]
    gen = len(kept)
    hit = sum(1 for c,m in kept if c.get('hit_new_gt'))
    p = hit/gen if gen else 0.0
    r = hit/expected if expected else 0.0
    b = 2*p*r/(p+r) if p+r else 0.0
    return gen, hit, p, r, b

for name, arm_dir in ARMS.items():
    ev, mfile = load_metrics(arm_dir)
    rows = []
    expected = 0
    missing = 0
    for iid in IDS:
        e = ev.get(iid)
        if not e:
            continue
        expected += len(e.get('comments') or [])
        findings = load_findings(arm_dir, iid)
        for c, m in join_meta(e.get('generated_comments') or [], findings):
            if m is None:
                missing += 1
            rows.append((c, m))
    print(f'== {name} ({mfile}) expected={expected} generated={len(rows)} meta_missing={missing}')
    print(' baseline', metrics(rows, expected, lambda c,m: True))
    for label, pred in [
        ('sev P0/P1', lambda c,m: (m or {}).get('severity') in ('P0','P1')),
        ('sev P0-P2', lambda c,m: (m or {}).get('severity') in ('P0','P1','P2')),
        ('conf>=0.7', lambda c,m: float((m or {}).get('confidence') or 0) >= 0.7),
        ('conf>=0.8', lambda c,m: float((m or {}).get('confidence') or 0) >= 0.8),
        ('exclude soft', lambda c,m: norm_cat((m or {}).get('category')) not in ('可维护','可读性','可测试性')),
        ('sev P0-P2 + conf>=0.7', lambda c,m: (m or {}).get('severity') in ('P0','P1','P2') and float((m or {}).get('confidence') or 0) >= 0.7),
    ]:
        print(f' {label:24s}', metrics(rows, expected, pred))
    # per-rule pseudo tool/source
    by = defaultdict(list)
    for c,m in rows:
        rule = (m or {}).get('rule') or '<none>'
        by[rule.split('-')[0]].append((c,m))
    for rule, rs in sorted(by.items()):
        if len(rs) >= 3:
            print(f'   rule {rule:20s}', metrics(rs, expected, lambda c,m: True))
