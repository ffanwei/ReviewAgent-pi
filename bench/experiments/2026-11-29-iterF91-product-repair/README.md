# iterF91 · 产品缺省 + coverage repair（2026-11-29）

## 判官修正（2026-11-30）

> 判官请求的 `chat_template_kwargs` 在火山网关被忽略，思考实际未关，部分回包 content 为空被静默计为未命中。
> 已只对「文件有 GT 且 judge_reason 为空」的 19 条补判（判官改用 `thinking.type=disabled`）并按官方去重口径重算。
> **修正后：P 40.4 / R 26.9 / B 32.3**（原表 37.7 / 24.8 / 29.9，下表为修正前原始记录）。


> **数据版本：`v0.7.0_repair_on`**（review-pi v0.7.0，产品缺省 + coverage repair 开启）
> 分支 `exp-repo-review` · 模型 `deepseek-v4.1-flash` · 判官 `deepseek-v4-pro`
> 原始产物：`D:/Project/bench/aacr-bench/evaluation/results/iterF91/reviewpi/20261129-product-repair/`（不入库）
> 日志：`repo-diff-skill-result/iterF91-product-repair-20261129.log`（gitignored）

## 目的

用**今天的产品缺省**配置跑一遍 iterF91 全量（91 个 PR 实例 / 588 个 file-level GT），
并在其上打开 `limits.coverage.repair.enabled`，观察与历史 baseline 的差距。
用户口径：今天产品缺省，repair 开启，十并发。

## 配置

| 项 | 值 |
|---|---|
| 数据版本 | `v0.7.0_repair_on`（完整参数见 `../2026-11-30-iterF91-108/README.md` 与 `metrics.json` 的 `configuration`） |
| 配置来源 | `~/.PiAgent/PiAgent2.jsonc` 复制一份，仅改 `limits.coverage.repair.enabled=true` |
| findingScope | 开（±10 行） |
| confidence | 0.3 |
| testFiles.skip | false（ADR-0092） |
| maxRounds | 3 |
| maxOutputTokens | 32768（gateway 缺省） |
| coverage repair | `maxRequests=8`, `maxChars=24000`, `maxHunksPerRequest=6` |
| 边界 | `maxFiles=10`, `maxDiffChars=1,000,000`, `maxDiffLines=2,000` |
| 并发 | 10（benchmark 侧） |
| 判官 / 指标 | deepseek-v4-pro / `file_semantic`, `line_k=1`, 1 round |

## 结果

| 指标 | baseline（历史） | **本次** | 变化 | OCR 参照 |
|---|---:|---:|---:|---:|
| Precision | 7.81% | **37.7%** | +29.9pp | 31.28% |
| Recall | 18.03% | **24.8%** | +6.8pp | 36.90% |
| Balanced | 10.9% | **29.9%** | +19.0pp | 33.86% |
| 生成意见 | 1,242 | **337** | −73% | 601 |
| 命中生成意见（P 分子） | 97 | **127** | +31% | 188 |
| 覆盖 GT（R 分子） | 106 | **146** | +38% | 217 |
| 总 token | 200.8M | **54.6M** | −73% | 198.7M |
| review 耗时（求和） | 43,158.8s | **25,325.6s** | −41% | 26,890.8s |

review 阶段 91/91 通过、0 失败，墙钟 56 分钟（并发 10）；judge 57 分钟。
单例 review 时长：中位 3.8 分钟、最长 14.1 分钟。

### 按 diff 规模拆分（同口径重算）

| 组 | 实例 | GT | 生成 | P | R | B | baseline P/R/B |
|---|---:|---:|---:|---:|---:|---:|---|
| 小 diff（<50KB） | 41 | 186 | 135 | 41.5% | 31.7% | 36.0% | 27.3% / 34.9% / 30.7% |
| 大 diff（≥50KB） | 50 | 402 | 202 | 35.2% | 21.6% | 26.8% | 3.4% / 10.2% / 5.2% |

增益集中在**大 diff**：P +31.7pp、R +11.4pp。小 diff 是「精准度换召回」——
P +14.2pp、R −3.2pp。

### coverage repair 的用量

- 84/91 个实例触发了 repair；
- repair 消耗 **636k 输入 / 1.78M 输出 token**，占全部输出 token 的 **45.7%**；
- 也就是说，repair 在当前配置下不是「小补丁」，而是接近一半的生成预算。

## 口径警告（重要）

1. **baseline 不是同日对照。** `iterF91-baseline.json` 是复用历史检视 + judge 的记录
   （配置为更早的产品形态），本次是「今天缺省 + repair」对历史基线的差，**不能**把
   +29.9pp 全算在 repair 头上。本轮没有 repair-off 的同日臂。
2. **生成意见减少 73%（1,242 → 337）** 来自配置历史差异，不是 repair 造成；这也是
   precision 上升的主要来源之一。若要做干净的 repair 归因，需要同日跑 repair-off 臂。
3. 单轮 LLM judge，±2–4pp 属正常噪声；blast radius 内部差异（如 22 个实例 0 命中）
   比总分更有诊断价值。

## 复现

```bash
cd /d/Project/bench/aacr-bench/evaluation
REVIEW_PI_BIN="D:/Project/ReviewAgent-pi/.claude/worktrees/exp-repo-review/packages/review-pi/bin/review-pi.js" \
./.venv/Scripts/python.exe run_smoke.py \
  --dataset "D:/Project/ReviewAgent-pi/bench/aacr-bench-v2/configs/iterF91.jsonl" \
  --baseline "D:/Project/ReviewAgent-pi/bench/aacr-bench-v2/metrics/configs/iterF91-baseline.json" \
  --run-id 20261129-product-repair \
  --config "<产品缺省配置的副本，打开 coverage.repair.enabled>" \
  --concurrency 10 --timeout-minutes 30 --eval-rounds 1
```

> 注：evaluation 目录里的 `run_config.py` 默认数据集路径指向旧的 `docs/bench`，会报
> 「缺少数据集」；直接调 `run_smoke.py` 并显式给 `--dataset` / `--baseline`。

## 文件索引

| 路径 | 内容 |
|---|---|
| `metrics.json` | 汇总、小/大拆分、repair 用量、baseline / OCR 对照、91 条逐实例行 |
| 外部结果目录 | 每个实例的 `*.json`（含 `token_usage_breakdown` 与 audit 路径）+ `metrics_claude_20261129_204629.json` |
