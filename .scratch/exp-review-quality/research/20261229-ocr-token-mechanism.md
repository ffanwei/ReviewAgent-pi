# OCR 两次运行 token 下降机制分析（v1.13.10 → v1.15.3）

> 口径：同一批 106 个交集 PR；旧 OCR = v1.13.10（`work/aacr/results/iterF91-108/ocr/v11310-rejudged`），新 OCR = 结果 manifest 记录 **v1.15.3**（目录/报告旧称 v1.14.13，`work/aacr/results/v2_1/ocr/20261227-ocr-v1.14.13`；manifest 每份均写 v1.15.3，当前本机安装包为 v1.15.4）。
> 对比代码：`/d/Project/open-code-review` 标签 `v1.13.10..v1.15.3`（163 commits）。

## 1. 规模下降分解

| 指标（交集 106 PR 合计） | 旧 v1.13.10 | 新 v1.15.3 | 变化 |
|---|---:|---:|---:|
| total tokens | 237.60M | 144.04M | **-39.4%** |
| input tokens | 231.21M | 139.46M | -39.7% |
| output tokens | 6.39M | 4.58M | -28.3% |
| tool calls 合计 / 均值每 PR | 9,818 / 92.6 | 7,097 / 67.0 | **-27.6%** |
| token / tool call | 24.2k | 20.3k | **-16.1%** |
| input / tool call | 23.55k | 19.65k | -16.6% |
| output / tool call | 651 | 646 | ~0% |
| files_reviewed 均值 | 5.87 | 5.82 | 持平 |
| groups 均值 | 2.2 | 1.9 | -13.6% |
| comments 合计 | 676 | 538 | -20.4% |
| tool 失败次数 | 48 | 26 | -45.8% |
| terminal complete / partial | 97 / 9 | 104 / 2 | 完成率提升 |

- 乘法分解：tool calls ×0.724，token/call ×0.839 → 总 token ×0.607；按对数贡献约 **65% 来自工具调用轮次减少，35% 来自单次请求上下文变小**。
- 输出 token/call 基本不变（651→646），所以 output 总量 -28% 完全来自轮次减少；input 下降则由轮次与单次上下文各贡献约 64%/36%。
- 按工具：code_search 44.2→32.2 次/PR（-27%）、file_read 39.7→28.8（-27%）、file_find 3.3→1.8（-46%）、file_read_diff 2.7→1.9（-30%）、code_comment 2.8→2.4。
- 按变更行桶（交集 106，新/旧 token 比）：1-50 行 0.61、51-200 0.53、201-500 0.67、501-1000 0.69；工具调用轮次在每个桶都下降（如 51-200 94.1→64.2，501-1000 199.2→159.3），Non-仅大 PR 效应。

## 2. 对应代码机制（v1.13.10..v1.15.3）

### 减少工具调用轮次
- `b4f617a6` perf(review): reassess evidence after three code search rounds (#2398)：主任务在累计 3 轮 code_search 后追加 Evidence checkpoint 用户消息，提醒基于当前证据审完变更并提交。
- `a4057fb8` perf(review): discourage unnecessary searches after the evidence checkpoint (#2417)：进一步改强 checkpoint 文案（“Otherwise finish the review now”），减少 checkpoint 后的无关检索。
- `b3d51d12` perf(review): make review planning opt-in (#2379)：默认关闭 planning 任务（`if !opts.plan { PlanTask = nil }`），去掉额外的计划请求/上下文。
- `0ec4f613` feat(agent): group review files using diff evidence and file relationships (#2316)：基于 diff 证据/文件关系重新分组，减少分组数（本次实测 2.2→1.9 groups/PR）。
- `22cfc246` llmloop: feed zero-tool-call rounds to the empty-round guard (#2011) 等空轮次防护也减少无效重试。

### 压缩单次请求上下文
- `4192238f` fix(tool): bound file_read result bytes, not just line count (#1878)：file_read 每条渲染行最多 2048 bytes（UTF-8 边界截断），单次结果最多 256KB；之前只限 500 行，压缩/生成文件单行可达 MB 级。
- `3e206f47` fix(tool): bound regex search excerpts around the first match (#2258)：code_search 对超过 512 bytes 的行只返回首个匹配附近的 512-byte 窗口；此前 regex 搜索返回整行。
- `0ec14dea` Show literal search matches in long lines and support byte-offset reads (#2144)：长行 literal 匹配窗口 + byte-offset 读取，避免长行整段进上下文。
- `445ad9de` fix(llmloop): reserve complete compression context budget (#1993)：压缩前为可见 summary 预留完成预算，严格按 80% MAX_TOKENS 选择 active 区，并校验重建历史必须更小，避免超长历史反复随请求发送。
- `90457245` fix(llmloop): apply context limits to tool-less retries (#2073)：无工具调用重试也走上下文限制/压缩，避免重试把上下文继续膨胀。
- `e5fa828b` fix(review): recheck the token budget after waiting for a worker slot (#2444)：并发槽等待后重新检查 token 预算，防止超预算请求发出。

### 非原因排除
- `--max-tools` 不是本次差异来源：旧/新 manifest 都记录 `max_tool_request_times: 50`（脚本传 `--max-tools 30` 在旧版和新版 `minMaxTools=50` 下都被抬到 50）。
- 模型标识从 `deepseek-v4.1-flash` 变为 `tencent/deepseek-v4.1-flash`（网关前缀差异，是否同路由需另核对；但输出 token/call 基本一致，不像换模型造成的长度差异）。
- 结论：token 大幅下降是 OCR 新版本「证据检查点/计划默认关闭/证据分组」减少工具轮次，加上「file_read/search 输出字节上限 + 压缩预算修复」降低每次请求上下文的共同结果（约 2/3 来自轮次，1/3 来自单次上下文）。
