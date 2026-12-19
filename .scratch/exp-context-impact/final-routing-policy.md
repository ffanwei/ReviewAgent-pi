# 最终分流检视策略（2026-12-02）

> 依据：iterF91-108（676 GT）+ 11–20 / 6–10 / 21+ 的 B/C/c2/E 对照 + diffOnly 108。
> 口径：P/R/B 为 3 轮判官池化；成本为每实例平均 token（input+cache+output）。

## 1. 策略表

| 变更文件数 | 策略 | 关键参数 | 依据 |
|---|---|---|---|
| **1** | **A′：单遍六阶段 + 工具** | `maxRounds=3`（实际 1 轮）；工具全开 | 1 文件平均 8.5 hunk、93.5 行/文件；A′ 44.4 vs diffOnly 37.3 |
| **2–10** | **diffOnly：只给 diff，不暴露工具** | `limits.retrieval.diffOnly=true` | 2 文件 49.9、5 文件 43.3、6–10 34.4；成本 56–115k |
| **11–20** | **E：4 文件/片 + 完整六阶段** | `maxFilesPerShard=4`、`minFilesToSplit=11`、`maxShardChars=60k`、`maxShards=24`、`phaseProfile=full`、`maxRounds=1` | E 34.0 vs C 27.4 vs OCR 33.2；E vs C 配对 +3.4 |
| **21+** | **C：4 文件/片 + lite（实验档）**；默认可回 A′ | `maxFilesPerShard=4`（200 文件时改 8–10）、`phaseProfile=lite`、`maxRounds=1` | C 33.2 vs A′ 23.2（n=4）；E 34.1 但成本 2.8×，不采用 |

**叠加规则（不单独成类）**

| 条件 | 动作 |
|---|---|
| generated / lock / test / docs / rename-only | 过滤或 diffOnly，不进入 E/C |
| 变更触及导出符号、签名、类型、异常、单位、配置默认值；路径命中 API/contract/migration/config/auth/concurrency | 在通用 pass 之上增加定向上下文 pass / rule skill（**尚未验证，默认关闭**） |

## 2. 预期效果与成本

| 方案 | P | R | B | token/实例 | 工具/实例 | 时长/实例 | 备注 |
|---|---:|---:|---:|---:|---:|---:|---|
| **1 A′ + 2–10 diffOnly + 11–20 E + 21+ C** | 39.1% | 33.3% | **36.0%** | 712k（OCR 32%） | 32 | 281s | 样本内 |
| 同上，21+ 回 A′ | 40.3% | 31.6% | **35.4%** | 608k（27%） | 26 | 267s | 成本更稳 |
| A′ 全部 | 39.8% | 26.3% | 31.7% | 546k | 24 | 189s | 现状 |
| OCR | 32.4% | 37.5% | 34.8% | 2,214k | 92 | 303s | — |

**样本内 35.4–36.0，高于 OCR 34.8；成本约 1/4–1/3。**
**样本外诚实预期：34–35.5**（E 11–20 配对 vs A′ −0.9；diffOnly 与 21+ C 都是单次生成/小样本）。

## 3. 不建议

- **不要用 C 在 1–5 文件**：C 在这些桶根本不触发分片，桶间差异是生成噪声。
- **不要用 c2**：行数门控 + 均衡装箱在 11–20 只修回 −0.1，6–10 还倒退。
- **不要在 6–10 用 E**：E 31.7 < C 32.7，且贵 29%；6–10 用 diffOnly（34.4）。
- **不要在 21+ 用 E**：E 34.1 ≈ C 33.2，但 11.6M token 是 C 的 2.8×，比 OCR 还贵。
- **不要把“每桶选样本内最优”的 36.2/36.7 当目标**：那是同一批数据上选出来的，交叉验证回落到 ~33.5。

## 4. 落地配置

1. 新增 `limits.retrieval.diffOnlyMinFiles=2`、`diffOnlyMaxFiles=10`（缺省关闭，保持现有行为）。
2. E 档：`split.minFilesToSplit=11`（只让 11+ 分片）、`maxFilesPerShard=4`、`maxShardChars=60000`、`maxShards=24`、`phaseProfile=full`、`maxRounds=1`、`concurrency=2`。
3. C 档（21+ 实验）：`minFilesToSplit=21`、`maxFilesPerShard=4`（200 文件时 8–10）、`phaseProfile=lite`、`maxRounds=1`。
4. 1 文件与 11–20 的 A′/E 都保持六阶段、工具全开；2–10 只保留 diffOnly。
5. 200 文件的生产上限：21+ 的 4 文件/片会需要 50 片，超过 `maxShards=24`；必须改为 8–10 文件/片（未测）或提高上限，并补“单文件按 hunk 切分”。

## 5. 验证计划（上线前）

1. **第二次生成**：2–10 的 diffOnly、11–20 的 E；确认 2 文件 49.9 与 E 的池化 +2.9 不是单次运气。
2. **21+ 扩样到 ≥10 个实例**：当前只有 4 个，C 的 +10pp 不能作为默认依据。
3. **hold-out repo**：按 repo 留出 20%，重新选择/确认阈值，避免在同一批 108 上过拟合。
4. **叠加规则 A（契约/API）**：先做 50–100 条标注的上下文 GT 集，测 trigger precision/recall，再决定是否启用 rule skill。
5. 成本护栏：E 只在 11–20 启用；21+ 默认 A′，C 只作为实验开关。

## 6. 深度门控（2026-12-02 补充分析；组级实现已被 G 证伪）

> **2026-12-02 更新**：把「行/文件 >20 → full，否则 lite」下沉到片级的 G 臂已跑完（11–20，21 实例）：G B 30.0 vs E 34.0（配对 −2.1），token 只省 20%。浅文件承载 59.7% 的 GT，lite 让浅片 P 从 31.9% 掉到 25.8%。**「浅 → 跳 Phase 1–4」不成立**；§6 的 MR 级深度门控只保留为「成本折中」候选，不再作为默认。后续验证见 C-16 的 H1′（全 full + 分箱 + 每文件预算）与 T1（浅片限工具、不跳阶段）。见 [c14-g-arm-report.md](c14-g-arm-report.md)。

对 108 实例按「行/文件」做中位数切分后，出现明显的分带规律：

| 范围 | 浅（低行/文件） | 深（高行/文件） |
|---|---|---|
| 6–10 | A′ 41.3 / OCR 38.1（**我们赢 +3.2**） | A′ 16.9 / OCR 25.9（**我们输 −9.0**）；diffOnly 33.1 最好 |
| 11–20 | E 28.9 ≈ A′ 28.6（E 无收益） | **E 38.9 vs A′ 33.3（+5.6）** |
| 1–5 | A−OCR +1.5 | A−OCR −3.5（弱） |
| 21+ | n=3/1，不可判 | — |

因此候选优化：

- **11–20 的 E 只在高深度启用**（行/文件 > 20）：样本内 B 35.8，token 461k（原 678k）；浅 11–20 用 A′。
- **6–10 高深度用 diffOnly**（与现策略一致）；浅 6–10 可试 A′（38.7）或 C（42.8，n=9，样本小）。
- 这些阈值是样本内中位数拟合，必须用第二次生成或 repo hold-out 复核后再进默认。

## 7. 三段式 r1（2026-12-03）：暂不改默认

把 1 文件合进 2–10 diffOnly 的三段式 r1 已跑完：1 文件 diffOnly B 45.2 vs A′ 44.4（+0.8，token 347k→58k），但 2–10 同配置 −3.5、11–20 同配置 −7.6。E 原生成用当前判官重评 34.0→34.8，判官只差 +0.8，说明 11–20 的下降是生成批次漂移。

因此：

- **默认路由暂不改**，仍是 1 A′ / 2–10 diffOnly / 11–20 E / 21+ C。
- 1 文件 diffOnly 是候选；下一步只做 13 个单文件实例的 A′ vs diffOnly 同批配对（各 3 次、交错、统一重判），通过后才合并。
- 不再用跨批次的整臂对比判断 1–2pp 的路由差异；见 [c14-three-stage-r1-report.md](c14-three-stage-r1-report.md)。

## 8. 生产误报风险与 diffOnly 采用前提（2026-12-06）

> 质询（用户）：diffOnly 可能只在缺陷密度高的测评集上有效（内部 6.3 GT/MR、CRB 3.5/PR；生产多数 MR 干净），干净 diff 上会产生大量误报，因此不能采用纯 diff 方案。

**事实核对**：

| 论点 | 状态 |
|---|---|
| 测评集缺陷密度远高于生产 | 成立；所有 benchmark 实例都带 GT，**任何臂的 clean-PR FP 都没测过**——缺口对 A′ 同样存在 |
| diffOnly 盲区 = 变更行安全性依赖仓内上下文（guard 在别处 / 调用方保证 / 跨文件契约） | 成立；这类 FP 是 A′ 能查证、diffOnly 只能猜的 |
| diffOnly 在 benchmark 上误报更多 | **不成立**：P 44.1 vs 39.8；非命中 1.84 vs 2.05 条/实例；生成 3.28 vs 3.49。A′ 的工具探索产生更多候选，抵消其验证收益 |
| diffOnly 会报 pre-existing 问题 | 结构上不可能：只看得到变更行；676 GT 97.8% 锚点在 hunk 内 |

**采用前提（2–10 diffOnly 转正前必须补，缺一不转）**：

1. **clean-PR 误报测试**：30–50 个已合并、无后续 fix、review 无缺陷指认的 PR；三臂 diffOnly / A′ / diffOnly+窄验证；测 FP/PR + 人工抽查 20 条。判据：diffOnly FP/PR ≤ A′ 或 ≤ 产品阈值，否则 2–10 回 A′ 或强制叠加验证层。
2. **生产形态为 C-06（diff-first + 窄验证）**，不是裸 diff：复用 C-19 验证器（保守 keep/drop、仅删 7.1%、召回零损失），压制 diff-only 盲区那几类 FP（guard 已存在 / 等价实现 / 契约已满足），成本远低于 A′ 全探索。
3. 完成前 `limits.retrieval.diffOnly` 保持默认关闭（现状）；2–10 diffOnly 仅为实验路由结论，不是产品默认。
4. 产品侧 FP 兜底（P3 抑制 / gate 复核）只降低展示噪声，不改变生成本身的 FP 率，不能替代 1。

## 9. 检视目标预设（2026-12-06，ADR-0132）

配置面新增：

```jsonc
"limits": {
  "reviewPriority": { "mr": "precision", "repo": "recall" }
}
```

- `precision`：单轮、关补漏、`evidence.mode=drop`、tips 压 P2/P3；**不预设 `diffOnly`**。
- `balanced`：与旧配置同效（显式写才启用）。
- `recall`：`promptMode=recall`、3 轮、Phase 5 补扫、补漏开、tips 不压。
- 缺省：`mr: precision`、`repo: recall`；显式 `balanced` 恢复旧行为。
- 显式键优先；全仓读取 `repoLimits`，PR 读取 `limits`。
- `diffOnly` 仍是独立路由开关：测评集 P +4.3pp，但干净 PR 的 FP/PR 未测，不随模式开启。

详见 [ADR-0132](../../docs/adr/0132-review-priority-presets.md)。
