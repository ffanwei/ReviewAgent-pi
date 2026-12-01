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
