# 0147. repo 检视缺省跳过仓库根级隐藏路径

**状态**：已接受（2026-12-09，用户决策）
**关联**：[ADR-0078](0078-review-scope-include-exclude-regex.md)（include / exclude 正则先白名单后黑名单、exclude 优先）、[ADR-0117](0117-full-repo-mcp-reporting.md)（全仓检视）、[ADR-0146](0146-lite-shard-files-and-tool-budget.md)（同日相邻决策）
**范围**：只改 `limits.repoScan.excludeRegex` 的缺省值与模板注释。MR 的 `limits.mrFilter` 不变；仓库枚举、分组、工具预算与上报均不改。

## Context

全仓检视默认 `repoScan.excludeRegex: []`，因此根目录下受支持扩展名的隐藏路径也会进入检视面，例如：

- `.github/workflows/*.yml`
- `.vscode/settings.json`
- `.devcontainer/devcontainer.json`
- 根目录 `.eslintrc.json` 等

这些条目多数是仓库基础设施配置，不是本次要检视的业务源码；在 108 条以外的大仓试跑里反复成为噪声。用户要求缺省跳过仓库根目录的隐藏目录和文件。

## Decision

1. **`limits.repoScan.excludeRegex` 缺省 `[]` → `["^\\."]`**。
2. 语义沿用现有正则口径：匹配**仓库相对 POSIX 路径**，`^\.` = 路径以 `.` 开头。效果：
   - 跳过根级隐藏文件（`.eslintrc.json` 等）；
   - 跳过根级隐藏目录下的全部文件（`.github/**`、`.vscode/**`、`.devcontainer/**` 等）；
   - **不跳过嵌套隐藏路径**：`src/.generated.ts`、`packages/app/.eslintrc.json` 仍会检视。
3. `repoScan.includeRegex`、exclude 优先、CLI `--exclude` 整体替换配置维度、非法正则装载期 fail fast 等既有语义不变。
4. `config init` 模板与 `PiAgent.example.jsonc` 同步；`config show` 与 digest 随新缺省变化。

## Options（为什么不是别的）

- **跳过任意层级隐藏路径 `(^|/)\.`**：范围过大，会连 `src/.well-known`、包内隐藏配置一起剔除；当前只要求根目录，否。
- **硬编码在枚举器里**：用户无法恢复或扩展，且与现有可配置范围语义分叉；否。
- **继续缺省 `[]`、让用户自己配**：本次用户明确要求默认跳过；否。
- **用 glob**：repo 枚举只有正则范围键，没有 glob 面；否。

## Consequences

- **正**：默认检视面更接近业务源码，减少 `.github` / `.vscode` 等基础配置噪声；行为可配置、可回退。
- **负 / 需显式认识**：
  - 默认不再检视根级隐藏目录里的配置；需要时在配置里把 `excludeRegex` 设为 `[]`，或显式覆盖。
  - **`includeRegex` 不能把默认排除项救回来**：exclude 优先，`--include '^\.github/'` 仍会被 `^\.` 剔除；要检视必须清空/改写 exclude。
  - CLI `--exclude` 出现即整体替换配置维度；只传其它模式时，缺省 `^\.` 会一起消失。想保留默认排除又追加模式，需要把 `^\.` 一并写上。
  - 配置 digest 变化，历史全仓运行不可直接逐字节复比。
  - `trackedOnly=true` 下未跟踪/被 `.gitignore` 忽略的隐藏路径本来就不枚举，本决策只影响已跟踪的根级隐藏路径。
- **中性**：MR 检视、仓库分组、工具预算、MCP 上报均不变；`.git`、`.aireview` 等硬排除目录不受影响。

## 验收

1. 缺省配置的 `repoScan.excludeRegex` 为 `["^\\."]`，`config show` 可见。
2. 根级 `.github/**`、`.eslintrc.json` 被标记 `excluded-path` 且不进入 findings / 上报。
3. `src/.generated.ts` 等嵌套隐藏路径仍进入检视面。
4. 显式 `excludeRegex: []` 可恢复旧行为；CLI `--exclude` 覆盖语义不变。
5. typecheck / 全包测试 / replay 六场景通过。
