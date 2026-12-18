# ST-01 · X-Session-Id 真实 A/B · 2026-12-17

模型 `deepseek-v4.1-flash` @ Volcengine 网关（生产同款 key，临时配置在
`%TEMP%`）。A/B 结论先行：**当前网关上无收益**，repo 维持默认开是
**用户拍板的期权决策（选项 B）**，不是收益证据。

## MR 面（large-mr skill-only，2 片）

| 组 | 调用 | 未命中 input | 缓存命中 | 命中率 |
|---|---|---|---|---|
| 无头基线（12-17 回归） | 9 | 131,728 | 689,152 | 84.0% |
| 亲和开（mr:true） | 10 | 142,032 | 724,992 | **83.6%** |

时间线行验证：片级每行带 `routingSessionId`，s01/s02 各自独立
`reviewagent-<uuid4>`（作用域设计按预期落地）；任务级合并时间线不带
（按单元作用域，符合设计）。

## Repo 面（multilang 夹具，4 组）

**第一轮 A/B 作废**（目录 `repo-off-INVALID/`）：`buildSpikeRuntime`
不消费用户配置的 `sessionAffinity`（从 DEFAULT 起步只搬 languageRules /
genericReview / toolBudget / 超时 / 重试）——「关」组实际也发了头，
85.9%→93.2% 的表观差异是同条件噪声。时间线行核查发现后修复
（`buildSpikeRuntime` 加 `sessionAffinity` 参数，repo-spike-command 透传
`config.limits.sessionAffinity`），背靠背重跑：

| 组 | 调用 | 未命中 input | 缓存命中 | 命中率 |
|---|---|---|---|---|
| repo 关（修复后） | 37 | 14,092 | 190,720 | **93.1%** |
| repo 开（默认） | 34 | 13,070 | 179,584 | **93.2%** |

每组独立 `reviewagent-<uuid4>`（g001–g004 四个 id），关组无
`routingSessionId` 字段。

## 结论

- Volcengine 缓存按**内容哈希全局分布**，不做节点本地缓存——粘性路由
  对命中率无影响（MR：84.0→83.6；repo：93.1→93.2，均在噪声内）；
- **用户决策（选项 B）**：生产就用这把 key，repo 维持默认开——无害
  （RFC 7231 要求服务端忽略未知头；已有自定义 User-Agent 先证），当作
  换网关 / 供应商支持会话亲和时的期权；MR 维持默认关；
- `buildSpikeRuntime` 配置透传缺失是真 bug，已修 + 单测
  （`runtime.test.ts`）；A/B 的诚实价值：没有它，「+7.3pp」的假结论就
  上线了。

## 离线测试矩阵（1721 用例全绿）

- config：sessionAffinity 默认值 / 分维配置 / 非法值 fail fast / 模板
  与 PiAgent.example.jsonc 同源；
- one-shot：sessionId 在场→头存在，缺席→无头；
- loop：主会话与 Skill 分叉的每个请求同键；缺席零头；
- run（MR）：默认关不发头；开→全请求 `reviewagent-<uuid4>` 同键、
  逐 run 唯一、审计字节零污染；
- run（repo）：默认开发头；
- buildSpikeRuntime：用户配置覆盖内置缺省。
