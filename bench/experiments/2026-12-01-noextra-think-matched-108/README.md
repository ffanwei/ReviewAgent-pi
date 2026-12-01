# 同配置对照臂：prior 配置 + 五类关思考（108 条）

> 2026-12-01 · 分支 `exp-repo-review` · 判官 `deepseek-v4-pro`（thinking off）· 3 轮
> 原始产物：`evaluation/results/iterF91-108/reviewpi/20261201-noextra-think-matched-108/`
> 日志：`logs/noextra-matched-108.log`、`logs/noextra-matched-judge.log`

## 目的

为 `2026-12-01-noextra-think-108` 的 −3.8pp 找归因。那条臂与 11-30 对照臂同时差在
配置（findingScope / maxOutputTokens / contextWindow / oneShotMs）和构建（ADR-0127
通俗化提示词）上。本臂把配置退回 11-30 原样，只保留五类 thinking off，用同一构建重跑：

- **本臂 vs prior** → 构建/提示词效应；
- **本臂 vs noextra 臂** → 那 5 个配置键的效应（两者构建相同）。

## 配置

`~/.PiAgent/benchmark-aacr-v2-noextra-think-matched.json`（跑完已删除），
与 `2026-11-30-thinkingoff-108` 的有效配置逐键比对，只差：

| 键 | prior | 本臂 |
|---|---|---|
| `limits.coverage.repair.thinkingOff` | 旧键映射 | 迁移为 `limits.thinking.off`（等价） |
| `limits.thinking.categories` | 无 | 五类 `off` |
| `limits.repoScan.groupAttempts` / `groupTimeBudgetMs` | 2 / null | 3 / 600000（全仓专用） |
| `limits.retrieval.diffOnly` | null | false（等价） |

其余完全一致：`findingScope=true`、`maxOutputTokens` / `contextWindow` 自动、
`oneShotMs=600000`、`suppress=["P3"]`、repair `enabled/8/24000/12`、模型 `deepseek-v4.1-flash`。

## 结果（3 轮平均）

| 轮次 | P | R | B |
|---|---:|---:|---:|
| 1 | 41.6% | 25.4% | 31.5% |
| 2 | 41.4% | 25.0% | 31.2% |
| 3 | 40.8% | 24.7% | 30.8% |
| **平均** | **41.3%** | **25.0%** | **31.2%** |

## 三臂对比

| 臂 | 构建 | 配置 | P | R | B | 生成 | 覆盖 GT |
|---|---|---|---:|---:|---:|---:|---:|
| prior（11-30） | 旧 | prior | 40.3% | 26.7% | 32.1% | 390 | 181.0 |
| **本臂（matched）** | **新（含通俗化）** | **prior + 五类 off** | **41.3%** | **25.0%** | **31.2%** | 377 | 169.3 |
| noextra（12-01 上午） | 新（含通俗化） | 评测口径 + 五类 off | 36.6% | 23.1% | 28.3% | 388 | 156.3 |

- **本臂 vs prior：B −0.9pp**（P +1.0、R −1.7），逐实例 18 升 / 25 降 / 65 平；
  bootstrap 95% CI ±2.8pp（`comparison-vs-prior.json`），未过显著线；
- **本臂 vs noextra：B +2.9pp**，逐实例 30 升 / 24 降 / 54 平。

## 解释

1. **通俗化提示词不是 3.8pp 的主因。** 本臂与 noextra 臂的 finding 文本长度几乎相同
   （`failure_scenario` 中位数 264 vs 266，prior 为 401），说明两臂都执行了通俗化；
   但本臂回到 31.2，比 noextra 高 2.9pp。文本变短本身只对应本臂 vs prior 的 −0.9pp，
   在噪声范围内。
2. **那 2.9pp 来自单次生成的采样波动，不是配置。** 两臂构建相同，5 个配置键里
   `findingScope` 只作用于候选门（两臂 `OUT_OF_SCOPE` 均为 0）、`maxOutputTokens` /
   `contextWindow` 的 wire 实测完全相同（全部请求 `max_tokens=32768`）、`oneShotMs`
   只影响超时、`suppress` 只影响 tips/MCP。两臂有效请求等价，却差 2.9pp —— 这就是
   108 条单 rep 的生成噪声量级（逐实例 30/24/54 接近抛硬币）。
3. **thinking 仍然是空操作**：四类 0 调用、coverage-repair 两臂都关。

## 成本

| | prior | 本臂 | Δ |
|---|---:|---:|---:|
| 计费 token | 5.636M | 5.177M | −8.1% |
| 输出 token | 2.741M | 2.492M | −9.1% |
| 非缓存输入 | 2.895M | 2.684M | −7.3% |
| 缓存读取 | 57.22M | 51.94M | −9.2% |
| 缓存命中率 | 95.2% | 95.1% | — |

成本下降与 finding 描述变短、输出减少方向一致；但单 rep 下也只能作为方向性观察。

## 结论

- 12-01 上午「−3.8pp = 配置 + 提示词」的拆分里，**配置与提示词都不足以解释**；
  主因是单次生成的采样波动；
- 通俗化的代价（若存在）≤1pp，小于本 benchmark 的单 rep 噪声（~3pp）；
- 要判断 <2pp 的效应，必须做多次**生成**重复，而不是多次判官；
- 五类关思考在本 benchmark 上无质量影响，成本收益也无法在本 benchmark 度量
  （bridge 只记 agent + coverage_repair）。

## 文件索引

| 路径 | 内容 |
|---|---|
| `metrics.json` | 3 轮平均 summary |
| `comparison-vs-prior.json` | 与 prior 的 bootstrap CI |
| `audit-summary.json` | 108 条精简审计（已脱敏） |
| `results/` | 108 条 top-level 结果 JSON |
| `logs/` | bridge + 判官日志 |
