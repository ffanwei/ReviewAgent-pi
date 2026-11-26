# M-03 讨论归档

## 2026-11-23 · 立项

- 背景：多文件下每文件工具调用与 findings 明显摊薄；单遍架构是主因之一。
- 结论：M-03 以 M-02 的分组计划为输入，做逐组独立六阶段；先 6+ 文件子集 A/B，不直接全量。
- 边界：分组不是目的，recall/覆盖才是；如果逐组只增加请求、不增加每文件深度，应回退。
- 风险：请求数、token、墙钟上升；组间重复 findings；缓存前缀被破坏。验收必须同时看质量与成本。

## 2026-11-24 · Stage 1 开工

- 接入方式：`limits.group.enabled` 时用 `planGroups` 生成组，映射成 `Shard` 复用现有分片执行路径；单组仍走单遍。
- 配置：`limits.group` 默认 off；实验配置 `benchmark-aacr-v2-group-repair.jsonc` 开 group + repair。
- M-04 Stage 1 同步：每组 pass 各自启用 coverage repair（每组独立 8 请求预算），要求未覆盖 hunk 的 candidate / no-issue 回执。
- 代码：`group-planner.ts`、`review-run.ts` 分组接线、`config-limits.ts` 的 `limits.group`；单测覆盖配置解析与多组 pass 审计。
- 下一步：10 条 smoke（21+ 4 + 11–20 3 + 6–10 3），量请求数、token、墙钟、回执覆盖与候选率。

## 2026-11-24 · Stage 1 结果

- 完成 10 条 smoke，0 失败；58 组，均值 5.8/样本。
- 质量（单轮 judge）：P 27.7 / R 36.9 / B 31.6；旧 48.7 / 19.8 / 28.2；ΔB +3.5pp。
- 分档：21+ +7.9pp、6–10 +7.8pp、11–20 −3.8pp（11–20 仅 3 条）。
- 机制：回执覆盖 9.9% → 82.7%；not-reached 90.1% → 17.3%；tools/文件 1.83 → 11.09。
- 成本：非缓存 token 6.05x，耗时求和 3.01x，findings 3.62x。
- 风险：precision 48.7% → 27.7%，新增意见边际 precision 约 19%，原 ≤2pp 门禁未满足。
- 结论：分组方向成立；Stage 2 先 group-only（repair off）34 条、3 轮 judge，并单独治理 precision。
- 证据：`bench/experiments/exp-multifile-recall-M03-stage1-20261124/README.md`。

## 2026-11-24 · Stage 2 开工（34 条 group-only）

- on arm：`exp-multifile-recall-M03-stage2-20261124`，34 条固定子集，`benchmark-aacr-v2-group-only.jsonc`（group directory-files5 / repair off / 实例并发 3），judge 3 轮。
- off arm：`exp-multifile-recall-M03-stage2-off-20261124`，复用 M-01 的 34 条 review 结果，`--skip-review --eval-rounds 3` 独立重评。
- 代码：`742623b` + group wiring 未提交改动；on/off 同一代码树。
- 分析脚本：`bench/experiments/exp-multifile-recall-M03-stage2-20261124/analyze_stage2.mjs`（跨轮平均、成对 bootstrap、分档、回执覆盖、token/墙钟）。
- 判读纪律：先看 B 与 bootstrap CI、分档是否一致、precision 回退幅度，再决定是否修 precision 或进入 M-05 全量。

## 2026-11-24 · Stage 2 被内存压力中断

- 13:41 左右两个后台命令同时被 Claude Code 以“系统内存严重不足”停止；不是命令失败，日志仅 `[killed]`。
- 已完成：on arm 21/34 条 review JSON（无 judge metrics）；off arm 34/34 条 review JSON（复用），judge 仅 round 1 完成（`metrics_claude_20261124_132659_round_1.json`）。
- 未完成：on 剩余 13 条 review + 双方 round 2/3。
- 恢复方式（待用户确认、内存恢复后）：同一 run-id 重跑 harness，依赖其结果缓存跳过已完成 review；必要时把实例并发降到 2。
- 无新增质量数据；Stage 2 结论仍待完整跑完。

## 2026-11-24 · Stage 2 续跑：harness bug 与 round 1–2 结果

- 续跑后 on 的 34 条 review 全部完成（14:53）；judge round 1 完成（15:26）。
- round 2 触发 harness bug：`judge.py` 的模块级 `asyncio.Semaphore` 绑定在 round 1 的 event loop，`pipeline.py` 每轮另起 `asyncio.run`，报 `bound to a different event loop`。不是 review 或评审逻辑失败。
- 规避：剩余轮次改为**每轮独立进程**跑 `pipeline run --eval-rounds 1`，再重命名成 `_round_2/_round_3`；评分口径与 3 轮一致。
- round 2 已完成（16:00）；round 3 启动后又被系统内存压力杀掉（3/34），未完成。
- 已完成两轮结果（round 1 / round 2）：
  - P 26.9 / 26.3，R 30.9 / 30.3，**B 28.8 / 28.2**，生成 346 / 346，命中 93 / 91，覆盖 GT 103 / 101。
  - off 3 轮平均：P 46.1 / R 21.5 / **B 29.3**，生成 131，命中 60.3，覆盖 71.7。
  - 两轮一致：recall +9pp 左右，precision −19pp 左右，B 持平或略降（−0.5 ~ −1.1pp）。
- 初步判读：group-only 不满足“B 提升”门禁；新增意见边际 precision 约 15%，precision 治理是下一道关。
- 未完成 round 3 不改变方向；是否补齐 3 轮由用户决定。

## 2026-11-24 · precision 离线扫描（零模型）

- 方法：judge 的每条生成意见带 `matched_gt_indices`，且逐条判定相互独立；对任意过滤子集可按原顺序重放“新命中”，精确重算 P/R/B。未过滤重放与 round1 完全一致（P 26.9 / R 30.9 / B 28.8，346/93/103）。
- 扫描维度：confidence 阈值、evidence grounded、候选去重（同行 / ±1 / ±2 / ±3 / ±5 / 文本相似）、in-diff、severity。
- 关键结果（round1 B，round2 复核）：
  - **同文件 ±2 行去重（severity 优先）**：P 35.2 / R 30.0 / **B 32.4**；round2 B 31.9；346→256，命中 93→90，覆盖 103→100。
  - 同行去重：P 33.0 / R 30.3 / B 31.6；round2 30.9；346→276。
  - 仅 confidence≥0.5：B 28.0（伤 recall）；仅 grounded：B 25.0；conf≥0.6：B 25.1；grounded+去重：B 26.3。
  - in-diff 只删 5 条，B 29.0，作用可忽略。
- 判读：**precision 的主要损失来自同一位置/相邻行重复候选**，不是低置信度或未接地候选；去重是当前唯一同时保 recall、提 B 的过滤器。
- 已生成两个过滤结果目录（`...-filt-window2sev-20261124` / `...-filt-line-20261124`），正在做单轮真实 judge 确认；扫描产物 `filter-sweep.{json,md}`。

## 2026-11-24 · 过滤后真实 judge 与 Stage 2 结论

- ±2 行去重（severity 优先）真实单轮：P 36.3 / R 31.2 / **B 33.6**；生成 256、命中 93、覆盖 GT 104。离线扫描预测 B 32.4，偏差 +1.2pp，方向一致。
- 同行去重真实单轮：P 33.7 / R 30.6 / B 32.1，预测 31.6。
- 分档（±2 行去重）：6–10 B 45.3（+15.3pp vs off）；11–20 B 26.2（**−3.4pp**）；21+ B 33.5（+6.7pp）。
- 未过滤 Stage 2 正式汇总（2 轮）：P 26.6 / R 30.6 / B 28.5，ΔB −0.9pp（CI −6.0 ~ +4.4）；成本 3.34x 非缓存 token / 0.39x OCR。
- 结论：
  - M-03 未过滤形态不达标，不能直接上全量；
  - **分组 + 输出级 ±2 行去重**是当前最好形态，B 超 off 4.3pp；
  - precision 仍低于 off 9.8pp，M-04 原 ≤2pp 门禁未满足；
  - 11–20 档是唯一明确回退档，全量前必须单独解释。
- 证据：`bench/experiments/exp-multifile-recall-M03-stage2-20261124/README.md`。

## 2026-11-24 · 11–20 回退归因

- 数据归档：四组 run（on / off / filt-window2sev / filt-line）已归档到 `bench/experiments/exp-multifile-recall-M03-stage2-20261124/runs/`。
- 结构：11–20 有 **515/636（81%）hunk 在 5 文件组**，candidate 率只有 **11.3%**；3–4 文件组 20–24%。5 文件组承载 123/175（70%）GT，只覆盖 22（17.9%）。
- 对照 6–10 的 5 文件组：candidate 21.1%、GT 覆盖 33.3%。同样的组大小，11–20 的产出效率接近一半。
- 转化：candidate GT 56→77，覆盖只 +6；candidate 内 GT 命中率 51.8→45.5%。新增 candidate 大多没有 GT。
- 组产出：61.2% 的组零命中；18 个 1–2 文件小组出 29 条意见、覆盖 4 条 GT。
- 方差：FreeCAD 一个文件 off 命中 6 GT、on 0；去掉它 11–20 B 从 23.6 到 24.6，仍 −5pp。
- 重复：38 条 ±2 行（24%）；去重后 B 26.2，仍 −3.4pp。
- 结论：不是“分组只会多报垃圾”，而是 **5 文件组没把每文件覆盖做起来 + 11–20 GT 密度低**；precision 下降快于 recall 上升。
- 下一步：先试 `maxFilesPerGroup=4`，再处理 1–2 文件小组；保留去重，不先加 repair/confidence 门。
- 证据：`bench/experiments/exp-multifile-recall-M03-stage2-20261124/analyze-11-20-cause.md`。

## 2026-11-24 · 分组键验证（先做第 1 步）

- 目标：先验证“组内子目录混合导致 11–20 低产出”，再决定是否改 keyMode。
- 结果 A（当前真实组）：11–20 同质 d2=1 的 5 文件组 candidate 9.8%、GT 覆盖 21.3%；混合 d2≥2 是 13.5% / 14.5%。方向不一致，**不支持“混合导致低产出”**。
- 结果 B（零模型键对比，cap=5）：
  - directory2：11–20 组数 66→99、1 文件组 12→44、零 GT 组 53.5%；
  - language：68 组，混合语言 0，但混合 d2 仍 38.2%；
  - diff-order：57 组，混合 d2 50.9%。
- 结论：**不改 keyMode**；当前 directory 是组数/碎片化/混合度的折中。
- 真正的差异在容量：同实例配对（10 条同时有 5 文件组与 3–4 文件组）5 文件组 candidate 10.2%、GT 覆盖 13.8%；3–4 文件组 22.4% / 34.9%。
- 下一步：`maxFilesPerGroup=4`；不是换键。
- 补充 OCR 对照：OCR `maxFilesPerGroup=10` 只是硬上限；11–20 实际平均 3.23 文件/组、62.3% 组 ≤3、仅 2.9% ≥8。我们 55.2% 的组正好是 5。不是“OCR 10 vs 我们 5”，而是 OCR 典型 3、我们典型 5。FreeCAD：OCR 8 组覆盖 6/13 GT，我们 4 组覆盖 0/13。
- 证据：`bench/experiments/exp-multifile-recall-M03-stage2-20261124/analyze-group-key.md`、`analyze-ocr-grouping.md`。

## 2026-11-24 · Stage 3 files4 开工与中断

- 预检：cap4 在 34 条上约 154 组（cap5 136，+13%），单样本最多 11 组，低于 maxGroups=16。
- run-id `exp-multifile-recall-M03-stage3-files4-20261124`；配置 `benchmark-aacr-v2-group-only-files4.jsonc`（只改 maxFilesPerGroup=4）。
- 已完成 33/34 条 review，cap4 生效（所有组 ≤4，5 文件组为 0）；缺 `microsoft__typescript-go@b970689`。
- 21:30 左右被系统内存压力停止；judge 尚未开始，无 metrics。不是命令失败。
- 恢复方式：同 run-id 续跑，缓存会跳过 33 条，只补 typescript-go，然后跑 2 轮 judge；必要时把实例并发/组并发降到 1–2。
- 2026-11-25 09:03 第二次中断：续跑已补齐 typescript-go，**34/34 review 全部完成**；judge 启动后跑到 10/34 再次被系统内存压力停止，仍无 metrics。
- 当前状态：只差 judge。恢复时用 `--skip-review`、`JUDGE_CONCURRENCY=1`，两轮分开跑（每轮独立进程，避开 event-loop bug）。恢复前系统可用内存仅约 1.3GB，需先释放内存或调整后台回收策略。
- 2026-11-25 10:16 第三次中断：judge round 1 已跑到 **31/34**，在写 metrics 前被内存回收停止，整轮 judge 结果未落盘（无 metrics）；只差最后 3 条就能完成 round 1。
- 结论：后台长任务在当前内存环境下不可靠。下一步改用分块 judge（每块 5 条、独立数据集，完成后合并 eval_res）或临时关闭后台压力回收；不再直接跑整轮后台 judge。
- 2026-11-25 Stage 3 结果（cap4，round1 分 9 块 judge 后合并）：
  - files4 P 23.5 / R 29.7 / **B 26.2**；files5 26.6 / 30.6 / 28.5；off 46.1 / 21.5 / 29.3。
  - files4 vs files5 ΔB **−2.2pp**（CI −5.6 ~ +1.2）；vs off −3.1pp（CI −8.3 ~ +2.6）。
  - 11–20：B 22.9，仍比 off 低 6.7pp；candidate 14.0%→16.2%，只 +2.2pp；recall 30.6→29.7 反降。
  - 机制：160 组（+18%）、5 文件组 0、4 文件组 95；非缓存 token +17%、耗时 +10%、findings +8%、重复 91→98。
  - 结论：**cap4 不修复 11–20，且更贵**；先前“3–4 文件组更好”是组构成/样本混杂，不是容量因果。**cap4 不进默认**。
  - 下一步：转向组内每文件/每 hunk 的枚举与输出纪律，或语义分组；不再调组大小。
  - 证据：`bench/experiments/exp-multifile-recall-M03-stage3-files4-20261124/README.md`。

## 2026-11-25 · Stage 4：语义分组 + 组内逐文件枚举（10 条 smoke）

- 动因：Stage 3 证明调组大小（cap4）无效；11–20 的问题在“5 文件组内每文件没被逐个看”，且 directory 分组把 55% 的组塞满 5 文件，和 OCR 实际平均 3.23 文件/组不符。
- 实现两项，互不依赖：
  1. **语义分组**：新增 `requestSemanticGrouping`，只发文件元信息（路径、+/-、hunk 数），一次 JSON 调用产出 `路径 → 组标签`；未分配文件各自成组；失败/非法 JSON 回落 directory 并写 stderr。`limits.group.keyMode="semantic"`。
  2. **组内逐文件枚举**：`limits.group.perFileEnumeration=true` 时，多文件组在 Phase 5 追加文件清单与“先逐文件、再输出 candidates”的要求；不拆会话、不改 Finding schema，单文件组消息逐字节不变。
- 代码：`semantic-group-planner.ts`、`group-planner.ts` 的 `keyResolver`、`review-run.ts` 的 async 预检接线、`phases.ts` 的 brief；全量测试 1272 passed / 1 skipped。
- 10 条 smoke（21+ 4 / 11–20 3 / 6–10 3）、repair off、单轮 judge：
  - Stage 4 P 30.8 / R 35.1 / **B 32.8**；off P 48.7 / R 19.8 / B 28.2（+4.6pp）；Stage 1 group+repair B 31.6（+1.2pp）。
  - 分档：21+ +5.5pp；11–20 **0.0pp**（Stage 1 −3.8pp）；6–10 +13.7pp。
  - 机制：67 组；5 文件组仅 6%，1–2 文件组 39%；candidate 23.6%；findings 117、非缓存 token 3.52M，均低于 Stage 1 的 141 / 3.67M；无语义回落。
- 判读：语义分组把组大小拉回 OCR 形态，逐文件枚举把 11–20 的负回退收平；方向和成本都成立。但 10 条分档每档仅 3–4 条，且 ollama / browser-use / Checkmate 仍为负样本，不能据此进默认。
- 下一步：34 条冻结子集跑 semantic + perfile（repair off），judge 分块；对照 Stage 2 files5 与 off，重点看 11–20 是否守住、组大小分布、candidate 率、token 增量；确认后再叠加 ±2 行去重。
- 证据：`bench/experiments/exp-multifile-recall-M03-stage4-semantic-perfile-20261125/README.md`、`stage4-smoke-report.{json,md}`。

## 2026-11-25 · Stage 4 34 条结果：不进默认

- 运行：34 条冻结子集，semantic + perFileEnumeration，repair off；judge 分 9 块、每块独立进程，round 1 + round 2。
- 质量（2 轮平均）：P 29.6 / R 32.0 / **B 30.7**；off B 29.3（ΔB +1.4pp，95% CI −4.1~+7.5）；files5 B 28.5（+2.3pp，CI −2.0~+7.0）。
- 分档：6–10 **+10.3pp**；11–20 **−4.0pp**；21+ +1.6pp。
- 机制：168 组；5 文件组 55.2%→13.7%；candidate 15.8%→17.3%；findings 306（−12%）；±2 行重复 41（Stage 2 为 91）；非缓存 token +15%、耗时 +16%。
- 11–20 归因更新：不是“5 文件组”单因。codex/react 的 candidate 只有 8.2%/10.3%，B 分别 −38.1/−31.4pp；mpv、ComfyUI、browser-use、elastic 也为负。正样本 unionlabs +25.3、svelte +20.0、appwrite +15.7；FreeCAD B 64.0（files5 0）。
- 去重重放：round1 −0.2pp，round2 +0.6pp；语义分组把重复候选从 91 降到 41，去重不再是主要杠杆。
- 配置事故：`typescript-go` 语义分组 19 组 > maxGroups 16，直接拒跑；用 maxGroups=24 副本重跑，1889s。语义分组层需保证“不丢文件”——已验证该条 19 组共 53 个 filePaths，去重后仍 53，无缺失；但单文件超字符预算会截断 hunk，仍留 truncated 审计。
- 结论：**M-03 门禁未过，Stage 4 不进默认**。语义分组 + 逐文件枚举解决了组大小和重复候选，但没有把 11–20 的逐文件覆盖做起来。
- 下一步：不再调分组/去重；转 M-04 逐 hunk candidate/no-issue 回执，或对大 MR 的 review 预算/工具预算做结构性改造。M-05 的 91 条回归暂不启动。
- 证据：`bench/experiments/exp-multifile-recall-M03-stage4-semantic-perfile-20261125/README.md`、`stage4-report.{json,md}`。

## 2026-11-26 · 收口（No-Go）

- 决定：M-03 按 **DROPPED** 收口，不再追“逐组独立检视/语义分组/组大小”。
- 理由：Stage 4 已是最佳形态，34 条 B 30.7，对 off +1.4pp 且 CI 跨 0，11–20 仍 −4.0pp；未过门禁，跑 91 只会重复确认负结论。
- 保留：`limits.group.enabled=false`、`keyMode` 默认 directory、`perFileEnumeration=false`；语义分组代码保留但默认 off，不作为产品路径。
- 启用前置条件（若未来重启）：`maxGroups` 超限不能直接拒跑，需合并小组或回落 directory，并把 `source/labels/fallback` 写入审计。
- 后续：多文件 recall 主线转 M-04 同 hunk 多根因枚举；M-05 正式门禁等 M-04 新形态。
