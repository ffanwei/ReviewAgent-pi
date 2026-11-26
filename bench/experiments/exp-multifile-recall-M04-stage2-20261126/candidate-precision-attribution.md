# M-04 · candidate 精度归因（当前默认 91 条，零模型）

> 目的：在没有新模型 run 的情况下，判断 candidate 精度能否靠“去重 / 置信度 / P3 / 类别 / 测试路径 / changed-line scope / 条数上限”改善。
> 结论：**没有可用的机械杠杆**。唯一正向是排除测试类（`可测试性` 或测试路径），B 仅 +0.6~0.7pp；其余过滤全部伤 B。不建议为此跑 34/91。

## 数据

- 当前默认 M-01：91 条 / 588 GT；280 findings，111 命中，P 39.6% / R 22.3% / B 28.5%。
- 逐 finding 与审计 `findings` 对齐，取 category / severity / confidence / evidence。
- covered GT 用 `matched_gt_indices` 并集重算，避免删掉“一条命中多条 GT”的 finding 时误算 recall。

## 169 条未命中 GT 的结构

| 分类 | findings | 占未命中 |
|---|---:|---:|
| 所在 hunk 没有 GT | 76 | 45.0% |
| 所在 hunk 有 GT，但没有命中 | 61 | 36.1% |
| 所在 hunk 已有其他命中（额外 findings） | 32 | 18.9% |
| 不在任何 hunk（文件/行号越界） | 2 | 1.2% |
| 同文件 ±2 行重复 | 11 | 6.5% |
| confidence < 0.5 | 23 | 13.6% |
| 无 evidence | 0 | 0% |

- 45% 的未命中落在“没有 GT 的 hunk”。这些不一定是假阳性，很多是测试/维护建议，GT 本身不完整。
- 36% 是“hunk 有 GT 但 finding 对不上”，属于模型报了同 hunk 的另一个问题；硬过滤会连带丢掉真问题。
- 只有 6.5% 是 ±2 行重复，13.6% 低置信；可机械治理的空间很小。

## 过滤模拟（91 条，零模型）

| 形态 | findings | 命中 | 覆盖 GT | P | R | B | ΔB |
|---|---:|---:|---:|---:|---:|---:|---:|
| baseline | 280 | 111 | 131/588 | 39.6% | 22.3% | **28.5%** | 0.0pp |
| ±2 行去重 | 271 | 109 | 129/588 | 40.2% | 21.9% | **28.4%** | −0.1pp |
| confidence ≥0.5 | 246 | 100 | 120/588 | 40.7% | 20.4% | **27.2%** | −1.4pp |
| 排除 P3 | 235 | 96 | 116/588 | 40.9% | 19.7% | **26.6%** | −1.9pp |
| 排除「可测试性」 | 259 | 110 | 130/588 | 42.5% | 22.1% | **29.1%** | **+0.6pp** |
| 排除测试路径 + 可测试性 | 256 | 110 | 130/588 | 43.0% | 22.1% | **29.2%** | **+0.7pp** |
| 只保留可靠性/安全 | 194 | 84 | 98/588 | 43.3% | 16.7% | **24.1%** | −4.5pp |

## 其他精度杠杆

| 形态 | 结果 |
|---|---|
| 每实例最多 3/5 条 | B 24.7 / 27.1（−3.9 / −1.4pp） |
| 每文件最多 3/4 条 | B 27.9 / 28.2（−0.6 / −0.3pp） |
| 每文件每 10 行最多 1/2 条 | B 28.2 / 28.3（−0.3 / −0.2pp） |
| 同文件/全局 title 去重 | 0 条可去重（titles 全不同） |
| 只保留新增行 | 270/280 findings 本来就在新增行；B 28.1（−0.5pp） |
| 新增行 ±10 | B 28.2（−0.3pp） |

## 判读

1. **candidate 精度不是“重复/低置信/风格”问题**：重复只占 6.5%，无 evidence 为 0，低置信 13.6%；去重、置信度、P3、条数上限都伤 B。
2. **主要“未命中”是 GT 外的问题**：45% 在无 GT hunk，36% 是同 hunk 的另一个问题。它们可能是真实缺陷，只是 benchmark GT 没收录；硬过滤是在追 GT 精度，不是产品精度。
3. **唯一正向是测试类排除**：`可测试性` +0.6pp，叠加测试路径 +0.7pp；代价是 1 条命中、1 个 GT 覆盖。收益太小，不值得 34/91。
4. **建议**：不启动 candidate 精度 A/B。若产品明确“不报测试类建议”，可把 `可测试性`/测试路径排除作为独立产品规则；否则 candidate 精度这条线应到此为止。
5. **若要继续提质量**，回到 recall 的结构性杠杆（候选 hunk 后置定向枚举、对大 MR 的 review 预算/工具预算），而不是 candidate 过滤。

## 证据

- `analyze_candidate_precision.mjs` → `candidate-precision-m01.json`
- `simulate_precision_filters.mjs` → `precision-filter-sim.{md,json}`
- `simulate_caps.mjs` → `cap-sim.{md,json}`
- `simulate_title_dedupe.mjs` → `title-dedupe-sim.{md,json}`
- `simulate_univariate_filters.mjs` → `univariate-filter-sim.md`
- `simulate_added_line_scope.mjs` → `added-line-scope-sim.{md,json}`
