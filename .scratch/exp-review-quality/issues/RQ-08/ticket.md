# RQ-08（H8）规则 Skill / skill-only 路径与模型变量补测

- 来源：CRB 根因分析 §9 H8
- 假设：三臂都未加载规则 Skill（通用六阶段检视），且模型为 tencent/deepseek-v4.1-flash；当前 CRB 数字不能代表 skill-only / 规则 Skill 形态，也未验证更强模型或两段式收益。
- 证据：三臂日志“未装载任何规则包”；audit ruleSkill 为空；AACR 三臂同样无规则包；skill-only 模式在合并中固定 precision 档；榜单不披露榜单工具模型。
- 验证：补测 general-code-review / skill-only 路径（CRB + AACR 小样本），记录模型/配置/成本；评估更强模型或“候选生成+选择器”两段式是否值得。
- 验收：补测报告与路线建议。
