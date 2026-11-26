# exp-multifile-recall-M06-stage0-20261126

> 目的：判断 not-reached hunk 能否用第一遍结束后可获得的低成本特征排序出来，只对 top-K 做第二遍，补大 diff 的 not-reached 漏报。
> 结论：**通过**。M-01 91 条按实例 top30% 覆盖 **61.0%** not-reached GT（随机 30%），11–20 55.5%、21+ 58.3%；简单按 hunk 增删行数排序也有 57.4%。值得做 Stage 1，但 precision 只有 27.6%，第二遍仍要看成本。

## 方法

- 数据：
  - Stage 4 34 条 / 333 GT（语义分组 + 逐文件枚举，2 轮 judge）；
  - M-01 91 条 / 588 GT（当前默认，单轮 judge）。
- 只取 coverage 账本 `status=not-reached` 的 hunk；标签 = 该 hunk 是否含 GT。
- 特征只用第一遍结束后可获得的信息：
  - hunk 大小/增删行/文本长度；
  - 文件路径/类型/深度、文件 hunk 数、在 diff/文件中的位置；
  - 同文件是否已有 candidate；
  - 通用风险关键词（安全/错误/空值/资源/并发/边界/序列化），不使用 GT 类别。
- 评估：
  - 单特征 AUC；
  - top 10/20/30% 的 GT recall；
  - logistic 回归的 leave-one-instance-out（LOO）；
  - 按实例 top-K（实际部署形态：每个 MR 只补自己的 top-K hunk）。

## M-01 91 条主结果

- not-reached hunk：1,442 个；含 GT：228 个；GT 总数：305。

| 形态 | AUC | top10% GT recall | top20% | top30% | top30% precision |
|---|---:|---:|---:|---:|---:|
| logistic LOO（全局 top-K） | 0.744 | 29.8% | 48.2% | 63.6% | 31.9% |
| **logistic LOO（按实例 top-K）** | — | **31.8%** | **51.1%** | **61.0%** | **27.6%** |
| 仅 `logChanged`（按实例） | — | — | — | 57.4% | 25.3% |
| 随机基线 | — | 10% | 20% | 30% | 15.8%（正样本率） |

单特征 AUC（M-01）：

| 特征 | AUC |
|---|---:|
| logChanged | **0.638** |
| logTextChars | 0.615 |
| logFileHunks（反向） | 0.348 |
| nullish | 0.535 |
| concurrency | 0.542 |
| boundary | 0.531 |
| security | 0.488 |
| candidateInFile | 0.478 |

## 分档（按实例 top30%，logistic LOO）

| 档位 | not-reached hunk | 含 GT hunk | GT | 选中 hunk | 选中 GT | GT recall | precision |
|---|---:|---:|---:|---:|---:|---:|---:|
| 1–5 | 399 | 71 | 90 | 145 | 53 | 58.9% | 28.3% |
| 6–10 | 224 | 39 | 60 | 73 | 46 | **76.7%** | 38.4% |
| 11–20 | 584 | 87 | 119 | 182 | 66 | **55.5%** | 24.7% |
| 21+ | 235 | 31 | 36 | 71 | 21 | **58.3%** | 22.5% |

## Stage 4 34 条

- not-reached hunk：945 个；含 GT：112 个；GT 总数：141。
- logistic LOO 全局 top30：GT recall **56.0%**，precision 21.5%，AUC 0.703。
- 与 M-01 方向一致，说明信号不是当前默认独有。

## 判读

1. **排序有信号**：M-01 按实例 top30% 覆盖 61.0% not-reached GT，约为随机 30% 的 2 倍；11–20 55.5%、21+ 58.3%，都在 50% 以上。
2. **大部分信号来自“大 hunk”**：`logChanged` 单特征按实例 top30 就有 57.4%，logistic 只加到 61.0%。Stage 1 可以先用最简单的“按增删行数排序”，不一定要上模型。
3. **precision 只有 27.6%**：选中的 30% hunk 里约 72% 没有 GT；第二遍会看到大量空 hunk，成本/收益要算清。
4. **仍然是部分修复**：top30% 覆盖 61%，剩下 39% 的 not-reached GT 在 top30 之外；它不是全量覆盖。
5. **不是 GT 泄漏**：特征只用 hunk/文件/diff/第一遍 candidate，不使用 GT 类别；LOO 按实例留出，避免同实例记忆。

## 建议 Stage 1

- 排序：先用 **`logChanged`（增删行数）top30%**，作为无模型基线；logistic 作为可选增强。
- 形态：
  - 只对选中的 not-reached hunk 做第二遍；
  - 输出 `candidate` 或空，**不写 no-issue 账本**；
  - 按文件/实例批量发，设 maxHunks/maxChars 上限；
  - 新增候选走原候选门 / Evidence Gate / 去重。
- 10 条 smoke 看：
  - 选中 hunk 的 GT 覆盖是否接近诊断的 55–58%；
  - 新增 finding 的命中率；
  - precision 回退 ≤2pp、重复可控；
  - token/请求是否可接受。
- 未过不跑 34/91。

## 证据

- `analyze_not_reached.mjs` → `not-reached-diagnostic.{md,json}`（Stage 4 34）
- `analyze_not_reached_m01.mjs` → `not-reached-diagnostic-m01.{md,json}`（M-01 91）
- 数据：Stage 4 34 条 run、M-01 91 条 run；diff 来自各实例 base..head。
