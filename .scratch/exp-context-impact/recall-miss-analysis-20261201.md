# 召回缺口归因：OCR 能召回、matched-108 未覆盖的 GT

- **日期**：2026-12-01
- **基准实验**：`bench/experiments/2026-12-01-noextra-think-matched-108/`（prior 配置 + 五类关思考，3 轮判官，108 条 / 676 GT）
- **对照**：OCR 108（91 条 3 轮 + missing17 单轮修正判官）
- **审计**：`evaluation/results/iterF91-108/reviewpi/20261201-noextra-think-matched-108/.reviewpi/tasks/**/audit/*.json`
- **复算脚本**：`.scratch/exp-context-impact/analyze_recall_miss.py`
- **口径**：OCR 覆盖 = 91 条 3 轮中 ≥2 轮匹配，或 missing17 单轮匹配；我方言 = matched-108 3 轮均未匹配（any-round miss），排除判官单轮噪声。

## 0. 一句话结论

**OCR 能召回、我们没覆盖的 121 条 GT 里，51% 是「hunk 没有产生任何候选」的漏检，32% 是「候选落在同一 hunk 但报成了别的问题」，17% 是 repair 明确判为 no-issue。**
**不是文件级拦截**（121 条所在文件全部在我们的 diff 范围内，0 条被 excludeGlobs / maxFiles / 文件过滤挡掉）；**提示词禁止只解释其中约 20%**（测试缺失、文档/注释/命名/格式）；输出层 `genericReview` 确实会丢意见，但判官读的是 `reviews_all.json`，所以它不是这 121 条的 benchmark 原因，只影响产品最终展示。

## 1. 覆盖矩阵（676 GT）

| | 我方覆盖 | 我方未覆盖 | 合计 |
|---|---:|---:|---:|
| **OCR 覆盖** | 134 | **121** | 255 |
| **OCR 未覆盖** | 42 | 379 | 421 |
| 合计 | 176 | 500 | 676 |

- OCR 覆盖 255 / 676 = **37.7%**；我方 any-round 覆盖 176 / 676 = **26.0%**（3 轮平均 R 25.0%，对应 169.3 条）。
- 121 条 = OCR 覆盖的 **47.5%**，也是我方 500 条漏检的 **24.2%**。
- 另有 **379 条两边都没覆盖**（56.1%），是比「追平 OCR」更大的盲区，但不属于本次「OCR 能召回而我们漏掉」的问题。

## 2. 121 条的原因分布

| 原因 | 数量 | 占比 | 说明 |
|---|---:|---:|---|
| **漏检：hunk 未产生候选（文件已读）** | 46 | 38.0% | 文件行被 `get_file` 覆盖，但该 hunk 没有 candidate / no-issue 信号 |
| **判断/选择偏：同 hunk 报了别的问题** | 39 | 32.2% | hunk 已有候选，但候选是另一个问题；判官理由明确写「generated discusses X, ref discusses Y」 |
| **误判无问题：repair 判 no-issue** | 20 | 16.5% | repair 明确给出 no-issue 理由（如「纯类型包装、无运行时风险」） |
| **漏检：文件从未读** | 11 | 9.1% | `toolCallLog` 没有该文件的 `get_file` |
| **漏检：文件读过但 hunk 未读** | 5 | 4.1% | 读过该文件，但行范围未覆盖 GT hunk |
| **文件级拦截（不在 diff 范围）** | **0** | 0% | 121 条所在文件全部在 coverage 账本中 |
| **候选与 GT 同文件但不同 hunk** | 0 | 0% | — |
| **候选存在但无生成意见** | 0 | 0% | — |

合并口径：

- **漏检（无候选）62 条 = 51.2%**（46 + 11 + 5）；
- **候选判断/选择偏 39 条 = 32.2%**；
- **no-issue 误判 20 条 = 16.5%**；
- **文件/输入层拦截 0 条**。

## 3. 原因 × GT 类型（多标签，关键词分类）

| 原因 | other | null | error | style/doc | perf | maint. | contract | resource | concurrency | security | test |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 未读文件 | 2 | 2 | 3 | 5 | 2 | 1 | 2 | 1 | 2 | 1 | 0 |
| 读了但 hunk 未产生候选 | 18 | 12 | 7 | 4 | 5 | 5 | 4 | 1 | 3 | 1 | 1 |
| 文件读、hunk 未读 | 1 | 1 | 0 | 0 | 3 | 1 | 1 | 0 | 0 | 0 | 0 |
| 同 hunk 报了别的问题 | 10 | 8 | 11 | 4 | 3 | 3 | 1 | 3 | 2 | 3 | 3 |
| repair no-issue | 3 | 7 | 4 | 5 | 4 | 2 | 2 | 5 | 1 | 1 | 2 |

要点：

- **漏检的主体不是「风格/文档」**：62 条里最多的是 other / null / error / perf，说明主要是真实缺陷没被枚举出来，而不是被范围纪律挡住。
- **同 hunk 报别的问题**里，null 8、error 11、resource 3、concurrency 2、security 3、contract 1，合计 28/39，属于「需要契约/类型/生命周期事实才能判断对」的类别——这正是 1-hop 上下文的目标域。
- **style/doc 18 + test 6 = 24 条（19.8%）** 直接落在系统提示明确禁止的类别。

## 4. 提示词禁止

系统提示（`packages/review-pi/src/loop/system-prompt.ts`）第 25 行明确：

> 只报**本次 diff 新增/修改行能直接支撑、且由本次变更引入或加重**的问题……
> **不要报“仓库里本来存在”的问题，也不要报测试缺失、文档/注释/命名/格式类建议。**

据此：

| 桶 | 提示词明确禁止（style/doc 或 test） | 占该桶 | 说明 |
|---|---:|---:|---|
| 同 hunk 报别的问题 | 7 / 39 | 17.9% | 同一 hunk 里优先报了真实缺陷，测试/风格类 GT 被跳过 |
| repair no-issue | 7 / 20 | 35.0% | 测试辅助、文档、命名类改动被判「无需报告」 |
| 读了但 hunk 未产生候选 | 5 / 46 | 10.9% | 风格/测试 hunk 没产生信号 |
| 未读文件 | 5 / 11 | 45.5% | 测试辅助文件最容易不读 |
| **合计** | **24 / 121** | **19.8%** | 这是关键词分类的下界；`pre-existing` 未在 GT 文本中出现关键词，未单列 |

另有 **12 条 maintainability**（derive Copy、去重、简化等）本身不在提示词禁止范围内，但会被 `limits.genericReview.suppress`（P3 + 可维护/可读性/可测试性）在**呈现层**抑制。

## 5. 「被拦截」的边界：输入层 0，输出层有但不影响本基准

- **输入层（文件/行范围）**：121 条所在文件全部在 `coverage.files` 中；`mrFilter.excludeGlobs`（lock / fixtures / snap）、`maxFiles=10`、`findingScope` 均未挡掉这 121 条的 hunk。**file-level 拦截 = 0。**
- **输出层**：108 条审计合计
  - `genericReview` 丢弃 **42 条**意见，涉及 **36 / 108** 个实例；
  - `severityFilter` / `tipsFilter` / `evidenceGrounding` 丢弃 **0**；
  - `rejections` 8 条（7 个实例）。

但结果 JSON 的 `review_output_source = review-pi/reviews_all.json`，**判官读的是全量 findings**，所以这 42 条被呈现层抑制的意见仍参与召回判定。**输出层抑制不是 121 条 benchmark 漏报的原因**；它是产品最终输出面的召回损失，需要单独度量。

## 6. 覆盖账本与 repair 的实际形态（108 条合计）

| hunk 状态 | 数量 | 占比 |
|---|---:|---:|
| candidate | 300 | 15.5% |
| no-issue | 618 | 31.8% |
| not-reached | 1,023 | **52.7%** |
| 合计 | 1,941 | 100% |

repair 合计：486 请求 / 送 1,031 hunk / 覆盖 690；no-issue 618、candidate 332、accepted 76、rejected 266、`skippedByBudget` **682**（这些 hunk 仍留在 not-reached）。

- repair 把大量 hunk 变成了 no-issue，但 accepted / candidates ≈ **76/332 = 22.9%**（字段口径以审计为准）；
- 仍有 **1,023 个 hunk not-reached**，repair 记录另有 682 个 hunk 因预算/排序被跳过；
- 所以「已经有 repair」不等于「每个 hunk 都被判断过」。

## 7. 代表性样例

**漏检（hunk 已读但无候选）**

- `ollama__ollama@b6002f6` `kvcache/encoder.go`：`batch.Positions.Ints()[...]` 的 panic / 语义变化
- `unionlabs__union@d840723` `voyager/modules/state/movement/src/main.rs`：Aptos 微秒时间戳被当作纳秒
- `cline__cline@ca7f02b` `settings-conversion.ts`：protobuf 字段名不一致

**同 hunk 报别的问题**

- `unionlabs__union@d840723` `lib/voyager-core/src/lib.rs`：GT 是 derive `Copy`/`Default`；我们报的是 `from_secs` 溢出回绕
- `unionlabs__union@d840723` `ethereum/src/main.rs`：GT 是 `.unwrap()` panic；我们报的是时间戳单位错误
- `google-gemini__gemini-cli@c6e6248` `integration-tests/test-helper.ts`：GT 是 setup 校验；我们报的是 runCommand 重复实现/错误事件

**repair no-issue**

- `immich-app__immich@5f47591` `database.ts`：类型逻辑强制可空；repair 判「纯类型包装，无运行时风险」
- `FreeCAD__FreeCAD@290bdc7` `EdgeWalker.cpp/.h`：默认构造只初始化部分成员；repair 判「已消除未初始化风险」
- `bluewave-labs__Checkmate@32b54dd` migration：缺错误处理；repair 判「安全的新增代码」

## 8. 对分支的含义

1. **召回的主要杠杆是候选覆盖，不是更多上下文。** 62 / 121（51%）的 GT 所在 hunk 根本没产生候选；给这些 hunk 补 1-hop 上下文也不会被使用。需要的是「每个 hunk 至少产生 candidate 或结构化 no-issue」，但要避免重跑 M-04/M-08/M-09 那种全量 no-issue（已证明埋 GT）。
2. **1-hop 上下文的目标域是「同 hunk 报别的问题」里的 28 条契约/空值/错误/资源/并发类。** C-03 的 Stage 0 应优先标注这 28 条，而不是全量 34 条。判官理由已经显示：我们看到区域后，报的是另一个具体问题，缺的是单位/签名/调用方契约事实。
3. **C-01（diff-only）不是召回手段。** 它提升 precision / 降成本；去掉工具可能让 11 条「未读文件」更糟。C-01 与召回目标应分开验收。
4. **提示词禁止是产品口径问题，不是上下文问题。** 24 条（19.8%）测试/文档/命名/格式类 GT 若要召回，必须放宽系统提示或改变产品定位，会牺牲 precision 和噪声纪律；建议单独评审，不混入 C-03。
5. **输出层 genericReview 丢了 42 条意见**（36/108 实例）。benchmark 用 `reviews_all` 不受影响，但产品最终 tips 会少 42 条；如果目标是产品召回，需要另做一次「suppressed findings 的 GT 命中率」评估。
6. **仍有 379 条两边都没覆盖**（56.1%）。追平 OCR 不等于解决召回；这条更大的盲区需要单独取样标注。

## 9. 限制

1. GT 类型为关键词多标签分类，只作方向；`pre-existing` 未识别出。
2. `not-reached` 只表示没有 candidate / no-issue 信号，不能区分「模型看过但没信号」与「完全没看」；`hunk_read` 只证明文件行被取回，不证明模型注意力覆盖。
3. 121 条依赖 judge：OCR 用 91 条 3 轮多数 + missing17 单轮；我方用 3 轮 any-miss。改用 any/any 时为 132 条，方向不变。
4. 「同 hunk 报别的问题」的 39 条依据判官理由判断为不同关注点，未逐条人工复核；可能有少量判官假阴性。
5. matched-108 是单次生成 + 3 轮判官，<2pp 的效应仍受生成噪声影响；本分析是原因归因，不是效应量。
6. 判官读 `reviews_all.json`，因此输出层抑制不影响本分析；但产品面结论不能直接外推。

## 10. 复算

```bash
PYTHONIOENCODING=utf-8 python .scratch/exp-context-impact/analyze_recall_miss.py
```

脚本读取本地 benchmark 结果（`D:/Project/bench/aacr-bench/evaluation/results/...`），不修改任何数据。
