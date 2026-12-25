# DeepSeek-v4.1-flash 臂：离线去掉 test 路径意见（不重跑 judge）

> 口径：用已有的 `deepseek-v4-pro` 官方判分结果（`evaluations.json`），离线删除
> 来自 test 路径 findings 的候选（44 条），不调用任何模型、不重跑 step2/step3。
> 生成配置：`balanced` + `testFiles.skip=false`，50 PR，447 findings（其中 test 路径 44）。

## 方法

- 目标：去掉 44 条 test 路径 finding 对应的候选（`candidates.json` 中 44 条）。
- 官方 step2 会把 finding 重写/翻译为候选并按顺序返回，原文与候选不是逐字对应：
  - 37 个 PR 的 findings 数与候选数相等，按序一一对应；
  - 12 个 PR 数量相差 1–3，用标识符 token 相似度的顺序对齐补齐（所有 44 条 test finding 均匹配到候选）。
- 在 `evaluations.json` 中删除这些候选：
  - 若删除的候选是 TP：从 `true_positives` 移除，对应 golden 转入 `false_negatives`；
  - 若是 FP：从 `false_positives` 移除并扣减 `fp`；
  - 其余 TP/FP/FN 不动，再用官方 `score_tools`（β=2，strict/core/all）重算。
- 结果视为**近似**：候选由 step2 重写，映射依赖顺序/标识符对齐，不是逐条人工核对。

## 结果

| profile | 口径 | P | R | F1 | F2 | TP / FP / FN |
|---|---|---:|---:|---:|---:|---|
| strict | 原 | 24.3 | 69.1 | 36.0 | 50.5 | 96 / 299 / 43 |
| strict | 离线去 test | 25.3 | 64.7 | 36.4 | 49.3 | 90 / 266 / 49 |
| core | 原 | 26.2 | 67.1 | 37.7 | 51.1 | 106 / 299 / 52 |
| core | 离线去 test | 26.9 | 62.0 | 37.5 | 49.2 | 98 / 266 / 60 |
| all | 原 | 26.9 | 63.6 | 37.8 | 50.0 | 110 / 299 / 63 |
| all | 离线去 test | 27.7 | 59.0 | 37.7 | 48.1 | 102 / 266 / 71 |

- 44 条 test 候选里：**8 条命中 golden（TP）**、33 条是 FP、3 条未进入计分（去重 sibling）。
- 删除后：FP −33、TP −8、FN +8；precision 仅 +0.8pp（all），recall −4.6pp，F1 基本持平（−0.1pp），**F2 −1.9pp**。
- strict / core 同样：F2 −1.2 / −1.9。

## 结论

即使 DeepSeek-v4.1-flash 报了不少 test 路径意见，它们并非纯噪声：其中 8 条命中 golden。离线去掉后 precision 只小幅上升，recall 下降更多，**F2 反而变低**。因此“过滤 test 文件意见”不是这条臂的提分手段。
