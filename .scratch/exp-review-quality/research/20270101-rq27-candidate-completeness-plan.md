# RQ-27 Candidate Completeness 实现与冒烟方案（2027-01-01）

## 1. 目标与边界

对**已有 main candidate 的高风险 hunk**做一次有界补检，只寻找已有 candidates 未覆盖的独立缺陷。

首个实验不改：

- RQ-10 的 candidate/no-issue/candidate-rejected/unresolved/not-reached 状态机；
- Phase 6 / repair verifier 的模型、工具、prompt 与 rejectPolicy；
- lite、单遍截断、findingSelection、confidence、trustTier；
- MR/repo 的流式上报时点。

RQ-27 不等待 RQ-26 全套改造；本模块自己持久化最小 candidate lineage，RQ-26 后续再统一。

## 2. 推荐结构：独立旁路，复用 repair 底层能力

新增 `run/candidate-completeness.ts`，不把新语义塞进 `repairCoverageGaps` 的状态机。复用：

- `extractDiffHunks` / `CoverageRepairHunk` / `CoverageRepairLlm`；
- structured one-shot、candidate normalization、`applyCandidateGate`；
- `verifyRepairCandidates`（保持默认无工具）；
- tips format repair、genericReview、usage ledger。

独立入口和独立配置/审计可保证 `enabled=false` 时 RQ-10 与 replay 零漂移，也避免 gap/completeness 共用请求额度后互相挤占。

### 数据流

```text
main findings
  → mainCoverage（补检资格快照，只读）
  → 原 coverageRepair（完全照旧）
  → candidateCompleteness(
       mainCoverage,
       existingFindings = main + repair accepted
     )
  → final findings
  → 原 findingSelection / reviews_all / eval / submit
```

- 只从 `mainCoverage` 选择资格：hunk 必须是 `candidate` 且 `sources` 含 `main`。
- repair-only candidate hunk 不进入首轮，避免 repair → completeness 递归扩张。
- 普通 repair 先运行，是为了 CC 候选门能对全部既有意见去重；它不会改变 CC 资格快照。
- repo、skill-only 不启用；首轮只走 MR 主链。

## 3. 确定性规划器

### 3.1 资格

同时满足：

1. hunk `status="candidate"` 且来源含 `main`；
2. diff 中能找到完整 hunk 正文；
3. 至少一条已有 finding 可按 findingIds 或 file+line 关联到该 hunk；
4. hunk 正文与已有候选摘要能在字符预算内完整放入，不截断 hunk 代码。

### 3.2 风险排序（实验常量，先不做语言/AST 大项目）

从 diff 纯文本计算并审计：

- changedLines：新增+删除行数；
- branchSignals：if/else/switch/case/loop/catch 等；
- failureSignals：throw/error/exception/fail/reject 等；
- asyncStateSignals：async/await/lock/mutex/transaction/query/write/delete/close/free 等；
- existingCount：已有候选数，只用于补检排序和去重上下文，不进入最终 findingSelection 质量分。

初版资格采用“变更非平凡且有至少一个风险信号”，再按确定性 score 排序；同分按 file+hunk index。具体阈值由离线 full139 分布校准，不能凭 smoke 结果反复调。

### 3.3 初始预算

```jsonc
"candidateCompleteness": {
  "enabled": false,
  "maxRequests": 4,               // 每 pass/shard 初始生成请求；一 hunk 一请求
  "maxChars": 24000,              // 完整初始 user message
  "maxExistingCandidates": 8,
  "maxExistingCandidateChars": 6000,
  "maxIssuesPerHunk": 3
}
```

- 一 hunk 一请求，允许一个 hunk 返回多个独立缺陷；最多 4 个选中 hunk/pass。
- 同 hunk 全部已有 main candidates 必须完整进入 comparedTo 清单；数量或字符超预算就显式 skip，不截断、不省略。
- maxChars 是完整初始 user message 上限，超大 hunk 记 `input-cap`。
- repair candidates 不参与首轮选择或 existing prompt，只参与最终输出防撞。
- maxRequests 是逻辑生成单元上限；HTTP attempts、结构化重试和 verifier 请求单独审计，不冒充全链硬请求数。

## 4. 请求与回执契约

提示词只给本单元 hunk 和对应已有 candidates，不给整个 PR 的全量意见。

每请求只带一个 hunk。三种回执形态：

```json
{"kind":"additional-independent-issues","hunk":3,"issues":[{"rootCauseDifference":"已有 F001 讨论…；本项是独立…","comparedTo":["F001","F002"],"candidate":{"id":"CC-TMP1","severity":"P1","category":"可靠性","file":"…","line":123,"title":"…","description":"…","evidence":["…"],"rule":"…","confidence":0.8,"tips":{"review":"…","suggestion":"…","subcategory":"…"}}}]}
```

```json
{"kind":"no-additional-issue","hunk":3,"reason":"已逐项比较现有根因，未发现独立缺陷","comparedTo":["F001","F002"]}
```

```json
{"kind":"needs-context","hunk":3,"need":"需要确认哪个调用方/符号…","comparedTo":["F001","F002"]}
```

硬性约束：

- additional issues 为 1..maxIssuesPerHunk；空数组应改用 no-additional-issue。
- candidate.file 必须等于本单元文件；line 必须落在对应 hunk 新侧区间。
- `rootCauseDifference` 必须非空，明确指出与已有 candidates 的根因/失败路径差异。
- `comparedTo` 必须恰好覆盖本请求输入的全部 existing candidate ids，不允许未知 id。
- 不允许改写已有 candidate 来充当新增项。
- no-additional-issue 需要正面理由；“没看出其他问题”不合格。
- needs-context 只记录，不在本实验升级工具或改变 coverage 状态。
- 首轮不做缺失回执追问；缺失记 invalid/failed，由 smoke 判断 schema 是否可靠。

## 5. 去重、验证与 coverage 语义

每个单元顺序执行：

1. 回执结构、hunk、文件、行号、independence 校验；
2. candidate normalization；
3. 在验证前与 main + repair + 先前 CC findings 做现有精确/root-cause 去重，重复项不进入 verifier；
4. 只对 survivors 复用原 repair verifier，无工具、同模型、同 reject/fail-open 语义；最后仍跑 candidate gate 防御复核；
5. tips repair、genericReview、最终 accepted；
6. accepted finding 使用 CC 前缀并追加 coverage findingIds/source=`candidate-completeness`。

不改变原状态：

- no-additional-issue、needs-context、重复、验证拒绝、gate 拒绝都不会把原 hunk 改为其他状态；
- 原 hunk 仍是 candidate，保留原 main findingIds；
- 只有 CC accepted 才追加 findingIds/source。

首轮不修改现有 root-cause gate；若它误删真实兄弟缺陷，通过 raw CC 审计和补标观察，留作后续独立实验。

## 6. 配置、审计和用量

### 新配置

- `limits.coverage.candidateCompleteness.enabled` 默认 **false**。
- `config init`、`PiAgent.example.jsonc`、parser known-keys/范围校验同步。
- off 时配置之外零行为变化，audit 整键缺席。

### 新审计 `audit.candidateCompleteness`

汇总字段：

- eligibleHunks / selectedHunks / skippedByBudget / skippedByChars；
- requests / failedRequests / receiptHunks / omittedHunks / invalidReceipts；
- noAdditionalIssue / needsContextHunks；
- candidates / duplicateCandidates / acceptedFindings / rejectedCandidates；
- usage / verification。

逐 hunk：file/index/risk features/score/existingFindingIds/receipt/reason。
逐候选：完整 normalized candidate、hunk、independence、status、gate/verifier reason、verdict、最终 findingId。合法 raw candidates 包括被拒绝项，供离线 CC-only judge，避免重蹈 repair 理由未持久化的问题。

### 用量与聚合

- 生成复用 `coverage-repair` usage purpose/thinking off，验证复用 finding-verification；候选审计单独汇总 generation+verification usage。
- `token_usage_breakdown` 增加 candidate_completeness 或与现有 one-shot 总账明确相加，禁止漏计/双计。
- `review-run.ts` 聚合多分片审计；MR 片级 callback 仍在 pass 完成后触发，因此 CC accepted 可随本片正常流式上报。

## 7. 预计改动文件与测试

### 产品代码

- 新增 `packages/review-pi/src/run/candidate-completeness.ts` 和测试。
- `contracts/run.ts`：配置对应 audit、逐 hunk/候选记录。
- `contracts/coverage.ts`：CandidateSource 增加 completeness。
- `shared/config-limits.ts`、`shared/config.ts`、`PiAgent.example.jsonc`。
- `review-pass.ts`：独立调用点；`review-run.ts`：多片聚合。
- 必要的用量汇总/CLI breakdown 与研究导出脚本。

### 最小测试

1. 规划器只选 main candidate；排除 no-issue/unresolved/rejected/not-reached/repair-only。
2. 风险排序和装箱确定性；请求/hunk/字符上限含 existing candidates；超大 hunk 不越界。
3. 每 hunk 唯一回执；文件/行号/independence/重复 kind 校验。
4. no-additional/needs-context/拒绝项不改 coverage；accepted 才追加 source/findingIds。
5. main+repair+先前 CC 去重；verifier transport/parse 失败语义与 repair 一致。
6. repo/skill-only 不调用；off 时 audit 缺席、replay 6/6、原 repair 测试全过。
7. 多片 audit/usage 聚合无漏计双计；配置非法值 fail fast。
8. raw rejected candidates 完整落审计，可直接生成 CC-only judge 输入。

## 8. 离线规划门（先不烧模型）

实现纯规划器后，对 shadow full139 三轮和 RQ-27-mech12 重放：

- eligible/selected/skipped 分布，逐 PR p50/p90/max；
- requests、hunkChars、existingCandidatesChars、renderedChars p50/p95/max；
- existing candidates truncated 和 oversized hunk 比例；
- mech12 每 PR 实际选中单元清单。

只有在预算可解释、mech12 有足够覆盖且不是全 hunk 无差别重扫时才进入真实 smoke。若调阈值，只依据全体规划分布，不依据 judge 结果。

## 9. 真实 smoke：同代码 off/on 双臂

### 数据集：RQ-27-mech12（12 PR / 148 GT）

漏报富集 8 个：FreeCAD 870d/e596、gemini-cli 77ea、ComfyUI 4dcd、typescript-go 892b、appwrite 710b、opencv 79af、svelte 4bf。
对照 4 个：codex 8c95（召回已全/过输出）、ComfyUI 0bb（重复根因）、langflow 6239（稳定对照）、langflow b1cb（无 main candidate，不应触发）。

这是机制富集诊断集，不用于外推全量效应。

### 配置

同一构建、同一配置，仅 `candidateCompleteness.enabled=false/true` 不同：

- reviewer `tencent/deepseek-v4.1-flash`；judge `deepseek-v4-pro`；
- testFiles.skip=true、confidence.min=0、rejectPolicy=shadow；
- 继承最近 shadow 配置的 verification pack 32k、repair 12/36k/12、lite auto、repair tools=false；
- CC 每 pass 4 个初始请求（一 hunk 一请求）/ 24k user message；existing≤8 条/6000 字符，生成 thinking off；
- review 并发 6，顺序跑 off 再 on，避免内存叠加；中断按 5 分钟后减并发续跑；
- judge 4 并发并重试至 0 connection error。

渲染配置和 run 产物只放 work，不提交密钥。

### 执行

1. off/on 各 fresh 1 轮；旧基线只作参考，不作因果对照。
2. 对 off/on 的 reviews_all 做完整 AACR judge。
3. 对 treatment 的全部合法 raw CC candidates（含 verifier rejected）做 CC-only judge。
4. 固定 treatment 输出做“有 CC / 移除 CC”反事实，按原 judge 顺序重算新命中。
5. 汇总 CC 实际 audit usage 与全 run delta，分开报告。

## 10. 冒烟指标与进入全量的工程门

### 有效性门

- off replay/单测零漂移；on 无未捕获异常；
- 请求成功率 ≥90%，无 schema 候选爆炸；
- 所有 CC candidate 都可追溯 hunk/independence/verdict/最终状态。

### 产出与价值门

- 至少 5 条 accepted 非重复 CC findings，分布在至少 3 个 PR；否则先看 raw judge，区分“没生成”与“验证器拒绝”，不直接全量。
- 固定 treatment 反事实至少新增 2 个独有 GT，才自动建议进入 benchmark 全量验证；若 0 但人工复核认为非 GT 意见有明显产品价值，需单独讨论，不能宣称 recall 有效。
- raw duplicate 比例、accepted/rejected 各自 judge P、验证器拒绝价值全部报告；若生成有价值但 verifier 大量误拒，停止并转 RQ-11，不在 RQ-27 内加工具/改验证器。

### 成本门

- CC audit token、每 accepted/每独有 GT 成本必须可算。
- CC 直接增量超过 on run 10% 时不自动进入全量，先收紧规划器；单轮端到端 B 不作为 go/no-go。

这些是工程筛门，不是对全量效果的统计结论。

## 11. 全量验证（仅 smoke 通过后）

- 同构建 off/on，full139 各 3 轮，off r1→on r1→off r2→on r2…交替；10 并发，限流按既有 8/5 降档等待策略。
- judge 0 error；每轮同时保留 CC-only 和固定输出反事实。
- 报告 P/R/B/F0.5、findings/hits/covered、CC 直接 P/独有 GT、3/3 与仅一轮覆盖 GT、token/time、PR 配对 bootstrap。
- 默认转正至少要求 R/B 有跨轮一致收益、P 不越过预先约定非劣边界、稳定性不恶化且 token 代价可接受；否则保留默认 off。
