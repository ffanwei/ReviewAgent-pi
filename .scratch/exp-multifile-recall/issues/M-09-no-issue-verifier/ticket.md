# M-09 no-issue 独立证伪（Stage 0 诊断）

- Status: `dropped`
- 优先级：P1
- 分支：`exp-multifile-recall`
- 讨论归档：[discussion.md](discussion.md)

## 背景

M-08 把 `coverage.repair` 的 candidate + no-issue 语义搬进 Phase 5 同会话 + 工具，结果：

- B 32.5（+4.3pp），但 no-issue 接受 142/158（89.9%）；
- 含 GT 的 no-issue hunk 19/142 = 13.4%；
- 最终埋掉 25/69 = 36.2% 的 GT；
- 142 条 no-issue 全部结构合格、0 拒绝。

结论是 **no-issue 自证不可靠**。下一步要验证的不是“再让主模型判一次”，而是“独立证伪器能否在写账本前推翻错误的 no-issue”。

## Stage 0：零 review 成本回放诊断

不重跑 review，直接用 M-08 已经产出的 142 条 no-issue 回执做离线验证：

1. 从 M-08 的审计 / 请求历史里还原每条 no-issue：
   - `file` / `hunk` / `reason` / `evidence`；
2. 从 `git diff --unified=3` 取对应 hunk 正文；
3. 用独立证伪器逐条判断：
   - 输入：hunk 正文 + 上一检视者的 no-issue reason/evidence；
   - 输出：`safe` / `unsafe` / `insufficient`；
   - 证伪器只读 hunk，不读仓库、不调用工具（Stage 0 限定）。
4. 用 M-08 的有效 judge 结果做 GT：
   - no-issue hunk 内是否有 GT；
   - GT 是否已被其他 finding 覆盖（`file_semantic_match`）。

### 指标

- **catch rate**：含 GT 的 no-issue 回执中，证伪器判 `unsafe` / `insufficient` 的比例；
- **false alarm**：不含 GT 的 no-issue 回执中，被判 `unsafe` / `insufficient` 的比例；
- 按 hunk 和按 GT 两种口径；
- 逐条样例：抓到的、漏掉的。

### 判定

- catch rate ≥50% 且 false alarm ≤15%：值得进 M-09 Stage 1（10 条 smoke，把证伪器接进 Phase 5 no-issue 写账本前）；
- catch rate <30%：M-09 收口，不再做 no-issue 验证器；
- 30–50%：灰区，先看漏掉的是否集中在“需要仓库上下文”的 hunk，再决定是否做工具版证伪器。

## 不做

- 不重跑 review / judge；
- 不直接改产品默认；
- 不在 Stage 0 阶段引入工具调用（先测纯 hunk 证伪的上限）。

## 结果（Stage 0，2026-11-27）

- 回放 M-08 的 **142 条 no-issue**；19 条所在 hunk 含 GT，且全部是“埋掉 GT”的情况。
- 证伪器：`deepseek-v4-pro`，hunk-only，不读仓库、不调用工具。
- 报告：`bench/experiments/exp-multifile-recall-M08-stage0-20261127/stage0-report.{json,md}`。

### 判定分布

| verdict | 数量 | 占比 |
|---|---:|---:|
| safe | 38 | 26.8% |
| unsafe | 6 | 4.2% |
| insufficient | 86 | 60.6% |
| error（回包不可解析） | 12 | 8.5% |

### 关键指标

| 指标 | 值 |
|---|---|
| 含 GT 回执 | 19 |
| 严格 unsafe 抓到 | 3 / 19 = 15.8% |
| 宽口径抓到（unsafe + insufficient + error） | 16 / 19 = 84.2% |
| 不含 GT 回执 | 123 |
| 严格 unsafe 误判 | 3 / 123 = 2.4% |
| 宽口径误判 | 88 / 123 = 71.5% |

### 结论

**No-Go，M-09 按 DROPPED 收口。**

- **严格 unsafe**：只抓到 3/19，且这 3 条标的都不是 GT 关注点（例如 GT 说 React key 用 `Math.random()`，证伪器说的是 `config` 空值；GT 说 regex 允许前导 `/`，证伪器说的是尾部 `-_.`）——**不是“抓住 GT”，只是碰巧在同一个 hunk 找到了别的问题**。
- **宽口径**：insufficient 占 60.6%，把 71.5% 的无 GT 回执也拒掉；这不是可用的安全门，而是“几乎全部拒绝”。
- **12 条回包不可解析**，占 8.5%；即使把 error 当拒绝，也只是放大误杀。
- 根因：hunk-only 证伪器看不到方法后续、调用方、默认值，只能大量输出 `insufficient`；要让它能判断，就必须给它仓库/工具，那等于再做一次检视，成本与 M-08 同级，且仍受 hunk 级检出能力限制。
- 因此 **no-issue 验证器路线收口**；不再做 M-09 Stage 1，也不做工具版证伪器，除非未来有新的、成本更低的证据来源。
