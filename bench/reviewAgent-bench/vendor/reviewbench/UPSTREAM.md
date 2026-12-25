# ReviewBench upstream

- Source: https://github.com/review-bench/ReviewBench
- Pinned commit: `64281f31df0863f584544d481463d9efe14d8dfb` (2026-12-20)
- License: MIT (see `LICENSE`)
- Vendored path: `vendor/reviewbench` (full upstream tree at the pinned commit; no local source patches)
- Judge runtime: Node >= 20; `npm ci` inside `vendor/reviewbench` installs the isolated judge dependencies (`@earendil-works/pi-coding-agent@0.75.5`).

## What is used by our harness

- `golden/` — 219 per-PR golden findings (TP/FP labels, severity, category, producer)
- `corpus/manifest.json` — full 219-PR manifest
- `corpus/test/test.json` — 25-PR test set
- `scripts/eval/` + `scripts/lib/` + `scripts/classifier/` + `scripts/golden/` — official offline judge
- `scripts/extraction/git.ts` — judge repo checkout logic (mirror org `review-bench`)

Repository checkouts and diffs are NOT committed; `scripts/reviewbench_prepare.py`
fetches them from the `review-bench/<owner>_<repo>` mirrors into
`work/reviewbench/` and reuses the same `<owner>__<repo>/<head8>` layout as the
official judge.

## Notes

- Official leaderboard judge is Claude Sonnet 5; our gateway may not host it.
  Local results are recorded with the actual judge provider/model and are not
  directly leaderboard-comparable.
- Final leaderboard submission requires a Docker image satisfying
  `AGENT_CONTRACT.md` and the ReviewBench portal; this vendor integration is
  for offline/local evaluation and tuning.
