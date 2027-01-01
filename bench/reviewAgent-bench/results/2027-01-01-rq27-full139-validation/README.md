# RQ-27 full139 on/off alternating validation

Order: on r1 → off r1 → on r2 → off r2 → on r3 → off r3. Reports are written after each judged round.

**Final:** [`final-analysis.md`](final-analysis.md) + [`final-analysis.json`](final-analysis.json). Default remains off: end-to-end on/off does not improve P/R/B, while fixed-output CC shows a smaller but real R/B mechanism gain. CC-only judge metrics are archived as `metrics-cc-r{1,2,3}.json`.

| Seq | Arm | P | R | B | findings | hits | GT | token | CC unique GT | CC token |
|---:|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | on r1 | 31.40 | 38.76 | 34.69 | 914 | 287 | 312 | 89983709 | 16 | 800747 |
| 2 | off r1 | 31.02 | 37.89 | 34.11 | 893 | 277 | 305 | 93045422 | — | — |
| 3 | on r2 | 30.95 | 40.62 | 35.13 | 979 | 303 | 327 | 92808055 | 14 | 776078 |
| 4 | off r2 | 33.15 | 39.26 | 35.94 | 884 | 293 | 316 | 90651369 | — | — |
| 5 | on r3 | 28.78 | 38.76 | 33.03 | 980 | 282 | 312 | 89840955 | 10 | 801852 |
| 6 | off r3 | 33.11 | 40.62 | 36.48 | 894 | 296 | 327 | 88955943 | — | — |

Single-round on/off differences include independent generation noise. CC fixed-output deltas are the direct mechanism evidence; final three-round means/stability follow after all six rounds.
