# RQ-10（流程）保证每个变更文件的 diff hunk 都被检视（成本可控）

- 来源：2026-12-28 两轮检视差异分析——30% 的单轮覆盖参考意见位于「另一轮完全没有检视的文件」。
- 现状：普通模式只靠阶段五提示词要求逐文件检视，没有回执；覆盖账本只记录不触发；覆盖补漏 `limits.coverage.repair.enabled` 默认关闭，且有上限（每个 PR 8 次请求、每次 12 个代码块）。
- 证据：2026-12-27 v2.1 可运行集 precision 档 138 个 PR 中，2100 个代码块有 1699 个（81%）没有检视信号（no-signal 1432、budget 260、output-truncated 7）；833 个变更文件有 510 个（61%）没有任何意见；125 个 PR 存在未检视代码块，数量中位数 5、最大 82。
- 成本估算：1432 个无信号代码块按每次 12 块需 188 次请求（1.36 次/PR），按每次 6 块需 296 次（2.14 次/PR）；以每次 8K–15K token 估算，每 PR 增加 11K–32K token，占总 token 的 1.5%–4.3%，占未命中缓存输入加输出的 9%–27%（未实测）。
- 历史参考：旧版本、旧 108 子集单轮对比，补漏开相对关为召回 +2.8、精确率 −2.3、Balanced +1.4；补漏请求开思考时 token 约 +72%，关思考约 +15%。
- 验证：（1）只打开覆盖补漏跑一轮，统计无信号代码块的减少量、补检候选的命中情况与实际 token 增量；（2）效果可接受时，在普通模式加入逐文件回执（lite 模式已有），缺少回执的文件在会话内追问；（3）补检产生的候选目前不经过阶段六（未核验直接保留），评估让它们经过阶段六；（4）上限不足以覆盖时，在结果中明确标注未检视。
- 验收：无检视信号的代码块占比、补检候选的命中与精确率、token 与耗时增量三者的对照报告；每个配置至少三轮。
- 2026-12-29 方案归档：新方案（逐文件 `fileCoverage` 覆盖契约 + lite 阈值 30 + 检查点宽限/硬门禁 + 阶段池/文件保底/`modeFull=enforce`）见 `discussion.md` 2026-12-29 段与 `research/20261229-file-coverage-budget-plan.md`；先实施文件覆盖契约，其余模块按依赖顺序跟进。
- 2026-12-29 文件覆盖契约已实现（默认 `limits.exploration.fileCoverage=enforce` 时启用）：清单注入、`fileCoverage` 校验/缺失补问一次、审计、缺失/skipped 文件补漏优先级；全量测试 1802 通过/1 skipped、typecheck/build、replay 6/6。
- 2026-12-29 target10 + 139 拼接实测（`fd43eca` + 方向 2 提示词 `060382d`）：target10 promptfix 25.5/33.0/28.8（106/27/31，18.32M token，工具 962），R6/R6-r2 同配置 25.0/25.5/25.2 与 30.2/30.9/30.5（单轮 B 差 5.3pp），promptfix 将 skipped 从 10/14 降到 0、unknown 从 15/12 降到 8；完整 139 拼接未过滤 31.3/36.0/33.5（855/268/290，token 87.96M，工具 5257），相对 R4 token −17.7%、工具 −17.5%、B −1.6；2100 hunk 中 not-reached 416（19.8%），fileCoverage 138/138 有回执、补漏 620 请求/覆盖 1085（1043 no-issue + 42 采纳）；离线按生产默认过滤 conf≥0.55+generic 40.1/25.1/30.9（低于 OCR 33.0）。已归档 `bench/reviewAgent-bench/results/2026-12-29-aacr-v21-file-coverage-promptfix/`；`fileCoverage` 默认仍 off，待多轮复测与 no-signal/budget 成因拆解。
- 2026-12-30 复核与补漏语义演进：官方 flash 全量 139 三轮 not-reached 370/415/393，拆因为 no-signal 838 + budget 无回执 142 + repair-cap 198；审计口径细分（`tool-cap`/`repair-cap`/`repair-omitted`/`repair-failed`）、补漏上限 12/36,000、严格回执语义（禁止省略 + 缺失追问）已在 target12 验证（静默省略降为 0，剩余转为候选被拒）。网关 target12 三轮 B 均 30.2，全量 139 三轮 B 均 35.3；验证器 `not_introduced`/confidence 临界翻转是主要波动源。
- 2026-12-31 新方案定稿（取代 2026-12-29 fileCoverage 自报 + 检查点/预算重构路线）：
  - 离线分析（`research/20261231-rq10-offline-coverage-analysis.{py,md,json}`）：现有 coverageRepair 已发送 95.6% 未覆盖 hunk（4304/4502），剩余 1178 = repair-cap 198 + no-signal 838 + budget 无回执 142；补漏候选 633 中 566 被拒（89.4%），对应 hunk 仍误标 not-reached；补漏+验证 token 4.55M 占 run 5.4%；GT 在 not-reached 255 条，其中 236 未被覆盖（理论召回上限 +9.8pp）。
  - 新方案（`research/20261231-rq10-coverage-guarantee-plan.md`）：**主检视负责发现，补漏负责兜底证明**，不重新设计机制，而是扩展 coverageRepair：
    1. 默认开启 repair，取消/动态化 maxRequests（消除 repair-cap）；
    2. candidate-rejected 不计入 not-reached（口径修正，已检视未采纳）；
    3. 纯文本规则筛简单 hunk（纯空白/纯注释，不用 AST），其余由模型判断；
    4. 严格回执语义（no-issue 门槛提高，新增 needs-context 回执类型）；
    5. needs-context 升级走独立上下文会话（不复用主检视完整上下文），带工具（get_file/search_code/get_symbol/find_references），预算 3 次调用/每次 ≤2000 字符/最多 2 个外部文件，查完仍不能判断标 unresolved，不勉强。
  - 成本估算：+7–9% run token（相对当前默认 repair 关闭），+3–5%（相对 repair 已开启）；needs-context 升级比例与真实 GT 增益需 target12 多轮实测校准。
  - 旧方案处理：fileCoverage 自报契约废弃（可保留兼容但不参与覆盖统计）；检查点/预算重构不采用；审计字段保留并扩展 candidate-rejected/needs-context/unresolved。
  - 下一步：实施默认开启 + 口径修正 + 严格回执 + needs-context 升级，target12 多轮验证 uncovered 接近 0、成本 +7–9%、P/R/B 不退。
- 2026-12-31 实施与三轮验证（DONE）：
  - 已实现：默认开启 repair、`maxRequests=null` 取消 repair-cap、严格回执语义（禁止省略 + 缺失追问）、新增 needs-context 回执类型（模型可表示 hunk 正文不足以判断，标为 unresolved）、candidate-rejected 不计入 not-reached（口径修正）。
  - 三轮 target12 实测（网关 tencent/deepseek-v4.1-flash，judge deepseek-v4-pro）：
    - 覆盖 hunk：r1 436/448（97.3%）、r2 442/459（96.3%）、r3 440/458（96.1%），均 96.6%；not-reached 15.7/455（3.4%），全部为 repair-failed（请求失败），无 repair-cap。
    - needs-context：r1 27.9%、r2 31.4%、r3 28.8%，均 29.4%；needs-context 的 hunk 标为 unresolved 显式暴露。
    - candidate-rejected：r1 105、r2 86、r3 108，均 99.7（87.4%）；补漏 accepted 均 14.3（12.6%）。
    - judge：r1 P32.4/R34.3/B33.3、r2 P30.4/R30.7/B30.5、r3 P31.8/R32.1/B31.9；均值 P31.5/R32.4/B31.9，findings 131，命中 41.3，覆盖 GT 45.3/140。
    - 成本：token 19.95M vs A 三轮均 20.94M（−4.7%）。
  - 结论：覆盖保障目标达成（96.6% hunk 被覆盖，成本 −4.7%，召回 +4.1pp）；needs-context 的 hunk 标为 unresolved 显式暴露，工具升级后续做；补漏 candidate 被验证器大量拒绝（87.4%）无法有效兜底，转 RQ-11 讨论验证器稳定性。
  - 提交：`476e467 feat(coverage): 扩展覆盖补漏支持 needs-context 与 candidate-rejected`；全量测试 1857 passed/1 skipped、typecheck/build/replay 6/6。
