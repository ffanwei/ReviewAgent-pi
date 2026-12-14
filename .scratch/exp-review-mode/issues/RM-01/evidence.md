# RM-01 证据 · 测试数据与结论同步（来自 exp-stability / exp-context-impact）

> 作用：本分支不做重复实验——以下数字是三档开关的**已测锚点**与设计依据。
> 完整报告路径见 map.md「方案与证据入口」。

## 1. S-09 定论数据（balanced 档的实测依据；39 实例 / 341 GT / 三判官 2/3 × 3 reps）

**协议口径**：

| 臂 | P | R | B | 意见/rep | covered | 3/3 | 中间态 | 成本 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| base（= precision） | 35.0 | 30.8 | 32.8 | 273 | 105.0 | 70 | 75 | 47.4M |
| loose（= balanced 发射面） | 30.7 | 34.5 | 32.5 | 346 | 117.7 | 74 | 89 | 48.7M（+2.7%） |

**单判官口径（与 OCR 可比）**：base P 35.2 / R 30.8；loose P 31.2 / R 34.9；
OCR P 31.1 / R 37.0（意见 351、每实例 3.15M token）——**loose 复刻 OCR 发射画像
（意见 346 vs 351、hits 108 vs 109、P 逐位重合），成本 1/2.6**；对 OCR 的 R 差距
6.2pp → 2.1pp（剩余为覆盖广度差，归 C-14 线）。

**per-rep 明细**：意见 352/349/338、token 46.8/48.9/50.4M、covered 110/130/113
（rep2 热 rep）——密度与成本自身 ±2% 稳定。

**边际效率**：+73 条意见/rep 换 +10.6 hits → 边际 P ≈ 14.5%（C-13 为 16.5%——
「多报换命中」的边际精度在该模型上近常数）。

**稳定性（判死面，产品档位须知）**：中间态 75→89；17/70 稳定命中被扰动；转移矩阵
33 条从 0/3 抬起只有 1 条到 3/3；漏斗层 4（发出未命中）27%→42%。单次检视用法无感，
**重复检视 / CI 门禁型用法是真实回退**——档位文档应标注。

## 2. C-13 定论数据（recall 档的实测依据；全量 108 / 676 GT / 单判官三轮）

| 口径 | P | R | B | generated | covered |
|---|---:|---:|---:|---:|---:|
| matched-108（precision） | 41.29 | 25.05 | 31.18 | 377 | 169.3 |
| relax（recall 发射面） | **30.12** | **34.02** | 31.95 | 686 | 230.0 |
| Δ | −11.17pp | **+8.97pp** | +0.77 | +81.9% | +60.7 |

- 边际 precision ≈ 16.5%（+309 条换 +51 hits）；代价主要是 P3 风格类
  （P3 66→277）；
- **tips 投影（产品可见面）**：R +5.77 / B **+2.27**——呈现层过滤（confidence/
  suppress）吸收生成噪声，「均衡档」的实现底座；
- 成本 +11.1%；归因未拆分（类型闸与「引入或加重」同时放开）。

## 3. 召回杠杆全景（哪条杠杆动哪个数）

| 杠杆 | R | P | 成本 | 状态 |
|---|---|---|---|---|
| S-01 逐文件义务 | +3.2 | 持平 | −2.9% | 已在 v0.7.5 基线内 |
| **S-09 emission loose（= balanced 发射）** | +3.7 | −4.0 | **+2.7%** | 文案 = design.md §A |
| **C-13 promptMode recall（= recall 发射）** | +9.0 | −11.2 | +11% | 文案 = design.md §B |
| coverage.repair（大 MR 补漏） | +2.5~3.4 | −2.3 | +37% | 已在 main，默认关 |
| 换检视模型 v4-flash | ? | ? | ~ | 未测 |

负向勿碰：S-02 enforce（B−3.7）/ S-04 重选（B−4.6）/ S-07 会话缩短（B−3.0）/
S-08 commit 契约（covered−3.3）/ 温度 0（B 25.4）。

## 4. 五条设计结论（为什么开关长这样）

1. **均值可买，方差买不到**：提示词三证（S-01/C-13/S-09）能移动 R 的均值；五路
   （S-02/04/07/08/09）全部证明 facet 选择的分布形状（稳定性）是模型权重级属性。
   → 开关定位为**召回/精度档位**，不做稳定性承诺；
2. **「均衡」的正确定义是发射宽 + 呈现分层**：不是中间阈值——生成侧 balanced +
   现行 confidence 0.5 过滤链，两头各拿各的好处（C-13 tips B +2.3 先例）。
   → 呈现侧三档不动；
3. **P/R/均衡 = 定性权归属**（precision：检视器 / balanced：初判+作者终判 /
   recall：作者）——判据、措辞（断言 vs 警报）、产品承诺跟着归属走；
4. **两扇门机制正交，但 GT 群**未必**分离（2026-12-14 类型分解修正）**：balanced
   拆定性门、recall 拆范围门（机制正交成立）；但用 C-13 同款分类器对两杠杆的
   GT 增益做类型分解，**两档都是行为型为主**（loose 51% / recall 70% 为
   other+error+null；类型闸型标签只占 24%/17%）——「recall 抬类型 GT、loose 抬
   设计批评 GT」的说法**不成立**，类型镜头区分不了两种机制。C-13 报告自己也声明
   过归因混淆（类型闸与「引入或加重」同时放开，增益无法单独归因）。→ 可加性
   与机制分离要靠 RM-02 的判别实验，不能外推；
5. **repo 侧零证据**：repo 召回缺口疑似 coverage 型（C-14 线归因）而非发射型；
   scan 版文案是无 diff 语境的新语义。→ repo 缺省 recall 是产品决策不是实验结论
   （ADR 记录 + RM-03 补证）。

### 附：GT 增益类型分解（2026-12-14 补算，any-rep 口径，多标签）

| GT 增益按类型 | C-13 recall（108，存档） | S-09 loose（39，补算） |
|---|---:|---:|
| other+error+null（行为型） | 73/104（70%） | 26/51（51%） |
| style/doc+test+pre-existing | 18/104（17%） | 12/51（24%） |
| 其余 | 13/104 | 13/51 |

注意：分类器标话题不标闸门（loose 也有 test 标签增益 7——测试文件内的行为缺陷，
未被「测试缺失」禁令挡）——此表只能证伪「GT 群分离」，不能反过来证明分离。

## 5. 抄写源（commit 级）

- S-09 实现（emission 键 + LOOSE 派生 + 替换点 + 测试）：
  `git show 234a6fb`（exp-stability，可从本 worktree 直接 show——共享对象库）；
- C-13 实现（promptMode + recall 变体 + verifier/repair 档）：
  `git show 902b81c`（exp-context-impact）；
- S-09 报告（含 §8 杠杆定位 / §8.5 OCR 对照）：
  `D:/Project/ReviewAgent-pi/.claude/worktrees/exp-stability/.scratch/exp-stability/data/reports/20261214-s09-result.md`；
- C-13 报告：`D:/Project/ReviewAgent-pi/.scratch/exp-context-impact/relax-prompt-full108.md`。

## 6. 评测协议备忘（RM-02/RM-03 用）

- MR 侧：39 实例（`iterF91-108-c14def.jsonl`）× 3 reps 同日配对 + 当日 strict
  drift 校验 + 三判官 2/3；判读脚本模板 `score-s09.py`（同目录）；
  桥接命令模板见 exp-stability `data/scripts/run-s09.sh`；
- 判官仪器注意：glm-5.3-flash thinking 判官偶发 length-truncation 空响应
  （实例级重试可救回；上规模前建议 `JUDGE_MAX_TOKENS=24000`）；
- repo 侧：VUL4J 仓级口径（历史 commit `c21f0be`/`0d24fb0` 有先例）或另建。
