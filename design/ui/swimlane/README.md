# 检视会话泳道前端交接说明（Unified Review Session）

本目录交接 **统一检视会话（Unified Review Session，ADR-0156）** 的真实运行产物，供 `opendesign` 设计检视过程泳道/时间线前端使用。这里只有数据与说明，不包含前端实现，也不包含任何模型密钥。

## 1. 交接文件

| 文件 | 说明 | 大小 / 行数 |
| --- | --- | --- |
| `pr-sharded-session.jsonl` | PR 分片检视：真实提交 `902b81c` 的源码 diff，2 片并行；加载流程 Skill `ocr-code-review`（`--skill`）与规则 Skill `general-code-review`（`--rule-skill`） | 13.3 MB / 763 行 |
| `repo-2group-session.jsonl` | Repo 全仓检视：`packages/review-pi/testdata/repos/large-mr`，2 组（`g001-native-src`、`g002-web-src`）；同样加载上述两条 Skill | 3.9 MB / 306 行 |
| `pr-final-result.json` | 从 PR 统一会话的 `snapshot` 抽取的页面可直接内嵌的完整结果：`findings`（11）、`reviewsAll`（全量 11）、`reviewsEval`（7 组）、`tips`（7 组 / 10 条），以及按片/汇总的门禁统计（证据核对、抑制、过滤） | 约 100 KB |
| `manifest.json` | 两份样本的机器可读摘要：meta、事件种类计数、session 列表、snapshot/run.end 概要 | 小文件 |

来源路径（工作区 `.cache`，已复制为上面的文件名）：

- PR：`.cache/session-swimlane-run/tasks/live-sharded-pr-fixed/runs/session-20261219_040433_890.jsonl`
- Repo：`.cache/session-swimlane-run/tasks/live-repo-2g-fixed/runs/session-20261219_040436_947.jsonl`

两份文件均为**真实模型调用**产出，已验证：

- `seq` 从 `0` 开始严格连续递增，`eventId` 全文件唯一；
- 不包含真实 API key（已用实际 key 做子串检查）；
- 默认只落这一份统一会话，不再默认生成旧原生转录 / OpenCode 兼容 / `opencode-trace` / cwd 索引（对应 `run.json.sessionFile`）。

## 2. 一句话模型

**一次逻辑检视调用 = 一个 JSONL 文件 = 按时间/序号排列的事件流。**

- 首行 `meta`：整次检视的身份、来源、模型、配置快照。
- 中间是多个 `session` 头 + `event` 事件流；主会话、每个分片/组、每条 Skill 子会话都嵌入同一个文件。
- 末尾 `snapshot`：最终结果与账本（findings、tips、覆盖率、用量、文件/输出）。
- 最后一行 `run.end`：运行终态。

文件是 **自包含** 的：LLM 请求保留完整 wire 请求体，回复保留完整消息（或引用到 `message`），工具入参/结果、Skill 会话消息、审计/过滤/门控事实都在里面。因此前端只需要读这一个文件即可画完整泳道，不需要关联其他产物。

## 3. 行类型（`type`）

每行是一个合法 JSON 对象，JSONL 逐行解析；所有行共享 `seq`、`eventId`、`ts`。

### 3.1 `meta`（首行，固定 `seq: 0`, `eventId: "ev-000000"`）

```json
{
  "type": "meta",
  "seq": 0,
  "eventId": "ev-000000",
  "ts": 1797653072120,
  "kind": "review-session",
  "schemaVersion": 1,
  "generatedBy": { "name": "review-pi", "version": "0.8.0", "node": "v22.23.3", "os": "win32" },
  "taskId": "live-sharded-pr-fixed",
  "caseId": "PR-902b81c",
  "source": "mr",
  "command": "review",
  "repo": { "path": "…", "cwd": "…" },
  "model": { "id": "deepseek-v4.1-flash", "baseUrl": "…" },
  "config": { "…": "生效配置快照；apiKey 仅 set/missing，不含值" },
  "runId": "20261219_040433_890",
  "startedAt": 1797653072120
}
```

关键字段：

- `source`：`mr`（PR 检视）或 `repo-scan`（Repo 检视）。
- `command`：`review` 或 `repo-review`。
- `runId`：本次逻辑检视的聚合 runId，也是文件名来源。
- `taskId` / `caseId`：任务维度与变更集维度。
- `config`：生效配置（凭据强制脱敏）。

### 3.2 `session`（会话头）

一个 session 是一段独立消息历史；主会话、每个 Skill 子会话、每个分片/组的执行都各有一个 session。

```json
{
  "type": "session",
  "seq": 445,
  "eventId": "ev-000445",
  "ts": 1797653205828,
  "parentSessionId": "session-20261219_040433_890",
  "site": "skill",
  "skill": "ocr-code-review",
  "round": 1,
  "shard": 1,
  "info": {
    "id": "session-20261219_040433_890-skill-ocr-code-review-r1",
    "runId": "20261219_040433_890",
    "agent": "review",
    "model": { "id": "deepseek-v4.1-flash", "baseUrl": "…" },
    "tokens": { "input": 66609, "output": 26196, "reasoning": 19700, "cache": { "read": 310912, "write": 0 } },
    "cost": { "total": 0.0175 },
    "outcome": "succeeded",
    "time": { "created": 1797653205828, "updated": 1797653269898 },
    "title": "…",
    "location": { }
  }
}
```

- `info.id`：本文件内稳定 sessionId；主会话为 `session-<runId>`（分片时每片一个主会话），Skill 子会话为 `session-<runId>-skill-<skill>-r<round>`。
- `parentSessionId`：Skill 子会话指向主会话；主会话为 `null` 或缺席。
- `site`：`main` 主检视 / `skill` Skill 车道。
- 作用域定位字段（按运行类型出现）：`shard`（PR 分片号）、`slot`（并发槽位，事件上）、`group` / `groupKey` / `groupIndex` / `attempt`（Repo 组与重试）、`skill`、`round`。
- **重要**：`session` 头和对应 `message` 事件是在该遍结束后批量写入的（见 §6 顺序说明），所以 `seq` 较小的事件也可能逻辑上属于后面才出现的 session。前端应先按 `sessionId` 建立索引，不要假设 session 头一定在它的消息/事件之前。

### 3.3 `event`（事件行）

```json
{
  "type": "event",
  "seq": 8,
  "eventId": "ev-000008",
  "ts": 1797653073894,
  "kind": "llm.request",
  "sessionId": "session-20261219_040433_890",
  "site": "main",
  "requestId": 1,
  "requestKey": "session-20261219_040433_890:r1",
  "round": 1,
  "phase": "Change Understanding",
  "shard": 1,
  "payload": { "…": "按 kind 不同" }
}
```

- `kind` 决定 `payload` 与作用域字段。
- 作用域字段（可缺席，出现即表示适用）：`sessionId`、`parentSessionId`、`site`、`skill`、`round`、`phase`、`shard`、`group` / `groupKey` / `groupIndex`、`attempt`、`slot`、`spanId`、`parentSpanId`、`requestId`、`requestKey`、`attemptNo`、`replay`、`overflowRetry`、`candidateId`、`findingId`、`path`。
- `payload`：该事件的数据主体。

### 3.4 `snapshot`（最终结果与账本）

`seq` 位于文件末尾、`run.end` 之前。有两种已知形状：

- **PR 检视**：

```json
{
  "type": "snapshot",
  "seq": 761,
  "eventId": "ev-000761",
  "ts": 1797653277244,
  "findings": [ "…Finding[]…" ],
  "reviewsAll": { "runId": "…", "caseId": "…", "findings": [ "…" ] },
  "reviewsEval": [ "…" ],
  "tips": { "…": "中文按行建议/说明" },
  "coverage": { "…": "逐文件 hunk 覆盖账本" },
  "usage": { "…": "总用量/费用" },
  "counts": { "findings": 11, "rounds": 1, "toolCalls": 54, "modelCalls": 50, "skillCalls": 4 },
  "files": [ "…" ],
  "outputs": { "…": "产物文件/路径" }
}
```

- **Repo 检视**（snapshot 为任务级 `repo-review-result.json` 原文）：

```json
{
  "type": "snapshot",
  "seq": 304,
  "eventId": "ev-000304",
  "ts": 1797653373046,
  "schemaVersion": 1,
  "mode": "repo",
  "generatedAt": "2026-12-19T04:09:33.009Z",
  "repoPath": "…",
  "outDir": "…",
  "groupBy": "directory",
  "files": { "discovered": 9, "selected": 2, "skipped": 7 },
  "groups": [ "…组结果，含 index/key/files/status/findingsCount/runId/usage…" ],
  "findings": [ "…Finding[]…" ],
  "usage": { "…": "…" },
  "usageLedger": { "…": "…" },
  "coverage": { "…": "…" },
  "skippedFiles": [],
  "errors": []
}
```

前端可按 `snapshot.mode === "repo"` 或 `meta.source === "repo-scan"` 区分；两种都保证有 `findings`。

### 3.5 `run.end`（末行）

```json
{
  "type": "run.end",
  "seq": 762,
  "eventId": "ev-000762",
  "ts": 1797653277244,
  "runId": "20261219_040433_890",
  "status": "succeeded"
}
```

`status` 可能是 `succeeded` / `failed` / `skipped` / `aborted`；失败/中断时可能带 `error`。

## 4. 时间、序号与 ID 规则

- `seq`：全文件严格递增的整数，`meta` 占 `0`，之后从 `1` 连续到末行。**用于确定性排序、去重、定位**。
- `eventId`：`ev-<6位 seq>`；`meta` 是 `ev-000000`。
- `ts`：事件自身时间戳（Unix epoch 毫秒）。**用于时间轴位置**。注意：`session` 头 / `message` 事件在遍结束时批量写入，但 `ts` 保留会话/消息自身时间，因此文件顺序中可能出现“后面的行 `ts` 早于前面的行”。画泳道应以 `ts` 定 X 轴、以 `seq` 破平局/做稳定序。
- `spanId`：`sp-<6位序号>`；`span.start` 与 `span.end` 通过 `spanId` 配对；`span.end` 带 `startedAt`、`durationMs`、`status`、`name` 和作用域字段。
- `requestKey`：请求稳定键；主会话为 `<sessionId>:r<requestId>`，Skill 会话为 `skill:<skillName>:r<requestId>`（以实际文件为准，前端可优先用 `sessionId + requestId`）。
- `requestId`：会话内 1-based 请求序号；`attemptNo` / `payload.attempt` 是传输重试序号。
- `sessionId`：与 `session.info.id` 相同。
- `candidateId`：候选 ID（如 `FLOW-CHECK@<skill>@<file>:<line>`、`RULE-CHECK@<skill>@<file>:<line>`）；`findingId` 对应最终 findings 的 `id`（如 `F001`）。
- `group`：Repo 组 slug（如 `g001-native-src`）；`groupKey`：原始组键（如 `native/src`）；`groupIndex`：1-based 组号；`attempt`：组级 attempt 序号。PR 分片用 `shard`（1-based），并发执行槽用 `slot`（1-based）。

## 5. 事件目录（当前实现实际产出）

按域列出 `event.kind` 与关键 `payload`。并非每份样本都出现全部 kind（例如 MCP 上报关闭时无 `mcp.*`；无重试时无失败相关字段；无候选拦截时无 `candidate.reject`）。

### 5.1 生命周期 / 计划 / 过滤

| kind | 关键字段 / payload | 说明 |
| --- | --- | --- |
| `run.start` | `payload.caseId/model/startedAt/shardTotal/lite/...`；Repo 带 `group`/`attempt` | 一次 pass/组的检视开始；PR 分片外层一次，Repo 每组一次 |
| `filter.summary` | `payload.droppedFiles/droppedChars/filters` | 输入预过滤汇总 |
| `filter.file` | `path`, `payload.reason` | 每个被过滤文件一条（不截断） |
| `shard.plan` | `payload.mode/shardTotal/shards/lite/boundary` | 分片/单遍计划；Repo 每组也可能出现单遍计划 |
| `group.start` / `group.end` | `group`/`groupKey`/`groupIndex`; payload `key/files/chars` / `status/findings/attempts` | Repo 组级生命周期 |
| `attempt.start` / `attempt.end` | `group`/`attempt`; payload `attempt` / `status/runId/findings/error` | Repo 组级 attempt 生命周期（重试可出现多次） |
| `phase.start` | `round`, `phase`, `payload.index/total` | 六阶段之一开始（PR 分片/组内各一份） |
| `span.start` / `span.end` | `spanId`, `name`, `slot`, `shard` 或 `group`/`attempt`, `sessionId?`; end 带 `durationMs/status/startedAt` | 通用时间片；`pass`、`tool`、`skill` 等 |
| `pass.start` / `pass.end` | `spanId`, `slot`, `shard?`/`group?`, `payload.kind/label/status/runId` | 一遍执行（单遍/分片/Repo 组） |
| `pass.end` | 同上 | 结束时带 `status` 与 `runId` |
| `skip` | `payload.outcome/reason/...` | 预期跳过路径的最小文件事件 |

### 5.2 LLM 调用

| kind | 关键字段 / payload | 说明 |
| --- | --- | --- |
| `llm.request` | `sessionId/site/requestId/requestKey/round/phase/shard?/group?/attempt?`; `payload.model/effort/messages/tools/wireBody` | 一次逻辑模型请求的完整请求体（Agent 主/Skill 调用）；`wireBody` 是完整 wire 请求 |
| `llm.attempt` | 同上作用域 + `attemptNo/replay/overflowRetry?`; `payload.attempt/sentAt/headersAt/status/durationMs/error/replay` | 传输层实际发送尝试（含失败/重试） |
| `llm.response` | 同上作用域 + `requestId`; `payload.messageId/finish/usage/contentBlocks/errorMessage?` | Agent 调用的响应索引；**完整消息内容在对应的 `message` 事件中**（按 `messageId` 关联） |
| one-shot `llm.request/response` | `site`/`purpose` 等站点字段；response 含完整响应/usage | CLI 的 one-shot 站点调用（如补漏/判分等），响应全文不在 `message` 里 |

### 5.3 消息 / 工具 / Skill / MCP

| kind | 关键字段 / payload | 说明 |
| --- | --- | --- |
| `message` | `sessionId/parentSessionId?/site/skill?/round?/shard?/group?/attempt?`; `messageId/messageIndex/message` | **pi 原生 AgentMessage**：`role`、`content`（text/thinking/toolCall/toolResult 等块）、`usage`、`responseId`、`stopReason` 等；是会话内容的规范全量来源 |
| `tool.call` | `sessionId/spanId/shard?/group?/attempt?`; `payload.name` | 工具调用开始（对应 `span.start` 的 `tool` span） |
| `tool.result` | 同上；`payload.name/argumentsSummary/durationMs/ok/resultChars/resultLines` | 工具调用结果摘要；完整结果在 `message` 的 toolResult 块中 |
| `skill.start` / `skill.end` | `sessionId/spanId/skill/round/shard?/group?`; payload `skill/skillKind/round` 及 `durationMs/status/requestCount/toolCallCount` | 主会话内启动/结束一次 Skill 子会话（`skillKind`: `flow`/`rule`） |
| `skill.merge` | `sessionId/shard?/skill/round`; `payload` 为 skillPassLog 记录 | Skill 结果合并/状态留痕 |
| `mcp.call` / `mcp.result` | 作用域字段；`payload.tool/arguments/startedAt/duration` / `ok/reason/responseText/durationMs` | MCP 业务工具调用（样本未启用 MCP，故未出现） |

### 5.4 数据流 / 审计 / 门控事件

这些事件由审计事实投影而来，作用域带 `sessionId` 与 `shard`/`group`/`attempt`（若适用），用于前端展示“数据经过了哪些处理”。

| kind | payload 语义 |
| --- | --- |
| `candidate.reject` | `candidateId`, `stage`, `reason` — 候选被拦截 |
| `candidate.normalize` | 候选归一化的字段/来源 |
| `path.repair` | 路径修复前后 |
| `generic.suppress` | 通用检视建议类抑制策略与丢弃统计 |
| `tips.filter` | 中文 tips 置信度过滤 |
| `severity.filter` | 严重级过滤 |
| `evidence.check` | 证据接地核对计数（checked/grounded/unverified/…） |
| `coverage.update` | 逐文件 hunk 覆盖账本 |
| `coverage.repair` | 覆盖补漏（启用时） |
| `budget.skip` | 检索预算 / 工具预算跳过 |
| `shard.truncate` | 单文件 hunk 截取留痕 |

## 6. 前端泳道设计建议（给 opendesign）

### 6.1 推荐布局

**横向时间轴 + 纵向泳道**：

- **X 轴**：时间（由事件 `ts` 映射；跨 2 片/2 组/多条 Skill 时可能重叠，用全局起止时间做比例尺，缩放/平移）。
- **Y 轴（泳道分组）**：
  1. 顶层按执行单元：PR 分片（`shard: 1/2`）或 Repo 组（`group` + `attempt`）。
  2. 每个执行单元内：主会话 lane（`site: main`） + 每个 Skill 一条子 lane（`site: skill`, `skill: …`, `round`）。
  3. 每 lane 内可在时间轴上叠加：pass 背景条、phase 分段、LLM 请求条（`llm.request`→`llm.response`，或 `llm.attempt` 发送耗时）、tool 小条（`tool.call`→`tool.result` / span）、Skill 子会话块。
- **并发槽位**：`slot` 可用于显示同时运行的 pass 实例；`span.start/end` 可直接画矩形（`ts` 到 `ts+durationMs`）。注意 `ts` 非严格按 seq 单调，绘制前按 `ts` 排序并保留 `seq` 作 tie-breaker。
- **分组条带**：Repo 页面顶部画组切换/总览（`group.start/end`、`groups[]` snapshot）；每组内再展开 attempt 与各 session。

### 6.2 可交互元素

- 点击 LLM 条 → 右侧详情抽屉：`request` 的 model/phase/round、messages/tools、`wireBody`（默认折叠/懒加载，内容很大）、`llm.attempt` 的时间与状态、`llm.response` 的 finish/usage，以及对应 `message`（按 `messageId` 找 `message` 事件）。
- 点击工具条 → 显示 `tool.call` 的 name、`tool.result` 的 argumentsSummary/ok/结果大小/耗时，以及对应 `message` 里的 toolResult 全文。
- 点击 Skill lane → 该 Skill 的独立会话消息流、`skill.start/end`（耗时、状态、请求/工具数）与其 `skill.merge` 结果；可按 `parentSessionId` 从主会话跳转。
- 点击文件/候选/覆盖 → 用 `coverage.update` 的 hunk 状态与 `snapshot.findings`、`candidate.*`、`evidence.check` 等关联展示数据流（输入过滤 → 候选 → 证据 → 合并 → 最终 findings/tips）。
- 全局搜索：按 `kind`、`sessionId`、`skill`、`file/path`、`group`、`requestKey`、`candidateId`、`phase`、`severity` 过滤；提供“只看失败/重试/拦截/过滤”快捷过滤。
- 顶部概览卡：来源（mr/repo）、模型、开始/结束、耗时、模型调用数、工具调用数、findings 数、用量；数据可从 `meta`、`summary`/`manifest`、`snapshot`、`review-stats` 取得。

### 6.4 「回放」视图的最终结果（PR 样本）

> **当前实现（2026-12-21）**：卡片标题为「最终结果 · 门控处理后」，范围按 `units` 动态显示 `N 片 / N 组`，摘要展示最终 findings、呈现 tips、呈现层抑制、证据核对（模式与丢弃数按真实数据），不再混入模型/工具/Skill 调用指标；`finalResult` 从 `snapshot` 派生，页面无外部 `pr-final-result.json` 依赖。以下 PR 样本数值用于口径说明。

08 类回放视图在时间线结尾必须展示“通过门禁后最终发现了什么”，不要只停在最后一条 `event`。PR 样本的权威终点数据是倒数第二行 `snapshot`（最后一行只是 `run.end`）：

| 指标 | 数值 | 来源 |
| --- | --- | --- |
| 最终全量 findings | **11 条**：P2 7 / P3 4 | `snapshot.findings`、`snapshot.reviewsAll.findings` |
| 中文评估/tips 组 | **7 个文件组** | `snapshot.reviewsEval`、`snapshot.tips` |
| 最终呈现 tips 总数 | **10 条**（11 条 findings 中 1 条 P3「可测试性」被 `generic.suppress` 在呈现层隐藏） | `snapshot.tips` / `snapshot.reviewsEval` 逐组 `reviewTips` |
| 模型/工具/Skill 调用 | `modelCalls 50` / `toolCalls 59` / `skillCalls 7` | `snapshot.counts` |
| 证据核对（两片汇总） | `checked 11` / `grounded 1` / `unverified 10` / `dropped 0`（warn 模式） | 事件 `evidence.check`（seq 539、711） |
| 通用建议抑制 | `dropped 1`（P3 / 可测试性） | 事件 `generic.suppress`（seq 536、708） |
| tips 置信度/严重级过滤 | 各 `droppedTips 0` | 事件 `tips.filter`、`severity.filter` |
| 候选拒绝 | 0 条 `candidate.reject` | 事件流 / 审计 `rejections: []` |

推荐时间线末段顺序（PR 两片各自完成后）：

1. 每片 `pass.end`（含 `runId`、状态）与 `span.end`（duration）。
2. 审计/门控事件：`evidence.check` → `generic.suppress` → `tips.filter` → `severity.filter` → `coverage.update` → `skill.merge`（如适用）。
3. 最后一个 `event` 之后、`run.end` 之前读 `snapshot`，展示“最终发现 11 个问题（P2 7 / P3 4），呈现 tips 10 条 / 7 个文件组”，并提供展开/跳转到 findings 列表与文件分组 tips。
4. 最后读 `run.end` 展示 `status: succeeded`。

> 当前统一会话没有单独的 `deliver.reviews` / `deliver.tips` 事件；最终结果事实只落在 `snapshot`。若页面内嵌数据只带了条数，可直接内嵌 `pr-final-result.json`（含完整 `findings` / `reviewsAll` / `reviewsEval` / `tips`）或读取原始 JSONL 的 `snapshot`，不要只展示 counts。

### 6.3 事件配色/图标建议（状态语义）

- 生命周期/框架：`run.start`, `shard.plan`, `pass.*`, `phase.*`, `group.*`, `attempt.*` — 中性/灰蓝。
- 模型：`llm.request/attempt/response` — 主色蓝；失败/重试用橙/红（`status` 非 200、`llm.attempt` error）。
- 工具：`tool.call/result` — 紫/青；失败 `ok:false` 红。
- Skill：`skill.start/end/merge` — 绿/青；`skillKind=flow` 与 `rule` 可用两种深浅区分。
- 数据流/门控：`filter.*`, `candidate.*`, `evidence.check`, `generic.suppress`, `tips.filter`, `severity.filter`, `coverage.*`, `budget.skip` — 金黄/灰；被丢弃/拦截用红点。
- 消息：`message` 默认折叠在对应 session/请求详情里，不必逐条铺在时间轴上；可提供“展开消息”开关。

## 7. 样本数据概览

### `pr-sharded-session.jsonl`

- `meta`: `source: "mr"`, `command: "review"`, `caseId: "PR-902b81c"`, `runId: "20261219_040433_890"`。
- 类型计数：`meta 1`、`session 6`、`event 754`、`snapshot 1`、`run.end 1`（共 763 行）。
- 主要事件：`shard.plan 1`、`run.start 1`、`pass.start/end 2/2`、`phase.start 12`、`span.start/end 73/73`、`llm.request/attempt/response 50/50/50`、`tool.call/result 67/67`、`message 285`、`skill.start/end 4/4`、`skill.merge 3`；数据流 `generic.suppress 2`、`tips.filter 2`、`severity.filter 2`、`evidence.check 2`、`coverage.update 2`。
- Session：2 片，每片 1 个 main + 2 个 skill（`ocr-code-review` 流程、`general-code-review` 规则）。
- Snapshot：`findings 11`（P2 7 / P3 4），含 `reviewsAll/reviewsEval/tips/coverage/usage/counts/files/outputs`。

### `repo-2group-session.jsonl`

- `meta`: `source: "repo-scan"`, `command: "repo-review"`, `runId: "20261219_040436_947"`。
- 类型计数：`meta 1`、`session 6`、`event 297`、`snapshot 1`、`run.end 1`（共 306 行）。
- 主要事件：`group.start/end 2/2`、`attempt.start/end 2/2`、`run.start 2`、`shard.plan 2`、`pass.start/end 2/2`、`span.start/end 2/2`、`llm.request/attempt/response 34/34/34`、`message 169`、`generic.suppress 2`、`evidence.check 2`、`coverage.update 2`。
- 组：`g001-native-src`（`native/src`，19 findings）、`g002-web-src`（`web/src`，19 findings）；每组的 session 头和事件均带 `group`、`attempt`（以及 `groupKey`/`groupIndex`）。
- Snapshot：38 findings；Repo 形状（`mode: "repo"`、`groups[]`、`usageLedger`、`coverage` 等）。

## 8. 解析与前端实现注意事项

1. **逐行解析，不要整文件 `JSON.parse`**；文件 3–14 MB，部分行（`llm.request.wireBody`、`message` 的 system/tool 内容、`snapshot.findings`）很大，建议 worker/流式解析并懒加载详情。
2. **未知字段向前兼容**：事件/行可能有新键；前端应忽略未知字段，不要硬编码只有当前样本中的 kind。
3. **事件顺序 vs 时间**：`seq` 是权威文件顺序，`ts` 是显示时间；`session`/`message` 批量写入导致 `ts` 与 `seq` 不单调（见 §4）。
4. **session 头后置**：不要假设先见 `session` 再见其消息；先收集所有 `session` 建 `sessionId → session` 索引，再关联事件。
5. **Agent 消息去重**：`llm.response` 只带 `messageId`/usage/stopReason 索引，完整内容看对应 `message` 事件；不要把 `llm.response` 当成完整回复。
6. **大字段折叠**：`wireBody`、完整 `message`、`snapshot.reviewsAll` 等默认折叠；展示摘要用 `llm.request.payload` 的 model/phase、`llm.attempt` 的耗时、`messageId` 关联。
7. **span 配对**：用 `spanId` 关联 `span.start`/`span.end`；`pass.start/end`、`skill.start/end` 也带 `spanId`，但建议同时保留按 `sessionId`/`skill`/`round` 的语义配对。
8. **Repo 与 PR 的差异**：Repo 使用 `group`/`attempt` 与 `group.start/end`、`attempt.start/end`；PR 使用 `shard` 与 `run.start/shard.plan`。两者都可能有 Skill 子会话。`snapshot` 形状不同（见 §3.4）。
9. **样本来源说明**：PR 样本的 diff 是真实提交 `902b81c` 的源码变更（过滤后 14 文件 → 2 片）；Repo 样本来自 `large-mr` 测试仓库的 2 个目录组，为了规避当时发现的并发 Skill 缓存竞争以 `groupConcurrency=1` 串行执行，但仍是完整真实模型检视。
10. **安全**：本目录样本不含真实 API 凭据；`meta.config` 中密钥只做 `set/missing` 脱敏。若以后新增样本，请保持同一脱敏口径。

## 9. 相关实现与约定

- 统一会话实现：`packages/review-pi/src/observability/session-record.ts`（`UnifiedSessionCollector`、事件/span/JSONL 追加写、`meta`/`snapshot`/`run.end`）。
- 决策文档：`docs/adr/0156-unified-review-session.md`。
- 入口字段：`run.json.sessionFile` 指向 `runs/session-<aggRunId>.jsonl`；`review-pi export` 缺省/`--jsonl` 返回统一会话单文件路径；`--html` 生成内嵌原始 JSONL 的单文件回放页 `runs/<taskId>_session.html`（页面可原样导出 `<taskId>_session.jsonl`）；`--path` 复制统一 JSONL 时命名为 `<taskId>_session.jsonl`；`--native` / `--opencode` 为旧兼容形态。
- 默认开关：`limits.sessionArtifacts`（`opencodeCompat` / `opencodeTrace` / `cwdIndex` / `legacyNativeTranscripts`）默认全 `false`，统一 JSONL 始终生成。
