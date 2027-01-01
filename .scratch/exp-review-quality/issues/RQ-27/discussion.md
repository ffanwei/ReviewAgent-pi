# RQ-27 讨论

## 2027-01-01 · 立项（从流程覆盖转向语义完整性）

- RQ-10 已完成流程覆盖保障，但新 full139 漏斗显示最大漏报桶是 candidate hunk 292.7 个未覆盖 GT/轮，not-reached 只剩 2.3。
- 决定：RQ-12 的“完整多轮合并”放弃，目标化第二意见由本任务承接；首个机制只做 candidate hunk 的兄弟缺陷补检。
- no-issue/unresolved 升级、lite、输出截断、验证器纠错都保留为独立任务，避免再次多变量混杂。
- 当前未实现、未跑模型；先做 RQ-26 的最小血缘与契约测试。

## 2027-01-01 · 实现与冒烟方案定稿，RQ-27 提前实施

- 用户决定先做 RQ-27；不再等待 RQ-26 全套契约改造。新模块自行持久化 hunk、existingFindingIds、完整 raw candidate、independence、verdict 和最终状态，满足本实验最小 lineage。
- 采用独立 `candidate-completeness` 旁路，复用 repair 底层 helper；不改 RQ-10 状态机，不与 verifier/lite/截断/过滤混改。
- 初始预算 4 生成单元/片、2 hunk/单元、24k 字符；先离线重放 full139 校准分布，再跑同构建 off/on。
- smoke 使用机制富集 RQ-27-mech12（12 PR/148 GT）+ 4 个对照中的合计 12 PR；CC-only judge、固定 treatment 反事实与 fresh off/on 三层判分，单轮端到端 B 不作 go/no-go。
- 完整方案：`research/20270101-rq27-candidate-completeness-plan.md`。当前仅方案/tracker 文档，未改产品代码、未跑模型。

## 2027-01-01 · 阶段 1 实现与离线规划验证完成

- 已实现默认关闭的 `limits.coverage.candidateCompleteness`、config init/示例/effective values、独立纯规划器和开发指南模块条目；未接真实 runner。
- 源码设计复核后收敛为一 hunk 一请求、每 hunk 可多个 independent issues；同 hunk 全部 main candidates 必须完整输入，超过 existing 数量/字符或总 input cap 就 skip，不静默省略。
- 首轮 full139 重放发现 806 个 main join 缺失，定位为 coverage-repair diff block 路径会 lowercase，而新 planner 未 lowercase；补混合大小写公开测试后修复。最终 join 缺失为 0。
- 最终三轮 651 pass/shard：main hunk 1826、eligible 974、requests 949；input p50/p95/max=2440/7577/19833；skip budget/input/existing-count/existing-chars=19/2/3/1。mech12 关键案例能选中，codex 对照三轮 0 请求。
- FreeCAD e596 的 579 行 hunk 显式 cap skip，不为其临时放大预算，RQ-15 保持独立。
- 验证：planner 7 tests、RQ-27 config/template 4 tests；全量 160 files/1868 passed/1 skipped；typecheck/build/replay 6/6 PASS。
- 产物：`research/20270101-rq27-offline-planner-validation.{mjs,json,md}`。下一步实现独立多 issue parser、验证前去重和 fake-fetch runner；仍不启动真实模型。

## 2027-01-01 · 阶段 2 parser 与 fake-fetch runner 完成

- Parser 支持单 hunk 多 independent issues、no-additional、needs-context；comparedTo 必须精确覆盖全部 existing ids，rootCauseDifference 必填，文件/行号/hunk/maxIssues/唯一 id/重复键全部校验。
- Runner 复用 candidate gate 做验证前 schema/scope/dedup，再复用原无工具 repair verifier 和真实 verdict gate；合法 raw candidate 与 comparedTo/rootCauseDifference/verdict/disposition 全量落审计。
- Fake-fetch 覆盖多 issue 接受、同 hunk verifier 共享、重复不进验证、repair 只防撞、verify reject、生成 parse/transport 失败、no-additional/needs-context、verifier transport fail-open、分片 id、usage 汇总与 disabled 零请求。
- 自测曾发现同一 hunk 多候选因 repairUnit 对象身份不同而重复验证；新增单次 verifier 断言后改为共享 unit，避免成本翻倍。
- 19 个 RQ-27 tests通过，typecheck/build通过；生产 review-pass 尚未接入，未调用真实模型。下一阶段才是默认 off 的生产接线、多分片聚合和集成测试。
- 最终串行回归：160 files / 1880 passed / 1 skipped，replay 6/6 PASS。此前两轮全量/回放失败均为 build 或源码编辑与测试并发触发“产物过期”守卫，最终固定 dist 后全部通过，非行为回归。

## 2027-01-01 · 阶段 3 review-pass 与多分片集成完成

- review-pass 保持原 repair 不变，随后以 repair 前 mainCoverage 冻结资格、main+repair 最终防撞接入 CC；repo/skill-only/default-off 均不调用。
- 任务级 findings/coverage/generic/tips/usage/audit-writer/run.json/CLI 进度均已接线；多分片审计与 usage 聚合、确定性排序和 CC-Snn-xxx id 完成。
- AACR bridge 纳入 CC token 总量和 candidate_completeness breakdown，vendor UPSTREAM.md 已记录，独立 read_usage 临时审计断言通过。
- 两片集成：off 12 请求/2 findings/无 CC 键；on 16 请求/4 findings/2 CC accepted，coverage 两个 hunk 均追加 candidate-completeness。Agent+CC=usageLedger 总账精确闭合。
- 最终回归：160 files / 1881 passed / 1 skipped，typecheck/build/replay 6/6 PASS。未调用真实模型；下一步准备 RQ-27-mech12 off/on 冒烟配置与运行器。

## 2027-01-01 · mech12 off/on + CC-only 冒烟完成，五工程门通过

- off/on 各 12/12 review ok，judge 0 error。off P36.36/R27.70/B31.45（110/40/41）；on P41.73/R39.86/B40.78（127/53/59）。on 移除 CC 的固定输出反事实为 P40.34/R35.81/B37.94（119/48/53）。
- CC 固定输出净贡献 P +1.40/R +4.05/B +2.84pp，新增 5 hits/6 独有 GT。on 主基线本身高于 off，原始 off→on 大幅变化不能归因 CC。
- 26 CC 请求2失败，18 raw candidates→8 accepted（4 PR）/10 verification-rejected/0 duplicate。CC-only judge accepted 5/8=62.5%，rejected 3/10=30.0%；验证器误拒仍交 RQ-11。
- CC token 92,061=on run 0.97%，约11,508/accepted、15,344/独有GT；五工程门全部通过。
- 归档 `bench/reviewAgent-bench/results/2027-01-01-rq27-mech12-smoke/`；可复跑脚本 prepare/run/analyze 已入 research。默认保持 off，建议下一步 full139 off/on 各三轮，未自动启动。

## 2027-01-01 · full139 on/off 各三轮验证启动

- 用户指定顺序：on r1 → off r1 → on r2 → off r2 → on r3 → off r3；review 10 并发，每轮 review 后立即 judge 并出报告。
- Runner：`research/20270101-rq27-run-full139.py`；review 限流 10→8→5、等待30分钟续跑，OOM按5分钟/减1并发续跑；judge 8→4→2直到0 error。
- 每轮归档 Markdown+JSON并更新 README：端到端 P/R/B/findings/hits/GT/token；on 轮另含 CC 机制、实际 token 与同 on 输出移除 CC 固定反事实。
- 归档目录 `bench/reviewAgent-bench/results/2027-01-01-rq27-full139-validation/`。任务正在后台运行，当前尚无六轮最终结论，默认继续 off。

## 2027-01-01 · full139 六轮与最终分析完成，RQ-27 DONE / 默认 off

- 六轮均完成并逐轮出报告，off r1瞬断18项已8并发续跑恢复；系统内存回收后按5分钟/9并发从off r2的51个结果续跑，未从头重跑。
- 端到端 pooled on 30.35/39.38/34.28 vs off 32.42/39.26/35.51；on−off P−2.07/R+0.12/B−1.23，P CI[−3.49,−0.65]，逐轮B一正两负，不支持默认开启。
- 固定输出 CC ΔR+1.65/ΔB+0.53（CI均正）、ΔP CI跨0，独有GT16/14/10，CC token0.793M=0.87%；证明机制有真实增量，但独立端到端主运行波动掩盖收益。
- on/off稳定核心201/206、仅一轮128/112、并集439/427；稳定性未改善。CC-only accepted P38.7%、verification-rejected P26.3%、duplicate 5/9命中，后续分别转RQ-29/RQ-11。
- 最终报告与CC-only metrics归档 `bench/reviewAgent-bench/results/2027-01-01-rq27-full139-validation/`；bench README已登记。RQ-27 DONE，产品默认继续 off。
