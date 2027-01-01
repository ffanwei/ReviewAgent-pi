# reviewAgent-bench

ReviewAgent 的代码检视评测仓：**CRB（Code Review Bench）** 与 **AACR-Bench v2 / v2.1** 的数据集、官方判分/评测链路、配置与结果归档。AACR 缺省评测集自 2026-12-27 起为 v2.1 可运行子集（139 PR）。

- 产品代码不在这里。官方判分代码、golden comments、CRB 50 PR diff/快照和 AACR v2 数据都随仓自包含。
- 唯一外部依赖：**review-pi CLI**（产品仓 `ReviewAgent-pi` 的某个分支/worktree）和模型凭据。
- 本目录内嵌于 `ReviewAgent-pi/bench/reviewAgent-bench/`，随主仓管理；默认调用主仓根目录的 `review-pi`，也可以通过环境变量显式指向任意分支 worktree。运行产物 `work/`、`.env`、`.venv/` 本地生成且不入库。

## 给一个新分支的接入步骤（先看这里）

假设你要评测某个新分支（例如 `exp/review-mode`，通常已放在 `ReviewAgent-pi/.claude/worktrees/<name>`）：

1. **确认该分支的 review-pi 已构建**
   ```bash
   cd D:/Project/ReviewAgent-pi/.claude/worktrees/<branch-worktree>
   pnpm build:dist
   ```
   `review-pi` 的 bin 会检查 `dist/` 是否比源码新，构建过期会直接拒跑。

2. **让评测仓指向这个分支的 review-pi**
   ```bash
   # Git Bash / WSL；PowerShell 用 $env:REVIEW_PI_ROOT="..."
   export REVIEW_PI_ROOT="D:/Project/ReviewAgent-pi/.claude/worktrees/<branch-worktree>"
   # 也可以直接指定 CLI 入口
   # export REVIEW_PI_CLI="D:/Project/ReviewAgent-pi/.claude/worktrees/<branch-worktree>/packages/review-pi/bin/review-pi.js"
   ```
   注意：路径类覆盖变量（`REVIEW_PI_ROOT` / `REVIEW_PI_CLI` / `CRB_ROOT` / `REVIEW_BENCH_WORK` 等）由 `scripts/paths.py` 在 import 时读取 **shell 环境变量**；只有模型凭据由各脚本从 `.env` 读取。

   不设置时默认 `REVIEW_PI_ROOT` 为评测目录所在的主仓根目录（例如主仓内 `bench/reviewAgent-bench` 时即 `ReviewAgent-pi`），可能不是你要评的分支。

3. **准备 `.env` 并自检**
   ```bash
   cp .env.example .env    # 首次；本机已存在则直接编辑
   # 填 REVIEWER_API_KEY / REVIEWER_BASE_URL / JUDGE_BASE_URL / JUDGE_API_KEY
   .venv/Scripts/python.exe scripts/doctor.py
   .venv/Scripts/python.exe scripts/doctor.py --online
   ```
   `doctor.py` 会检查 Python/Node/review-pi CLI/数据/配置/凭据（只报 set/missing，不回显 key）。

4. **按需跑 CRB 或 AACR**（命令见下文），原始产物落 `work/`，正式报告放 `results/`。

## 目录

```
bootstrap.ps1 / bootstrap.sh   # 建 venv、装依赖、解包数据、doctor
deps.lock                      # 上游 commit / review-pi commit / 数据 sha256
.env.example                   # 凭据与路径模板（复制为 .env，.env 不入库）
vendor/crb-official/           # 最小 vendor 的 CRB 官方判分代码（MIT）
  code_review_benchmark/       #   step2 / step2_5 / step3
  analysis/score_profiles.py   #   strict/core/all, F1/F2
  golden_comments/             #   50 PR / 173 golden
  UPSTREAM.md / PATCHES.md     #   来源与本地常量改动（超时/batch）
vendor/aacr-bench/             # AACR-Bench v2 数据集 + 官方 eval 框架 + review-pi bridge（Apache-2.0）
vendor/reviewbench/            # ReviewBench golden / manifest / 官方离线 judge（MIT；node_modules 不提交）
  evaluation/                  #   pipeline/evaluate/judge/converters/reviewers
  evaluation/benchmark/AACR-Bench/v2/  # 原始 v2 positive_samples.json + meta
  evaluation/data/             #   标准 JSONL：全量 151 与 iterF91-108 子集（见下）
data/crb-offline/              # 自包含 CRB 数据包（zip + stats + manifest）
configs/                       # 评测配置模板（apiKey 已清空）
scripts/                       # 数据打包/解包、生成 runner、官方判分编排、AACR bridge、报告
patches/                       # 官方补丁的说明入口
results/                       # 已归档报告与摘要（git 跟踪）
work/                          # 解包数据、runs、judge 日志、临时配置（gitignored）
```

`work/` 运行时布局：

```
work/crb-offline/{diffs,repo-snapshots,stats.json,rows.json}
work/configs/                  # render_config.py 输出（含密钥，勿提交）
work/arms/<arm>/{runs,results,logs}
work/official/                 # 官方 step2/2.5/3 的 stage
work/official-<arm>/           # 按臂跑的官方 stage（本机历史产物）
work/aacr/results/<...>/       # AACR review 结果、judge metrics、.reviewpi/tasks
work/aacr/repo/                # AACR 仓库 clone 缓存默认位置
work/reviewbench/              # ReviewBench 快照/ diff / runs / judge 输出（gitignored）
```

## 初始化

前置：Python ≥3.10、Node ≥22.19、git；review-pi 检出一份（本机另有仓，或让 bootstrap 克隆并构建）。

```powershell
# Windows
powershell -ExecutionPolicy Bypass -File bootstrap.ps1
# 或：克隆并构建 review-pi（需要 pnpm）
powershell -ExecutionPolicy Bypass -File bootstrap.ps1 -CloneReviewPi -ReviewPiRef exp/review-mode
```

```bash
# Linux/macOS/Git Bash
./bootstrap.sh
```

`.env` 必填项：

```dotenv
REVIEWER_API_KEY=...        # 生成模型网关
REVIEWER_BASE_URL=https://<gateway>/v1
JUDGE_BASE_URL=https://<gateway>/v1
JUDGE_API_KEY=...
```

可选：`JUDGE_MODEL`（默认判官）、`JUDGE_USE_MOCK`、`JUDGE_INSTANCE_CONCURRENCY`、AACR judge 的 `JUDGE_THINKING_MODE=disabled` / `JUDGE_MAX_TOKENS=8000`。路径覆盖（`REVIEW_PI_ROOT`、`REVIEW_PI_CLI`、`CRB_ROOT`、`REVIEW_BENCH_WORK`、`REVIEW_BENCH_ENV`、`REVIEW_BENCH_PY`）建议在 shell 环境变量中设置。

**渲染配置的坑**：`scripts/render_config.py` 会替换模板里的 `reviewer.apiKey` 和 `baseUrl`，并且如果 `.env` 里 `REVIEW_MODEL` 非空，会覆盖模板的 `model.default`。要使用模板自己的模型，请把 `.env` 里的 `REVIEW_MODEL=` 留空或删掉。

一次性端到端冒烟（1 个最小 PR，生成 + 官方判分，消耗真实 token）：

```bash
.venv/Scripts/python.exe scripts/smoke.py --judge hy4-flash
```

## CRB（Code Review Bench）流程

1. 渲染配置（把 `.env` 的 reviewer key 填进模板，不打印密钥）：
   ```bash
   python scripts/render_config.py \
     --template configs/crb-current-balanced.json \
     --out work/configs/crb-current-balanced.json
   ```
2. 生成（50 PR，PR 间并发可调）：
   ```bash
   python scripts/run_crb_arm.py \
     --arm balanced-skip \
     --config work/configs/crb-current-balanced.json \
     --concurrency 8
   ```
   - 逐 PR 调 `review-pi review --repo <head快照> --mr-diff <diff> --config <cfg>`，产物在 `work/arms/<arm>/{runs,results,logs}`。
   - 结果读取 `runs/reviews_all.json`；支持按 `results/*.json` 的 `status=ok` 续跑。
3. 适配官方输入：
   ```bash
   python scripts/build_official_benchmark_data.py \
     --results-dir work/arms/<arm>/results \
     --out-dir work/official
   ```
4. 官方判分（每个判官各跑一遍 step2 → step2_5 → step3 → score）：
   ```bash
   python scripts/run_official_pipeline.py \
     --stage-dir work/official \
     --models deepseek-v4-pro hy4-flash MiniMax-M3.1-Flash
   ```
5. 报告 / 对比：
   ```bash
   python scripts/assemble_official_report.py \
     --stage-dir work/official \
     --results-dir work/arms/<arm>/results \
     --label "balanced + skip tests" \
     --out work/arms/<arm>/report.md

   python scripts/compare_arms.py
   ```

评分口径：官方 `score_profiles.py`，profile = `strict / core / all`，F1 与 F2（β=2）；FP 用 `fp` 字段，TP/FN 按类别；**官方榜单 Overall 列 = F2**。三判官各自报分、不平均。

## AACR-Bench v2 流程

数据与框架位于 `vendor/aacr-bench/evaluation/`：

| 数据集 | 条数 | 说明 |
|---|---:|---|
| **`data/aacr_bench_v2_1_runnable.jsonl`** | 139 | **缺省评测集（2026-12-27 起）**：v2.1 全量中本机可运行的 PR（138 个成功 + 1 个无可检视文件），共 805 条参考意见；不含 9 个无法运行的 PR（7 个提交上游已不存在，2 个下载失败） |
| `data/aacr_bench_v2_1.jsonl` | 148 | 全量 v2.1（2026-12-27 加入；v2 经人工复核去掉 81 条参考意见、3 个 PR，共 863 条参考意见） |
| `data/aacr_bench_v2.jsonl` | 151 | 全量 v2 |
| `data/iterF91-108-c14def.jsonl` | 39 | 旧 108 实验主集（2026-12-27 之前的历史口径，v2 数据） |
| `data/iterF91-108-small69.jsonl` | 69 | 旧 108 实验小集（含 21+ 的 4 条，v2 数据） |
| `data/iterF91-108-21plus.jsonl` | 4 | 21+ 专项子集 |

常用命令（不传 `--dataset` 即使用缺省评测集）：

```bash
# 1) review：调用 review-pi（需要 --config；结果落 work/aacr/results/<run>）
python scripts/aacr_v2.py review \
  --results-dir work/aacr/results/<run> \
  --config work/configs/<cfg>.json \
  --repo-dir D:/Project/bench/aacr-bench/evaluation/repo \
  --concurrency 4

# 2) eval：官方 LLM judge 对结果文件打分（读 .env 的 JUDGE_*；不调用 review-pi）
python scripts/aacr_v2.py eval \
  --results-dir work/aacr/results/<run> \
  --eval-rounds 1

# 或一步跑完
python scripts/aacr_v2.py all --results-dir work/aacr/results/<run> --config work/configs/<cfg>.json
```

- `--repo-dir` 是 AACR 仓库 clone 缓存目录；缺省 `work/aacr/repo`。本机历史实验复用外部 `D:/Project/bench/aacr-bench/evaluation/repo`（已有 42 个仓库 clone，可省下载）。
- 如果 clone 缓存需要从网络 fetch 而失败，可设 `http_proxy`/`https_proxy=http://127.0.0.1:7890`，同时用 `no_proxy` / `NO_PROXY` 把网关域名和 `127.0.0.1,localhost` 排除，避免影响模型请求。
- `eval` 阶段的 `--reviewer claude` 只是因为结果文件是 Claude 兼容 schema（`review_output: [{file, line, summary, failure_scenario}]`），**不会调用 Claude CLI**；真正打分的是 `JUDGE_MODEL`。
- **缺省评测集（2026-12-27 起）**：`data/aacr_bench_v2_1_runnable.jsonl`，共 139 个 PR、805 条参考意见。`scripts/aacr_v2.py` 与 `scripts/aacr_v2_from_reviewpi.py` 不传 `--dataset` 时使用它。与 2026-12-27 之前的历史结果（旧 108 口径、v2 参考意见）不可直接比较：v2.1 去掉了部分参考意见，PR 范围也不同。需要复现历史口径时，用 `--dataset` 显式指定旧子集。缺省集上的首轮成绩见 `results/2026-12-27-aacr-v21-full-precision/`。
- 旧 108 口径：`main 39 + small69 69`；21plus 4 是 small69 的子集，可单独复跑作专项参考。
- **评测读取 `reviews_all.json`，不读 `reviews_eval.json`**：bridge 和离线转换脚本（`scripts/aacr_v2_from_reviewpi.py`）都把 `reviews_all.json` 的全量 findings 映射成结果文件。`reviews_eval.json` 是产物侧 presentation 过滤后的子集；如果改读它，需要另行离线重算（本仓未内置该脚本，历史分析见下）。

### 结果文件格式与两种接入方式

```
<results-dir>/<safe_id>.json     # safe_id = instance_id.replace("/", "__")
{
  "status": "ok",
  "review_output": [
    {"file": "...", "line": 42, "summary": "...", "failure_scenario": "..."}
  ],
  "token_usage": {...}          # 可选，成本统计用
}
```

1. **一步式（推荐）**：`aacr_reviewpi_bridge.py` / `aacr_v2.py review` 直接跑 review-pi，读顶层合并后的 `reviews_all.json`，按 finding 映射（`summary=title`，`failure_scenario=description`，路径归一）。
2. **分离式**：review-pi 已在外层跑完时：
   ```bash
   python scripts/aacr_v2_from_reviewpi.py \
     --tasks-root <tasks-root> --results-dir <results-dir>
   python scripts/aacr_v2.py eval --results-dir <results-dir>
   ```
   要求 taskId 使用 `<safe_id>`。

## ReviewBench 流程

数据与官方离线 judge 位于 `vendor/reviewbench/`（GitHub `review-bench/ReviewBench`，commit 见 `deps.lock`，MIT）。仓库只 vendor golden / manifest / test set / judge 脚本；PR 仓库快照与 diff 不入库，按需拉取到 `work/reviewbench/`。

1. 准备快照与 diff（从 `review-bench/<owner>_<repo>` 镜像 fetch base/head）：
   ```bash
   # 测试集 25 PR 全量
   python scripts/reviewbench_prepare.py --set test
   # 或按变更行数筛一个 PR 冒烟（1000+ 行）
   python scripts/reviewbench_prepare.py --set test --min-changed-lines 1000 --max-changed-lines 3000 --limit 1
   ```
   产物：`work/reviewbench/repos/<owner>__<repo>/<head8>/`、`work/reviewbench/diffs/<pr_key>.patch`、`work/reviewbench/prepared-test.json`（全量 `--set full` 写 `prepared.json`）。
2. 渲染配置并跑 review-pi：
   ```bash
   python scripts/render_config.py --template configs/crb-current-balanced.json --out work/configs/crb-current-balanced.json
   python scripts/run_reviewbench.py --arm rb-smoke --config work/configs/crb-current-balanced.json --prepared work/reviewbench/prepared-test.json --concurrency 1
   ```
   读取 `runs/reviews_all.json`（全量口径），输出 ReviewBench judging input 到 `work/reviewbench/runs/<arm>/candidates/<pr_key>.json`。
3. 调官方离线 judge（Node/tsx，独立依赖在 `vendor/reviewbench/node_modules`；`bootstrap` 会执行 `npm ci`）：
   ```bash
   python scripts/reviewbench_judge.py --arm rb-smoke --provider openai --model deepseek-v4-pro
   ```
   judge 网关从 `.env` 的 `JUDGE_BASE_URL` / `JUDGE_API_KEY` 读取（可用 `REVIEWBENCH_JUDGE_PROVIDER` / `REVIEWBENCH_JUDGE_MODEL` / `REVIEWBENCH_JUDGE_BASE_URL` / `REVIEWBENCH_JUDGE_API_KEY` 覆盖）；模型配置写入隔离的 `work/reviewbench/judge-home/models.json`。官方榜单 judge 是 Claude Sonnet 5，本地用其他模型时分数只作内部口径，报告必须记录实际 judge 模型。
4. 归档报告：
   ```bash
   python scripts/reviewbench_report.py --arm rb-smoke
   ```
   输出 `results/YYYY-MM-DD-reviewbench-<arm>/{summary.json,report.md}`。

说明：ReviewBench 全量 219 PR / 187 仓库，测试集 25 PR；仓库体积较大，建议先 test set 闭环再跑全量。`--jsonl` 等产物命名不涉及本 benchmark；结果口径为 grounded/augmented precision/recall（ReviewBench 官方 scorer）。

## 历史实验数据

### 1. 已归档报告（git 跟踪，随仓复制）

| 目录 | 内容 / 关键文件 | 关键结论 |
|---|---|---|
| `results/2026-12-16-crb-two-arms/` | A/B 两臂报告、`crb-filtered-b-report.md`、`crb-b-vs-filtered-b.md`、`crb-two-arm-comparison.md`、`crb-vs-official-leaderboard.md`、`gt-location-analysis.md`、`gt-local-anchors-v2.json` | CRB 50 PR：A balanced+skip，B precision+noskip，filtered-B 离线去 test；含三判官分数、文件数桶、GT 位置分析、榜单对照 |
| `results/2026-12-16-crb-glm54/` | `crb-glm54-report.md`、`crb-glm54-report-summary.json` | glm-5.4 balanced+noskip，三判官（deepseek-v4-pro / tencent/deepseek-v4.1-flash / qwen3.8-flash） |
| `results/2026-12-17-crb-dsv41/` | `crb-dsv41-report.md`、`crb-dsv41-filtered-offline.md`、`crb-dsv41-report-summary.json` | DeepSeek-v4.1-flash balanced+noskip（单判官 deepseek-v4-pro）+ 离线去 44 条 test 意见重算 |
| `results/2026-12-17-model-output-analysis/` | `model-output-analysis.md` | A/B/GLM/DSV41 四臂产出规模、类别、token、工具调用、与 A 的重合度对比 |
| `results/2026-12-17-aacr-precision-skip-glm54/` | `summary.md`、`summary.json`、`metrics-{main,small69,21plus}-deepseek-v4-pro.json`、`rm02-108-comparison.md` | AACR glm-5.4 precision-skip 108 结果与 RM-02 历史对照 |
| `results/2026-12-19-aacr-tier-dsv41/` | `summary.md`、`summary.json`、`metrics-{precision,balanced,recall}-{main,small69,21plus}-deepseek-v4-pro.json`、`rm02-108-comparison.md`、`aacr-tier-fp-analysis.md`、`aacr-tier-fp-analysis-summary.json` | AACR 三档对照（reviewPriority.mr = precision/balanced/recall，tencent/deepseek-v4.1-flash，skip=true，1 rep，单判官 deepseek-v4-pro 单轮）+ RM-02 历史对照；FP 根因分析：真实但非 GT 51.3% + 同根因文件级漏匹配 22.3%、文件级 judge 与跨文件匹配机制、confidence 校准 |
| `results/2026-12-19-crb-tier-dsv41/` | `crb-tier-{precision,balanced,recall}-report.md`、`crb-tier-*-report-summary.json`、`crb-tier-3arm-comparison.md`、`crb-tier-vs-2026-12-16-two-arms-all.md`、`crb-tier-root-cause-analysis.md`、`crb-tier-root-cause-analysis-summary.json` | CRB 50 PR 三档对照（同模型/同 skip/单判官 deepseek-v4-pro 判一次）：strict/core/all profile + 文件数桶 + 成本 + 历史 DSV41 对照 + 与 2026-12-16 两臂的 all profile 两次对照；根因分析：FP 性质分类（约 70% 为 valid_not_in_golden）、置信度/仿真、过程证据、`reviews_all` vs `reviews_eval` 口径对比 |
| `results/2026-12-22-crb-salience-1a-1b/` | `crb-salience-1a-1b-report.md`、`crb-salience-1a-1b-summary.json` | CRB balanced prompt-only 实验 1A/1B（`limits.priorityExperiment = salience-1a / salience-1b`，tencent/deepseek-v4.1-flash，skip=true，单判官 deepseek-v4-pro）：1A 高信号+confidence 刻度+同根因合并（core P48.1/R47.5/F2 47.6）；1B 放宽门槛并取消 <0.5 硬抑制（core P37.2/R54.4/F2 49.8）；均未超 baseline F2 51.6，含 token/判分完整性归档 |
| `results/2026-12-22-crb-precision-confidence/` | `crb-precision-confidence-report.md`、`crb-precision-confidence-summary.json` | CRB precision 单变量实验 `precision-confidence`（只替换 confidence 概念/刻度，无高信号门槛/无同根因合并，tencent/deepseek-v4.1-flash，skip=true，单判官 deepseek-v4-pro）：TP/FN 不变、FP 202→237、core P31.5→28.2/R58.9/F1 41.1→38.1/F2 50.2→48.3，token 43.83M→49.23M（+12.3%）；新刻度分数通胀且校准变差（AUC .760→.746、0.8+行精度 73%→50%），离线阈值重放 best core F2 49.7 低于基线；含置信度分布/校准/阈值对照与判分完整性 |
| `results/2026-12-22-reviewbench-rb-smoke-chronicle/` | `report.md`、`summary.json` | ReviewBench 冒烟（1 个 1000+ 行 PR：`mheuss/chronicle#14`，1529 变更行 / 14 文件 / Rust；review-pi 3 片，9 findings；judge deepseek-v4-pro 单轮）：Grounded P/R 0.0/0.0（2 条匹配到 golden FP），Augmented P/R 77.8/41.2，Augmented F1 53.8；非榜单口径 |
| `results/2026-12-23-aacr-p-phase6-refute/` | `aacr-p-phase6-refute-report.md`、`aacr-p-phase6-refute-summary.json`、`metrics-phase6-refute-{main,small69}-deepseek-v4-pro.json` | AACR-Bench v2 precision 补测 `phase6-refute-ranked` + `findingSelection=shadow`（tencent/deepseek-v4.1-flash，skip=true，单判官 deepseek-v4-pro 单轮）：108 口径 P 40.4→41.8 / R 28.0→29.0 / Balanced 33.0→34.2，findings 436→431，token 70.52M→76.17M（+8.0%）；main 38.7/27.3/32.0、small69 45.3/30.7/36.6；含 429 重试补齐与 shadow/verification 审计 |
| `results/2026-12-25-aacr-p-phase6-refute-calibrated/` | `aacr-p-phase6-refute-calibrated-report.md`、`aacr-p-phase6-refute-calibrated-summary.json`、`metrics-calibrated-{main,small69}-deepseek-v4-pro.json` | AACR-Bench v2 precision 独立集验证（`phase6-refute-ranked` + 校准 shadow `minSalience=0.30` + `dropReasonCodes=["duplicate_root_cause"]`）：108 口径 42.2/29.4/34.7（相对基线 +1.8/+1.4/+1.7pp；findings 429；token 74.23M +5.3%）；shadow 离线重算会丢 25 命中/30 GT、Balanced −2.4pp，**不能 enforce**；main 38.8/28.2/32.7、small69 46.0/30.7/36.8 |
| `results/2026-12-25-aacr-b-phase6-refute-aacrcal/` | `aacr-b-phase6-refute-aacrcal-report.md`、`aacr-b-phase6-refute-aacrcal-summary.json`、`metrics-aacrcal-{main,small69}-deepseek-v4-pro.json` | AACR-Bench v2 balanced（B 档）`phase6-refute-ranked` + AACR P 最优条件 shadow `{duplicate_root_cause:0.30, low_salience:0.22, style_nit:0.28}`（判官 deepseek-v4-pro 单轮）：108 口径 35.4/29.1/32.0（findings 506，token 76.82M），低于 B 档基线 38.3/34.2/36.1 与 P 档 phase6 42.2/29.4/34.7；shadow 丢 19 条中 7 命中/7 GT、Balanced −0.7pp，**P 档阈值不迁移到 B 档，不能 enforce**；main 31.6/25.5/28.2、small69 39.1/32.8/35.7 |
| `results/2026-12-26-aacr-p-default-shadow/` | `aacr-p-default-shadow-report.md`、`aacr-p-default-shadow-summary.json`、`metrics-defaultshadow-{main,small69}-deepseek-v4-pro.json` | AACR-Bench v2 precision 独立生成验证产品默认四码条件阈值（`phase6-refute-ranked` + shadow `{duplicate_root_cause:0.30, low_salience:0.22, style_nit:0.28, generic_advice:0.35}`；review-pi `25a2e50`，tencent/deepseek-v4.1-flash，生成/判分并发 5，单判官 deepseek-v4-pro 单轮）：官方 `reviews_all` 108 口径 42.15/30.47/35.37（findings 446，token 72.56M；相对基线 +1.75/+2.47/+2.37pp）；main 39.21/28.15/32.77、small69 45.21/32.84/38.04；shadow 离线重算（不重跑 judge / 近似口径）丢 19 条中 10 命中/11 GT，`reviews_eval` 口径 Balanced 33.62→32.59，`generic_advice<0.35` 丢的 4 条全部命中，**四码默认阈值未通过验证** |
| `results/2026-12-26-aacr-tier-default/` | `aacr-tier-default-report.md`、`aacr-tier-default-summary.json`、`metrics-{balanced,recall}-{main,small69}-deepseek-v4-pro.json` | AACR-Bench v2 balanced / recall 两档在产品默认参数下的补测（阶段六开启、选择层 enforce 且阈值为空、`confidence.min=0`、不抑制 genericReview；review-pi `a834425`，tencent/deepseek-v4.1-flash，生成/判分并发 5，单判官 deepseek-v4-pro 单轮）：balanced 108 口径 37.60/30.18/33.48（findings 500，token 91.65M；基线 38.3/34.2/36.1，Balanced −2.6，与 12-25 的 35.4/29.1/32.0 方向一致）；recall 34.46/39.94/37.00（findings 708，token 76.94M；基线 33.5/37.6/35.4，Balanced +1.6，单轮）；默认参数下三档排序为 recall > precision（42.15/30.47/35.37）> balanced；balanced 与 precision 命中数相同（188）但多 54 条意见；同分支同日 balanced 关闭阶段六的对照为 39.93/34.47/37.00（findings 541，token 72.27M，与 12-19 基线 38.3/34.2/36.1 相当），即 balanced 档的回退来自阶段六（Balanced −3.5、召回 −4.3），metrics 另存 `metrics-balanced-nophase6-{main,small69}-deepseek-v4-pro.json`；recall 档第二轮（并发 2，同配置）34.54/38.17/36.26（findings 689，token 83.29M；对基线 +1.0/+0.6/+0.9），两轮均为正向，metrics 另存 `metrics-recall-round2-{main,small69}-deepseek-v4-pro.json` |
| `results/2026-12-23-crb-r-phase6-refute/` | `crb-r-phase6-refute-report.md`、`crb-r-phase6-refute-summary.json`、`evaluations-deepseek-v4-pro.json` | CRB recall 50 PR `phase6-refute-ranked` + `findingSelection=shadow`（tencent/deepseek-v4.1-flash，skip=true，单判官 deepseek-v4-pro）：core 22.9/68.4/34.3/49.0 → 22.6/63.3/33.3/46.5（P −0.3 / R −5.1 / F2 −2.5pp，明显回退）；findings 515→490，token 43.86M→48.55M（+10.7%），均时 214.9→296.8s；522 条 verdict 中 hard pass=false 24，shadow 丢 51（不影响官方） |
| `results/2026-12-27-crb-r-phase6-refute-r2/` | `crb-r-phase6-refute-r2-report.md`、`crb-r-phase6-refute-r2-summary.json`、`evaluations-deepseek-v4-pro.json` | CRB recall 档在当前代码（review-pi `27c7216`）上显式开启阶段六的复核轮（`phase6-refute-ranked` + 选择层 enforce 空阈值；tencent/deepseek-v4.1-flash，生成并发 4，单判官 deepseek-v4-pro）：strict 22.5/69.8/F2 49.1、core 24.3/67.7/F2 49.9、all 25.6/66.5/F2 50.4；findings 514，token 53.15M。12-23 的回退未复现（core F2 对基线 +0.9、对 12-23 +3.4，TP 107 对 100） |
| `results/2026-12-29-crb-precision-neutral/` | `crb-precision-neutral-report.md`、`crb-precision-neutral-summary.json`、`evaluations-deepseek-v4-pro.json` | CRB offline 50 PR · precision neutral（neutral 配置 + OCR 同步语言清单 + repair 开，CRB 口径放宽 boundary/mrSkip=null、maxShards=40、maxFilesPerShardLite=10；tencent/deepseek-v4.1-flash 并发 5，单判官 deepseek-v4-pro）：strict 21.8/68.3/F2 47.9、core 23.3/65.2/F2 47.9、all 24.8/64.7/F2 49.0；501 findings，44.90M token，均时 200s；相对 12-19 precision 基线 strict F2 −3.0 / core −2.3 / all +0.1（召回 +6.3、精确率 −8.2 core），基线为旧代码口径非单变量对照 |
| `results/2026-12-29-crb-precision-neutral-style-nit-conf055/` | `crb-precision-neutral-style-nit-conf055-report.md`、`crb-precision-neutral-style-nit-conf055-summary.json`、`evaluations-deepseek-v4-pro.json` | CRB offline 50 PR · precision neutral + `findingSelection.dropReasonCodes=["style_nit"]` + `confidence.min=0.55` 实际过滤重跑（其余同 CRB neutral：repair 开、boundary/mrSkip=null、maxShards=40、maxFilesPerShardLite=10；tencent/deepseek-v4.1-flash 并发 5，单判官 deepseek-v4-pro）：strict 30.7/67.6/F2 54.5、core 32.3/63.9/F2 53.4、all 33.1/60.7/F2 52.0；335 findings，46.27M token，均时 197s；相对 CRB neutral 基线（strict/core/all F2 47.9/47.9/49.0）strict +6.6 / core +5.5 / all +3.0；离线近似复算预测 strict 52.4 / core 52.0 / all 51.1，方向一致且实际更高；离线过滤与 AACR 复核见 `.scratch/exp-review-quality/research/20261229-crb-neutral-filter-analysis.md` |
| `results/2026-12-31-crb-neutral-noskip-3rounds/` | `crb-precision-neutral-noskip-3rounds-report.md`、`crb-precision-neutral-noskip-3rounds-summary.json`、`crb-precision-neutral-noskip-r{1,2,3}-{report.md,summary.json}`、`evaluations-deepseek-v4-pro-r{1,2,3}.json`、`crb-noskip-confidence-sweep.{md,json,py}` | CRB offline 50 PR · precision neutral + `testFiles.skip=false`（其余同 `crb-precision-neutral-dsv41`：repair 开、mrSkip=null、maxShards=40；tencent/deepseek-v4.1-flash 并发 5，单判官 deepseek-v4-pro）连续三轮：strict F2 48.2/43.9/52.0（均 48.0）、core 50.5/46.9/54.4（均 50.6）、all 50.6/48.3/55.0（均 51.3，P/R 23.4/73.0）；findings 585/573/577（均 578.3，测试路径 92/91/89），token 45.96/45.83/46.96M（均 46.25M，+3.0%），均时 219s；相对上一轮 skip=true 单轮（strict/core/all F2 47.9/47.9/49.0，501 findings，44.90M，200s）均值 +0.1/+2.7/+2.3pp，但三轮 strict F2 极差 8.1pp、r2 低于 skip 基线；50/50 ok、skip=0、judge 错误 0；离线置信度扫描（不重跑 judge / 近似口径）最优 conf>=0.50 仅 core F2 51.0（+0.4pp），conf>=0.55 +0.3pp 且 findings −20% |
| `results/2026-12-27-aacr-v21-full-precision/` | `aacr-v21-full-precision-report.md`、`aacr-v21-full-precision-summary.json`、`metrics-v21-full-precision-deepseek-v4-pro.json` | AACR-Bench **v2.1 全量** 148 PR · precision 档 · 产品默认参数（review-pi `27c7216`，tencent/deepseek-v4.1-flash，单判官 deepseek-v4-pro 单轮）：138 ok / 1 skipped / 9 failed（7 个提交上游已不存在，2 个下载失败）；官方汇总（未运行的 PR 按 0 输出计）36.10/24.60/29.30；离线重算可运行的 139 个 PR 为 36.07/26.34/30.45，其中与旧 108 重合的 106 个为 38.41/28.23/32.54、新增的 33 个为 28.10/20.00/23.37；同一批 106 个 PR 上，12-26 那轮生成结果按 v2.1 参考意见重新判分为 39.73/31.29/35.01（两轮相差 2.5 个 Balanced 点） |
| `results/2026-12-28-aacr-v21-ocr/` | `aacr-v21-ocr-report.md`、`aacr-v21-ocr-summary.json`、`metrics-ocr-v1.14.13-deepseek-v4-pro.json` | 默认评测集（v2.1 可运行子集 139 PR）上的最新版 OCR 对照：open-code-review v1.14.13，同模型同判官（tencent/deepseek-v4.1-flash，deepseek-v4-pro 单轮）——OCR 32.73/33.29/33.01（721 条意见，覆盖 268/805），review-pi（12-27 轮）36.07/26.34/30.45（535 条，212/805）；OCR 召回高 6.9、review-pi 精确率高 3.3，差距主要来自新增的 33 个较大 PR（31.14 对 23.37） |
| `results/2026-12-28-aacr-v21-coverage-repair/` | `aacr-v21-coverage-repair-report.md`、`aacr-v21-coverage-repair-summary.json`、`metrics-crepair-deepseek-v4-pro.json` | 默认评测集（v2.1 可运行子集 139 PR）precision 档 + 覆盖补漏开（`limits.coverage.repair.enabled=true`，其余同 `aacr-v21-default-precision-dsv41`；review-pi `27c7216`，tencent/deepseek-v4.1-flash，生成并发 5，单判官 deepseek-v4-pro 单轮）：138 ok / 1 skipped；34.80/30.43/32.47（638 条意见，222 命中，覆盖 245/805；token 116.01M，均时 228s），对照 12-27 默认档 36.07/26.34/30.45（P −1.3、R +4.1、B +2.0）与同集合 OCR 32.73/33.29/33.01（B −0.5）；补漏 707 请求 / 1663 hunk / 候选 319 / 采纳 54 / 输出 0.33M token，最终补漏意见 54 条（`findingSelection.unverifiedItems`；12 命中、13 GT，其中 C++ 17 条 6 命中 6 GT），主检视 584 条（210 命中、232 GT）；按语言 C++/TS/Rust/Python 仍落后 OCR（ΔB −5.9/−7.1/−4.4/−3.7），JavaScript 打平，Go/Java/C/PHP/C# 领先 |
| `results/2026-12-28-aacr-v21-cpp-prompt-ablation/` | `aacr-v21-cpp-prompt-ablation-report.md`、`aacr-v21-cpp-prompt-ablation-summary.json`、`metrics-broad-deepseek-v4-pro.json`、`metrics-neutral-deepseek-v4-pro.json` | AACR v2.1 **C++ 子集**（24 PR / 180 GT）提示词消融（review-pi `27c7216` + 未提交的 OCR 同步中文 C++ 清单 + P 档范围口径实验；tencent/deepseek-v4.1-flash 生成并发 5，deepseek-v4-pro 单轮；其余配置同覆盖补漏轮，repair 开启）：round1 broad（正面列举允许类别 + 清单鼓励前言）253 条 / 64 命中 / 71 GT，P 25.3 / R 39.4 / B 30.8（token 27.73M、均时 343.9s）；round2 neutral（只去掉禁止与硬性失败场景门槛、不正面列举鼓励）205 条 / 60 命中 / 65 GT，P 29.3 / R 36.1 / B **32.3**（token 25.94M、均时 306.1s）；对照 12-28 覆盖补漏轮 C++ 26.7/21.1/23.6 与 OCR 28.5/30.6/29.5；neutral 相对补漏 R +15.0、B +8.7，相对 OCR P +0.8、R +5.5、B +2.8；单轮、C++ 180 GT 噪声需复测 |
| `results/2026-12-29-aacr-v21-neutral-language-full/` | `aacr-v21-neutral-language-full-report.md`、`aacr-v21-neutral-language-full-summary.json`、`metrics-full-r1-deepseek-v4-pro.json`、`metrics-full-r2-deepseek-v4-pro.json`、`metrics-norepair-deepseek-v4-pro.json` | AACR v2.1 默认评测集（139 PR / 805 GT）· `precision-neutral-scope` + OCR 同步中文清单（TS/Python/Go/Java 同步，新增 Rust；repair 开启，review-pi `0586a10`，tencent/deepseek-v4.1-flash，并发 5，单判官 deepseek-v4-pro 单轮）：10 语言子集拼接 32.62/39.63/35.78（889 条/290 命中/319 GT，token 104.42M）；完整单轮两次 31.75/38.76/34.90（904/287/312，106.71M，均时 217.4s）与 32.18/38.63/35.11（867/279/311，108.58M，均时 186.7s）；三次 B 极差 0.9、完整两轮差 0.2（逐 PR 生成数相同仅 43/139），均高于同集合 OCR 32.73/33.29/33.01（189.79M）；同配置 repair 关 30.84/34.66/32.64（814/251/279，104.25M），repair 开相对关 B +2.5、token +4.2%；分语言 C++/TS/Rust/C 较补漏提升，Go −2.7、Python 持平，TS/Python 仍落后 OCR 1.9/3.7；离线过滤复核仅 `style_nit` +0.2 B（噪声内），其余阈值/截断均降 B |
| `results/2026-12-29-aacr-v21-tool-window/` | `aacr-v21-tool-window-report.md`、`aacr-v21-tool-window-summary.json`、`metrics-r3-tool-window-deepseek-v4-pro.json` | AACR v2.1 默认评测集（139 PR / 805 GT）· 工具输出边界修复 1（`get_file` 单行 2048 上限 + `search_code` 长行围绕首个命中 200 字符窗口；review-pi `8bce38e`，其余同 neutral full r2 配置，tencent/deepseek-v4.1-flash，并发 5，单判官 deepseek-v4-pro 单轮）：32.1/38.6/35.1（873 条/280 命中/311 GT，token 106.86M，均时 195.4s），对照 r2 32.2/38.6/35.1（867/279/311，108.58M，186.7s）；工具调用 −4.4%、工具结果字符 −5.5%、总 token −1.6%；上下文 p50/p90 改善但尾部离群 `valkey@8b2137d` max 229k（r2 128.7k），需 RQ-19 软收敛/离群保护 |
| `results/2026-12-29-aacr-v21-file-coverage-promptfix/` | `aacr-v21-file-coverage-promptfix-report.md`、`aacr-v21-file-coverage-promptfix-summary.json`、`metrics-stitched-139-deepseek-v4-pro.json`、`metrics-target10-{checkpoint-r5,coverage-r6,coverage-r6-r2,promptfix}-deepseek-v4-pro.json` | AACR v2.1 默认评测集（139 PR / 805 GT）· 软检查点 + 逐文件 `fileCoverage=enforce` + 方向 2 提示词收紧（review-pi `fd43eca` + `060382d`，tencent/deepseek-v4.1-flash 并发 5，单判官 deepseek-v4-pro 单轮）：target10（10 PR / 94 GT）R5 24.5/28.7/26.4 → R6 25.0/25.5/25.2 → 同配置 R6-r2 30.2/30.9/30.5 → promptfix 25.5/33.0/28.8（同配置两轮 B 差 5.3pp；skipped 10/14→0、unknown 15/12→8）；target10 promptfix + rest129 拼接完整 139（138 ok / 1 skipped）未过滤 31.3/36.0/33.5（855 条/268 命中/290 GT，87.96M token，工具调用 5257，均时 199.9s），相对 R4 工具窗口 token −17.7%、工具 −17.5%、B −1.6；2100 hunk 中 not-reached 416（19.8%，83/138 任务），`fileCoverage` 138/138 有回执（初始缺失 33、重试 10、终缺 0、skipped 0、unknown 8、duplicate 6），补漏 620 请求/1501 hunk/覆盖 1085（1043 no-issue + 42 采纳）/输出 282k token；离线不重跑 judge 按生产默认过滤：仅 conf≥0.55 33.5/29.7/31.5、仅 generic 37.3/29.1/32.7、conf≥0.55+generic 40.1/25.1/30.9（低于 OCR 33.0）；未过滤 B 33.5 略高于 OCR 33.0；`fileCoverage` 与软检查点默认仍 off |
| `results/2026-12-30-aacr-v21-official-flash-3rounds/` | `aacr-v21-official-flash-3rounds-report.md`、`aacr-v21-official-flash-3rounds-summary.json`、`metrics-round-{1,2,3}-{filtered,unfiltered}-deepseek-v4-pro.json`、`offline-no-test-full-139-analysis.md`、`offline-no-test-9langs-analysis.md` | AACR v2.1 默认评测集（139 PR / 805 GT）· DeepSeek 官方接口 `https://api.deepseek.com`，生成 `deepseek-flash`、判官 `deepseek-v4-pro` 单轮，并发 5；产品默认 + `confidence.min=0.55` + `testFiles.skip=true` + `mrSkip.maxFiles=200/maxChangedLines=60000` + `contextWindow=200000` + 软检查点 4/8/24/1 + `coverage.repair.enabled=true` + `fileCoverage=off`；连续三轮“生成→judge”（均 138 ok / 1 skipped / 0 failed）：过滤后 692/677/645 条，P/R/B 31.1/29.7/30.4、34.3/31.6/32.9、34.1/30.1/32.0（均 B 31.7）；对 607 条 `min_confidence` 丢弃项从 session 恢复后仅增量补判 418 条（189 条无参考文件），不过滤 874/874/873 条，P/R/B 30.3/36.1/33.0、31.6/37.0/34.1、32.1/38.3/34.9（均 B **34.0**，R +6.7pp、P −1.8pp），轮次 B 极差 1.9pp；成本不变（均 82.08M token、4992 tools、108.4s）；阈值扫描无优于不过滤的阈值（0.5 约 B 33.4、0.55 31.7），产品默认据此由 0.55 改为 0.5（ADR-0157 修订）；相对 OCR（33.0 / 189.79M / 9174 tools / 218.6s）B +1.0pp、token 43%；相对 promptfix（33.5 / 87.96M）B +0.5pp、token −6.7%；分语言稳定性见报告（最稳 typescript/java/cpp，波动最大 csharp/rust/go；rust/python/typescript 仍落后 OCR） |
| `results/2026-12-30-aacr-v21-target12-stability/` | `aacr-v21-target12-stability-comparison-all.md`、`aacr-v21-target12-stability-comparison-all.json`、`aacr-v21-target12-stability-comparison.{md,csv}`、`aacr-v21-target12-stability-session-analysis-p0.md`、`metrics-gateway-r{1,2,3}.json`、`metrics-gateway-r{1,2,3}-unfiltered.json`、`metrics-ocr-r{1,2,3}.json`、`metrics-repair12-{original,rejudge}.json`、`metrics-receipt.json`、`summary-target12-stability-unfiltered.json` | AACR v2.1 target12（12 PR / 144 GT）稳定性与 OCR 对照：A 网关 `tencent/deepseek-v4.1-flash` 三轮 B 30.0/29.1/31.4（均值 30.2，P/R 32.4/28.2，sd 1.12pp），官方 flash target12 三轮均值 B 30.8（29.3/31.3/31.8），OCR v1.15.6 单轮 B 34.7（P32.3/R37.5，token 55.07M vs A 20.94M）；receipt 单轮 B 38.9 不可复现，repair12 重判后 B 33.3（原判 27.9 因 18 条 judge Connection error）；A 三轮覆盖 GT 交集 27 / 并集 58；离线关闭置信度过滤增量补判均值 B 30.2→30.8（+0.6pp，P −1.9 / R +2.8） |
| `results/2026-12-30-aacr-v21-gateway-full139-nofilter/` | `gateway-full139-nofilter-3rounds-report.md`、`metrics-round-{1,2,3}-deepseek-v4-pro.json`、`meta.json`、`gateway-full139-rust-python-session-analysis-r1r2.md`、`aacr-full139-confidence-sweep.{md,json,py}` | AACR v2.1 默认评测集（139 PR / 805 GT）· 网关 `tencent/deepseek-v4.1-flash`、判官 `deepseek-v4-pro` 单轮，并发 5；A 目标12配置 + `confidence.min=0` + `testFiles.skip=true`（含 testdata 跳过修复，commit `540c186`）；连续三轮“生成→judge”（均 138 ok / 1 skipped / 0 failed）：P/R/B 32.8/37.9/35.1、34.1/39.5/36.6、31.7/37.0/34.1，均值 **32.9/38.1/35.3**（836 条/274.7 命中/307 GT；B 极差 2.5pp）；均 token 85.69M、tools 5067.7、均时 179.0s；相对 OCR 全量 139 基线（33.0 / 189.79M / 9174 tools / 218.6s）B +2.3pp、token −54.9%、tools −44.8%、均时 −18.1%；相对官方 flash 三轮 filtered B 31.7（+3.6pp）、unfiltered 34.0（+1.3pp）；离线置信度扫描（不重跑 judge，generated_comments 与 review_output 精确 1:1 映射）：不过滤 B 35.3 最高，conf>=0.50 34.2（−1.1pp）、>=0.55 31.9（−3.4pp），不应开启置信度过滤 |
| `results/2027-01-01-rq27-mech12-smoke/` | `README.md`、`rq27-smoke-analysis.{md,json}`、`rq27-offline-planner-validation.{md,json}`、`metrics-{off,on,cc-candidates}.json` | RQ-27 candidate completeness mech12（12 PR / 148 GT，机制富集诊断集）同构建 off/on 单轮（tencent/deepseek-v4.1-flash，生成并发6，deepseek-v4-pro judge 0 error）：off 36.36/27.70/31.45（110/40/41），on 41.73/39.86/40.78（127/53/59）；**固定同一 on 输出移除 CC** 为 40.34/35.81/37.94（119/48/53），CC 净增 P +1.40/R +4.05/B +2.84pp、5 新命中/6 独有 GT；26 CC 请求2失败、18 raw candidates、8 accepted/4 PR、10 verifier-rejected、0 duplicate，CC-only accepted P62.5%、rejected P30.0%；CC 92,061 token=on run 0.97%，五工程门全过。off/on 独立生成且主基线噪声大，不外推全量，默认 off，待 full139 三轮 |
| `results/2027-01-01-rq27-full139-validation/` | `README.md`、`final-analysis.{md,json}`、`round-{1..6}-*.md/json`、`metrics-cc-r{1,2,3}.json` | RQ-27 full139 on/off 交替三轮（on r1→off r1…，review10并发、内存恢复后9，judge 0 error）：on pooled P30.35/R39.38/B34.28（957.7 findings/轮），off 32.42/39.26/35.51（890.3）；on−off P−2.07/R+0.12/B−1.23pp，P bootstrap CI[−3.49,−0.65]，不支持默认开启。**固定 on 输出 CC** ΔR+1.65/ΔB+0.53pp（CI均正）、ΔP CI跨0，16/14/10独有GT，CC 0.793M/轮=0.87%；accepted CC-only P38.7%，rejected26.3%。on稳定核心201/off206、并集439/427，稳定性未改善。实现/验证完成但默认off，后续增量选择RQ-29、验证器RQ-11 |
| `results/2026-12-23-crb-p-phase6-refute-small12/` | `crb-p-phase6-refute-small12-report.md`、`crb-p-phase6-refute-small12-summary.json`、`evaluations-deepseek-v4-pro.json` | CRB precision 分层小样本 12 PR（4 后置拦截 + 4 token 异常 + 2 保留未匹配 + 2 对照）带 verdict 持久化的 `phase6-refute-ranked` + shadow：同 12 PR core 基线 30.6/68.4/42.3/54.9 → 34.1/76.3/47.2/61.2（+3.5/+7.9/+4.9/+6.3pp），但全量 P 同子集仅 26.8/57.9/36.7/47.0（采样方差大，不外推）；findings 95、token 12.48M、verdict 107、shadow 丢 3 |

### 2. CRB 历史成绩速查

口径：官方 judge 管线、`all` profile、F2（β=2）；除注明外判官为 `deepseek-v4-pro` 单判官。

| 实验 | 生成模型 / 配置 | P | R | F1 | F2 | 备注 |
|---|---|---:|---:|---:|---:|---|
| A | deepseek-v4-flash · balanced + skip=true | 31.8 | 61.8 | 42.0 | 52.0 | 三判官 all F2 50.9–52.1；366 findings |
| B | deepseek-v4-flash · precision + skip=false | 34.5 | 57.2 | 43.0 | 50.6 | 三判官 all F2 50.6–53.1；323 findings（23 test） |
| filtered-B | 同 B，判分前离线去 test 路径意见（323→300） | 36.0 | 56.6 | 44.0 | 50.8 | hy4 all F2 47.5 / MiniMax 51.0 |
| GLM-5.4 CRB | tencent/glm-5.4 · balanced + skip=false | 25.5 | 56.6 | 35.1 | 45.5 | 403 findings（32 test），27.76M tokens；另两判官 all F2 47.0 / 45.7 |
| DSV41 CRB | tencent/deepseek-v4.1-flash · balanced + skip=false | 26.9 | 63.6 | 37.8 | 50.0 | strict F2 50.5 / core 51.1；447 findings（44 test），57.09M tokens |
| DSV41 filtered | 同 DSV41，离线去 44 条 test 意见 | 27.7 | 59.0 | 37.7 | 48.1 | 去 test 意见后 P +0.8pp、R −4.6pp、F2 −1.9pp |
| CRB tier precision（skip） | tencent/deepseek-v4.1-flash · precision + skip=true | 32.4 | 56.1 | 41.1 | 48.9 | 334 findings，43.8M tokens；strict F2 50.9 / core 50.2；单判官 deepseek-v4-pro |
| CRB tier balanced（skip） | tencent/deepseek-v4.1-flash · balanced + skip=true | 28.4 | 62.4 | 39.1 | 50.4 | 409 findings，41.8M tokens；strict F2 51.5 / core 51.6；三 profile F2 最高 |
| CRB tier recall（skip） | tencent/deepseek-v4.1-flash · recall + skip=true | 23.7 | 65.3 | 34.8 | 48.4 | 515 findings，43.9M tokens；strict F2 48.6 / core 49.0 |
| CRB precision neutral（skip，repair on） | tencent/deepseek-v4.1-flash · precision + `precision-neutral-scope` + OCR 同步语言清单 + repair 开 | 24.8 | 64.7 | 35.8 | 49.0 | 501 findings，44.90M tokens；strict F2 47.9 / core F2 47.9；单判官 deepseek-v4-pro；12-19 precision 基线 strict 50.9 / core 50.2 / all 48.9 |
| CRB precision neutral + drop style_nit + conf0.55（skip，repair on） | tencent/deepseek-v4.1-flash · precision neutral + `dropReasonCodes=["style_nit"]` + `confidence.min=0.55` + repair 开 | 33.1 | 60.7 | 42.9 | 52.0 | 335 findings，46.27M tokens；strict F2 54.5 / core F2 53.4；单判官 deepseek-v4-pro；实际过滤重跑，高于离线预测（core 52.0） |

- 榜单参考：官方 Overall=F2；A/B 的 F2 中位约 52.1/51.0，按 F2 约在官方榜单 #9–#12 区间（但数据是 50 PR 子集、判官不同，不能直接横比）。详见 `crb-vs-official-leaderboard.md`。
- GT 位置分析：173 条 golden 中测试文件相关约 11 条（6.4%），72.3% 代码 token 在 diff 变更/上下文行内。详见 `gt-location-analysis.md`。

### 3. AACR-Bench v2 历史（108 口径）

108 = main 39（`iterF91-108-c14def.jsonl`）+ small69 69（`iterF91-108-small69.jsonl`）。判官均为 `deepseek-v4-pro` 单判官，单轮文件级语义匹配。

| 实验 | 模型 | 说明 | P | R | B | 生成意见 | 覆盖 GT / 676 |
|---|---|---|---:|---:|---:|---:|---:|
| RM-02 precision | deepseek-v4.1-flash | 3 reps 均值（主集 3 rep × 同一 small69） | 35.0 | 29.5 | 32.0 | 515 | 200 |
| RM-02 balanced | deepseek-v4.1-flash | 3 reps 均值 | 33.8 | 35.4 | 34.6 | 633 | 239 |
| RM-02 recall | deepseek-v4.1-flash | 3 reps 均值 | 26.5 | 39.2 | 31.6 | 906 | 265 |
| RM-02 combo | deepseek-v4.1-flash | 3 reps 均值 | 27.8 | 40.7 | 33.0 | 902 | 275 |
| RM-02 precision-skip | deepseek-v4.1-flash | 3 reps 均值 | 42.0 | 28.3 | 33.8 | 420 | 191 |
| RM-02 precision-skip | zhipu/glm-5.4 | 1 rep | 42.7 | 24.3 | 30.9 | 370 | 164 |
| 2026-12-19 tier precision | tencent/deepseek-v4.1-flash | 1 rep，skip=true，三臂只差 `reviewPriority.mr`（基线 `fix/0.8-stability`） | 40.4 | 28.0 | 33.0 | 436 | 189 |
| 2026-12-19 tier balanced | tencent/deepseek-v4.1-flash | 1 rep，skip=true | 38.3 | 34.2 | 36.1 | 548 | 231 |
| 2026-12-19 tier recall | tencent/deepseek-v4.1-flash | 1 rep，skip=true | 33.5 | 37.6 | 35.4 | 693 | 254 |
| 2026-12-25 tier balanced + phase6 | tencent/deepseek-v4.1-flash | 1 rep，skip=true，`reviewPriority.mr=balanced` + `phase6-refute-ranked` + AACR 条件 shadow（不生效） | 35.4 | 29.1 | 32.0 | 506 | 197 |

glm-5.4 precision-skip 分集：main 39 条 / 190 findings → P39.5 / R23.5 / B29.5；small69 69 条 / 180 → P46.1 / R25.1 / B32.5；21plus 专项 4 条 / 29 → P51.7 / R30.2 / B38.1。

2026-12-19 三档对照分集（tencent 路由，skip=true）见 `results/2026-12-19-aacr-tier-dsv41/summary.md`；同 skip 口径的历史对照臂为 RM-02 precision-skip（42.0 / 28.3 / 33.8）。

**`reviews_all` vs `reviews_eval` 离线对比**（不重跑 judge，仅按现有逐条匹配结果过滤到 `reviews_eval` 子集后重新去重）：

| 实验 | all P/R/B | eval P/R/B | B 变化 |
|---|---|---|---:|
| RM-02 precision | 35.0 / 29.5 / 32.0 | 38.0 / 25.0 / 30.2 | -1.8pp |
| RM-02 balanced | 33.8 / 35.4 / 34.6 | 37.6 / 30.9 / 33.9 | -0.7pp |
| RM-02 recall | 26.5 / 39.2 / 31.6 | 35.6 / 33.6 / 34.5 | +2.9pp |
| RM-02 combo | 27.8 / 40.7 / 33.0 | 37.0 / 35.6 / 36.2 | +3.2pp |
| RM-02 precision-skip | 42.0 / 28.3 / 33.8 | 42.5 / 25.7 / 32.0 | -1.8pp |
| glm-5.4 precision-skip | 42.7 / 24.3 / 30.9 | 42.0 / 22.5 / 29.3 | -1.6pp |

结论：`reviews_eval` 主要滤掉补漏/泛化类意见；低输出高精度实验（precision / precision-skip）会因被滤掉的意见里有真实命中而略降，高输出的 recall/combo 会因大量 FP 被滤掉而上升。

### 4. 本机原始产物（`work/`，gitignored；新机器 clone 不会有）

- CRB 原始生成 / 官方 stage：
  - `work/arms/a-balanced-noskip-glm54/`
  - `work/arms/a-balanced-noskip-dsv41/`
  - `work/official-a-glm54/`、`work/official-a-dsv41/`
  - 2026-12-19 CRB 三档对照：`work/arms/tier-{precision,balanced,recall}/`、`work/official-tier-{precision,balanced,recall}/`（生成 1 rep + 单判官 deepseek-v4-pro 一次判分）
  - 两臂 A/B 的原始 run 产物未保留在本机 `work/`，历史数据以 `results/2026-12-16-crb-two-arms/` 报告和 summary 为准。
- AACR：
  - `work/aacr/results/iterF91-108/reviewpi/20261217-rm02-precision-skip-glm54-{main,small69,21plus}/`
  - `work/aacr/results/iterF91-108/reviewpi/20261219-tier-{precision,balanced,recall}-dsv41-{main,small69,21plus}/`（2026-12-19 三档对照，9 个 run；生成 1 rep + 单轮判分）
  - 每个 run 下：`<safe_id>.json`（给 judge 的结果）、`metrics_claude_*.json`（逐条匹配明细）、`.reviewpi/tasks/<safe_id>/runs/reviews_all.json` / `reviews_eval.json`、`.reviewpi/tasks/<safe_id>/audit/*.json`、`.reviewpi/diff/`。
  - `work/configs/` 下是已渲染的运行配置（含 key，勿提交）。

### 5. 外部历史数据（不在本仓，需本机已有对应目录）

AACR 早期实验保留在外部 `D:\Project\bench\aacr-bench\evaluation\results\iterF91-108\reviewpi\`：

- `20261214-rm02-{precision,balanced,recall,combo,precision-skip}-rep{1,2,3}`：RM-02 主集 39 的 3 reps
- `20261214-rm02-small-{precision,balanced,recall,combo,precision-skip}`：RM-02 small69
- `20261215-rm02-21plus-*-rep1`：RM-02 21+ 专项
- `20261214-s09loose-*`、`20261214-s09strict-drift`、`20261210-*`、`20261207-p-strict-full108`、`20261208-defaults-108*`、`20261130-*`、`20261201-*`、`20261202-c14-*` 等更早的 108 / 39 / 小集实验。
- 每个实验目录下通常按 `judge-deepseek-v4-pro/`、`judge-glm-5.3-flash/`、`judge-MiniMax-M3.1-Flash/` 或 `judge-qwen3.8-flash/` 分判官保存 `metrics_claude_*.json`；任务产物在 `.reviewpi/tasks/`。注意：20261214 RM-02 及之后的任务有 `reviews_eval.json`；更早的 20261130/1201/1207/1208 任务没有 `reviews_eval.json`，只能读 `reviews_all.json` / 已有 metrics。
- 其他外部参考目录：
  - `D:\Project\bench\aacr-bench\evaluation\repo`：AACR 仓库 clone 缓存（可作 `--repo-dir`）
  - `D:\Project\bench\code-review-benchmark`：CRB 官方上游仓（原始数据/脚本来源）

## 配置模板说明

| 配置 | 模型 | priority / 测试 / 关键参数 |
|---|---|---|
| `configs/init-default.jsonc` | deepseek-v4-flash | 默认模板（不做实验口径覆盖） |
| `configs/crb-current-balanced.json` | deepseek-v4-flash | `reviewPriority.mr=balanced`，`testFiles.skip=true`，A 臂 |
| `configs/crb-precision-noskip.json` | deepseek-v4-flash | `reviewPriority.mr=precision`，`testFiles.skip=false`，B 臂 |
| `configs/crb-glm54-balanced-noskip.json` | tencent/glm-5.4 | balanced + skip=false，stripModelPrefix=false |
| `configs/crb-dsv41-balanced-noskip.json` | tencent/deepseek-v4.1-flash | balanced + skip=false，stripModelPrefix=false |
| `configs/aacr-rm02-precision-skip-dsv41.jsonc` | deepseek-v4.1-flash | RM-02 precision-skip，split `maxFilesPerShard=5/maxShards=15` |
| `configs/aacr-rm02-precision-skip-glm54.jsonc` | zhipu/glm-5.4 | RM-02 precision-skip，stripModelPrefix=false |
| `configs/aacr-tier-precision-dsv41.jsonc` | tencent/deepseek-v4.1-flash | 2026-12-19 三档对照 P 臂：`reviewPriority.mr=precision`，skip=true，stripModelPrefix=false |
| `configs/aacr-tier-balanced-dsv41.jsonc` | tencent/deepseek-v4.1-flash | 2026-12-19 三档对照 B 臂：`reviewPriority.mr=balanced`，skip=true，stripModelPrefix=false |
| `configs/aacr-tier-recall-dsv41.jsonc` | tencent/deepseek-v4.1-flash | 2026-12-19 三档对照 R 臂：`reviewPriority.mr=recall`，skip=true，stripModelPrefix=false |
| `configs/aacr-phase6-refute-balanced-dsv41.jsonc` | tencent/deepseek-v4.1-flash | 2026-12-25 B 档 phase6：`reviewPriority.mr=balanced` + `phase6-refute-ranked` + AACR 条件 selection shadow（`duplicate_root_cause<0.30`, `low_salience<0.22`, `style_nit<0.28`） |
| `configs/aacr-phase6-refute-precision-default-shadow-dsv41.jsonc` | tencent/deepseek-v4.1-flash | 2026-12-26 P 档：`reviewPriority.mr=precision` + `phase6-refute-ranked` + 2026-12-25 产品默认四码条件阈值的 shadow 验证（`confidence.min=0.5` 为当时取值） |
| `configs/aacr-default-balanced-dsv41.jsonc` | tencent/deepseek-v4.1-flash | 2026-12-26 balanced 档在产品默认筛选参数下（阶段六显式开启；其后产品缺省改为仅 precision 档启用）：`reviewPriority.mr=balanced` + `phase6-refute-ranked` + 选择层 enforce（阈值为空）+ `confidence.min=0` + 不抑制 genericReview |
| `configs/aacr-default-recall-dsv41.jsonc` | tencent/deepseek-v4.1-flash | 2026-12-26 recall 档在产品默认筛选参数下（阶段六显式开启；其后产品缺省改为仅 precision 档启用）：`reviewPriority.mr=recall`，其余同上 |
| `configs/aacr-v21-default-precision-dsv41.jsonc` | tencent/deepseek-v4.1-flash | 2026-12-27 AACR v2.1 全量（148 PR）precision 档：产品默认筛选参数（`phase6-refute-ranked-precision` + 选择层 enforce 空阈值 + `confidence.min=0` + 不抑制 genericReview） |
| `configs/aacr-v21-precision-coverage-repair-dsv41.jsonc` | tencent/deepseek-v4.1-flash | 2026-12-28 AACR v2.1 默认评测集 precision 档 + 覆盖补漏开：与 `aacr-v21-default-precision-dsv41` 完全相同，仅 `limits.coverage.repair.enabled=true`（其余默认 `maxRequests=8`、`maxHunksPerRequest=12`、`maxChars=24000`） |
| `configs/aacr-v21-precision-cpp-prompt-dsv41.jsonc` | tencent/deepseek-v4.1-flash | 2026-12-28 C++ 子集提示词消融 round1 broad：基于覆盖补漏轮配置，仅 `limits.priorityExperiment="precision-broad-scope"`（正面列举 P 档允许类别 + OCR 同步中文 C++ 清单 + MR 清单鼓励前言） |
| `configs/aacr-v21-precision-cpp-prompt-neutral-dsv41.jsonc` | tencent/deepseek-v4.1-flash | 2026-12-28 C++ 子集提示词消融 round2 neutral：基于覆盖补漏轮配置，仅 `limits.priorityExperiment="precision-neutral-scope"`（只去掉禁止与硬性失败场景门槛、不正面列举/鼓励类别 + 同一份 OCR 同步中文 C++ 清单） |
| `configs/aacr-balanced-no-phase6-dsv41.jsonc` | tencent/deepseek-v4.1-flash | 2026-12-26 balanced 档对照：`reviewPriority.mr=balanced` + `priorityExperiment=none`（关闭阶段六与选择层），其余同 `aacr-default-balanced`；因网关间歇性 429 将 `maxRetryAfterMs` 放宽到 120000、`reviewTurnAttempts` 到 6（仅影响重试） |
| `configs/crb-tier-precision-dsv41.jsonc` | tencent/deepseek-v4.1-flash | 2026-12-19 CRB 三档对照 P 臂：`reviewPriority.mr=precision`，skip=true，stripModelPrefix=false，CRB baseline（mrSkip/boundary=null，maxShards=40） |
| `configs/crb-tier-balanced-dsv41.jsonc` | tencent/deepseek-v4.1-flash | 2026-12-19 CRB 三档对照 B 臂：`reviewPriority.mr=balanced`，skip=true，stripModelPrefix=false，CRB baseline |
| `configs/crb-tier-recall-dsv41.jsonc` | tencent/deepseek-v4.1-flash | 2026-12-19 CRB 三档对照 R 臂：`reviewPriority.mr=recall`，skip=true，stripModelPrefix=false，CRB baseline |
| `configs/crb-default-recall-dsv41.jsonc` | tencent/deepseek-v4.1-flash | 2026-12-27 CRB recall 档复核轮：`reviewPriority.mr=recall` + `phase6-refute-ranked`（显式开启阶段六）+ 选择层 enforce（空阈值）+ `confidence.min=0` + 不抑制 genericReview |
| `configs/aacr-v21-precision-cpp-prompt-neutral-norepair-dsv41.jsonc` | tencent/deepseek-v4.1-flash | 2026-12-29 neutral 配置关闭覆盖补漏：与 `aacr-v21-precision-cpp-prompt-neutral-dsv41` 完全相同，仅 `limits.coverage.repair.enabled=false` |
| `configs/crb-precision-neutral-dsv41.jsonc` | tencent/deepseek-v4.1-flash | 2026-12-29 CRB neutral：基于 `aacr-v21-precision-cpp-prompt-neutral-dsv41`，按 CRB 口径 `boundary`/`mrSkip`=null、`maxShards=40`、`maxFilesPerShardLite=10` |
| `configs/crb-precision-neutral-style-nit-conf055-dsv41.jsonc` | tencent/deepseek-v4.1-flash | 2026-12-29 CRB neutral + `findingSelection.dropReasonCodes=["style_nit"]` + `confidence.min=0.55`（实际过滤重跑；其余同 `crb-precision-neutral-dsv41`） |
| `configs/crb-precision-neutral-noskip.jsonc` | tencent/deepseek-v4.1-flash | 2026-12-31 CRB neutral noskip：基于 `crb-precision-neutral-dsv41`，仅将 `testFiles.skip` 改为 `false`（其余护栏一致） |
| `configs/aacr-v21-official-flash-skiptest.jsonc` | deepseek-flash（DeepSeek 官方 `https://api.deepseek.com`） | 2026-12-30 官方 DeepSeek flash 全量 139 三轮：产品默认 + `confidence.min=0.55`、`testFiles.skip=true`、`mrSkip.maxFiles=200/maxChangedLines=60000`、`contextWindow=200000`、软检查点 4/8/24/1、`coverage.repair.enabled=true`、`fileCoverage=off`、`stripModelPrefix=false`、`maxOutputTokens=null`；apiKey 已清空 |

带 `/` 的模型 id（`zhipu/glm-5.4`、`tencent/deepseek-v4.1-flash`）通常需 `reviewer.stripModelPrefix=false`；具体以网关是否接受裸 id 为准（裸 id 404 时保留前缀）。

## 新增实验约定

1. 新配置放 `configs/`，`apiKey` 保持空；运行前用 `render_config.py` 生成到 `work/configs/`。
2. 对照实验每个配置至少连续跑 **3 轮**，报告均值与极差（或标准差）；单轮结果只作方向性参考，且分语言结论需标注 PR 样本数与波动。
3. 生成/判分原始产物留在 `work/`；不要提交 `.env`、`work/configs/`、runs、快照、diff、judge cache。
4. 有结论的实验在 `results/YYYY-MM-DD-<主题>/` 归档报告、summary JSON、必要 metrics；README 的“历史实验数据”表同步加一行。
5. 记录清楚：模型、priority、test skip、split/boundary 参数、rep 数、判官模型、轮次、读取的是 `reviews_all` 还是其他口径。离线删/过滤类重算必须注明“不重跑 judge / 近似口径”。

## 数据包与可移植性

- `data/crb-offline/` 是自包含 50 PR 数据包（约 3.3 MB）：`diffs.zip`（89 diff）、`repo-snapshots.zip`（50 个 head 快照，无 `.git`）、`stats.json`/`rows.json`、`manifest.json`（sha256）。
- `scripts/extract_data.py` 校验 manifest 并解包到 `work/crb-offline/`，为每个快照重新 `git init`（review-pi repo 工具需要 worktree）。
- 重新生成数据包需要已准备好的 CRB 工作目录：`python scripts/build_data_bundle.py --source <prepared-crb-dir> --out data/crb-offline`。
- 评测仓的脚本、数据包、vendor 代码可随仓迁移；`work/`、外部 `aacr-bench` 历史实验结果、`.env` 不会随仓迁移。

## 评测系统与数据管理规范

### 1. 仓库边界与版本管理

- **产品仓 `ReviewAgent-pi`** 放 review-pi 代码与实验开关，并内嵌 **`bench/reviewAgent-bench/`** 管理评测脚本、vendor 的官方判分代码、配置模板、数据集和归档报告；评测运行产物 `work/`、`.env`、`.venv/` 与本地运行缓存不入库。
- 本仓应配置远端（公司 Git / 私有 GitHub）并定期推送；当前为单机仓库时，`work/` 和外部历史数据尤其需要另行备份。
- 每次实验/归档要能追溯到三类版本：
  - 官方评测/vendor 上游 commit（见 `deps.lock`、`vendor/*/UPSTREAM.md`）；
  - 被测 review-pi 的 commit 与分支/worktree；
  - 数据集 sha256（`data/crb-offline/manifest.json`、`deps.lock`）。
- `deps.lock`、`configs/`、`results/`、`vendor/`、`scripts/`、`README.md` 属于评测系统本体，随 Git 管理。

### 2. 数据分层与保存策略

| 层 | 内容 | 存放位置 | 是否入库 |
|---|---|---|---|
| 基准数据（只读） | CRB 50 PR diff/快照、golden；AACR v2 原始数据集 | `data/`、`vendor/aacr-bench/evaluation/data/` | 入库；按 manifest/sha256 校验，不原地修改 |
| 实验定义与结论 | 配置模板、报告、summary JSON、逐例 metrics、必要 manifest | `configs/`、`results/YYYY-MM-DD-<主题>/` | 入库 |
| 原始运行产物 | runs、tasks、`reviews_all/eval.json`、audit、judge cache、日志、渲染后含 key 的配置 | `work/` 或外部备份盘/NAS/对象存储 | 不入库 |

具体约定：

- `results/` 只放可读结论和小体积证据：报告、summary、关键 metrics、必要的 `reviews_all` 汇总与 manifest；不要提交整个 `work/`。
- `work/` 清理或换机前，必须先确认对应实验的报告、summary、metrics 已归档到 `results/`，原始关键产物已备份到外部存储。
- 外部 `D:\Project\bench\aacr-bench\evaluation\results\iterF91-108\reviewpi\` 的历史实验保持只读，不再改动；应维护一份历史索引（实验目录、模型、dataset、judge、metrics 路径），并把关键 metrics 复制进本仓 `results/`，避免只依赖某一台机器。
- `work/configs/` 含渲染后的密钥，按敏感数据处理，禁止提交或随意外传。

### 3. 实验生命周期与命名

新实验固定按四步执行：

1. **定义**：在 `configs/` 新增配置（`apiKey` 留空）；在 `results/YYYY-MM-DD-<主题>/` 建实验目录。
2. **运行**：`render_config.py` 输出到 `work/configs/`；生成产物落 `work/arms/<arm>/` 或 `work/aacr/results/<...>/`。
3. **判分**：CRB 必须走官方 step2 → step2_5 → step3 → `score_profiles.py`；AACR 走官方 judge。离线重算/过滤类结果必须标注“不重跑 judge / 近似口径”。
4. **归档**：按上文“新增实验约定”落报告、`summary.json`、关键 metrics（必要时加 `manifest.json` 记录原始产物路径与校验和），并在 README 历史表登记。

命名建议：`<日期>-<benchmark>-<模型或实验名>-<口径>`，例如 `2026-12-17-aacr-precision-skip-glm54`；同一实验的多个 judge/rep 放在同一目录下用文件名区分。实验元数据至少记录：日期、模型、review-pi 分支/commit、配置参数（priority/test skip/split 等）、rep 数、判官模型、轮次、读取口径（`reviews_all` / `reviews_eval`）、成本。

### 4. 运行环境与凭据

- 环境重建只依赖 `bootstrap.*` + `.env.example` + `deps.lock`；新机器按“给一个新分支的接入步骤”即可复现。
- 被测分支通过 shell 环境变量 `REVIEW_PI_ROOT` / `REVIEW_PI_CLI` 指向对应 worktree，不修改评测仓默认路径。
- 凭据只放 `.env`；`configs/` 中 `apiKey` 永远为空；`doctor.py` 只报告 set/missing。
- 换 review-pi 分支/commit 后，先跑 `doctor.py` 和 1 个最小 smoke，再跑批量实验。

### 5. 日常维护清单

- 每次归档后：提交并推送本仓；确认 `work/` 中新增关键产物已备份。
- 定期：检查外部历史数据索引、数据包校验、`deps.lock` 与上游版本一致性。
- 对外引用成绩时，必须同时写清 benchmark、数据子集、判官模型、轮次、review-pi commit 与读取口径。

## 安全

- `configs/*.json` 中的 `apiKey` 为空；运行值只写入 `work/`（gitignored）。
- **不要提交** `.env`、`apiKey`、judge cache、runs、快照、diff。
- `.gitignore` 覆盖 `.env`、`work/`、runs、logs、zip（数据包 zip 已显式放行）。
- `doctor.py` 只报告 key 的 set/missing，不回显值。

## 已知限制

- 官方 CRB step2 会用判官模型重写 finding 为候选，候选文本与原始 finding 不是 1:1，离线回映射不可靠。
- 官方榜单是 1,050 scored PRs，本仓是 CRB offline 50 PR 子集，不能直接横比；判官模型也不同。
- CRB GT 位置分析是启发式（官方 golden 无 file/line）；详见 `results/2026-12-16-crb-two-arms/gt-location-analysis.md`。
- CRB step2_5 的 all-singletons 回退是官方设计内行为（不去重），报告需注明回退数；见 `vendor/crb-official/PATCHES.md`。
- AACR 的 `reviews_eval` 离线替换成绩是用现有逐条匹配结果近似重算，不等价于重新 judge。
