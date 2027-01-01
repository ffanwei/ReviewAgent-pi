# RQ-27 离线规划验证（2027-01-01）

> 直接 import build 后的产品 `planCandidateCompleteness`，对 shadow full139 三轮逐 shard/pass 重放；CR repair findings 不进入 main 选择。未调用模型/judge。

配置：每 pass 4 请求；一 hunk 一请求；maxChars=24000；existing<=8 条/6000 字符。

## 总体

| 指标 | 三轮合计 |
|---|---:|
| 历史 pass/shard | 651 |
| 有补检单元的 pass | 492 (75.6%) |
| main candidate hunk（ledger） | 1826 |
| main finding join 缺失 | 0 |
| 可 join candidate hunk | 1826 |
| 命中风险规则 | 974 (53.3%) |
| 初始生成请求 | 949 |

| 分布 | p50 | p90 | p95 | max |
|---|---:|---:|---:|---:|
| 每 pass 请求 | 1 | 3 | 4 | 4 |
| inputChars | 2440 | 5954 | 7577 | 19833 |
| existingCandidateChars | 1043 | 2504 | 3054 | 5793 |
| existing candidates 数 | 1 | 3 | 4 | 8 |
| changedLines | 18 | 85 | 119 | 353 |

## Skip 与风险原因

```json
{
  "skipped": {
    "budget": 19,
    "input-cap": 2,
    "existing-candidates-cap": 3,
    "existing-chars-cap": 1
  },
  "risks": {
    "large-change": 442,
    "branching": 863,
    "api-boundary": 46,
    "state-mutation": 117
  }
}
```

## 逐轮

| 轮次 | pass | main join 缺失 | eligible | requests | input p95/max |
|---|---:|---:|---:|---:|---:|
| r1 | 217 | 0 | 336 | 326 | 7368/19833 |
| r2 | 217 | 0 | 325 | 319 | 8100/19459 |
| r3 | 217 | 0 | 313 | 304 | 7417/19328 |

## RQ-27-mech12

| PR | r1 eligible/requests | r2 eligible/requests | r3 eligible/requests |
|---|---:|---:|---:|
| FreeCAD__FreeCAD@870d7f5 | 9/8 | 12/8 | 9/5 |
| FreeCAD__FreeCAD@e596925 | 2/1 | 2/1 | 1/0 |
| google-gemini__gemini-cli@77ea28a | 3/3 | 3/3 | 3/3 |
| comfyanonymous__ComfyUI@4dcd698 | 5/4 | 5/4 | 5/4 |
| microsoft__typescript-go@892b4a3 | 2/2 | 2/2 | 2/2 |
| appwrite__appwrite@710b8bd | 1/1 | 1/1 | 1/1 |
| opencv__opencv@79afad9 | 5/5 | 4/4 | 3/3 |
| sveltejs__svelte@4bf1f91 | 4/4 | 3/3 | 2/2 |
| openai__codex@8c952af | 0/0 | 0/0 | 0/0 |
| comfyanonymous__ComfyUI@0bb6023 | 0/0 | 0/0 | 1/1 |
| langflow-ai__langflow@6239290 | 1/1 | 1/1 | 1/1 |
| langflow-ai__langflow@b1cbdba | 1/1 | 0/0 | 0/0 |

## 离线门判定

- **PASS：main join 缺失 0；所有 unit 的 hunk/existing/input 预算断言均通过。**
- eligible 974，实际规划 949；4 请求/片仅 19 个 budget skip，不调整阈值。
- input p95=7577、max=19833，低于 24000；existing 数量/字符 cap 分别为 3/1。
- FreeCAD e596 的 579 行 hunk 在不同轮次被 existing/input cap 显式跳过；保持防截断边界，不临时放大预算，RQ-15 独立处理。
- 通过的是执行器接入前的规划门，不是模型质量门；下一步仍是 parser/runner 单测，不直接冒烟。

## 结论边界

- 本验证只证明规划资格、确定性排序和预算行为；不产生候选，不证明召回收益。
- maxRequests 是每历史 pass/shard 的初始生成请求数，不是 PR 全局或含 verifier 的总 HTTP 上限。
- 完整 unit 清单、skip、风险原因和 mech12 明细见同名 JSON。
