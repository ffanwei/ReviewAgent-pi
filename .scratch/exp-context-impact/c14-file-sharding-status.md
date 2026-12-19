# C-14 文件分流：工作状态总表

> 日期：2026-12-02
> 结论口径：全量 108 实例（43 大 MR + 65 小 MR，676 GT），A′/C 同构建、同判官，3 轮判官
> 详细结果：[c14-chunked-lite-overnight-report.md](c14-chunked-lite-overnight-report.md)

## 1. 一句话状态

**策略实测为负结果，不采用；实现（配置门控、默认关闭）与测试已完成并保留；文档与跟踪已回填。**

## 2. 实现状态

| 能力 | 状态 | 落点 |
|---|---|---|
| 文件数触发（`minFilesToSplit=6`、`maxFilesPerShard=4`） | ✅ 已实现 | `run/review-run.ts` |
| 整文件块装箱、绝不切 hunk、同路径钉同片 | ✅ 已实现 | `run/shard-planner.ts` |
| 单片字符上限 + 超限整 hunk 截取留痕 | ✅ 既有 | `shard-planner.ts` |
| 片数预检（超 `maxShards` 报错） | ✅ 既有 | `shard-planner.ts` |
| lite 阶段集（只跑 5+6，1–4 记 skipped） | ✅ 已实现 | `loop/agent-review-loop.ts` |
| 片内工具预算 `min(40, 8×文件数)` | ✅ 已实现 | `run/pass-runner.ts` |
| Phase 5「每文件过一遍 / 每 hunk 给理由」 | ✅ 已实现 | `run/review-pass.ts` |
| 覆盖账本合并 / findings 去重 / 全局补漏 | ✅ 既有复用 | `run/*` |
| 变更行数门控 `minChangedLines`（c2 设 200） | ✅ 已实现 | `shared/config-limits.ts`、`run/review-run.ts` |
| 均衡装箱（5→3+2、10→4+3+3，非固定 4） | ✅ 已实现 | `run/shard-planner.ts` |
| 50+ 文件小 diff 不按 4 切 | ⚠️ 部分：行数门控会挡住小 diff，但大 diff 的 50+ 仍按 4 切 | — |
| diff 上下文 ±10/±20 行扩展 | ❌ 未实现 | — |
| 同目录/相邻装箱排序 | ❌ 未实现 | — |
| 片内 coverage repair | ❌ 未实现（只有全局） | — |
| 分片审计的 `phaseProfile` / `phaseLog` | ❌ 未落盘（聚合 audit `phaseLog` 为空） | 待补 |
| 片间总 token 护栏 | ❌ 未实现 | — |
| 按桶片大小（30–50 用 8–10） | ❌ 未实现（只有一个全局值） | — |

代码状态：**工作区未提交**，默认配置未变（`phaseProfile=full`、`maxFilesPerShard=null`）；单测 1492 passed / 1 skipped。

## 3. 实验状态

| 实验 | 规模 | 结果 | 状态 |
|---|---|---|---|
| 离线切片模拟 | 43 实例 | 4 文件/片时 GT 锚点 97–100% 仍在片内 hunk | ✅ 完成 |
| P：char 分片 30k + 完整六阶段 | 43 | B 29.9 vs A′ 29.8，配对 −2.3（15/19/9） | ✅ 证伪“分片本身有用” |
| C：4 文件/片 + lite，筛选集 | 12（高 GT） | 配对 ΔB +11.1（10/2） | ⚠️ 后判定为选样偏差 |
| C：4 文件/片 + lite | 43 | 29.4/31.0/30.1 vs A′ 41.1/23.4/29.8；配对 −10.6/+8.2/+1.1（21/14/8） | ✅ 完成 |
| C：全量 | 108 | 32.7/30.9/**31.7** vs A′ 39.8/26.3/**31.7** vs OCR 32.6/37.6/34.9；配对 −4.0/+3.4/+0.3（44/34/30） | ✅ 完成 |
| 小 MR 特异性 | 65 | C **0 次分片**；1–4 桶 B 与 A′ 完全一致 | ✅ 完成 |
| 覆盖机制 | 108 | not-reached 965→426（−56%），budget 635→103 | ✅ 达成 |
| 选择性开启（离线重算） | 108 | 6–10 +0.5pp；21+ +0.7pp；两者 +1.2pp（噪声内） | ✅ 完成 |
| 后验证伪器（flash，±40） | 971 条 finding | 只留 pass：B 24.0（C）/20.2（A′）；oracle 47.0 | ✅ 完成 |
| 后验证伪器扩窗（±150） | 562 条（C） | 只留 pass：B 25.5；分离度无改善 | ✅ 完成 |
| pro 证伪对照 | 562 条（C） | 跑到 200/562 主动停止（生成环境无 pro） | ⛔ 已停 |

## 4. 关键数字

- **108 整体**：C 与 A′ 的 B 完全相同（31.7%）；召回 +3.4pp 被精度 −4.0pp 抵消；仍落后 OCR 3.2pp。
- **逐桶 B（A′→C）**：1–4 34.2→34.2；5 33.5→34.6；6–10 30.5→32.7；**11–20 31.1→27.4**；21+ 23.2→33.2。
- **11–20 是死穴**：配对 ΔP −23.6pp，7 胜 10 负；多生成 99 条只多命中 9 条（9%）。
- **成本**：C 是 A′ 的 1.77× token、2.0× 工具调用；是 OCR 的 0.44× token、0.51× 工具调用。
- **边际精度**：C 比 A′ 多出的 finding 命中率 13.7%（OCR 比我们多出的约 21.8%）。

## 5. 未完成 / 待决

1. **E 臂（4 文件 + 完整六阶段）未跑**：唯一能隔离“lite 还是片大小导致精度下降”的实验；成本约 3 小时，先验不高，未启动。
2. **21+ 仅 4 实例**：+9.4pp 方向最好但样本太小，需扩到 10+。
3. **6–10 的 +5.6pp** 在单次生成噪声（±3pp）附近，需第二次生成复核。
4. **策略矩阵的其余分档未实现**：变更行数门控、小 diff 不切、上下文扩展、目录装箱、片内补漏。
5. **判别器路线**：flash 下三档证伪与扩窗均失败，pro 对照已停；若要继续，只能在 flash 上改证伪协议（要分数 + 证据行）。

## 6. 产物索引

| 类型 | 路径 |
|---|---|
| 报告 | `c14-chunked-lite-overnight-report.md`（§4.4 43 集、§4.5 108 集） |
| 策略 | `c14-chunked-lite-strategy.md` |
| 归因 | `c14-ocr-large-mr-context-analysis.md`、`ocr-gap-by-filecount.md` |
| 复算 | `analyze_c14_arms.py`（`large12/large43/all108`）、`analyze_chunk_simulation.py` |
| 证伪实验 | `build_verifier_manifest.py`、`verify-existing-findings.mjs`、`analyze_verifier.py` |
| 结果目录 | `evaluation/results/iterF91-108/reviewpi/20261202-c14-{a,c}-{large43,small65}` |
| 配置 | `~/.PiAgent/benchmark-c14-{base,p,c}.json`（digest：base / p `bee41829b08f` / c `59c9a0833a50`） |
| 日志 | `.scratch/exp-context-impact/logs/` |
