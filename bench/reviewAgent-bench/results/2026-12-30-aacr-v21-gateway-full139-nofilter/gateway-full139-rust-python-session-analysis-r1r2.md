# Full-139 R1/R2 · Rust 与 Python 逐 session 问题分析

数据：`20261230-p-gateway-v41-full139-nofilter-r1/r2`（confidence.min=0、testFiles.skip=true、含 testdata 修复），judge=`deepseek-v4-pro`，对比 OCR 全量 139 单轮基线。语言分组来自 `language-datasets/merged-*.jsonl`。

## 1. 语言总览

| 语言 | PR / GT | 轮次 | findings | hits | cov GT | P | R | B | OCR P/R/B |
|---|---:|---|---:|---:|---:|---:|---:|---:|---|
| Rust | 5 / 22 | R1 | 38 | 7 | 9 | 18.4 | 40.9 | 25.4 | 33.3 / 40.9 / 36.7 |
| Rust | 5 / 22 | R2 | 34 | 8 | 10 | 23.5 | 45.5 | 31.0 | 33.3 / 40.9 / 36.7 |
| Python | 18 / 70 | R1 | 115 | 32 | 34 | 27.8 | 48.6 | 35.4 | 42.6 / 42.9 / 42.8 |
| Python | 18 / 70 | R2 | 95 | 32 | 33 | 33.7 | 47.1 | 39.3 | 42.6 / 42.9 / 42.8 |

结论：**两种语言的共同问题都是 precision 而非 recall**。Rust/Python 的召回不低于 OCR（Python 甚至高约 5pp），但精确率低 9–15pp；异常差异主要来自多报，以及个别 PR/round 的候选内容波动与漏报。

## 2. 共性原因（含审计证据）

1. **参考文件中“其他问题”大量落空**：Rust miss 31/26 中 15/9 是参考文件内但 Judge 判 No match（我们报的是同文件另一问题）；Python miss 83/63 中 50/37 属此类。
2. **无参考评论文件中的额外 finding 全部计 miss**：Rust 16/31、17/26（约 55–65%）；Python 26/83、22/63（约 31–35%）。评审广泛扫描所有变更文件，但 AACR 每个 PR 的 GT 通常只覆盖少数文件。
3. **同一 GT 已被前面的 finding 覆盖，后续同根因 finding 不再计 hit**：Python R1 有 7 条、R2 有 4 条 Judge 文本含 Match 但 `hit_new_gt=false`（如 ComfyUI 0bb6023 两条 colab 导入缺失 finding 都匹配 GT[0,1]，第二条只计 miss）。
4. **低价值风格类占比高**：Rust 两轮 57 条 miss 中 P3 29 条（51%）、可读性/可维护 35 条（61%）；Python 两轮 146 条 miss 中 P3 66 条（45%）、可读性/可维护 59 条（40%）。典型：尾随空格、行尾注释、文档未同步、noqa/行宽、stale TODO、拼写。
5. **候选内容/数量波动仍是主要跨轮波动源**：同配置 R1/R2 之间，`langflow@9513d15` 命中 4→2、`ragflow@f189316` 4→2、`ragflow@7051234` 1→3、`linera@3535ddb` 2→1、`union@d840723` 3→4、`hyperswitch@0231de6` 0→1。审计显示这是 main/verifier/repair 产出内容不同，非 test skip 或截断造成。
6. **test skip 不是本轮召回下降原因**：Rust/Python 中被 `mrFilter` 剔除的测试文件（codex tests、langflow tests、browser-use tests、vllm tests 等）经核对不含任何 reference comment；所有 Rust/Python 任务 `truncationReasons=[]`、judge 0 connection error。
7. **Judge 匹配字段异常**：全量 R1 有 4 条、R2 有 3 条 `judge_reason` 明确含 `Match` 但 `matched_gt_indices=[]` 且 `hit_new_gt=false`；Python 占 R1 2 条（其中 `vllm@3fe1893` 因此丢失新命中）。
8. **Python 分组并非纯 Python diff**：如 `ragflow@2d06022` 实际改动主要是 `web/src/.../index.tsx`（TSX）；语言桶按仓库/数据集归属，不能把所有问题归因于 Python 规则。

## 3. Rust 逐 session

| PR | GT | R1 | R2 | OCR | 诊断 |
|---|---:|---|---|---|---|
| openai__codex@8c952af | 2 | 11/1/2 B16.7 | 12/1/2 B15.4 | 4/1/2 B40.0 | 两条 GT 都在 `Reasoning.id skip_serializing` 非可选字段反序列化；我们一条命中同时覆盖 2 GT，但额外输出 10–11 条（`LocalShellCall/CustomToolCall`、test 编译失败、config/docs 引用、墓碑注释等）。其中 8/11 条在无参考文件，2/0 条为同文件另一问题；纯过度输出（P9%），召回完整。 |
| linera-io__linera-protocol@3535ddb | 5 | 3/2/2 B50.0 | 2/1/1 B28.6 | 3/2/2 B50.0 | R1 命中 `start` 校验 + 分页无限循环；R2 verCand 3→2，只保留 client 分页 finding，丢掉 state.rs 的 start 校验；另两轮都未覆盖 off-by-one 多余请求与 `pub` 暴露常量；`client.rs:854` 页面大小断言未命中。属于候选消失导致的波动 + 漏报。 |
| linera-io__linera-protocol@024925d | 2 | 5/1/1 B28.6 | 5/1/1 B28.6 | 3/1/1 B40.0 | 两轮都只命中 `grace_period` 负数/NaN 校验（GT0）；GT1 `impl Into<Option<f64>>` 类型设计未命中（R1 有候选但验证器拒绝，R2 只是附近其他 finding）。额外 4 条为提前 break、默认 0.2→0.1、空白/拼写，precision 低。 |
| unionlabs__union@d840723 | 10 | 13/3/4 B29.3 | 11/4/5 B42.1 | 7/3/4 B41.4 | 两轮都把大量输出放在 `Timestamp` 相关：R2 命中 `from_secs` 溢出、state movement 微秒当纳秒、cometbls 冗余 try_into、state movement 重复等；未覆盖 `Copy/Default/From/Into` trait 与 RPC wire format/units 兼容性（GT0/2/3/6）。多项 `ethereum/src/main.rs` 单位 finding 无参考评论、TODO/空白类无命中；R2 命中提升但 precision 仍一般。 |
| juspay__hyperswitch@0231de6 | 3 | 6/0/0 B0.0 | 4/1/1 B28.6 | 4/0/0 B0.0 | R1 六条全 miss：主报告 `eci` 硬编码、多余 clone、重复 struct/函数、配置逗号空格；GT 关注 `CardNumber` 契约、expiry 范围验证、`!matches!` 负条件。R2 命中重复逻辑（1 GT），仍漏 GT0/GT1，且仍有配置空格/硬编码 ECI。核心问题是**抓表面/风格、漏 API 契约与边界校验**。 |

## 4. Python 逐 session

| PR | GT | R1 | R2 | OCR | 诊断 |
|---|---:|---|---|---|---|
| browser-use__browser-use@aab7b3b | 1 | 8/1/1 B22.2 | 8/1/1 B22.2 | 2/1/1 B66.7 | GT 只有 `channel='chrome'` 系统 Chrome 依赖一条；8 条 finding 里 1 命中、3 条无参考文件、4 条同文件其他问题（`disable_security` 未传递、alias、plugin/patchright 文档等）。纯过度输出，重复报告同源 `browser.py:283` 不同侧面。 |
| vllm-project__vllm@3fe1893 | 2 | 2/0/0 B0.0 | 1/1/1 B66.7 | 2/2/2 B100 | R1 的 qwen2_vl 硬编码 finding Judge 文本明确 Match 但 `matched_gt_indices=[]`，丢掉命中；profiling GT1 的候选被验证器判 `wrong_claim` 拒绝。R2 只生成 qwen finding 命中 GT0，GT1 未生成。属于 judge 字段异常 + 验证器误拒/候选漏生。 |
| langflow-ai__langflow@9513d15 | 4 | 7/4/4 B72.7 | 4/2/2 B50.0 | 4/3/3 B75.0 | R1 覆盖全部 4 GT；R2 候选由 verCand6/pass6/repAcc1 降到 5/4/0，findings 7→4，丢失 GT1 CancelledError 处理逻辑与 GT2 vertex_types await 异常传播；R2 两条同文件 finding 都匹配已被覆盖的 GT。典型候选内容/数量波动。 |
| infiniflow__ragflow@f189316 | 7 | 9/4/5 B54.8 | 8/2/2 B26.7 | 4/2/2 B46.2 | 两轮都漏 GT0 `getTotal()` vs `len(es_res)` 分页差异与 GT3 `del newValue[k]` 只在 else 分支；R1 命中 SQL 注入/Kwargs/内存等 4 命中 5 GT；R2 同候选数 8/pass8 但内容换成 `find(-1)`、filter_fulltext、空列表 `[0]`、注释代码等，只剩 2 GT。候选主题漂移造成大幅波动 + 漏报。 |
| comfyanonymous__ComfyUI@0bb6023 | 3 | 4/2/3 B66.7 | 4/2/3 B66.7 | 2/2/2 B80.0 | 两条 colab 导入缺失 finding 都匹配 GT[0,1]（第二条是重复根因，计 miss）；`ruff.toml` 命中 GT2；`controlnet.py` 前缀键 finding 无参考文件。覆盖 3/3 GT 但 hits 只算 2，precision 被重复根因和无参考文件 finding 拉低。 |
| browser-use__browser-use@0b21e50 | 1 | 5/1/1 B33.3 | 4/1/1 B40.0 | 3/1/1 B50.0 | 命中 GT `chrome_remote_debugging_port=None` 导致 TypeError/socket 异常；额外输出 docstring、端口字符串 remove KeyError、noqa RUF006、模板常量等 3–4 条不匹配项；R2 少了1条但仍低 precision。 |
| langflow-ai__langflow@bcfe6f9 | 8 | 20/2/2 B14.3 | 13/2/2 B19.0 | 8/2/2 B25.0 | 两轮都只有 2 命中/2 覆盖；R1 20 条 finding 中 7 条无参考文件、11 条同文件其他问题；主要围绕 `serialization.py` 提出 truncation/datetime/Document/DataFrame/None 等多条，但 GT 重点是 None 哨兵歧义、`MAX_LENGTH` 行为、其余分支等，只有 2 条对得上。过度输出 + 主题偏移 + 漏 6 个 GT。 |
| vllm-project__vllm@134705b | 3 | 11/2/2 B28.6 | 8/2/2 B36.4 | 2/1/1 B40.0 | 命中 `warning_once` unhashable/dict 与 logger 相关 2 条；漏 GT1 `%-style` 参数兼容性（我们的 `weight_utils.py:719` finding 关注行宽/noqa，不是 %-style 契约）；额外 4/3 条在无参考文件（qwen2_moe/chameleon/olmoe line length/noqa）以及多条同文件风格项。precision 被风格输出拖低。 |
| infiniflow__ragflow@a63caa1 | 4 | 4/2/2 B50.0 | 4/2/2 B50.0 | 4/2/2 B50.0 | 与 OCR 持平；命中 `list(set(...))` 顺序一致性、`nursery` 退化串行；漏 GT0 `node1_attrs["source_id"]` KeyError 与 GT3 一致性建议；额外 keywords 丢失/缩进空格 finding 未命中。 |
| comfyanonymous__ComfyUI@b55c224 | 2 | 3/2/2 B80.0 | 2/2/2 B100 | 2/2/2 B100 | 两轮覆盖 2/2 GT 且 R2 完全干净，R1 多 1 条不匹配项；无问题。 |
| infiniflow__ragflow@2d06022 | 1 | 7/0/0 B0.0 | 5/0/0 B0.0 | 5/0/0 B0.0 | 实际 diff 是 `web/src/components/api-service/embed-modal/index.tsx`（TSX UI），Python 语言桶标签误导；模型输出 7 条 UI 问题（缺失导出/i18n/Form 包裹/命名等），全未命中 GT0 `useMemo` 性能建议；OCR 也 0。属于数据集语言分组混杂 + 漏目标问题。 |
| langflow-ai__langflow@b1cbdba | 3 | 0/0/0 B0.0 | 1/0/0 B0.0 | 0/0/0 B0.0 | 单文件 2 hunk 小 diff；R1 两个 hunk 都判 `no-issue`（称“等价重构”），漏掉 GT0 `node_data["template"][field]["proxy"]` 可能 KeyError/TypeError；R2 只报 `next()` 改 for 循环的可读性 nit，GT0/1/2 全漏；执行仅 30–36s、调用极少。真实分析漏报（把风险重构误判等价）。 |
| comfyanonymous__ComfyUI@4dcd698 | 17 | 18/5/5 B28.6 | 16/6/6 B36.4 | 19/6/6 B33.3 | 意见规模与 OCR 接近，R2 略胜 OCR；漏 11–12 个 GT，多为 `nodes_train.py` / `weight_adapter` 训练逻辑问题（如 Pad resize、sigma CPU/GPU、base class create_train 等）附近有 finding 但主题不同，或未生成；额外 finding 在 `__init__` 等无参考文件。 |
| langflow-ai__langflow@6239290 | 4 | 3/2/2 B57.1 | 3/2/2 B57.1 | 5/2/2 B44.4 | 精确率高于 OCR（3 条 2 命中）；两轮稳定，仍漏 2 个 GT（未生成/附近不匹配）；无近期重点问题。 |
| browser-use__browser-use@72f1585 | 2 | 3/2/2 B80.0 | 4/2/2 B66.7 | 2/1/1 B50.0 | 两轮都覆盖 2/2 GT，优于 OCR；R2 多 1 条不匹配项导致 precision 下降；两轮均无漏报。 |
| infiniflow__ragflow@7051234 | 5 | 4/1/1 B22.2 | 4/3/3 B66.7 | 4/2/2 B44.4 | 高波动：R1 findings 为 api_app/user_canvas 等，只命中 1 GT（verCand4/pass4）；R2 仍 4 条但 verCand6/pass4，换成 `delete_by_ids` 空 IN、`document_rm` None、硬编码 service，命中 3 GT；GT2/3（事务/性能）仍漏。典型候选采样波动。 |
| vllm-project__vllm@075f1b5 | 2 | 3/1/1 B40.0 | 3/1/1 B40.0 | 0/0/0 B0.0 | 两轮都优于 OCR（1 命中），额外 2 条同文件不匹配项、漏 1 GT；主要问题是 precision 还有提升空间，不构成语言差距。 |
| vllm-project__vllm@a800045 | 1 | 4/1/1 B40.0 | 3/1/1 B50.0 | 0/0/0 B0.0 | 两轮命中唯一 GT，优于 OCR；额外 finding 使 precision 40/50%，问题同“多报不中”。 |

## 5. 优先排查方向

1. **precision 治理优先于召回**：Rust/Python 的召回已不低于 OCR，差距来自无参考文件额外输出、同根因重复输出、风格/可读性/可维护 nit。优先研究对同根因跨文件/同文件近似 finding 的合并，以及大型变更中对 docs/测试/注释类低价值项的收敛（不建议简单按 P3 全局过滤，历史大 diff 上 P3 也有信号）。
2. **核对非参考文件输出是否有价值**：`openai codex`、`browser-use`、`vllm 134705b`、`langflow bcfe6f9` 的额外 finding 很多是合理但非 GT 的问题；评估是否应输出需要产品取舍，不应直接在评测侧当错。
3. **修判分匹配字段异常**：Judge 返回 Match 但 `matched_gt_indices` 为空（R1 4 条、R2 3 条）会丢真命中；建议查 `pipeline`/`judge.py` 解析逻辑（尤其 `vllm@3fe1893` R1）。
4. **候选稳定性**：langflow 9513d15、ragflow f189316/7051234 说明同配置下候选主题和数量仍会漂移；修复方向仍是验证层稳定性/候选覆盖，不能靠调置信度阈值解决（本轮 confidence.min=0 已关闭过滤）。
5. **复核验证器误拒**：`vllm@3fe1893` profiling GT1 在 R1 被验证器以 `wrong_claim` 拒绝，参考判官认为方向成立；需要人工看真实代码确认谁对。
