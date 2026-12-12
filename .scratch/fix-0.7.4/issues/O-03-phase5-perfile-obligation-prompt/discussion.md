# O-03 讨论归档

## 2026-12-12 · 登记决策：S-01 从 exp-stability 交接至 fix/0.7.4

**背景**：exp-stability 分支（检视结果稳定性实验线）定版了唯一正产出 S-01——Phase 5
「报告粒度与逐文件义务」提示词（提交 `a2aa785`），证据链四层闭合（21+ 同日 A/B →
11-20 扩验 → 1-5 抽验 → 全量 108 三门槛全过），对 OCR 的 R 差距收回 1/3。

**用户决策（2026-12-12）**：将 S-01 登记到本分支优化清单，由本线负责人执行移植
（cherry-pick），替代原计划「exp-stability 直接合 dev/main」。

**移植可行性分析（当日完成）**：

1. fix/0.7.4 与 exp-stability 同源于 `bfe2960`；本分支 B-01..O-02 全部提交未触碰
   `phases.ts` / `phases.test.ts` → **cherry-pick 零冲突**，落点上下文与验证实验一致；
2. `a2aa785` 自包含（仅 phases.ts + phases.test.ts），不依赖 exp-stability 的其它
   提交（S-02/S-04 实验代码独立且默认关闭）→ 移植后行为 = 纯 S-01，无实验代码。

**口径说明（按本 map 规则记录）**：本分支目标声明「不做实验性提示词、召回优化」，且
「需要改变默认检视行为的修复，先在 discussion.md 记结论，再决定是否进入 0.7.4」。
S-01 改默认检视行为（findings +22%、P −2.7pp），本次登记即上述规则要求的结论记录——
**是否随 0.7.4 发布、还是顺延 0.7.5，留待线主拍板**；若进 0.7.4，发布说明需注明
检视输出量与精度口径变化，replay trace 需重录。

## 2026-12-12 · 落地：进入 0.7.4

- 用户决定 O-03 进入 0.7.4。
- 移植：按 `a2aa785` 的 `phases.ts` / `phases.test.ts` 补丁落地（等价 cherry-pick，
  零冲突），本分支提交信息写 O-03，正文注明来源 `a2aa785`。
- 验证：`pnpm --filter @baize/review-pi test` 144 files / 1666 passed / 1 skipped；
  `pnpm typecheck` / `pnpm build:dist` 通过。
- replay：Phase 5 指令变化使 6 个场景全部失配；5 个 canned corpus 场景用 corpus
  重录（场景期望不变），`large-mr` 用真实网关重录（30 interactions，findings
  52 → 78，`once` 自检通过）；`pnpm test:replay` 6/6。
- 发布说明：默认检视行为变更（findings 增加、精度稀释），平台侧意见量上升。
