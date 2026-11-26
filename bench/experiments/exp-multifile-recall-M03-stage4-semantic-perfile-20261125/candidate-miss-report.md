# Stage 4 · candidate 未报归因

- 数据：D:/Project/bench/aacr-bench/evaluation/results/iterF91-multifile34/reviewpi/exp-multifile-recall-M03-stage4-20261125
- judge：metrics_claude_20261125_chunkmerge_round_2.json（单轮）
- 只看 status=candidate 的 hunk：这些 hunk 已有 finding，但 judge 未覆盖其中 GT。

## 总览

- candidate hunk 198 个；含 GT 的 105；含未报 GT 的 70
- candidate hunk 内 GT 190，覆盖 90（47.4%），未报 100
- candidate hunk 内 findings 298；平均每个 candidate hunk 1.51 条
- 无 GT 的 candidate hunk 93（47.0%）

## 未报 GT 的分类

| 类别 | 未报 GT | 占比 | 含义 |
|---|---:|---:|---|
| partial-multiple | 33 | 33.0% | 多条 finding 命中部分 GT，仍漏其他 GT |
| none-match-single | 29 | 29.0% | 一条 finding，但该 hunk 的 GT 一条都没命中 |
| partial-single | 24 | 24.0% | 一条 finding 命中部分 GT，仍漏其他 GT |
| none-match-multiple | 14 | 14.0% | 多条 finding，但该 hunk 的 GT 一条都没命中 |
| candidate-no-finding | 0 | 0.0% | 账本 candidate 但审计无对应 finding（异常） |
| other | 0 | 0.0% | 其他 |

## 分档

| 档位 | candidate hunk | 含 GT | GT | 覆盖 | 未报 | findings | 平均 findings/hunk | 单 finding 全未中 | 多 finding 全未中 | 单 finding 部分命中 | 多 finding 部分命中 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 6-10 | 60 | 41 | 82 | 47.6% | 43 | 95 | 1.58 | 10 | 6 | 13 | 14 |
| 11-20 | 104 | 46 | 79 | 48.1% | 41 | 157 | 1.51 | 14 | 7 | 6 | 14 |
| 21+ | 34 | 18 | 29 | 44.8% | 16 | 46 | 1.35 | 5 | 1 | 5 | 5 |

## 判读

- candidate hunk 的 GT 覆盖只有 47.4%；1.51 条 findings/hunk，而 GT 是 1.81 条/含 GT 的 hunk。
- **57.0% 的未报 GT 属于“命中了一部分，仍漏其他”**：同一 hunk 有多个 GT，模型报了 1–2 条就停。
- **43.0% 的未报 GT 是“finding 与该 hunk 的 GT 完全不对应”**：抽查多为模型报了同 hunk 的另一个问题；不是多报一条就能解决。
- **47.0% 的 candidate hunk 没有 GT**：候选产出有相当一部分落在 GT 之外，precision 仍是独立杠杆。
- 因此下一步不是再做 no-issue/回执，而是二选一或并行：
  1. **同一 hunk 多根因枚举**：明确要求列出该 hunk 内所有独立缺陷，不合并、不只报最显眼的一条；目标覆盖 partial 的 57%。
  2. **candidate 选择/范围**：针对 none-match 与无 GT 的 candidate hunk，检查是否应提高候选门槛或收窄报告范围；目标提 precision，而不是继续扩 recall。

## 未报最多的 hunk

| 实例 | 档位 | 文件#hunk | GT | 覆盖 | 未报 | findings | 未报 GT 标题（截断） |
|---|---|---|---:|---:|---:|---:|---|
| google-gemini__gemini-cli@77ea28a | 6-10 | packages/core/src/tools/mcp-client.ts#8 | 4 | 0 | 4 | 1 | `discoverPrompts` stores `response.prompts` directly. Consider normalizing to an empty array when absent to avoid `undef |
| google-gemini__gemini-cli@77ea28a | 6-10 | packages/cli/src/ui/commands/promptCommands.ts#1 | 8 | 5 | 3 | 8 | The argument parser for prompt commands exclusively handles named arguments (e.g., `--key=value`) but lacks support for  |
| alibaba__spring-ai-alibaba@4bc7305 | 6-10 | spring-ai-alibaba-jmanus/src/main/java/com/alibaba/cloud/ai/example/manus/tool/browser/actions/MoveToAndClickAction.java#1 | 5 | 2 | 3 | 3 | Potential NPE risk: getBrowserDebug() returns Boolean (wrapper type) which can be null if the configuration is not set.  |
| immich-app__immich@d38f1f5 | 6-10 | web/src/service-worker/index.ts#1 | 4 | 1 | 3 | 5 | Error handling issue: URL construction can throw an error if the urlstring is malformed. This could crash the service wo |
| comfyanonymous__ComfyUI@4dcd698 | 11-20 | comfy_extras/nodes_train.py#1 | 7 | 5 | 2 | 15 | Training loop: `sigma = torch.tensor([sigma])` creates a CPU tensor by default. If the model runs on GPU, this can cause |
| langflow-ai__langflow@bcfe6f9 | 11-20 | src/backend/base/langflow/serialization/serialization.py#1 | 4 | 2 | 2 | 10 | Potential logic bug: `_serialize_primitive` returns `None` both for the valid primitive value `None` and for “not a prim |
| immich-app__immich@5f47591 | 11-20 | server/src/repositories/person.repository.ts#11 | 3 | 1 | 2 | 2 | The getFaceForFacialRecognitionJob method has a complex query with multiple joins. Consider adding error handling for da |
| keycloak__keycloak@04ad5d5 | 11-20 | test-framework/clustering/src/main/java/org/keycloak/testframework/server/ClusteredKeycloakServer.java#1 | 3 | 1 | 2 | 2 | Avoid relying on Java `assert` for runtime validation. Assertions are typically disabled in production/test runs unless  |
| unionlabs__union@d840723 | 11-20 | lib/voyager-core/src/lib.rs#2 | 3 | 1 | 2 | 2 | Consider deriving `Copy` and `Default` for `Timestamp` since it wraps a primitive `u64`. This improves ergonomics by all |
| lvgl__lvgl@e526b2a | 21+ | src/others/xml/lv_xml_style.c#2 | 3 | 1 | 2 | 1 | Buffer overflow due to incorrect array allocation size; counting spaces as items without accounting for the final elemen |
| lvgl__lvgl@e526b2a | 21+ | src/others/xml/parsers/lv_xml_spangroup_parser.c#2 | 3 | 1 | 2 | 1 | Potential memory leak: If `lv_obj_add_event_cb` fails, the duplicated `fmt` string will not be freed. Consider checking  |
| lvgl__lvgl@e526b2a | 21+ | src/others/xml/parsers/lv_xml_tabview_parser.c#1 | 3 | 1 | 2 | 2 | Type mismatch: lv_tabview_get_tab_count returns uint32_t, but btn_cnt is declared as int32_t. This could cause issues wi |
| google-gemini__gemini-cli@77ea28a | 6-10 | packages/cli/src/ui/commands/mcpCommand.ts#5 | 3 | 1 | 2 | 1 | `if (descLines)` is always truthy because `split('\n')` always returns an array. This makes the `else` branch effectivel |
| immich-app__immich@91b3b6a | 6-10 | e2e/src/api/specs/library.e2e-spec.ts#5 | 3 | 1 | 2 | 1 | Test isolation/cleanup: this spec renames/moves files and creates directories. If the test fails mid-way, subsequent tes |
| immich-app__immich@b7a1255 | 6-10 | server/src/services/notification.service.ts#4 | 3 | 1 | 2 | 1 | Missing defensive programming idioms surrounding external dependency invocations expose consumers risks associated with  |
| kestra-io__kestra@0ec45f0 | 6-10 | core/src/main/java/io/kestra/core/runners/pebble/functions/FileExistsFunction.java#1 | 3 | 1 | 2 | 1 | Potential NPE/ClassCast risk: `context.getVariable("flow")` / `execution` are unchecked casts and then dereferenced (`fl |
| kestra-io__kestra@3c2a276 | 6-10 | core/src/main/java/io/kestra/core/models/tasks/runners/TaskRunner.java#3 | 3 | 1 | 2 | 2 | Although ScriptService.replaceInternalStorage handles null inputs by returning empty lists, there's still a theoretical  |
| ollama__ollama@2ed14f2 | 6-10 | server/internal/client/ollama/registry.go#11 | 3 | 1 | 2 | 1 | Potential nil/empty header handling: `Content-Location` is required to build chunk download URLs, but if the header is m |
| bluewave-labs__Checkmate@32b54dd | 11-20 | server/src/db/mongo/MongoDB.js#2 | 2 | 0 | 2 | 1 | `runMigrations()` is executed *after* `logger.info('Connected...')`. If migrations fail, logs will still claim successfu |
| comfyanonymous__ComfyUI@4dcd698 | 11-20 | comfy/ldm/cosmos/blocks.py#1 | 2 | 0 | 2 | 2 | Potential API/logic issue: the checkpoint path calls `block` with *positional* args only, while the normal path passes ` |
| comfyanonymous__ComfyUI@4dcd698 | 11-20 | comfy/weight_adapter/base.py#3 | 2 | 0 | 2 | 1 | Possible shape logic issue: `up.reshape(up.size(0), up.size(1))` (and same for `down`) will fail for conv weights where  |
| facebook__react@b045f18 | 11-20 | packages/react-reconciler/src/ReactFiberBeginWork.js#2 | 2 | 0 | 2 | 2 | The `updateActivityComponent` function creates an Offscreen child fiber internally. A few questions:

1. Should there be |
| ollama__ollama@b6002f6 | 21+ | ml/backend/ggml/ggml.go#1 | 2 | 0 | 2 | 1 | The use of `C.GoBytes` with `C.int` cast for the length creates a risk of data truncation. `C.int` is typically 32-bit,  |
| kestra-io__kestra@0ec45f0 | 6-10 | core/src/main/java/io/kestra/core/runners/pebble/functions/FileEmptyFunction.java#1 | 2 | 0 | 2 | 3 | Authorization check appears to compute `isFileFromCurrentExecution` but then reads using `flow` tenantId/namespace even  |
| ollama__ollama@2ed14f2 | 6-10 | server/internal/client/ollama/registry.go#8 | 2 | 0 | 2 | 4 | Resource leak: `defer chunked.Close()` is called inside the loop, which means all chunked objects will remain open until |

