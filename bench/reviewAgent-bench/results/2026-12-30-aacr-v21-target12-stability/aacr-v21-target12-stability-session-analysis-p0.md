# target12 session 逐条分析（P0 1–5）

日期：2026-12-30
范围：最新回执轮 `20261230-target12-gateway-receipt-r1`、前一轮 `20261230-target12-gateway-repair12-r1`、12-29 默认 139 子集、官方 flash 三轮和 OCR target12 子集（用于对照）。session 可读范围：review-pi 最新/前一轮共 12+12 个 session；12-29 stitched 无 session；OCR 无原始 session。

## 1. 上一轮 FreeCAD 三条为什么低

发现：前一轮（repair12）的 judge 结果里有 **18 条 `评估过程出错: Connection error.`**，集中在：

- `FreeCAD@a050e42`：9 条 connection error
- `FreeCAD@eb761fd`：7 条 connection error
- `microsoft/typescript-go`: 2 条 connection error

其余运行（最新轮、12-29 默认、官方三轮、OCR）均为 0 条 connection error；有空的 `judge_reason` 是“生成评论所在文件没有参考评论，按逻辑不调用 judge”，不是失败。

影响：
- `a050e42` 前一轮 17 条意见 / 0 命中 / 0 GT；其中 9 条核心 bug 意见（4 条 DimensionValidators.cpp 的 isHorizontal/isVertical 复制错误等）judge 失败。最新轮同 path/line 命中覆盖 GT `{3,4,5,9,11,12}`（6 个 GT）。
- `eb761fd` 前一轮 9 条 / 0 命中 / 0 GT；7 条 connection error 覆盖核心 bug，最新轮同 path/line 覆盖 GT `{2,3,5,12}`（4 个 GT）。
- 因此前一轮 FreeCAD 的低分主要是 **judge 连接失败导致的漏判**，不是 review 任务失败，也不是生成没有找到问题；前一轮 B27.9 不可直接与新轮比较，需要重判失败项。
- `FreeCAD@699b45c` 前一轮无 connection error：前一轮 5 条 / hit_new_gt 2 / 覆盖 6 GT；最新 7 条 / hit_new_gt 6 / 覆盖 6 GT。**GT 覆盖数相同**，B 从 42.9 到 60 主要是 judge 将多个 GT 聚类到同一条 vs 分散到多条，以及生成条数减少，不代表覆盖新增；OCR 该 PR 覆盖 8 GT，仍高于两者。

Session 侧补充：前一轮 a050 17 条包含较多无参考文件上的意见（ArrowType 前向声明/注释类），最新 12 条更收敛；但命中差异的压倒性部分是 judge connection error。

## 2. 最新轮 `timescale__timescaledb@f84194c`

- Session：single pass，30 条 main 请求 + 15 条 one-shot（补漏+验证），56 次工具，时间 832s；max context 150,318（前一轮 91,750）。
- 主要耗时在 Phase 3/5/6：
  - Phase 3：97s，19,429 output（前一轮 27.6s，5,693 output）
  - Phase 5：430s / 16 requests / 89,421 output（前一轮 199s / 8 requests / 43,592 output）
  - Phase 6：133s / 8 requests / 26,149 output（前一轮 91s / 17 requests / 15,331 output）
- 结论：不是工具卡死（工具次数仅 56 vs 前轮 51），而是模型在 Phase 5/6 输出更长、多次反复请求，把总输出从约 80k 提到约 165k，耗时翻倍。
- 补漏：11 requests / 1 failed；one-shot 中 2 次输出恰好 4096 token（补漏 maxTokens 上限），timeline HTTP error 均为 `None`。不是网络超时，极可能是“追问缺失 12 个 hunk”的回执超过 4096 被截断后重试仍失败（current log 未存 failure kind/raw，需要补日志确认）。
- 失败 hunk 全在 `tsl/src/compression/compression.c`，共 12 个；其中 4 个参考意见行区间落在 failed hunk 内（1268–1270、1269、1359–1361、1378），存在 GT 被补漏漏掉的可能。
- 最终 3 条意见（compression.h/compression_dml.c/recompress.c）judge 无命中；12-29 默认也为 0 命中，官方三轮平均 0.3 命中，所以该 PR 低命中不完全是本轮引入，但本轮成本/追问失败是明显异常。

## 3. 最新轮 `ollama__ollama@2ed14f2`

- Session：2 shards（lite=false），56 main 请求，76 工具，253s；前一轮 48 请求/56 工具/211s。
- 补漏：shard2 有 1 个失败追问、10 个 `repair-failed` hunk（全在 `server/internal/client/ollama/registry.go` 的多个未覆盖区间）；shard1 正常。
- **10 个失败 hunk 与 13 条参考意见行区间交集为 0**。
- 命中差异来自主检视输出：最新命中 GT `{0,4,6,12}`，前一轮命中 `{0,2,3,5,11,12}`，12-29 默认命中 `{0,2,3,4,5,7,12}`；最新丢掉 2/3/5/11，新增 4/6。
- 结论：补漏追问失败是事实，但失败 hunk 不含 GT 行，不能直接解释 B 从 48.3/50.4 降到 34.8；主因仍是主会话生成分布波动（本轮生成 10 条 vs 12-29 16 条，命中组合不同）。

## 4. 最新轮 `microsoft__typescript-go@b970689`

- 6 个 lite shard，文件数/chars 与前一轮相同（10/10/10/10/10/3），没有截断；说明 shard 切分未变。
- Session 成本：239 工具（前一轮 196）：`get_file` 122 vs 119、`search_code` 111 vs 71；shard1/2 工具 67/60（前轮 46/37）；cache tokens 4.38M vs 2.51M；max context 86.6k vs 74.3k。
- 测试基线噪声：18 条意见中 10 条落在 `testdata/baselines/...`；239 次工具结果中 47 次访问 testdata（39 get_file + 8 search_code）。尽管 `testFiles.skip=true`，这些 `.txt/.types/.diff` 基线文件仍进入检视范围。前一轮 9/14、12-29 8/13 也有同样现象，属结构性噪声/成本，不是最新轮独有。
- 命中：最新 5 命中 / 6 GT，其中 1 条命中在 testdata（importTag3.types）；主成本增量主要来自 shard1/2 更多 `search_code`/`get_file` 循环和缓存读取，不是新增分片。

## 5. 最新轮整体收益是否真实/可比

- 前一轮 metadata 的 18 条 judge connection error 使上一轮 B27.9 被低估；按同 path/line 与最新命中比对，至少 8 条失败意见可对应最新命中的 GT（a050 4 条、eb 4 条），另有 2 条 typescript connection error 未对应最新命中。需要重判前一轮失败意见后才能做严格对比。
- 最新轮 0 条 connection error，judge reason 与 GT 匹配总体可信；但要注意 `hit_new_gt` 是“该生成意见是否新覆盖 GT”，多条生成意见可命中同一 GT，且一条意见可覆盖多个 GT，因此 hit 数与 coverage GT 需分开看（如 FreeCAD@699b45c 两轮 coverage 都是 6 GT，hit 数 2 vs 6，B 差异很大）。
- 相对 12-29 默认轮：最新 coverage 49→52 GT（+3），hit 45→48（+3）；不是全面上涨：typescript +1、lvgl +1、FreeCAD@699 +? 同 coverage 体系比较见 CSV；ollama@b6002f6、ollama@2ed14f2 反而少覆盖 GT。
- 结论：最新轮 B38.9 有真实命中理由支撑，但“相对上一轮大涨”被 judge connection error 放大；真实收益更接近相对 12-29 默认的 +3 GT，需重判前轮及后续 3 次重复才能定量。
