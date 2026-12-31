# RQ-10 讨论

## 2026-12-28 · 初始立项（来自两轮检视差异分析与离线参数分析）

- 来源：2026-12-28 两轮检视差异分析——30% 的单轮覆盖参考意见位于「另一轮完全没有检视的文件」。
- 现状：普通模式只靠阶段五提示词要求逐文件检视，没有回执；覆盖账本只记录不触发；覆盖补漏 `limits.coverage.repair.enabled` 默认关闭，且有上限（每个 PR 8 次请求、每次 12 个代码块）。
- 证据：2026-12-27 v2.1 可运行集 precision 档 138 个 PR 中，2100 个代码块有 1699 个（81%）没有检视信号（no-signal 1432、budget 260、output-truncated 7）；833 个变更文件有 510 个（61%）没有任何意见；125 个 PR 存在未检视代码块，数量中位数 5、最大 82。
- 成本估算：1432 个无信号代码块按每次 12 块需 188 次请求（1.36 次/PR），按每次 6 块需 296 次（2.14 次/PR）；以每次 8K–15K token 估算，每 PR 增加 11K–32K token，占总 token 的 1.5%–4.3%，占未命中缓存输入加输出的 9%–27%（未实测）。
- 历史参考：旧版本、旧 108 子集单轮对比，补漏开相对关为召回 +2.8、精确率 −2.3、Balanced +1.4；补漏请求开思考时 token 约 +72%，关思考约 +15%。
- 验证：（1）只打开覆盖补漏跑一轮，统计无信号代码块的减少量、补检候选的命中情况与实际 token 增量；（2）效果可接受时，在普通模式加入逐文件回执（lite 模式已有），缺少回执的文件在会话内追问；（3）补检产生的候选目前不经过阶段六（未核验直接保留），评估让它们经过阶段六；（4）上限不足以覆盖时，在结果中明确标注未检视。
- 验收：无检视信号的代码块占比、补检候选的命中与精确率、token 与耗时增量三者的对照报告；每个配置至少三轮。

- 待办：见 ticket.md。

## 2026-12-28 · 第一步：打开覆盖补漏跑一轮 precision 档（进行中）

- 用户决策：打开覆盖补漏（`limits.coverage.repair.enabled=true`，其余上限保持默认：每个 PR 8 次请求、每次 12 个代码块、24000 字符），其余配置与 `configs/aacr-v21-default-precision-dsv41.jsonc` 相同；评测集为默认评测集（139 PR）；并发 5，若因内存不足停止则自动改用并发 3 续跑。
- 模板：`bench/reviewAgent-bench/configs/aacr-v21-precision-coverage-repair-dsv41.jsonc`；结果目录 `bench/reviewAgent-bench/work/aacr/results/v2_1/reviewpi/20261228-p-crepair/`。
- 对照：同集合上未开补漏的 2026-12-27 轮（可运行 139 个 PR：36.07 / 26.34 / 30.45；2100 个代码块中 1699 个无检视信号）。注意单轮之间存在约 2.5 个 Balanced 点的波动。

## 2026-12-28 · 未检视代码块集中在 C++ 与 TypeScript 的参考意见上

- 报告 `research/20261228-aacr-v21-language-coverage.md`（review-pi 12-27 轮与 OCR v1.14.13 各一轮，判官 deepseek-v4-pro）。
- 覆盖率：C++（24 PR / 180 条参考意见）review-pi 17%、OCR 31%；TypeScript（19 PR / 139 条）29% 对 42%；JavaScript 20% 对 35%；其他语言（87 PR / 425 条）31% 对 31%。
- 原因：C++ 有 105 条（58%）参考意见落在 review-pi 未检视的代码块里（无检视信号 69、输出被截断 21、工具额度用完 15），其中 review-pi 覆盖 2 条、OCR 覆盖 29 条；TypeScript 有 51 条（37%）落在没有检视信号的代码块里，review-pi 覆盖 6 条、OCR 覆盖 20 条。输出截断与工具额度两类几乎只出现在 C++（36 条，约占 C++ 的 20%）。在产出了意见的代码块里，review-pi 覆盖的参考意见为 C++ 39%、TypeScript 42%，即同一位置报出的常是别的问题。参考意见中有不少是设计与健壮性建议，precision 档不一定报告。
- 测试文件不是原因（C++ 1 条、TypeScript 7 条）。

## 2026-12-28 · 历史 108 补漏价值、C++ 与 OCR 差距拆解（离线重算）

- 报告：`research/20261228-hist108-language-repair-ocr.md`（旧 108：repair_on / repair_off / r24 / think_off / OCR v1.13.10 全部从已有 judge metrics 离线重算）、`research/20261228-hist108-cpp-vs-ocr.md`（C++ 拆解）、`research/20261228-aacr-v21-language-vs-ocr-lite.md`（v2.1 语言与 lite 拆分）。
- 补漏整体（旧 108，repair_on 对 repair_off）：39.5/25.9/31.3 vs 42.6/23.8/30.6（P −3.1、R +2.1、B +0.7；逐实例 39 胜/35 负/34 平）。audit 归因：补漏产出 45 条意见，命中 11 条（P 24.4%，主检视 41.5%），多覆盖 17 个 GT（占已覆盖 175 个的 9.7%）；代价 506 次请求、2.16M 输出 token（占 review-pi 总输出 45.7%）。
- 逐语言补漏产出（audit 归因）：C++ 最划算（9 采纳 → 3 命中、覆盖 8 个 GT，其中 FreeCAD@699b45c 一条补漏意见命中 6 个 GT）；Go、C 各 3 个 GT；TS、Java、JS 各 1 个；Python、Rust、PHP、C# 为 0。开/关两臂的逐语言 ΔB 主要由主检视逐次运行噪声主导，不能当补漏的因果效应（Rust +16.4pp 但补漏 0 覆盖；C −8.9pp 但补漏 +3 GT）。
- 为什么旧 108 的 C++ 与 OCR 差距小：旧 108 的 C++ 只有 14 个中小 PR（80 GT，变更行数中位 99、最大 498），repair_on 31.1/23.8/26.9 vs OCR 24.7/30.0/27.1（OCR 自身在该子集也弱）；6 条大 C++ PR（93 GT）当时 5 条 `diff-too-large` 跳过、1 条 failed，未进入旧 108。在旧 108 已有的 14 个 PR 上，v2.1 新跑 review-pi 36.1/17.3/23.4 vs OCR 20.0/25.3/22.4（review-pi 仍领先）；新集的 C++ 差距来自新增的 10 个 PR（105 GT；review-pi 21.4/16.2/18.4 vs OCR 34.4/34.3/34.3）。
- 6 条大 C++ PR（93 GT，v2.1）：review-pi 16.7/12.9/14.5 vs OCR 30.1/31.2/30.6；参考意见所在 hunk 状态：candidate 29、not-reached 62（no-signal 26、output-truncated 21、budget 15）。旧 14 个 PR（75 GT）只有 no-signal 40、无截断/额度。lite 3 条已拆 RQ-14，单遍输出截断已拆 RQ-15；full 分片大 PR 的 no-signal（FreeCAD@870d7f5 41/50、ClickHouse@3143520 33/37，覆盖 3/28 与 2/12 GT）留在本任务的补漏对照中验证。
- 补漏运行进展：`20261228-p-crepair` 的 review 已完成 138 ok + 1 skipped（dotnet/aspnetcore@2f372e8 no-reviewable-files），judge eval 待跑。


## 2026-12-28 · 覆盖补漏轮判分结果（review 138 ok + 1 skipped → judge eval 完成）

- 结果：默认评测集 139 PR（138 ok + 1 skipped：dotnet/aspnetcore@2f372e8 no-reviewable-files）打开覆盖补漏一轮，judge deepseek-v4-pro 单轮（`metrics_claude_20261228_154155.json`）：P 34.8 / R 30.4 / B 32.5（638 条意见、222 命中、覆盖 245/805 GT）。对照 12-27 未开补漏轮 36.07 / 26.34 / 30.45（535 条、193 命中、212/805 GT）：P −1.3、R +4.1、B +2.0（单轮，运行间波动约 2.5 Balanced 点）。
- 成本：总 token 116.0M（输入 109.5M + 输出 6.5M）vs 12-27 轮 103.7M（+11.9%）。补漏 audit 汇总（138 ok）：707 次请求、1663 hunk、候选 319、采纳 54、拒绝 270（核验 253 请求、采纳 54、拒绝 265、未核验 0）、补漏输出约 334k token。
- audit 归因：最终 findings 638 = 主检视 584 + 补漏 54（补漏用 `findingSelection.unverifiedItems` 识别，54 条 = audit `acceptedFindings` = `keptUnverified`；部分补漏意见最终编号为 `CR###`、部分为 `F###`）。主检视 210 命中 / 584 条（P 36.0%）、覆盖 232 GT；补漏 12 命中 / 54 条（P 22.2%）、覆盖 13 GT。相对 12-27 默认档（193 命中、212 GT）的 +29 命中 / +33 GT 中，主检视这一次运行本身已有 210 命中 / 232 GT（单轮波动），补漏再加 12 命中 / 13 GT。
- 按语言补漏（54 条）：C++ 17 条（6 命中、6 GT，命中率 35.3%，高于其主检视 29/114=25.4%），C 6 条（3 命中、4 GT），TS 9 条（1/1），Python 7 条（1/1），Go 7 条（1/1），Java 4 条、C# 2 条、Rust 2 条均为 0；PHP/JS 无补漏意见。
- 备注：补漏输出 token（334k）远低于旧 108（2.16M）；待结合 coverage ledger 看无信号 hunk 减少量、以及主检视覆盖波动的原因。

## 2026-12-29 · 逐文件覆盖契约与工具预算/检查点收敛方案归档

- 用户要求：结合前几轮分析完善新方案，先归档方案，随后开始实现文件覆盖契约。
- 完整方案：`research/20261229-file-coverage-budget-plan.md`。
- 方案要点：
  1. **逐文件覆盖契约（先实施）**：代码从本遍 diff 生成确定性文件清单注入 Phase 5；要求模型返回每个文件恰好一条 `fileCoverage`（`reviewed` / `skipped` + 原因）；代码校验缺失/重复/未知文件；缺失时带清单重试一次，仍缺或 skipped 转定向补漏；审计 `fileCoverage`。`reviewed` 不自动把 hunk 标成 `no-issue`，hunk 账本纪律不变。不强制工具调用顺序。lite 阈值 `minFiles` 20 → 30，使核心 ≤30 文件走完整六阶段。
  2. **检查点升级**：软检查点默认阈值从 0（关闭）设为 `search=8` / `tools=24` / `reread=4` / 每阶段 1 次；软后给宽限期（约 8 次工具 / 4 次搜索），超过转硬门禁：拒绝新搜索和 `get_diff`，只允许补缺文件的 `get_file`（单文件硬上限约 6 次），拒绝时返回剩余预算与未覆盖文件；Phase 6 禁止新探索。新增 `checkpointMode`、宽限与硬上限配置。
  3. **工具预算**：`modeFull` shadow → enforce；full 阶段池 Phase 4 25% / P5 45% / P6 30%，P6 30% 不可借用；lite 为 P5 70% / P6 30%；single-pass 改为 `clamp(24+8*files, 32, 64)`；P5 每文件保底不低于 1（核心 ≤30 文件不为 0），早期文件超额只消耗 shared/probe 池；`externalFileCap=2` 全模式强制执行；brief/检查点刷新阶段池、文件剩余和未覆盖清单。
  4. **审计**：`fileCoverage`、`checkpoints`、`toolBudget.phaseSnapshot` 及未覆盖 hunk / Phase 6 耗尽 / strict gate 拒绝等指标。
- 依据：r3 138 ok、2100 hunk 中 440（21%）`not-reached`（no-signal 383、budget 57），87/138 任务有未覆盖 hunk；r3 开启补漏后仍剩 440；核心 ≤30 文件 135/138；1–5 文件工具调用 avg 21.3/p90 36，而 single-pass 固定 100 过宽；`valkey@1379171` s01 软检查点后仍跑到 89 次工具调用，token 0.80M→3.07M，说明需硬门禁与预算公平分配。
- 验证：先 target10（含 `valkey@1379171`），通过后跑完整 AACR 139 + CRB；目标 P/R/B 不低于 r3、token 下降、`not-reached` 压到 <10%、Phase 6 耗尽显著低于 85/138。

## 2026-12-29 · 文件覆盖契约实现完成（默认关闭，待 target10 验证）

- 配置开关：`limits.exploration.fileCoverage: "off" | "enforce"`，缺省 `"off"`（模板/config init 同步，保持既有 wire/回放不变）。
- 实现内容：
  - 代码从本遍 diff 生成确定性文件清单（diff 顺序、hunk 数，排除 deleted/binary/无 hunk），full/lite 在 Phase 5 消息追加清单与回执要求；
  - Phase 5 解析 `fileCoverage`（兼容 lite `explorationCoverage` 与 `status=checked`），校验每个文件恰好一条、`skipped` 必须有 reason，记录重复/未知/无效条目；
  - 缺失时同一会话补问一次，只列缺失文件并附当前工具预算用量；补问回复只含覆盖结论时保留首轮候选，不新增 PhaseRecord；
  - 审计新增 `fileCoverage`（`items`、`missingFiles`、`stillMissing`、`skipped`、`retried`、`unknownFiles`、`duplicateFiles`、`invalidEntries`），分片聚合到顶层审计；`review-pass` 把 `stillMissing` + `skipped` 文件作为 `priorityFiles` 传给 coverage repair，优先于普通 `not-reached` 文件；
  - 不改变工具调用顺序要求；`reviewed` 不回填 hunk 的 `no-issue`。
- 测试/验证：新增 5 个覆盖契约/优先级单测；`tsc --noEmit` 通过；全量 vitest 156 文件 / 1802 通过 / 1 skipped；build 通过；replay 6/6 通过。
- 未做：尚未启用 target10/AACR 实测；检查点硬门禁、阶段池、lite 阈值 20→30、`modeFull=enforce` 仍待后续模块。

## 2026-12-29 · target10 与 139 拼接实测、方向 2 提示词修复与生产默认离线过滤

- 代码与配置：实验配置开启 `limits.exploration.fileCoverage=enforce`、软检查点 4/8/24/1、`contextWindow=200000`、`testFiles.skip=true`、补漏开启；代码 `fd43eca` + 方向 2 提示词修复 `060382d`（`fileCoverage` 只针对当前分片清单，不写 `otherFilesSummary`/其他分片文件；`testFiles.skip=true` 只自动识别测试文件，清单中 testdata/测试基线等仍属本遍范围，`skipped` 必须说明具体不可检视原因）。判官 deepseek-v4-pro 单轮。
- target10（10 PR / 94 GT）：R5 软检查点（未开 fileCoverage）24.5/28.7/26.4（98 条/24 命中/27 GT，token 20.19M，工具 959，not-reached 95/420）；R6 加 fileCoverage 25.0/25.5/25.2（84/21/24，16.51M，848，100/420）；同配置 R6-r2 30.2/30.9/30.5（86/26/29，15.79M，845，98/420）；target10 promptfix 25.5/33.0/28.8（106/27/31，18.32M，962，101/420）。R6 与 R6-r2 同配置单轮 B 差 5.3pp，target10 单轮波动大。
- 文件覆盖回执：R6 skipped 10 / unknown 15 / retried 1；R6-r2 skipped 14 / unknown 12 / retried 0；promptfix skipped 0 / unknown 8 / retried 1 / duplicate 1 / stillMissing 0 / invalid 0（目标10 全部任务有回执）。方向 2 修复了测试基线误 skip 与跨分片未知文件污染，但 `fileCoverage` 是模型自报、`reviewed` 不会自动回填 hunk `no-issue`，target10 not-reached 95→100/98→101 未下降。
- 完整 139 拼接（target10 promptfix + rest129 promptfix；138 ok + 1 skipped `dotnet__aspnetcore@2f372e8` no-reviewable-files，0 failed）：未过滤 P/R/B 31.3/36.0/33.5（855 条/268 命中/290 GT），总 token 87.96M（新输入 9,068,730 + 输出 6,166,326 + 缓存 72,727,424；metrics 的 input 合计含缓存 81,796,154），工具调用 5257，均时 199.9s。对照 R4 工具窗口轮 32.1/38.6/35.1（873/280/311，106.86M，6373 工具）：token −17.7%、工具 −17.5%、B −1.6；对照 R1 31.7/38.8/34.9、R2 32.2/38.6/35.1、R3 repair 关 30.8/34.7/32.6。未过滤 B 33.5 略高于 OCR 33.0（+0.5）。
- 覆盖账本与补漏：2100 hunk 中 `no-issue` 1043、`candidate` 641、`not-reached` 416（19.8%，83/138 个任务有未检视 hunk）；`fileCoverage` 138/138 任务有回执（初始缺失 33、重试 10、终缺 0、skipped 0、unknown 8、duplicate 6、invalid 0）；补漏 620 请求（失败 1）、送出 1501 hunk、覆盖 1085（1043 `no-issue` + 42 采纳 findings）、候选 281、采纳 42、拒绝 247、`skippedByBudget` 0、补漏输出 282,404 token（输入 987,090、缓存 204,288）。target10 R6 补漏诊断：125 请求（失败 1）、353 hunk 送出、覆盖 253（243 no-issue + 10 采纳）、候选 77 / 采纳 10 / 拒绝 68、budget skip 0，not-reached 100 与送出未覆盖 100（no-signal 74 + budget 26）一致，补漏 token 约 0.354M（占 R6 16.51M 的 2.1%）。
- 离线按生产默认过滤重算（不重跑 judge / 基于已有逐条 judge 匹配的近似口径）：confidence ≥0.55 保留；generic 抑制丢弃 `severity=P3` 且规范类别为 `可读性`/`可维护`（`可维护性` 归一为 `可维护`）。结果：未过滤 855/268/290 = 31.3/36.0/33.5；仅 conf≥0.55 660/221/239 = 33.5/29.7/31.5（移除 195 条，含 47 命中/52 GT）；仅 generic 576/215/234 = 37.3/29.1/32.7（移除 279 条，含 53/63）；conf≥0.55+generic 464/186/202 = 40.1/25.1/30.9（移除 391 条，含 82/96）；仅 conf≥0.6 553/194/211 = 35.1/26.2/30.0；conf≥0.6+generic 391/163/178 = 41.7/22.1/28.9。历史同规则（conf≥0.55+generic）：R1 38.5/25.3/30.6、R2 40.0/25.7/31.3、R3 40.4/23.2/29.5、R4 40.2/26.2/31.7、本轮 40.1/25.1/30.9。生产默认组合后本轮 B 30.9 低于 OCR 33.0（P +7.4 / R −8.2 / B −2.1）。
- 结论：成本下降稳定（token/工具约 −18%），质量没有稳定增益且 target10 单轮波动大；`fileCoverage` 回执未减少 not-reached，历史归因中最大漏报桶是 candidate 未匹配（约 57%），下一步应拆解 no-signal / budget 成因与补漏语义，而不是把 `reviewed` 直接当 `no-issue`；`fileCoverage` 与软检查点默认仍 off，未转产品默认；验收要求的每配置至少三轮尚未满足。归档：`bench/reviewAgent-bench/results/2026-12-29-aacr-v21-file-coverage-promptfix/`（report、summary、5 个 metrics），README 历史表已加行。qwen3.8-27b reasoning effort 兼容仅分析未实施。

## 2026-12-30 · P0 现状复核与 12-29 实测回顾

- 用户问题：RQ-10 之前是不是已经测过“输入变更文件清单 + 开 repair”。
- 结论：测过。2026-12-28 已单独打开 `limits.coverage.repair.enabled=true` 跑 139 PR；2026-12-29 又在 target10 + rest129 拼接 139 上同时打开 `limits.exploration.fileCoverage=enforce`（输入变更文件清单/回执）与 coverage repair（另含软检查点 4/8/24/1、`contextWindow=200000`、`testFiles.skip=true`）。
- 12-28 repair alone（`20261228-p-crepair`）：P 34.8 / R 30.4 / B 32.5（638 条 / 222 命中 / 245 GT），对照 12-27 未开补漏 36.07/26.34/30.45；补漏 54 条中 12 命中、覆盖 13 GT、补漏精确率 22.2%，token 116.0M（+11.9%），单轮。
- 12-29 fileCoverage=enforce + repair（`20261229-p-tool-coverage-*` 与 target10 拼接）：完整 139 未过滤 31.3/36.0/33.5（855/268/290，token 87.96M，工具 5257），对照工具窗口轮 32.1/38.6/35.1（106.86M）为 B −1.6、token −17.7%；`fileCoverage` 138/138 任务有回执（初始缺失 33、重试 10、终缺 0、skipped 0、unknown 8），补漏 620 请求、送出 1501 hunk、覆盖 1085（1043 no-issue + 42 采纳），`skippedByBudget=0`；但 not-reached 仍 416/2100（19.8%），target10 开 fileCoverage 前后 95→100 / 98→101，未下降。
- 2026-12-30 官方 DeepSeek flash 全量 139 连续三轮复核（`fileCoverage=off`、repair 开、test skip、confidence 0.55 运行期）：每轮 2100 hunk 中 not-reached 370/415/393（17.6%/19.8%/18.7%，均 18.7%）；byCause 为 no-signal 255/307/276、budget 115/108/117、output-truncated 0；每轮 833 个文件条目中 82/82/84 个文件全部 hunk 未触达，涉及 38/36/38 个任务；补漏采纳 40/38/35 条，`skippedByBudget` 65/68/65；`fileCoverage` 默认仍 off。归档：`bench/reviewAgent-bench/results/2026-12-30-aacr-v21-official-flash-3rounds/`。
- 判断：问题仍存在且仍是 P0；12-29 的“清单 + repair”证明能拿到稳定回执与补漏覆盖，但回执 `reviewed` 只是模型自报、不回填 hunk `no-issue`，补漏覆盖也以 no-issue 为主（1085 中 1043），所以未降低 not-reached。当前主要剩余原因是 no-signal（13.3%）与 budget（5.4%），output-truncated 已归零。
- 下一步：不重复已测的“清单+repair”组合；拆解 no-signal / budget（主检视工具预算与补漏请求预算），明确补漏语义与 `reviewed` 如何转化为可验证的 hunk 覆盖，并补足每配置至少三轮验证。

## 2026-12-30 · 离线拆解 no-signal / budget 成因

- 数据源：2026-12-30 官方 DeepSeek flash 全量 139 连续三轮审计（每轮 138 任务 / 2100 hunk），纯离线，不新增模型调用。三轮剩余 not-reached 共 1178（370/415/393），按 coverage hunk 的 `cause` / `reason` 与 shard 审计拆分如下。
- 总账（三轮合计）：
  - 补漏已发送但未得到有效回执：**980 / 1178 = 83.2%**；其中主检视结果完整、最终标 `no-signal` 的 838（71.1%），带 `TOOL_BUDGET_EXHAUSTED`、最终标 `budget`（无 reason）的 142（12.1%）。
  - 补漏预算上限跳过：**198 / 1178 = 16.8%**；hunk `cause=budget` 且 `reason="coverage repair request cap"`，与 `coverageRepair.skippedByBudget` 完全相等（65/68/65）。
  - 逐轮：r1 370 = 305 发送未回执（no-signal 255 + budget 50）+ 65 cap；r2 415 = 347（307 + 40）+ 68；r3 393 = 328（276 + 52）+ 65。`output-truncated` / `flow-error` / `round-cap` 三轮均为 0。
- 主因一：补漏回执缺失（980，83.2%）：
  - 纯 no-signal 任务三轮共 793 个 hunk，全部进入 `hunksSent` 但未覆盖（`hunksSent - hunksCovered` 与 not-reached 逐任务严格相等，100%）；涉及 106 个唯一任务。集中任务：timescaledb@f84194c 83、cline@ca7f02b 56、openai/codex@8c952af 44、ollama@2ed14f2 39、LocalAI@e466450 23。
  - 521 / 793（65.7%）位于 `failedRequests=0` 的任务；三轮补漏总请求 1944、失败 46（平均 2.21 hunk/请求），失败请求不足以解释 980 个未覆盖 hunk。代码层面 `parseCoverageUnitReply` 接受部分成功回执，仅当所有回执非法/为空才重发；`REPAIR_SYSTEM_PROMPT` 明确要求“拿不准就省略该 hunk 的回执，保持未覆盖”，因此省略的 hunk 不会被追问或重试。
  - 这 838 个 `no-signal` 的真实语义是“主检视未报、补漏模型省略/无效回执”，不是“确认无问题”。其中 142 个带 `TOOL_BUDGET_EXHAUSTED` 的 hunk 同样进入补漏发送但未得到回执（预算 cause 在 repair 之后才 `closeCoverage` 落定，所以修复仍会尝试它们）。
- 主因二：补漏请求上限（198，16.8%）：
  - 全部集中在 6 个大任务的 shard：FreeCAD@a050e42 93、FreeCAD@eb761fd 61、microsoft/typescript-go@b970689 20、lvgl@e526b2a 9、ClickHouse@3eee886 8、ollama@b6002f6 7。
  - 配置为每 shard `maxRequests=8`、`maxChars=24000`、`maxHunksPerRequest=12`；如 FreeCAD@a050e42 4 片共发 29 次补漏请求，仍跳过 32 个 hunk。把这部分 hunk 标成 `budget`（reason `coverage repair request cap`），而非原 `no-signal`。
- `TOOL_BUDGET_EXHAUSTED`（142 个无 reason 的 budget hunk）的触发口径：
  - 全部落在上述同 6 个大任务的 18 个任务-轮次；查看 r1 shard 审计：17 个 shard 带 `TOOL_BUDGET_EXHAUSTED`，`toolBudget.denied` 以 `externalFileCap` 为主（52 次），另有 `sharedPool` 2、`fileCap` 2，并非总池耗尽（如 FreeCAD@a050e42 s01 executed 41/80、denied externalFileCap 2）。
  - 机制：`agent-review-loop.ts` 中任意一次 `inputs.toolBudget.admit` 拒绝都会 `appendReason(truncationReasons, TOOL_BUDGET_EXHAUSTED)`；`coverageCauseFor` 只要 shard/run 的 truncationReasons 含该值，就把该遍所有未覆盖 hunk 标成 `budget`。因此该标签容易被单个 `externalFileCap`/`fileCap` 拒绝放大，不等于“总预算耗尽”或“主检视完全没看”。
- GT 影响（离线按 reference_comments 行区间对齐，每轮 804 条有行号的参考意见）：
  - 落在剩余 not-reached 的 GT：r1 86、r2 85、r3 84（约 10.6%）；其中 `repair_no_receipt` 71/69/66（约 8.5%）、`budget_shard_flag` 8/8/10（约 1.1%）、`repair_cap` 7/8/8（约 1.0%）。
  - repair_cap GT 集中在 lvgl@e526b2a 9、FreeCAD@a050e42 5、ollama@b6002f6 3；budget_shard_flag GT 集中在 microsoft/typescript-go@b970689 10、ollama@b6002f6 6；repair_no_receipt GT 集中在 timescaledb@f84194c 17、ollama@2ed14f2 11、ClickHouse@40a4654 11、FreeCAD@699b45c 10。
  - 分语言 hunk 数（三轮合计，按 hunk cause）：repair_no_receipt：c 177、cpp 165、typescript 145、go 98、java 90、python 67、rust 59、javascript 26、csharp 7、php 4；repair_cap：cpp 162、go 27、c 9；budget_shard_flag：go 79、cpp 54、c 9。
- 结论与下一步：
  1. 最大头不是预算上限，而是补漏语义：71.1% 剩余是“补漏已发送但模型按提示省略/回执无效”。需要决定这些 hunk 是否应标记为新的 `unresolved/uncertain` 状态，还是对高价值文件做二次补漏/升级模型；单纯加预算无法解决。
  2. 16.8% 是补漏 `maxRequests/maxChars` 上限，集中在 6 个大任务；提高上限或按 shard 优先级分配可先拿到这部分（含 23 条 GT/三轮）。
  3. `budget` 的 12.1% 标签来自任意 ToolBudget 拒绝（主要 `externalFileCap`），不是总预算耗尽；建议把 `coverageCauseFor` 的 `budget` 细分为 total/phase6/fileCap/externalCap，并与 `verification.budgetExhausted` 解耦，避免误归类。
  4. 验收仍按每配置三轮；下一步小型验证优先纳入上述高 GT 任务（timescaledb、ollama@2ed14f2、ClickHouse@40a4654、FreeCAD@699b45c、lvgl、typescript-go、FreeCAD@a050e42）。

## 2026-12-30 · 审计口径与补漏上限实现

- 审计口径（先做）：
  - `NOT_REACHED_CAUSES` 新增 `tool-cap` / `repair-cap` / `repair-omitted` / `repair-failed`；`coverage-ledger` 零值表同步。
  - `coverage-repair` 对 cap 跳过标 `repair-cap`（reason `coverage repair request cap`）；成功回执单元内未覆盖 hunk 标 `repair-omitted`；请求失败单元内 hunk 标 `repair-failed`。`CoverageRepairAudit` 新增 `omittedHunks` / `failedHunks` / `invalidReceipts`，空审计与分片合并同步。
  - `coverageCauseFor`：只有 total / sharedPool / phase6 / attempts 拒绝保留 `budget`；仅 fileCap / externalFileCap / hopDepth / disabled 拒绝落 `tool-cap`；无 toolBudget 明细时回退 `budget`。Phase 6 验证器共享预算拒绝不再向 `truncationReasons` 追加 `TOOL_BUDGET_EXHAUSTED`。
- 补漏上限（后做）：`DEFAULT_LIMITS.coverage.repair.maxRequests` 8→12、`maxChars` 24,000→36,000（`maxHunksPerRequest=12`、`enabled=true` 不变）；`config init` 模板与 `PiAgent.example.jsonc` 同步；ADR-0123 追加 2026-12-30 修订。
- 测试：`pnpm typecheck` 通过；`packages/review-pi` 全量 157 files / 1822 passed / 1 skipped；`pnpm test:replay` 6/6 PASS。

## 2026-12-30 · 小样本 target12 网关验证（审计口径 + 补漏上限 12/36,000）

- 目的：不跑全量 139，只用 6 个大任务 + 6 个高 GT 任务共 12 PR（target12）验证审计细分与补漏上限调整；改用之前网关 `tencent/deepseek-v4.1-flash`，judge `deepseek-v4-pro`，单轮，review 配置开启 test skip、repair 上限 12/36000。
- Review：12/12 ok；审计 hunk 599 = candidate 134 + no-issue 302 + not-reached 163；not-reached 全部为 `repair-omitted`（163），`repair-cap` / `budget` / `tool-cap` / `repair-failed` 均为 0。补漏 195 请求、失败 0、hunksSent 480、hunksCovered 317、omittedHunks 163、failedHunks 0、invalidReceipts 1、skippedByBudget 0、acceptedFindings 15；工具调用 1116；token 20.06M（新输入 1,563,596 + 输出 1,155,747 + 缓存 17,339,648）。
- 对照：同 12 PR 旧网关基线 not-reached 181/599（budget 129 + no-signal 52，test skip 未开），本次 not-reached 163（−18），`skippedByBudget` 0，新口径把剩余统一归到 `repair-omitted`，审计细分按预期生效。官方 flash target12 过滤口径三轮 B 29.3/31.3/31.8（召回 27.8/28.5/29.9）。
- Judge：P 27.3 / R 28.5 / B 27.9（128 条 / 35 条命中 / 41 条覆盖 GT / 144 GT）；召回与官方三轮同档，精确率低于 31.0–34.9，主因 128 条意见多于官方 109–116 条，单轮且网关模型与官方 flash 不保证同一权重，不能据此判定覆盖代码导致质量回退；本次只验证口径与上限机制，质量结论仍需同口径多轮。
- 产物：`work/aacr/results/v2_1/reviewpi/20261230-target12-gateway-repair12-r1/`（metrics `metrics_claude_20261230_142348.json`）；归档指标副本 `work/aacr/product-default-run/target12-gateway-repair12-metrics-pro.json`。

## 2026-12-30 · 补漏回执语义：逐 hunk 完整回执 + 一次缺失追问

- 问题：旧提示词允许“拿不准就省略该 hunk 的回执”，parser 接受部分/显式空回执；离线 1178 个剩余 not-reached 中 980 个（83.2%）来自已发送但无有效回执，793 个纯 no-signal hunk 全部在 `hunksSent - hunksCovered` 中，521/793 位于 `failedRequests=0` 的任务，不是请求失败。
- 实现：
  - `REPAIR_SYSTEM_PROMPT` 改为每个 hunk 必须且只能有一条 `candidate` / `no-issue` 回执，不得省略；无法正面证明安全时不得输出 no-issue，有具体可疑行为时输出 candidate 交独立验证器复核。
  - `parseCoverageRepairReply` 增加同 hunk 重复回执防御（首条生效，后续计 invalid）；首轮缺失 hunk（含显式空回执）触发同单元一次追问，只重发缺失 hunk 并沿用原编号，合并两轮 claims/candidates。
  - 追问仍省略/候选被拒保持 `repair-omitted`；追问请求失败把缺失 hunk 标 `repair-failed`；`omittedHunks` / `failedHunks` 互斥；追问计入 `requests` / `usage`，不改请求预算配置。
- 验证：`pnpm typecheck`；全量 `packages/review-pi` 157 files / 1826 passed / 1 skipped；`pnpm test:replay` 6/6 PASS。新增/改造 5 个用例覆盖首轮缺失追问、首轮空回执追问、追问后仍省略、追问失败不双计、重复有效回执计 invalid。尚未重新跑 target12/139；下一步用同网关 target12 观察 `repair-omitted` 是否下降及成本增量。

## 2026-12-30 · 回执语义 target12 同网关复测

- 配置/口径：同一网关 `tencent/deepseek-v4.1-flash`、同 target12、同 repair 12/36,000、test skip 开；judge `deepseek-v4-pro` 单轮。结果目录 `work/aacr/results/v2_1/reviewpi/20261230-target12-gateway-receipt-r1/`；指标副本 `work/aacr/product-default-run/target12-gateway-receipt-metrics.json`。
- 审计对照（旧 → 新）：
  - `not-reached` 163 → **154**（−9/599）；`repair-omitted` 163 → **129**；新增 `repair-failed` **25**（timescaledb 12、ollama@2ed14f2 10、lvgl 3，均各 1 个失败请求）。
  - 补漏请求 195 → **217**（+22）、失败 0 → 3；`hunksSent` 480 → 496、`hunksCovered` 317 → **342**（+25）；采纳 15 → **16**；`skippedByBudget` 0；`invalidReceipts` 1 → **19**。
  - 关键拆解：旧轮 candidates 115 / accepted 15，候选被拒约 100，剩余 163 个 `repair-omitted` 中约 63 个是真正的静默省略/无有效回执；新轮 candidates 145 / accepted 16，**145−16=129 恰好等于全部 `repair-omitted`**，说明静默省略降为 0，剩余 129 全部是候选回执被验证器/候选门拒绝；另有 25 个追问失败落 `repair-failed`。最大剩余来源从“省略”转为“候选被拒”。
  - 成本：metrics 总 token 20.57M → **22.51M**（+9.4%，input 19.31M→21.18M、output 1.26M→1.33M，含主检视波动）；补漏自身输入/输出/缓存 360,703/104,121/42,752 → 426,437/156,023/54,016（+25.4%）。
- 质量（单轮，谨慎解读）：P **42.1** / R **36.1** / B **38.9**（114 条 / 48 命中 / 52 GT / 144 GT）；旧同网关 27.3/28.5/27.9；官方 flash target12 三轮 B 29.3–31.8。主检视提示词与代码未变、补漏采纳数仅 15→16，因此这次大幅提升不能归因于回执语义，主要反映单轮/网关模型输出波动；不能据此宣称质量回退或稳定提升。
- 结论：回执语义修复达到“每个发送 hunk 都有明确回执”的机制目标（静默省略→0），但覆盖净收益仅 +9 hunk；下一步应区分/审计候选被拒与追问失败（`repair-omitted` 混着 rejected candidate），并避免把“不确定就报 candidate”变成大量被验证器拒绝的高成本候选；仍需多轮才能评估质量。

## 2026-12-30 · 前一轮 repair12 judge 重判

- 发现：前一轮 metrics `142348` 有 18 条 `评估过程出错: Connection error.`（FreeCAD@a050e42 9、FreeCAD@eb761fd 7、typescript-go 2），多数为空文件以外本应调用 judge 的意见；导致 a050/eb 0 命中、B27.9 被低估。
- 重判：同配置、同 judge `deepseek-v4-pro`、同 target12、同结果目录，重跑 eval（新增 `metrics_claude_20261230_153225.json`，0 条 connection error）：生成仍 128，命中 35→41、覆盖 GT 41→50、P 27.3→32.0、R 28.5→34.7、B 27.9→33.3（token/时长不变，仍 20.57M / 3499.2s）。
- 对照：最新回执轮相对重判后前一轮：命中 48 vs 41、覆盖 GT 52 vs 50、B 38.9 vs 33.3；真实覆盖增益 +2 GT（不是 +11），前一轮低分主要是 judge 连接失败；对比报告与 CSV 已用重判 metrics 更新。

## 2026-12-30 · A 网关 target12 三轮稳定性

- 配置：同一网关 `tencent/deepseek-v4.1-flash`、同 target12、repair 12/36,000、当前回执语义代码；每 PR 独立跑 r1/r2/r3，6 worker、repo 互斥；judge 统一 `deepseek-v4-pro`，结果目录 `work/aacr/results/v2_1/reviewpi/20261230-target12-stability-gateway-r{1,2,3}/`。
- 质量：r1 P33.6 / R27.1 / B30.0（110 条/37 命中/39 GT）；r2 P29.8 / R28.5 / B29.1（124/37/41）；r3 P33.9 / R29.2 / B31.4（115/39/42）。均值 P32.4 / R28.3 / B30.2，B 极差 29.1–31.4（sd 1.2pp），judge connection error 0。
- 单轮回执验证轮 B38.9（P42.1/R36.1，48 命中/52 GT）显著高于三轮均值，接近全部 12 PR 同时偏好，不能视为可复现提升；A 三轮与官方 flash target12 过滤口径（B29.3–31.8）同档甚至略低。
- 逐 PR 稳定性：三轮均有命中的任务仅 lvgl、union、kestra、FreeCAD@a050e42、FreeCAD@eb761fd、ClickHouse@40a4654 等；高波动任务：FreeCAD@699b45c 生成 1/0/2 条、命中 1/0/1（receipt 轮 7 条 6 命中，主要因验证器对同一 `%d→%ld` 类型不匹配候选在 `not_introduced` 与 pass 间翻转）；timescale 命中 0/0/1、覆盖 0/2；typescript-go 覆盖 2/6/2；ollama@2ed14f2 覆盖 4/2/6。三轮覆盖 GT 交集 27、并集 58（单轮 39–42），逐条 GT 可复现性低。
- 成本：token 20.65M / 21.76M / 20.42M（均 20.94M），总时长 3578s / 3822s / 3713s（均 3704s）；每轮补漏请求约 213–218、失败 0–1、hunksCovered 336–358、omittedHunks 129–157、failedHunks 0–12、invalidReceipts 16–38、skippedByBudget 0。
- 结论：现有 target12 单轮差异（±5pp B 以内）无法区别于模型/验证器采样噪声；A 三轮均值 B30.2 作为网关基线。C（OCR）停在 3/36，B 官方已因 402 抛弃。

## 2026-12-30 · A 三轮不稳定原因分析

- 样本内诊断（A r1/r2/r3，36 个任务-run）：主检视 pass 129/132/125、findingSelection 前 total 135/140/149、`min_confidence` 丢弃 25/16/34、最终 selected 110/124/115；补漏 accepted 11/16/24（其中命中 3/2/7）；judge 命中 37/37/39、覆盖 GT 39/41/42。
- 主因 1：验证器判定/置信度不稳定。`FindingSelection` 硬门 `limits.confidence.min=0.55`，同一候选跨轮 confidence 在 0.4–0.75 间漂移会整条丢弃。typescript-go：r2 同组 transformer 候选 conf 0.65/0.70/0.75/0.55 保留（B34.9），r3 同候选 pass 但 conf 0.40–0.50 被 `min_confidence` 全部丢弃（B16.0）。FreeCAD@699b45c：同组 `%d→%ld` 候选 receipt 轮验证器全部 pass；r1/r2/r3 8/2/7 条判 `not_introduced` 拒绝（且同根因候选成簇翻转），B 60.0 vs 14.3/0/13.3。
- 主因 2：主模型候选供给波动。verCand 总数 150/147/147，但逐任务波动大：699b 10/2/11、timescale 4/5/7、ClickHouse@3eee886 12/20/11；同 PR 去均值后 hit/cov 与 selected 相关 +0.60/+0.66、与 main pass +0.49/+0.60，与工具数/时长相关弱（+0.19/+0.20）。
- 次因：补漏候选采纳与追问稳定性。accepted 11/16/24、`repair-failed` hunks 0/12/6、`invalidReceipts` 20/16/38；命中贡献 3/2/7，影响局部任务（timescale r2/r3 accepted 4、CH40a r3 accepted 6）。证据不足以把补漏视为总分波动主因。
- Judge 噪声小：同输出重判 A r1 B30.0→30.8（37→38 命中、39→40 覆盖），receipt 轮重判仍 B38.9；judge 不是 30.2 vs 38.9 或任务级大摆的主因。
- 残留：receipt 单轮在 12 个 PR 中 10 个高于 A 三轮均值，同配置同 judge 无法由重判解释；可能是单轮有利采样/网关后端时变/并发差异，需更多轮次区分。
- 建议：优先稳定验证层（borderline `not_introduced`、confidence 0.55 临界带、同根因候选去重后再验证），其次给补漏追问加截断拆分；评估一律看多轮均值/区间，不用单轮 B 差判方案优劣。

## 2026-12-30 · A 三轮关闭置信度过滤（增量补判近似）

- 方法：复用 `findingSelection.droppedItems` 的 `min_confidence:*` 丢弃项，从 session 日志恢复完整候选（75 条，无 missing），按官方不过滤补判口径仅对同文件有参考意见的 42 条补判（`deepseek-v4-pro`，无错误），33 条所在文件无参考评论直接记未命中；已选条目复用原 judge 结果并按原顺序重新计算 greedy 命中/覆盖，未重新生成。
- 结果（过滤 → 不过滤）：r1 110/37/39 P33.6/R27.1/B30.0 → 135/42/44 P31.1/R30.6/B**30.8**（+0.8）；r2 124/37/41 P29.8/R28.5/B29.1 → 140/39/43 P27.9/R29.9/B**28.9**（−0.2）；r3 115/39/42 P33.9/R29.2/B31.4 → 149/46/50 P30.9/R34.7/B**32.7**（+1.3）。三轮均值 B30.2→**30.8**（+0.6pp），precision 约 −1.9pp、recall +2.8pp。
- 说明：target12 上关闭置信度过滤收益微弱，不能解释 receipt 轮 B38.9 与 A 均值的差距；所有 review-pi 对比轮次本身都是 `confidence.min=0.55` 过滤口径。

## 2026-12-30 · 网关全量 139 三轮（confidence.min=0，testdata 跳过）

- 代码/配置：commit `540c186`（testdata 目录纳入 testFiles.skip），A 目标12配置 + `limits.confidence.min=0`，testFiles.skip=true、repair 12/36,000、并发 5；数据集 full-139（139 PR / 805 GT），网关 `tencent/deepseek-v4.1-flash`，judge `deepseek-v4-pro` 单轮；三轮严格 生成→judge 串行，每轮 138 ok + 1 skipped + 0 failed、judge 0 connection error。
- 结果：R1 830 条 /272 命中 /305 GT，P32.8 / R37.9 / B35.1；R2 835/285/318，P34.1/R39.5/B36.6；R3 843/267/298，P31.7/R37.0/B34.1；均值 **P32.9 / R38.1 / B35.3**（836 条 /274.7 命中 /307 GT），B 极差 2.5pp；均 token 85.69M、tools 5067.7、均时 179.0s。
- 对照：OCR 全量 139 基线（B33.0 / P32.7 / R33.3 / token189.79M / tools9174 / 218.6s）→ 网关三轮均 B +2.3pp、R +4.8pp、P +0.2pp、token −54.9%、tools −44.8%、均时 −18.1%；官方 flash 三轮 filtered B31.7（+3.6pp）、unfiltered 34.0（+1.3pp）。
- 分语言（R1/R2 vs OCR）：网关领先 C +4.8/+6.4、C++ +2.9/+3.5、Java +11.5/+8.7、PHP +15.3/+11.9、JS +3.7/+5.9、Go +1.6/+4.6；落后 Python −7.4/−3.5、Rust −11.3/−5.7；TypeScript 基本持平（−0.4/−0.9）。Rust/Python 分析：recall 不低于 OCR，差距在 precision（无参考文件 finding、同根因重复命中已覆盖 GT、P3/可读/可维护低价值项占 miss 40–61%），另有候选主题轮间漂移与 judge `Match` 但 `matched_gt_indices=[]` 的解析异常（全局 R1 4 条/R2 3 条）。
- 归档：`bench/reviewAgent-bench/results/2026-12-30-aacr-v21-gateway-full139-nofilter/`（报告 + 三轮 metrics + meta）；README 历史表已更新。

- 归档：target12 稳定性三轮/receipt/repair12 对照与 P0 分析见 `bench/reviewAgent-bench/results/2026-12-30-aacr-v21-target12-stability/`；全量 139 Rust/Python 逐 session 分析见 `results/2026-12-30-aacr-v21-gateway-full139-nofilter/gateway-full139-rust-python-session-analysis-r1r2.md`。

## 2026-12-31 · RQ-10 离线覆盖/成本分析（full139 三轮）

- 目的与方法：纯离线重放 2026-12-30 官方 DeepSeek flash AACR v2.1 full139 三轮（`20261230-p-official-flash-skiptest-c5-r{1,2,3}`）audit + `.reviewpi/diff` + unfiltered deepseek-v4-pro judge metrics，不调用模型/judge；重写覆盖状态机方案前的成本/收益上限分析。产物：`research/20261231-rq10-offline-coverage-analysis.{py,md,json}`。口径：hunk 文本按 diff 解析并与 `coverage.files[].hunks` 下标 100% 对齐；GT 按 `path + from_line` 精确落在 hunk 新侧区间映射（每轮 804/805 有行号，30 条落在 hunk 外）。
- 三轮覆盖基线（3×2100 hunk = 6300）：main candidate 1798（603/587/608）、repair candidate 113（40/38/35）、no-issue 3211（1087/1060/1064）、not-reached 1178（370/415/393）= no-signal 已发无有效回执 838（255/307/276）+ budget 无回执 142（50/40/52）+ repair-cap 198（65/68/65）。文件 2499 个条目，全 hunk not-reached 文件 256（90/82/84）。
- 现有补漏实际活动/成本：请求 1944（654/654/636）、失败 46、hunksSent 4304、hunksCovered 3324、no-issue 3211、候选 633、采纳 113、拒绝 566（89.4%）、预算跳过 198；补漏+验证 token = input 1,681,595 + output 889,447 + cacheRead 1,980,850 = **4,551,892**，占三轮 run 总 token 84,656,676 的 5.4%。
- GT 上限：三轮 GT 2412 条，在 not-reached hunk 的 255 条（86/85/84；no-signal 206、budget 26、repair-cap 23）；其中 19 条已由其他位置 judge 命中，**236 条未被覆盖**（平均 78.7/轮，对 805 GT 召回理论上限约 +9.8pp；需 Sweep 全找出且不增 FP，不是期望收益）。高潜任务：timescaledb@f84194c 17、ClickHouse@40a4654 11、typescript-go@b970689 11、FreeCAD@eb761fd 10、ollama@2ed14f2 10、ollama@b6002f6 10、FreeCAD@a050e42 9、keycloak@04ad5d5 9、FreeCAD@699b45c 8、lvgl@e526b2a 8 等。
- 批量 Sweep 仿真：按当前逐文件 `planCoverageRepairUnits` 复现旧配置（12 hunks / 24k / 每 shard cap8）初始请求 1816、发送 hunk 4304、跳过 198，与历史完全对齐；历史额外 128 次请求为 follow-up/重试（7.0%，反推 p≈3.15%）。12/24k 或 12/36k 无 cap：初始 1867（发送 4502 hunk）、估算总请求 2001、token 4.72M（+3.7%）；24/48k：1959 请求、4.67M；12/36k 跨文件装箱：初始 587、估算总请求 710、token 3.20M（−29.6%）。字符上限不是瓶颈（12/24 与 12/36 几乎一致），按文件拆单元的请求数才是；跨文件装箱是最大降本杠杆但需改 parser/单元模型支持跨文件 hunk 与路径校验。拟合 OLS R²：input 0.773 / output 0.795 / cacheRead 0.929；baseline 行是回代校准，token 为近似估算。
- 结论/设计含义：现有 coverageRepair 实际已处理几乎所有非 main candidate hunk，新机制应**原地升级**而非另起全量 Sweep；增量主要是补齐 repair-cap 198 hunk、给 980 个已发送无有效回执 hunk 建严格回执/重试/升级链路、把 566 个候选被拒从 not-reached 改记 `candidate-rejected`；建议 Sweep 先取 12/36k 无 cap 或 per-run 预算，跨文件装箱放第二阶段；`needs-context` 升级成本、验证器翻转和真实新增 GT 仍需 target12 多轮实测（限定高 GT 任务选例）。

## 2026-12-31 · 覆盖保障新方案定稿（基于 coverageRepair 扩展）

- 用户质疑：当前默认机制存在严重问题，之前方案不完善；补漏不能探索上下文，高质量分析有问题；成本是否可控；简单/复杂怎么判断，工具与预算如何给；AST 语言覆盖问题；升级是独立还是复用上下文；预算不够如何收口。
- 讨论修正：
  1. 当前默认 `coverage.repair.enabled=false`，生产没有覆盖保障；`fileCoverage` 自报不产生 hunk 证据。
  2. 离线分析证实现有 repair 已发送 95.6% 未覆盖 hunk，问题集中在 repair-cap 198、无有效回执 980、候选被拒 566 仍标 not-reached。新方案应**原地扩展 coverageRepair**，而非另起全量 Sweep。
  3. no-issue 门槛提高：只有 hunk 正文足够判断安全才允许，否则必须 needs-context；增加 needs-context 回执类型。
  4. needs-context 升级走**独立上下文会话**（主检视上下文可能 50k–240k，复用成本爆炸），带 hunk 正文 + candidate 列表 + 工具，预算最多 3 次调用/每次 ≤2000 字符/最多 2 个外部文件。
  5. 不用 AST（符号工具语言覆盖有限），只用纯文本规则筛纯空白/纯注释，其余由模型判断。
  6. 预算收口：3 次工具后仍不能判断标 unresolved，不勉强给 no-issue/candidate。
  7. candidate-rejected 不计入 not-reached，纯口径修正。
- 方案定稿：`research/20261231-rq10-coverage-guarantee-plan.md`；成本估算 +7–9% run token（相对默认 repair 关闭），needs-context 升级约 +1.5–2%。
- 旧方案处理：fileCoverage 自报契约废弃（可保留兼容但不参与覆盖统计）；检查点/预算重构不采用。
- 下一步：实施默认开启 + 口径修正 + 严格回执 + needs-context 升级，target12 多轮验证。

## 2026-12-31 · RQ-10 实施与三轮 target12 验证

- 实施：默认开启 repair、`maxRequests=null`、严格回执语义、needs-context 回执类型、candidate-rejected 口径修正；提交 `476e467`。
- 三轮实测（网关 tencent/deepseek-v4.1-flash，judge deepseek-v4-pro）：
  - 覆盖：r1 436/448、r2 442/459、r3 440/458，均 96.6%；not-reached 15.7（全部 repair-failed，无 repair-cap）。
  - needs-context：r1 27.9%、r2 31.4%、r3 28.8%，均 29.4%；needs-context 的 hunk 标为 unresolved 显式暴露。
  - candidate-rejected：r1 105、r2 86、r3 108，均 99.7（87.4%）；补漏 accepted 均 14.3（12.6%）。
  - judge：r1 P32.4/R34.3/B33.3、r2 P30.4/R30.7/B30.5、r3 P31.8/R32.1/B31.9；均值 P31.5/R32.4/B31.9，findings 131，命中 41.3，覆盖 GT 45.3/140。
  - 成本：token 19.95M vs A 三轮均 20.94M（−4.7%）。
- r1/r2 差异分析：typescript-go 主检视 candidate 减少（10→6）且验证器拒绝 2 个 r1 pass 候选；timescale 主检视 r2 未报 compression.c，补漏报 candidate 但全部被拒；FreeCAD@699b45c 验证器拒绝 1 个 r1 pass 候选（out_of_hunk）。
- 核心问题：主检视 candidate 供给波动（模型采样），补漏无法兜底（补漏 candidate 被验证器大量拒绝），验证器判定不稳定（同一候选 r1 pass，r2 拒绝）。
- 结论：RQ-10 覆盖保障目标达成（96.6% 覆盖，成本 −4.7%，召回 +4.1pp）；needs-context 的 hunk 标为 unresolved 显式暴露，工具升级后续做；补漏无法兜底问题转 RQ-11 讨论验证器稳定性。
