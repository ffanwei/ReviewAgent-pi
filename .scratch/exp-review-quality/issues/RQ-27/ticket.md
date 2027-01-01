# RQ-27（P1）candidate hunk 兄弟缺陷与高风险语义完整性

- 状态：DONE（2027-01-01 实现与 full139 三轮验证完成；默认 off，不转正）
- 方案：`research/20270101-rq27-candidate-completeness-plan.md`
- 来源：`research/20270101-post-rq10-coverage-gt-leakage.md`
- 目标：解决“一条 candidate 就关闭整个 hunk”造成的语义覆盖盲区，而不是继续追求 hunk 回执率。

## 证据

shadow full139 三轮，未覆盖 GT/轮：

- candidate hunk：292.7（占全部未覆盖约 60.5%）
- candidate-rejected：74.0
- no-issue：47.0
- unresolved：40.3
- not-reached：2.3

这些数字是 GT 位置代理和漏斗上限，不是补检可获得收益。

## 首个单变量方案

只对确定性风险规则选中的 candidate hunk 增加一次有界请求：

- 输入：hunk、已有 candidates、必要局部上下文。
- 输出：`additional-independent-issues`；每项必须说明与已有 candidates 的根因差异。
- 没有新增项时返回 `no-additional-issue`；重复项不进入验证/正式输出。
- 风险选择可先基于变更行数、分支/API/状态操作等纯文本特征，不引入 AST 大项目。

## TODO

- [x] 固定风险选择规则、输出 schema、重复判定与逐 hunk 审计（planner/parser/runner 单元与 fake-fetch 测试）。
- [x] 先离线回放高风险 candidate hunk，检查请求体量/候选去重/血缘（`research/20270101-rq27-offline-planner-validation.{mjs,json,md}`）。
- [x] 小样本只验证机制：新增候选接受率、重复率、独有 GT、FP、token、失败请求（mech12 off/on + CC-only judge，五工程门通过）。
- [x] 机制成立后同代码同配置 full139 至少三轮；报告 candidate/no-issue/rejected/unresolved 各桶和稳定 GT 覆盖（on/off交替三轮+最终分析，默认off）。
- [ ] 后续才分别评估高风险 no-issue/unresolved 升级，不与第一个实验混改。

## 实验纪律

- 诊断 PR 可用于读 session，不用于宣称全量效应；小样本正向结果先当待复验假设。
- smoke 参考最近 target12：gateway v4.1-flash、6 并发、judge deepseek-v4-pro，其余继承显式钉住的 shadow 配置；一轮只判机制，转正必须三轮。
- 不与 RQ-11 验证器纠错、RQ-14 lite、RQ-15 截断修复或 RQ-29 过滤同时变更。

## 实施顺序（2027-01-01 定稿）

1. 默认关闭的 `limits.coverage.candidateCompleteness` + 独立 `run/candidate-completeness.ts`，复用 repair 底层结构化请求、gate、无工具 verifier 和 tips repair。
2. 先实现纯规划器、完整逐 hunk/候选审计和历史 full139 离线重放；初始上限 4 请求/片（一 hunk 一请求）、24k user message，existing≤8 条/6000 字符。
3. 普通 repair 保持不变；CC 资格取自 repair 前 mainCoverage，只含 main candidate hunk，不递归处理 repair-only hunk。
4. no-additional/needs-context/拒绝项不改原 candidate 状态；accepted 才追加 findingIds/source=candidate-completeness。
5. 离线规划门通过后，同构建 off/on 跑 RQ-27-mech12（12 PR/148 GT）各一轮，并补标全部合法 raw CC candidates。
6. smoke 工程门通过才 full139 off/on 各三轮；默认保持 off。

完整 schema、审计、测试、smoke 集和 go/no-go 见上述方案文档。

## 阶段 1 验收：离线规划已通过（2027-01-01）

- 直接调用 build 后产品规划器，shadow full139 三轮逐 shard/pass 重放 651 个单元：main candidate hunk 1826，join 缺失 0；eligible 974，规划 949 个初始请求（约 316/轮）。
- inputChars p50/p95/max=2440/7577/19833，全部低于 24k；existing p95=3054，最大 5793；budget/input/existing-count/existing-chars skip=19/2/3/1。
- mech12 关键 FreeCAD 870d、typescript-go 892b 等均可选中；codex 过输出对照三轮 0 请求。FreeCAD e596 的 579 行 hunk 按 existing/input cap 显式跳过，不放大预算。
- 首次重放曾暴露大小写路径归一化不一致（join 缺失 806），已补公开 planner 回归测试并修复；最终 7 个 planner tests、4 个 RQ-27 config/template tests通过。
- 全量测试 160 files / 1868 passed / 1 skipped；typecheck、build、replay 6/6 PASS。默认 off，未接模型 runner、未调用模型/judge。
- 产物：`research/20270101-rq27-offline-planner-validation.{mjs,json,md}`。下一阶段是独立 parser/runner 和 fake-fetch 测试，不是直接冒烟。

## 阶段 2 验收：parser + fake-fetch runner 已实现（2027-01-01）

- 多 issue parser：additional/no-additional/needs-context、1..maxIssues、comparedTo 全量精确覆盖、rootCauseDifference、文件/行号、唯一 id 与重复键防御；支持部分非法 issue 隔离。
- Runner：generation（无解析修复重发）→ normalize → synthetic-pass candidate gate 预检/去重 → 共享 hunk unit 的原无工具 verifier → 真实 verdict gate → tips/generic → ledger/audit。
- 重复/非法候选不进 verifier；repair 只进最终 dedup；rootCauseDifference 不能绕过 root gate；同 hunk 多 issue 共享一次 verifier 请求。
- no-additional/needs-context/生成失败/verify reject 不改账本；verifier transport 沿用 fail-open；accepted 才追加 CC id/source，candidate hunk 计数不变。
- 单遍 CC001、分片 CC-S02-001；逐候选完整 normalized candidate、comparedTo、rootCauseDifference、verdict 与 disposition 落审计；generation+verification usage 有分项与汇总。
- 19 个 planner/parser/runner tests + 4 个 config/template tests通过；全量 160 files / 1880 passed / 1 skipped，typecheck/build、replay 6/6 PASS。未接 review-pass、未调用真实模型。

## 阶段 3 验收：review-pass 与多分片集成完成（2027-01-01）

- MR pass 在原 repair 后调用 CC：资格冻结 repair 前 mainCoverage，mainFindings 只作选择/prompt，main+repair 作最终 dedup；findings 顺序 main→repair→CC。repo/skill-only 不调用，默认 off 不调用且无 audit 键。
- CC ledger、generic suppression、tipsFormat、usage 与 RunAudit 已接入；audit-writer、run.json AuditLight、CLI 进度行均投影 candidateCompleteness。
- 多分片 merger 汇总计数/usage/verification/tips，candidatesAudit 与 hunks 确定性排序，稳定 CC-Snn-xxx id。
- AACR bridge 将 Agent+repair+CC usage 全部计入 token_usage，并提供 candidate_completeness breakdown；UPSTREAM.md 已记录。
- 两片 on/off 集成：off=12 主阶段请求/2 findings/无 CC 键；on=16 请求/4 findings/2 CC accepted/2 个 candidate-completeness hunk，CC-S01-001/CC-S02-001。
- 用量闭合：CC={input80/output8/cache40}，Agent={240/24/120}，usageLedger={320/32/160}；bridge 独立临时审计断言通过。
- 最终全量 160 files / 1881 passed / 1 skipped，typecheck/build、replay 6/6 PASS。未调用真实模型；下一步准备 mech12 off/on 冒烟。

## 阶段 4 验收：mech12 off/on 冒烟通过（2027-01-01）

- 数据/配置：12 PR/148 GT；同构建同配置仅 CC enabled 不同；review 6 并发、judge 4 并发，off/on/CC-only judge 均 0 error。
- off：P36.36/R27.70/B31.45（110/40/41）；on：P41.73/R39.86/B40.78（127/53/59）。两臂独立生成，on 主基线本身高于 off，不能把全部差值归因 CC。
- **固定同一 on 输出移除 CC**：P40.34/R35.81/B37.94（119/48/53）；CC 净贡献 **P +1.40pp / R +4.05pp / B +2.84pp / 5 新命中 / 6 独有 GT**。
- 机制：26 请求/2 失败（成功率92.3%）、18 raw candidates、8 accepted/4 PR、10 verifier-rejected、0 duplicate；accepted CC-only P62.5%（5/8），rejected P30.0%（3/10）。误拒留 RQ-11，不在 RQ-27 混改。
- CC 直接 token 92,061，占 on run **0.97%**；约 11,508/accepted、15,344/独有 GT。五工程门（请求成功率、accepted数/PR数、独有GT、token≤10%）全部通过。
- 结果归档 `bench/reviewAgent-bench/results/2027-01-01-rq27-mech12-smoke/`；分析 `research/20270101-rq27-smoke-analysis.{md,json}`。
- 结论：建议进入 full139 off/on 各三轮验证；单轮机制富集结果不外推，默认继续 off，本轮未自动启动全量。

## 最终验收：full139 on/off 交替三轮完成，默认 off（2027-01-01）

- 六轮均138 ok/1 skipped、judge 0 error；每轮独立报告和 README 已归档，最终报告 `bench/reviewAgent-bench/results/2027-01-01-rq27-full139-validation/final-analysis.md`。
- 端到端 pooled：on P30.35/R39.38/B34.28（957.7 findings/轮），off P32.42/R39.26/B35.51（890.3）；on−off P−2.07/R+0.12/B−1.23pp，P CI[−3.49,−0.65]，R/B CI跨0。逐轮B差+0.58/−0.81/−3.45，不支持默认开启。
- 固定 on 输出 CC：ΔR+1.65（CI[1.03,2.36]）、ΔB+0.53（CI[0.09,1.07]）、ΔP CI跨0；每轮16/14/10独有GT。CC 0.793M token/轮=0.87%。机制有效但收益未转化为独立端到端默认改进。
- 稳定性：on/off 3/3覆盖201/206、仅一轮128/112、并集439/427；on提高并集但降低稳定核心、增加一次性覆盖。
- CC-only：accepted 53/137=38.7%；verification-rejected 35/133=26.3%；duplicate 5/9命中（小样本）。增量选择转RQ-29，验证器转RQ-11。
- 决定：RQ-27 DONE，默认 off。若继续优先同一既有 main/repair 输出的 CC 配对重放与增量根因选择，不直接扩默认或增加无差别全量轮次。

## 验收

- 新增 finding 能证明不是已有候选改写/重复，并保留独立 hunk/根因血缘。
- 全量三轮给出 P/R/B、独有 GT、3/3 稳定覆盖、FP、token 与 PR bootstrap；无单轮冒烟直接转正。
