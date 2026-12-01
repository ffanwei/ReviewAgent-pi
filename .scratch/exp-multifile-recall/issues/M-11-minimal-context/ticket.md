# M-11 最小充分上下文：diff-only 基线与 1-hop 契约上下文

- Status: `TODO`
- 优先级：P1（先验证 diff-only，再做 1-hop）
- 分支：`exp-multifile-recall`
- 讨论归档：[discussion.md](discussion.md)
- 文献分析：[`docs/design/代码检视上下文工程-文献与实证分析.md`](../../../../docs/design/代码检视上下文工程-文献与实证分析.md)
- 关联：M-01 / M-03 / M-04 / M-06 / M-07 / M-08 / M-09 / M-10；
  `docs/design/ReviewAgent Token 优化方案——以 20~30% Token 成本达到通用 Agent 检视效果.md` §7；
  `bench/aacr-bench-v2/ocr/full/size-summary-2026-11-22.md`

## 0. 交接摘要

**不要先建代码图谱。** 先验证两件事：

1. **diff-only 是否真的不差于当前默认**（用户报告过一次“repo 路径给错、只能看 diff，成绩反而更高”，需要用同 91 条、同 judge、3 轮复现）；
2. 如果 diff-only 成立，再做 **“契约变更触发的 1-hop 上下文”**：只给直接调用方/被调方/类型定义，不给全文件、不做全仓搜索。

现有工具已经能拿到 1-hop 邻居，但**不能自动判断“哪些是必要上下文”并注入 prompt**；缺的是一层 `context-planner`，不是图数据库。

## 1. 结论

### 1.1 91 条最佳结果 vs OCR

| 运行 | P | R | B | covered GT | 非缓存 token | 总 token | 耗时 |
|---|---:|---:|---:|---:|---:|---:|---:|
| **v3（质量最佳）** | **38.1** | 24.5 | **29.8** | 144 / 588 | **6.89M** | 53.10M | 24,734s |
| M-01（性价比最佳） | 39.6 | 22.3 | 28.5 | 131 / 588 | **4.62M** | 54.40M | 17,491s |
| M-10（最新，No-Go） | 34.9 | 23.6 | 28.2 | 139 / 588 | 7.64M | 67.28M | 29,380s |
| **OCR** | 31.3 | **36.9** | **33.9** | **217 / 588** | 29.81M | 198.67M | 26,891s |

- v3 距 OCR **−4.1pp B**，但非缓存只有 OCR 的 **23%**、总 token 27%、耗时 92%；每 covered GT 成本 47.8k vs 137.4k（35%）。
- 我们 precision 更高（v3 38.1 vs OCR 31.3），差距全在 recall（24.5 vs 36.9）。
- 分档：小 diff（<50KB）v3 **B 36.8 vs OCR 34.5**，已经反超；大 diff（≥50KB）v3 **26.1 vs 33.6**，差距 7.5pp，主要缺 recall（20.7 vs 36.3）。
- OCR 的 4.1pp 不便宜：多 22.9M 非缓存、边际约 314k/GT；折成 B 是 5.6M 非缓存 / +1pp。

> v3 是历史最佳全量基线，不是当前默认；M-01 才是当前默认口径。v3 与 OCR 使用同一 judge / 同一 91 条交集；M-10 是 11-28 同日重评，只作参考。

### 1.2 现有实验的教训

- **M-03 文件/语义分组**：能提 recall，但 precision 抵消；11–20 稳定回退；成本 3.3–3.9×。No-Go。
- **M-04 hunk 回执 / no-issue**：no-issue 埋 GT；逐 hunk 枚举不解决判断问题。No-Go。
- **M-06 not-reached top-K**：选择有信号（AUC 0.744），但检出率只有 10.7%。No-Go。
- **M-07 Phase 5 内联复核**：34 条 B −0.8pp、P −4.7pp；目标覆盖 67% 但检出率 9.4%。No-Go。
- **M-08 同会话 + 工具 + no-issue**：10 条 smoke B +4.3pp，但 no-issue 埋掉 36.2% 的 GT。No-Go。
- **M-09 hunk-only 证伪器**：严格 unsafe 3/19 且不对齐 GT；宽口径误判 71.5%。No-Go。
- **M-10 6–10 路由 + repair**：B 28.2 vs 同日 M-01 30.2；repair 2.40M 非缓存，隔离只贡献 13 GT，其中仅 5 条是 M-01 没覆盖的新增 GT。No-Go。

共同结论：**“再加一轮、再给更多上下文、再补 no-issue”都不是杠杆；瓶颈是 hunk 进入判断后的判断力，以及上下文是否“因果必要”。**

### 1.3 多文件退化的既有归因

- 86.8% 的 hunk 没有产生 candidate；62.8% 的漏检 GT 落在 no-candidate hunk。
- candidate hunk 的 GT recall 40.1%；not-reached hunk 只有 5.9%。
- “文件从未被打开”只解释 14.9% 的漏检；11+ 文件时约 31%。
- **37.0% 的漏检 GT 已经在 candidate hunk 里**——“看到区域但判断错”。
- 反事实：只补未读文件约 +2.6pp；把 not-reached hunk 都变成 candidate 约 +14pp；两者同时约 +16.6pp。

所以：**先解决“进入判断”，再用 1-hop 上下文解决“判断时缺契约事实”；不要用全仓上下文解决注意力问题。**

## 2. 为什么“纯 diff 可能更好”

用户报告：有一次 `--repo` 路径给错，只能看 diff，成绩反而比使用源码高。单次事故不能当结论，但有四个结构性原因：

1. **评分/GT 是 diff-local 的**：AACR 的 GT 是 PR 评论，基本落在变更行；judge 是文件级语义匹配。源码会让模型去报“仓库里本来就有”的问题、未变更文件的问题——判分里都是 FP；diff-only 强制锚定本次变更。
2. **源码是噪声源，不是证据源**：仓库自己的 Phase 2 实验（VUL4J 30 案 × 3 rep）：
   - A（零工具，纯 diff）recall **0.5008**，C（全仓注入 + 7 工具）recall **0.1341**；
   - B（diff + 确定性预取）F1 **0.5763** > C 0.5712，token 49.9k vs 706.5k（C 的 7%）；
   - 文档原话：“全仓注入的边际信息收益为负……上下文重组成噪声源而非证据源。”
   - 注意作用域：该实验是 Java 单语言、≤10 文件、单缺陷 MR；AACR 91 条更大、多语言，需另测。
3. **注意力/轮次被摊薄**：多文件时工具/文件从 22.6 掉到 2.1；源码探索消耗轮次，模型容易“读文件—找上下文—浅判断”。diff-only 没有退路，只能把预算花在变更本身。
4. **读最终源码会“看见结果、看不见变化”**：直接读变更后的完整函数容易觉得自洽；diff 把“改了什么”摆在眼前，更容易发现契约破坏。

## 3. 当前工具能力边界

| 能力 | 现状 | 结论 |
|---|---|---|
| hunk → 变更符号 | `analysis/changed-symbols.ts` `resolveChangedFileSymbols` | ✅ 能 |
| 符号签名 / 参数 / 返回类型 | `CodeSymbol` 有 `params` / `returnType` / `modifiers` | ✅ 能（无 throws / nullability / 所有权） |
| 直接调用方 | `findReferenceSites` 返回 file:line、`enclosing` 符号链、行文本；可过滤声明处 | ✅ 能，名字级 |
| 直接被调方 | `analysis/call-chain.ts` 的 `calleesOf` 返回名字 + file:line | ✅ 能，名字级 |
| 只取 1-hop | `limits.micro.callChainHops=1` | ✅ 能 |
| 调用方签名 | `ReferenceSite.enclosing` 已带调用方的 `CodeSymbol` | ✅ 能直接渲染 |
| 被调方签名 | `CalleeSite` 只有名字/行号，需要再查 symbol index | ⚠️ 要拼一下 |
| 调用点是否用了变更参数/返回值/异常 | 只有行文本，没有参数级 AST/数据流 | ❌ 不能直接做，要新逻辑 |
| 判断“契约是否变了” | 有当前符号签名，没有 old/new 签名 diff | ⚠️ 部分，需要补 |
| 自动注入到 prompt | 工具全是模型按需调用，没有 planner | ❌ 不能，需要新模块 |
| 重载/override/动态派发 | 名字级匹配，无类型解析 | ❌ 已知限制 |
| 语言覆盖 | Java / TS-JS / Python / Go / C-C++ 有 extractor；C#/Rust/PHP 没有 | ⚠️ 部分 |

工具使用数据（M-01 91 条）：`get_file` 1,177 次；`search_code` 878；`get_symbol` 116（52 例）；`find_references` 104（49 例）；**`get_call_chain` 9 次（9 例，0.39%）**。M-10 也类似（15 次 / 0.74%）。能力存在，但几乎不用。

## 4. 推荐方案

### 4.1 第一步：M-11a diff-only 91 条 A/B（先验证事故）

**目的**：把“纯 diff 更好”从事故变成可复现结论。

- 不靠“repo 路径错”模拟；加显式 `diff-only` 模式：隐藏 repo 工具、跳过 `loadRepoContext`，而不是让工具报错浪费轮次。
- 同 91 条、同 judge、3 轮、成对比较。
- 主指标：B；次指标：covered GT、非缓存 token、工具调用、未变更文件上的意见占比、大 diff 分档 B/R。

**门禁**：
- B 不比当前默认低超过 1pp（或 bootstrap 下界 > −1pp）；
- 非缓存 ≤ 当前默认的 60%；
- covered GT 不比当前默认低超过 5 条；
- 大 diff B 不比当前默认低超过 2pp。

**如果通过**：产品化 `minimal` 模式，用于 small/medium MR；大 diff 仍走源码/定向上下文。
**如果不通过**：不做 diff-only 默认；直接进 M-11b。

### 4.2 第二步：M-11b 契约触发的 1-hop 上下文

**目的**：只补“diff 信息不足”的契约事实，不补全仓。

**触发条件**（按变更语义，不按 GT 类别）：
- 函数/方法签名、返回值、异常、空值、所有权、副作用变化；
- 调用方也在 diff 里，或变更是公开 API；
- 数据/字段/配置默认值变化，且存在直接消费者。

**注入内容**：
- 变更 hunk ±10 行；
- 所在函数签名；
- 1-hop 调用方：调用方签名 + 调用点行（含传参）；
- 1-hop 被调方：签名 + 调用点行；
- 类型/配置：定义 + 直接使用点；
- **不给完整文件、不做全仓搜索、默认不做 2-hop。**

**实现**：复用 `changed-symbols` + `reference-sites` + `call-chain`；确定性排序、字符封顶（8–12k）、每条带 `reason`；缓存稳定。

**门禁**：
- 34 条 6+ 文件子集，成对 3 轮；
- B +≥1.5pp，或 covered GT +≥5；
- P 回退 ≤2pp；
- 非缓存 +≤15%；
- 大 diff recall +≥3pp；
- 触发精确率：附加项中“真的改变了判断”的比例 ≥30%（人工抽检或反事实抽检）。

### 4.3 第三波（M-11b 通过后再考虑）

- **M-12 变更切片分组**：按“变更符号 + 1-hop 引用”聚类，不按文件数分组；只对 11+ 文件。M-03 的文件/语义分组已失败，换因果耦合维度。
- **M-13 diff-first 生成 + 窄验证**：Pass 1 diff-only 高召回生成候选；Pass 2 只对候选做 1-hop 验证；不做 no-issue 账本。

### 4.4 可选：两遍结合（diff-only → context → 合并）

**可行，但不要“两遍全量 + 原样 union”。** 分支已有证据表明：naive 追加 findings 的边际 GT 很低——M-04 Stage 2 +7 findings 只 +1 GT；Stage 3 +17 只 +3；M-10 repair +24 findings 只有 5 条基线没有的 GT。两遍结合必须分工，不是简单并集。

#### 分工

- **Pass A（diff-only，全量）**：只给 diff，负责局部变更的高召回/高精度。
- **Pass B（context，窄口径）**：只跑两类目标：
  1. Pass A 没有出候选、且变更类型属于 contract/data/control/resource 的 hunk（补漏）；
  2. Pass A 出了候选但置信度低/证据含糊的 hunk（验证）。
- Pass B 只附 1-hop 契约上下文；**不做 no-issue 账本，不做全仓搜索**。

#### 合并规则

1. 先用现有 `finding-key.ts` 做内容键 + 同根因键（±5 行 + title/rule 相似度）去重。
2. **A∩B（两遍都报）**：保留，confidence 小幅提升（如 +0.05~0.1），视为高置信。
3. **A-only**：保留；这是 diff-only 的主输出。
4. **B-only**：必须有契约事实证据（调用方传参/返回值/异常/类型/配置）并通过 Evidence Gate，且每例 cap（如 ≤3 条）；否则丢弃。
5. 不做“两遍投票”（只有两票，平票无意义）；不引入第三次 LLM 仲裁，除非前两步证明有稳定冲突。

#### 四种合并形态的取舍

| 形态 | 召回 | 精度 | 成本 | 判断 |
|---|---|---|---|---|
| 原始 union | ↑↑ | ↓↓ | 2× | 预计失败：M-04/M-10 的追加边际 GT 很低 |
| intersection | ↓ | ↑↑ | 2× | 只适合 precision 优先；会丢 recall |
| A 生成 + B 验证 | =/↓ | ↑ | +20~40% | 若 A 的 recall 已经高，这是最优 |
| A + B 只补契约漏检 | ↑ | ↓ 少量 | +20~40% | 若 A 在大 diff/契约变更上漏得多，这是候选 |

#### 先决条件

先跑 M-11a，拿到 diff-only 与当前默认的**互补性**：

- A-only 覆盖的 GT、B-only 覆盖的 GT、两者都覆盖的 GT；
- B-only findings 的 marginal precision；
- 大 diff / 契约变更 hunk 上 A 的漏检率。

再决定走哪条：

- **A recall 高、precision 低** → A 生成 + B 验证（cascade）。
- **A 在契约/大 diff 上 recall 低** → A + B 只补契约漏检（union with evidence）。
- **A 与 B 覆盖高度重叠** → 两遍不值得，回到单遍 + 1-hop 注入。

#### 门禁

- Union B ≥ A-only +1.5pp，或 covered GT +≥5；
- P 回退 ≤2pp（相对 A-only）；
- B-only 的 marginal precision ≥25–30%；
- 总非缓存 ≤ 当前默认（diff-only 便宜，两遍仍可能更省）；
- 1–5 档不回退。

## 5. “必要上下文”的判定算法

核心定义：**必要上下文 = 去掉它，某条候选的结论会变；只起确认作用、不改变判断的，都不算。**

```text
for each hunk:
  sym = enclosingSymbol(hunk)
  change = classify(hunk, sym)   // contract/data/control/resource/concurrency/local
  if change == local: attach([]); continue

  ctx = []
  if change.contract:
    ctx += callers(sym, hop=1, filter=usesChangedSignatureOrReturn)
    ctx += callees(sym, hop=1, filter=behaviorReferencedByChange)
  if change.data:
    ctx += definition(changedTypeOrConfig)
    ctx += directUsages(changedTypeOrConfig, hop=1)
  if change.control or change.resource:
    ctx += callers(sym, hop=1, filter=errorOrResourcePath)
    ctx += exits(enclosingFunction)

  ctx = rank(ctx, by=directUseOfChangedSymbol, sameFile, sameModule)
  ctx = cap(ctx, maxCallers=5, maxCallees=3, maxChars=8k)
  attach(ctx, reason=perItem)
```

**结论相关性过滤**：上下文项必须包含“契约冲突”之一（null/类型/异常/默认值/所有权/调用方预期）；否则丢弃。

**歧义处理**：同名声明超过阈值（现有 `CALL_CHAIN_MAX_DECLARATIONS=8`）就跳过或要求 `file` 收窄；宁可少给，不要给错。

## 6. 实现落点

| 文件 / 模块 | 作用 |
|---|---|
| `packages/review-pi/src/analysis/context-plan.ts`（新增） | 纯 planner：变更分类、1-hop 选择、排序、封顶、reason |
| `packages/review-pi/src/analysis/changed-symbols.ts` | 复用 `resolveChangedFileSymbols`；可能需要导出 old/new 签名 diff 的辅助 |
| `packages/review-pi/src/analysis/reference-sites.ts` | 复用 `findReferenceSites`；过滤 `isDeclaration` |
| `packages/review-pi/src/analysis/call-chain.ts` | 复用 callers/callees；`calleesOf` 目前私有，可能需要导出或轻量重构 |
| `packages/review-pi/src/analysis/symbols.ts` | 复用 `CodeSymbol` 的 params/returnType；契约分类需要新增字段或 diff 解析 |
| `packages/review-pi/src/run/review-pass.ts` | 注入点：pass 消息 / Phase 5 brief；按 hunk 或按 pass 去重 |
| `packages/review-pi/src/contracts/run.ts` | 审计 `contextPlan`：triggers / items / chars / reason |
| `packages/review-pi/src/shared/config-limits.ts` | `limits.context.*` 开关与上限；默认 off |
| `packages/review-pi/src/run/review-run.test.ts` | 全链测试：diff-only 模式、1-hop 注入、审计键 |

配置示意（名字可调整）：

```jsonc
"limits": {
  "context": {
    "mode": "default",          // default | diff-only | diff+onehop
    "oneHop": {
      "enabled": false,
      "maxCallers": 5,
      "maxCallees": 3,
      "maxChars": 12000
    }
  }
}
```

## 7. 验收门槛汇总

| 阶段 | 数据 | 主门禁 | 次门禁 |
|---|---|---|---|
| M-11a diff-only | 91 / 3 轮 | B 不比默认低 >1pp | 非缓存 ≤60%；covered 不比默认低 >5；大 diff B 不比默认低 >2pp |
| M-11b Stage 0 | 50–100 漏检 GT | 1-hop 必需占比 ≥15–20%，否则停 | — |
| M-11b Stage 1 | 10 smoke | 触发精确率 ≥30% | 非缓存 +≤15% |
| M-11b Stage 2 | 34 成对 / 3 轮 | B +≥1.5pp 或 covered +≥5 | P −≤2pp；非缓存 +≤15%；大 diff R +≥3pp |

## 8. 风险与反例

- **单次事故不是证据**：diff-only 可能只是 judge/run 波动；必须 3 轮 + 成对 + CI。
- **名字级误连**：重载/override/同名函数会产生错边；宁可跳过，不要猜。
- **参数相关性弱**：第一版只能靠行文本启发式，无法做参数级数据流；触发精确率可能不高。
- **语言覆盖有限**：C#/Rust/PHP 没有 extractor；AACR 91 条包含这些语言，不能声称全语言可用。
- **base/head 快照错位**：`resolveChangedFileSymbols` 用旧侧 span 与当前索引求交；repo 停在 head 时可能错位。契约 diff 优先从 diff 新旧行解析，或显式用 base 快照。
- **上下文预算是双刃剑**：给多了会回到“注意力摊薄”；必须严格封顶、按需触发。
- **缓存/前缀稳定性**：逐 hunk 注入会改变前缀；要评估 cache break 与成本。
- **不要用错 repo 路径做实验**：工具报错会污染行为；用显式 diff-only 模式。

## 9. 不要做

- 不建全量代码图谱 / 图数据库。
- 不再做 no-issue / 覆盖回执（M-04/M-08/M-09 已失败）。
- 不全局开 repair（M-10 已证明是昂贵保险）。
- 不再跑文件/语义分组（M-03 已失败）；换“变更切片”才值得。
- 不要从一次 diff-only 事故直接得出“源码没用”的产品结论。

## 10. 交接清单

1. 读本票 + `docs/design/代码检视上下文工程-文献与实证分析.md` + `docs/design/ReviewAgent Token 优化方案…md` §7 + `bench/aacr-bench-v2/ocr/full/size-summary-2026-11-22.md` + `bench/experiments/2026-11-23-m01/cause-analysis.md`。
2. 实现显式 diff-only 模式（不改默认），跑 91 条 A/B，3 轮 judge，成对 bootstrap。
3. 更新本票「结果」与 `discussion.md`；如果通过，再开 M-11b。
4. M-11b 先做 Stage 0 零模型标注；再 10 条 smoke；再 34 条成对。
5. 全部结论写回 `map.md` / `实验方案与结果.md`；提交前跑 `pnpm typecheck` + `pnpm test`。

## 11. 开放问题

- diff-only 在 AACR 91 条上是否真的不差？还是只在小 diff / VUL4J 域成立？
- 契约变更如何跨语言检测？从 diff 新旧行解析签名，还是用 base 快照建双符号索引？
- “必要”如何测量？人工标注、反事实重跑、还是 judge 代理？成本多高？
- 上下文按 hunk 注入还是按 pass 注入？分片/分组时如何去重？
- 先支持哪些语言？Java/TS/Python/Go/C++ 全做，还是先 Java/TS？
- 触发精确率低时，是收紧触发器，还是让模型做一次窄工具调用？
