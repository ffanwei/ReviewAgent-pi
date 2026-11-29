# VUL4J 仓级回滚：全仓召回锚点（6 例）

> 运行日期：2026-11-29 · 分支 `exp-repo-review`
> 脚本：`scripts/eval/vul4j-repo-rollback.mjs`
> 原始产物：`repo-diff-skill-result/vul4j-repo-rollback/20261129-6cases/`（gitignored）

## 目的

VUL4J 此前的评测都是 MR/diff 级（30 例：位置召回 42.6%、案例召回 96.7%），回答不了
「全仓检视能否在上百个文件里主动发现一个已知漏洞」。本实验把修复后快照**回滚成漏洞态**，
跑 `repo-review` 全仓扫描，按真值行判定。

## 范围

30 例全仓不可行：快照合计 71,408 文件，按 R-06 实测 ≈9s/文件约 **178 小时**。
取 6 个最小仓（503 文件、45 个真值位）作锚点：

| 案例 | 文件数 | 真值位 | 语言/仓库 |
|---|---|---|---|
| VUL4J-57 | 22 | 2 | pipeline-build-step-plugin |
| VUL4J-25 | 24 | 3 | sling-xss |
| VUL4J-52 | 37 | 2 | groovy sandbox |
| VUL4J-79 | 95 | 4 | zt-zip |
| VUL4J-42 | 158 | 31 | plexus-utils |
| VUL4J-38 | 167 | 3 | java-cas-client |

## 方法

1. 复制修复后快照 → `git init` + 全量提交；
2. `git apply` 回滚：先 `--check` 探方向（`vul4j-diffs` 的方向因案例而异），能正向就
   正向，否则反向；先剥掉二进制块（VUL4J-79 的 zip 测试资源）；
3. **truth 行号不做映射**：VUL4J truth 是漏洞态（MR 新侧）坐标；每个真值位做
   「回滚确实改到这一行」的抽查，6 例均 **100% 改到**；
4. `repo-review --max-rounds 1`（成本控制；产品缺省是 3），读 `repo-review-result.json`；
5. 命中 = 文件 + 行号 ±5。

## 结果

| 案例 | 真值位 | 命中 | findings | 回滚文件 findings | 命中 findings | 回滚文件精准度 | 耗时 |
|---|---|---|---|---|---|---|---|
| VUL4J-25 | 3 | 1 | 27 | 3 | 1 | 33.3% | 14.2 min |
| VUL4J-38 | 3 | 1 | 114 | 3 | 1 | 33.3% | 71.4 min |
| VUL4J-42 | 31 | 3 | 99 | 7 | 3 | 42.9% | 51.3 min |
| VUL4J-52 | 2 | 1 | 13 | 3 | 1 | 33.3% | 16.7 min |
| VUL4J-57 | 2 | 0 | 10 | 4 | 0 | 0% | 5.4 min |
| VUL4J-79 | 4 | 0 | 31 | 0 | 0 | 0% | 29.6 min |
| **合计** | **45** | **6** | **294** | **20** | **6** | **30.0%** | **188.6 min** |

- **位置召回 13.3%（6/45）**
- **案例召回 66.7%（4/6 至少命中一处）**
- **回滚文件精准度 30.0%（6/20）**
- 真值文件未覆盖 **1**（VUL4J-79 的 `ZipUtil.java`，原因 `output-truncated`）
- token：输入 1.67M / 输出 1.84M / 缓存命中 25.4M；估算成本 **约 $0.8**

## 未召回的 39 个真值位是什么

逐条对照回滚后的代码与同文件 findings：

| 类别 | 数量 | 说明 |
|---|---|---|
| **截断未检视** | 4 | VUL4J-79 的 `ZipUtil.java`（3,310 行）组内 hunk 账本为 `not-reached / output-truncated`；文件级 state 却记成 `no-issue`（已在本轮修正评测口径：以 hunk 账本为准） |
| **非缺陷行** | 14 | 11 条 javadoc/注释 + 3 条 import——VUL4J truth 是「修复 commit 改到的所有行」，包含注释与 import，不都是漏洞语义 |
| **已检视但未命中** | 21 | 模型在该文件给出了 findings，但没有一条落在真值行 ±5 内 |

21 条已检视未命中里：**2 条有 findings 落在 10 行以内、14 条在 30 行以内**（函数级感知到了，
只是没落到具体行），其余在文件其他位置。典型：

- **VUL4J-57**（缺 `Item.BUILD` 权限校验）：同文件 4 条 findings 分别讲强转、反射、stop()，
  没有一条指向被删掉的权限检查；最近的 finding 距真值 18 行——**真漏，且是安全问题**；
- **VUL4J-38**（URL 参数未编码）：模型在同文件 112 行报了 ticket 未编码，真值 147 行的
  `buffer.append(value)` 未命中——**同类问题、不同参数**，属位置口径的边界；
- **VUL4J-42**（命令注入）：BourneShell 的引号触发字符集、`unifyQuotes` 都被报出，
  但 truth 的 31 个位置横跨 3 个文件的注释、import、重构行，只有 3 个命中；
- **VUL4J-79**（路径穿越）：`ZipUtil.java` 上**零 findings**，且该文件因输出截断实际未被完整检视。

**没有一条是被我们的过滤规则跳过的**：没有测试文件真值、severity 下限是 P3、confidence 是
0.3；覆盖账本显示除 79 外 5 例的真值文件都完成了检视。所以 13.3% 主要是「模型在整仓里
没有选中这些行」，外加 1 例截断，而不是「被当作建议级过滤掉了」。

> 注：VUL4J 的 truth 行包含注释/import 会让分母天然偏大；若只按「修复的语义行」统计，
> 召回会高于 13.3%。本实验保留原始 truth，保持与 30 例 MR 级口径一致。

## 与 MR 级对照

| 口径 | 位置召回 | 案例召回 | 精准度 | findings |
|---|---|---|---|---|
| VUL4J 30 例 MR/diff 级 | 42.6%（52/122） | 96.7% | 94.6% | 62 |
| 6 例仓级全仓 | **13.3%（6/45）** | 66.7% | 30.0%（回滚文件） | 294 |

**结论：MR 级召回不能外推成全仓召回。** 在 diff 上「指出这处改动有问题」相对容易；
在整仓里主动定位一个已知漏洞，召回掉到约三分之一，而输出量涨了近 5 倍
（294 vs 62），绝大多数意见落在真值行之外。

原因（按可干预性排序）：

1. **发现 ≠ 验证**：MR 级给定改动位置，模型只需判断；仓级要先在所有文件里选中它。
   VUL4J 的修复点常常是「少了一个 null 检查」「少了一次编码」这类**上下文相关的缺失**，
   在没有 diff 提示时不如显式缺陷（注入、硬编码密钥）显眼；
2. **预算被摊薄**：`--max-rounds 1`、5 文件/组、每组工具调用上限，模型对每个文件的
   投入远低于 MR 级；
3. **长尾文件**：VUL4J-79 的 31 条 findings 全部落在 `ZipUtil.java` 之外；VUL4J-57
   命中 0/2（同日冒烟 1/2），单 rep 波动明显。

## 途中修复的产品缺陷

`src/repo-spike/enumerate.ts` 把任意路径段名为 `build`/`dist`/`out`/`target` 的目录一律剪掉。
VUL4J-57 的真值文件在 Java 包 `.../steps/build/`，导致整仓只扫了 `pom.xml`
（`selected=1`），真值文件 never reached。修复为：`src/**` 下只应用硬排除
（VCS/依赖缓存），构建产物目录名只在 `src/` 之外生效；`walkFiles` 与 `isExcludedPath`
同口径，补单测。修复后 VUL4J-57 从「只扫 1 个文件」变成 22 文件全覆盖。

## 工程细节

- **回滚方向不一致**：`vul4j-diffs` 有的正向应用（38 反向得到漏洞态），有的反向应用
  （57 正向得到漏洞态）；脚本用 `git apply --check` 探测，不写死方向；
- **Windows 长路径**：38 的工作目录深 + 文件名长，`git add` 报 `Filename too long`；
  所有 git 调用加 `-c core.longpaths=true`；
- **兜底**：进程被杀时用 `job.json` + 已完成组的 `reviews_all.json` 汇总（partial），
  已花的调用不白费；
- **覆盖口径**：`repo-review-result.json` 的文件级 state 会把「输出截断」的文件记成
  `no-issue`；评测改为读组内 hunk 账本（任一 hunk `not-reached` 即视为未覆盖），
  VUL4J-79 由此被正确标为未覆盖。

## 复现

```bash
# 快照与 diff 见 data/vul4j/target-cases.json 与 .cache/datasets/
node scripts/eval/vul4j-repo-rollback.mjs \
  --cases VUL4J-57,VUL4J-25,VUL4J-52,VUL4J-79,VUL4J-42,VUL4J-38 \
  --config C:/Users/Li/.PiAgent/PiAgent2.jsonc \
  --out repo-diff-skill-result/vul4j-repo-rollback/20261129-6cases
# 补跑单例后重算汇总（零模型）：
node scripts/eval/vul4j-repo-rollback.mjs --aggregate-only \
  --cases VUL4J-57,VUL4J-25,VUL4J-52,VUL4J-79,VUL4J-42,VUL4J-38 \
  --out repo-diff-skill-result/vul4j-repo-rollback/20261129-6cases
```

## 文件索引

| 路径 | 内容 |
|---|---|
| `metrics.json` | 6 例汇总 + 逐例 truth/hit/coverage/findingRows |
| `20261129-6cases.log` | 首轮 6 例日志（38 因长路径失败） |
| `20261129-6cases-38.log` | 38 补跑日志 |
