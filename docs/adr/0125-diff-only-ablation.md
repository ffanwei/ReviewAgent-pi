# 0125. `limits.retrieval.diffOnly`：只看 diff 的消融开关

**状态**：已接受（2026-12-01，缺省关闭）
**关联**：[ADR-0025](0025-config-limits.md)（limits 配置面）、[ADR-0124](0124-oneshot-thinking-off.md)（一次性调用关思考）
**范围**：只增加一个缺省 `false` 的配置键与 toolkit 的一个选项；不改提示词、不改缺省行为。

## Context

外部实验提示「只看 diff、不读源码」的效果可能更好。此前无法直接验证：

- `limits.retrieval` 的三个键只限制读取次数 / 字符，不能真正关闭工具；
- `maxToolCalls` 是循环内部常量，MR 路径不可配；
- 用预算/gate 把调用拦掉会让模型把轮次浪费在「工具被拒绝」上，污染实验。

在 iterF91-108 上做消融需要一个**工具 schema 完全不进请求**的开关。

## Decision

1. 新增 `limits.retrieval.diffOnly`（缺省 `false`），`true` 时主检视与规则 Skill 会话的
   toolkit `schemas = []`——请求里没有 tools，模型只能依据 prompt 里的 diff；
2. 不是「工具被预算拒绝」：`executeTool` 对任何调用返回 unknown tool，但正常情况下
   模型看不到工具，不会发起调用；
3. 补漏 / 验证 / 判官不受影响（它们本来就是纯 hunk 输入）；
4. `config init` 模板与 `PiAgent.example.jsonc` 同步，缺省 `false`，不改变现有行为；
5. 审计的 `retrievalBudget` 会带出 `diffOnly` 值，便于复盘确认。

## Consequences

- 打开后是真正的单轮 / 少轮形态（108 例中 105 例 1 轮）；
- 计费 token 几乎不变（工具结果大多走缓存），但输出 token 变高、墙钟变慢；
- 效果在 108 条单 rep 上更好（B +1.2pp），但在复跑确认前**不设为产品缺省**；
- 规则 Skill 依赖 read/bash 工具，`diffOnly=true` 时规则 Skill 无法读包/仓库，
  只适合 MR 消融场景。

## Validation

- `packages/review-pi`：全量测试通过（新增 config 缺省/覆盖与 toolkit 空 schema 断言；
  审计字段 `diffOnly` 断言同步）；
- iterF91-108 消融（同判官修正口径）：有工具 B 32.1 / 只看 diff **B 33.3**（P 40.3→44.1、
  R 26.6→26.8、生成 390→354）；逐实例 25 升 / 20 降 / 63 平；
- 成本：计费 token 5.636M→5.491M（−2.6%）、输出 +34.5%、缓存读取 −91.4%、墙钟 +31%；
- 归档：`bench/experiments/2026-12-01-diffonly-108/`。
