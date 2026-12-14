# RM-01 讨论归档

## 2026-12-14 · 立项与方案同步（自 exp-stability / exp-context-impact）

**来源**：用户决定在 `exp/review-mode`（v0.7.5 基底）开发 P/R 优先级开关
（MR 缺省 precision / repo 缺省 recall，三档 precision/balanced/recall）。
方案、实测数据与结论从两条实验线同步至此：

- **方案**：`design.md`——文件级修改清单（~400 行 / 1-1.5 天）+ MR 侧逐字文案
  （S-09 loose / C-13 recall，均已实测）+ repo 侧新写草案 + 测试计划 + 实现顺序；
- **证据**：`evidence.md`——S-09（balanced 档锚点：R +3.7 / P −4.0 / 成本 +2.7%）
  与 C-13（recall 档锚点：R +9.0 / P −11.2 / 成本 +11%）完整数字、OCR 对照、
  召回杠杆全景、五条设计结论、commit 级抄写源（`234a6fb` / `902b81c`）与评测协议备忘。

**基底核查**（同步时实测）：`exp/review-mode` @ `8562dd8` = v0.7.5（output-layout
已合）；`buildStageInstruction` 4 参干净签名（`phases.ts:143`）；Zone A 选档点
（`review-pass.ts:463`）；无 promptMode / emission / commit 模式。
⚠️ 不 cherry-pick 两个源 commit（各自长在实验栈上），文案从 design.md 逐字取。

**三个必须进 ADR 的决策点**（ticket.md 风险区）：

1. repo 缺省 recall = 未实测文案设为缺省（本仓「未测不动默认」的有意例外；
   稳妥备选：repo 缺省先 balanced/precision，RM-03 实测后转正）；
2. MR recall 组合变体（loose 从句 × 类型闸全开）未一起测（RM-02 验证可加性）；
3. repo 召回缺口疑似 coverage 型（C-14 线归因）——发射门放宽在 repo 侧的预期
   收益存疑，不做未测承诺。

## 2026-12-14 · 第二轮同步：最终数据状态矩阵 + 方案 B 定版

用户三轮质询（「有没有可信的数据支持」→「2 的 P/B 能对比 3 的 R 吗」→「repo 三档
有依据吗」）驱动出三个新结论，全部进 evidence.md §7：

1. **recall 桶分裂**（C-13 存量数据零成本重算）：39 子集同族配对 B 31.35→29.28
   **净负**、R 只 +5.0；69 子集（基本 1-5 桶）分解 R 25.7→**38.7（+13.0）**——
   recall 的地盘在小 MR，中大型上被 balanced 严格占优（R 同级、P 代价 3.6 倍、
   B 一负一平）。「单调阶梯」叙事删除；recall 档推荐区间改 1-5 文件；
2. **跨面板比较纪律**：c14def 族与 C-13/matched 族是两代配置（同 precision
   提示词在两族同 39 实例：意见 167 vs 273、P 43.7 vs 35.2）——同指标只有 B
   近似可比（1.5pp），P/R 绝对值禁止跨表；C-13 delta 族内干净、跨族只许方向；
3. **repo 依据矩阵**：precision 有身份+全仓实跑调参+VUL4J 旧数；balanced/recall
   零直接证据（只有机制同构假设 + 普查语义）；**反面空白：repo 缺口病根从未
   归因**（C-14 not-reached 是 MR 专属）——RM-03 改两步（归因前置 → VUL4J
   三档对照），repo 缺省 recall 记为产品赌注 + 退路。

**方案定版：B（三档全做 + 数据状态标注）**。评估过方案 A（首发 P+R、balanced
复用 P）——否决：假配置值陷阱（后续 balanced 数据全脏）+ 证据排序倒挂（balanced
是三档中唯一协议级实测的，recall 反而中大型方向不利）；若裁档正确顺序为
P+B 首发、R 延后。map.md 纪律区已同步（禁假配置值 / 禁阶梯叙事 / 跨面板纪律）。
