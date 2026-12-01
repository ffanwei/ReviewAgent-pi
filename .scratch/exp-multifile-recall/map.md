# exp-multifile-recall · 多文件检视效果跟踪

> 分支：`exp-multifile-recall`（从 `exp-flow` @ `09870c7` 切出）
> 状态：active
> 更新：2026-11-27
> 设计依据：[`size-summary-2026-11-22.md`](../../../bench/aacr-bench-v2/ocr/full/size-summary-2026-11-22.md) + 本次按文件数复算
> 约定：每个任务一个目录 `issues/<task-id>/`，内含 `ticket.md`（详情票）与 `discussion.md`（讨论归档）；本文件只做索引、状态与验收证据。

## 目标

解决“文件数一多，检视 recall/覆盖明显下降”的问题。优先做**文件级分组、逐组独立检视、覆盖驱动枚举**，用同一 91 条集和文件分档验收。

**不做**：

- 不为追 benchmark recall 放开建议/风格/测试类意见；
- 不按 GT 类别做固定“镜头/清单”（F-06 的过拟合教训）；
- 不绕过 Evidence Gate，不用无证据候选换 recall；
- 不把“分片”直接等同于“分组”，先验证再改；
- 不先调 prompt 追分，先做文件级结构与覆盖。

## 现状证据

数据：91 条交集 / 588 GT，文件级语义 P/R/B，单轮 judge。文件数取 v3 覆盖账本里有 hunk 的文件。

| 文件数 | 样本 / GT | v3 P/R/B | OCR P/R/B | ΔB |
|---|---:|---|---|---:|
| 1 | 11 / 37 | 50.0 / 43.2 / **46.4** | 41.2 / 40.5 / 40.9 | **+5.5pp** |
| 2–3 | 25 / 103 | 32.4 / 24.3 / 27.7 | 30.3 / 28.2 / 29.2 | −1.5pp |
| 4–5 | 21 / 115 | 36.9 / 27.0 / 31.2 | 28.9 / 39.1 / 33.3 | −2.1pp |
| 6–10 | 13 / 105 | 43.8 / 27.6 / 33.9 | 34.2 / 43.8 / 38.4 | −4.5pp |
| 11–20 | 17 / 175 | 34.8 / 18.9 / 24.5 | 27.7 / 33.7 / 30.4 | −6.0pp |
| 21+ | 4 / 53 | 38.5 / 18.9 / 25.3 | 36.8 / 43.4 / 39.9 | −14.5pp |

机制证据（v3 单遍）：

- `rounds ≈ 1`，无 round-cap / output-truncated；不是跑不完。
- 工具调用/文件从 22.6 降到 2.1；每文件深度被摊薄。
- findings/样本 2.5 → 6.5，OCR 3.1 → 14.3，GT/样本 3.4 → 13.2；输出不随 GT 扩张。
- precision 各档仍有 32%–50%；问题主要是 recall，不是 precision。
- v3 是 F-02 之前的基线，审计无 `shards`；当前默认的分片效果没有 91 条质量数据。

M-01 当前默认基线（2026-11-23，run `m01-default-c5-20261123`）：

- 全量 P 39.6 / R 22.3 / **B 28.5**；ΔB vs v3 −1.3pp（95% CI −5.1 ~ +2.5），统计上不可区分；vs OCR −5.3pp（CI −9.7 ~ −0.7）。
- **91 条全部无分片**：实际送审 diff 最大 80,730 字符（53 文件），低于 `maxShardChars=120000`。当前默认在 iterF91 上仍是单遍基线。
- **注意口径混杂**：v3 的配置快照把 `limits.coverage.repair` 覆盖为 **on**，M-01 走默认 **off**。同样 1,661 个 hunk，v3 账本 candidate 246 / no-issue 849 / not-reached 566；M-01 为 219 / 0 / 1,442。ΔB vs v3 同时包含复核开关与代码差异，不能归因到 F-02。
- 报告：`bench/experiments/2026-11-23-m01/README.md`；逐样本产物在仓外。

多文件退化归因（2026-11-24，同一批审计）：

- 86.8% 的 hunk 没有产生 candidate；62.8% 的漏检 GT 落在 no-candidate hunk。candidate hunk 的 GT recall 40.1%，not-reached hunk 只有 5.9%。
- “文件从未被 get_file 打开”只占漏检 GT 的 14.9%；11+ 文件时升到约 31%。位置效应不单调，不是“尾部文件被系统性跳过”。
- 反事实：只补未读文件约 +2.6pp；把已读文件的 not-reached hunk 都变成 candidate 约 +14pp；两者同时约 +16.6pp（上限估计）。
- 37.0% 的漏检 GT 已在 candidate hunk——“看到区域但判断错”，分组/覆盖枚举不能全修。
- 全文：`bench/experiments/2026-11-23-m01/cause-analysis.md`。

## 状态图例

| 状态 | 含义 |
|---|---|
| `TODO` | 已登记，未开工 |
| `DOING` | 已开工；必须有一个 `issues/<task-id>/ticket.md` 且 `Status: claimed` |
| `BLOCKED` | 等外部条件（数据/决策/依赖） |
| `DONE` | 已合并/已验证；必须贴验收证据（测试、报告、commit） |
| `DROPPED` | 明确不做；必须写原因 |

## 目录约定

```text
.scratch/exp-multifile-recall/
  map.md                          # 本文件：索引 / 状态 / 验收证据
  issues/
    M-01-current-baseline/
      ticket.md                   # 详情票：方案、验收、待决问题
      discussion.md               # 讨论归档：按日期追加
    M-02-file-grouping/
    ...
```

- 开工：建 `issues/<task-id>/ticket.md`（`Status: claimed`），状态改 `DOING`。
- 讨论：每次讨论追加到同目录 `discussion.md`，按 `YYYY-MM-DD · 主题` 分段；只增不改历史结论，结论变化写新日期段。
- 本表「讨论」列必须指向对应 `discussion.md`；没有讨论文件的写 `—`。

## 实验命名（2026-11-24 起）

后续实验的 run-id、外部结果目录、仓内归档目录统一用：

```text
{branch}-{taskId}[-{stage}]-{YYYYMMDD}
```

- `branch`：当前分支名，如 `exp-multifile-recall`
- `taskId`：做到哪一项，如 `M02` / `M03` / `M04` / `M05`
- `stage`：可选，多阶段任务用 `stage0` / `stage1` / `stage2`
- `date`：run 开始日期（本地时区），`YYYYMMDD`

示例：

| 用途 | 名称 |
|---|---|
| M-02 分组计划 | `exp-multifile-recall-M02-20261124` |
| M-04 原型 | `exp-multifile-recall-M04-20261124` |
| M-05 Stage 0 零模型子集 | `exp-multifile-recall-M05-stage0-20261124` |
| M-05 Stage 2 成对 A/B | `exp-multifile-recall-M05-stage2-20261124` |

- 历史 run 不追溯改名：M-01 的 `m01-default-c5-20261123` 保留原名，后续引用写清对应关系。
- 仓内归档目录与外部 harness 的 `--run-id` 使用同一字符串，便于互查。

## 当前默认口径

用于 M-01 和后续 A/B 的“当前默认”：

- `limits.split.enabled = true`，`maxShardChars = 120000`，`maxShards = 12`；
- `limits.split.concurrency` 默认 1；基准可用 8 缩短墙钟，但必须先确认 findings 等价；
- `stageCompression = off`，`retrieval` 全 0（ADR-0116 回退后）；
- `evidence.mode = warn`，`confidence.min = 0.3`；
- `coverage.repair` off，独立核验 off。

## 任务清单

| ID | 任务 | 对应问题 | 优先级 | 状态 | 验收（摘要） | 证据 / 备注 | 讨论 |
|---|---|---|---|---|---|---|---|
| M-01 | 当前默认 91 条基线复跑 | 没有“当前默认”的全量/文件分档基线 | P0 | DONE | 91/91；报告含 6 档 P/R/B、tools/文件、findings/GT、token、shard 分布 | 2026-11-23 完成：P 39.6 / R 22.3 / **B 28.5**；ΔB vs v3 −1.3pp（CI 跨 0）；**91 条全部无分片**（送审 diff 最大 80,730 字）；报告 `bench/experiments/2026-11-23-m01/README.md` | [票](issues/M-01-current-baseline/ticket.md) · [讨论](issues/M-01-current-baseline/discussion.md) |
| M-02 | 文件分组计划 | 分片按字符打包，片内仍多文件；不是语义分组 | P0 | DONE | 确定性计划；文件不重复、尽量不拆；组大小/文件数有界；审计可见 | 2026-11-24 Stage 0 完成：`planGroups` + 13 单测；推荐 `directory-files5`；91 条 194 组 / 34 条子集 137 组；报告 `bench/experiments/exp-multifile-recall-M02-20261124/README.md` | [票](issues/M-02-file-grouping/ticket.md) · [讨论](issues/M-02-file-grouping/discussion.md) |
| M-03 | 逐组独立检视 | 单遍注意力摊薄，工具/文件从 22.6 掉到 2.1 | P0 | DROPPED | 6+ 文件子集 B 提升；全量不回退 >2pp；tools/文件与 findings/GT 上升 | Stage 2：group-only B 28.5（ΔB −0.9pp）；**±2 行去重后单轮 B 33.6（+4.3pp）**；11–20 回退主因：5 文件组 candidate 11.3%。Stage 3 cap4：B 26.2，低于 files5 2.2pp、token +17%，**cap4 无效不进默认**。Stage 4 34 条（语义分组+逐文件枚举，2 轮）：B **30.7**（+1.4pp vs off，CI −4.1~+7.5；+2.3pp vs files5）；6–10 +10.3pp、11–20 **−4.0pp**、21+ +1.6pp；5 文件组 55.2%→13.7%、candidate 17.3%，**未过门禁，不进默认**；2026-11-26 按 No-Go 收口为 DROPPED，能力保留默认 off | [票](issues/M-03-group-pass/ticket.md) · [讨论](issues/M-03-group-pass/discussion.md) |
| M-04 | 覆盖驱动候选枚举 | 到了但没报；输出不随 GT 扩张 | P1 | DROPPED | 每文件/组 candidate 或结构化 no-issue；recall 提升；precision 回退 ≤2pp | Stage 1：回执覆盖 9.9→82.7%；repair 仅 1 条 GT 命中；Stage 2 group-only：candidate hunk 15.8%、not-reached 84.2%；precision 主因是重复候选而非未接地/低置信度；去重后 precision 仍低于 off 9.8pp。2026-11-25 11–20 归因：Stage 4 读文件率 89.1%，125 条漏检 = 未读 4 + 读了但 not-reached **78（62.4%）** + candidate 未报 43；**逐 hunk 回执对症，repair 仍不是**。2026-11-26 no-issue 回执否决；candidate 未报 57% 为 partial。Stage 2 prompt-only 多根因 smoke：B 28.9 vs off 28.2（+0.7pp），同 hunk ≥2 finding 3→9，但 candidate GT 覆盖 61.8%→51.2%，+7 findings 只 +1 GT，**No-Go，不跑 34/91**。2026-11-26 candidate 精度零模型归因：169 条未命中中 45% 在无 GT hunk、36% 同 hunk 问题不对应；去重/置信度/P3/cap/changed-line 全部负向，唯一正向是排测试类 +0.7pp，**不启动精度 A/B**。Stage 3 候选 hunk 定向枚举 10 条 smoke：B 29.1 vs off 28.2（+0.9pp），R +2.7pp，P −7.6pp，±2 重复 0→6，+17 findings 只 +3 GT，**No-Go**；三条形态均失败，**M-04 按 DROPPED 收口** | [票](issues/M-04-coverage-enumeration/ticket.md) · [讨论](issues/M-04-coverage-enumeration/discussion.md) |
| M-05 | 多文件评测与回归门禁 | 只看全量会掩盖分档退化 | P1 | BLOCKED | 固定多文件子集 + 成对 run + bootstrap CI + 回归阈值 | 2026-11-24 子集冻结：34 条 / 333 GT（6–10 13 + 11–20 17 + 21+ 4）；基线 P 43.5 / R 20.7 / B 28.1；Stage 2 已用该子集成对跑 group-only/off，并补 3 轮 off 重评；2026-11-26 **仍阻塞**：M-04 三形态与 M-06 Stage 1 均 No-Go，暂无默认开候选；34 条子集/runner/模板保留，等新形态后再写死 judge 轮数与 −1pp/−2pp 阈值 | [票](issues/M-05-multifile-eval/ticket.md) · [讨论](issues/M-05-multifile-eval/discussion.md) |
| M-06 | not-reached 覆盖诊断 | 11–20 62.4% 漏检在 not-reached hunk；候选级修复碰不到 | P1 | DROPPED | Stage 0 可分离性；top 30% 覆盖 >50% not-reached GT 才进 Stage 1；Stage 1 smoke 选中覆盖 ≥45%、P 回退 ≤2pp、B 不低于 off | Stage 0 **通过**：M-01 91 条按实例 top30 LOO GT recall **61.0%**、precision 27.6%、AUC 0.744；`logChanged` 单特征 57.4%。Stage 1 10 条 smoke：B 27.0 vs off 28.2（−1.1pp）、R +0.9pp、P −9.8pp；选中 hunk GT 覆盖 38.9%（低于 45%）、选中 GT 检出率 10.7%；NR findings 10 条命中 3 条；topK 228k 非缓存 token、墙钟 +59%。**No-Go，不跑 34/91；按 DROPPED 收口**，能力保留默认 off | [票](issues/M-06-not-reached-coverage/ticket.md) · [讨论](issues/M-06-not-reached-coverage/discussion.md) |
| M-07 | Phase 5 内联 not-reached 复核 | M-06 one-shot 无上下文/工具；选中 GT 检出率 10.7% | P1 | DROPPED | 同会话 + 工具 + candidate-only；10 smoke 选中 GT 覆盖 ≥45%、P 回退 ≤2pp、B 不低于 off | Stage 1（top30）：B +2.3pp、P −1.8pp，但目标覆盖 37.7% <45%。Stage 2（top50）10 条 smoke：B +6.2pp、P −1.4pp、目标覆盖 54.1%、11–20 +2.1pp，**门禁全过**。Stage 3 34 条筛选：**B 27.3 vs off 28.1（−0.8pp）、P −4.7pp、R +0.3pp**；目标覆盖 67.0% 但检出率仅 **9.4%**；11–20 −1.3pp、6–10 −2.4pp；非缓存 +20%。**smoke 未复现，No-Go，按 DROPPED 收口**；不跑 off/91/默认 | [票](issues/M-07-inline-not-reached-recheck/ticket.md) · [讨论](issues/M-07-inline-not-reached-recheck/discussion.md) |
| M-08 | Phase 5 内联 not-reached 补漏（candidate + no-issue） | 2×2 空格：repair 的 no-issue 只看 hunk，M-07 只收 candidate | P1 | DROPPED | 同会话 + 工具 + candidate/no-issue；no-issue 必须带 evidence；10 smoke：目标覆盖 ≥45%、no-issue 埋 GT ≤10%、P 回退 ≤2pp、B 不低于 off、非缓存 ≤+35% | Stage 1 10 条 smoke：B **32.5 vs off 28.2（+4.3pp）**、P +0.3pp、R +4.5pp；目标覆盖 55.1%、检出率 15.8%、新增 7 候选；但 no-issue 接受 142/158（89.9%），含 GT 的 no-issue hunk 13.4%、埋 GT 36.2%，两条安全门 FAIL；非缓存 +14.4%。**No-Go，按 DROPPED 收口**；不跑 34/91 | [票](issues/M-08-inline-not-reached-repair/ticket.md) · [讨论](issues/M-08-inline-not-reached-repair/discussion.md) |
| M-09 | no-issue 独立证伪 | M-08 自证 no-issue 埋 25/69 GT；写账本前需要独立证伪 | P1 | DROPPED | Stage 0 零 review 回放 M-08 的 142 条 no-issue：catch rate ≥50% 且 false alarm ≤15% 才进 Stage 1 | Stage 0：142 条 no-issue（19 条含 GT）；safe 38 / unsafe 6 / insufficient 86 / error 12。严格 unsafe 3/19（15.8%）、误判 3/123（2.4%），但 3 条“抓到”均非 GT 标的；宽口径 16/19 但误判 71.5%。**hunk-only 证伪器无法区分，No-Go，DROPPED**；不做 Stage 1 / 工具版 | [票](issues/M-09-no-issue-verifier/ticket.md) · [讨论](issues/M-09-no-issue-verifier/discussion.md) |
| M-10 | 一次 91 条：6–10 路由 + repair | 只有一次 91 机会，要均衡 B 最大；6–10 是唯一高转化档 | P1 | DROPPED | 91 条；6–10 semantic group + perfile；11–20/1–5/21+ baseline；repair on；B ≥29.5、P ≥36、6–10 B ≥35、11–20/1–5 ±1pp | 91/91 + judge round 1：**B 28.2 vs 同日 M-01 30.2（−2.0pp）**，P −6.9pp、R 0；6–10 B 31.9（+1.9pp，covered 24→34）但 11–20 −3.4pp、21+ covered 11→6，整臂 covered 139→139；repair 411 请求 / 24 accepted / 隔离贡献 +13 covered GT（repair-off 预估 B26.6）；四条门禁 FAIL。**No-Go，DROPPED** | [票](issues/M-10-route6-10-repair-91/ticket.md) · [讨论](issues/M-10-route6-10-repair-91/discussion.md) |
| M-11 | 最小充分上下文：diff-only 基线 + 1-hop 契约上下文 | 全仓/源码上下文可能是噪声；调用链工具几乎不用 | P1 | TODO | 先 91 条 diff-only A/B；通过后再 34 条 1-hop 契约上下文；门禁见票 | 证据：v3 B29.8 / 6.89M vs OCR B33.9 / 29.81M；Phase 2 A(diff-only) recall 0.5008 vs C(全仓) 0.1341；`get_call_chain` 使用率 0.39% | [票](issues/M-11-minimal-context/ticket.md) · [讨论](issues/M-11-minimal-context/discussion.md) |

## 当前焦点

- [x] **M-01**：先跑当前默认基线；没有它，M-03 的收益无法判断。
- [x] **M-05 子集**：冻结 6+ 文件 34 条子集与基线，避免事后挑样本。
- [x] **M-02 Stage 0**：零模型文件分组计划；验收看确定性、组边界、审计字段与 checklist 体积。
- [x] **M-04 + M-03 原型**：每组独立检视 + 每 hunk candidate/no-issue 回执；Stage 1 smoke、Stage 2 group-only 与去重扫描均已完成。
- [x] **M-03 Stage 4 正式口径**：34 条 semantic + perfile（repair off），2 轮分块 judge；B 30.7，未过门禁，11–20 仍 −4.0pp。
- [x] **M-03 收口**：按 No-Go 标 DROPPED；语义分组/逐文件枚举保留默认 off，不再调分组。
- [x] **M-04 Stage 2 prompt-only 多根因**：10 条 smoke B 28.9（+0.7pp vs off），同 hunk 多 finding 3→9，但 candidate GT 覆盖反降 61.8%→51.2%，No-Go；不跑 34/91。
- [x] **M-04 candidate 精度归因**：91 条零模型；过滤/cap/changed-line 全部负向，唯一正向排测试类 +0.7pp；**不启动 34/91 A/B**，这条线收口。
- [x] **M-04 Stage 3 候选 hunk 定向枚举**：10 条 smoke B 29.1（+0.9pp vs off），R +2.7pp，P −7.6pp，±2 重复 0→6，+17 findings 只 +3 GT；**No-Go，M-04 DROPPED**。
- [x] **M-06 Stage 0 not-reached 可分离性诊断**：M-01 91 条按实例 top30 LOO GT recall 61.0%、precision 27.6%；11–20 55.5%、21+ 58.3%；**通过**。
- [x] **M-06 Stage 1 top-K not-reached 二遍**：10 条 smoke B 27.0（−1.1pp vs off），选中 GT 覆盖 38.9%、检出率 10.7%，P −9.8pp；**No-Go，M-06 DROPPED**。
- [x] **M-07 Stage 3 34 条筛选**：B −0.8pp、P −4.7pp；目标覆盖 67% 但检出率 9.4%；**smoke 未复现，M-07 DROPPED**。
- [x] **M-08 Stage 1**：Phase 5 同会话 + 工具 + candidate/no-issue 的 10 条 smoke；B +4.3pp，但 no-issue 埋 GT 36.2%、含 GT 的 no-issue hunk 13.4%，两条安全门 FAIL；**No-Go，M-08 DROPPED**。
- [x] **M-09 Stage 0**：回放 M-08 的 142 条 no-issue，hunk-only 证伪器严格 unsafe 3/19、误判 3/123，但抓到的都不是 GT 标的；宽口径误判 71.5%。**No-Go，M-09 DROPPED**。
- [x] **M-10 Stage 1**：91 条完成；B 28.2 vs 同日 M-01 30.2（−2.0pp）；6–10 +1.9pp 被 11–20 −3.4pp / 21+ 抵消；repair 隔离 +13 GT（5 条新增）、repair-off 预估 B26.6；**No-Go，DROPPED**。
- [ ] **M-11**：先跑 91 条 diff-only A/B，验证“纯 diff 更好”是否可复现；通过后再做 1-hop 契约上下文。
- [ ] **M-05 Stage 2 正式口径（BLOCKED）**：M-06 未通过，暂不启动 34 条 3 轮 + 91 成对。
- [x] **precision 产品化**：±2 行去重收益不稳定（−0.2/+0.6），不单独产品化；只作为 M-04 smoke 的观测指标。

## 变更记录

- 2026-11-23：从 `exp-flow` 切出；导入 v3/OCR 文件分档证据；登记 M-01–M-05；明确当前默认口径与“不做”边界。
- 2026-11-23：确认 v3 基线为 F-02 前、审计无 `shards`；当前默认尚未跑 91 条质量。
- 2026-11-23：M-01 开工；按用户指定实例级并发 5，run-id `m01-default-c5-20261123`。
- 2026-11-23：M-01 完成（91/91，B 28.5，ΔB vs v3 −1.3pp CI 跨 0）；发现 91 条全部无分片，当前默认仍为单遍基线。
- 2026-11-24：确认 v3 为 repair on、M-01 为 repair off，比较口径混杂。
- 2026-11-24：多文件退化归因完成：62.8% 漏检 GT 在 no-candidate hunk；未读文件只解释 14.9%。
- 2026-11-24：M-05 Stage 0 子集冻结：6+ 文件 34 条 / 333 GT，基线 P 43.5 / R 20.7 / B 28.1。
- 2026-11-24：M-02 Stage 0 完成：`planGroups` + 13 单测；推荐 `directory-files5`；91 条 194 组 / 34 条子集 137 组。
- 2026-11-24：M-03/M-04 Stage 1 smoke 完成：10 条 58 组；P 27.7 / R 36.9 / B 31.6（旧 48.7 / 19.8 / 28.2）；repair 贡献 1 条 GT、成本 0.684M token。
- 2026-11-24：M-03 Stage 2 开工：34 条 group-only（`exp-multifile-recall-M03-stage2-20261124`）vs 同批 off 3 轮重评（`...-off-20261124`）；分析脚本已就位，等跑完出报告。
- 2026-11-24：Stage 2 两次后台命令被系统内存压力停止（非失败）：on 21/34 review、无 metrics；off 34/34 review、仅 judge round 1。待内存恢复后同 run-id 续跑。
- 2026-11-24：Stage 2 续跑：on 34/34 review + judge round 1/2 完成；round 3 因内存压力未跑。两轮一致：group-only P≈26.6 / R≈30.6 / B≈28.5，对 off B 29.3 不升反略降。
- 2026-11-24：precision 零模型扫描：同文件 ±2 行去重 B 32.4（+3.1pp vs off，round2 31.9），confidence/grounded 过滤单独使用均伤 recall；已生成过滤结果并重评。
- 2026-11-24：过滤后真实 judge 确认：±2 行去重 B 33.6（+4.3pp vs off），同行去重 B 32.1；6–10 +15.3pp、21+ +6.7pp，但 11–20 仍 −3.4pp。Stage 2 未过滤 B 28.5（ΔB −0.9pp，CI 跨 0）。
- 2026-11-24：四组 Stage 2 run 归档到 `bench/experiments/exp-multifile-recall-M03-stage2-20261124/runs/`；11–20 归因完成：81% hunk 在 5 文件组、candidate 11.3%，组均命中仅为 6–10 的 56%；下一步试 `maxFilesPerGroup=4`。
- 2026-11-24：分组键验证（零模型）：混合/同质 5 文件组产出无一致差异；directory2 碎片化严重、language 接近当前、diff-order 更混合。结论：**不改 keyMode**；同实例配对显示 3–4 文件组 candidate/GT 覆盖约为 5 文件组 2 倍，转试 `maxFilesPerGroup=4`。
- 2026-11-24：OCR 实际组大小对照：OCR 的 10 是硬上限，11–20 实际平均 3.23 文件/组、62.3% ≤3；我们 55.2% 的组正好 5。Stage 3 files4 已跑 33/34 条 review（缺 typescript-go），被内存压力中断，judge 未开始。
- 2026-11-25：files4 续跑补齐 typescript-go，34/34 review 完成；judge 跑到 10/34 再次被内存压力停止，尚无 metrics。只差 judge-only 重跑。
- 2026-11-25：judge 重跑到 round 1 的 31/34 时第三次被内存回收，metrics 未落盘；改用分块 judge（5 条/块、合并 eval_res）或关闭后台压力回收后再跑。
- 2026-11-25：Stage 3 cap4 完成（round1 分 9 块 judge 合并）：B 26.2 vs files5 28.5（Δ −2.2pp）、off 29.3；11–20 B 22.9 仍 −6.7pp，candidate 仅 14.0→16.2%；组数 +18%、token +17%。结论：**cap4 不修复 11–20，不进默认**；后续转向组内每文件枚举/语义分组。
- 2026-11-25：Stage 4 实现语义分组（`keyMode=semantic`，一次 LLM 只分组文件元信息，失败回落 directory）+ 组内逐文件枚举（`perFileEnumeration`，Phase 5 检查清单，不拆会话）；全量测试 1272 passed / 1 skipped。
- 2026-11-25：Stage 4 10 条 smoke：B 32.8（+4.6pp vs off，+1.2pp vs Stage 1），11–20 0.0pp（Stage 1 −3.8pp）；5 文件组 55%→6%；candidate 23.6%；findings/token 均低于 Stage 1；待 34 条确认。
- 2026-11-25：Stage 4 34 条完成（2 轮分块 judge）：B **30.7**，vs off +1.4pp（CI −4.1~+7.5），vs files5 +2.3pp；6–10 +10.3pp、11–20 **−4.0pp**、21+ +1.6pp；5 文件组 55.2%→13.7%，candidate 17.3%，findings 306（−12%）、重复 41（−55%）、非缓存 token +15%。**未过门禁，不进默认**；smoke 的 +4.6pp 未复现。
- 2026-11-25：`typescript-go` 语义分组 19 组超过 `maxGroups=16` 直接拒跑；该条用 `maxGroups=24` 配置副本重跑（1889s）。产品化需在分组层合并小组或回落 directory，并把 source/labels/fallback 写入审计。
- 2026-11-25：11–20 零模型归因：Stage 4 读文件率 89.1%，125 条漏检 = 未读 4（3.2%）+ 读了但 hunk not-reached 78（62.4%）+ candidate 未报 43（34.4%）；off 为 43/61/22。瓶颈是 hunk 未进入候选，不是文件没读；M-04 逐 hunk 回执是对症的，继续调分组/去重不再有价值。
- 2026-11-26：M-04 Stage 1 逐 hunk 回执 smoke：回执覆盖率 81.5%、no-issue 58.0%、candidate 仍 23.6%；no-issue hunk 内 27 条 GT 只覆盖 1 条，**26 条 GT 被 no-issue 埋掉**。B 33.0（+0.2pp vs Stage 4），R 33.3（−1.8pp）。**no-issue 写回路线否决，不上 34/91**。
- 2026-11-26：candidate 未报归因：198 个 candidate hunk，内含 GT 190、覆盖 90（47.4%）；1.51 findings/hunk；93 个（47.0%）candidate hunk 无 GT。100 条未报 GT 中 57% 是“命中一部分仍漏其他”，43% 是“finding 与 GT 完全不对应”。下一步转向同 hunk 多根因枚举或 candidate 选择/范围，不再做 no-issue。
- 2026-11-26：91 交集实验盘点：真正 91 整跑为 v3 / M-01 / F-09 full；OCR 为 113∩91，旧 arm2 为 108∩91。F-09 B 23.7（16–20 最差 13.2），旧 arm2 B 10.9（P 仅 7.8）。五组细档与成本见 `bench/experiments/2026-11-23-m01/all-91-buckets.md`。
- 2026-11-26：M-03 按 No-Go 收口为 DROPPED；`limits.group.*`、semantic、perFileEnumeration 全部默认 off，不再跑分组实验。
- 2026-11-26：M-04 选定下一实验“同 hunk 多根因枚举”，当前默认基线，`limits.coverage.multiRootCauseEnumeration` 默认 off；先 10 smoke，再 34 成对。M-05 改 BLOCKED 等新形态。
- 2026-11-26：M-04 Stage 2 prompt-only 多根因 smoke：B 28.9 vs off 28.2（+0.7pp），同 hunk ≥2 finding 3→9，但 candidate GT 覆盖 61.8%→51.2%，+7 findings 只 +1 GT；**No-Go，不跑 34/91**。下一形态：候选 hunk 后置定向枚举。
- 2026-11-26：candidate 精度零模型归因：169 条未命中中 45% 在无 GT hunk、36% 同 hunk 不对应；去重 −0.1pp、confidence −1.4pp、P3 −1.9pp、类别 −4.5pp、cap/scope 均负向；唯一正向排测试类 +0.7pp。**不启动精度 A/B**，M-04 需决定回 recall 结构杠杆或收口。
- 2026-11-26：M-04 Stage 3 候选 hunk 定向枚举 10 条 smoke：B 29.1 vs off 28.2（+0.9pp），R +2.7pp，P −7.6pp，±2 重复 0→6，+17 findings 只 +3 GT；**No-Go**。M-04 三条形态全部失败，按 DROPPED 收口；M-05 仍 BLOCKED。
- 2026-11-26：M-06 Stage 0 not-reached 可分离性诊断通过：M-01 91 条按实例 top30 LOO GT recall 61.0%、precision 27.6%、AUC 0.744；`logChanged` 单特征 57.4%；11–20 55.5%、21+ 58.3%；Stage 4 34 条全局 56.0%。下一步 Stage 1 top-K 二遍。
- 2026-11-26：大 diff 分档数据汇总到 [大diff优化数据.md](大diff优化数据.md)：B/P/R、非缓存 token、总 token、秒/样本，以及 v3/arm2/Stage 4 的成本差异解释。
- 2026-11-26：M-06 Stage 1 top-K not-reached 二遍 10 条 smoke：B 27.0 vs off 28.2（−1.1pp），R +0.9pp，P −9.8pp；选中 hunk GT 覆盖 38.9%、选中 GT 检出率 10.7%，NR findings 10 条命中 3 条；topK 228k 非缓存 token、墙钟 +59%。**No-Go，不跑 34/91；M-06 按 DROPPED 收口**，能力保留默认 off；M-05 仍 BLOCKED。
- 2026-11-26：新开 M-07（Phase 5 内联 not-reached 定向复核），默认 off；先 10 条 smoke，门禁为选中 GT 覆盖 ≥45%、P 回退 ≤2pp、B 不低于 off。
- 2026-11-26：M-07 Stage 1 10 条 smoke：B 30.4 vs off 28.2（+2.3pp）、R +2.7pp、P −1.8pp；目标 GT 覆盖 37.7%（<45%）、检出率 11.5%；新增 4 条命中 3 条。质量门禁通过、机制门禁失败，不跑 34/91；Stage 2（top50%）待决。
- 2026-11-27：M-07 Stage 2 top50% 10 条 smoke：目标覆盖 54.1%、B 34.4 vs off 28.2（+6.2pp）、P −1.4pp、11–20 +2.1pp；新增 6 条命中 4 条；非缓存 +10.9%。**smoke 门禁全过**，下一步 34 条成对 3 轮 judge。
- 2026-11-27：M-07 Stage 3 34 条筛选：B 27.3 vs off 28.1（−0.8pp）、P −4.7pp、R +0.3pp；目标覆盖 67.0% 但检出率 9.4%；新增 18 条命中 13 条；非缓存 +20%。**10 条 smoke 的 +6.2pp 未复现，No-Go；M-07 按 DROPPED 收口**，不跑 off/91/默认。
- 2026-11-27：新开 M-08，补 M-07（candidate-only）与 repair（结束后 one-shot + no-issue）之间的空格：Phase 5 同会话 + 工具 + candidate/no-issue，`allowNoIssue` 默认 off。预注册门禁含“no-issue 埋 GT ≤10%”；先 10 条 smoke，未过不跑 34。
- 2026-11-27：M-08 Stage 1 10 条 smoke：B **32.5 vs off 28.2（+4.3pp）**、P +0.3pp、R +4.5pp；目标覆盖 55.1%、检出率 15.8%、新增 7 候选；但 no-issue 接受 142/158（89.9%），含 GT 的 no-issue hunk 13.4%、埋 GT 36.2%，两条安全门 FAIL；非缓存 +14.4%。**No-Go，M-08 按 DROPPED 收口**，不跑 34/91。
- 2026-11-27：新开 M-09，先做 Stage 0 零 review 成本诊断：回放 M-08 的 142 条 no-issue，用 hunk-only 独立证伪器测 catch rate / false alarm；catch ≥50% 且 false alarm ≤15% 才进 Stage 1。
- 2026-11-27：M-09 Stage 0 完成：142 条 no-issue（19 条含 GT）；safe 38 / unsafe 6 / insufficient 86 / error 12。严格 unsafe 3/19（15.8%）、误判 3/123（2.4%），但 3 条“抓到”均非 GT 标的；宽口径 16/19 但误判 71.5%。**hunk-only 证伪器无法区分，No-Go；M-09 DROPPED**，不做 Stage 1 / 工具版。
- 2026-11-27：新开 M-10，一次 91 条：只对 6–10 文件 semantic group + perfile，11–20/1–5/21+ baseline，repair on；预期 B 30.5–31.5、P 36–38、R 24–26。实现 `limits.group.routeMinFiles/routeMaxFiles` 与每片 `groupActive`；先 1 条 sanity，再 91 条 c=5。
- 2026-11-29：M-10 Stage 1 完成（91/91，judge round 1）：B 28.2 vs 同日 M-01 30.2（−2.0pp），P −6.9pp、R 0；6–10 B 31.9（covered 24→34）但 11–20 covered 37→32、21+ 11→6，净覆盖 0；repair 411 请求 / 24 accepted / 隔离贡献 +13 covered GT；非缓存 7.64M（+65%）。四条门禁 FAIL。**No-Go，M-10 DROPPED**。
- 2026-11-29：M-10 新增量形态：+67 findings 只 +4 命中、+0 covered GT；6–10 内 +54 findings / +10 GT；P1 +5/+4、P2 +31/+5、P3 +18/+2；置信度无可用阈值（0.5–0.7 +33 只 +5，≥0.85 +18 只 +5）；类型上只有可靠性正转化（+29/+9），可测试性 +13 只 +1。
- 2026-11-30：新开 M-11（最小充分上下文）。91 条最佳 v3 B29.8 vs OCR B33.9，但非缓存只有 OCR 的 23%；用户报告一次 diff-only 事故跑分更高，Phase 2 的 A(diff-only) recall 0.5008 vs C(全仓) 0.1341 也支持“全仓注入负收益”。先做 diff-only 91 A/B，再做契约触发 1-hop 上下文；不建图、不重跑 no-issue/全局 repair/文件分组。
