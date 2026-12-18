# ST-01 · 讨论归档

## 2026-12-17 · grill 共识（Q1–Q8）

**动机**：repo-review 占用模型资源过多、缓存亲和性差——本需求的主战场；
MR/PR 跑在生产用户各式网关上，保守处理。

经 grill-with-docs 两轮质询（Q1–Q6 + Q7–Q8）确认：

| # | 决策 |
|---|---|
| Q1 | 值 = `reviewagent-<uuid4>`：opaque，不含 taskId / 路径（用户数据不入外发头），跨次运行不复用 |
| Q2 | 作用域 = 每个检视单元一个：主会话 + 分叉的全部 Skill 会话 + one-shot 共用；MR 片 / repo 组各自一个；组重试 = 新 pass = 新 id；smoke 探针不带 |
| Q3 | 失败行为 = fail loud（被拒即报错）+ 用户关开关；不做自动摘头重试（真有用户撞上再后置） |
| Q4 | 开关默认值非对称：**PR（mr）默认关，REPO 默认开** |
| Q5 | 开关形态 = `limits.sessionAffinity: { "mr": bool, "repo": bool }`（沿用 languageKeys {mr, repo} 分维先例）；仅配置面，无 CLI 旗标 |
| Q6 | 验证 = 真跑 A/B（以 repo 为主战场 + MR 面 large-mr 冒烟）对比无头基线；结果如实进 tracker，无收益不删代码；sessionId 记进请求时间线行，审计 WireRequest 冻结不动 |
| Q7 | REPO 默认开的理由：repo-review 模型资源占用大、亲和性差，为提效而加 |
| Q8 | skill-only 跟随 `mr` 开关 |

**技术事实**（实现前查证）：

- pi-ai `StreamOptions.sessionId` 存在但只在 provider compat 声明
  `sendSessionAffinityHeaders` 时发头（openrouter / openai 形态）——
  Volcengine 网关不命中，直接用 = 什么都不发；
- pi-ai `options.headers`（ProviderRequestOptions）：无条件合并进 OpenAI
  客户端 `defaultHeaders` 且最后覆盖——**精确发 X-Session-Id 的可靠通道**；
- one-shot（`one-shot-llm.ts`）手工构造 headers，同点可加；
- 拒收风险评估：HTTP 语义要求服务端忽略未知头（RFC 7231）；现在每个请求
  已发自定义 `User-Agent`（pi-ai/…）且 Volcengine 真跑全通过——自定义头
  能过；真实风险是配了严格头部白名单的企业代理 / 自建网关（少见但存在），
  由开关兜底；
- 无头基线：skill-only large-mr 真跑缓存命中 84%（689k/821k token）。

**术语**：`CONTEXT.md` 新增「会话亲和」「路由会话键」两词条（与既有
「转录会话」区分）。

**实现范围**：config-limits（新键 + 校验 + 模板）→ reviewStreamFn /
one-shot 头缝 → review-pass 单元边界生成 id 并透传（loop / skill-pass /
修复类 one-shot）→ 请求时间线行带 sessionId → 单测 + repo/MR 真跑 A/B。

## 2026-12-17 · 实现与 A/B 结果

**实现**（`fix/0.8-stability` 工作区）：

- `limits.sessionAffinity {mr, repo}`（PR 默认关 / REPO 默认开）+ 模板同步；
- `reviewStreamFn.routingSessionId` → pi-ai `options.headers`
  （`X-Session-Id`，无条件进 defaultHeaders）；one-shot 修复链
  （structured-reply / candidate / tips / coverage / reply-repair /
  skill one-shot 兜底）全部同键透传；
- `review-pass` 检视单元边界生成 `reviewagent-<randomUUID()>`；
- 时间线行带 `routingSessionId`（TimelineScope 可选字段，审计
  WireRequest 冻结不动）。

**修复的真 bug**：`buildSpikeRuntime` 不消费用户配置的
`sessionAffinity`——repo 路径恒用内置默认（repo 开），对照组被污染。
时间线行核查发现；修复 + `runtime.test.ts` 单测。

**A/B（Volcengine，生产同款 key）**：当前网关**无收益**——
MR 84.0%→83.6%、repo 93.1%→93.2%（均在噪声内；第一轮 repo「+7.3pp」
是污染对照的假象，已作废重跑）。供应商缓存按内容哈希全局分布。

**用户决策（选项 B）**：生产就用这把 key，repo 维持默认开——无害 + 换
网关时的期权；MR 维持默认关。详见 `../session-affinity-ab/REPORT.md`。

**测试**：1721 用例全绿（默认路径零改动）。
