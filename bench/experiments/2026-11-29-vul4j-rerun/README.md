# VUL4J 10 例重跑（2026-11-29）

> 目的：用当前 `exp-repo-review`（HEAD `9010b90`，v0.7.0）重跑 2026-11-09 的 VUL4J 10 例，
> 回答「今天的数字是多少、与 11-09 相比有没有退化」。随后补齐 `target-cases.json`
> 里已抽样的剩余 20 例，得到 **30 例 / 122 个真值位** 的合并口径（见「30 例扩展」）。
> 归档：`bench/experiments/2026-11-29-vul4j-rerun/`；原始产物在
> `repo-diff-skill-result/vul4j-eval/{20261129-rerun,20261129-vul4j30-new20,20261129-vul4j30-metrics}/`（gitignored）。

## 运行条件

| 项 | 值 |
|---|---|
| 案例集 | `data/vul4j/materialized-cases-10.json`（10 例，19 个真值位） |
| 模式 | MR diff（物化 diff = 修复提交的**逆补丁**，在修复后快照上重放） |
| 模型 | `deepseek-v4.1-flash`（`~/.PiAgent/PiAgent2.jsonc`） |
| 规则 Skill | 无 |
| 命中口径 | 文件 + 行号 ±5 |
| severity | ALL（`--severity-sweep`） |
| confidence | 缺省 `≥ 0.3`（`--confidence-sweep` 另出 5 档） |
| 执行 | 串行，10 例；引擎时间合计 17.3 min（墙钟约 20 min） |

与 11-09 的口径差异（必须知道）：

1. **ADR-0092（2026-11-16）把 `limits.testFiles.skip` 缺省从 `true` 改为 `false`**，
   并把 `**/*.md` 移出 `excludeGlobs`。11-09 测试文件整块跳过（0 条 test finding），
   本次测试文件进入检视（6 条）。本报告的主对照按「非测试 findings」口径；
2. `findingScope` 缺省开启（ADR-0064，hunk ±10 行）；
3. `genericReview` 抑制只作用于呈现层（tips / MCP），`reviews_all.json` 恒全量——
   本评测读 `reviews_all.json`，不受抑制影响；
4. `limits.confidence.min` 缺省已是 0.3（11-09 时为 0.5，报告建议下调，已采纳）。

## 总体数字

| 指标 | 11-09 | 今天（2026-11-29） | Δ |
|---|---|---|---|
| 位置召回 micro | 63.2%（12/19） | **63.2%（12/19）** | 0 |
| 位置召回 macro | 75.8% | 69.2% | −6.6pt |
| 案例召回 | 100%（10/10） | **90%（9/10）** | −10pt |
| 位置精准度（非测试） | 51.5%（17/33） | **78.6%（11/14）** | +27.1pt |
| findings 总数 | 33（非测试 33） | 20（非测试 14） | −13 |
| 未判定（非测试） | 16 | **3** | −13 |
| 测试文件 findings | 0（输入侧剔除） | 6 | 口径变更，见上 |

一句话：**召回持平、案例召回少 1 例、精准度大幅提升、findings 总量减半。**

## 逐例对照

| 案例 | CWE | 真值位 | 11-09 命中 | 今天命中 | 11-09 findings | 今天 findings | 备注 |
|---|---|---|---|---|---|---|---|
| VUL4J-1 | 20 | 1 | 1 | 1 | 2 | 1 | |
| VUL4J-12 | 835 | 1 | 1 | 1 | 3 | 3 | |
| VUL4J-22 | 284 | 3 | 3 | 3 | 3 | 1 | 一条意见覆盖 3 个真值位 |
| VUL4J-35 | 352 | 2 | 1 | 1 | 2 | 1 | |
| VUL4J-38 | 74 | 3 | 1 | **2** | 4 | 2 | +1：命中 147 / 73 行，113 行（`service` 参数）仍未中 |
| VUL4J-41 | 22 | 1 | 1 | 1 | 4 | 2 | |
| VUL4J-52 | 269 | 2 | 1 | 1 | 3 | 2 | |
| VUL4J-61 | 611 | 1 | 1 | 1 | 3 | 3 | |
| VUL4J-73 | 522 | 1 | 1 | **0** | 3 | **0** | **唯一案例级丢失**：candidate 0 / not-reached 2（no-signal=2） |
| VUL4J-79 | 22 | 4 | 1 | 1 | 6 | 5 | |

## 阈值扫描（今天）

| 过滤 | 位置召回 | 位置精准度（非测试） | findings（非测试） | 案例召回 |
|---|---|---|---|---|
| ALL / conf ≥ 0.3 | 63.2% | 78.6% | 20（14） | 90% |
| P0–P2 | 63.2% | 84.6% | 13（13） | 90% |
| P0–P1 | 10.5% | 100% | 2（2） | 20% |
| conf ≥ 0.5 | 47.4% | 75.0% | 17（12） | 80% |
| conf ≥ 0.7 | 10.5% | 100% | 2（2） | 20% |

- 7 条 P3 findings **全部未命中**真值位 → 与 11-09「severity 维持 P3」结论一致；
  呈现层抑制「P3 + 可维护/可读性/可测试性」不损位置召回；
- 缺省 confidence 0.3 与 0.0 结果完全一致；到 0.5 会丢 3 个位置（VUL4J-38/52/61 的命中），
  说明当前缺省 0.3 是必要下限。

## 30 例扩展（补齐剩余 20 例）

`data/vul4j/target-cases.json` 里本来就抽样了 30 例，只是此前只物化了 10 例。
本轮按 manifest 的固定 SHA 补齐剩余 20 例快照（codeload 下载 + 原子解压），
diff 文件由案例内联的 `diff` 字段写出；然后**只对新增 20 例做真实检视**，
再用 `--runs-dir` 合并已有 10 例做零模型重算。

> 数据踩坑：快照目录名必须与 `target-cases.json` 的 `repoPath` basename 完全一致，
> 后缀长度有 8 / 10 / 12 三种；首次按 8 位统一截断，在 VUL4J-16 处中止，改名后重跑。

### 总体对照

| 指标 | 10 例主跑 | 新增 20 例 | 30 例合并 |
|---|---|---|---|
| 真值位 | 19 | 103 | **122** |
| 位置召回 micro | 63.2% | 38.8% | **42.6%（52/122）** |
| 位置召回 macro | 69.2% | 54.1% | **59.2%** |
| 案例召回 | 90% | 100% | **96.7%（29/30）** |
| findings（非测试） | 20（14） | 42（42） | **62（56）** |
| 位置精准度（非测试） | 78.6% | 100% | **94.6%** |
| 未判定（非测试） | 3 | 0 | 3 |
| 引擎时间 | 17.3 min | 32.8 min | 50.1 min |
| 成本 | $0.069 | $0.131 | **$0.200** |

### 新增 20 例逐例

| 案例 | 真值位 | 命中 | findings | severity |
|---|---|---|---|---|
| VUL4J-15 | 4 | 2 | 3 | P1×1 / P2×2 |
| VUL4J-16 | 5 | 1 | 1 | P0×1 |
| VUL4J-21 | 6 | 4 | 2 | P0×1 / P2×1 |
| VUL4J-25 | 3 | 1 | 4 | P1×3 / P2×1 |
| VUL4J-29 | 7 | 2 | 2 | P0×1 / P1×1 |
| VUL4J-30 | 1 | 1 | 1 | P2×1 |
| VUL4J-33 | 3 | 2 | 2 | P0×1 / P2×1 |
| VUL4J-39 | 3 | 1 | 1 | P1×1 |
| VUL4J-40 | 1 | 1 | 2 | P1×1 / P2×1 |
| VUL4J-42 | **31** | 5 | 5 | P0×1 / P1×3 / P2×1 |
| VUL4J-44 | 2 | 2 | 2 | P1×1 / P2×1 |
| VUL4J-53 | 1 | 1 | 1 | P0×1 |
| VUL4J-56 | 4 | 2 | 3 | P0×1 / P1×1 / P2×1 |
| VUL4J-57 | 2 | 1 | 1 | P0×1 |
| VUL4J-58 | 9 | 4 | 2 | P0×1 / P2×1 |
| VUL4J-67 | 2 | 1 | 1 | P0×1 |
| VUL4J-72 | 3 | 1 | 2 | P1×1 / P2×1 |
| VUL4J-74 | 3 | 1 | 1 | P1×1 |
| VUL4J-75 | 6 | 3 | 2 | P0×1 / P1×1 |
| VUL4J-78 | 7 | 4 | 4 | P1×1 / P2×2 / P3×1 |

### 30 例阈值扫描

| 过滤 | 位置召回 | 位置精准度（非测试） | findings（非测试） | 案例召回 |
|---|---|---|---|---|
| ALL / conf ≥ 0.3 | 42.6% | 94.6% | 62（56） | 96.7% |
| P0–P2 | 41.8% | 96.3% | 54（54） | 96.7% |
| P0–P1 | 26.2% | 100% | 29（29） | 70.0% |
| conf ≥ 0.5 | 40.2% | 94.4% | 59（54） | 93.3% |
| conf ≥ 0.7 | 23.8% | 100% | 29（29） | 66.7% |

### 观察

1. **新增 20 例明显更难**：micro 召回 38.8%，把 10 例的 63.2% 拉到 42.6%。主要来自
   多真值位案例——VUL4J-42（5/31）、VUL4J-16（1/5）、VUL4J-29（2/7）、VUL4J-58（4/9）。
   说明原 10 例样本偏容易，**122 个真值位的口径更可信**（±1 个位置 ≈ ±0.8pt）。
2. **案例级检出稳定**：新增 20 例案例召回 100%（每例至少命中一处），30 例合并 96.7%，
   唯一未命中仍是 VUL4J-73（三次复跑 2/3 命中，采样波动）。
3. **位置精准度 94.6%**，但要注意这被「大补丁 = 多真值位」抬高：VUL4J-42 一个案例
   就有 31 个真值位，落在任一 ±5 行内都算命中；语义正确性未复核。
4. **P0/P1 贡献了大部分命中**：P0–P1 只保留 29 条 findings，却覆盖 32/122 个真值位；
   P3 只有 8 条 findings、仅多覆盖 1 个位置——再次支持「P3 对位置召回几乎无贡献」。
5. 合并口径用的是 VUL4J-73 单 rep 的 0 命中；若按三次复跑多数（2/3），案例召回为
   100%、位置召回 53/122 = 43.4%。

## 成本

| 项 | 值 |
|---|---|
| 引擎时间 | 17.3 min（10 例；最快 41.9s / 最慢 164.6s） |
| 模型调用 | 138 次（均值 13.8 次/例） |
| 输入 token | 136,277 未命中 + 1,961,600 缓存命中（缓存命中率 93.5%） |
| 输出 token | 158,184 |
| 费用 | $0.0688（约 $0.0069/例） |

## 结论

1. **召回没退化**：位置召回与 11-09 完全一致（12/19），但命中构成变了——
   VUL4J-38 多中 1 个位置，VUL4J-73 丢 1 个位置。
2. **精准度显著提升**：非测试 findings 33→14，位置精准度 51.5%→78.6%，未判定 16→3。
   11-09 人工判定过的「未判定」里有多条真实缺陷（VUL4J-79 的 F002/F003 等），
   今天同样成立（79 的 3 条未判定中 2 条是真实缺陷、1 条是 P3 重构建议），
   因此**语义精准度高于位置精准度**，噪声至少 1 条（VUL4J-35 的性能推测，11-09 已判噪声）。
3. **VUL4J-73 是唯一案例级丢失，但三次复跑证明是采样波动**：逆补丁删除的是
   `isPasswordValid` 的 null 守卫；主跑那次 Phase 5 把两个文件都记为 no-signal，
   零候选。同条件复跑 3 次（`rep1`–`rep3`）：**2 次命中 1/1、1 次零候选**，
   见下节。单 rep 不能区分「稳定回归」与「单次采样波动」，本例属于后者。
4. **6 条测试文件 findings 全部是 P3 且全部未命中**（可测试性 / 可移植），
   是 ADR-0092 缺省变更的直接结果；不影响主对照（已按非测试口径），但会抬高
   「全部 findings」口径的分母（20 条时位置精准度 55.0%）。
5. **与 R-06b 的关系**：本次验证了 MR 路径可用且无退化；VUL4J 是 diff 级评测，
   仍不能替代全仓召回评测。

## VUL4J-73 三次复跑（采样波动确认）

同案例、同快照、同 diff、同配置，仅换运行目录（`20261129-vul4j73-rep{1,2,3}`）：

| rep | findings | 位置命中 | 覆盖账本 | 耗时 | 成本 |
|---|---|---|---|---|---|
| rep1 | 1 | 1/1 | candidate 1 / not-reached 1 | 72.5s | $0.0047 |
| rep2 | 1 | 1/1 | candidate 1 / not-reached 1 | 51.5s | $0.0040 |
| rep3 | 0 | 0/1 | candidate 0 / not-reached 2 | 58.2s | $0.0043 |

**结论**：2/3 命中，主跑那次的 0 命中属采样波动，不构成稳定回归。

**但要注意命中性质**：rep1/rep2 的 finding 都是「新增 null 守卫后，紧随其后的
`encPass + ""` 成为死代码 / 多余转换」（P3 可维护、P3 可读性），是**贴着修复行的
次要意见**，不是 CVE-2019-11272 的语义（null 口令被转成 `"null"` 字符串而通过校验）。
位置口径（±5 行）算命中，语义口径不算——这是位置召回指标的已知局限：它度量
「是否在修复点附近给出意见」，不度量「是否指出了该 CVE 的缺陷」。

**对基线的含义**：若把 VUL4J 当 MR 路径回归基线，单 rep + 位置口径会把
「贴行噪声」也算命中；建议至少 3 rep 取多数，或对命中做语义复核。

## 复现

```bash
# 1. 数据快照（.cache 被 gitignore；本 worktree 用 junction 指向主仓缓存）
#    mklink /J .cache\datasets\vul4j-repos D:\Project\ReviewAgent-pi\.cache\datasets\vul4j-repos
#    mklink /J .cache\datasets\vul4j-diffs D:\Project\ReviewAgent-pi\.cache\datasets\vul4j-diffs

# 2. 真实模型串行跑 10 例（约 20 分钟，$0.07）
node scripts/eval/vul4j-eval.mjs \
  --cases-file data/vul4j/materialized-cases-10.json \
  --config C:/Users/Li/.PiAgent/PiAgent2.jsonc \
  --out repo-diff-skill-result/vul4j-eval/20261129-rerun \
  --severity-sweep --confidence-sweep

# 3. 补齐剩余 20 例快照：按 target-manifest.json 的 fixSha 调
#    https://codeload.github.com/<repo>/tar.gz/<sha>，解压到
#    .cache/datasets/vul4j-repos/<target-cases.json 的 repoPath basename>；
#    diff 由 target-cases.json 的 diff 字段写到 .cache/datasets/vul4j-diffs/<id>.diff

# 4. 只跑新增 20 例（约 33 分钟，$0.13）
node scripts/eval/vul4j-eval.mjs \
  --cases-file data/vul4j/target-cases.json \
  --cases VUL4J-15,VUL4J-16,VUL4J-21,VUL4J-25,VUL4J-29,VUL4J-30,VUL4J-33,VUL4J-39,VUL4J-40,VUL4J-42,VUL4J-44,VUL4J-53,VUL4J-56,VUL4J-57,VUL4J-58,VUL4J-67,VUL4J-72,VUL4J-74,VUL4J-75,VUL4J-78 \
  --config C:/Users/Li/.PiAgent/PiAgent2.jsonc \
  --out repo-diff-skill-result/vul4j-eval/20261129-vul4j30-new20 \
  --severity-sweep --confidence-sweep

# 5. 30 例合并指标（把 10 例 + 20 例的 case 目录放进同一个根，零模型重算）
node scripts/eval/vul4j-eval.mjs \
  --cases-file data/vul4j/target-cases.json \
  --runs-dir repo-diff-skill-result/vul4j-eval/20261129-vul4j30-combined \
  --out repo-diff-skill-result/vul4j-eval/20261129-vul4j30-metrics \
  --severity-sweep --confidence-sweep
```

> 评测脚本本轮补了 `--config` 透传（`.agents/skills/_shared/review-eval.mjs`、
> `scripts/eval/vul4j-eval.mjs`）；此前只能走缺省 `~/.PiAgent/PiAgent.jsonc`，
> 而本机实际生效配置是 `PiAgent2.jsonc`。

## 文件索引

| 路径 | 内容 |
|---|---|
| `metrics.json` | 全量指标 + 逐例 `rows`（含每条 finding 的 category / matchedLocation / testFile） |
| `report.md` | 脚本自动生成的报告（含未命中清单） |
| `20261129-rerun.log` | 运行日志（逐例 findings / 命中 / 扫描结果） |
| `20261129-vul4j73-reps.log` | VUL4J-73 三次复跑日志 |
| `20261129-vul4j30-new20.log` | 新增 20 例运行日志 |
| `metrics-20new.json` / `report-20new.md` | 新增 20 例指标与报告 |
| `metrics-30combined.json` / `report-30combined.md` | 30 例合并指标与报告（零模型重算） |
| `findings.tsv` | 20 条 findings 的扁平清单（case / id / severity / category / test / hit / title） |
