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
