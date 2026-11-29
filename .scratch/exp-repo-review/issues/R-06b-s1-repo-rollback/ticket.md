# R-06b-s1 · VUL4J 仓级回滚全仓召回（6 例）

- Status: DOING
- Branch: `exp-repo-review`
- Created: 2026-11-29
- 父任务：[R-06b](R-06b-recall/ticket.md)（全仓召回评测）

## 问题

VUL4J 此前只做过 MR/diff 级评测（10 例、30 例），回答不了「全仓检视能否在一个大仓里
发现已知漏洞」。本任务把 VUL4J 改成**仓级回滚**：修复后快照 → 撤销修复得到漏洞态 →
跑 `repo-review` 全仓扫描 → 按真值行判定。

## 扫描范围（用户决策）

30 例全仓不可行：快照合计 **71,408 文件**，按 R-06 实测 ≈9s/文件，约 **178 小时**。
四个候选（6 小仓全仓 / 30 例目录级 / 30 例改动文件级 / 30 例全仓）中，用户选择
**6 个最小仓全仓**：

| 案例 | 文件数 | 真值位 |
|---|---|---|
| VUL4J-57 | 22 | 2 |
| VUL4J-25 | 24 | 3 |
| VUL4J-52 | 37 | 2 |
| VUL4J-79 | 95 | 4 |
| VUL4J-42 | 158 | 31 |
| VUL4J-38 | 167 | 3 |
| 合计 | **503** | **45** |

预计 ~60–90 分钟、$2 以内。

## 实现

`scripts/eval/vul4j-repo-rollback.mjs`：

1. 复制快照到 `<out>/<case>/repo`，`git init` + `add -A` + commit（trackedOnly 需要）；
2. 用 `.cache/datasets/vul4j-diffs/<case>.diff` 回滚：先 `git apply --check` 探方向，
   能正向应用就正向（patch 是 fix→vuln），否则反向（patch 是 vuln→fix）；
   应用前剥掉二进制文件块（`GIT binary patch`），否则 git apply 整体失败；
3. **真值行号不做映射**：VUL4J truth 是漏洞态（MR 新侧）坐标，回滚后的树与它同构；
   每个真值位做一次「回滚确实改到了这一行」的抽查（`changedAtTruth`）；
4. 跑 `repo-review --max-rounds 1`，读 `repo-review-result.json`；
5. 判定：文件 + 行号 ±5；报 recall、案例召回、回滚文件精准度、真值文件未覆盖数。

## 途中发现的产品缺陷（已修）

`src/repo-spike/enumerate.ts` 把任意路径段名为 `build` / `dist` / `out` / `target` 的目录
一律剪掉；VUL4J-57 的真值文件恰好位于 Java 包 `...steps.build/`，导致整仓扫描
`selected=1`（只扫了 pom.xml），真值文件 never reached。

修复：目录排除拆成 `HARD_EXCLUDED_DIRS`（VCS / 依赖缓存，任何位置都排除）与
`BUILD_OUTPUT_DIRS`（构建产物）；**`src/**` 下只应用硬排除**，`src/**/build` 作为包名保留。
`walkFiles` 与 `isExcludedPath` 同口径。新增单测 1 条（11/11 通过）。

## 验收

- 6 例全部回滚成功、truth 行全部被回滚改到（`changedAtTruth` = truth 数）；
- 全仓扫描覆盖真值文件（`truthFilesNotReached` = 0）；
- 产出 `metrics.json` + `report.md`（逐例 recall / precision / usage / coverage）；
- 与 30 例 MR 级口径并列报告，明确「仓级全仓召回 ≠ diff 级召回」。
