# M-06 not-reached 覆盖诊断与 top-K 二次检视

- Status: `dropped`
- 优先级：P1
- 分支：`exp-multifile-recall`
- 讨论归档：[discussion.md](discussion.md)

## 目标

判断 11–20/21+ 的 not-reached hunk 是否可以被低成本特征排序出来；如果可以，只对 top-K not-reached hunk 做第二遍检视，补 recall。

## 背景

- Stage 4 11–20：125 条漏检 = 未读 4 + 读了但 not-reached 78（62.4%）+ candidate 未报 43。
- not-reached hunk 的 GT recall 只有 12.8%，candidate hunk 是 46.9%。
- M-04 的 no-issue 回执、全局多根因 prompt、候选 hunk 定向枚举均失败；不能再靠“让模型对所有 hunk 表态”。

## Stage 0：零模型可分离性诊断

- 数据：Stage 4 34 条 / 333 GT 的 coverage 账本 + diff。
- 只取 status=not-reached 的 hunk；标签 = 该 hunk 是否含 GT。
- 特征只用第一遍结束后可获得的信息：
  - hunk 大小、增删行数、文本长度；
  - 文件路径/类型/深度、测试/文档/配置标记；
  - 在文件/diff 中的位置；
  - 同文件是否已有 candidate；
  - 通用代码风险关键词（安全、错误处理、空值、资源、并发、边界、序列化），不使用 GT 类别。
- 评估：
  - 单特征 AUC；
  - top 10%/20%/30% 的 GT recall 与 precision；
  - 简单组合分的 leave-one-instance-out top-K。
- 判定：
  - top 30% 能覆盖 >50% 的 not-reached GT → 值得做 Stage 1；
  - 接近随机 → 停止，不再做覆盖类 prompt。

## Stage 1（仅在 Stage 0 通过后）

- 对 top-K not-reached hunk 做第二遍检视；
- 输出 candidate 或空，不写 no-issue 账本；
- 10 条 smoke → 34 条成对 → 91 仅在全量门禁通过后。

## 验收

- Stage 0：给出可复现的排序指标与判定。
- Stage 1：recall 提升、precision 回退 ≤2pp、重复可控、token 有上限。

## Stage 0 结果（2026-11-26，零模型）

- M-01 91 条：1,442 not-reached hunk，228 个含 GT，GT 305；按实例 top30% 的 LOO GT recall **61.0%**、precision 27.6%、AUC 0.744；简单 `logChanged` 按实例 top30 也有 **57.4%**（precision 25.3%）。
- 分档：11–20 **55.5%**（选 182 hunk / 66 GT）、21+ **58.3%**（71 / 21）、6–10 76.7%、1–5 58.9%。
- Stage 4 34 条：945 not-reached hunk，112 含 GT；LOO 全局 top30 GT recall **56.0%**、precision 21.5%、AUC 0.703，方向一致。
- 结论：**通过**（top30 >50%）。信号主要来自“大 hunk”；`logChanged` 单特征已够用作 Stage 1 无模型基线。
- 风险：top30 precision 只有 27.6%，约 72% 选中 hunk 无 GT；第二遍成本需控制；只覆盖 top30，不是全量。
- 证据：`bench/experiments/exp-multifile-recall-M06-stage0-20261126/README.md`、`not-reached-diagnostic*.{md,json}`。

## Stage 1 实现（2026-11-26）

- 开关：`limits.coverage.notReachedTopK`（默认 off）：
  - `topFraction` 默认 0.3；`maxHunks` 40；`maxRequests` 8；`maxChars` 24000；`maxHunksPerRequest` 6。
- 选择：只取账本 `not-reached(no-signal)`；按 hunk 增删行数降序，同分按文本长度、路径、hunk 序号；每 pass 取 `ceil(notReached * topFraction)`，再受 `maxHunks` 限制。
- 请求：按文件装箱，受 `maxHunksPerRequest` / `maxChars` / `maxRequests` 约束；只要求输出 `{"candidates":[...]}`，**不输出 no-issue**。
- 候选：行号必须落在本次发出的 hunk 新侧区间；normalize 后重编号 `NR001…`；走独立证伪门（与 coverage-repair v3 同款）+ 原候选门（schema / evidence / scope / 去重）；回填来源 `repair`。
- 审计：`RunAudit.notReachedTopK`（`audit-writer` 已投影）：前 not-reached hunk 数、选中 hunk 数、请求/失败、候选/接受/拒绝、预算跳过、生成与验证 usage；分片聚合按片求和。
- 成本：生成请求用途 `not-reached-topk`；验证请求沿用 `coverage-repair` 用途。
- 测试：`not-reached-topk.test.ts` 7 条（排序/上限/预算/解析/回填/去重/失败/禁用）；`config.test.ts` 默认与显式覆盖；`review-run.test.ts` 全链开关与审计键。
- smoke：run-id `exp-multifile-recall-M06-stage1-20261126`，数据集 `iterF91-multifile10-smoke`，配置 `C:/Users/Li/.PiAgent/benchmark-aacr-v2-m06-topk.jsonc`（当前默认 + 该开关），judge 单轮，实例并发 5。

## Stage 1 结果（2026-11-26，smoke）

- 10 条 smoke：P 38.9 / R 20.7 / **B 27.0**；off 48.7 / 19.8 / **28.2**；ΔB −1.1pp、ΔR +0.9pp、ΔP −9.8pp。
- 选中 hunk：计划 98 个；含 GT 19 个（precision 19.4%）；not-reached GT 72，选中 hunk 内 GT 28（38.9%，低于 45% 门禁）；最终命中 3（检出率 10.7%）。
- 二遍产出：50 请求 / 26 候选 / 10 接受 / 16 拒绝；NR findings 10 条，3 条命中 GT（30%）；选中 hunk 因预算跳过 31 个。
- 成本：topK 228k 非缓存 token、21 次验证请求；总墙钟 3,181s vs off 2,000s（+59%）。
- 分档：11–20 **−15.1pp**；21+ −0.2pp；6–10 +27.1pp（由 2 条样本拉动）。
- 结论：**No-Go**。排序覆盖低于诊断，选中后检出率只有 10.7%，precision 回退 −9.8pp；不跑 34/91。M-06 按 DROPPED 收口。
- 证据：`bench/experiments/exp-multifile-recall-M06-stage1-20261126/README.md`、`m06-stage1-report.{json,md}`。
