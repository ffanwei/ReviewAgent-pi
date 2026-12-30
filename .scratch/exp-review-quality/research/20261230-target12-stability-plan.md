# target12 三轮稳定性 / 跨供应商 / OCR 对照实验计划

**状态**：计划稿，尚未启动
**日期**：2026-12-30
**工作分支**：`exp/review-quality`
**数据**：`bench/reviewAgent-bench/work/aacr/product-default-run/target12-repair12.jsonl`（12 PR / 144 GT / 8 个仓库）

## 1. 目标问题

1. **同模型稳定性**：同一供应商、同一模型连续 3 次，指标和意见集合波动有多大。
2. **跨供应商同模型差异**：当前网关 `tencent/deepseek-v4.1-flash` 与 DeepSeek 官方接口 `deepseek-flash`，其余配置与 judge 完全一致，差异有多少。
3. **OCR 稳定性**：OCR 在同一 target12 上连续 3 次，波动有多大。
4. **换工具对比**：review-pi 与 OCR 在同一模型（当前网关 DeepSeek flash）、同一 judge、同一 target12 下的效果与成本对比。
5. **换模型对比**：预留独立模型 arm；第二模型尚未指定（建议从当前网关可用模型中选择，如 `zhipu/glm-5.4` / `qwen3.8-27b`，需确认模型 id 与 thinking 档位后加入）。未指定前不启动该 arm。

## 2. Arm 与运行量

| Arm | 生成工具 | 生成模型 / 供应商 | 重复 | 运行数 | 说明 |
|---|---|---|---:|---:|---|
| A `gateway` | review-pi | `tencent/deepseek-v4.1-flash` @ 当前网关 | 3 | 12×3=36 | 主实验臂 |
| B `official` | review-pi | `deepseek-flash` @ `https://api.deepseek.com` | 3 | 12×3=36 | 只换生成网关/模型 id/key |
| C `ocr` | open-code-review v1.15.6 | `tencent/deepseek-v4.1-flash` @ 当前网关 | 3 | 12×3=36 | `--max-tools 30` |
| D `model2` | review-pi | 待定（需先指定模型 id） | 3 | 12×3=36 | 预留，不默认启动 |

- 计划执行量：**A+B+C = 108 次 review 生成 + 108 次 judge**；若加 D 则为 144 次。
- Judge 固定：`deepseek-v4-pro`，走当前网关同一 judge 配置，单判官、每份生成结果判 1 轮；A/B/C/D 均不换 judge 模型或 judge 供应商。
- 目标口径：当前工作树代码（包含补漏回执语义改动）冻结后跑；开跑前记录 `git rev-parse HEAD`、`git diff` 指纹和配置哈希，启动后不再改代码/配置。
- 注意：target12 是按高缺口/高 GT 选出的定向子集，不代表 139 全量分布；结论只用于 target12 稳定性比较。

## 3. 配置口径

### review-pi（A/B）
- A 配置：`work/configs/aacr-v21-gateway-v41-target12-repair12.jsonc`
- B 配置：`work/configs/aacr-v21-official-flash-repair12-target12.jsonc`
- 启动前做配置归一化 diff，确认两者除以下三项外完全一致：`reviewer.baseUrl`、`reviewer.apiKey`、`model.default`。
- 当前已核对（忽略密钥值）：A/B 只差 `baseUrl` 和 `model.default`；其余关键参数保持一致：
  - `contextWindow=200000`
  - `confidence.min=0.55`
  - `testFiles.skip=true`
  - `mrSkip.maxFiles=200 / maxChangedLines=60000`
  - `coverage.repair.enabled=true`
  - `coverage.repair.maxRequests=12 / maxChars=36000 / maxHunksPerRequest=12`
  - `fileCoverage=off`
  - 软检查点 4/8/24/1
- B 的官方 key 从既有本地 `ds.txt` 读取，仅写入 gitignored 的 `work/configs/` 配置；不得进入日志、报告或提交。A 的网关 key 使用现有 work 配置，不在输出中回显。

### OCR（C）
- OCR 版本：`open-code-review v1.15.6`；`--max-tools 30`；`OCR_USE_ANTHROPIC=false`。
- 模型/网关：`tencent/deepseek-v4.1-flash` + 当前网关的 reviewer baseUrl/key（与 A 相同模型与供应商，保证工具对比不混入模型差异）。
- 每个 PR 单独产出结果文件；三次重复使用独立结果目录，避免 pipeline 的 resume-skip 把后续重复当成已完成。
- `git` 操作沿用本地代理，网关域名加入 `no_proxy`，避免模型请求被代理。

## 4. 调度：每条数据连续 3 遍 + 6 并发

### 并发与隔离约束
- **6 并发 = 6 个不同 PR 的 worker 并行**；同一 PR 的 3 次重复由同一个 worker 串行完成（r1 → r2 → r3 连续），不并发跑同一 PR。
- 原因：AACR bridge 共用 `work/aacr/repo/<repo>`，同一仓库的 checkout/reset/clean 不能并发；调度器必须加 repo 互斥锁。target12 共 8 个仓库（FreeCAD 3、ClickHouse 2、ollama 2、typescript-go/lvgl/timescaledb/union/kestra 各 1），首批选 6 个不同仓库的 PR，后续按剩余 PR 补齐。
- 每个 (arm, rep) 使用独立 results 目录和独立日志；每次 run 记录 PR、rep、开始/结束时间、状态、token、工具数、覆盖审计。

### 执行顺序
- 默认：按 PR 连续块执行。每个 PR 的 worker 顺序跑 **A1→A2→A3 → B1→B2→B3 → C1→C2→C3**；同一 provider/tool 的 3 次重复连续，跨供应商两段也相邻，降低时段漂移。
- 如果只按 arm 分块，则跑完 A 的 36 次再跑 B 的 36 次再跑 C；本计划推荐上面的 per-PR 相邻顺序，计数仍是 A 36 + B 36 + C 36。
- 若后续确认 D（第二模型），按同样规则追加到每个 PR 的 worker 末尾（或单独分块，需另行确认）；不先跑。
- 每轮 review 完成后立即或按 arm 结束后运行 judge；judge 产物与生成结果目录一一对应。

## 5. 统计与比较口径

### 基础指标
每次 run 记录：generated notes、matched generated notes、matched file semantic notes、P/R/B、expected notes、token（input/output/cache/total）、工具调用数、耗时、failed/skipped、coverage ledger、coverageRepair 审计（requests/failedRequests/omitted/failed/invalid/accepted）。

### 稳定性（A、B、C 各自内部）
- 3 次重复的 P/R/B 均值、极差（max−min）、标准差；逐 PR 的 B 极差。
- 生成意见稳定性：按归一化 (file, line, title/note) 计算 3 次两两重合/Jaccard；或按 judge 命中的 GT 集合计算。
- GT 覆盖稳定性：144 条 GT 中，3/3、2/3、1/3、0/3 次命中数量；并给出 3 次并集 GT 数与均值差。
- 成本稳定性：token、工具数、耗时的均值/极差。

### 跨供应商同模型（A vs B）
- 按 PR 配对比较均值 ΔP/ΔR/ΔB、Δtoken、Δtools、Δ耗时；报告 3 轮均值和每 PR 胜负/差值分布。
- 对比命中 GT 的重合与独占：两边都命中 / 仅 A / 仅 B；拒绝候选、补漏失败、异常请求差异。
- n=3 只报均值与极差/配对差，不做显著性过度宣称。

### 工具对比（A vs C）
- 同模型同 judge 下比较 P/R/B、意见数、GT 覆盖、token、工具数、耗时。
- token 统计口径不同（OCR 与 review-pi 的 token 统计来源不同），报告中标注口径差异，不能直接当作等价计费相减。

### 换模型对比（D，待确认）
- 指定第二模型后按同一目标、同一 target12、同一 judge、同 3 次重复设计；同样报告均值/极差/GT 命中稳定性和逐 PR 配对差异。

## 6. 产物与命名（启动时创建）

- 生成结果（work，gitignored）：
  - `work/aacr/results/v2_1/reviewpi/20261231-target12-stability-gateway-r{1,2,3}/`
  - `work/aacr/results/v2_1/reviewpi/20261231-target12-stability-official-r{1,2,3}/`
  - `work/aacr/results/v2_1/ocr/20261231-target12-stability-ocr-r{1,2,3}/`
  - 可选：`.../20261231-target12-stability-model2-r{1,2,3}/`
- 日志：`work/logs/target12-stability-<arm>-r<rep>-review.log`、`...-judge.log`，以及总调度日志。
- 调度脚本（启动时创建）：`work/aacr/product-default-run/run_target12_stability.py`；OCR 包装沿用/扩展现有 `work/aacr-tier-default/run-ocr-aacr.sh` 的单 PR 调度方式。
- 完成后归档到 tracked `bench/reviewAgent-bench/results/2026-12-31-aacr-v21-target12-stability/`：`report.md`、`summary.json`、各 arm 各 rep 的 metrics、`manifest.json`（脚本/配置哈希、开始结束时间、原始目录路径、校验和），并在 `bench/reviewAgent-bench/README.md` 历史表加一行。
- 不覆盖既有 `20261230-target12-gateway-*` 结果。

## 7. 预计成本与时间

以最近一次 target12 单轮为参考：12 个 PR 约 22.5M 总 token（含缓存口径按 metrics）、单 PR 平均约 324s。
- 单 arm 36 次约 3 倍单轮量；6 并发下墙钟约 30–50 分钟（受大 PR 和 repo 串行限制）。
- 三个已定 arm 合计约 108 次 review，预计数小时量级（含 judge）；具体 token/耗时以首批实际审计回填，不先写死。
- OCR 的 token/耗时按 tools 自身口径统计，单独列出，不与 review-pi 混算。

## 8. 启动前检查清单

- [ ] 确认第二模型（换模型 arm）是否纳入，及模型 id/thinking 配置；未确认时只跑 A/B/C。
- [ ] 冻结当前工作树代码与两份 review-pi 配置；构建 `pnpm build:dist` 并通过基础测试。
- [ ] 校验 A/B 配置归一化 diff 仅 baseUrl/apiKey/model.default 不同。
- [ ] 确认 target12、144 GT、8 仓库；清理/准备 repo 缓存。
- [ ] 确认 judge 使用 `deepseek-v4-pro` 且走网关 judge 配置，不被 ds 官方 key 覆盖。
- [ ] 创建独立结果目录、日志目录和调度器；确认每 PR 三次串行、repo 互斥、最大并发 6。
- [ ] 先小跑 1 个 PR ×3（单 arm）验证结果目录、judge、审计字段和重复不被 resume-skip，再启动全量。
