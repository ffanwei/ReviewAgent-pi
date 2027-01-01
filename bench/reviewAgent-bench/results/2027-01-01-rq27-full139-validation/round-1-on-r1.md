# RQ-27 full139 · sequence 1 · on r1

> 每轮 review 后立即 judge；单轮不作默认转正结论。

- results: `work/aacr/results/v2_1/reviewpi/20270101-rq27-full139-r1-on`
- metrics: `metrics_claude_20270101_114852.json`
- status: `{'ok': 138, 'skipped': 1}`

| P | R | B | findings | hits | covered GT | token |
|---:|---:|---:|---:|---:|---:|---:|
| 31.40 | 38.76 | 34.69 | 914 | 287 | 312 | 89983709 |

## CC 机制与固定输出反事实

```json
{
  "mechanism": {
    "candidateHunks": 600,
    "eligibleHunks": 321,
    "hunksSent": 314,
    "requests": 314,
    "failedRequests": 19,
    "invalidReceipts": 26,
    "candidates": 96,
    "duplicateCandidates": 1,
    "rejectedCandidates": 47,
    "acceptedFindings": 49,
    "noAdditionalIssueHunks": 217,
    "needsContextHunks": 5
  },
  "usage": {
    "inputTokens": 608500,
    "outputTokens": 121335,
    "cacheReadTokens": 70912
  },
  "token_total": 800747,
  "accepted_prs": [
    "ClickHouse__ClickHouse@3eee886",
    "ClickHouse__ClickHouse@40a4654",
    "ClickHouse__ClickHouse@d67628c",
    "FreeCAD__FreeCAD@870d7f5",
    "FreeCAD__FreeCAD@a050e42",
    "FreeCAD__FreeCAD@e596925",
    "PowerShell__PowerShell@ea07b93",
    "alibaba__spring-ai-alibaba@4bc7305",
    "bluewave-labs__Checkmate@29e03a6",
    "bluewave-labs__Checkmate@32b54dd",
    "browser-use__browser-use@72f1585",
    "cline__cline@f098af0",
    "gofr-dev__gofr@49ab394",
    "gofr-dev__gofr@5e284ae",
    "gofr-dev__gofr@dc0b3e6",
    "google-gemini__gemini-cli@6fd8269",
    "google-gemini__gemini-cli@77ea28a",
    "google-gemini__gemini-cli@c6e6248",
    "google-gemini__gemini-cli@d64b61e",
    "immich-app__immich@9032c7e",
    "kestra-io__kestra@06e7c6e",
    "kestra-io__kestra@0ec45f0",
    "langflow-ai__langflow@9513d15",
    "lvgl__lvgl@e526b2a",
    "microsoft__typescript-go@892b4a3",
    "mpv-player__mpv@dbd327d",
    "mpv-player__mpv@ff45a81",
    "mrdoob__three.js@b55b9e9",
    "ollama__ollama@2ed14f2",
    "sveltejs__svelte@44bec4c",
    "valkey-io__valkey@8b2137d"
  ],
  "without_fixed_output": {
    "findings": 865,
    "hits": 272,
    "covered": 296,
    "expected": 805,
    "P": 31.445,
    "R": 36.77,
    "B": 33.9
  },
  "fixed_delta": {
    "P": -0.04464906844082961,
    "R": 1.9875776397515494,
    "B": 0.7935385387449969,
    "new_hits": 15,
    "unique_gt": 16
  },
  "unmatched_accepted": []
}
```
