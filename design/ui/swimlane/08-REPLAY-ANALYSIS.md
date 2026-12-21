# 08 回放视图（08-replay-compare）业务分析与改进报告

日期：2026-12-19
范围：仅 `08-replay-compare.html` 及其 `_build/normalize.js` / `_build/runtime.js` / `_build/build-data.js` 数据链路；其他 01–07 候选方案不在本轮范围。
数据源：`D:\Project\ReviewAgent-pi\.claude\worktrees\exp-session-swimlane\design\ui\swimlane\`（PR 2 片会话、Repo 2 组会话、`pr-final-result.json`）。

> **实现状态更新（2026-12-21）**：本文第 0–5 节保留 2026-12-19 的分析结论与改进建议；当前 08 页面及仓库模板已补上：原始 JSONL 无损内嵌（gzip+base64）与按事件查看/导出、`finalResult` 从 `snapshot` 派生、门控 input/output JSON、最终结果回放终点与帮助说明、动态单位与门控模式文案、展开泳道时左侧会话名常显。仓库内模板 `packages/review-pi/assets/session-replay.html` 随 `review-pi export --html` 生成 `runs/<taskId>_session.html`。仍待完成：全局原始 JSONL 行浏览器/搜索、React 迁移、MCP/one-shot/失败路径样本覆盖。

## 0. 结论先行

08 已经是一个可用的「回放骨架」：能切换 PR 分片 / Repo 分组、回放各泳道、展开主会话与两条 Skill 子会话、查看 LLM 请求摘要/响应/工具入参结果、查看部分门控事件与最终发现，并能打开/拖入外部 JSONL。

但它目前仍是**有损摘要视图**，不是「任何开发都能在页面上分析完整调用过程且不丢数据」的分析器：

1. **规范化层丢数据**：原始 JSONL 行被丢弃；完整 `wireBody`、完整 assistant / 继承消息、`meta.config`、session `info` 原貌、完整 `snapshot.reviewsAll/reviewsEval/tips`、未知/未建模事件均未保留；自定义打开 JSONL 与内置样本走同一有损 `normalizeRows`，因此页面里的“载入原始 JSONL 后可查看完整内容”实际拿不到。
2. **门控没有按「工具」建模**：门控事件只带汇总输出；输入 findings / tips / 配置 / 逐条命中明细不在事件里，08 多处靠 `finalResult` 与快照差集推导（页面自己也标注“事件本身不带…推导”）。这就是“门禁应该看作工具，输入哪些 JSON 输出哪些 JSON”的核心缺口。
3. **最终结果依赖外部注入**：`normalize.js` 不会从统一会话的 `snapshot` 生成完整 `finalResult`；只有 `build-data.js` 给 PR 手工附加 `pr-final-result.json`。自定义载入 PR JSONL、或 Repo 样本时，`tips` / `reviewsEval` / `gate` 明细则缺失。Repo 原始会话的 `snapshot` 本身也没有 `reviewsAll/reviewsEval/tips` 明细（仅外部 `reviews_*.json` 有），单文件自包含尚未闭环。
4. **回放没有把最终结果作为时间线终点**：当前磁盘版本已经有 `finalCard` 和 `finalResult`（你提到缺失的 11 条最终发现，在当前版本的内置 PR 样本里已能看到；可能在核对后页面已更新），但它只是时间线下方一张常驻卡片，播放头走到末尾不会触发「通过门禁后的最终结果」，也没有把“候选 → 证据/抑制/过滤 → 最终 findings/tips”作为回放终点事实展示。
5. **若干业务关联靠启发式**：`llm.attempt` 与请求按时间戳匹配、工具归属通过消息回溯、Skill 继承消息按 role/index/ts 去重；并发场景有误配风险。MCP、one-shot、compare 视图也缺少完整支持/样本验证。

**建议方向**：以原始 JSONL 为唯一真源（无损保留 + 原始事件查看）；门控按工具契约记录完整 `input` / `output` JSON；统一从 `snapshot` 派生最终结果并作为回放终点；再在 08 现有视觉/布局上迭代交互，最后按 React 工程形态落地。

---

## 1. 当前工程与页面现状

### 1.1 工程形态（与目标的冲突）

- OpenDesign 项目目录下**没有** `package.json`、`DESIGN.md`、`README.md`；只有 `design/session-swimlane-demos/` 下的静态单文件 HTML + `_build/*.js` + `_build/samples.json`。
- 08 是单文件零依赖 HTML：CSS / JS / 内嵌 `window.__SAMPLES__` 全部在 `08-replay-compare.html` 中；`_build/normalize.js` 与 `runtime.js` 会被 `build-data.js` 注入进 HTML。
- 目标写的是 React，但当前栈是 vanilla JS 静态页，存在工程栈冲突。可选路线：
  - **A（推荐用于“可迭代分析工具”）**：迁移到 `D:\Project\ReviewAgent-pi\.claude\worktrees\exp-session-swimlane\design\ui\` 下建 Vite + React 工程，直接 `fetch` 同目录/上级的原始 JSONL 文件（避免把 17 MB 原始数据塞进每个 HTML），保留 08 的视觉布局与交互语义。
  - **B（最小改动）**：继续在 OpenDesign 静态 HTML 上迭代，只改 `_build` 生成链路和 08 页面；保持双击可离线打开，但原始数据需内嵌或内联压缩，单文件会明显变大。
- 注意：`08-replay-compare.html` 头部视图切换代码已移除（`$('#v-cmp').hidden = true`），实际只显示回放视图；`v-cmp` 对比 DOM 保留但不可见。如果保留 "Replay & Compare" 名称，需要重新确认对比是否是本阶段目标。

### 1.2 当前数据链路

```
原始 session-*.jsonl
  → build-data.js parseJsonlText
  → normalizeRows(rows)  // 有损规范化
  → samples.json / 内嵌 window.__SAMPLES__
  → 08 页面渲染
```

- `build-data.js` 仅在 PR 样本上额外读取 `pr-final-result.json` 并挂到 `sample.finalResult`。
- 页面「打开 session 文件…」/ 拖入文件时调用 `runtime.loadText()` → `parseJsonlText()` → `normalizeRows()`，**不会**附加 `finalResult`，也没有保留原始 rows。

---

## 2. 已经支持展示的内容（逐项核对当前代码）

### 2.1 样本与执行单元

- 内置两个规范化样本：PR（2 片，`shard-1/2`）与 Repo（2 组，`group-g001-native-src / group-g002-web-src`）。
- 顶部样本条可切内置样本、打开本地 JSONL、拖拽载入（外部文件进入 `EXTRA`）。**但外部文件目前是摘要视图，见 §4。**
- 单元选择器（分片 / 分组）；每个单元保留独立播放头 `uNow`。
- 时间线按 `ts` 定位，单元内可按 `slot` / `shard` / `group` / `attempt` 查看；Repo 组 Attempt 列表归一化（`attemptList`）存在于单元数据中（当前 08 时间线主要按单组展开，attempt 级细分未重点呈现）。
- 缩放（按钮 / Ctrl+滚轮）、适应宽度、拖拽播放头、框选放大、Shift+滚轮横向滚动、展开/收起全部会话。

### 2.2 泳道与事件

- 主会话 lane + 每个 Skill 一条子 lane；支持展开子泳道：
  - **阶段**：`phase.start` 分段（Repo 样本无 `phase.start` 时由 `llm.request.phase` 推导并标注）。
  - **模型**：`llm.request` 对应 `llm.response` 的条块；`llm.attempt` 失败/重试以标记显示。
  - **检视工具 / 通用工具 / MCP 工具**：`tool.call/tool.result` 汇成工具块；按名字分 `review.*`、通用、`mcp.*`；无 MCP 时明确展示“未启用 MCP”占位。
  - **Skill 子会话**：`skill.start/end` 带状块（无事件时按 `site=skill` 的 LLM 推导并标注）；Skill 内工具可回溯归属到 Skill lane。
  - **消息**：按 lane 画消息刻度；Skill 继承自主会话的上下文前缀默认折叠，可展开为空心副本。
  - **门控 / 数据流**：`GATE_TITLES` 覆盖 17 类事件（`generic.suppress`、`tips.filter`、`severity.filter`、`evidence.check`、`coverage.update/repair`、`skill.merge`、`candidate.reject/normalize`、`path.repair`、`budget.skip`、`shard.truncate`、`filter.summary/file`、`skip`、`mcp.call/result`）→ 时间线门控行 + 详情显示。
- 点击事件 / 消息进入右侧抽屉；支持固定消息（pin）、当前事件提示条、相关调用高亮与关联跳转（LLM ↔ assistant 消息、toolCall ↔ toolResult、下一轮 LLM、继承副本）。

### 2.3 详情抽屉能力

- **LLM 调用**：
  - 输入：解析 `wireBody.messages` / `payload.messages`，展示消息总数/角色计数；首次请求只取末尾 ≤2 条 user 消息，后续轮次只取相对上一轮新增的 user/tool/system 消息；工具定义仅名字/参数个数/截断 46 字的描述；显示 `wireBody` 字符总数。
  - 输出：由 `message`（按 `messageId`）恢复的 assistant 思考（thinking）、正文（text）、toolCalls（完整 args 字符串），可展开全文；工具结果通过 `toolResult` 消息关联；展示 finish/usage/attempts。
- **工具调用**：
  - 入参：从发起它的 assistant 消息的 `toolCall` 块恢复；结果：从对应 `toolResult` 消息恢复全文（`pvPre` 支持“查看全文”）。
  - 时间线使用 `span.start` → `tool.result` 的起止时间。
- **门控**：
  - 有专门的推导型展示：`evidence.check`、`generic.suppress`、`tips.filter`、`severity.filter`、`coverage.update`、`skill.merge` 展示“输入/输出”两块；其他门控落入通用 `payload` 键值展开；`coverage.update` 展示逐文件/hunk/候选 hunk 映射。
  - **但这些都是从事件 payload + `finalResult` 推导，不是事件自身携带的完整输入/输出**（页面 note 已明确说明）。
- **消息（pin）**：system / user 可看完整正文；toolResult 可看完整正文；assistant 输出通过对应 LLM 的 `out` 查看；继承副本标注来源。
- **最终结果卡片**（当前版本）：
  - 使用 `S.finalResult`（仅内置 PR 有）或回退 `S.findings`（snapshot.findings）。
  - 汇总 chips：最终 findings 数/严重级分布、呈现 tips 数/文件组、调用计数、门控汇总（证据核对、通用抑制、tips/严重级过滤）。
  - 三个 Tab：最终发现（按严重级筛选，点击看描述/证据/建议）、按文件 Tips（7 个文件组、10 条 tips 全文可展开）、门禁核对（汇总表 + 按片表）。
- **样本对比视图**：`v-cmp` 代码保留（指标/KPI、时间线、单元表、发现对比、详情侧栏），但**目前隐藏不可见**。

### 2.4 已验证的基线检查

当前 `_build/check.js`、`_build/smoke.js` 均已通过（08 页面脚本语法、DOM id、init 冒烟 OK）。但这两项只验证“能跑”，不验证数据无损或业务正确性。

---

## 3. 当前缺失 / 不满足诉求的地方

### 3.1 数据完整性（核心，P0）

| 原始数据 | 当前规范化行为 | 影响 |
| --- | --- | --- |
| 原始 JSONL 行 / 未知事件 | `normalizeRows` 只保留建模字段，原 row 全部丢弃；不在 `GATE_TITLES` 的事件（如 `run.start`、`shard.plan`、`pass.start/end`、`group.*`、`attempt.*`、`model.fallback`、未来新增事件）没有原始事件查看入口 | 用户无法“不丢数据”地分析完整调用过程；无法排查未知事件/新事件；文件与页面事实不完全一致 |
| `meta` | `config` 快照丢弃；`repo` 只留 path/cwd；`generatedBy` 保留；`model` 只留 id/baseUrl | 无法在页面查看生效配置、限流/模型/提示配置来源 |
| `session.info` | 只留 tokens/cost/outcome/title/agent/time；`location` 等原字段丢弃 | 会话元信息不完整 |
| `llm.request.wireBody` / `messages` / `tools` | 只保留输入摘要 `io`：首次仅末尾 ≤2 条 user 原文，后续仅新增 user/tool/system；assistant 历史、system、其他内容不保留；工具定义描述截断 46 字、参数仅数量；`wireBody` 本体不保留 | **无法在页面上查看某个请求实际发送了什么**；“载入原始 JSONL 后可查看”目前不成立，因为 `loadText` 同样调用有损 `normalizeRows` |
| `message`（AgentMessage） | 所有消息仅留 120 字 `preview`；仅非继承的 user/system 保留 `full`、toolResult 保留 `resultText`；assistant 只通过 `llm.out` 间接保留；继承副本只留 preview/block 摘要；非当前 LLM 关联的 assistant 消息可能完全丢正文 | 无法完整审计对话/上下文；继承上下文内容不完整；消息预算/上下文分析不可做 |
| `tool.call/tool.result` | 规范化后工具对象只有摘要，入参/结果靠 assistant/toolResult 消息 + 时间戳 2 秒窗口回溯归属；原始事件无 callId/真实 skill session 归属（按注释，tool.* 的 `sessionId` 常是单元主会话） | 并发 Skill / 主会话同时调工具时归属可能错；事件与消息的精确对应依赖启发式 |
| `llm.attempt` | 规范化只保留部分字段并靠 site/skill/unit/时间窗匹配到请求；原始 `llm.attempt` 缺 `sessionId`/`requestKey` 等强关联键（需核对实现，当前样本按 `requestId` 在 review-pass 中附加，但跨 site/skill 仍需启发式） | 并发请求重试可能挂错 LLM；重试链分析不精确 |
| 门控事件 `payload` | 大多数只有汇总输出；请见 §3.2 | 无法回答“这条 finding/tip 是哪一步被哪个规则/证据检查留下/丢弃” |
| `snapshot.reviewsAll` / `reviewsEval` / `tips` | normalizer 只留 `reviewsAllCount` / `tipsCount` / `evalFiles` 计数；完整明细不保留。仅 PR 内置样本通过 `build-data.js` 从外部 `pr-final-result.json` 手工注入 `finalResult` | 自定义载入任意 PR JSONL 时丢失 tips / eval / reviewsAll 明细；Repo 样本没有 `finalResult`；页面最终结果不可泛化 |
| `snapshot`（Repo 形状） | 只保留 counts/coverage/groups/outputs 等；原始 Repo `snapshot` 本身（`repo-review-result.json`）没有 `reviewsAll/reviewsEval/tips` 明细，只有外部 `reviews_*.json` 有 | **Repo 会话文件本身不自包含最终 tips/评估结果**，需要修改会话生成或补齐 snapshot |
| `mcp.call/result` | `GATE_TITLES` 收录，但无专门配对/IO 展示；原始 MCP 事件无 `sessionId/shard/group`，normalizer 会落到第一个 unit 的主 lane，可能错归到 `shard-1` | MCP 开启时记录可能错位；无法按 MCP 工具调用链分析请求/响应；本次样本无 MCP，无法验收 |
| one-shot LLM | 原始有 `llm.request/response`（site/purpose 可能不同）；normalizer 对 `site !== main` 的 lane 逻辑默认按 `skill` 拼接，可能生成 `:skill:null` lane；one-shot 完整响应字段未专门映射 | 补漏/最终格式化等一次性调用分析不完整（本样本未触发，但真实大 MR 会出现） |
| `run.start` / `shard.plan` / `pass.*` / `group.*` / `attempt.*` | 只作为派生 unit/phase 的原料，不以原始事件形式完整展示；`shard.plan` 的 boundary/lite、`pass` 的 span 详情、`run.end` error 等未在 08 时间线直接呈现 | 整个调用过程的生命周期/预算/计划/并发执行不完整可见 |
| `snapshot.outputs` / `run.end` | 只保留部分 outputs；`run.end` 只用于状态摘要（08 页未见显眼状态/错误展示） | 失败/中断/跳过排查信息不足 |

### 3.2 门控建模缺口（用户明确指出的点，P0）

按「门控应该看作工具：输入哪些 JSON、输出哪些 JSON」标准，目前会话事件与 UI 都没有做到：

| 门控 | 当前事件 payload（实际） | 缺失的输入 JSON | 缺失的输出 JSON / 明细 |
| --- | --- | --- | --- |
| `evidence.check` | `{mode, checked, grounded, unverified, unverifiable, dropped}` 汇总 | 输入 findings 列表（或 id + evidence 内容）、核对配置（mode/minMatchChars）、文件文本定位目标 | 每条 finding 的核对结果（grounded/unverified/unverifiable、命中片段/原因）；当前 08 甚至靠分片 findings 列表推测“核对对象” |
| `generic.suppress` | `{policy, dropped, bySeverity, byCategory}` | 输入 findings 列表（id/severity/category/title）、规则策略 | 逐条 kept/suppressed 列表及命中规则；当前 08 用最终 findings 与 tips 差集反推，依赖 PR `finalResult`，Repo/自定义失效 |
| `tips.filter` | `{minConfidence, droppedTips}` | 输入 tips 列表（id/confidence）、阈值 | 逐条被丢弃 tips id / 保留 tips 列表；当前只显示计数 |
| `severity.filter` | `{minSeverity, droppedTips}` | 输入 tips 列表、阈值 | 逐条被丢弃 tips id / 保留列表 |
| `skill.merge` | `{round, skill, status, requestCount, toolCallCount, candidateCount, mergedCount}` | 主候选 + Skill 候选集合、合并策略、去重键 | 合并/丢弃候选 id、最终保留结果、冲突原因 |
| `coverage.update` / `coverage.repair` | 逐 hunk 覆盖账本（较完整） | 输入 diff hunk 分母、finding/source 映射 | 已有账本；但 `normalize.js` 会把 payload 压成 `compactCoverage`，原始 payload 不保留 |
| `candidate.reject` / `candidate.normalize` | 单条 reject：`stage/reason` + `candidateId`；normalize：字段摘要 | 原始候选完整对象、阶段输入（裁决/已产出集合/scope/evidence） | 拦截/归一化后的对象、完整输出；当前通用门控展示只展开 payload 键值 |
| `path.repair` | repair 对象摘要 | 原路径 + 候选路径集合/规则 | 修复前后完整映射（部分已有） |
| `budget.skip` | retrieval/toolBudget 摘要 | 请求预算、已用、候选工具调用 | 被跳过操作清单/原因明细 |
| `filter.file` / `filter.summary` | 逐文件 reason / 汇总 | 输入 diff 文件块与过滤配置 | 被过滤文件内容/字符数/规则命中（现有仅 reason） |
| `shard.truncate` / `shard.plan` | 截取记录 / 分片概要 | 原始文件块、预算、分片算法输入 | 保留/截取 hunk 全量映射、截断前后内容 |
| `mcp.call/result` | call: `{tool, arguments}`；result: `{tool, ok, reason?, responseText?, durationMs}`（原始 session 已有较完整数据） | 已有 arguments 全量 | 当前 UI 没有专门 MCP 输入/输出渲染/配对；normalizer 归属有风险；样本未启用无法验收 |

**根因**：当前运行时在 `review-pass.ts` 的 `emitAuditEvents` 只把审计汇总（audit summary）投影成事件，真正的门控函数入参/出参（`applyCandidateGate`、`filterGenericSuggestions`、`summarizeTipsFilter` 等）没有被记录。

### 3.3 08 回放视图层面的缺口（P0/P1）

1. **最终结果未成为回放终点**：
   - `finalCard` 常驻在时间线下方，不受播放头状态影响；播放头到最后一个 event 后不会自动聚焦/展开“最终结果”。
   - 08 的 live bar 一直显示总 findings（`S.findings.length`），不是“已通过门控累计产出”；门控漏斗（候选 → 证据核对 → 通用抑制 → tips/严重级过滤 → 最终 findings/tips）没有以时间线节点 + 最终汇总的连贯故事展示。
   - 当前内置 PR 有 `finalResult` 时能看到 11 条；但自定义载入 PR JSONL 时 `finalResult` 不存在（normalize 不生成），最终卡片退化为仅 `snapshot.findings`，tips/门控汇总丢失。**你反馈的 08 不展示“通过门禁后最终发现 11 条”，在当前磁盘版本里内置 PR 已能看到，但一旦换样本/载入文件就复现缺失**，根本修复应做在数据链路而不是页面补丁。
2. **缺少原始 JSON 查看器**：
   - 当前抽屉展示的是加工后的输入/输出/摘要；没有“原始事件 JSON”“原始 wireBody”“完整 message 原文”的可展开查看/复制/下载。对于未知事件/字段完全没有入口。
3. **缺数据完整性提示**：
   - 当前页面不标识哪些信息是原始事实、哪些是推导（除了个别文案）；用户在 08 上分析时会误把推导当原始记录。
4. **缺少全局搜索/过滤/事件表**：
   - 08 只有泳道时间线 + 点击抽屉；无法按 `kind`/`sessionId`/`file`/`requestKey`/`group` 过滤或搜索完整事件流，排查大量事件低效。
5. **MCP / one-shot / 失败路径**：
   - MCP 仅占位；one-shot 未展示；失败/跳过/重试完整链路展示不足；无样本覆盖这些路径。
6. **对比视图被隐藏**：
   - 页面叫 replay-compare，但 `v-cmp` 恒定 hidden；若后续需要跨样本对比，要明确是否恢复。
7. **数据模型无法泛化**：
   - `finalResult` 依赖外部 JSON 文件而非统一会话本身；应该由 `snapshot` 自动生成，并对 PR/Repo 统一形状（或明确区分并都提供完整结果）。
8. **前端工程栈**：当前不是 React；需要决定迁移/保留策略；如按目标 React，建议把数据模型与渲染分开，直接加载完整 JSONL，避免单 HTML 内嵌重复数据。

---

## 4. 改进方案（按优先级）

### P0-1：无损数据层（“不丢任何数据”）

**短期（静态 HTML 也能做）**：
- `normalizeRows` 返回结果新增：
  - `rawRows` / `rawBySeq`（或按需保留完整原始 event/session/message；对于内置样本可保留完整原始行或只保留完整关键大字段）。
  - 完整 `snapshot`（至少 `findings`、`reviewsAll`、`reviewsEval`、`tips`、`coverage`、`usage`、`counts`、`outputs`）。
  - 每个 `llm` 保留原始 `wireBody` / `messages` / `tools`（或引用 raw seq，按需解析）；去掉“首请求只留末 2 条 user / 工具描述截断”的限制；至少提供“完整原始请求”查看。
  - 所有 `message` 保留完整内容（assistant/toolResult/继承/系统/用户）；继承副本也保留原文或明确引用主会话原消息。
  - 保留 `meta.config`、完整 `session.info`、`run.start/plan/pass/end/group/attempt` 原始事件、未知事件（不静默丢弃）。
- 任何 item/event 详情抽屉增加 **“原始 JSON”** Tab：显示该事件/消息/会话对应的原始 JSONL 行（pretty print、复制、下载）；UI 明确区分 `original` 与 `derived`。
- 自定义载入 JSONL 与内置样本走同一无损模型；`loadText` 不再丢弃 raw rows。

**长期（会话格式/运行时）**：
- Repo 会话 `snapshot` 补齐 `reviewsAll/reviewsEval/tips`（或统一增加最终结果对象），避免 PR 自包含、Repo 不自包含。
- 可把统一会话的 `snapshot` 扩展为统一 `result` 形状（PR/Repo 都包含完整 findings + tips/eval + gates），并在 `run.end`/deliver 事件中保留最终上报载荷。

### P0-2：门控按“工具”建模（统一输入/输出 JSON）

建议把每个门控作为一次同步的“工具式节点”，在**原始事件中**记录完整 `input` 与 `output`（保留原有 `kind` 兼容或新增统一 `gate` 事件；推荐二者兼容：保留现有 `kind`/汇总字段供旧消费者，同时新增 `payload.input` / `payload.output` 或顶层 `input`/`output`）：

```json
{
  "type": "event",
  "kind": "generic.suppress",
  "seq": 536,
  "ts": 1797653269906,
  "sessionId": "session-...",
  "shard": 1,
  "input": {
    "findings": [{ "id": "F001", "severity": "P2", "category": "可维护", "title": "..." }],
    "policy": { "suppress": { "rules": [{ "severities": ["P3"], "categories": ["可读性"] }] } }
  },
  "output": {
    "kept": ["F001", "..."],
    "suppressed": ["F0xx"],
    "dropped": 1,
    "bySeverity": { "P3": 1 },
    "byCategory": { "可测试性": 1 }
  }
}
```

各门控的输入/输出契约建议（最小必要集合）：

- `lint/diff filter`: input `{files:[{path, chars, block}], filters:{...}}` → output `{keptFiles, droppedFiles:[{path,reason,chars}]}`
- `shard.plan`: input `{files/chars, split limits, boundary}` → output `{shards:[{index,files,chars}], truncated?}`
- `candidate.gate/normalize/reject`: input `{candidates, verdicts, emittedKeys, scope, evidence config}` → output `{findings, rejections, emittedKeys}`
- `evidence.check`: input `{findings:[{id,file,line,evidence}], config:{mode,minMatchChars}, repoSnapshotSide}` → output `{results:[{id,status,checkedEntries,matchedEntries}], counts, droppedIds}`
- `generic.suppress`: input `{findings:[{id,severity,category}], policy}` → output `{kept, suppressed:[{id,severity,category,rule}]}`
- `tips.filter`: input `{tips:[{id,confidence}], minConfidence}` → output `{kept, dropped:[{id,confidence}]}`
- `severity.filter`: input `{tips:[{id,severity}], minSeverity}` → output `{kept, dropped:[{id,severity}]}`
- `coverage.update/repair`: input `{diffHunks, findings, sources}` → output `{coverageLedger}`（已有完整账本）
- `skill.merge`: input `{mainFindings, skillCandidates:[...], policy}` → output `{merged, dropped/duplicates, finalOrder}`
- `path.repair`: input `{findings, repoFiles/scope}` → output `{repairs:[...], updatedFindings}`
- `budget.skip`: input `{budget, requests}` → output `{allowed, skipped:[{tool,reason}]}`
- `model.fallback`: input `{models, probes}` → output `{selected, fallback}`
- MCP `mcp.call/result`: 建议统一为工具式 `mcp.call`（input `{tool, arguments}`）/ `mcp.result`（output `{ok, reason, responseText, durationMs}`），并补 `sessionId/requestKey/callId` 或独立 `mcp` lane；08 详情按工具输入/输出展示。

UI 中每个门控节点统一为“门控工具”抽屉：左侧 `input` JSON、右侧 `output` JSON、可展开/复制/查看原始事件；**禁止用差集/推断冒充原始输入输出**（如保留推导必须显式标注 `derived` 与推导规则）。

### P0-3：最终结果作为回放终点

- 从统一会话 `snapshot` 直接派生 `finalResult`（不依赖外部 `pr-final-result.json`）；PR/Repo 都生成统一结构：
  - `findings`、`tips`（按文件分组）、`reviewsEval`、`reviewsAll`、`gates`（各门控的输入/输出摘要或事件引用）、`counts`。
- 回放播放头到达/越过最后一个事件（或 `run.end`）时：
  - 时间线在末尾出现明确的 `snapshot / 最终结果` 节点（可点击）；
  - 自动高亮/展开“最终结果”面板，展示 `通过门禁后最终发现 11 个问题（P2 7 / P3 4）`、`呈现 tips 10 条 / 7 组`、每个门控丢弃/保留数；
  - 展开链条：候选 → evidence check → generic.suppress → tips/severity filter → final findings/tips，每一步可点入门控工具的 input/output JSON；
  - 支持点击 finding 看描述/证据/tips，点击 tip 看按文件分组。
- 修复 `normalize.js` 的 snapshot 字段保留与 `finalResult` 生成；修复 Repo 会话缺少 tips/eval 明细的缺口。

### P1：完整调用链与准确性

- `llm.attempt` 在原始事件中补齐 `sessionId`/`requestKey`/`requestId`/`spanId`（若尚未有），normalizer 不再按时间戳猜；`tool.call/result` 增加 `callId`、真实拥有者 `sessionId`（含 Skill），与消息块精确对应。
- 区分 `tool`（Agent 工具）、`gate`（同步门控）、`mcp`（外部接口上报）、`one-shot`（非 Agent LLM 调用）；one-shot 按 `site/purpose` 建模独立类型/泳道，保留完整响应。
- MCP：建立 `mcp.call` ↔ `mcp.result` 配对（tool + 顺序/ID），归属全局运行 lane 而非第一个 shard；提供输入/输出渲染。
- 生命周期事件 `run.start/shard.plan/pass.start/end/group.start/end/attempt.start/end/run.end` 可点击查看原始 JSON 与关键字段；失败/跳过/重试链路可视化。
- 消息完整展示：支持非 assistant 全文、assistant thinking/text/toolCall、toolResult；继承副本明确来源与完整原文可看。
- 添加全局事件表/搜索/过滤（kind、session、skill、file、phase、requestKey、group、status），支持从事件跳到时间线节点。

### P2：工程与交互

- React 落地建议：在 `design/ui` 下建 Vite + React（保留 `design/ui/swimlane` 数据目录，直接用 `fetch` 读原始 JSONL / pr-final-result.json）；数据模型层先实现无损 `RawSession` + 视图投影（normalized view），把 08 的回放组件、详情抽屉、最终结果面板拆成 React 组件；保留现有视觉样式与交互。
- 如果必须保持 OpenDesign 单文件静态可离线打开：用同一无损模型生成数据，避免把 raw 抛物面截断；可用压缩/懒加载或内置完整 JSONL 分片。
- 明确 compare 视图是否保留/恢复；当前页面名与隐藏行为不一致。

---

## 5. 下一步建议（实施顺序）

1. **先改数据管道**：`normalize.js` 无损化 + `finalResult` 从 `snapshot` 派生 + `build-data.js` 重新生成 samples；验证自定义打开 PR JSONL 与内置 PR 结果一致、Repo 也能展示完整结果。
2. **补门控 input/output JSON**：先选定 schema（建议原事件 `kind` 兼容 + `input`/`output` 完整字段；或 `gate.call`/`gate.result` 统一事件），改 `review-pass.ts`/门控调用点采集真实输入输出；若暂不能重跑所有样本，可在样例 generator 中对当前两个样本生成带 `input`/`output` 的版本，并在页面标注“样本补充/运行时待同步”，但长期必须由运行时真实产出。
3. **08 页面按“门控工具”抽屉 + 最终结果回放终点**改造，增加原始 JSON 查看、事件搜索与派生标注。
4. **补齐 MCP/one-shot/失败路径样本**并验证完整链路。
5. **决定 React 迁移位置**（推荐 worktree `design/ui`），再按现有视觉/布局移植 08 交互。

---

## 6. 运行与验证命令（当前静态页）

当前项目无 `package.json`，可直接在浏览器打开：

```powershell
# 打开 08 回放页（Windows）
start "" "C:\Users\Li\AppData\Roaming\Open Design\namespaces\release-stable-win\data\projects\ce7aca41-cb01-49ee-90a0-9c1c53a02117\design\session-swimlane-demos\08-replay-compare.html"
```

重建数据并注入页面（在 `design/session-swimlane-demos` 下）：

```bash
node _build/build-data.js   # 读取 design/ui/swimlane 的 JSONL + pr-final-result.json，刷新 samples.json 并注入 HTML
node _build/check.js        # 语法 / 占位符 / CSS / DOM id 检查
node _build/smoke.js        # Node 桩 DOM 初始化冒烟（含两个样本）
```

当前基线：`check.js` 与 `smoke.js` 均通过。
