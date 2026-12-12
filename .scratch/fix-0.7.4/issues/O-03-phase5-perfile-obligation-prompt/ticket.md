# O-03 · Phase 5 提示词「报告粒度与逐文件义务」（S-01 移植）

- **Status**: fixed
- **Fixed**: 2026-12-12
- **优先级**：P2（检视召回质量改进；**默认检视行为变更**，进发布需说明）
- **来源**：`exp-stability` 分支提交 `a2aa785`（自包含：`phases.ts` MR/repo 两个 Phase 5
  brief 各追加一段 + `phases.test.ts` 守护测试；无其它依赖——S-02/S-04 实验代码是独立
  提交且默认关闭，不需要一并带）
- **移植方式**：`git cherry-pick a2aa785`。已验证**零冲突**：fix/0.7.4 与 exp-stability
  同源于 `bfe2960`，且 fix/0.7.4 的全部提交（B-01..O-02）均未触碰 `phases.ts` /
  `phases.test.ts`，落点上下文与 a2aa785 的父提交一致；实验验证的 Phase 5 请求字节
  与 cherry-pick 后等价。

## 改动内容

Phase 5（深度检视）brief 追加「报告粒度与逐文件义务」段：同根因跨文件/同文件多位置各报
一条、不折叠、不因另文件已报而省略；输出前每个变更文件单独过一遍（实现文件 ≠ 其头/
接口/配置对应物）；跨文件观察仍鼓励但逐文件落。措辞对齐 OCR `main_task_system.md`
的正向义务句式。

## 证据链（exp-stability 已定版，同仪器三判官 2/3）

| 验证 | 结果 |
|---|---|
| 21+ 同日 A/B 双确认 | ΔB +5.1pp（32.0→37.1）、covered 16.7→21.0 |
| 11-20 桶扩验（21 实例 ×3） | B 29.1→29.0 持平、covered +3.3、成本 +0.9% |
| 1-5 抽验 | covered 8→9 无回退 |
| **全量 108 收口** | **B 30.8→32.0、R 25.8→29.0、成本 −2.9%，三门槛全过** |
| 对 OCR 差距 | R 差距 12.0→7.9pp（收回 1/3） |

报告：`D:\Project\ReviewAgent-pi\.claude\worktrees\exp-stability\.scratch\exp-stability\data\reports\`
（`20261210-s01-nofold-result.md`、`20261210-b1120-result.md`、
`20261211-full108-result.md`、`20261211-full108-vs-ocr.md`）。

## 影响范围与风险

- Phase 5 请求字节变化（MR + repo 两变体）；**findings +22%、covered +12%、P −2.7pp**
  （意见变多的精度稀释）；成本持平（全量口径 −2.9%）；
- **属默认检视行为变更**：超出本分支「不改检视行为」口径，按 map 规则经用户 2026-12-12
  明确决定登记（见 discussion.md）；是否随 0.7.4 还是顺延 0.7.5 由线主拍板；
- 进发布需在发布说明注明检视输出量与精度口径变化。

## 验收标准

1. `git cherry-pick a2aa785` 零冲突；
2. `pnpm test` / `pnpm typecheck` / `pnpm build:dist` 通过；
3. **replay trace 重录**：提示词变化会使 `test:replay` miss（本 map 回归门禁已记录的
   历史教训），重录后 6/6；
4. 状态改 DONE 时在清单贴上述证据 + commit。

## 实现（2026-12-12）

- 按 `a2aa785` 的 `phases.ts` / `phases.test.ts` 补丁落地（等价 cherry-pick，零冲突）；
  MR / repo 两个 Phase 5 brief 各追加「报告粒度与逐文件义务」段，审计/其它阶段字节不变；
- `phases.test.ts` 新增守护测试，断言两个变体都包含逐文件义务句式；
- 全量：144 files / 1666 passed / 1 skipped；typecheck / build:dist 通过；
- replay：Phase 5 指令变化使 6 个场景全部失配；
  - 5 个 canned corpus 场景（core-no-finding / core-single-finding /
    reporting-single-finding / rule-skill-single-finding / shard-two-file）用 corpus 重录，
    场景期望不变；
  - `large-mr` 用真实网关重录（30 interactions，findings 52 → 78，`once` 自检通过）；
  - `pnpm test:replay` 6/6；
- 发布说明需注明：默认检视行为变更（findings 增加、精度稀释），平台侧意见量上升。

