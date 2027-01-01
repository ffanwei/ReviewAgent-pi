# RQ-27 full139 · sequence 3 · on r2

> 每轮 review 后立即 judge；单轮不作默认转正结论。

- results: `work/aacr/results/v2_1/reviewpi/20270101-rq27-full139-r2-on`
- metrics: `metrics_claude_20270101_134609.json`
- status: `{'ok': 138, 'skipped': 1}`

| P | R | B | findings | hits | covered GT | token |
|---:|---:|---:|---:|---:|---:|---:|
| 30.95 | 40.62 | 35.13 | 979 | 303 | 327 | 92808055 |

## CC 机制与固定输出反事实

```json
{
  "mechanism": {
    "candidateHunks": 625,
    "eligibleHunks": 321,
    "hunksSent": 309,
    "requests": 309,
    "failedRequests": 14,
    "invalidReceipts": 19,
    "candidates": 89,
    "duplicateCandidates": 5,
    "rejectedCandidates": 42,
    "acceptedFindings": 47,
    "noAdditionalIssueHunks": 216,
    "needsContextHunks": 3
  },
  "usage": {
    "inputTokens": 591333,
    "outputTokens": 116905,
    "cacheReadTokens": 67840
  },
  "token_total": 776078,
  "accepted_prs": [
    "ClickHouse__ClickHouse@3143520",
    "ClickHouse__ClickHouse@40a4654",
    "FreeCAD__FreeCAD@870d7f5",
    "PowerShell__PowerShell@ea07b93",
    "alibaba__spring-ai-alibaba@3555a95",
    "alibaba__spring-ai-alibaba@4bc7305",
    "bluewave-labs__Checkmate@29e03a6",
    "bluewave-labs__Checkmate@32b54dd",
    "cline__cline@7d18fb9",
    "dotnet__aspnetcore@8ac940f",
    "electron__electron@c486457",
    "gofr-dev__gofr@49ab394",
    "gofr-dev__gofr@5e284ae",
    "google-gemini__gemini-cli@d64b61e",
    "immich-app__immich@9032c7e",
    "immich-app__immich@d38f1f5",
    "infiniflow__ragflow@f189316",
    "kestra-io__kestra@0ec45f0",
    "keycloak__keycloak@04ad5d5",
    "langflow-ai__langflow@9513d15",
    "langflow-ai__langflow@bcfe6f9",
    "lvgl__lvgl@e526b2a",
    "microsoft__typescript-go@100dbc5",
    "mpv-player__mpv@dbd327d",
    "mpv-player__mpv@ff45a81",
    "ollama__ollama@2ed14f2",
    "opencv__opencv@79afad9",
    "timescale__timescaledb@f84194c",
    "valkey-io__valkey@8b2137d"
  ],
  "without_fixed_output": {
    "findings": 932,
    "hits": 289,
    "covered": 313,
    "expected": 805,
    "P": 31.009,
    "R": 38.882,
    "B": 34.502
  },
  "fixed_delta": {
    "P": -0.058634763510106325,
    "R": 1.7391304347826022,
    "B": 0.6303132685556676,
    "new_hits": 14,
    "unique_gt": 14
  },
  "unmatched_accepted": []
}
```
