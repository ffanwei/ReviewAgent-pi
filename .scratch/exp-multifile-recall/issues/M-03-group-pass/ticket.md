# M-03 逐组独立检视

- Status: `dropped`
- 优先级：P0
- 分支：`exp-multifile-recall`
- 讨论归档：[discussion.md](discussion.md)

## 目标

让每个文件组拥有**独立的六阶段检视与输出预算**，而不是把整条多文件 PR 塞进一次检视。

## 背景

- v3 单遍下，工具调用/文件从 22.6 掉到 2.1；findings/样本 2.5 → 6.5，GT/样本 3.4 → 13.2。
- 文件数 6+ 后 B 明显落后 OCR；precision 仍高，瓶颈是 recall/覆盖。
- 仅把请求切小（当前 shard）不等于每文件获得独立注意力；片内仍可能十几文件。

## 方案（候选）

1. 消费 M-02 的分组计划，每组独立跑六阶段。
2. 每组上下文只带本组文件 + `otherFilesSummary`；输出只对本组负责。
3. 每组有独立候选/输出预算；组间并发有界（沿用 F-03 的 1–8）。
4. 合并时按根因去重、保持片序；证据门与 severity/category 规则不变。
5. 先小样本 A/B：6+ 文件子集，开/关逐组检视；再全量 91。

## 验收

- 6+ 文件子集 B 提升，优先看 6–10、11–20、21+ 三档。
- 91 全量 B 不回退超过 2pp；token/墙钟有上限并记录。
- 工具调用/文件、findings/GT 随文件数上升，而不是持平。
- 不绕过候选门/Evidence Gate；无证据候选不因分组被放行。
- 审计可还原：组号、文件、请求数、findings、合并结果。

## Stage 1 结果（2026-11-24）

- 实现：`limits.group` + `planGroups` 复用分片路径；10 条 smoke（21+ 4 / 11–20 3 / 6–10 3）。
- 机制：58 组，均值 5.8/样本；回执覆盖 82.7%（旧 9.9%）；not-reached 17.3%（旧 90.1%）。
- 质量（单轮 judge）：P 27.7 / R 36.9 / **B 31.6**；旧 P 48.7 / R 19.8 / B 28.2；ΔB +3.5pp。
- 分档：21+ +7.9pp，6–10 +7.8pp，11–20 −3.8pp（仅 3 条）。
- 成本：非缓存 token 6.05x，耗时求和 3.01x，tools/文件 6.07x。
- 结论：分组机制有效，recall 明显上升；precision 大幅回退（−21pp），需要单独治理。
- 证据：`bench/experiments/exp-multifile-recall-M03-stage1-20261124/README.md`。

## Stage 2 结果（2026-11-24）

- 34 条冻结子集，group-only（repair off）vs M-01 off；on 2 轮 judge、off 3 轮。
- 未过滤：P 26.6 / R 30.6 / **B 28.5**；off P 46.1 / R 21.5 / B 29.3；ΔB −0.9pp（95% CI −6.0 ~ +4.4）。
- 分档：6–10 +5.5pp；11–20 −6.0pp；21+ +2.3pp。
- 机制：136 组；candidate 15.8%；not-reached 84.2%；tools/文件 9.42；成本 3.34x 非缓存 token（0.39x OCR）。
- 归因：on 346 条中 70 条同行重复、91 条 ±2 行近重复；off 131 条中 0 / 1。precision 崩塌主因是重复候选。
- 输出层 ±2 行去重后单轮真实 judge：P 36.3 / R 31.2 / **B 33.6**（+4.3pp vs off）；11–20 仍 −3.4pp。
- 结论：未过滤不达标；**分组 + 输出级去重**是候选产品形态，但 precision 仍低于 off 9.8pp，且 11–20 需单独解释。
- 11–20 归因：81% hunk 在 5 文件组，candidate 率 11.3%；5 文件组承载 70% GT、覆盖 17.9%；candidate GT +21 只换回 +6 覆盖；61.2% 组零命中；FreeCAD 单文件丢 6 GT；去重后仍 −3.4pp。主因是“5 文件组未把每文件覆盖做起来 + GT 密度低”，不是单纯多报垃圾。
- 下一步优先实验：`maxFilesPerGroup=4`；处理 1–2 文件小组；保留去重。
- 证据：`bench/experiments/exp-multifile-recall-M03-stage2-20261124/README.md`、`analyze-11-20-cause.md`。

## Stage 3 结果（2026-11-25，cap4）

- files4 P 23.5 / R 29.7 / **B 26.2**；files5 28.5；off 29.3。ΔB vs files5 −2.2pp（CI −5.6~+1.2），vs off −3.1pp。
- 11–20：B 22.9（仍 −6.7pp vs off）；candidate 14.0%→16.2%，recall 30.6→29.7。
- 成本：160 组（+18%）、非缓存 token +17%、耗时 +10%。
- 结论：**cap4 不修复 11–20，且更贵；不进默认**。先前 3–4 文件组优势是组构成/样本混杂。
- 下一步：组内每文件/每 hunk 枚举纪律，或语义分组；不再调组大小。
- 证据：`bench/experiments/exp-multifile-recall-M03-stage3-files4-20261124/README.md`。

## Stage 4 结果（2026-11-25，语义分组 + 组内逐文件枚举）

- 实现：`keyMode="semantic"`（只给文件元信息、一次 LLM 调用产出分组，失败回落 directory）+ `perFileEnumeration=true`（多文件组 Phase 5 追加逐文件检查清单，不拆会话、不改 schema）。
- 10 条 smoke（单轮）：B 32.8 vs off 28.2（+4.6pp）、11–20 0.0pp；当时看起来方向成立。
- **34 条正式（2 轮分块 judge）**：P 29.6 / R 32.0 / **B 30.7**；off B 29.3（ΔB **+1.4pp**，95% CI −4.1~+7.5）；files5 B 28.5（+2.3pp，CI −2.0~+7.0）。
- 分档：6–10 **+10.3pp**；11–20 **−4.0pp**；21+ +1.6pp。
- 机制：168 组；5 文件组 55.2%→13.7%；candidate 15.8%→17.3%；findings 306（−12%）、±2 行重复 41（Stage 2 为 91）、非缓存 token 8.00M（+15%）、耗时 12,572s（+16%）。
- 11–20 负样本集中在 openai/codex（−38.1pp，candidate 8.2%）、facebook/react（−31.4pp，10.3%）、mpv（−19.2pp）；正样本 unionlabs +25.3pp、svelte +20.0pp、appwrite +15.7pp。
- 结论：**未过 M-03 门禁，不进默认**。语义分组只解决了“组太大”，没有解决 11–20 的逐文件覆盖；smoke 的 +4.6pp 未复现。
- 配置例外：`typescript-go` 语义分组 19 组 > `maxGroups=16` 直接拒跑；用 `maxGroups=24` 副本重跑（1889s）。产品化前需在分组层合并/回落，而不是拒跑。
- 证据：`bench/experiments/exp-multifile-recall-M03-stage4-semantic-perfile-20261125/README.md`、`stage4-report.{json,md}`。

## 待决

- 逐组 vs 逐文件：先组级，组内仍多文件时是否再拆。
- 每组输出预算怎么定：按文件数、字符数还是 GT 规模代理。
- 合并策略：同根因跨组重复如何裁决；当前实验用同文件 ±2 行去重。
- 缓存前缀：分组变化对 cache 命中的影响。
- Stage 2 之后：去重产品化；解释 11–20 回退；补 3 轮与全量 91。
- Stage 4 之后：34 条已确认不进默认；是否把 ±2 行去重叠加到 semantic+perfile 上（重放收益 −0.2/+0.6，优先级低）；语义分组是否进审计（当前只有 stderr 回落提示）。

## 收口（2026-11-26，No-Go）

- 结论：**逐组独立检视不再继续追**。Stage 1–4 已覆盖组大小、分组键、语义分组、组内逐文件枚举；Stage 4 是最好的形态，34 条 B 30.7，对 off 仅 +1.4pp（CI 跨 0），11–20 仍 −4.0pp，未过门禁。
- 处理：`limits.group.enabled`、`keyMode=semantic`、`perFileEnumeration` 全部保留 **默认 off**；不跑 91 全量回归，不进产品默认。
- 若未来启用语义分组，必须先修 `maxGroups` 超限直接拒跑（改为合并小组或回落 directory），并把 `source/labels/fallback` 写入审计；这是启用前置条件，不是本任务未完成的验收。
- 证据：`bench/experiments/exp-multifile-recall-M03-stage4-semantic-perfile-20261125/README.md`、`stage4-report.{json,md}`。
- 后续：多文件 recall 主线转 M-04 的 candidate 未报/多根因枚举，不再调分组或 ±2 行去重。
