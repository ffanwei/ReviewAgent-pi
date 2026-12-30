# 0158. 恢复测试文件缺省跳过

**状态**：已接受（2026-12-30，用户决策：`limits.testFiles.skip` 缺省恢复为 `true`）
**关联**：[ADR-0092](0092-loosen-default-review-scope.md)（本 ADR 只回退其中测试文件缺省一条；Markdown 不再默认排除保持不变）、[ADR-0070](0070-single-file-truncation-and-tighter-diff-limits.md)

## Context

ADR-0092 将 `limits.testFiles.skip` 缺省从 `true` 改为 `false`，让测试文件与生产代码同等进入检视。2026-12-29/30 的 AACR v2.1 全量实测表明：在开启测试文件检视后，测试文件 findings 占全量 findings 的 17.8%，但命中率仅 4.4%（离线按产品 `isTestFilePath` 规则剔除测试文件 findings 后，已完成 115 条 Precision 从 29.8% 升到 35.9%，Balanced 从 31.2 升到 34.2），同时额外增加约 113 个测试文件 / 448 个 hunks，tokens 约 +19%、tools 约 +15%。测试噪声会消耗上下文与工具预算，并拉低交付意见的有效性。

## Decision

1. **`limits.testFiles.skip` 缺省恢复为 `true`**：检视输入阶段按文件块整块剔除测试文件（`mrFilter` 留痕 `test`；收尾仍按 ADR-0068 补报空 `mrReviewResult`）。
2. **机制不变**：测试文件识别规则（`shared/test-file.ts`）与过滤优先级、include/exclude 正则、审计与补报语义均不改。
3. **默认值同步**：`DEFAULT_LIMITS`、`filterDiffForReview` 函数缺省、`config init` 模板、`PiAgent.example.jsonc`、CONTEXT 与使用/运行手册同步；显式配置 `testFiles.skip: false` 仍可恢复包含测试文件。
4. **离线回放 lane** 继续显式钉住录制期值 `skip: true`（原本即如此）。

## Consequences

- **好**：减少测试文件噪声与无效 token/tool 消耗，提升默认检视意见的 Precision 与成本效率；与测试文件跳过的一贯默认一致。
- **代价**：仅改测试文件的 MR 在缺省配置下会走「无可检视文件」跳过路径（按 ADR-0078 仍上报空意见）；需要检视测试文件时显式设 `testFiles.skip: false` 或用 `--include` 白名单。
- **兼容性**：配置键不变，只改缺省；显式配置旧值的行为不变。

## 2026-12-30 修订：`testdata` 目录纳入测试文件识别

- **背景**：AACR target12 的 typescript-go 任务中，`testdata/baselines/...` 未被跳过，仍进入检视并产出 findings、消耗工具与上下文。
- **决策**：`shared/test-file.ts` 的测试目录段新增 `testdata`（整段匹配、大小写不敏感，`mytestdata` 等不命中）；Phase 5 测试文件提示与 fileCoverage 提示同步删除“`testdata` 仍属本遍范围”的旧说明；`test-fixtures` 仍不纳入测试目录。
- **影响**：仅 `limits.testFiles.skip=true` 时生效；`skip=false` 与 `--include` 白名单行为不变。
