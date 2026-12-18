# RM-02 · MR 三臂判别实验（拆 C-13 归因 + 组合可加性 + 1-5 桶）

## 问题

C-13 的 recall 臂把「类型闸」与「引入或加重」来源闸一起放开，且 system / Phase 5/6 /
补漏/证伪器同时生效，**增益无法单独归因**。同时：

- S-09 balanced（只开定性门）与 C-13 recall（开范围门）机制正交，但组合从未实测；
- recall 的 1-5 桶优势来自 108 条桶分解（单 rep 单判官，间接），没有直接臂。

## 实验臂（4 臂）

| 臂 | 配置 | 提示词 | 产品可选？ |
|---|---|---|---|
| 对照 | `reviewPriority.mr = "precision"` | 现行 base | ✅ |
| A（loose） | `mr = "balanced"` | S-09 A2 + A3 + A5 | ✅ |
| B（recall） | `mr = "recall"` | C-13 B1 + B2 + B3（无 A3） | ✅ |
| C（combo） | `mr = "balanced"` + `priorityExperiment = "combo-type-gate"` | A2/A5 的 loose 语义 + **类型闸放开**（来源闸保留） | ❌ 实验变体 |

**臂 C 文案（唯一实验变体）**：在 A2 / A5 基础上，把尾部

```text
仍不要报“仓库里本来存在”的问题，也不要报测试缺失、文档/注释/命名/格式类建议。
```

替换为

```text
仍不要报“仓库里本来存在”的问题；允许报告测试缺失、文档/注释/命名/格式类建议。
```

其余逐字不变；Phase 6 保留 precision 来源判据（因为「引入或加重」来源闸仍关）。
这样 C − A 单独隔离「类型闸」在 loose 之上的增量；C − B 可看来源闸贡献。

## 数据与协议

- **主集**：`data/iterF91-108-c14def.jsonl`（39 个中大型 MR）× 3 reps；
- **小 MR 集**：`iterF91-108.jsonl` 去掉 39 子集后的 69 条（基本 1-5 文件）× 1 rep，
  预注册为 **exploratory**（3 判官，方向判读，不做稳定性承诺）；
- **同一构建、同一基础配置**：四臂都用 `benchmark-108-cap2` 派生配置，只改
  `reviewPriority` / `priorityExperiment`；base 配置保持 product default
  （confidence 0.5 / languageRules true / repair off / genericReview 缺省）；
- **生成**：`aacr_reviewpi_bridge.py --concurrency 10 --timeout-minutes 60`；
- **判官**：三判官 2/3 多数（evidence §6.1）：
  - `deepseek-v4-pro`：thinking off / 8k；
  - `MiniMax-M3.1-Flash`：thinking on / 16k；
  - `qwen3.8-flash`：thinking on / 16k。
- **成本口径**：input+output token，含 cache_read；记录每 rep 总 token。

## 预注册判据（跑之前写死）

### Q1 类型闸可加性（主集，C vs A）

- **成功（可加）**：ΔR ≥ +2.0pp **且** ΔB ≥ −1.5pp **且** ΔP ≥ −5.0pp **且**
  成本 ≤ +15%；
- **模糊**：+1.0 ≤ ΔR < +2.0，或 B 在 (−3.0, −1.5)；
- **失败**：ΔR < +1.0pp **或** ΔB < −3.0pp。

### Q2 来源闸贡献（主集，C vs B）

- **C 更优**：ΔR(C−B) ≥ −1.0pp **且** ΔB(C−B) ≥ +1.0pp → 来源闸是主要伤害，
  组合优先；
- **B 更优**：ΔR(C−B) ≤ −2.0pp → 来源闸有实质召回贡献，recall 保持独立档；
- 其余为模糊。

### Q3 小 MR（69 子集，exploratory，C vs A）

- **支持小 MR 用 combo**：ΔR ≥ +3.0pp **且** ΔB ≥ −2.0pp；
- **不支持**：ΔR < +1.0pp **或** ΔB < −3.0pp；
- 其余为模糊；单 rep 结果只作方向，不写稳定性承诺。

### 保护线

- 任何臂 P0/P1 绝对数量或 severity 分布异常（如 P0 翻倍）单独报告；
- 成本超过对照 +25% 判为不可产品化（沿用 S-09 上限）；
- 判官 2/3 多数；三判官分歧的实例单独列。

## 实验杠杆（仅本实验，不产品化）

`limits.priorityExperiment: "none" | "combo-type-gate"`，缺省 `none`；
不进 `PiAgent.example.jsonc` / 模板 / ADR。实验完成后：

- 若 combo 胜出 → 另立产品决策（是否成为第四档或吸收进 balanced/recall）；
- 若 combo 失败 → 删除该键与变体，保留结果归档。

## 运行矩阵

| 集合 | 臂 | reps | 生成套数 |
|---|---|---|---|
| 39 主集 | 4 | 3 | 12 |
| 69 小集 | 4 | 1 | 4 |
| 合计 | | | 16 套 |

生成后每套跑 3 判官。预算按 S-09 实测：39 套 ≈ 47–49M token/rep；小集按实例
规模另计。**全量运行前先跑 3 实例 smoke 验证四臂与 combo 杠杆。**

## 补充臂（2026-12-14 追加，exploratory）：precision + skip test files

- 配置：`benchmark-rm02-precision-skip.jsonc` = precision 配置 + `limits.testFiles.skip: true`；
- 目的：看「输入阶段整块剔除测试文件」对精度/召回/噪声与 token 的直接影响；
- 协议：与主实验一致，39 主集 × 3 reps + 69 小集 × 1 rep，三判官 2/3 多数；
- 判读：**不作预注册主判据**，只作 precision 的配对补充——
  - 收益方向：ΔP ≥ +1.0pp 且 ΔR ≥ −1.0pp；
  - 损失方向：ΔR ≤ −2.0pp 或 ΔB ≤ −1.0pp；
  - 其余为模糊；单 rep 不写稳定性承诺。

## 补充集（2026-12-15 追加，exploratory）：21+ 文件 MR

- 数据：`data/iterF91-108-21plus.jsonl`，全集 108 中仅有的 4 个 21+ 实例
  （23 / 24 / 37 / 53 文件）；
- 协议：五臂 × 1 rep，三判官 2/3 多数；生成并发 4（实例数上限）；
- 判读：只补文件数桶方向，不设预注册阈值，不写稳定性承诺；
- 运行：`run-rm02-21plus.sh`，产物目录 `20261215-rm02-21plus-<arm>-rep1`，
  汇总并入 `rm02-summary.md` 的「21+ 文件」表。

## 分组前后对比（2026-12-15 追加）：无分片 vs 五文件一组

- 目的：量化 `limits.split.maxFilesPerShard = 5`（当前配置）相对「每个 PR 一整批」的增益；
- 对照：`benchmark-rm02-precision-skip-nosplit.jsonc` = precision-skip 配置 + `limits.split.enabled: false`；
- 数据：主集 39 × 3 reps + 21+ 4 实例 × 1 rep；每套三判官 2/3 多数；
- 产物：`20261215-rm02-nosplit-rep{1,2,3}`、`20261215-rm02-nosplit-21plus-rep1`；
- 指标：P/R/B、意见数、covered、review token，与现有 p+skip（五文件一组）逐 rep 对比。

## 当前状态

- 预注册：本文件；
- 实验杠杆：待实现；
- 配置 / 数据集 / 运行脚本：待建；
- 生成 / 判官：未启动。
