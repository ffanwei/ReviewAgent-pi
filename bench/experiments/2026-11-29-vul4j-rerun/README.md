# VUL4J 10 例重跑（2026-11-29）

> 目的：用当前 `exp-repo-review`（HEAD `9010b90`，v0.7.0）重跑 2026-11-09 的 VUL4J 10 例，
> 回答「今天的数字是多少、与 11-09 相比有没有退化」。
> 归档：`bench/experiments/2026-11-29-vul4j-rerun/`；原始产物在
> `repo-diff-skill-result/vul4j-eval/20261129-rerun/`（gitignored）。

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
| `findings.tsv` | 20 条 findings 的扁平清单（case / id / severity / category / test / hit / title） |
