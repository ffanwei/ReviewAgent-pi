# RQ-27 mech12 off/on 冒烟分析（2027-01-01）

> 单轮机制富集诊断，不外推 full139；off/on 为独立生成。固定 on 输出反事实用于隔离 CC 贡献。

| 口径 | P | R | B | findings | hits | covered GT |
|---|---:|---:|---:|---:|---:|---:|
| off | 36.36 | 27.70 | 31.45 | 110 | 40 | 41 |
| on | 41.73 | 39.86 | 40.78 | 127 | 53 | 59 |
| on 移除 CC（固定输出） | 40.34 | 35.81 | 37.94 | 119 | 48 | 53 |

## CC 固定输出贡献

```json
{
  "P": 1.3961490107854146,
  "R": 4.054054054054049,
  "B": 2.838200156708922,
  "unique_gt": 6,
  "new_hits": 5
}
```

## CC-only judge（含被 verifier/gate 拒绝项）

```json
{
  "accepted": {
    "n": 8,
    "new_hits": 5,
    "repeat_matches": 0,
    "unmatched": 3,
    "new_hit_precision": 62.5,
    "covered_gt": 6
  },
  "verification-rejected": {
    "n": 10,
    "new_hits": 3,
    "repeat_matches": 0,
    "unmatched": 7,
    "new_hit_precision": 30.0,
    "covered_gt": 3
  }
}
```

## 机制与成本

```json
{
  "mechanism": {
    "candidateHunks": 64,
    "eligibleHunks": 32,
    "hunksSent": 26,
    "requests": 26,
    "failedRequests": 2,
    "invalidReceipts": 2,
    "candidates": 18,
    "duplicateCandidates": 0,
    "rejectedCandidates": 10,
    "acceptedFindings": 8,
    "noAdditionalIssueHunks": 9,
    "needsContextHunks": 1
  },
  "accepted_prs": [
    "FreeCAD__FreeCAD@870d7f5",
    "comfyanonymous__ComfyUI@4dcd698",
    "langflow-ai__langflow@6239290",
    "opencv__opencv@79afad9"
  ],
  "token": {
    "off": {
      "input_tokens": 1026489,
      "output_tokens": 717394,
      "cache_read_input_tokens": 8622592
    },
    "on": {
      "input_tokens": 1163330,
      "output_tokens": 689709,
      "cache_read_input_tokens": 7646336
    },
    "cc": {
      "inputTokens": 69284,
      "outputTokens": 19193,
      "cacheReadTokens": 3584
    },
    "cc_total": 92061,
    "cc_share_on_pct": 0.9691269162444899
  },
  "gates": {
    "request_success_ge_90pct": true,
    "accepted_ge_5": true,
    "accepted_pr_ge_3": true,
    "unique_gt_ge_2": true,
    "cc_token_le_10pct": true
  },
  "mapping_errors": [],
  "unmatched_accepted": []
}
```

## 解释

- CC-only raw/accepted/rejected 精度分开报告；重复命中不计入新命中。
- 单轮 off/on B 差不作 go/no-go；独有 GT 来自同一 on 输出移除 CC 的反事实。
- 工程门仅决定是否建议进入 full139 三轮，不是显著性结论。
