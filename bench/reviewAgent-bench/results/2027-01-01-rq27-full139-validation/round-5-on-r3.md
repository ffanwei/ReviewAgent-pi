# RQ-27 full139 · sequence 5 · on r3

> 每轮 review 后立即 judge；单轮不作默认转正结论。

- results: `work/aacr/results/v2_1/reviewpi/20270101-rq27-full139-r3-on`
- metrics: `metrics_claude_20270101_154221.json`
- status: `{'ok': 138, 'skipped': 1}`

| P | R | B | findings | hits | covered GT | token |
|---:|---:|---:|---:|---:|---:|---:|
| 28.78 | 38.76 | 33.03 | 980 | 282 | 312 | 89840955 |

## CC 机制与固定输出反事实

```json
{
  "mechanism": {
    "candidateHunks": 624,
    "eligibleHunks": 330,
    "hunksSent": 319,
    "requests": 319,
    "failedRequests": 15,
    "invalidReceipts": 15,
    "candidates": 94,
    "duplicateCandidates": 3,
    "rejectedCandidates": 53,
    "acceptedFindings": 41,
    "noAdditionalIssueHunks": 221,
    "needsContextHunks": 9
  },
  "usage": {
    "inputTokens": 613621,
    "outputTokens": 118727,
    "cacheReadTokens": 69504
  },
  "token_total": 801852,
  "accepted_prs": [
    "ClickHouse__ClickHouse@3eee886",
    "ClickHouse__ClickHouse@40a4654",
    "FreeCAD__FreeCAD@870d7f5",
    "bitcoin__bitcoin@e98c51f",
    "bluewave-labs__Checkmate@29e03a6",
    "bluewave-labs__Checkmate@32b54dd",
    "cline__cline@2195a68",
    "cline__cline@f098af0",
    "filamentphp__filament@77874d0",
    "gofr-dev__gofr@49ab394",
    "gofr-dev__gofr@dc0b3e6",
    "google-gemini__gemini-cli@0fa1bd7",
    "google-gemini__gemini-cli@6fd8269",
    "google-gemini__gemini-cli@77ea28a",
    "google-gemini__gemini-cli@d64b61e",
    "google-gemini__gemini-cli@e7ed0a4",
    "immich-app__immich@9032c7e",
    "immich-app__immich@d38f1f5",
    "infiniflow__ragflow@2d06022",
    "infiniflow__ragflow@f189316",
    "kestra-io__kestra@06e7c6e",
    "kestra-io__kestra@0ec45f0",
    "langflow-ai__langflow@6239290",
    "langflow-ai__langflow@bcfe6f9",
    "lvgl__lvgl@e526b2a",
    "microsoft__typescript-go@100dbc5",
    "microsoft__typescript-go@1a84d8d",
    "microsoft__typescript-go@892b4a3",
    "mrdoob__three.js@b55b9e9",
    "ollama__ollama@2ed14f2",
    "ollama__ollama@b6002f6",
    "timescale__timescaledb@f84194c"
  ],
  "without_fixed_output": {
    "findings": 939,
    "hits": 274,
    "covered": 302,
    "expected": 805,
    "P": 29.18,
    "R": 37.516,
    "B": 32.827
  },
  "fixed_delta": {
    "P": -0.40446849666383855,
    "R": 1.242236024844722,
    "B": 0.202018461063588,
    "new_hits": 8,
    "unique_gt": 10
  },
  "unmatched_accepted": []
}
```
