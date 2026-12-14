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
