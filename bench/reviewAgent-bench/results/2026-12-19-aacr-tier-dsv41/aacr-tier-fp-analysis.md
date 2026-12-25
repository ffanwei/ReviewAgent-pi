# AACR 三臂 FP 根因分析（2026-12-19 三档对照）

> 数据：`results/2026-12-19-aacr-tier-dsv41/` 三臂（`reviewPriority.mr = precision / balanced / recall`，tencent/deepseek-v4.1-flash，skip=true，1 rep，单判官 deepseek-v4-pro 单轮）。
> 原始生成/判分：`work/aacr/results/iterF91-108/reviewpi/20261219-tier-{precision,balanced,recall}-dsv41-{main,small69}/`（main 39 + small69 69 = 108 个唯一实例；21plus 是 small69 子集，不重复计）。
> 分析日期：2026-12-22。本报告不改动任何生成/判分产物，全部为离线分析；汇总数字见同目录 `aacr-tier-fp-analysis-summary.json`。

## 0. 结论摘要

1. **AACR 的 FP 与 CRB 一样，大头不是“乱说”，而是“真实问题但不在 reference GT / 同一根因被文件级匹配漏掉”**：1059 条 FP 中 `valid_not_in_gt` 543 条（51.3%）、`same_as_gt_missed` 236 条（22.3%），两者合计 73.6%；`wrong_claim` 仅 3 条（0.3%）。按臂看，真实问题占 FP 的比例为 precision **86.9%**、balanced **77.5%**、recall **63.1%**；balanced/recall 的纯噪声（style/speculative/wrong）分别为 22.5%/35.1%，precision 仅 13.1%。
2. **各臂 FP 结构随“放开类型”单调恶化，但主体仍是真实问题**：precision 臂 FP 中 63.8% 是 `valid_not_in_gt`，style+speculative 仅 13.1%；recall 臂 style_nit 升到 23.4%、speculative 11.5%，同时仍有 42.7% `valid_not_in_gt` + 20.4% `same_as_gt_missed`。放宽范围主要生产金标里没有的风格/推测类评论，但没有改变“真实问题占多数”的结构。
3. **AACR 判分器按文件做语义匹配，存在结构性漏匹配**：generated comment 所在文件没有任何 GT 评论时，判分器直接记 `matched_gt_indices=[]`、不调用 judge（FP）。26.5%/31.7%/35.1% 的 FP 落在完全无 GT 评论的文件上；`same_as_gt_missed`（同根因但文件/位置/措辞不同导致漏匹配）有 67/236 落在无 GT 文件。跨文件同根因：在 A 文件报告、GT 在 B 文件，A 必记 FP，且 B 可能同时记 FN，即使合并成一条主位置，主位置不是 GT 文件时仍会 FP。
4. **评测口径缺陷不等于可以刷分**：AACR 的 precision 衡量的是“稀疏人工评论的按文件语义对齐率”，不是严格的“真实缺陷精度”，且没有 Clean-PR 误报指标。产品上仍应只报本次 diff 内有具体失败路径和实质后果的问题、同根因合并为一条；不建议为了命中 GT 而跨文件重复输出或在 diff 内滥报。评估时应同时看官方 P/R/F2（或 B）与诊断口径（去掉 `same_as_gt_missed`、按真实问题/噪声分桶的调整精度）。
5. **置信度在 AACR 上同样只有弱区分度**：precision 臂 confidence 分桶命中率从 `<0.5` 的 29.3% 升到 `≥0.9` 的 72.2%；balanced 31.8%→60.0%；recall 34.1%→61.5%，但中间桶基本平坦（27–35%）。FP 中真实问题与噪声的平均 confidence 仅差约 0.05–0.11（precision 0.628 vs 0.548；balanced 0.632 vs 0.518；recall 0.650 vs 0.603）。原 prompt 未定义 confidence 概念的问题在 AACR 同样明显。
6. **对实验 1A 的直接含义**：1A 的显著性 prompt 预计主要改善 balanced/recall 的 AACR 精度（砍掉 style/speculative/泛化类噪声），precision 臂可砍的空间只有约 13%；1A 的“同根因跨文件合并为一条”直接针对 `same_as_gt_missed`（占 FP 20–24%），但因文件级匹配机制，只有主位置落在 GT 文件时才能转化为命中，不能预期这部分全部变 TP。`valid_not_in_gt` 占 FP 43–64%，需要靠“报告价值/数量取舍”而不是单纯 confidence 阈值解决。

---

## 1. 数据、口径与方法

- **官方指标**：`results/2026-12-19-aacr-tier-dsv41/summary.md` 与 `metrics-*-deepseek-v4-pro.json`。三臂官方分集指标（P/R/B）为 precision 40.4/28.0/33.0、balanced 38.3/34.2/36.1、recall 33.5/37.6/35.4。
- **本报告的 TP/FP**：以 metrics 的 `generated_comments` 为准；`hit_new_gt=true` 计 TP，其余计 FP（包括 `matched_gt_indices` 非空但未命中新 GT 的重复命中）。三臂 generated 436/548/693，`hit_new_gt` 176/210/232，FP 260/338/461；合计 generated 1677、命中 618、FP 1059。注意 `summary.md` 中的“覆盖 GT”是匹配到的不同 GT 条数（189/231/254），与本报告的 `hit_new_gt` 生成评论数不同。
- **生成评论来源**：bench `scripts/aacr_v2_from_reviewpi.py` 从 `reviews_all.json` 生成 judge 输入；`map_findings` 只丢弃缺 file/line/title+desc 的项，不按 confidence/severity/genericReview/product 过滤。因此这里分析的是官方评测实际看到的全集，而非产品 presentation 过滤后的 `reviews_eval`。
- **FP 性质分类**：用 flash 模型（`thinking: disabled`）对 1059 条 FP 逐条分类 5 个标签；1051 条有标签，recall 8 条未打上（1.7%）。标签定义：
  - `valid_not_in_gt`：对本次变更是具体真实的问题/风险，但 reference GT 没有这条评论；
  - `same_as_gt_missed`：与某条 reference GT 同一根因，但文件/位置/措辞不同导致文件级语义匹配漏掉；
  - `speculative`：猜测性、泛化担忧、设计偏好或未证明的问题；
  - `style_nit`：风格、命名、死代码/未使用导入、纯文档/注释等低价值项；
  - `wrong_claim`：事实错误/误读 diff（很少）。
- **独立复核**：用 deepseek-v4-pro（思考关闭）对其中 423 条 FP（分布在 49 个实例；precision 100 / balanced 142 / recall 181）独立盲评。标签完全一致 336/423 = **79.4%**；把 `valid_not_in_gt + same_as_gt_missed` 视为“真实问题”、其余视为“噪声”的二分类一致 385/423 = **91.0%**（precision 93.0%、balanced 94.4%、recall 87.3%）。pro 在重合样本上的标签分布为 valid 227、same 121、style 52、spec 20、wrong 3。
- **局限**：标签仍是 LLM 辅助归类而非人工全量标注；pro 复核是部分重合样本而非全量/严格随机；只分析 2026-12-19 单判官 deepseek-v4-pro 的现有判分结果，未重跑 judge。

---

## 2. 各臂总表

| 臂 | 生成评论 | `hit_new_gt` (TP) | 精度 | FP | 其中未匹配 FP | 其中重复命中 GT 的 FP |
|---|---:|---:|---:|---:|---:|---:|
| precision | 436 | 176 | 40.4% | 260 | 245 | 15 |
| balanced | 548 | 210 | 38.3% | 338 | 324 | 14 |
| recall | 693 | 232 | 33.5% | 461 | 438 | 23 |
| 合计 | 1677 | 618 | 36.9% | 1059 | 1007 | 52 |

分集：

| 臂 | main 生成 / 命中 / 精度 | small69 生成 / 命中 / 精度 |
|---|---|---|
| precision | 225 / 85 / 37.8% | 211 / 91 / 43.1% |
| balanced | 280 / 102 / 36.4% | 268 / 108 / 40.3% |
| recall | 366 / 119 / 32.5% | 327 / 113 / 34.6% |

---

## 3. FP 性质分类（核心表）

| FP 标签 | precision (260) | balanced (338) | recall (461) | 全部 FP (1059) |
|---|---:|---:|---:|---:|
| `valid_not_in_gt` | 166 (63.8%) | 180 (53.3%) | 197 (42.7%) | 543 (51.3%) |
| `same_as_gt_missed` | 60 (23.1%) | 82 (24.3%) | 94 (20.4%) | 236 (22.3%) |
| `style_nit` | 11 (4.2%) | 22 (6.5%) | 108 (23.4%) | 141 (13.3%) |
| `speculative` | 23 (8.8%) | 52 (15.4%) | 53 (11.5%) | 128 (12.1%) |
| `wrong_claim` | 0 | 2 (0.6%) | 1 (0.2%) | 3 (0.3%) |
| 未标 | 0 | 0 | 8 (1.7%) | 8 (0.8%) |

- **真实问题占 FP（`valid_not_in_gt + same_as_gt_missed`）**：precision 226/260 = **86.9%**；balanced 262/338 = **77.5%**；recall 291/453（按有标签计）= 64.2%，按全 FP 计 291/461 = **63.1%**。
- **纯噪声占 FP（`style_nit + speculative + wrong_claim`）**：precision **13.1%**、balanced **22.5%**、recall 35.1%（未标 1.7%）。
- 典型标签示例（分类器 reason 摘要）：
  - precision `valid_not_in_gt`：“删除 taskId 属性致遥测…”，“删除两方法致事件永不上报”，“from_secs 改动致…”；
  - balanced `same_as_gt_missed`：“与 F001 同根因，参数未…”，“与 G1/G2 同根因：X-…”，“与 G1/G2 同根因：li…”；
  - recall `style_nit`：“未使用类型导入”，“仅命名可读性建议，无实质…”，“注释与实现不符，属文档性…”；recall `speculative`：“类型重复属设计偏好”，“单位假设无证据，泛化担忧”。
- `wrong_claim` 极少（0.3%），说明主要矛盾不是幻觉，而是“报什么/报多少/报在哪个文件”与稀疏 reference GT 的错位。
- 按 severity 看 FP：precision 为 P2 158 / P3 53 / P1 48 / P0 1；balanced 为 P2 213 / P3 70 / P1 55；recall 为 P3 224 / P2 173 / P1 59 / P0 5。可见 recall 放开后 FP 增量主要沉在 P3。

---

## 4. 结构性发现：文件级匹配、跨文件同根因与内部去重

### 4.1 文件级 judge 的机制

`vendor/aacr-bench/evaluation/judge.py` 按规范化文件路径把 reference comments 和 generated comments 分组匹配：

- generated comment 所在路径没有任何 GT reference 时，直接得到 `matched_gt_indices=[]`、`judge_reason=""`，不会调用 judge，因此必为 FP；
- `hit_new_gt=true` 只在匹配到一条尚未被其他 generated 命中的 GT 时为真；
- generated comment 即使与 GT 语义匹配，但命中的 GT 已被同实例更早/最佳评论占用（`matched_gt_indices` 非空、`hit_new_gt=false`），在 precision 口径仍按 FP 计；
- `same_as_gt_missed` 只是本分析的离线诊断标签，**官方 evaluator 不做任何过滤**，仍按 FP 计入 precision 分母。

### 4.2 跨文件与无 GT 文件

| 臂 | FP 落在无 GT 文件 | 占该臂 FP | `same_as_gt_missed` 且无 GT 文件 | `valid_not_in_gt` 且无 GT 文件 | 同实例同 path+line 重复 finding |
|---|---:|---:|---:|---:|---:|
| precision | 69 / 260 | 26.5% | 15 / 60 | 43 / 166 | 2 |
| balanced | 107 / 338 | 31.7% | 23 / 82 | 49 / 180 | 8 |
| recall | 162 / 461 | 35.1% | 29 / 94 | 58 / 197 | 11 |
| 合计 | 338 / 1059 | 31.9% | 67 / 236 | 150 / 543 | — |

（无 GT 文件 FP 的余数为 style/speculative/未标；`same_as_gt_missed` 无 GT 文件 15/23/29 合计 67，`valid_not_in_gt` 无 GT 文件 43/49/58 合计 150。）

- **跨文件例**：同一根因在 A 文件报告、GT 在 B 文件时，A 文件所在路径没有该 GT，judge 不会把 A 的评论与 B 的 GT 关联，A 记 FP；B 若没有对应报告则同时记 FN。即使我们内部把同根因合并成一条主位置，如果主位置选在 A 而 GT 在 B，仍是 FP。
- 同实例同 path+line 重复 finding 虽然数量不大（2/8/11 条），说明输出治理仍有确定性去重空间；另外重复命中 GT 的 FP 为 15/14/23 条（一条 GT 被多条 generated 评论命中时只计一次 TP）。

### 4.3 当前内部去重能力与边界

- `packages/review-pi/src/gate/candidate-gate.ts`：精确内容键 `(normalize(file), line, normalize(title))`；同根因键要求**同一文件、同类别、行号 ±5**，且同 rule 或标题 bigram Jaccard ≥ 0.5。
- `packages/review-pi/src/run/findings-merge.ts`：shard 合并只做精确内容键去重；代码明确不做模糊聚类、不做跨文件合并、不做 LLM 二次判断。
- `packages/review-pi/src/gate/candidate-merge.ts`：主检视与 skill 候选合并沿用同根因约束（同文件等），skill 优先级可配置。
- `packages/review-pi/src/cli/unified-tips.ts`：展示层不做同文件合并去重（ADR-0106），因此不能指望展示层消除这些 FP。
- 这解释了为什么有检视意见合并去重仍存在 `same_as_gt_missed`：内部同根因合并**只在同一文件内**生效，且要求行号接近；AACR 的 same-root 漏匹配大量是**跨文件**或同文件但行号距离较远的同根因评论。基线 balanced Phase 5 还明确要求“同一根因跨文件每个文件各报一条、不得折叠”，与这部分 FP 直接相关。

---

## 5. Confidence 校准（AACR 三臂）

按 `hit_new_gt` 口径的 confidence 分桶精度（命中数/桶内数）：

| confidence | precision | balanced | recall |
|---|---:|---:|---:|
| <0.5 | 29.3% (12/41) | 31.8% (27/85) | 34.1% (30/88) |
| 0.5–0.6 | 31.9% (38/119) | 30.2% (42/139) | 26.7% (40/150) |
| 0.6–0.7 | 39.2% (49/125) | 36.2% (46/127) | 34.0% (64/188) |
| 0.7–0.8 | 40.6% (28/69) | 43.5% (47/108) | 33.3% (46/138) |
| 0.8–0.9 | 56.2% (36/64) | 52.7% (39/74) | 35.0% (36/103) |
| ≥0.9 | 72.2% (13/18) | 60.0% (9/15) | 61.5% (16/26) |

- precision/balanced 的头部区间有区分度，但中段 0.5–0.8 基本平坦，且 FP 大量集中于此；recall 几乎无区分度。
- FP 中真实问题（valid + same）平均 confidence：precision 0.628、balanced 0.632、recall 0.650；噪声（style + speculative + wrong）：0.548、0.518、0.603。和 CRB 一致，confidence 不能区分“真实但非 GT”与“真实且命中 GT”，也不能在 recall 臂把噪声和真实问题分开。
- 原基线 prompt 只写 `confidence: 0 到 1 之间的数字`，没有概念、刻度或与严重度的区分；`candidate-normalize.ts` 缺省 0.5 并裁剪，`limits.confidence.min=0.5` 只过滤展示 tips，不约束生成与 `reviews_all`。实验 1A 已改为带概念/刻度锚点的说明。

---

## 6. 实际例子：`same_as_gt_missed` 与跨文件匹配

实例：`cline__cline@ca7f02b`（balanced 臂 main 集）。

- 我们的 finding：`src/shared/proto-conversions/models/api-configuration-conversion.ts:332`，P1 / 可靠性 / confidence 0.85 / rule `CONTRACT-003`；summary：“ModelsApiConfiguration 只有 task_id，这里写入的 ulid 不会进入 proto 消息”；failure_scenario 指出 `convertApiConfigurationToProto` 写入 ulid，而 `proto/models.proto:178` 仍是 `optional string task_id = 3`，会导致 tsc 失败或 task 标识丢失。
- reference GT G3/G4：`src/shared/proto-conversions/state/settings-conversion.ts:12` 与 `:139`，指 protobuf 字段不匹配（task_id vs ulid 映射）。
- 判分记录：`matched_gt_indices: []`、`judge_reason: ""`、`hit_new_gt: false`、`fp: true`、`path_in_gt: false`。
- 归因：问题本质与 GT 同根因，但报告文件是 models/api-configuration 转换器，GT 在 state/settings 转换器；两文件不同，文件级 judge 不关联，A 记 FP，B 侧可能记 FN。这是 `same_as_gt_missed` 的典型形态，也说明仅做“同根因合并”不够：主位置若仍选在 A 文件，官方文件级匹配仍不会命中 GT。

---

## 7. 对评测方式的判断与建议

### 7.1 AACR 评测是否有缺陷

有结构性缺陷，但不是“分数完全不可用”，而是**把稀疏人工评论对齐率当作缺陷精度**：

1. **稀疏 GT + precision 口径**：只有在 reference 评论覆盖范围内的真实问题才可能计 TP；范围外真实问题一律记 FP。`valid_not_in_gt` 占 FP 43–64%，是 precision 的系统性上限来源。
2. **按文件分组匹配**：`same_as_gt_missed`（同根因跨文件/跨位置/不同措辞）占 FP 20–24%，文件级隔离让判官看不到其他文件的 GT；无 GT 文件直接跳过 judge，产生结构性 FP 和潜在 FN。
3. **重复命中不对称**：同一 GT 被多条评论命中时只有一条计入 TP，其他即使语义匹配也计 FP；同时判分器无法区分“同根因重复”与“错误重复”。
4. **无 Clean-PR / 误报率指标**：无法衡量“没有问题却报问题”的真实产品误报，也无法体现评论的价值分层（style vs 真实缺陷）。
5. **结论**：AACR 适合衡量“与人工评论的对齐度/榜单可比性”，不能单独作为产品精度目标。优化时不应按判分器漏洞刷分（例如在 diff 内每个文件都报一遍、或忽视跨文件重复），而应同时跟踪官方 P/R/F2、诊断分桶（`same_as_gt_missed`、`valid_not_in_gt`、noise）和真实问题准确率。

### 7.2 产品与评测应对

- **产品**：保持 diff 相关性（只报本次变更引入/加重的具体问题）、同根因合并为一条并选择真正的根因主位置、保留高信号门槛与数量预算；不要因为评测按文件匹配就跨文件重复或放宽到已存在代码的泛化建议。
- **评测诊断**：在现有官方指标之外，离线输出：
  - `same_as_gt_missed` 占比（衡量匹配口径损失，不直接等价于产品错误）；
  - `valid_not_in_gt` 占比（衡量 GT 稀疏/取舍错位）；
  - noise 占比（style/speculative/wrong，产品体验真正可降的噪声）；
  - 去重/结构调整后的“官方口径估算精度”（明确标注为近似）。
- **实验 1A 的验证重点**：balanced/recall 上 noise 占比应下降，`same_as_gt_missed` 可因跨文件合并而变化；precision 臂提升空间有限，不应期待单 prompt 大幅改变 `valid_not_in_gt`。CRB 与 AACR 双基准同时看，避免只优化一个基准。

---

## 8. 与 CRB 三臂根因对照

| 指标 | precision | balanced | recall |
|---|---:|---:|---:|
| CRB `valid_not_in_golden` 占 FP | 70.3% | 61.8% | 47.9% |
| AACR `valid_not_in_gt` 占 FP | 63.8% | 53.3% | 42.7% |
| AACR `valid_not_in_gt` + `same_as_gt_missed` 占 FP | 86.9% | 77.5% | 63.1% |
| CRB `wrong_claim` 占 FP | 3.0% | 4.0% | 5.0% |
| AACR `wrong_claim` 占 FP | 0% | 0.6% | 0.2% |

- 两套基准的 FP 结构高度一致：**大头是真实问题/同根因漏匹配，纯错误很少**；差别在于 AACR 的文件级匹配制造了额外的 `same_as_gt_missed` 桶，CRB 则用独立判官与更丰富 GT 语义匹配，`duplicate_of_golden` 仅约 3–6%。
- 这强化了 CRB 的结论：继续强化“防幻觉”收益很小；真正的杠杆是 (1) 生成期的显著性/取舍提示，(2) 同根因合并与主位置选择，(3) Phase 6/确定性后处理的数量与类型治理；AACR 的 `same_as_gt_missed` 同时提醒我们把跨文件合并后的“主位置”选在根因所在文件。

---

## 9. 数据与产物

- 官方指标：`results/2026-12-19-aacr-tier-dsv41/metrics-{precision,balanced,recall}-{main,small69}-deepseek-v4-pro.json`、`summary.md`、`rm02-108-comparison.md`。
- 本报告汇总：`aacr-tier-fp-analysis-summary.json`。
- 本机分析中间产物（未入库，位于 `%TEMP%\hdr-test\`）：
  - `aacr_labeled_rows.json`（1677 行，generated comments + 匹配/命中字段 + 元数据）；
  - `aacr_fp_classify_flash.json`（1051 条 FP 标签）、`aacr_fp_classify_pro.json`（423 条 pro 复核标签）；
  - 脚本 `aacr-fp-prep.py`、`aacr-fp-classify2.py`、`aacr-fp-classify-pro.py`、`aacr-fp-aggregate.py` 及输出日志。
- 生成/判分原始任务目录：`work/aacr/results/iterF91-108/reviewpi/20261219-tier-{precision,balanced,recall}-dsv41-{main,small69}/`。
