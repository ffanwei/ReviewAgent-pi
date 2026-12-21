# RQ-02（H2）收紧“存疑也报/放开类型”提示（balanced/recall 负收益）

- 来源：CRB 根因分析 §9 H2
- 假设：balanced 的“不确定就报/不要把设计意图当作不报的理由”，以及 recall 放开测试/文档/命名/格式类型闸，在 CRB 上是负收益。
- 证据：balanced→recall 候选 +97 / TP +5 / FP +91，新增 FP 中 style_nit +72、speculative +9；balanced 相比 precision 新增 speculative FP +22，TP 仅 +11；recall 臂 style 金标召回仅 2/10。
- 验证：在 prompt/配置层做单变量对照（去掉鼓励存疑句；恢复/收紧类型禁令），CRB + AACR 各跑对照；观察 P/R/F2 与输出结构。
- 验收：对照报告，决定三档 prompt 文案是否调整。
