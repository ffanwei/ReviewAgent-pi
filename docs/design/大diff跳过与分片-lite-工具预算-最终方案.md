# 大 diff 跳过 / 分片 / lite / 工具预算 · 最终方案

> 状态：已确认（2026-12-07，按推荐方案签收）
> 后续调整（2026-12-08，ADR-0146）：lite 档缺省 `maxFilesPerShardLite=10`、`toolBudget.lite.maxCalls=80`；非 lite 仍 5 文件/片、full 预算不变。本文其余数字为当时方案。
> 分支：`exp-repo-review`
> 参考：`docs/design/工具调用预算-每文件保底方案.md`（2026-12-07 更新版）
> 本文把「大 diff 跳过、按文件数分片、lite 模式、每文件工具保底、1-hop 上下文策略」合并成一套方案。

## 1. 决策总表

| 主题 | 结论 |
|---|---|
| 跳过上限 | 过滤后文件数 > **50** 或变更行数 > **6000**，OR，任一超限跳过 |
| 变更行口径 | 新增行 + 删除行；不含 context / 文件头 / hunk 头 |
| 分片触发 | diff > 120k 字符 **或** 文件数 > **5** |
| 分片粒度 | **5 文件/片**（与仓检视分组、工具预算模型对齐） |
| 分片并发 | **2** |
| 片数 | > 12 告警；> **30** 整次跳过 |
| 单遍字符门 | 保留 `limits.boundary.maxDiffChars` 作为 `split.enabled=false` 时的 backstop |
| lite 触发 | 整份 MR 过滤后**可派发文件数** > **20**（或显式 on） |
| lite 流程 | 只跑 **Phase 5 + Phase 6**；Phase 1–4 跳过；固定 1 轮 |
| lite 上下文 | 从 diff 生成**确定性探索计划**，不额外发请求 |
| full 上下文 | Phase 3 输出**结构化探索计划**；Phase 4 严格只执行计划内查询 |
| 工具预算 | 每文件保底 2 次、单文件上限 6（full 可 10）、Phase 6 预留 20% |
| 探索半径 | 默认 **1-hop**；`get_call_chain` 的 `hops > 1` 直接拒绝 |
| 时间预算 | 2 小时硬截止；10 分钟收尾；85 分钟后停止派发；可能超过 1:50（已接受风险） |
| 删除文件 | 整文件删除不送检、计入 `files`、逐文件空 tips |
| 预算截断 | 未检视文件仍逐文件空 tips，审计/总结标 `not-reached` |

## 2. 配置面

所有参数都写入配置文件；`config init` 生成默认值，`config show` 显示来源。

### 2.1 大 diff 跳过与分片

```jsonc
"limits": {
  "mrSkip": {
    "maxFiles": 50,              // null = 关闭文件数门禁
    "maxChangedLines": 6000      // null = 关闭变更行门禁
  },
  "split": {
    "enabled": true,
    "maxShardChars": 120000,
    "maxFilesPerShard": 5,
    "maxShards": 15,             // 硬上限，超过整次跳过
    "maxShardsWarn": 12,         // 只告警
    "concurrency": 4,
    "shardEstimateMs": 1500000   // 25 分钟
  },
  "timeouts": {
    "mrHardMs": 7200000,         // 2 小时
    "mrWrapUpMs": 600000         // 10 分钟
  }
}
```

### 2.2 lite 与探索计划

```jsonc
"limits": {
  "lite": {
    "mode": "auto",              // off | auto | on
    "minFiles": 20,              // 可派发文件数 > 20 时启用
    "minChangedLines": 0,        // 0 = 不按行数触发
    "maxRounds": 1               // lite 固定 1 轮
  },
  "exploration": {
    "planMode": "phase3",        // full：phase3 | off
    "maxPlanItems": 6,
    "litePlanMode": "deterministic" // deterministic | oneshot | off
  }
}
```

### 2.3 工具预算

```jsonc
"limits": {
  "toolBudget": {
    "perFileFloor": 2,           // 每文件至少 2 次文件级读取
    "perFileCap": 6,             // lite / repo 单文件上限
    "perFileCapFull": 10,        // full 单文件上限
    "phase6ReserveRatio": 0.2,   // Phase 6 预留比例 0–0.5
    "externalFileCap": 2,        // 片外 1-hop 文件读取上限
    "maxHopDepth": 1,            // 1 | 2
    "mode": "enforce",           // lite：off | shadow | enforce
    "modeFull": "shadow",        // full 分片 / 单遍
    "modeRepo": "enforce",       // repo 组
    "attemptMultiplier": 2,      // 尝试上限 = total × multiplier

    // total = clamp(base + perFile × files, minCalls, maxCalls)
    "lite":   { "base": 10, "perFile": 8, "minCalls": 20, "maxCalls": 48 },
    "repo":   { "base": 8,  "perFile": 8, "minCalls": 16, "maxCalls": 40 },
    "fullShard": { "base": 24, "perFile": 8, "minCalls": 32, "maxCalls": 64 },
    "singlePass": { "maxCalls": 100 },

    "disabledTools": ["review.search_rule", "review.search_history"]
  }
}
```

### 2.4 校验

- `maxFiles` / `maxChangedLines`：`null` 或 1–100000。
- `maxFilesPerShard`：1–1000。
- `maxShards`：1–64；`maxShardsWarn` 1–`maxShards`，超过报错。
- `concurrency`：1–8。
- `shardEstimateMs`：1,000–3,600,000。
- `mrHardMs` / `mrWrapUpMs`：正整数毫秒；`mrHardMs > mrWrapUpMs + shardEstimateMs`，否则配置报错。
- `phase6ReserveRatio`：0–0.5。
- `maxHopDepth`：1 或 2。
- `lite.minFiles`：≥1；`minChangedLines`：0 或正整数；`lite.maxRounds`：固定 1。
- `mode` / `modeFull` / `modeRepo`：`off | shadow | enforce`。
- toolBudget 各 profile：`base`、`perFile`、`minCalls`、`maxCalls` 为非负整数，`minCalls ≤ maxCalls`；`disabledTools` 只接受已知工具名。

## 3. 总体流程

```
1. 预过滤（lockfile / 生成物 / include / exclude）
2. 过滤后为空 → skip: no-reviewable-files
3. 标记整文件删除（保留在文件集合与上报集合，不派发）
4. 计算指标：`files`（去重、含删除文件）、`dispatchFiles`（不含删除）、`changedLines`（added+removed）
5. 超限判定：`files > 50` 或 `changedLines > 6000`
   → skip: too-many-files / too-many-changed-lines
6. lite 判定（整份 MR 一次）：
   `dispatchFiles > 20`，或 `changedLines > minChangedLines`（>0 时），或 `mode=on`
7. 分片规划：chars > 120k 或 `dispatchFiles > 5`
   - 片数 > 30 → skip: too-many-shards
   - 片数 > 12 → 只告警
8. 并发 2 派发；85 分钟后不再派发新片
9. 110 分钟后未完成片中止，文件标 not-reached
10. 合并 findings，逐文件上报
11. 总结、审计、日志、MCP 终态
```

## 4. 跳过门

### 4.1 指标

- `files`：过滤后 diff 的去重路径数，整文件删除也计入。
- `changedLines`：`added + removed`，用现有 `measureDiffBoundary` 状态机；hunk 头声明的行数驱动，context / 文件头 / hunk 头不计。
- 行数不可度量（结构异常）时只按文件数判。

### 4.2 优先级

`no-reviewable-files` → `too-many-files` / `too-many-changed-lines` → 分片 → `too-many-shards`。

### 4.3 跳过行为

- exit 0；
- 所有变更文件逐文件空 `reviewTips`；
- 固定结构总结，写明原因与实测值；
- 终态 `mrReviewSkip`；
- 审计记录 skip reason、files、addedLines、removedLines、changedLines。

### 4.4 纯删除 PR

- 没有可派发文件（全部 `IsDeleted`）→ skip: `all-files-deleted`；
- 逐文件空 tips；
- 终态 `mrReviewSkip`。

## 5. 分片

### 5.1 规则

- 只切 `diff --git` 文件块，不切 hunk；
- 同一文件多个块归到同一片；
- 每片最多 5 个去重文件；字符上限 120k；
- 单文件块超 120k → 整 hunk 截取，仍走分片路径；
- 50 文件 → 10 片；并发 2 → 5 波。

### 5.2 为什么是 5 文件/片

工具预算公式中每文件保底为：

```
floor = min(perFileFloor, floor(total × 0.25 / fileCount))
```

lite/repo 的 total 按 `clamp(base + perFile × fileCount, minCalls, maxCalls)`：

- lite / repo 5 文件：total=48 / 40，floor=2，reserve=10，Phase 6 各 10/8，shared 各 28/22，cap=6；
- 20 文件：按旧线性公式 floor 会退化为 **0**，保底失效；

所以「每文件保底」要成立，片/组必须控制在约 5 个文件。PR 分片因此从原计划的 20 改为 5。

### 5.3 片数

- `> maxShardsWarn=12`：只告警；
- `> maxShards=15`：整次跳过，原因 `too-many-shards`；
- 50 文件最多 10 片；字符维度可能把片数推到 12–30。

## 6. lite 模式

### 6.1 触发

- 整份 MR 判定，不在分片后按片判定；
- `mode=auto`：可派发文件数 `dispatchFiles > minFiles`（缺省 20）或 `minChangedLines > 0 && changedLines > minChangedLines`；
- `mode=on`：所有 MR 走 lite；
- 一旦启用，本次 MR 的每个分片都走 lite。

### 6.2 阶段

- 只执行 **Phase 5（候选生成）** 和 **Phase 6（证据核验）**；
- 初始 `phaseIndex = CANDIDATES_PHASE_INDEX`；
- lite 固定 **1 轮**（`lite.maxRounds=1`）；不会因 `complete=false` 续轮；
- full 多轮时 `phase6Pool` 按 pass 共用，超出记 `phase6` 拒绝；
- 审计 `phaseLog` 只有 Phase 5/6，并记录 `skippedPhases: [1,2,3,4]`；
- 阶段编号保留 `Phase 5 of 6` / `Phase 6 of 6`，避免重编号造成契约漂移；system prompt / Phase 5 消息增加 lite 前缀说明。

### 6.3 确定性探索计划

lite 不跑 Phase 3，因此从 shard diff 直接生成计划，注入 Phase 5 初始消息：

- 每个文件至少一条 `hunk` 计划：读变更 hunk ±30 行；
- 每个文件最多加一条 1-hop 问题：
  - 签名/类型变更 → upstream callers；
  - null/optional → upstream callers + definition；
  - config/default → read sites；
  - resource/error → downstream 1-hop；
- 每片最多 `maxPlanItems`（缺省 6）条，按文件轮转，避免前几个文件占满；
- **只有轮到的文件能拿到 1-hop 问题**；未轮到的文件只有 hunk 计划，不报错误；
- 5 文件时先保证 5 条 hunk 计划，剩余名额按轮转顺序分配 1-hop；
- 符号提取失败 → 退化为文件级计划，不阻塞；
- `litePlanMode=oneshot` 可选：高风险片额外发一次很小的计划请求；默认关闭。

### 6.4 Phase 5 coverage

lite 的 Phase 5 输出同时包含候选与覆盖结论：

```json
{
  "candidates": [ ... ],
  "coverage": [
    {"file": "src/a.ts", "status": "checked"},
    {"file": "src/b.ts", "status": "skipped", "reason": "仅类型重命名"}
  ]
}
```

- 每个 shard 文件恰好一条；
- 缺失或非法 → 同会话重试一次，仍失败则记 `coverageMissing`，不阻塞；
- 审计里区分两个概念：
  - `explorationCoverage`：模型自报的逐文件结论；
  - `coverage`：现有确定性 hunk 账本；
- 审计记录 `explorationPlan` 与 `explorationCoverage`。

## 7. full 模式的上下文计划

- Phase 3 输出结构化 `neededContext`：`file` / `symbol` / `direction` / `hop` / `reason` / `priority`；
- 每片最多 `maxPlanItems`（缺省 6）条；
- **Phase 4 严格只执行计划内查询；计划外调用一律拒绝**，审计记 `denied.plan`；
- Phase 5 才允许补充“计划外但 diff 证据直接要求”的 1-hop 查询，审计记 `unplanned`；
- `must` 条目优先：`mustReserve = must 条数`，从 sharedPool 先扣；
- 计划本身不消耗工具预算，执行才消耗；
- 未执行完的计划记 `skippedPlanItems`。

## 8. 工具预算

### 8.1 公式

```
total       = clamp(base + perFile × fileCount, minCalls, maxCalls)
  lite:        base 10, perFile 8,  min 20, max 48
  repo:        base 8,  perFile 8,  min 16, max 40
  fullShard:   base 24, perFile 8,  min 32, max 64
  singlePass:  maxCalls 100（现有行为）
floor       = min(perFileFloor, floor(total × 0.25 / fileCount))
reserve     = floor × fileCount
phase6Pool  = ceil(total × phase6ReserveRatio)
sharedPool  = max(0, total - reserve - phase6Pool)
perFileCap  = min(perFileCapRequested,
                  floor + max(1, ceil(sharedPool / fileCount)))
attemptCap  = total × attemptMultiplier
```

按文件数计算后的 total：

| 场景 | 1 文件 | 2 文件 | 3 文件 | 4 文件 | 5 文件 |
|---|---:|---:|---:|---:|---:|
| lite | 20 | 26 | 34 | 42 | 48 |
| repo | 16 | 24 | 32 | 40 | 40 |
| full 分片 | 32 | 40 | 48 | 56 | 64 |
| full 单遍 | 100 | 100 | 100 | 100 | 100 |

5 文件示例：

| 场景 | total | floor | reserve | phase6 | shared | cap |
|---|---:|---:|---:|---:|---:|---:|
| lite | 48 | 2 | 10 | 10 | 28 | 6 |
| full | 64 | 2 | 10 | 13 | 41 | 10 |

完整示例（按公式重新计算，修正参考文档表格里的取整差异）：

| 场景 | total | files | floor | reserve | phase6 | shared | cap |
|---|---:|---:|---:|---:|---:|---:|---:|
| lite 5 文件 | 48 | 5 | 2 | 10 | 10 | 28 | 6 |
| lite 1 文件 | 20 | 1 | 2 | 2 | 4 | 14 | 6 |
| full 5 文件 | 64 | 5 | 2 | 10 | 13 | 41 | 10 |
| full 1 文件 | 32 | 1 | 2 | 2 | 7 | 23 | 10 |
| full 2 文件 | 40 | 2 | 2 | 4 | 8 | 28 | 10 |

### 8.2 调用分类

| 类型 | 工具 | 计入 |
|---|---|---|
| shard 内文件读取 | `review.get_file`（path ∈ 本片文件集） | 每文件保底 + 上限 |
| 片外文件读取 | `review.get_file`（path ∉ 本片） | sharedPool + externalFileCap（默认 2） |
| 共享检索 | `search_code` / `get_symbol` / `find_references` / `get_call_chain` / `get_diff` | sharedPool |
| 调用链 | `get_call_chain` | sharedPool + `hops ≤ maxHopDepth` |

`review.get_diff` 没有文件过滤参数，统一算共享检索，不算文件级读取。

`review.search_rule` / `review.search_history` 当前未实现与使用，默认列入 `disabledTools`，不允许调用。

### 8.3 准入与记账

1. 已执行数 ≥ total → 拒绝，提示 `unreadFiles`；
2. Phase 6 调用先检查 `phase6Pool`；
3. shard 内文件：
   - `byFile[file] ≥ perFileCap` → 拒绝 `fileCap`；
   - 前 `floor` 次直接放行（不占 sharedPool）；
   - 超过 floor 且 sharedPool 已尽 → 拒绝 `sharedPool`；
4. 片外文件：`externalByFile[file] ≥ externalFileCap` → 拒绝；否则占 sharedPool；
5. 共享检索：sharedPool 已尽 → 拒绝；
6. `get_call_chain.hops > maxHopDepth` → 拒绝 `hopDepth`；
7. `disabledTools` 中的工具 → 拒绝 `disabled`；
8. 尝试数 ≥ `attemptCap` → 拒绝 `attempts`；
9. 拒绝只增加 attempts，不增加 executed；
10. 执行成功回写 executed / byFile / externalByFile / sharedUsed / phase6Used / byHop。

### 8.4 模式

| 场景 | floor | cap | phase6 | mode |
|---|---:|---:|---:|---|
| lite 分片 | 2 | 6 | 0.2 | enforce |
| repo 组 | 2 | 6 | 0.2 | enforce |
| full 分片 | 2 | 10 | 0.2 | shadow 起步 |
| full 单遍 | 2 | 10 | 0.2 | shadow 起步 |

上线顺序：`off → shadow → enforce`。

### 8.5 审计

```json
{
  "toolBudget": {
    "mode": "enforce",
    "total": 40,
    "executed": 36,
    "floorPerFile": 2,
    "perFileCap": 6,
    "reserve": 10,
    "sharedPool": 22,
    "sharedUsed": 21,
    "phase6Pool": 8,
    "phase6Used": 3,
    "byFile": {"src/a.ts": 6, "src/b.ts": 4, "src/c.ts": 2, "src/d.ts": 2, "src/e.ts": 2},
    "externalByFile": {"src/util.ts": 1},
    "byHop": {"1": 8, "2": 0},
    "unreadFiles": [],
    "denied": {"total": 0, "sharedPool": 1, "fileCap": 2, "externalFileCap": 0, "phase6": 0, "hopDepth": 0}
  }
}
```

### 8.6 工具协作协议

工具可见性保持不变（`retrieval.diffOnly` / read-only 仍按原逻辑）。在可见工具之上，按以下协议配合：

#### 8.6.1 阶段 × 预算池

| 阶段 | 调用 | 预算池 |
|---|---|---|
| Phase 4（full） | 只执行计划内查询；共享检索：`get_symbol` / `find_references` / `get_call_chain` / `search_code` / `get_diff` | `sharedPool`，`must` 优先 |
| Phase 4（full） | `get_file`（shard 内文件） | 正常文件级记账：前 `floor` 次占 reserve，超出部分占 `sharedPool` |
| Phase 4（full） | `get_file`（片外文件） | `sharedPool` + `externalFileCap` |
| Phase 5（full/lite） | `get_file`（shard 内）、共享检索 | floor + sharedPool |
| Phase 6 | 只做证据核验：`get_file` | `phase6Pool` + `externalFileCap`，不动 sharedPool |

Phase 1–3 不产生工具调用；Phase 6 不发起新探索。

**Phase 4 严格只允许计划内调用**：计划外工具调用直接拒绝，审计记 `denied.plan`；Phase 5 才允许补充计划外 1-hop，审计记 `unplanned`。

文件级读取始终按文件记账（`byFile`），不因发生在 Phase 4 还是 Phase 5 而改变；「Phase 4 走 sharedPool」仅指共享检索与片外文件读取，不包括 shard 内 `get_file`。

#### 8.6.2 调用顺序与停止条件

1. diff 已在会话里：lite 不再调 `get_diff`；full 最多 1 次；
2. 看变更上下文用 `get_file` 的 `startLine/endLine` 读 hunk ±30 行，不整文件读；
3. 1-hop 工具选择：
   - 直接调用方 → `find_references`
   - 定义/签名 → `get_symbol`
   - 配置读取点 → `search_code`
   - 调用链第一层 → `get_call_chain`（`hops=1`）
4. `search_code` 只用于精确标识符，结果上限 50；
5. 一个 hunk 最多回答一个 1-hop 问题；能回答即停，不追 2-hop；
6. `get_call_chain.hops > maxHopDepth` 直接拒绝；`find_references` / `get_symbol` 的 2-hop 只记 `byHop`，不硬切；
7. 片外文件读取走 `sharedPool` + `externalFileCap`，不占 shard 文件保底。

#### 8.6.3 计划 → 工具映射

| plan direction | 首选工具 |
|---|---|
| `hunk` | `get_file`（hunk ±30 行） |
| `upstream` | `find_references` |
| `definition` | `get_symbol` |
| `downstream` | `get_call_chain`（hops=1）或 `get_file` |
| `config` | `search_code` |
| 片外文件 | `get_file`（external，占 sharedPool） |

`must` 计划优先：`mustReserve = must 条数`，从 `sharedPool` 先预留；实际执行时优先扣 mustReserve，剩余才给自由探索。审计记 `mustSkipped`。

#### 8.6.4 批量调用

模型一轮可能发多个 tool call：

- 按消息内顺序逐个 admit；
- 前面的调用可能占满池子，后面的被拒；
- 被拒调用不执行、不扣 executed，只记 `denied`；
- 部分成功的一批仍把成功结果返回模型。

#### 8.6.5 工具结果预算

- 单次工具结果默认 8k 字符截断（现有 `result-budget.ts`）；
- `get_file` 优先行范围，避免整文件读取；
- `search_code` 默认 50 条、最大 200 条；
- `maxReadCharsPerRun`、`maxConsecutiveEmptySearches` 继续生效；
- 截断、空结果、拒绝全部进审计。

#### 8.6.6 coverage 与 unreadFiles

- `byFile` 是工具读取事实；
- `coverage` 是模型对每个文件的结论（checked / skipped + reason）；
- **采用方案 A：`unreadFiles` 只作诊断，不作硬指标**；
- lite 下 diff 已包含变更行，`unreadFiles` 非空不等于漏检；
- 硬契约是 `explorationCoverage` 覆盖每个 shard 文件；`unreadFiles` 进审计用于后续调参。

#### 8.6.7 特殊工具

- `search_rule` / `search_history` 当前未实现与使用，默认列入 `disabledTools`，不允许调用；
- `review.get_diff` 没有文件过滤参数，统一算共享检索；
- lite 下 `review.get_diff` 的 per-tool cap = **0**，避免模型反复读整片 diff；
- `diffOnly=true` 时工具不可见：lite 确定性计划里的工具项全部标 `skipped`，coverage 只基于 diff；
- 当前工具面没有 `list_files`，配置和映射里不要出现。

#### 8.6.8 验收补充

- 1-hop 占比 `byHop[1] / (byHop[1] + byHop[2]) ≥ 80%`；
- `must` 计划 `executed / planned = 100%`；
- `unplanned` 占比 ≤20%；
- `litePlanMode=deterministic` 时，每片请求数不因计划而增加；
- 审计能回答每个文件调了几次、哪些没读、为什么被拒、计划项执行/跳过/计划外数量。

#### 8.6.9 预算告知与文件进度

**阶段开始时注入一次静态预算**（Phase 5 / Phase 6 各一次）：

- 本片文件清单；
- 每文件 floor / cap；
- 当前剩余 sharedPool；
- Phase 6 预留量；
- 优先处理未读文件；
- 结束前必须输出 `explorationCoverage`。

**工具被拒时返回动态剩余**：

- 拒绝原因；
- `remainingTotal`；
- 该文件的 `capRemaining`；
- `unreadFiles` 列表；
- 提示「可用已有证据，或优先读未读文件」。

**不要每次成功调用都追加预算行**：避免 token 线性增长、持续改变对话尾部、干扰缓存与可复现性。

**文件进度以 `explorationCoverage` 为准**：`byFile` / `unreadFiles` 只是工具读取事实，不能替代“已检视”结论。

## 9. 时间预算

| 时间点 | 动作 |
|---|---|
| 0:00 | 开始 |
| 1:25 | 停止派发新片 |
| 1:25–1:50 | 等待在飞片完成 |
| 1:50 | 未完成片中止，标 `not-reached` |
| 1:50–2:00 | 合并、逐文件上报、总结、MCP 收尾 |

- 停派时间 = `mrHardMs - mrWrapUpMs - shardEstimateMs`；
- 当前没有 pass 级协作取消，**不保证 1:50 后绝对没有模型请求**；接受可能超过 1:50、由生产 2 小时超时兜底的风险；
- 1:50 后尽力中止未完成片；如果无法中止，等其自然结束，再进入收尾；
- 若后续实现 pass 级取消，再把“1:50 后无请求”升级为硬保证。

## 10. 删除文件

- 整文件删除：不分组、不派发、不占 token；
- 计入 `files`（跳过门禁），**不计入 `dispatchFiles`**（lite 触发 / 分片装箱）；
- 覆盖账本记 `deleted`；
- 逐文件空 tips，原因只进审计/总结；
- 纯删除 PR：`all-files-deleted` 整次跳过；
- 文件还在、只有删除行：正常检视；行号优先锚定存活行。

## 11. 上报、终态与审计

### 整次跳过

- exit 0；
- 所有变更文件逐文件空 tips；
- 固定总结，写明原因与指标；
- 终态 `mrReviewSkip`。

### shard 终态与结果

| 状态 | 行为 |
|---|---|
| `completed` | findings 正常计入 |
| `aborted`（时间预算中止） | 在飞 findings 丢弃，不报半片；文件空 tips；覆盖记 `not-reached` + `budget` |
| `not-started` | 文件空 tips；覆盖记 `not-reached` + `not-started` |
| `failed`（模型 / 工具错误） | 在飞 findings 丢弃；文件空 tips；覆盖记 `failed`；退出码与终态**沿用现有失败语义**（通常 exit 1），不因本方案改成成功 |

### 部分完成（时间预算截断）

- 至少一个 `completed`，且没有 `failed`：
  - `completed` 的结果正常上报；
  - `aborted` / `not-started` 的文件逐文件空 `reviewTips`；
  - 覆盖账本记 `not-reached`（`budget` / `not-started`）；
  - 总结固定四节模板 + 「覆盖」段：计划/完成/中止/未开始片数、已检视/未检视文件数；
  - **不得写「未发现缺陷」这类全域结论**；
  - exit 0；
  - 终态 `endTask`。
- 存在 `failed` shard：
  - 失败 shard 按上表处理；
  - 退出码沿用现有失败语义（通常 exit 1）；
  - 已完成 shard 的 findings 仍上报；
  - 总结写明失败 shard 数与覆盖缺口。
- 零个 `completed`：
  - 如果全部是 `aborted` / `not-started`（预算截断）：
    - 所有文件空 tips；
    - 总结写明 `budget-exhausted`；
    - 终态 `mrReviewSkip`；
    - exit 0；
  - 如果包含 `failed`：
    - 走现有失败路径，exit 1；
    - 不伪装成 `mrReviewSkip` 的干净跳过。

### 审计字段

- 跳过：`skipReason`、`files`、`dispatchFiles`、`addedLines`、`removedLines`、`changedLines`；
- 分片：`shardsPlanned`、`shardsDispatched`、`shardsCompleted`、`shardsWarned`、每个 shard 的状态；
- lite：`lite.enabled`、`trigger`、`skippedPhases`、`phaseProfile`；
- 工具：`toolBudget`；
- 探索：`explorationPlan`、`explorationCoverage`；
- 时间：`dispatchStoppedAt`、`notReachedFiles`。

## 12. 测试与验收

1. 指标：added/removed 计数、context 不计、删除文件计入 files。
2. 跳过门：50 / 6001 边界、OR、过滤后计数、度量失败只按文件数。
3. 分片：50 文件 → 10 片（5/片）；同一文件多块不拆；120k 字符上限；截取路径不变。
4. 片数：13 片告警；31 片整次跳过；30 片正常。
5. lite：`dispatchFiles=21` 触发；只发 Phase 5/6；固定 1 轮；确定性计划每文件至少一条；Phase 5 输出 `{candidates, explorationCoverage}`。
6. 工具预算：5 文件 lite total=48、full total=64；floor=2、cap 分别 6/10；热点文件不超过 cap；未读文件优先；Phase 6 有独立余量；拒绝不扣 executed；attemptCap 生效。
7. 1-hop：`get_call_chain hops=2` 在 `maxHopDepth=1` 下被拒绝；片外文件超过 2 次被拒；Phase 4 计划外调用被拒。
8. 时间预算：注入时钟，85 分钟停派、110 分钟尽力中止、not-reached 文件有空 tips、exit 0。
9. 删除：整文件删除零请求；纯删除 PR 跳过；混合 PR 删除文件空 tips；删除文件不计入 dispatchFiles。
10. 终态：整次跳过 `mrReviewSkip`；部分完成（无 failed）`endTask` + exit 0；存在 failed 时沿用现有失败语义（exit 1）；`mcp.json` 完整。
11. 部分完成：aborted / not-started 文件空 tips；覆盖记 `not-reached`（`budget` / `not-started`）；failed 记 `failed`；总结有「覆盖」段且不写「未发现缺陷」。
12. 回归：`split.enabled=false` 的 `maxDiffChars` 老路径不变；repo-review 的跳过/分片不变，但 toolBudget 的 repo 模式按本方案接入。
13. 预算告知：Phase 5/6 开始有静态预算行；工具被拒时返回剩余总量、该文件 cap 剩余、unreadFiles；成功调用不追加预算行。

## 13. 实施顺序

1. **配置与指标**：`mrSkip`、`split`、`timeouts`、`toolBudget`、`exploration`、`lite` 的解析、默认值、`config init/show`、审计字段。
2. **跳过门**：files / changedLines / too-many-shards / all-files-deleted。
3. **lite 基础**：phaseProfile / 从 Phase 5 开始 / 续轮回 Phase 5 / 审计。
4. **工具预算**：per-file floor/cap、Phase 6 reserve、external file、hopDepth、shadow/enforce。
5. **上下文计划**：full Phase 3 结构化计划；lite 确定性计划 + Phase 5 coverage。
6. **分片 5 文件/片**：触发、装箱、片数告警/硬限。
7. **时间预算**：停派、中止、not-reached 上报。
8. **删除文件**：排除、计数、空 tips。
9. **ADR + 设计契约 + 回放重录**。

## 14. 待确认与风险

1. **5 文件/片**：本方案按「五文件每组」把 PR 分片从 20 改为 5；如果坚持 20，per-file floor 会退化为 0，需要把 total 提到约 160 或放弃保底。
2. **参考文档表格取整**：4 文件 Phase 6、10 文件 cap 与公式不一致；本方案统一用 `ceil` / 公式重算。
3. **Phase 6 预留与多轮**：已定 lite 固定 1 轮；full 的 `phase6Pool` 按 pass 共用，超出记 `phase6` 拒绝。
4. **Phase 3 结构化计划 / Phase 5 coverage** 会改提示词与 JSON schema，现有回放 trace 需要重录。
5. **per-tool 名称级上限**：本方案采用 file / external / shared / callChain 四类池 + hop/external 上限；`search_rule` / `search_history` 直接禁用，其余不单独给每个工具名设上限。
6. **lite 默认模式**：建议先 `auto` + `mode=enforce` 观察一轮，必要时临时切 shadow。
7. **部分完成的上报**：已按推荐写入第 11 节；`aborted` / `not-started` 走部分完成，`failed` 保留现有失败语义（exit 1），零完成且全是预算截断才走 `mrReviewSkip`。
8. **Skill 会话不纳入本方案**：规则 Skill 会话继续保持独立的 `skillPassMs` / `skillBashMs` 约束，后续可单独加 `skillMaxToolCalls` / `skillMaxBashCalls`。
9. **时间预算**：已接受“可能超过 1:50、由生产 2 小时超时兜底”的风险；不承诺 1:50 后绝对无模型请求。

## 15. 实施落地记录（2026-12-07）

对应 ADR-0139。R-22–R-32 已全部落地（R-32 收口见 §15.4）。

### 15.1 已实现

- **配置面**：`mrSkip` / `split.maxFilesPerShard` / `maxShardsWarn` / `shardEstimateMs` / `lite` / `exploration` / `toolBudget` / `timeouts.mrHardMs` / `mrWrapUpMs` 均可解析、初始化、`config show`；跨字段校验生效。
- **准入**：指标（files / dispatchFiles / added / removed / changedLines）、四种新跳过、片数硬限；均返回 `ReviewSkip` 数据。
- **分片**：文件单元装箱、同路径多块合并、5 文件 / 120k 双上限；片数告警与硬限。
- **lite**：整份 MR 触发、Phase 5/6、固定 1 轮、系统提示与 Phase 5 说明、审计 `lite`。
- **计划**：full Phase 3 结构化 `neededContext`、Phase 4 计划门与 `explorationPlan`；lite 确定性 hunk + 1-hop 计划、`explorationCoverage` 缺失补一次、lite 禁用 `get_diff`。
- **工具预算**：total/floor/reserve/phase6/sharedPool/cap 公式；四类准入；shadow/enforce；Phase 5/6 静态预算与拒绝动态剩余；审计 `toolBudget`。
- **时间预算**：85 分钟停派、110 分钟尽力中止；partial 保留已完成片、未到达片补 `not-reached(budget)` 覆盖；零完成转 `budget-exhausted` 跳过；审计 `timeBudget`；总结 `### 覆盖`。

### 15.2 与本文正文的偏差

1. **`get_call_chain` 的 hops**：工具 schema 当前没有 `hops` 参数，R-28 接入按 1-hop 记账；`maxHopDepth=1` 实际无法拒绝 2-hop 调用。补 `hops` 参数后再启用该门。
2. **`litePlanMode=oneshot`**：暂以确定性计划落地，没有真正的一次性计划请求；`off` 表示不生成计划。
3. **`mustReserve`**：以审计计数 + Phase 4 指令“must 优先”落地，没有对 `should` 调用做硬预留 / 硬拦截。
4. **中止语义**：`Promise.race` 到点后丢弃在飞结果，但底层 pass 没有取消令牌，仍会自然收尾。
5. **零片完成的预算跳过**：沿用既有跳过契约，不写 audit / `run.json`；原因、片数、文件清单进 skipped 数据与总结。

### 15.3 回放与收口

- 提示词与预算告知变化后，`core-no-finding` / `core-single-finding` / `reporting-single-finding` / `rule-skill-single-finding` / `shard-two-file` 已用 canned corpus 重录并通过 `once`。
- `shard-two-file` 场景增加 `split.concurrency=1`，让 canned 语料按片序消费（回放工具支持该场景覆盖）。
- `large-mr` 场景没有 canned corpus，需要真实网关重录；当前环境无 `~/.PiAgent/PiAgent.jsonc` / `REPLAY_UPSTREAM_*` 凭据，暂未重录，`test:replay` 该场景仍失败。
- `config init` 双向校验、全包测试与 build 已通过；真实 MCP stub e2e 未在本轮重跑。

### 15.4 收口完成（2026-12-08）

- **large-mr 重录**：用旧 trace 的冻结响应搭本地模型 oracle，按请求最后一条 user（含 content 数组文本）分类 Phase / skill / oneshot；重录为 15 interactions（2 片 × 6 阶段 + 2 skill + 1 总结），`once` PASS，findings 42（其中规则 Skill 14）。
- **片级 MCP 上报去重**：重录时发现多片下同一文件会被多个片各报一次（首片 9 条 + 次片 7 条）。按片归属过滤（仅 `label.total > 1`）后恢复「每文件恰好一条」；单遍保留域外意见上报，`bin.process.test.ts` 的 5 个 MCP 用例恢复通过。
- **真实 HTTP MCP e2e**：`scripts/e2e-mcp/server.mjs` + `run-e2e.mjs --user-config` 用离线 oracle 配置跑通；9 个变更文件、12 次业务调用（start + 9 × result + summary + end）、2 个空 tips 文件、断言 PASSED。`run-e2e.mjs` 同步修正产物名为 `reviews_all.json`，并把构建命令更新为 `pnpm build:dist`。
- **回归**：`pnpm test:replay` 6/6；全包 141 files / 1595 passed / 1 skipped；根包 12 passed；`pnpm typecheck` 通过。
- **配置模板清理（2026-12-08）**：删除已废弃的 `reviewer.modelFallback` 与固定值假开关 `limits.lite.maxRounds`；repo 工具预算收敛到唯一入口 `limits.toolBudget.repo`，删除 `limits.repoScan.maxToolCallsPerFile/Group`（旧键装载期给未知键告警，不静默）。统一后 repo 1 文件组 16 次、5 文件组 40 次，与 §8.1 公式一致；`PiAgent.example.jsonc` 与模板同步，模板词条 137 → 133。
- **准确率优先缺省（2026-12-08）**：`stripModelPrefix=true`、`confidence.min=0.5`、`repoScan.groupConcurrency=5`、`languageRules={mr:true,repo:true}`、`split.maxShards=15`（`maxShardsWarn` 仍 12）。回放 lane 显式钉住旧值（confidence 0.3、languageRules 全关）以保持历史 trace 字节不变。ADR-0141。
- **分片并发缺省 2 → 4（2026-12-08）**：`limits.split.concurrency` 缺省改为 4，15 片的 50 文件 MR 从 8 波降到 4 波；1–8 区间与按片序聚合语义不变，回放 lane 钉住旧值 2。ADR-0142。
