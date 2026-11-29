# R-06b-s1 · VUL4J 仓级回滚全仓召回（6 例）

- Status: DONE（2026-11-29）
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

## 评测脚本的两个工程细节

- **Windows 长路径**：VUL4J-38 的工作目录深 + 文件名长，`git add` 报
  `Filename too long`；所有 git 调用加 `-c core.longpaths=true`。首轮 38 因此失败，
  收尾后单独补跑并用 `--aggregate-only` 合并，不重跑其他案例。
- **`--aggregate-only`**：从 `<out>/<case>/metrics.json` 重算汇总，补跑单例后
  无需重跑整批。

## 验收（2026-11-29 完成）

- 6/6 例回滚成功，truth 行全部被回滚改到（`changedAtTruth` = truth 数）；
- 真值文件未覆盖 **1**（VUL4J-79 的 `ZipUtil.java`：组内 hunk 账本 `output-truncated`；
  文件级 state 误记 `no-issue`，本轮已把评测口径改为以 hunk 账本为准）；其余 5 例全覆盖；
- **位置召回 13.3%（6/45）、案例召回 66.7%（4/6）、回滚文件精准度 30.0%（6/20）**；
- findings 294 条（MR 级 30 例才 62 条），绝大多数落在真值行之外；
- 引擎时间 188.6 分钟，token 输入 1.67M / 输出 1.84M / 缓存 25.4M，估算成本约 $0.8；
- 归档 `bench/experiments/2026-11-29-vul4j-repo-rollback/`（README + metrics + 日志）。

口径提醒：6 例是**最小仓锚点**，不代表 30 例全仓；`--max-rounds 1` 是成本控制值
（产品缺省 3），更深轮次可能提高召回；单 rep，VUL4J-57 冒烟 1/2、正式 0/2 属采样波动。
