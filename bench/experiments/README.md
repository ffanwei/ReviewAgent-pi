# 本地实验归档

每个实验 run 一个目录，归档 **top-level 结果 JSON、metrics、精简审计摘要、运行日志与 manifest**；
完整 `.reviewpi`（requests / transcripts / 逐 hunk 审计）体积很大，仍保留在外部 evaluation 结果目录，不复制进本仓。

归档脚本：`python bench/experiments/archive_run.py ...`（见脚本头注释）。
纪律：审计 config 快照中的 key / secret / token 字段一律写为 `[redacted]`；不复制用户配置文件。
命名（2026-11-24 起）：run-id 与归档目录用 `{branch}-{taskId}[-{stage}]-{YYYYMMDD}`，例如 `exp-multifile-recall-M05-stage2-20261124`；历史目录不追溯改名。

## 2026-11-21 · F-01b iterB10 A/B

| 目录 | 说明 | P / R / B | 备注 |
|---|---|---|---|
| `2026-11-21-f01/f01b-off-c10` | arm A，补漏关 | 0.500 / 0.316 / 0.387 | 对照 |
| `2026-11-21-f01/f01b-on-v1` | v1 首轮 | — | candidate 回执缺 `hunk` 解析 bug，指标不用于归因 |
| `2026-11-21-f01/f01b-on-v1-fixed` | v1 修复后 | 0.449 / 0.358 / 0.398 | 补漏候选 15 / 命中 4 |
| `2026-11-21-f01/f01b-v2` | no-issue evidence + 候选优先 + 代码优先 | 0.439 / 0.432 / 0.435 | 候选 27 / 命中 7 |
| `2026-11-21-f01/f01b-v3` | 独立验证门 | 0.522 / 0.400 / **0.453** | 验证器 26 请求，拒 17，fail-open 4 |

## 2026-11-21 · F-02 准入与分片

| 目录 | 说明 | 结果 | 备注 |
|---|---|---|---|
| `2026-11-21-f02/baseline-f91-v3` | 91 条 iterF91，最佳配置（F-01b v3 + 验证门），10 并发；**不含 F-02** | **P 0.381 / R 0.245 / B 0.298** | 91/91 ok；320 生成 / 144 覆盖 GT；token 53,104,139；judge 261 请求 |
| `2026-11-21-f02/f02-small-check` | F-02 单样本准入检查（cline，merge-base diff 17,227 字符） | `ok`，4 findings | `maxDiffChars=8000` / `maxShardChars=10000`；F-02 前会 `diff-too-large` 跳过，F-02 后 `shards[]` 1 片、截取 1 hunk 留痕 |

> 桥接口径（2026-11-22）：外部 `aacr_reviewpi_bridge.py` 使用 `merge-base`（PR 范围）而不是 `base..head`；仓内 `bench/aacr-bench-v2/scripts/` 副本已同步。上表基准与单样本检查均按 merge-base 口径。

## 2026-11-22 · F-03 分片并行（串行 vs `concurrency=3`）

| 目录 | 说明 | 结果 | 备注 |
|---|---|---|---|
| `2026-11-22-f03/serial` | 3 条多片样本，串行（`concurrency=1`），网关 `deepseek-v4.1-flash` | 22 片 / **5298.9s** / 23.41M token | 不跑 judge；429=0 |
| `2026-11-22-f03/parallel` | 同 3 条、同配置，`concurrency=3` | 22 片 / **2111.8s** / 32.86M token | **2.51× 墙钟**；429=0 |
| `2026-11-22-f03/comparison.md` | 对比报告、token 偏高的解释与后续 replay 计划 | — | `comparison.json` / `compare_runs.py` 同目录 |

> F-03 的 live 对比证明墙钟与 429；findings/token 等价需 replay 同一 trace 证明，不能由 live 采样差异推出。

## 2026-11-22 · F-04 证据接地历史回放

| 目录 | 说明 | 结果 |
|---|---|---|
| `2026-11-22-f04/v3.json` | v3 iterF91 320 findings 的接地分布 | grounded 217 / unverified 103 / unverifiable 0 |
| `2026-11-22-f04/old-arm2.json` | 旧 0.6.1 arm2 1489 findings | grounded 1022 / unverified 463 / unverifiable 4 |
| `2026-11-22-f04/eval_grounding.mjs` | 零模型回放脚本（编译后的 grounding 模块） | 只读审计 + git show head 文件 |
| `2026-11-22-f04/README.md` | 方法与误杀风险说明 | drop 会排除约 32%，默认 off |

## 2026-11-23 · M-01 当前默认 91 条基线

| 目录 | 说明 | 结果 | 备注 |
|---|---|---|---|
| `2026-11-23-m01/` | 当前默认（F-02 后代码，split 开），实例并发 5，judge 单轮 | P 0.396 / R 0.223 / **B 0.285** | 91/91 ok；**91 条全部无分片**（送审 diff 最大 80,730 字）；ΔB vs v3 −1.3pp（95% CI −5.1 ~ +2.5）；逐样本产物在外部 evaluation 结果目录 |

## 2026-11-24 · M-05 Stage 0 多文件子集

| 目录 | 说明 | 结果 | 备注 |
|---|---|---|---|
| `exp-multifile-recall-M05-stage0-20261124/` | 冻结 6+ 文件子集：6–10 13 + 11–20 17 + 21+ 4 | 34 条 / 333 GT；P 0.435 / R 0.207 / **B 0.281** | 子集 `bench/aacr-bench-v2/configs/iterF91-multifile34.jsonl`；只按预处理文件数选，不看 GT 类别 |

## 2026-11-24 · M-02 Stage 0 文件分组计划

| 目录 | 说明 | 结果 | 备注 |
|---|---|---|---|
| `exp-multifile-recall-M02-20261124/` | 零模型分组计划：directory-files5 等变体对比 | 91 条 91 片 → 推荐 **194 组**；34 条子集 → **137 组** | 模块 `packages/review-pi/src/run/group-planner.ts`；13 单测；未接入运行时；输入开销约 1.08x |

## 2026-11-24 · M-03/M-04 Stage 1 smoke

| 目录 | 说明 | 结果 | 备注 |
|---|---|---|---|
| `exp-multifile-recall-M03-stage1-20261124/` | 10 条多文件 smoke：分组 + per-group repair | P 0.277 / R 0.369 / **B 0.316**（旧 0.487 / 0.198 / 0.282） | 58 组；回执覆盖 82.7%；repair 仅 1 条 GT 命中、0.684M token；单轮 judge |

## 2026-11-24 · M-03 Stage 2 34 条与候选去重

| 目录 | 说明 | 结果 | 备注 |
|---|---|---|---|
| `exp-multifile-recall-M03-stage2-20261124/` | 34 条固定子集：group-only vs off；再做零模型 precision 扫描与过滤后重评 | group-only P 0.266 / R 0.306 / **B 0.285**（off 0.461 / 0.215 / 0.293，ΔB −0.9pp，CI −6.0~+4.4）；**±2 行去重后 B 0.336（+4.3pp）**，R 0.312 | on 2 轮 judge、过滤 arm 1 轮、off 3 轮；重复候选：on 70 同行 / 91 ±2 行，off 0 / 1；11–20 回退主因：81% hunk 在 5 文件组、candidate 11.3%；四组 run 已归档 `runs/` |

## 2026-11-25 · M-03 Stage 3 maxFilesPerGroup=4

| 目录 | 说明 | 结果 | 备注 |
|---|---|---|---|
| `exp-multifile-recall-M03-stage3-files4-20261124/` | 只把组上限 5→4，34 条 group-only；judge 分 9 块后合并 round1 | files4 P 0.235 / R 0.297 / **B 0.262**（files5 0.285，ΔB −2.2pp，CI −5.6~+1.2）；11–20 B 0.229，仍比 off 低 6.7pp | cap4 生效（160 组、5 文件组 0），但组数 +18%、token +17%、recall 反降；**cap4 不修复问题，不进默认** |

## 2026-11-25 · M-03 Stage 4 语义分组 + 组内逐文件枚举

| 目录 | 说明 | 结果 | 备注 |
|---|---|---|---|
| `exp-multifile-recall-M03-stage4-semantic-perfile-20261125/` | 34 条固定子集：`keyMode=semantic`（只发文件元信息）+ `perFileEnumeration`（Phase 5 逐文件清单）；repair off；2 轮分块 judge | P 0.296 / R 0.320 / **B 0.307**（off 0.293，+1.4pp，CI −4.1~+7.5；files5 0.285，+2.3pp）；6–10 +10.3pp、**11–20 −4.0pp**、21+ +1.6pp | 168 组；5 文件组 55.2%→13.7%；candidate 17.3%；findings 306、重复 41、非缓存 token 8.00M；**未过门禁，不进默认**；`typescript-go` 需 maxGroups=24 才能跑（19 组） |

## 2026-11-25 · M-04 Stage 1 逐 hunk 回执

| 目录 | 说明 | 结果 | 备注 |
|---|---|---|---|
| `exp-multifile-recall-M04-stage1-20261125/` | 10 条 smoke：semantic + perFileEnumeration + `coverage.hunkEnumeration`，每个 hunk 给 candidate/no-issue | P 0.327 / R 0.333 / **B 0.330**（Stage 4 0.328；off 0.282） | 回执覆盖 81.5%；no-issue hunk 内 27 GT 只覆盖 1 条，**26 条 GT 被埋**；no-issue 写回路线否决，不上 34/91 |

## 2026-11-26 · M-04 Stage 2 同 hunk 多根因 prompt

| 目录 | 说明 | 结果 | 备注 |
|---|---|---|---|
| `exp-multifile-recall-M04-stage2-20261126/` | 10 条 smoke：当前默认 + `coverage.multiRootCauseEnumeration`，Phase 5 要求同 hunk 独立根因分别成条 | P 0.478 / R 0.207 / **B 0.289**（off 0.282，+0.7pp） | 同 hunk ≥2 finding 3→9，含 GT 的 candidate hunk 20→24；但 candidate GT 覆盖 61.8%→51.2%，+7 findings 只 +1 GT；**No-Go，不跑 34/91** |

## 2026-11-26 · M-04 Stage 3 候选 hunk 定向枚举

| 目录 | 说明 | 结果 | 备注 |
|---|---|---|---|
| `exp-multifile-recall-M04-stage3-20261126/` | 10 条 smoke：当前默认 + `coverage.candidateHunkEnumeration`，只对已有候选所在 hunk 追问未覆盖的独立根因 | P 0.411 / R 0.225 / **B 0.291**（off 0.282，+0.9pp） | 同 hunk ≥2 finding 3→8，candidate hunk 含 GT 20→24；但 +17 findings 只 +3 GT，P −7.6pp，±2 重复 0→6，11–20 −6.3pp；**No-Go，M-04 DROPPED** |

## 2026-11-26 · M-06 Stage 0 not-reached 可分离性

| 目录 | 说明 | 结果 | 备注 |
|---|---|---|---|
| `exp-multifile-recall-M06-stage0-20261126/` | 零模型：Stage 4 34 条 + M-01 91 条，not-reached hunk 的 hunk/文件/diff/关键词特征 | M-01 91 条按实例 top30 LOO GT recall **61.0%**、precision 27.6%、AUC 0.744；`logChanged` 单特征 57.4% | 11–20 55.5%、21+ 58.3%、6–10 76.7%；Stage 4 34 条全局 56.0%；**通过**，可做 Stage 1 top-K 二遍 |
