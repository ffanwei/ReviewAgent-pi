# M-07 Phase 5 内联 not-reached 定向复核

- Status: `dropped`
- 优先级：P1
- 分支：`exp-multifile-recall`
- 讨论归档：[discussion.md](discussion.md)

## 目标

在 **Phase 5 主候选解析后、Phase 6 验证指令前**，对仍未形成候选的 hunk 做一次**同会话**定向复核：

- 保留当前会话上下文；
- 允许模型调用工具（`review_get_file` / `review_get_symbol` / `review_search_code`）看周围代码；
- 只要求新增 candidate，**不接受 no-issue**；
- 新增候选并入本轮候选，随后走原 Phase 6 + 候选门。

与既有形态的区别：

| 形态 | 同会话 | 工具 | 目标 |
|---|---|---|---|
| M-04 hunkEnumeration | ✅ | ✅ | 逐 hunk 回执，允许 no-issue |
| M-04 candidate-hunk | ✅ | ✅ | 只问已有候选的 hunk |
| M-06 notReachedTopK | ❌ | ❌ | 结束后 one-shot |
| **M-07** | ✅ | ✅ | Phase 5 后未覆盖 hunk |

## 方案

- 新增 `limits.coverage.notReachedRecheck`（默认 off）：
  - `enabled`
  - `topFraction`（默认 0.3）
  - `maxHunks`（默认 20）
- 选择：
  - 用本遍 diff 建账本；
  - 把当前轮候选 + 已接受 findings 回填为 `candidate`；
  - 剩余 `not-reached` 按 hunk 跨度（新侧 + 旧侧行数）降序；
  - 取 `ceil(notReached × topFraction)`，上限 `maxHunks`。
- 消息：
  - 列出目标 `file: hunk N, 新侧区间`；
  - 指出这些 hunk 尚未形成候选；
  - 要求结合当前会话与工具复核；
  - 只输出新增 candidate，不输出 no-issue，不重复已有候选；
  - 没有真实缺陷输出空数组。
- 合并：
  - 新增候选并入 `roundCandidates`；
  - 主候选永不被丢弃；
  - 每个 round 至多一次；不与 `candidateHunkEnumeration` / `phase5Sweep` 叠加。
- 审计：`RunAudit.notReachedRecheck`：
  - `enabled` / `rounds` / `targetedHunks`
  - `candidates` / `addedCandidates`
  - `targets[]`（file + hunkIndex）

## 验收（10 条 smoke）

- 选中 hunk 的 GT 覆盖 ≥45%（对比 M-06 的 38.9%）；
- 新增候选命中率高于 M-06（3/10）；
- P 回退 ≤2pp；
- B 不低于 off；
- token / 工具调用增量可接受；
- 未过不跑 34/91。

## 风险

- 同会话可能重复第一遍判断，工具不一定会被调用；
- Phase 6 验证成本随新增候选上升；
- 可能重演 M-04 candidate-hunk 的 precision 回退；
- “已有候选”在 Phase 5 时是乐观标记（尚未过门）。

## Stage 1 结果（2026-11-26，10 条 smoke）

- 质量：P 46.9 / R 22.5 / **B 30.4**；off 48.7 / 19.8 / **28.2**；ΔB +2.3pp、ΔR +2.7pp、ΔP −1.8pp。
- 机制：10 轮复核 / 93 个目标 hunk / 目标含 GT 18；目标 GT 覆盖 **37.7%**（要求 ≥45%）；目标 GT 检出率 **11.5%**。
- 新增：复核原始候选 4 条，合并新增 4 条；其中 3 条命中目标 GT（75%）。
- 成本：非缓存 token +91,831（+15%）；总 token +72%；工具调用 +96；耗时 +44%。
- 分档：21+ +2.7pp、11–20 **−8.0pp**、6–10 +26.3pp。
- 结论：**未过预注册门禁（选中覆盖 37.7% < 45%）**，不跑 34/91。质量门禁通过，新增候选少而准；瓶颈是选择比例，不是检出。
- 下一步：可选 Stage 2 只改 `topFraction=0.5`、`maxHunks=40`，再跑 10 条 smoke；若仍达不到 45%，收口 DROPPED。

## Stage 2 结果（2026-11-27，top50% smoke）

- 配置只改选择比例：`topFraction=0.5`、`maxHunks=40`；代码不变。
- 质量：P 47.3 / R 27.0 / **B 34.4**；off 48.7 / 19.8 / 28.2；ΔB +6.2pp、ΔR +7.2pp、ΔP −1.4pp。
- 机制：10 轮 / 157 目标 hunk / 目标含 GT 25；目标 GT 覆盖 **54.1%**（门禁 ≥45%）；检出率 12.1%；新增 6 条，命中 4 条。
- 分档：21+ +3.9pp、11–20 **+2.1pp**、6–10 +23.9pp。
- 成本：非缓存 +66,068（+10.9%）；总 token +19.6%；工具 +53；耗时 +43%。
- 结论：**smoke 门禁全过**；下一步 34 条成对 3 轮 judge。仍要验证 B 的 +6.2pp 有多少来自主检视波动（总 findings +16，但复核新增只有 6）。

## Stage 3 结果（2026-11-27，34 条筛选）

- on 臂 34 条、单轮 judge；对照 M-01 同 34 条。
- 质量：P 38.9 / R 21.0 / **B 27.3**；off 43.5 / 20.7 / 28.1；ΔB −0.8pp、ΔR +0.3pp、ΔP −4.7pp。
- 机制：34 轮 / 522 目标 hunk；目标 GT 覆盖 **67.0%**；目标 GT 检出率 **9.4%**；新增 18 条，13 条命中。
- 分档：21+ +4.3pp、11–20 **−1.3pp**、6–10 **−2.4pp**。
- 成本：非缓存 +416,296（+20.0%）；总 token +44.2%；工具 +261；耗时 +27.6%。
- 结论：**No-Go**。10 条 smoke 的 +6.2pp 未复现；目标覆盖已足够，检出率是硬上限。**M-07 按 DROPPED 收口**，不跑 off 臂 / 91 / 默认。
