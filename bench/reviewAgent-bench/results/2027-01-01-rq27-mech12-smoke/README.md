# RQ-27 mech12 smoke（2027-01-01）

- Dataset: 12 PR / 148 GT, mechanism-enriched diagnostic subset; not an effect-estimation sample.
- Reviewer: `tencent/deepseek-v4.1-flash`; judge: `deepseek-v4-pro` single round, off/on/CC-only all 0 errors.
- Same build/config except `limits.coverage.candidateCompleteness.enabled`; review concurrency 6, judge concurrency 4.
- Product default remains off. Source code was implemented and tested in the current worktree; changes were uncommitted at smoke time.

## Results

| Arm | P | R | B | findings | hits | covered GT |
|---|---:|---:|---:|---:|---:|---:|
| off | 36.36 | 27.70 | 31.45 | 110 | 40 | 41 |
| on | 41.73 | 39.86 | 40.78 | 127 | 53 | 59 |
| on, remove CC from the same judged output | 40.34 | 35.81 | 37.94 | 119 | 48 | 53 |

Fixed-on-output CC contribution: **P +1.40pp / R +4.05pp / B +2.84pp / 5 new hits / 6 unique GT**.

CC generated 18 raw candidates from 26 requests (2 failed): 8 accepted across 4 PR, 10 verifier-rejected, 0 duplicates. CC-only judge: accepted 5/8 new-hit precision=62.5%; verifier-rejected 3/10=30.0%. The latter is handed to RQ-11, not fixed by changing verifier in RQ-27.

CC direct usage: 92,061 tokens = **0.97% of on run**; ~11,508 tokens/accepted finding and ~15,344 tokens/unique GT. All five engineering gates passed.

Off/on are independent generations: the on main+repair baseline without CC was already above off, so the large raw off→on delta must not be attributed to CC. Use the fixed-on-output delta for mechanism value. A single smoke round does not establish full139 effectiveness or stability; full139 off/on three-round validation is still required.

Files:

- `metrics-off.json`, `metrics-on.json`, `metrics-cc-candidates.json`
- `rq27-smoke-analysis.{md,json}`
- `rq27-offline-planner-validation.{md,json}`
