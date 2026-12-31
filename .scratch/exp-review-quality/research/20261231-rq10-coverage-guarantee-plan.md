# RQ-10 覆盖保障方案：基于 coverageRepair 扩展（2026-12-31）

状态：方案定稿，待实施；取代 `20261229-file-coverage-budget-plan.md` 的 fileCoverage 自报 + 检查点/预算重构路线。

## 1. 问题与旧方案的缺陷

### 当前默认机制的问题

- `coverage.repair.enabled` 默认 **false**：生产默认配置下没有任何覆盖保障机制。
- Phase 5 主检视只输出 `candidates`，没有 hunk 级回执义务；模型可以声称"看过了"但无法证明。
- `fileCoverage` 即使打开也只是模型自报 `reviewed/skipped`，不产生 hunk 级证据，不回填账本。
- 结果：大量 hunk 从未被检视，且没有机制发现这一点。

### 旧方案（20261229）的缺陷

旧方案基于 fileCoverage 自报 + 软检查点 + 工具预算重构，存在：

1. **fileCoverage 自报不可信**：模型说"reviewed"不代表真的看了每个 hunk，且不回填账本。
2. **检查点/预算重构过于复杂**：阶段池、文件保底、probe 池、硬门禁等概念多，实现风险高，且与覆盖保障的核心目标（每个 hunk 有回执）关系间接。
3. **没有解决"被拒候选"的语义**：566 个被验证器拒绝的候选对应的 hunk 仍被标 `not-reached`，混淆了"没检视"和"检视了但未采纳"。

### 离线分析的关键发现

2026-12-31 离线重放官方 flash full139 三轮：

- 现有 `coverageRepair` 已经发送了 **4304/4502 hunk（95.6%）**，覆盖 3324 个。
- 剩余 `not-reached` 1178 个，分解为：
  - **repair-cap 198**（16.8%）：预算上限导致未发送。
  - **no-signal 838**（71.1%）：已发送但模型省略/无有效回执。
  - **budget 无回执 142**（12.1%）：已发送但工具预算标记后无回执。
- 补漏候选 633 个，**拒绝 566 个（89.4%）**，这些被拒候选对应的 hunk 仍被标 `not-reached`。
- 补漏+验证 token 4.55M，占三轮 run 总 token 84.66M 的 **5.4%**。

**结论：现有 coverageRepair 已经是正确的 hunk 级回执机制，问题是默认关闭、有上限、回执语义不完整、口径混乱。不需要重新设计机制，只需要扩展它。**

## 2. 新方案核心原则

**主检视负责发现，补漏负责兜底证明。**

- 主检视 Phase 5 继续输出 `candidates`，不增加 hunk 级回执义务（避免增加主检视成本）。
- 补漏作为唯一的 hunk 级回执来源，确保每个未覆盖 hunk 都被发送、都有有效回执。
- 不确定的 hunk 显式标记，不勉强给判断。

## 3. 具体设计

### 3.1 默认开启 coverageRepair

- `limits.coverage.repair.enabled` 默认改为 `true`。
- `limits.coverage.repair.maxRequests` 取消硬上限，或改为按未覆盖 hunk 数动态计算（`ceil(uncoveredHunks / 12)`）。
- `limits.coverage.repair.maxChars` 保持 36000。

**成本**：补漏开启约 +5.4% run token；取消 cap 后约 +0.2% run token（离线仿真）。

### 3.2 纯文本规则筛掉"明显简单"的 hunk

**不使用 AST**（当前符号工具只支持 Java/TS/JS/Python/Go/C/C++，Rust/C#/PHP 等不支持）。

只用跨语言通用的纯文本规则：

- 纯空白/缩进变化（diff 中只有空格变化）。
- 纯注释修改（`//`、`#`、`/* */`、`<!-- -->` 等常见注释符）。

规则覆盖不了的 hunk 直接发给模型判断，**不勉强分类**。预计筛掉 **10–20%** 的 hunk，节省约 0.5–1% run token。

### 3.3 严格回执语义

补漏模型对剩余 hunk 必须且只能给出一条回执：

- **no-issue**：hunk 正文本身就足够判断安全（纯格式、重命名、等价重构、新增纯函数等）。
- **candidate**：hunk 正文直接显示问题。
- **needs-context**：hunk 正文不够判断，需要查某个文件/符号/调用方。

**no-issue 门槛提高**：只有在 hunk 正文本身就足够判断安全时才允许说 no-issue。需要猜、需要假设、需要看其他文件的，必须说 needs-context。

**缺失处理**：首轮省略/无效回执的 hunk，在同一单元内追问一次，只重发缺失 hunk。追问后仍缺失的标 `uncovered`。

### 3.4 needs-context 升级路径（独立上下文，带工具）

needs-context 的 hunk 进入**独立会话**（不复用主检视完整上下文，避免成本爆炸）：

- 带 hunk 正文 + 主检视 candidate 列表（避免重复报）。
- 可选带主检视 Phase 4 上下文摘要。
- 允许调用工具：`get_file`、`search_code`、`get_symbol`、`find_references`。
- **预算限制**：最多 3 次工具调用，每次结果 ≤2000 字符，最多 2 个外部文件。
- 查完后给出最终判断：no-issue 或 candidate。
- 查完后仍无法判断：标 **unresolved**，不勉强。

**为什么独立上下文**：主检视上下文可能 50k–240k token，每个 needs-context hunk 都带这么长会成本爆炸。独立上下文只带 hunk 正文 + 工具结果，成本可控。

### 3.5 candidate-rejected 口径修正

补漏候选被验证器拒绝时，对应 hunk 标记为 `candidate-rejected`（已检视、未采纳），**不再计入 `not-reached`**。

- `candidate-rejected` 与 `no-issue` 都算"已覆盖"。
- 纯审计口径修改，零成本。

### 3.6 预算收口

| 情况 | 收口方式 |
|---|---|
| 3 次工具用完，能判断 | 正常给 no-issue 或 candidate |
| 3 次用完，不能判断 | 标 **unresolved**，记录原因 |
| 工具调用被拒绝 | 记录原因，能判断就判断，不能判断标 unresolved |
| 模型一直要求更多工具 | 3 次后不再给，必须基于已有信息收口 |

**核心原则：不勉强给判断。不确定就标 unresolved，不标 no-issue（误判风险），不标 candidate（误报风险）。**

## 4. 覆盖状态

| 状态 | 含义 | 算已检视？ |
|---|---|---|
| `candidate` | 主检视或补漏采纳的候选 | 是 |
| `candidate-rejected` | 补漏候选被验证器拒绝 | 是（未采纳） |
| `no-issue` | 补漏回执确认无问题 | 是 |
| `needs-context` | 补漏回执需要更多上下文 | 进入升级 |
| `unresolved` | 升级后仍无法判断 | 显式标记 |
| `uncovered(cause)` | 补漏失败/预算耗尽 | 显式标记 |

**不存在静默的 `not-reached`**。每个 hunk 都有确定状态。

## 5. 成本估算

| 项目 | 相对 run 总 token | 依据 |
|---|---|---|
| 补漏开启 | +5.4% | 三轮实测 |
| 取消 repair-cap | +0.2% | 离线仿真 |
| 严格回执语义 | +1.4% | target12 实测（补漏自身 +25.4%） |
| needs-context 升级 | +1.5–2% | 估算（假设 15% hunk 需要升级，每个约 2000 token） |
| 验证器工作量下降 | −0.5–1% | 估算（needs-context 减少勉强 candidate） |
| **总计** | **+7–9%** | 相对当前默认 repair 关闭 |

**相对 repair 已开启的实验配置**：+3–5% run token。

## 6. 与旧方案的关系

| 旧方案模块 | 新方案处理 |
|---|---|
| fileCoverage 自报契约 | **废弃**。不产生 hunk 级证据，且与补漏重复。可保留为兼容配置，但不参与覆盖统计。 |
| 软检查点 + 硬门禁 | **不采用**。与覆盖保障的核心目标关系间接，实现复杂。 |
| 工具预算重构 | **简化**。只给 needs-context 升级配独立小预算（3 次调用），不重构主检视预算。 |
| 审计字段 | **保留并扩展**。新增 `candidate-rejected`、`needs-context`、`unresolved` 状态。 |

## 7. 实施步骤

1. **默认开启 repair**：`enabled=true`，`maxRequests` 取消或动态化。
2. **口径修正**：`candidate-rejected` 不计入 `not-reached`。
3. **严格回执语义**：推广 target12 已验证的禁止省略 + 缺失追问逻辑。
4. **纯文本规则**：实现纯空白/纯注释识别，筛掉简单 hunk。
5. **needs-context 升级**：新增回执类型，独立会话，带工具，预算收口。
6. **验证**：target12 多轮实测，确认 `uncovered` 接近 0、`candidate-rejected` 正确分类、成本在 +7–9% 范围内。

## 8. 验收标准

- `uncovered` hunk 占比接近 0（除明确的预算/失败原因）。
- `candidate-rejected` 正确分类，不再混入 `not-reached`。
- `needs-context` 升级后，`unresolved` 比例可接受（显式暴露，不静默）。
- 补漏+验证 token 增量在 +7–9% run token 范围内。
- P/R/B 不低于当前基线。
- 每个配置至少三轮验证。
