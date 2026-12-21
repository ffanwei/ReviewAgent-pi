# ReviewAgent-pi 上手指南

> 更新说明：本文件按 **ADR-0024 收窄后的仓库形态**（Review CLI 产品仓）重写。此前的上手指南基于一份覆盖「A–E 配置矩阵 + 评测仪器层」的知识图谱（`.ua/knowledge-graph.json`），其中 `src/experiment`、`src/judge`、`src/metrics`、`src/dataset`、`src/gate`、`src/instrument`、`scripts/` 等已全部删除，图谱需重新生成后再作为参照。

## 1. 项目总览

- **名称**：`review-agent-pi`（pi 内核线）
- **定位**：**pi 内核线的 Review CLI 产品仓**。Review Runtime 在 pi 内核的 npm 上游包（`@earendil-works/{pi-ai,pi-agent-core,chord,pi-telemetry}`，精确锁 `0.85.1`，ADR-0035）上从 0 重写，一条命令完成一次检视，产出中文原生 findings（`reviews_all.json`，ADR-0090）与中文按行分组建议。规则 Skill 是唯一形态；配置矩阵、`configId` 身份维度与评测仪器层已按 ADR-0024 删除。
- **语言**：TypeScript 为主，另有 Markdown、JSON/YAML、多语言 testdata 夹具（Java / TypeScript / Python / Go / C/C++）。
- **工具链**：Node ≥22、pnpm workspace、TypeScript（strict + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes`）、Vitest。
- **跨仓关系**：DSH 内核线兄弟仓 `MustacheXb/ReviewAgent`；两仓 ADR 独立编号，引用 DSH 仓决策必须写「DSH 线 ADR-XXXX」（见 `AGENTS.md`）。

## 2. 架构分层

| 层 | 职责 | 关键文件 |
|---|---|---|
| **Review Runtime（pi 内核线）** | 单案全链：MR 边界护栏 → 规则 Skill 装载 → 六阶段 agent-loop（八工具 + Context Ledger）→ 候选门 → 审计/记录/转录/意见导出 | `packages/review-pi/src/run/review-run.ts`、`loop/agent-review-loop.ts`、`tools/toolkit.ts`、`gate/candidate-gate.ts` |
| **CLI 与呈现** | 参数解析、配置装载（`~/.PiAgent/PiAgent.jsonc`）、结果投影、退出码；核外中文呈现注入缝；session 索引与 `export`（纯文件系统，不读配置） | `packages/review-pi/src/cli/{args,main,render,config-command,export-command}.ts`、`packages/review-pi/src/shared/config.ts`、`packages/review-pi/src/export/{session-index,session-export}.ts`、`src/presentation/{translate-projection,tips,engine-zh}.ts` |
| **pi 内核（npm 依赖）** | pi-ai 模型接入、pi-agent-core 代理循环、chord 编排、telemetry 遥测；上游包，按 `dependencies` 精确锁版 | `node_modules/@earendil-works/*`（源码不在本仓） |
| **测试与夹具** | 内核单测、CLI 进程烟测、多语言符号夹具 | `packages/review-pi/src/cli/bin.process.test.ts`、`packages/review-pi/testdata/repos/multilang/*`、`tests/presentation/*` |
| **验证技能** | 真实缺陷回放 / 合成缺陷注入：构造缺陷 diff、真跑 `review-pi`、判定并归档 | `.agents/skills/real-defect-url-injection/`、`.agents/skills/synthetic-defect-resource-leak/`、`.agents/skills/_shared/review-eval.mjs` |
| **文档与 ADR** | 项目说明、决策记录、设计方案、历史报告 | `README.md`、`CONTEXT.md`、`AGENTS.md`、`docs/adr/*`、`docs/运行手册-单次检视.md` |
| **构建与 CI** | workspace、TS 配置、Vitest、GitHub Actions | `package.json`、`pnpm-workspace.yaml`、`tsconfig*.json`、`vitest.config.ts`、`.github/workflows/ci.yml` |

## 3. 关键概念

- **唯一形态**：工具驱动六阶段循环 + Context Ledger 恒开 + 规则 Skill 恒装载；没有 A–E 配置分派。运行配置只有一层（`~/.PiAgent/PiAgent.jsonc` 或 `--config`，ADR-0025），env 层已移除。
- **流程 / 规则 Skill**：流程 Skill 用 `--skill <dir>`（独立检视流程，先执行）；规则 Skill 用 `--rule-skill-zip` / `--rule-skill <dir>`（项目规则包）。一次可传多个——逗号列表或重复旗标；不扫描被检视仓库的 `.review-rules/`（ADR-0027）。**一个包就是一个 skill**（ADR-0034：包内 ≥2 个 skill 一律降级）。Phase 5 之后按「流程 → 规则」顺序为每个包开独立检视会话（ADR-0014 / ADR-0144），候选按同根因语义（同文件 / 同 category / ±5 行 + rule 或标题相似度）合并后交 Phase 6 裁定；同名流程/规则包互不覆盖。没给 skill = 合法降级（stderr 一行提示、exit 0），`--strict-rule-skill` 才升级为错误。
- **测量常量面**：system prompt、六阶段指令、八工具 schema 的字节真源由**结构性质 + 端到端能力断言**把守（ADR-0038 于 2026-11-04 退役了「对照 DSH 历史审计真源逐字节相等」的 golden 常量门）；运行期死钉 5 项（轮次 / 工具调用 / 工具结果预算 / 呈现 temperature / effort）由 ADR-0025 锁定。
- **代码智能语言**：符号 / 引用 / 调用链工具的语言集合由 `codeintel.languages` 决定（缺省 `"auto"`），注册表在 `codeintel/language-support.ts`，当前实现 `java` / `typescript` / `python` / `go` / `cpp`；每语言 extractor 在 `zoneb/extractors/<lang>.ts`。检视本体不限语言，开关只影响符号级工具（ADR-0040 / ADR-0041 / ADR-0042）。
- **diff 检视技能**：`.agents/skills/` 下的开发态验证技能（**不是**规则 Skill）：`real-defect-url-injection` 用真实修复补丁回滚出缺陷 diff（默认 VUL4J-38 / CVE-2014-4172），`synthetic-defect-resource-leak` 在 multilang 夹具副本注入 GEN-RES-001；两者都真跑一次 `review-pi`，把证据归档到 `repo-diff-skill-result/<skill>/<时间戳>/`（gitignore）。共享执行层 `_shared/review-eval.mjs`。
- **MR 边界护栏**：`run/mr-boundary-guard.ts` 做纯度量（缺省 ≤10 文件 / ≤2000 变更行，`limits.boundary` 可配、`null` 关闭），超界只标注 `domainWarning` + 审计 `mrBoundary`，不拒检、不改请求字节。
- **审计与记录**：审计落盘 `<tasks 根>/<taskId>/audit/<ts>.json`（requests / toolCallLog / phaseLog / rejections / ledger / ruleSkill / skillPassLog / config 快照）；`RunRecord` 落 `<tasks 根>/<taskId>/runs/run.json`（ADR-0032 定内部形态、ADR-0033 定位置：`--taskId` 必需，一个任务目录一次 run，无 case / rep 层）。`<ts>` = 首次模型请求时刻（`20261031_101010_123`），同时是 `runId`。
- **语言边界**：中文原生检视（ADR-0090）——流程与产物直接中文，结构化字段保持英文；无语言参数化缝、无翻译层。
- **中文交付物**：只有 `reviews_tips_zh.json`（ADR-0017 / ADR-0022），按文件分组、全量 eligible 投影（**不再同文件同行去重**，ADR-0106）；平台未收到的条目在 stderr 逐条标记；`reviews_zh.json` 已停产。
- **session 寻址**：`review` 成功后往 cwd 写隐藏索引 `.review-pi-session.json`（绝对路径 + runId，原子写、整份覆盖；`version: 2` 用 `mains[]`，读取端兼容 v1 的单个 `main`）。`review-pi export` 缺省/`--jsonl` 返回统一检视会话 JSONL（单文件，ADR-0156）；`--html` 生成内嵌原始 JSONL 的离线回放页 `<taskId>_session.html`；`--path <dir>` 把统一 JSONL 复制为 `<taskId>_session.jsonl`；`--taskId` / `--tasks-dir` 支持任务寻址；`--native` / `--opencode` 保留旧多文件形态。该命令不依赖配置（cwd 索引路径零配置读取；`--taskId` 反推时 best-effort 读 `tasksDir`，失败按缺省根，ADR-0036 / ADR-0039 / ADR-0137）。
- **tasks 清理**：`review-pi clean`（ADR-0138）缺省 dry-run、`--apply` 才删；`--task` / `--older-than` / `--keep-latest` 至少一个边界；根同 review 判定，`--root` / `--all-known` 扩展；`--only-logs` 只删转录 / trace；running job、符号链接与危险根有护栏；调度留在外部 cron / systemd / Windows 任务计划程序。
- **大 MR 分片**：过滤后 diff 超 `limits.split.maxShardChars` 时，`run/review-run.ts` 用 `run/shard-planner.ts` 按 `diff --git` 文件块贪心装箱（绝不切 hunk），每片串行跑完整六阶段 + skill 会话，最后 `run/findings-merge.ts` 确定性合并并重编号 `F001…`（ADR-0039）。单片路径零变更；预检错误零请求；任一片失败不写聚合产物。
- **配置解析**：`shared/config.ts` 读一次用户级 JSONC 成不可变快照，全量生效值 + 来源 + digest 进审计；秘密只记 `set|missing`。env 通道已在 ADR-0025 移除；`review-llm` 的 resolver 已随该包一起删除（ADR-0035），当前没有第二套「显式参数 → env → 缺省」回退链。
- **内核依赖边界**：`@earendil-works/*` 是 npm 上游包（ADR-0035），改动需走 `pnpm patch` 或推动上游；应用逻辑不要写进 `node_modules`。

## 4. 导览（7 步）

1. **项目总览** — `README.md`、`CONTEXT.md`、`AGENTS.md`、`docs/adr/0024-*`
2. **CLI 入口** — `packages/review-pi/src/cli/args.ts` → `main.ts` → `render.ts`
3. **全链运行时** — `run/review-run.ts` → `loop/agent-review-loop.ts`（三钩子）→ `tools/toolkit.ts`
4. **规则 Skill** — `knowledge/rule-skill.ts`（定位/审计/解压/装载）→ `knowledge/skill-pass.ts`（独立会话）
5. **候选与审计** — `gate/candidate-gate.ts`、`audit/audit-writer.ts`、`experiment/run-record.ts`
6. **呈现层** — `src/presentation/translate-projection.ts` → `tips.ts` → `engine-zh.ts`
7. **验证与回归** — `pnpm --filter @baize/review-pi test`（内核 + 进程烟测）、`pnpm test`（呈现层）

## 5. 文件地图（按层，精选）

### 呈现层（root，核外）

- `src/presentation/translate-projection.ts`：英文产物 → 呈现语言的投影（en 恒等直通 / zh 注入引擎；结构化字段字节直通）。
- `src/presentation/tips.ts`：Finding → `reviews_tips_zh.json` 的 10 键严格封闭映射与分组。
- `src/presentation/engine-zh.ts`：真引擎装配（网关 + 凭据复用配置的 `reviewer.*`，ADR-0025 后不再读 env；`suggestion` 生成）。
- `src/presentation/terminology.ts`：术语表单源（版本号随投影留痕）。

### Review Runtime（`packages/review-pi/src`）

- `run/review-run.ts`：单案全链唯一入口（边界护栏 → 规则 Skill → agent 循环 → 审计/记录/转录/导出）。
- `loop/`：`agent-review-loop.ts`（三钩子骨架）、`phases.ts`（六阶段指令）、`messages.ts`（初始 user 消息）。
- `tools/`：八工具装配、Ledger、结果预算；`zoneb/`：符号索引、仓库上下文、diff 分析。
- `codeintel/`：语言注册表（`language-support.ts`）、wasm 装载（`wasm.ts`）与每语言 parser 薄封装（`java-parser.ts` / `typescript-parser.ts` / `python-parser.ts` / `go-parser.ts` / `cpp-parser.ts`）；`zoneb/extractors/<lang>.ts` 提供纯函数符号 / 调用点提取。
- `audit/`、`experiment/run-record.ts`、`export/`：留痕与产物投影。
- `cli/`：参数、主缝、stdout 渲染、统一 tips 接线、进度投影（呈现投影模块保留为 legacy，CLI 不再调用）。
- `provider/`：pi 客户端、网关双探针、fake fetch（离线语料）。

### 验证技能（仓内，dev-only）

- `.agents/skills/_shared/review-eval.mjs`：构造 diff、调用 `review-pi`、读取 findings、按真值判定、写归档。
- `.agents/skills/real-defect-url-injection/`：真实缺陷回放（默认 VUL4J-38 / CVE-2014-4172）。
- `.agents/skills/synthetic-defect-resource-leak/`：合成缺陷注入（默认 GEN-RES-001，装载 `general-code-review`）。

### 内核依赖（`node_modules/@earendil-works/*`）

- `pi-ai`：模型契约、provider 模型数据、`api/*`、`auth/*`。
- `pi-agent-core`：`harness/context`、`harness/session`、`harness/runtime`、`harness/compaction`。
- `chord`：编排原语。
- `pi-telemetry`：遥测桩。

这四包是 npm 上游发行物（tarball 只含 `dist` 与 `.d.ts`），源码不在本仓，也不参与本仓构建（ADR-0035）。

## 6. 复杂度热点（谨慎修改）

1. `@earendil-works/pi-ai` 的 `types`（npm 依赖的 d.ts）— 全局类型契约，改动只能经上游或 `pnpm patch`。
2. `@earendil-works/pi-agent-core` 的 session 状态机 — 同上。
3. `packages/review-pi/src/run/review-run.ts` — 单案全链单点，改一处要回归整条产物链（`review-run.test.ts` 12 条用例）。
4. `packages/review-pi/src/loop/agent-review-loop.ts` — 三钩子骨架与阶段推进，直接影响 wire 字节与 phaseLog。
5. `packages/review-pi/src/cli/main.ts` — stdout 单 JSON 契约、退出码与呈现降级语义。
6. `packages/review-pi/src/knowledge/rule-skill.ts` — 装载审计与缓存根，写错会污染被检仓库。
7. `src/presentation/engine-zh.ts` — 逐字段网关调用与建议生成，成本与超时敏感。

**上手建议**：先读 `README.md` / `CONTEXT.md` / ADR-0009 与 ADR-0024，再读 ADR-0025–0027（配置面、引擎路径、产物路径与规则包信任边界），然后按导览从 CLI 入口走到全链运行时，重点理解 `review-run.ts` 的单路径装配与 `agent-review-loop.ts` 的阶段推进；最后用 `pnpm --filter @baize/review-pi test` 与 `pnpm test` 验证理解。
