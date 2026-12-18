# ST-02 · 讨论归档

## 2026-12-18 · grill 共识（Q1–Q7 + 两轮复核）

**动机**：生产高峰期批量任务失败（模型超时 + 重试超时）；用户最初诉求含「快到 2 小时先上报已完成的」，经分析后收敛为最小方案：**skill 会话放宽 + Overlay，砍掉全部新机器**。

### Round 1（Q1–Q5）

| # | 决策 |
|---|---|
| Q1 | skillPassMs **改缺省**：1_200_000 → 3_000_000（50 min；模板 / example / 测试同步；删死常量 `SKILL_PASS_TIMEOUT_MS`） |
| Q2 | REPO 任务级不限时 + **单组最长 1 小时**（两者都已是现状 → 零改动；`groupMaxMs` 3_600_000 维持） |
| Q3 | 单请求级高峰放宽 = **配置 Overlay**（不动缺省） |
| Q4 | （当时待复核，见 Round 2） |
| Q5 | 配短 ADR-0154 |

技术事实（实现前查证）：

- `skillPassMs` 解析边界 1_000–3_600_000，50 min 无需改校验；唯一活开关是
  `limits.timeouts.skillPassMs`（`options.timeoutMs ?? …`，无调用方传前者）；
- `SKILL_PASS_TIMEOUT_MS`（10 min，ADR-0014 决策 11）全仓零引用，落后缺省两代；
- `groupMaxMs` / `groupTimeBudgetMs` 可配且 0 = 关闭（`withGroupTimeout` 对 ≤0 不设定时器），
  但维持缺省不动；
- 失败语义不对称：skillPassMs 到点只丢该 skill 的结果（组继续跑完）；
  groupMaxMs 到点整组 failed 且不可重试（`!timedOut` 排除 + attempts=1）。

### Round 2（Q4 再分析 + Q6/Q7）

- **Q4（建议：全砍）**：jobHardMs / jobWrapUpMs / `--job-time-budget` / REPO not-reached /
  REPO summary 覆盖段 / 终态计数全部不做。理由：REPO 不限时 → 无作用对象；MR 等价存量
  已在（abortAt 110 min、分片上报、not-reached 空意见、exit 0 partial）；唯一真实风险
  （组算术）用一行可选配置消化。
- **Q6：(a)** 组硬限缺省维持 1 h，Overlay 带可选 `groupMaxMs` 逃生阀（判据见票）。
- **Q7**：「仅当组失败率上升时启用」= 运维规则非代码；信号已齐（exit 0/2/1、job.json
  每组 status+error、B-01 统计、逐组进度行）；**刻意不做自动调参**。

用户追问「MR 也全砍吗」：对——砍的是「为 2h 墙新写的机器」（全 REPO-only）；MR 侧对应能力
是存量一行不动。追问「abort 后会调 MCP 上报意见 / summary / endTask 吗」：会——意见在片级
即时上报（ADR-0045），abort 后 10 min wrap-up 窗口内补完 tips 二段 + summary + endTask
（ADR-0081 第 9 步 finally 全路径必走），0 片完成也保证空意见 + 固定总结（ADR-0132）。

### 复核发现（用户采纳两个建议）

1. **shardEstimateMs 估时失真**：派发截止 = abortAt − 25 min 估时；50 min 会话下 85 min 后
   派发的片必被 abort → Overlay 加可选行 `shardEstimateMs: 3_600_000`。
2. **单遍小 MR 全有或全无**：单遍撞 deadline = 整遍失败（ADR-0150，无 partial）；50 min 上限
   扩大「2 个病态慢 skill 撞 110 min」窗口 → 接受为已知行为，记入 ADR-0154 Consequences。

### 动态并发（AIMD）分析 → 不做，记 ST-03

用户提议「一小时内失败超 N 次动态降并发+加延迟，按平均速度恢复」。结论：**现在不做**——

- 根因未证实是「自己打太满」（Volcengine 公共网关可能是别的租户打满，对症的是超时放宽）；
  缺「失败率 × 自身并发」相关性数据；
- 组级失败信号晚到一小时，要快需把 retry 层连进调度层；同类自动机器刚在 Q4 砍掉；
- 复杂度：重写 worker 池（run.ts:754-777 极简拉取循环）+ 滚动窗口 + 恢复斜率 + 4~6 新配置键
  + 决策留痕，本体 100–200 行、含测试/配置/文档 ~600–1000 行，落在最不能出 bug 的调度热路径。

替代：Overlay「高峰档 profile」（`groupConcurrency` / `split.concurrency` 调低 + 超时放宽，
运维侧按时段选档）；ST-03 候选票立项条件 = ST-02 上线后用 B-01 + 时间线验证失败率与自身并发
显著相关。

### 最终改动面

代码 1 个数字（skillPassMs）+ 文档同步 + ADR-0154 + 本票（Overlay）；其余全部零改动。
