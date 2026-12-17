# fix/0.8-stability · 任务总表

分支：`fix/0.8-stability`（基线 `dev` @ `439a36f`，v0.8.0）
工作区：`.claude/worktrees/fix-0.8-stability`

近期目标：**0.8.0 稳定性优化**——网关路由亲和（X-Session-Id）等改善请求
缓存命中与可观测性的小步改动。

状态：`TODO / DOING / BLOCKED / DONE / DROPPED`

| ID | 任务 | 状态 | 验收证据 | 讨论 |
|---|---|---|---|---|
| ST-01 | X-Session-Id 路由会话键：每遍检视单元一个 `reviewagent-<uuid4>`，PR 默认关 / REPO 默认开（`limits.sessionAffinity`），主会话 + Skill 分叉 + one-shot 共用 | DONE | 实现完成 + 1721 用例全绿（含 session-affinity 5 组 / config 2 组 / buildSpikeRuntime 1 组）；真实 A/B：当前 Volcengine 网关无收益（MR 84.0→83.6%、repo 93.1→93.2%），用户拍板 repo 默认开保留为期权（选项 B）；顺手修 `buildSpikeRuntime` 配置透传缺失（真 bug，对照组污染） | [discussion](issues/ST-01/discussion.md) · [A/B 报告](../session-affinity-ab/REPORT.md) |

## 背景入口

- 缓存命中现状：skill-only 真跑 84%（`../exp-skill-only/skillonly-regression/REPORT.md`）
- 供应商缓存按请求前缀内容命中；X-Session-Id 只影响网关粘性路由（best-effort）
- 请求头注入点：`provider/pi-client.ts`（流式）/ `provider/one-shot-llm.ts`（one-shot，
  手工 headers）/ `provider/gateway-probe.ts`（smoke 探针）
