# C-14 子实验：Phase 5 重新锚定 diff（reanchorDiff）

> 日期：2026-12-02
> 实例：25 个（11–20 文件 21 个、21+ 文件 4 个）
> 判官：deepseek-v4-pro，3 轮真实判官；A′ / full / index 同数据集、同 GT
> 结论：**证伪，不采用；默认保持 `reanchorDiff=off`**

## 1. 问题与假设

大 MR 的 recall 缺口定位在「上下文稀释 / 注意力摊薄」。一个直觉修法是：工具往返之后原始 diff 被推远，
在 Phase 5（Deep Reasoning，产出候选前）把 diff 重新放到模型眼前。

- `full`：重贴本片完整 diff；
- `index`：只贴文件路径 + hunk 头（`@@ -a,b +c,d @@`），约 `full` 的 1/10 体积；
- 假设：重锚定应让候选更多落在变更行、提高命中，至少 `full` 应最有效。

## 2. 实现

| 项 | 内容 |
|---|---|
| 配置 | `limits.loop.reanchorDiff: "off" \| "full" \| "index"`，缺省 `off` |
| 落点 | `run/review-pass.ts` 的 `phaseBrief(index=4)`；文本生成 `run/reanchor-diff.ts` |
| 行为 | 只在 Phase 5 追加；Phase 6、repo 模式、空 diff 不追加；`off` 时消息逐字节不变 |
| 模板 | `config.ts` 与 `PiAgent.example.jsonc` 同步（字节一致测试通过） |
| 测试 | 全量 1506 passed / 1 skipped；build 通过；新增 `reanchor-diff.test.ts` 5 例 + config 缺省/覆盖/非法值 |
| 冒烟 | ClickHouse@36ea28a：Phase 5 请求含锚定文本，Phase 6 不含 |

关键机制事实（影响解释）：Phase 5 **不是一次性调用**。工具 schema 在整个 pass 内可用，工具预算只按整遍计
（单遍 `maxToolCalls=100`），Phase 5 的 `requestCount` 在 A′ 43 个实例中分布为 1:20、2:16、3:3、5:3、7:1。
即约一半实例在 Phase 5 内还会继续调工具；锚定文本只出现在进入 Phase 5 的第一条消息，后续工具结果会再次把它推远。

## 3. 实验设置

- 实例：从 `iterF91-108-large43` 中按真实 diff 的不同路径数取 11–20（21 个）+ 21+（4 个），共 25 个；
  这 25 个在 A′ 下全部单遍（无字符分片），三臂唯一变量是 `reanchorDiff`。
- 对照：`20261202-c14-a-large43`（同批实例、同模型、同判官、3 轮）。
- 臂：`20261202-c14-reanchor-full`、`20261202-c14-reanchor-index`，各 25/25 ok。
- 配置：`~/.PiAgent/benchmark-c14-reanchor-{full,index}.json`（基于 `benchmark-c14-base.json` 仅加该键）。
- 完整性：两臂均 `judge_mock=false`、`missing_instances=0`、3 轮 metrics 齐全。

## 4. 结果

### 4.1 整体（3 轮池化）

| arm | P | R | B | generated | hits | covered |
|---|---:|---:|---:|---:|---:|---:|
| A′ | 45.8% | 21.7% | **29.4%** | 104 | 48 | 55 |
| full | 39.0% | 17.8% | 24.5% | 111 | 43 | 45 |
| index | 37.3% | 16.8% | 23.2% | 109 | 41 | 43 |

### 4.2 逐桶

| bucket | arm | P | R | B | gen | hits | covered |
|---|---|---:|---:|---:|---:|---:|---:|
| 11–20 | A′ | 48.4% | 22.9% | 31.1% | 82 | 40 | 46 |
| 11–20 | full | 38.8% | 16.6% | 23.2% | 86 | 33 | 33 |
| 11–20 | index | 36.1% | 16.3% | 22.4% | 85 | 31 | 33 |
| 21+ | A′ | 36.4% | 17.0% | 23.2% | 22 | 8 | 9 |
| 21+ | full | 40.0% | 22.6% | 28.9% | 25 | 10 | 12 |
| 21+ | index | 41.7% | 18.9% | 26.0% | 24 | 10 | 10 |

### 4.3 配对差（逐实例均值，vs A′）

| arm | ΔP | ΔR | ΔB | win/loss/tie (B) |
|---|---:|---:|---:|---:|
| full | −15.3 | −2.0 | −3.9 | 9 / 14 / 2 |
| index | −14.3 | −5.1 | −5.8 | 7 / 13 / 5 |

### 4.4 重复率与成本

| arm | 重复率 | notReached | budget | toolCalls | inputTokens | 时长合计(s) |
|---|---:|---:|---:|---:|---:|---:|
| A′ | 0/104 | 699 | 619 | 765 | 907,505 | 5,158 |
| full | 1/111（0.9%） | 717 | 625 | 783 | 927,913 | 6,239 |
| index | 0/109 | 707 | 624 | 756 | 659,738 | 5,876 |

## 5. 判读

1. **两臂均未达到采用门槛**（B ≥ +3pp，或 P +5pp 且 R 不降），且都是负向；`index` 比 `full` 更差。
2. 失败形态一致：多生成 5–7 条，命中反而少 5–7 条；精度掉 6.8–8.5pp（池化），是**噪声增加**而不是覆盖增加。
   not-reached 与 budget 也几乎不变，说明重锚定没有把注意力拉回未覆盖 hunk。
3. **「diff 被推远」不是瓶颈**：`full` 把 diff 放到零距离都没有改善；这直接削弱了注意力距离假设。
4. 21+ 两臂方向为正（B +5.7 / +2.8），但只有 4 个实例，且 A′ 在该桶本身波动大，不能当结论。
5. 机制解释：Phase 5 仍可调工具，锚定文本只出现一次，后续工具结果会把它推远；同时开头重复一整份 diff 引入了
   两份同一变更，模型倾向于围绕重复内容再产出一批证据较弱的候选。
6. 结论：**不采用**；默认配置保持 `off`，开关与测试保留为负结果证据。

## 6. 后续（不自动立项）

- 若继续这条线，应改为「每轮工具结果后补一次轻量锚点」或「Phase 5 逐 hunk 输出 candidate / skip 理由并对齐覆盖账本」，
  而不是再次调整 diff 的呈现方式。
- 21+ 若要验证，需扩到 ≥10 个实例并做第二次生成。

## 7. 产物

| 类型 | 路径 |
|---|---|
| 结果目录 | `evaluation/results/iterF91-108/reviewpi/20261202-c14-reanchor-{full,index}` |
| 对照 | `evaluation/results/iterF91-108/reviewpi/20261202-c14-a-large43` |
| 数据集 | `evaluation/data/iterF91-108-large25.jsonl`（ID 清单 `.ids.txt`） |
| 配置 | `~/.PiAgent/benchmark-c14-reanchor-{full,index}.json` |
| 复算 | `.scratch/exp-context-impact/analyze_reanchor.py` |
| 日志 | `.scratch/exp-context-impact/logs/reanchor-{full,index}.log` |
