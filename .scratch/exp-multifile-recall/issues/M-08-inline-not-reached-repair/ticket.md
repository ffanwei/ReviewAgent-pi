# M-08 Phase 5 内联 not-reached 补漏（candidate + no-issue）

- Status: `dropped`
- 优先级：P1
- 分支：`exp-multifile-recall`
- 讨论归档：[discussion.md](discussion.md)

## 背景：补 2×2 里唯一空着的格子

|  | 主循环结束后 one-shot | Phase 5 同会话 + 工具 |
|---|---|---|
| 只收 candidate | M-06 `notReachedTopK`（DROPPED） | M-07 `notReachedRecheck`（DROPPED） |
| candidate + no-issue | `coverage.repair`（默认 off） | **M-08（本票）** |

- `coverage.repair` 的 no-issue 只看 hunk 正文，看不到 hunk 外上下文；M-04 已证明 no-issue 回执会埋 GT（10 条 smoke 埋 26 条）。
- M-07 证明了“同会话 + 工具 + candidate-only”在 34 条上失败：目标覆盖 67%，但目标 GT 检出率只有 9.4%。
- 本票检验：把 repair 的 no-issue 语义搬进 Phase 5，让主模型在同会话里先用工具核对，再决定 candidate / no-issue，能否让 no-issue 变得可靠，同时保留 candidate 补漏。

## 假设

1. 同会话 + 工具能降低 no-issue 的误杀：模型可以看到 hunk 外的调用点、默认值、测试和相邻分支，而不是只凭 hunk 正文猜。
2. 证据要求（no-issue 必须引用工具结果或 hunk 真实代码）能进一步压低“批量判 no-issue 收尾”的倾向。
3. 如果 no-issue 仍然埋 GT，说明问题不在“看不看得到”，而在主模型对 hunk 的判断能力；这条线应彻底收口。

## 方案

新增一个配置位，复用 M-07 的选择与插入点：

- `limits.coverage.notReachedRecheck.allowNoIssue`（默认 `false`）
  - `false` = M-07 行为，只收 candidate；
  - `true` = M-08：同一轮同时收 candidate + no-issue。
- Stage 1 配置：
  - `enabled=true`
  - `topFraction=0.5`
  - `maxHunks=40`
  - `allowNoIssue=true`
  - 其余走当前默认（repair off）。

### 选择

与 M-07 相同：

- 用本遍账本 + 当前轮候选 + 已接受 findings 做乐观回填；
- 剩余 `not-reached` 按 hunk 跨度降序；
- 取 `ceil(notReached × topFraction)`，上限 `maxHunks`。

### 消息

在 M-07 消息基础上，对每个目标 hunk 要求二选一：

- `candidate`：字段同主检视，`line` 必须落在该 hunk 新侧区间；
- `no-issue`：必须先用工具核对，并给出至少一条 `evidence`，引用 hunk 或工具结果里的真实代码/行号；
- 不确定就省略该 hunk 的回执，保持 `not-reached`；
- 不重复已有候选；不为了覆盖而编造。

回复 schema：

```json
{
  "candidates": [],
  "hunkReviews": [
    {
      "file": "path/to/file",
      "hunk": 1,
      "status": "no-issue",
      "reason": "为什么安全",
      "evidence": ["引用的真实代码或行号"]
    }
  ]
}
```

### 解析与应用

- `HunkReviewClaim` 增加可选 `evidence: string[]`；
- 只有同时满足以下条件的 no-issue 才被接受：
  - `status=no-issue`；
  - `evidence` 非空且每条非空；
  - `(file, hunk)` 在本轮目标集合内；
- 被拒绝的回执计入审计 `noIssueRejected`，不写账本；
- 接受的回执进入 `collectedHunkReviews`，由现有 `applyNoIssueClaims` 写回账本；
- candidate 仍走原 Phase 6 + 候选门；
- 不接受把非目标 hunk 标成 no-issue。

### 审计

`RunAudit.notReachedRecheck` 增加：

- `noIssueClaims`：接受的 no-issue 数；
- `noIssueRejected`：无证据 / 非目标 / 非法回执数；
- `noIssueTargets[]`：被标 no-issue 的目标 hunk（file + hunkIndex）。

## 预注册门禁（10 条 smoke）

全部通过才进 34 条：

1. **目标 GT 覆盖** ≥45%（与 M-07 同口径）。
2. **no-issue 安全性**：
   - 被 no-issue 埋掉的 GT / 复核前 not-reached GT ≤10%；
   - 含 GT 的 no-issue 目标 hunk / 全部 no-issue 目标 hunk ≤10%。
3. **precision**：ΔP ≥ −2pp。
4. **B**：不低于 off。
5. **成本**：非缓存 token ≤ +35%；墙钟 ≤ +60%。
6. **机制触发**：no-issue 回执 ≥1 且 ≥10% 的目标 hunk；若为 0，判定机制未触发，本 run 不作效果结论，需调整后重跑或收口。

## 成本预期

- M-07 Stage 2（top50，candidate-only）非缓存 +10.9%、总 token +19.6%、工具 +53；
- M-08 不增加复核请求数，只增加同一轮的输出（no-issue 回执）；
- 预期非缓存 +12–20%；若超过 +35%，即使质量有提升也不进 34。

## 风险

- no-issue 仍是主模型自证，没有独立证伪器；evidence 可能是编造的。
- 模型可能为了结束复核而批量 no-issue，重演 M-04 的埋 GT。
- 同会话上下文可能强化第一遍的错误判断（anchoring）。
- 工具调用可能集中在少数 hunk，其他 hunk 的 no-issue 仍是“没看出问题”。
- no-issue 回执会让账本“看起来更完整”，但不等于真的检视过。

## 不做

- 不加 no-issue 的独立证伪器（那是另一个机制，先测纯形态）。
- 不跑 34 / 91。
- 不进默认。
- 不按 GT 类别定制 prompt。

## 结果（Stage 1，2026-11-27，10 条 smoke）

- run-id：`exp-multifile-recall-M08-stage1-20261127`
- 配置：`benchmark-aacr-v2-m08-inline-noissue.jsonc`（top50 / maxHunks 40 / `allowNoIssue=true`）
- 质量：P 49.0 / R 24.3 / **B 32.5**；off 48.7 / 19.8 / 28.2；ΔB **+4.3pp**、ΔR +4.5pp、ΔP +0.3pp。
- 复核：10 轮 / 158 目标 hunk / 目标含 GT 28；目标 GT 覆盖 **55.1%**；目标 GT 检出率 **15.8%**；新增 7 条候选。
- no-issue：接受 **142**（89.9% 目标）；拒绝 0；含 GT 的 no-issue hunk **19 / 142 = 13.4%**；no-issue 内 GT 26 条，最终埋掉 **25 / 69 = 36.2%**。
- 成本：非缓存 694,072（**+14.4%**）；总 token 12.64M（+52.8%）；工具 +86；耗时 +53.1%。
- 分档：21+ +5.3pp、11–20 **−5.1pp**、6–10 +23.9pp（小样本）。

### 门禁

| 门禁 | 实测 | 结果 |
|---|---|---|
| 目标 GT 覆盖 ≥45% | 55.1% | PASS |
| no-issue 埋 GT / 复核前 not-reached GT ≤10% | 36.2% | **FAIL** |
| 含 GT 的 no-issue hunk 占比 ≤10% | 13.4% | **FAIL** |
| ΔP ≥ −2pp | +0.3pp | PASS |
| ΔB ≥ 0 | +4.3pp | PASS |
| 非缓存 ≤ +35% | +14.4% | PASS |
| 墙钟 ≤ +60% | +53.1% | PASS |
| no-issue 回执 ≥1 且 ≥10% 目标 | 142 / 158 | PASS |

### 结论

**No-Go，按 DROPPED 收口，不跑 34/91。**

- 质量有 +4.3pp，但 no-issue 安全门严重失败：模型把 89.9% 的目标 hunk 判成 no-issue，其中 19 个 hunk 含 GT，最终埋掉 25 条 GT（36.2%）。
- 142 条 no-issue 全部结构合格（有 evidence、命中目标、0 拒绝），说明“有 evidence”不等于“判断正确”。
- 同会话 + 工具 + evidence 没有解决 no-issue 的误杀；no-issue 路线按 No-Go 收口。
- 不把 B +4.3pp 归因于 no-issue：no-issue 不新增 finding，质量变化来自 7 条新增候选和主检视波动。

### judge 环境备注

前两次 judge 结果无效：系统 `python` 缺 `python-dotenv` 时静默退化为 Mock；缺 `openai` 时每次调用报错并被当作不匹配。最终改用 `evaluation/.venv/Scripts/python.exe`（`openai 2.41.0` + `python-dotenv`）得到有效结果。
