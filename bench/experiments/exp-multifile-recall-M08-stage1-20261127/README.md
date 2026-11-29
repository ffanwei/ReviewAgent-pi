# exp-multifile-recall-M08-stage1-20261127

> 目的：补 M-07（Phase 5 同会话 + 工具，candidate-only）与 `coverage.repair`（结束后 one-shot，candidate + no-issue）之间的空格——Phase 5 同会话 + 工具 + candidate/no-issue，检验 no-issue 是否能变得可靠。
> 结论：**No-Go**。B 32.5 vs off 28.2（+4.3pp），但 no-issue 接受 142/158（89.9%），含 GT 的 no-issue hunk 13.4%、埋 GT 36.2%，两条安全门失败。M-08 按 DROPPED 收口，不跑 34/91。

## 方案

- `limits.coverage.notReachedRecheck.allowNoIssue=true`，其余复用 M-07：
  - `topFraction=0.5`、`maxHunks=40`；
  - Phase 5 主候选解析后、Phase 6 前；
  - 同会话追加一次消息，允许 `review_get_file` / `review_get_symbol` / `review_search_code`；
  - 每个目标 hunk 输出 candidate，或带 evidence 的 no-issue；
  - 只接受 evidence 非空且命中目标 hunk 的 no-issue；
  - 接受的 no-issue 写回覆盖账本。

## 运行身份

| 项 | 值 |
|---|---|
| run-id | `exp-multifile-recall-M08-stage1-20261127` |
| commit | 工作区（未提交） |
| 数据集 | `iterF91-multifile10-smoke`（10 条 / 111 GT） |
| 配置 | `C:/Users/Li/.PiAgent/benchmark-aacr-v2-m08-inline-noissue.jsonc` |
| 实例并发 | 5 |
| judge | `deepseek-v4-pro`，单轮 |
| 结果目录 | `D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile10-smoke/reviewpi/exp-multifile-recall-M08-stage1-20261127` |

## 质量（单轮）

| 运行 | P | R | B | 覆盖 GT | 生成 | 命中 |
|---|---:|---:|---:|---:|---:|---:|
| **M-08** | 49.0% | 24.3% | **32.5%** | 27/111 | 49 | 24 |
| off（M-01 同 10 条） | 48.7% | 19.8% | **28.2%** | 22/111 | 39 | 19 |

- ΔB **+4.3pp**，ΔR +4.5pp，ΔP +0.3pp。
- B 的提升不能归因于 no-issue：no-issue 不新增 finding；质量变化来自 7 条新增候选和主检视波动。

## 复核机制

| 指标 | 值 |
|---|---:|
| 复核轮次 | 10 |
| 目标 hunk | 158 |
| 目标含 GT | 28 |
| 目标 precision | 17.7% |
| 复核前 not-reached GT | 69 |
| 目标内 GT | 38 |
| 目标 GT 覆盖 | **55.1%** |
| 目标 GT 最终命中 | 6 |
| 目标 GT 检出率 | **15.8%** |
| 复核原始候选 | 7 |
| no-issue 接受 | **142（89.9% 目标）** |
| no-issue 拒绝 | 0 |
| no-issue 目标 hunk | 142 |
| 含 GT 的 no-issue hunk | **19 / 142 = 13.4%** |
| no-issue 内 GT | 26 |
| no-issue 最终埋掉的 GT | **25 / 69 = 36.2%** |

## 预注册门禁

| 门禁 | 实测 | 结果 |
|---|---|---|
| 目标 GT 覆盖 ≥45% | 55.1% | PASS |
| no-issue 埋 GT / 复核前 not-reached GT ≤10% | 36.2% | **FAIL** |
| 含 GT 的 no-issue hunk 占比 ≤10% | 13.4% | **FAIL** |
| ΔP ≥ −2pp | +0.3pp | PASS |
| ΔB ≥ 0 | +4.3pp | PASS |
| 非缓存 token ≤ +35% | +14.4% | PASS |
| 墙钟 ≤ +60% | +53.1% | PASS |
| no-issue 回执 ≥1 且 ≥10% 目标 | 142 / 158 | PASS |

## 成本

| 指标 | M-08 | off | 变化 |
|---|---:|---:|---:|
| findings | 49 | 39 | +10 |
| ±2 行重复 | 1 | 0 | +1 |
| 工具调用 | 400 | 314 | +86 |
| 非缓存 token | 694,072 | 606,642 | +87,430（+14.4%） |
| 总 token | 12.64M | 8.27M | +4.37M（+52.8%） |
| 耗时求和 | 3,061s | 2,000s | +1,061s（+53.1%） |

## 分档

| 档位 | 样本 | M-08 P/R/B | off P/R/B | ΔB |
|---|---:|---|---|---:|
| 21+ | 4 | 45.8 / 22.6 / 29.3% | 47.4 / 17.0 / 25.0% | +5.3pp |
| 11–20 | 3 | 46.7 / 18.6 / 26.6% | 50.0 / 23.3 / 31.7% | **−5.1pp** |
| 6–10 | 3 | 60.0 / 46.7 / 52.5% | 50.0 / 20.0 / 28.6% | +23.9pp |

## 判读

1. **no-issue 安全门严重失败**：89.9% 的目标 hunk 被判 no-issue，其中 19 个 hunk 含 GT，最终埋掉 25 条 GT（36.2%）。
2. **结构合格 ≠ 判断正确**：142 条 no-issue 全部有 evidence、命中目标、0 拒绝；evidence 门槛只校验形式，不校验语义。
3. **同会话 + 工具没有解决问题**：模型可以看到 hunk 外上下文，仍然把大量含 GT 的 hunk 判成安全；与 M-04 的 no-issue 埋 GT 同类。
4. **B +4.3pp 不可归因于 no-issue**：no-issue 不新增 finding；7 条新增候选命中 6 条目标 GT，加上主检视波动。
5. **结论：No-Go / DROPPED**，不跑 34/91；no-issue / 覆盖回执路线收口。

## judge 环境备注

前两次 judge 结果无效：

- 系统 `python` 缺 `python-dotenv` → Mock 模式，全部 `[mock] matched=[]`；
- 系统 `python` 缺 `openai` → 每次裁判调用报 `No module named 'openai'`，错误被当作不匹配，0/0。

最终使用 `D:/Project/bench/aacr-bench/evaluation/.venv/Scripts/python.exe`（`openai 2.41.0` + `python-dotenv`）得到有效结果。

## 证据

- `analyze_m08_stage1.mjs` → `m08-stage1-report.{json,md}`
- `run.log`（review + 两次无效 judge + 有效 judge）
- 逐样本产物在仓外结果目录。
