# 2026-12-29 逐文件覆盖契约与工具预算/检查点收敛方案

状态：方案已归档，待实施；先实施「文件覆盖契约」，其余模块按依赖顺序跟进。

## 背景与证据

- 当前 full 主路径没有代码级逐文件检视约束：Phase 3 只由 LLM 生成最多 6 条额外上下文检索计划，Phase 5 仅靠 `MR_REPORT_GRANULARITY` 提示词要求逐个文件过一遍；lite 仅在 `dispatchFiles > 20` 启用确定性计划和模型自报 `explorationCoverage`。
- r3 AACR v2.1（138 ok）coverage ledger：
  - 2100 个 hunk，440 个 `not-reached`（21.0%），其中 `no-signal` 383、`budget` 57；
  - 87/138 个任务至少存在 1 个 `not-reached` hunk；
  - r3 开启 coverage repair：639 次请求、送达 1498 个 hunk、补出 1058 个结论，仍剩 440 个未覆盖；
  - 注意 `not-reached` 表示没有可机读结论，不等于已证明漏检 bug。
- 文件数分布（r3 138 个成功任务）：1–5 文件 91、6–10 文件 22、11–20 文件 19、21–30 文件 3、>30 文件 3；核心 ≤30 文件共 135 个。
- r3 工具调用量：1–5 文件 avg 21.3 / p90 36 / max 66；6–10 avg 53.1 / p90 73 / max 149；11–20 avg 77.1 / p90 95 / max 142；21–30 avg 136 / max 166；>30 avg 215 / max 229。
- 既有问题：
  - full shard `modeFull="shadow"` 只记录不拦截，`valkey@1379171` s01 在 24 次工具调用软检查点后继续到 89 次；target10 总 token 20.20M vs r3 子集 33.71M（−40.1%），但该任务从 2.37M 涨到 3.50M，s01 0.80M→3.07M；
  - 工具预算按组/片共享池先到先得，多文件时 floor 可降到 1 或 0；r3 Phase 6 耗尽 85/138 任务、95/147 shard audit；拒绝中 externalFileCap 207、total 77、fileCap 44、sharedPool 32；
  - lite 阈值 `dispatchFiles > 20`，导致 21–30 文件核心 MR 跳过完整 Phase 4。

## 模块 1：逐文件覆盖契约（先实施）

1. 代码从本遍 diff 生成确定性文件清单（diff 顺序，编号 + path + hunk 数），full/lite 都注入 Phase 5；Phase 3 的 `neededContext` 继续只负责额外上下文检索。
2. Phase 5 返回增加 `fileCoverage: [{file, status: "reviewed"|"skipped", reason?}]`：
   - 文件必须与本遍 diff 文件集合一一对应；每个文件恰好一条；
   - `skipped` 必须有非空理由；
   - 代码校验缺失、重复、未知文件、skipped 缺理由。
3. 缺失处理：
   - 缺失时带缺失文件列表重试一次，附剩余预算与“只补这些文件结论”的指令；
   - 重试后仍缺失或 `skipped` 的文件，交给定向补漏并优先于普通 `not-reached` hunk；
   - 审计记录 `fileCoverage`：`missingFiles`、`retried`、`skipped`、`stillMissing`。
4. 与账本边界：`fileCoverage=reviewed` 不自动把 hunk 标 `no-issue`；hunk 级仍按现有账本纪律，候选落点记 `candidate`，补漏结构化回执记 `no-issue`，其余保持 `not-reached`。
5. 统一 full/lite 字段：full 输出 `fileCoverage`；lite 的 `explorationCoverage` 兼容读取或统一。
6. lite 阈值 `limits.lite.minFiles` 20 → 30，使核心 ≤30 文件继续走完整六阶段 + 文件覆盖契约。
7. 不强制工具调用顺序：保持跨文件检索自由，只保证每个文件有明确结论。

## 模块 2：软检查点 → 宽限 + 硬收敛门禁

- 软检查点：现有阈值 `softMaxReadsPerFile=4`、`softCheckpointSearchCalls=8`、`softCheckpointToolCalls=24`、`softCheckpointMaxPerPhase=1`，从当前默认 0（关闭）开始启用；提示同时给出剩余预算和未覆盖文件清单。
- 宽限期：软检查点后再允许约 8 次工具调用 / 4 次搜索。
- 硬门禁：超过宽限期拒绝新的 `search_code` 和 `review.get_diff`；`get_file` 只允许仍缺失/未覆盖且在单文件硬上限（例如 `hardMaxReadsPerFile=6`）内的文件；拒绝时返回剩余预算、未覆盖文件与要求直接输出 JSON。
- Phase 6 永久禁止新探索，只使用 Phase 6 预算；耗尽后拒绝继续工具并提示提交 verdict。
- 配置：新增 `checkpointMode: "off"|"soft"|"enforce"`、`strictGraceToolCalls`、`strictGraceSearchCalls`、`hardMaxReadsPerFile`；生产先 `soft`，AACR 实验臂 `enforce`，验证后切默认。

## 模块 3：工具预算重构

- `toolBudget.modeFull` 从 shadow 切为 enforce（排在阶段池/文件保底/硬门禁之后）。
- 阶段池：full 路径 Phase 4 25% / Phase 5 45% / Phase 6 30%；Phase 6 30% 不可被前两阶段借用；Phase 4 剩余可给 Phase 5，Phase 4/5 剩余进入 Phase 6；lite 无 Phase 4，按 Phase 5 70% / Phase 6 30%。
- single-pass 预算按文件缩放：`clamp(24 + 8*files, 32, 64)`，替代固定 100。
- 文件公平分配：Phase 5 池为每个文件预留保底 `min(perFileFloor, max(1, floor(phase5Pool / fileCount)))`（核心 ≤30 文件保底不为 0）；早期文件超额消耗只能走 shared/probe 池，不能占其他文件保底；`search_code` 与片外文件主要消耗 probe 池；`externalFileCap=2` 所有模式强制执行；brief/检查点刷新阶段池剩余、本文件剩余、未覆盖文件。
- Phase 6 固定保留 30% 并吸收前阶段剩余；只允许验证工具，禁止新探索，耗尽审计记 `phase6-exhausted`，不静默丢候选。

## 模块 4：审计字段

- `fileCoverage: {source, items, missingFiles, skipped, retried, stillMissing}`
- `checkpoints: [{kind, phase, count, toolCalls, searchCalls, deniedCalls, remainingBudget}]`
- `toolBudget.phaseSnapshot: {retrieval, reasoning, verification: {total, used, remaining}}`
- 统计指标：`notReachedHunks / totalHunks`、`fileCoverageMissing`、`skippedFiles`、Phase 6 耗尽任务数、strict gate 拒绝次数、单文件读取分布。

## 实施顺序与验收

1. 文件覆盖契约（先做）：清单注入、`fileCoverage` schema/校验、缺失重试一次、审计与单测；暂不改预算和检查点。
2. 预算重构：阶段池、Phase 6 30%、文件保底/probe 池、single-pass 缩放、lite 阈值 30。
3. 检查点硬门禁：软默认阈值非 0，加宽限与硬门禁，Phase 6 禁止新探索，提示刷新预算与未覆盖文件。
4. `modeFull` 切 enforce。

验证顺序：先 target10（含 `valkey@1379171`），对比 P/R/B、token、峰值上下文、工具调用、Phase 6 耗尽、`not-reached` hunk 比例、`fileCoverage` 缺失、strict gate 触发；通过后跑完整 AACR 139 + CRB 回归。

验收方向：P/R/B 不低于 r3；token 明显下降；`valkey@1379171` 不再 token 上升；`not-reached` 从 440/2100（21%）压到 <10%；所有文件有回执、缺失重试后不残留；Phase 6 耗尽数显著低于 85/138；质量不退后再把 `checkpointMode=enforce`、`modeFull=enforce` 设为生产默认。
