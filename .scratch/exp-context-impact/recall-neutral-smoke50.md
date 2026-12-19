# recall-neutral smoke50（2026-12-01）

- **假设**：`recall` 明确写「允许报告任何类型，包括测试/文档/命名/格式」会 priming 模型，导致 P3/风格类膨胀；改成「不禁止，但也不提」应能保留召回、减少噪声。
- **口径**：iterF91-108 前 50 条 / 321 GT；同一配置，除 `limits.promptMode` 外与 matched-108 一致；各 3 轮真实判官。
- **三组**：`default`（原提示）、`recall`（显式允许）、`recall-neutral`（不禁止也不提）。

## 1. 结果

| 模式 | P | R | B | generated | covered GT | P3 | style/maintainability |
|---|---:|---:|---:|---:|---:|---:|---:|
| default | **43.58** | 25.65 | 32.29 | 179 | 82.33 | 32 | 38 |
| recall | 33.64 | **36.24** | **34.89** | 324 | **116.33** | 137 | 147 |
| recall-neutral | 34.27 | 29.08 | 31.46 | 250 | 93.33 | 95 | 107 |

- neutral vs default：P **−9.31pp**、R **+3.43pp**、B **−0.83pp**。
- neutral vs recall：P **+0.63pp**、R **−7.16pp**、B **−3.43pp**。
- neutral 确实把 P3 从 137 降到 95、style 从 147 降到 107；但代价是召回几乎回吐一半，B 仍低于 default。

### tips 投影

| 模式 | P | R | B | generated | covered GT | dropped |
|---|---:|---:|---:|---:|---:|---:|
| default | **45.86** | 23.78 | 31.32 | 157 | 76.33 | 22 |
| recall | 40.38 | **28.76** | **33.59** | 213 | **92.33** | 111 |
| recall-neutral | 38.76 | 23.89 | 29.56 | 178 | 76.67 | 72 |

neutral tips 的 R 只比 default +0.11pp，B 反而 **−1.76pp**；recall 仍是三者中 tips B 最高的。

## 2. GT 类型（any-round，多标签）

| 类型 | total | default | recall | neutral |
|---|---:|---:|---:|---:|
| other | 102 | 24 | 36 | 32 |
| error | 88 | 21 | 28 | 25 |
| null | 81 | 20 | 28 | 25 |
| maintainability | 36 | 5 | 11 | 10 |
| contract | 35 | 10 | 16 | 14 |
| style/doc | 34 | 10 | 14 | 10 |
| perf | 30 | 5 | 10 | 8 |
| test | 14 | 4 | 7 | 6 |
| resource | 16 | 5 | 5 | 3 |
| security | 9 | 1 | 3 | 1 |

neutral 并非只丢风格：error/null/contract 也都低于 recall；它保留了一部分非风格增益，但不足以撑住 B。

## 3. 解释

- 显式允许确实有 priming：recall 比 neutral 多 74 条 finding，其中 style 多 40、P3 多 42。
- 但这 74 条不是纯噪声：recall 比 neutral 多 23 个 covered GT，边际命中率约 31%；neutral 相对 default 多 71 条 finding 只多 8 个命中（约 11%）。
- 也就是说，「明确列出可报类型」不仅放宽了噪声，也把生成导向了可匹配的 GT；完全中性反而让多出来的 finding 更散、更不准。
- neutral 的 B 低于 default，说明「不禁止也不提」不是免费的精度/召回折中；至少在这个 benchmark 上不成立。

## 4. 决定

- **不采用 recall-neutral**；保留 `recall` 作为 opt-in recall 模式。
- `recall-neutral` 仅作为 C-13 的负结果留档，不建议合并进产品默认路径。
- 下一步若继续 C-13，应拆「类型禁令」与「引入/加重」两个单因素，而不是继续在「提不提类型」上做更细的措辞。

## 5. 复算

```bash
cd D:/Project/ReviewAgent-pi
PYTHONIOENCODING=utf-8 python .scratch/exp-context-impact/analyze_neutral_smoke50.py
```

结果目录：`evaluation/results/iterF91-108/reviewpi/20261201-recall-neutral-smoke50`；配置 `~/.PiAgent/benchmark-aacr-v2-recall-neutral-50.json`（digest `3b0a8069e448`）。
