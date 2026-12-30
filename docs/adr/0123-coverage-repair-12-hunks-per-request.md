# 0123. coverage.repair 单请求 hunk 上限 6 → 12（`maxRequests` 不变）

**状态**：已接受（2026-11-30）
**关联**：[ADR-0043](0043-optional-coverage-repair.md)（独立补漏请求）、[ADR-0113](0113-stage-compression.md)（阶段成本线）
**范围**：只改 `coverage.repair` 的内置缺省；`maxRequests` / `maxChars` / `enabled` 不变，不改提示词模板、不改 MR 主路径。

## Context

iterF91 108 条（676 GT）的覆盖账本显示，1,941 个 hunk 中 **51.6% 未检视**，
其中 **budget 742（38.2%）**、no-signal 260（13.4%）。32 个「预算用尽」实例
持有全部「未碰 GT」257 个中的 **175 个（68%）**，其 R 仅 16.6%、B 22.4%。

补漏单元按**文件**装箱，单请求上限 `maxHunksPerRequest=6`、`maxChars=24,000`，
每个 pass 最多 `maxRequests=8` 个请求。多数缺口文件只有 1–5 个 hunk，容量上限
只在「单文件缺口 >6」时生效，因此提高单请求 hunk 数是一条**不增加请求数**的容量杠杆。

两个实验（`bench/experiments/`）：

- `2026-11-30-b1-hunks12/`：32 个预算实例，单变量 6→12。**B 22.4 → 26.4（+4.0pp）**、
  R +3.8pp、P +2.8pp、覆盖 GT 52→64、未碰 GT 175→157，**计费 token +0.5%**；
  budget 跳过 hunk 742→642，已检视 hunk 32.1%→36.6%；逐实例 11 改善 / 6 变差 / 15 持平。
- `2026-11-30-r24-108/`：`maxRequests=24`，hunk 已检视率升到 75.8%、budget 跳过降到 39，
  但多看的 533 个 hunk 只多 5 个候选 / 6 个 GT，全量 B +0.5pp，代价是 token +12.7%、
  耗时 +41.6%。说明**覆盖率不再是主要瓶颈，继续加请求不划算**。

## Decision

1. `DEFAULT_LIMITS.coverage.repair.maxHunksPerRequest` 从 **6 改为 12**；
2. `maxRequests=8`、`maxChars=24,000`、`enabled=false` 全部不变；
3. `config init` 模板与仓库根 `PiAgent.example.jsonc` 同步为 12，保持「模板与运行期缺省同源」测试；
4. 不新增配置键，不改变已有配置文件的语义。

## Consequences

- repair 缺省仍是关闭；只有显式开启 `limits.coverage.repair.enabled=true` 的环境受影响，
  且影响仅限「单文件缺口 >6」的补漏请求：一次请求最多携带 12 个 hunk，prompt 变长、请求数不变。
- 已观测到精准度未受损（32 条子集 P +2.8pp），但样本为单 rep；进入更大范围前应复用
  `2026-11-30-b1-hunks12` 的度量口径（32 个 `budget>0` 实例的 R/B + 未碰 GT）。
- 不影响 replay trace：repair 缺省关闭，六条 replay 场景不经过补漏请求。

## Validation

- `packages/review-pi` 全量测试：**130 files / 1,438 passed / 1 skipped**；
- `review-pi config show --json`（无用户配置）读到 `maxHunksPerRequest = 12`；
- 模板与 `PiAgent.example.jsonc` 逐字节同源测试通过。

## 修订 2026-12-30：默认上限 8/24,000 → 12/36,000；补漏未覆盖原因细分

- 依据：2026-12-30 官方 DeepSeek flash 全量 139 连续三轮审计显示，剩余 1178 个
  `not-reached` 中 198 个（16.8%）因 `coverage repair request cap` 未发出，全部集中在
  6 个大任务（FreeCAD@a050e42 93、FreeCAD@eb761fd 61、typescript-go@b970689 20 等）；
  这些请求成本远低于主检视（三轮补漏平均 2.21 hunk/请求），先拿回确定性缺口。
- 决策：
  1. `DEFAULT_LIMITS.coverage.repair.maxRequests` 从 **8 改为 12**；
  2. `DEFAULT_LIMITS.coverage.repair.maxChars` 从 **24,000 改为 36,000**；
  3. `maxHunksPerRequest=12`、`enabled=true`、配置键集合不变；`config init` 模板与
     `PiAgent.example.jsonc` 同步；
  4. 审计口径同步细分：补漏请求上限跳过标 `not-reached(repair-cap)`（reason
     `coverage repair request cap`）；成功响应里未形成有效覆盖的 hunk 标
     `repair-omitted`、请求失败单元标 `repair-failed`；`CoverageRepairAudit` 新增
     `omittedHunks` / `failedHunks` / `invalidReceipts`；
  5. `toolBudget` 拒绝细分：仅 per-file / external-file / hop / disabled 拒绝时
     覆盖账本落 `tool-cap`；total / sharedPool / phase6 / attempts 保留 `budget`。
     Phase 6 验证器预算拒绝只记 `verification.budgetExhausted`，不再向 run 级
     `truncationReasons` 追加 `TOOL_BUDGET_EXHAUSTED`。
- 验证：`pnpm typecheck`、`packages/review-pi` 全量测试 **157 files / 1822 passed /
  1 skipped**、`pnpm test:replay` 6/6 通过。

## 修订 2026-12-30（二）：补漏回执语义改为逐 hunk 完整回执 + 一次缺失追问

- 依据：离线拆因显示剩余 1178 个 `not-reached` 中 980 个（83.2%）是补漏已发送但
  无有效回执；其中纯 `no-signal` 的 793 个 hunk 全部进入 `hunksSent` 但未覆盖，
  521/793 位于 `failedRequests=0` 的任务。旧提示词明确允许“拿不准就省略回执”，
  parser 也接受部分回执/显式空回执，省略的 hunk 不被追问；这是最大剩余来源。
- 决策：
  1. 补漏提示词禁止省略：每个请求中的 hunk 必须且只能给出一条 `candidate` 或
     `no-issue` 回执；无法正面证明安全时不得输出 `no-issue`，存在具体可疑行为时
     输出 `candidate` 并交给独立验证器复核。
  2. parser 增加同 hunk 重复回执防御（首条生效，后续计 `invalid`）；保留部分成功
     解析，但调用方检测缺失 hunk 后在同一补漏单元内**追问一次**，只重发缺失 hunk
     （沿用原 hunk 编号），合并两轮回执与候选；显式空回执同样触发追问。
  3. 追问成功仍省略或候选被拒 → `not-reached(repair-omitted)`；追问请求失败 →
     缺失 hunk 标 `not-reached(repair-failed)`；`omittedHunks` / `failedHunks` 互斥。
     追问计入 `requests` / `usage`，沿用每个结构化单元有界重发上限，不改
     `maxRequests` / `maxChars` / `maxHunksPerRequest`。
- 验证：`packages/review-pi` 全量测试 **157 files / 1826 passed / 1 skipped**；
  `pnpm typecheck`、`pnpm test:replay` 6/6 通过。覆盖：首轮缺失 hunk 只追问缺失项并
  合并回执、首轮空回执触发追问、追问后仍省略标 `repair-omitted`、追问失败标
  `repair-failed` 且不双计、重复有效回执计 `invalid`。
