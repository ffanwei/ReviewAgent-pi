# exp-context-impact 总归档（2026-12-02）

> **2026-12-03 说明**：本文是 2026-12-01–02 的历史归档，正文按当时结论保留；最新全量数据与结论以 [实验数据与结论总览-20261203.md](实验数据与结论总览-20261203.md) 为准。两者冲突时看总览。

> 分支：`exp-context-impact`
> 范围：A′ / P / B / C / c2 / E / diffOnly / reanchor / recall 的对照，iterF91-108（676 GT）
> 口径：同模型 `deepseek-v4.1-flash`、同判官 `deepseek-v4-pro`、3 轮判官（diffOnly 为单次生成）
> 说明：本文是 2026-12-01–02 所有分析的总入口；细节见文末“文档索引”。

## 0. 一句话结论

**我们与 OCR 的差距主要是召回（R 26.3 vs 37.5），不是精度（P 39.8 vs 32.4）。**
文件数只是“广度”代理；真正决定策略的是「广度 × 深度」：6–10 看行/文件，11–20 看是否补回完整阶段，21+ 看分组质量。
当前可落地的最优路由是 **1–10 diffOnly、11–20 深度门控 E、21+ C（实验档）**；样本内 B ≈ 35.5–35.8，成本约 OCR 的 21–31%。

## 1. 实验臂与状态

| 臂 | 定义 | 规模 | 状态 | P | R | B | token/实例 |
|---|---|---|---:|---|---:|---:|---:|---:|
| A | 历史默认（matched-108） | 108 | ✅ | 41.3% | 25.0% | 31.2% | 546k |
| A′ | 六阶段单遍（C-14 对照基准） | 108 | ✅ | 39.8% | 26.3% | 31.7% | 546k |
| P | 字符切 30k + 完整六阶段 | 43 大 MR | ✅ | 36.4% | 25.3% | 29.9% | — |
| B | 单遍 + lite | 11–20 的 21 | ✅ | 40.2% | 20.2% | 26.9% | 723k |
| C | 4 文件/片 + lite | 108 | ✅ | 32.7% | 30.9% | 31.7% | 965k |
| c2 | C + 均衡装箱 + 行数门控 200 + 5 文件起 | 57 | ✅ | 31.9% | 29.6% | 30.7% | 1,168k |
| E | 4 文件/片 + 完整六阶段 | 11–20（21）+ 6–10/21+（22） | ✅ | 见 §3 | | | |
| diffOnly | 只给 diff、不暴露工具（ADR-0125） | 108 | ✅（单次生成） | 44.1% | 26.8% | 33.3% | 97k |
| reanchor-full | Phase 5 重贴完整 diff | 25 | ✅ | 39.0% | 17.8% | 24.5% | — |
| reanchor-index | Phase 5 贴文件 + hunk 头 | 25 | ✅ | 37.3% | 16.8% | 23.2% | — |
| recall | `promptMode=recall` | 108 / 65 | ✅ | 30.1% | 34.0% | 32.0% | — |
| OCR | 参照 | 108 | ✅ | 32.4% | 37.5% | 34.8% | 2,214k |

关键配对差：

| 对比 | ΔP | ΔR | ΔB | 胜/负/平 |
|---|---:|---:|---:|---:|
| B vs A′（lite，不分片） | −16.3 | −2.8 | **−4.2** | 4/12/5 |
| C vs A′（分片 + lite，108） | −4.0 | +3.4 | +0.3 | 44/34/30 |
| E vs C（11–20，同分片） | −0.1 | +4.0 | **+3.4** | 11/6/4 |
| E vs A′（11–20） | −23.6 | +9.3 | −0.9（池化 +2.9） | 8/10/3 |
| E vs C（6–10） | −6.2 | −5.3 | **−4.1** | 6/11/1 |
| E vs C（21+） | −1.4 | −0.5 | −0.7 | 2/1/1 |
| reanchor-full vs A′ | −15.3 | −2.0 | **−3.9** | 9/14/2 |
| reanchor-index vs A′ | −14.3 | −5.1 | **−5.8** | 7/13/5 |

## 2. 按文件区间：效果与成本

| bucket | A′ B | C B | c2 B | E B | diffOnly B | OCR B |
|---|---:|---:|---:|---:|---:|---:|
| 1 | 44.4% | 39.4% | — | — | 37.3% | — |
| 2 | 35.3% | 31.1% | — | — | **49.9%** | 42.3% |
| 3 | 25.4% | 27.4% | — | — | 26.5% | 23.7% |
| 4 | 35.2% | 42.2%（同路径噪声） | — | — | 29.8% | 35.9% |
| 5 | 33.5% | 34.6% | 33.8% | — | **43.3%** | 37.2% |
| 6–10 | 30.5% | 32.7% | 28.7% | 31.7% | **34.4%** | 34.5% |
| 11–20 | 31.1% | 27.4% | 31.7% | **34.0%** | 28.0% | 33.2% |
| 21+ | 23.2% | 33.2% | 28.2% | **34.1%** | 21.4% | **41.3%** |

成本（每实例平均 token / 工具 / 时长）：

| bucket | A′ | C | E | diffOnly | OCR |
|---|---|---|---|---|---|
| 1–4 | 347–445k / 17–23 / 144–193s | 同路径 | — | 56–121k / 0 / 162–370s | 667–1,730k / 31–57 / 173–366s |
| 5 | 505k / 21 / 205s | 709k / 27 / 240s | — | 103k / 0 / 293s | 1,634k / 67 / 311s |
| 6–10 | 613k / 24 / 202s | 1,011k / 47 / 216s | 1,303k / 61 / 284s | 115k / 0 / 261s | 2,809k / 104 / 365s |
| 11–20 | 704k / 28 / 194s | 1,699k / 88 / 313s | 2,369k / 110 / 421s | 118k / 0 / 259s | 3,601k / 163 / 370s |
| 21+ | 1,280k / 43 / 269s | 4,092k / 207 / 659s | **11,622k / 423 / 1,209s** | 209k / 0 / 314s | 10,184k / 379 / 301s |

要点：

- 1–4 已与 OCR 打平，成本约 43%。
- 5/6–10 差 2.6–4.0pp，成本约 36–43%。
- 11–20 的 E 是唯一打平/略超 OCR 的方案（34.0 vs 33.2），成本 66%。
- 21+ 的 E 比 OCR 还贵（11.6M vs 10.2M），且 B 只有 34.1；不采用。
- 6–10 的 E 不如 C（−4.1），且贵 29%；6–10 用 diffOnly。

## 3. 深度规律：形状比规模更重要

### 3.1 全局相关（108 实例，Spearman）

| 特征 | 我们的 B | A′−OCR |
|---|---:|---:|
| 文件数 | −0.15 | −0.09 |
| 总变更行 | −0.08 | −0.12 |
| 总 hunk | −0.08 | −0.05 |
| 行/文件 | +0.06 | −0.07 |
| hunk/文件 | +0.05 | −0.02 |

全局都很弱；单看文件数或单看平均修改量都解释不了差距。

### 3.2 分带规律

| 范围 | 浅（低行/文件） | 深（高行/文件） |
|---|---|---|
| 6–10 | A′ 41.3 / OCR 38.1（我们 **+3.2**） | A′ 16.9 / OCR 25.9（我们 **−9.0**）；diffOnly 33.1 最好 |
| 11–20 | E 28.9 ≈ A′ 28.6（E 无收益） | **E 38.9 vs A′ 33.3（+5.6）** |
| 1–5 | A−OCR +1.5 | A−OCR −3.5（弱） |
| 21+ | n=3/1，不可判 | — |

6–10 内的相关最强：行/文件 vs 我们的 B **−0.51**、总行数 **−0.56**、A′−OCR **−0.50**。
11–20 内 E−A 与行/文件相关 ρ +0.21；深半段配对 +1.2，浅半段 −2.8。

## 4. 路由策略

### 4.1 产品当前

**没有分流**：所有 MR 走 A′（六阶段单遍 + 工具）；`diffOnly` 全局关闭；文件数不触发分片；只有 diff >120k 字符时按字符分片。

### 4.2 一维文件数（实验结论）

| 文件数 | 策略 |
|---|---|
| 1–10 | diffOnly |
| 11–20 | E（4 文件/片 + 完整六阶段） |
| 21+ | C（4 文件/片 + lite，实验档） |

样本内：B 35.5、678k（OCR 的 31%）；21+ 回 A′ 则 B 34.9、574k。

### 4.3 形状路由（建议）

| 条件 | 策略 |
|---|---|
| 1–10 文件 | diffOnly |
| 11–20 且行/文件 > 20 | E |
| 11–20 且行/文件 ≤ 20 | A′ |
| 21+ 文件 | C（实验档）；默认可回 A′ |
| generated / lock / test / docs / rename-only | 过滤或 diffOnly |
| 契约/API/签名/类型/配置/迁移 | 叠加定向 context / rule skill（**未验证，默认关**） |

效果与成本：

| 路由 | P | R | B | token/实例 | vs OCR |
|---|---:|---:|---:|---:|---:|
| 产品当前（全 A′） | 39.8% | 26.3% | 31.7% | 546k | 25% |
| 一维文件数 + 21+ C | 38.5% | 32.9% | 35.5% | 678k | 31% |
| **形状路由 + 21+ C** | 41.3% | 31.6% | **35.8%** | **461k** | 21% |
| 形状路由 + 21+ A′ | 43.0% | 29.8% | 35.2% | 357k | 16% |
| OCR | 32.4% | 37.5% | 34.8% | 2,214k | 100% |

深度门控的主要价值是**同样效果、成本降 32%**；B 的 +0.3pp 在噪声内。

### 4.4 不建议

- 1–5 用 C：C 在这些桶根本不触发分片，差异是生成噪声。
- 6–10 用 E：31.7 < C 32.7，且贵 29%。
- 21+ 用 E：34.1 ≈ C 33.2，但 token 2.8×（11.6M），比 OCR 还贵。
- c2：11–20 只修回 −0.1，6–10 还倒退 −2.5。
- 1 文件单独分类：13 个实例、差距由 2–3 个实例驱动；整体只值 +0.5pp，作为可选护栏，不单独成类。
- “每桶选样本内最优”的 36.2/36.7：交叉验证回落到 ~33.5。

## 5. 工具使用与设计评估

### 5.1 频次（11–20，每实例平均）

| 工具 | A′ | C | E |
|---|---:|---:|---:|
| `get_file` | 14.7 | 49.7 | 62.0 |
| ├ 读变更文件 | 10.2 | 38.6 | 48.3 |
| └ 读 diff 外文件 | 4.5 | 11.1 | 13.7 |
| `search_code` | 10.3 | 35.7 | 38.0 |
| `get_diff` | 0.0 | 2.9 | 4.0 |
| `find_references` | 2.0 | 1.3 | 3.4 |
| `get_symbol` | 1.2 | 0.8 | 2.5 |
| `get_call_chain` | 0.0 | 0.1 | 0.5 |
| **合计** | **28.3** | **90.5** | **110.4** |

- `get_file` + `search_code` 占约 90%。
- E 比 C 多用的主要是结构化工具（find_references / get_symbol / get_call_chain），不是单纯多读文件。
- `get_file` 支持整文件/区间；实际约 75–82% 是区间读，中位 71–80 行；1 文件桶 98.4% 是区间读（围绕多个 hunk 拼出全文）。
- 跨片无共享缓存：C 11.8%、E 14.4% 的 `get_file` 是完全重复读取；同一文件最多被读 5 次。
- 工具预算：C 的 4 文件片上限 32 次，触发 `TOOL_BUDGET_EXHAUSTED` 156 次；E 无 lite 上限，最大片 82 次，0 次耗尽。

### 5.2 设计评估

基础读/搜够用，但不够经济，也不足以覆盖契约/历史类问题：

1. **跨片共享读缓存**：立刻省 12–14% 调用。
2. **复合工具 `get_context(file, line)`**：变更行 + 所在函数 + 1-hop 引用 + 类型定义。
3. **`get_history` / blame**：判断引入/既有，减少 repair no-issue 误判。
4. **批量读 / 分页**：减少往返，缓解 8k 结果上限。
5. **提示层驱动**：契约/API 类变更强制 `find_references` / `get_call_chain`。

## 6. OCR 差距归因

676 GT 中，OCR 覆盖 255、我们 176（any-round）；OCR-only 121 条：

| 原因 | 数量 | 占比 |
|---|---:|---:|
| hunk 未产生候选（读过但没信号 + 未读文件/hunk） | 62 | 51.2% |
| 同 hunk 报了别的问题 | 39 | 32.2% |
| repair 判 no-issue | 20 | 16.5% |
| 文件级拦截 | **0** | 0% |

- 其中 28/39 属于 null/error/contract/resource/concurrency，需要契约/类型/调用方事实。
- 24/121（19.8%）是提示词明确禁止的 style/doc/test，属于产品口径。
- 另有 379 条两边都没覆盖（56.1%），是更大的盲区。
- 输出层 `genericReview` 丢 42 条，但判官读 `reviews_all`，不影响 benchmark，仅影响产品 tips。

## 7. 证伪清单

| 假设 | 证据 | 结论 |
|---|---|---|
| diff 被截断/文件被过滤 | `truncated` 恒 0；121 条所在文件全在账本；`findingScope` 只挡 1 条且 OCR 也没覆盖 | 排除 |
| 模型不同 | OCR 也是 `deepseek-v4.1-flash` | 排除 |
| diff 被推远，需要重锚 | reanchor full −3.9、index −5.8 | 证伪 |
| 分解本身有用 | P（字符切 + 完整阶段）配对 −2.3 | 证伪 |
| 分组本身无用 | E（分片 + 完整阶段）11–20 +3.4 vs C | 修正：lite 才是主因 |
| lite 能省成本 | 单遍 lite −4.2；同分片 lite −3.4 | 证伪（伪节约） |
| 多生成能提 B | C 多 153 条只多 31 GT（边际精度 20.3%） | 不一定；需要选择性召回 |
| 放宽提示词 | recall full108 R +9.0、B +0.8；小 MR 配对 −5.5 | 只在小 MR 有效，不整体采用 |
| OCR 语言清单 | smoke50 R −4.7 | 负结果 |
| 后验证过滤 | pass-only B 24–25；oracle 47 | 只提精度，flash 分离度不足 |

## 8. 生产规模：5000 行 / 200 文件

- 5000 变更行 ≈ **38.5 万字符**（平均 77 字符/行）；60k/片 → 约 **7 片**。
- 200 文件时文件数是绑定约束：4 文件/片 = 50 片（超 `maxShards=24`）；8 文件/片 = 25；**10 文件/片 = 20 片**。
- 建议：按深度动态定每片文件数（≤30 行/文件 → 10；30–100 → 6；>100 → 4），并受 `maxShardChars=60k` 约束。
- 单文件超过 60k 字符（约 780 行）当前会整 hunk 截断；需要补“片内按 hunk 切分”。
- 24 组 × 完整六阶段的粗估成本 **16–24M token**；低风险组需要 lite 或只做覆盖扫描。

## 9. PR 分类（4 类 + 2 叠加）

| # | 类 | 判定 | 方案 |
|---|---|---|---|
| 1 | 单文件高密度 | 1 文件，hunks ≥5 或 ≥50 行/文件 | A′（可选护栏） |
| 2 | 自包含多文件 | 2–10 文件，≤50 行/文件 | diffOnly |
| 3 | 中等多文件 | 11–20 文件 | E；浅半段 A′ |
| 4 | 广而浅大 MR | 21+ 文件，<30 行/文件 | C（实验档），10 文件/组 |
| 叠加 A | 契约/API/config/migration | 导出符号、签名、类型、异常、单位、配置默认值 | 定向 context / rule skill（未验证） |
| 叠加 B | 无逻辑变更 | generated/lock/test/docs/rename-only | 过滤或 diffOnly |

## 10. 验证计划与未决

1. **第二次生成**：diffOnly（2/5/6–10）与 E（11–20）；确认 2 文件 49.9、E 池化 +2.9 不是单次运气。
2. **21+ 扩到 ≥10 个实例**：当前只有 4 个，C/E 的 33–34 不能作为默认依据。
3. **repo hold-out 20%**：避免在同一批 108 上拟合深度阈值（20 行/文件）。
4. **契约类叠加**：50–100 条 context GT 标注，测 trigger precision/recall。
5. **生产缺口**：单文件按 hunk 切分；200 文件的 `maxShards` 与每片文件数；跨片共享缓存。
6. **工具实验**：复合 `get_context`、blame、批量读。

## 11. 文档索引

| 主题 | 文档 |
|---|---|
| 分支任务总表 | [map.md](map.md) |
| 最终路由 | [final-routing-policy.md](final-routing-policy.md) |
| 臂总表 | [c14-arms-status.md](c14-arms-status.md) |
| E 臂 2×2 + 扩桶 | [c14-e-arm-report.md](c14-e-arm-report.md) |
| 按文件区间的效果与成本 | [arm-vs-ocr-by-filecount-20261202.md](arm-vs-ocr-by-filecount-20261202.md) |
| 路由估算与交叉验证 | [routing-estimate-20261202.md](routing-estimate-20261202.md) |
| PR 分类设计 | [pr-classification-design.md](pr-classification-design.md) |
| OCR 差距综合 | [ocr-gap-synthesis-20261202.md](ocr-gap-synthesis-20261202.md) |
| 召回缺口归因（121 条） | [recall-miss-analysis-20261201.md](recall-miss-analysis-20261201.md) |
| OCR 大 MR 机制分析 | [c14-ocr-large-mr-context-analysis.md](c14-ocr-large-mr-context-analysis.md) |
| 文件分流实现状态 | [c14-file-sharding-status.md](c14-file-sharding-status.md) |
| 分片报告 | [c14-chunked-lite-overnight-report.md](c14-chunked-lite-overnight-report.md) |
| 分片策略草案 | [c14-chunked-lite-strategy.md](c14-chunked-lite-strategy.md) |
| reanchorDiff | [c14-reanchor-diff-report.md](c14-reanchor-diff-report.md) |
| 提示词 recall 模式 | [relax-prompt-full108.md](relax-prompt-full108.md) |
| recall-neutral | [recall-neutral-smoke50.md](recall-neutral-smoke50.md) |
| OCR 语言清单 | [recall-ocr-lang-smoke50.md](recall-ocr-lang-smoke50.md) |

## 12. 复算脚本、配置与结果

| 类型 | 路径 |
|---|---|
| 按文件区间对比 | `.scratch/exp-context-impact/compare_by_filecount.py` |
| 2×2（A′/B/C/E） | `.scratch/exp-context-impact/analyze_2x2.py` |
| E 扩桶 | `.scratch/exp-context-impact/analyze_e_extension.py` |
| reanchor | `.scratch/exp-context-impact/analyze_reanchor.py` |
| G 臂 / 分箱模拟 | `.scratch/exp-context-impact/analyze_g.py`、`analyze_depth_packing.py` |
| V4a/V4b | `.scratch/exp-context-impact/analyze_v4.py` |
| 108 总表 | `.scratch/exp-context-impact/analyze_c14_arms.py` |
| 配置 | `~/.PiAgent/benchmark-c14-{base,p,b,c,c2,e,d,reanchor-full,reanchor-index,recall-small}.json` |
| 结果根目录 | `evaluation/results/iterF91-108/reviewpi/` |
| 数据集 | `evaluation/data/iterF91-108-{large43,small65,large25,large11-20,large6-10-21plus,five14}.jsonl` |

## 13. 限制

- diffOnly 为单次生成（`exp-repo-review` 分支），与 3 轮判官的臂不是同一批次。
- 单次生成噪声约 ±3pp；桶间 <3–4pp 的差异不要当结论。
- 21+ 只有 4 个实例；深度阈值（20 行/文件）是样本内拟合。
- 配对与池化方向可能不一致（E vs A′：−0.9 vs +2.9）；产品看池化，逐实例看配对。
- 交叉验证只处理“选臂”偏差，不消除生成噪声。

## 14. G 臂补记（2026-12-02 晚）

- G（片内平均深度 >20 走 full，否则 lite，21 实例）：P 29.1 / R 31.0 / B 30.0；vs E 配对 −2.1、池化 −4.0；token 1.90M（E 的 80%）。
- lite 片 P 25.8 vs full 31.9；201 条 GT 中 120 条（59.7%）在浅文件——“浅 → 跳 Phase 1–4”证伪。
- 离线分箱模拟：84→60 片、混装 44%、平均深度误判 12 片仅覆盖 26 GT、强边切断 71%→58%、200 文件仍 28 片。
- 路由结论不变（1 A′ / 2–10 diffOnly / 11–20 E / 21+ C 实验档）；C-16 转向 H1′（全 full + 分箱 + 每文件预算）与 T1（浅片限工具、不跳阶段）。见 [c14-g-arm-report.md](c14-g-arm-report.md) 与 [group-routing-and-depth-packing-20261202.md](group-routing-and-depth-packing-20261202.md)。

## 15. V4a/V4b 补记（2026-12-02 晚）

- V4a（浅片只读，六阶段不变）：P 30.4 / R 29.2 / B 29.8；配对 −1.3、token −13.5%。但深片同配置掉 43 covered，浅片 +11——整臂被生成噪声吞掉，**不可判读，不采用**。
- V4b（浅片每文件 8 次，六阶段不变）：P 29.9 / R 31.3 / B 30.6；配对 −0.2、token −15%；浅片 token −36%、covered −6，深片同配置 −13。**唯一候选，待同批随机对照 V4c**。
- 池化 B 被少数高 GT 实例的单次生成波动主导（ComfyUI 21→6、unionlabs 12→3、immich 16→9）；V4 类实验应以配对 + 深/浅分片对照为准。
- 下一步 V4c：同一次运行内纯浅片 1:1 随机到「每文件 8 次」与「全工具」，比较两组浅片 covered/hit/P。见 [c14-v4-arm-report.md](c14-v4-arm-report.md)。

## 16. 三段式 r1 补记（2026-12-03）

- 三段式 r1（1–10 diffOnly / 11–20 E / 21+ C）：108 B **31.6** vs 四段式 36.0 vs OCR 34.9。
- 但 1 文件 diffOnly **45.2 vs A′ 44.4（+0.8，token −83%）**；2–10 同配置 −3.5、11–20 同配置 −7.6。E 原生成重判 34.0→34.8（判官 +0.8），确认是生成批次漂移。
- 波动：full agentic（E）> diffOnly > lite（C）；11–20 池化波动最大，小桶 per-instance sd 高主要是 GT 粒度。
- 结论：r1 不可判读，默认路由不改；下一步只做 1 文件 13 实例 A′ vs diffOnly 同批配对。见 [c14-three-stage-r1-report.md](c14-three-stage-r1-report.md)。

## 17. 外部测评集 code-review-bench（2026-12-03）

- 50 PR / 5 仓库 / 173 GT；diff 中位 7.5 文件 / 280 行 / 21k 字符，p90 957 行，最大 106 文件 / 3,293 行 / 252k 字符。
- 四段式估算 86–101M token，首轮 1.5–2.5h；106 文件 PR 需 `maxShards≥32`；判官 Claude/GPT，与本仓 deepseek-v4-pro 不可直接比。
- 可以跑，但需补 base/head、5 个仓库、输出映射。见 [code-review-bench-feasibility-20261203.md](code-review-bench-feasibility-20261203.md)。

## 18. 外部集 2–10 diffOnly 试跑（2026-12-03）

- 30 PR / 81 GT：30/30 成功、127 findings、3.15M token、约 25 分钟。
- 映射：file+line 127/127 在变更 hunk（100%）。
- judge `deepseek-v4-pro` 1 轮：All P 41.7/R 55.6/B 47.7；Core 40.9/58.7/48.2；Strict 36.2/59.4/45.0。
- 外部 GT 稀少/高信号，不能直接比内部 2–10（36.7）或 leaderboard；需统一判官/轮次。
- 见 [code-review-bench-diffonly30-report.md](code-review-bench-diffonly30-report.md)。
