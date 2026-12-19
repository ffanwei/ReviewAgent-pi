# C-16 · 组级多档路由、深浅分箱与相关性约束

- **状态**：DOING（V0/V1 完成；V0 FAIL；V4a 不可判读、V4b 候选，待确认实验）
- **优先级**：P0（C-14 的后续主线）
- **来源**：C-14 的 E/G 结果 + 2026-12-02 设计讨论
- **设计归档**：[group-routing-and-depth-packing-20261202.md](../../group-routing-and-depth-packing-20261202.md)
- **G 结果**：[c14-g-arm-report.md](../../c14-g-arm-report.md)
- **V4 结果**：[c14-v4-arm-report.md](../../c14-v4-arm-report.md)
- **讨论归档**：[discussion.md](discussion.md)

## 目标

把「按 MR 文件数选一个档」升级为「按组选执行档案」：

1. 组内深浅同质化：浅组多放（8–10 文件）、深组少放（3–4 文件），让 full/lite 判断不再依赖平均值。
2. 工具策略跟组走：L0 无工具、L3 受限工具、L2 全工具、契约组定向工具。
3. 相关性只做强边约束：直接 import/引用、接口↔实现、schema↔consumer 不拆；同目录只做偏好。
4. 200 文件场景片数可控（≤24）或明确提高 `maxShards` 的依据。

## 范围

- 只做 MR 检视的分片/路由；不重开 repo 模式，不做语义分组全量重跑。
- 先 11–20 的 21 个实例做筛选；6–10 / 21+ / 200 文件外推只做离线模拟或扩样。
- 改动保留为配置门控（`limits.split.*`），默认关闭；不自动 commit。

## 验收（逐项，DONE 必须有证据）

| ID | 实验 | 通过标准 | 状态 |
|---|---|---|---|
| V0 | G 臂评测（11–20，3 轮判官） | G B ≥ E−1.5pp 且 token ≤ E 的 70% | **FAIL**：B 30.0 vs E 34.0（配对 −2.1），token 80%；lite 片 P 25.8 vs full 31.9 |
| V1 | 离线分箱模拟 | 混装片数、平均深度误判片数、强边切断率、片数；强边切断率 <10% 则 H1 够用 | **DONE（11–20）**：84→60 片；混装 37（44%）；误判 12 片覆盖 26/201 GT；强边切断 71%→58%；200 文件 28 片 |
| V2 | H1′ 全 full + 深浅分箱（浅 10/深 4，每文件 8 次工具） | B ≥ E−1.0pp；token ≤ E−5%；片数 ≤84；无新增 not-reached | TODO（取代原 H1 的 cut-phase） |
| V3 | H2′ 全 full + 强边约束 | B ≥ H1′−0.5pp；跨片重复读下降 ≥20%；200 文件片数 ≤24 | TODO（V4 之后） |
| V4a | 浅片只读工具面（六阶段不变） | B ≥ E−1.0pp；token ≤ E−10%；浅片 covered 不降 >5 | **FAIL / 不可判读**：配对 B −1.3，token −13.5%；但深片同配置掉 43 covered，浅片 +11，处理效应被噪声吞掉 |
| V4b | 浅片每文件 8 次预算（六阶段不变） | B ≥ E−1.0pp；token ≤ E−10%；浅片 covered 不降 >5 | **候选**：配对 B −0.2、token −15%；浅片 token −36%、covered −6（深片同配置 −13）；单次生成不足以定论 |
| V4c | 同一次运行内浅片随机 1:1（预算 vs 全工具） | 预算组 covered ≥ 全工具组 −3 GT；预算组浅片 token ≤ −30% | TODO（**下一步**） |
| V8 | 三段式 r1：1–10 diffOnly / 11–20 E / 21+ C | 1 文件 diffOnly 不掉分；总 B 可解释 | **不可判读**：1 文件 +0.8、token −83%；但 2–10 同配置 −3.5、11–20 同配置 −7.6；E 重判 34.8，判官只差 +0.8，属生成批次漂移。见 [c14-three-stage-r1-report.md](../../c14-three-stage-r1-report.md) |
| V5 | 契约触发器 precision/recall | precision ≥30%、recall ≥60% 才允许 L0/L3 升级 | TODO |
| V6 | L0 二次生成（2–10 diffOnly） | B 与首次差 ≤2pp | TODO |
| V7 | 合并三档 + repo hold-out | 样本外 B ≥ A′+2pp，token ≤ OCR 40% | TODO |

## 已确认结论

- G 证明「深度 → 跳 Phase 1–4」不成立：浅文件承载 59.7% 的 GT，lite 让浅片 P 从 31.9% 掉到 25.8%；省 20% token 换 4pp 池化 B，不划算。
- G 仍优于 C（B +1.4、token +12%），但不应作为 11–20 主方案；E（全 full）仍是该桶最优。
- 深浅分箱本身可把片数 84→60，但 200 文件仍需 28 片；分箱今后只服务容量/工具边界，不服务阶段跳过。
- 相关性（强边）值得做，但归入工具/跨片证据；不用于决定阶段。
- **V4a 不采用**：浅片只读的 +11 covered 被深片同配置的 −43 covered 吞掉，整臂不可判读。
- **V4b 是唯一候选**：配对 B −0.2、token −15%、浅片 token −36%；深片同配置 −13 covered，浅片仅 −6，说明预算至少没有明显伤害，但需同批随机对照确认。
- 池化 B 对少数高 GT 实例的单次生成波动极敏感；V4 类实验以配对 + 深/浅分片对照为准。
- **三段式 r1 不可判读**：1 文件 diffOnly 45.2 vs A′ 44.4（+0.8），但 2–10 / 11–20 同配置分别漂 −3.5 / −7.6；判官重评只差 +0.8。下一步只做 1 文件 13 实例的 A′ vs diffOnly 同批配对（各 3 次，交错）。

## 依赖与停止条件

- V0 已触发停止条件（G < E−1.5pp）：**不做**「按深度切 full/lite」的 H1/H2；改为全 full 的 H1′（V2）+ T1（V4）。
- V1 已完成；V4a/V4b 已完成。**V4c（同批随机对照）优先于 V2/V3**，因为单次生成的跨臂噪声已证明会吞掉 1–4pp 的效应。
- V2 若 B < E−1.0pp 或 token 不降：放弃深度分箱，保留现行 4 文件/片 + E 全 full。
- V4c 若预算组 covered 掉 >3 GT 或浅片 token 省不到 30%：放弃预算限制，回到 E 全 full。
- V5 未通过前，不许把 L0/L3 自动升级到 L1/L2。

## 产物

- 设计：`group-routing-and-depth-packing-20261202.md`
- G 结果：`c14-g-arm-report.md`
- V4 结果：`c14-v4-arm-report.md`
- 复算：`analyze_g.py`、`analyze_depth_packing.py`、`analyze_v4.py`
- 结果目录：`evaluation/results/iterF91-108/reviewpi/20261202-c14-{g,v4a,v4b}-large11-20`
- 配置：`~/.PiAgent/benchmark-c14-{g,v4a,v4b}.json`
