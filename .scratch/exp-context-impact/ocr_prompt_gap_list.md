# OCR-only covered GT missed by matched-108 (121)


## c (13)

- `mpv-player__mpv@dbd327d` **misc/random.c:93-99** [File Level] (cand_same_hunk_other)
  - mp_rand_in_range32(): `mp_round_next_power_of_2()` explicitly returns 0 on overflow (e.g. for values needing 2^32). If `range > 0x80000000`, `mp_round_next_power_of_2(range)` becomes 0, so `mask` underflows to `UINT32_MAX`. The rejection loop still terminates 
- `lvgl__lvgl@e526b2a` **src/layouts/grid/lv_grid.c:194-194** [File Level] (no_issue)
  - Early return here may cause memory leak. Consider calling `calc_free(&c)` before returning to ensure dynamically allocated arrays within `c` (i.e., x, y, w, h) are properly freed.
- `lvgl__lvgl@e526b2a` **src/others/xml/lv_xml_style.c:295-295** [Diff Level] (cand_same_hunk_other)
  - Casting away const qualifier from `value` parameter risks modifying read-only memory; the `const char*` should not be cast to `char*` as it may point to immutable string data, potentially causing undefined behavior when tokenization operations modify the buffe
- `lvgl__lvgl@e526b2a` **src/others/xml/parsers/lv_xml_obj_parser.c:908-914** [Diff Level] (cand_same_hunk_other)
  - Potential buffer overflow risk: The loop counts spaces to determine item count, but doesn't validate that sub_value strings don't exceed expected bounds. Also, accessing sub_value[0] and sub_value[1] without checking length first could lead to out-of-bounds ac
- `lvgl__lvgl@e526b2a` **src/others/xml/parsers/lv_xml_spangroup_parser.c:101-101** [Diff Level] (not_reached_file_unread)
  - Span text binding implementation has a use-after-free vulnerability: Observer retains reference to span after deletion, causing memory corruption when subject updates. The binding mechanism needs proper cleanup to unsubscribe observers when spans are destroyed
- `lvgl__lvgl@e526b2a` **src/others/xml/parsers/lv_xml_tabview_parser.c:100-100** [Repo Level] (not_reached_hunk_read)
  - NULL pointer dereference risk in lv_xml_tabview_tab_button_create; index_str may be NULL when "index" attribute is absent, causing lv_xml_atoi to crash without validation.
- `lvgl__lvgl@e526b2a` **src/others/xml/parsers/lv_xml_tabview_parser.c:100-106** [Diff Level] (not_reached_hunk_read)
  - Potential issue with negative index handling. The code compares LV_ABS(index_int) with btn_cnt but keeps the original negative index. Consider using the absolute value consistently or handle negative indices differently.
- `lvgl__lvgl@e526b2a` **src/widgets/span/lv_span.c:212-214** [Diff Level] (cand_same_hunk_other)
  - Variable argument list not properly cleaned up on error path. The function returns without calling va_end(args) when text allocation fails, violating the C standard requirement for matching va_start/va_end pairs and potentially causing undefined behavior.
- `lvgl__lvgl@e526b2a` **src/others/xml/parsers/lv_xml_spangroup_parser.c:100-100** [Diff Level] (not_reached_file_unread)
  - The code introduces a custom event callback for freeing a duplicated format string. Replace `free_fmt_event_cb` with the built-in `lv_event_free_user_data_cb` to avoid code duplication and align with existing memory management patterns.
- `timescale__timescaledb@2568b01` **tsl/src/hypercore/hypercore_handler.c:3899-3899** [File Level] (no_issue)
  - Performance/robustness: `RelationGetHypercoreInfo(rel)` is called inside the inner loop for every attribute. If the function is non-trivial (cache lookup) this is avoidable overhead, and repeated calls increase chances of hitting invalidation edge cases. Fetch
- `mpv-player__mpv@0729afe` **player/command.c:7778-7781** [Repo Level] (cand_same_hunk_other)
  - Behavior change: previously the IPC restart ran on init (`init || ...`). Now init callbacks (`co==NULL`) will not restart IPC. If IPC must be (re)initialized on startup or when config is first applied, this could be a regression. Verify startup path now calls 
- `timescale__timescaledb@f84194c` **tsl/src/compression/compression.c:1268-1270** [File Level] (not_reached_hunk_read)
  - Potential memory leak: `row_compressor->per_row_ctx` is allocated in `row_compressor_init` but is not deleted here.   Although `MemoryContextReset` is called on it during execution, the context itself should be deleted when the compressor is closed to avoid le
- `timescale__timescaledb@f84194c` **tsl/src/compression/compression.c:1359-1361** [Repo Level] (not_reached_hunk_read)
  - AttrMap initialization: build_decompress_attrmap doesn't explicitly initialize attrMap->attnums[] for unmatched columns; depending on make_attrmap implementation, entries could be 0 and later treated as a real attnum. Recommend setting all entries to InvalidAt

## cpp (11)

- `FreeCAD__FreeCAD@290bdc7` **src/Mod/TechDraw/App/EdgeWalker.cpp:453-458** [Repo Level] (no_issue)
  - The `edge_t` type (boost::adjacency_list edge descriptor) contains three members: `m_source`, `m_target`, and `m_eproperty`. Only `m_source` and `m_target` are initialized here, but `m_eproperty` is left uninitialized. This could lead to undefined behavior if 
- `FreeCAD__FreeCAD@290bdc7` **src/Mod/TechDraw/App/EdgeWalker.h:81-81** [Repo Level] (no_issue)
  - The edge_t member 'ed' is only partially initialized here. Consider ensuring all members of edge_t are properly initialized to prevent undefined behavior.
- `lvgl__lvgl@e526b2a` **src/others/xml/lv_xml.h:24-24** [Repo Level] (not_reached_file_unread)
  - Including lv_xml_widget.h in lv_xml.h creates a circular dependency since lv_xml_widget.h itself includes lv_xml.h, leading to fragile header ordering, unnecessary coupling, and increased compile times.
- `lvgl__lvgl@e526b2a` **src/widgets/span/lv_span.h:103-103** [Diff Level] (not_reached_file_unread)
  - The variadic function `lv_span_set_text_fmt` lacks the required `LV_FORMAT_ATTRIBUTE(2, 3)` annotation, preventing compile-time format string validation and deviating from the established pattern used for similar printf-style functions throughout the codebase.
- `lvgl__lvgl@e526b2a` **src/widgets/span/lv_span.h:139-139** [Diff Level] (not_reached_file_unread)
  - The printf-like variadic function `lv_spangroup_set_span_text_fmt` is missing the required `LV_FORMAT_ATTRIBUTE(3, 4)` annotation, preventing compile-time format string validation. The format string parameter is at position 3 and variadic arguments start at po
- `electron__electron@2cc5656` **shell/browser/serial/serial_chooser_controller.h:74-74** [Repo Level] (not_reached_hunk_read)
  - The `IsWirelessSerialPortOnly` method should be marked `const` as it does not modify object state.
- `opencv__opencv@79afad9` **modules/python/src2/cv2_convert.hpp:196-206** [Diff Level] (not_reached_hunk_read)
  - The `to` function only handles `PyLong_Check(obj)` but doesn't handle `PyInt_Check(obj)`. Similar converters in this file (e.g., unsigned int, uint64_t) handle both PyInt and PyLong for Python 2 compatibility. This could cause conversion failures when the Pyth
- `opencv__opencv@79afad9` **modules/videoio/misc/java/src/cpp/videoio_converters.hpp:12-12** [File Level] (not_reached_file_unread)
  - Storing a thread-specific `JNIEnv*` in `JavaStreamReader` risks undefined behavior when accessed from non-creation threads. Replace with `JavaVM*` storage and use `GetEnv`/`AttachCurrentThread` for thread-safe JNI access.
- `FreeCAD__FreeCAD@699b45c` **src/Base/StackWalker.cpp:813-813** [Diff Level] (not_reached_hunk_read)
  - The `NumSymTypes` case in the symbol type switch should implement `assert(false && "Unreachable")` to explicitly enforce unreachable semantics and facilitate future C++23 migration to `std::unreachable()`.
- `opencv__opencv@e3e45c8` **samples/cpp/tutorial_code/ImgTrans/HoughLines_Demo.cpp:75-75** [Diff Level] (no_issue)
  - The fixed string 'Edge Thres: input' does not require snprintf; change edge_thresh_label to a const char* pointer to avoid unnecessary copying.
- `ClickHouse__ClickHouse@d67628c` **src/Processors/Executors/PipelineExecutor.cpp:381-386** [Diff Level] (cand_same_hunk_other)
  - Using `std::try_to_lock` here can cause missed spawns: if another thread holds `spawn_lock`, this call returns early and relies on some future trigger to call `spawnThreads()` again. If no further trigger happens, the executor may end up under-spawned. Conside

## go (13)

- `ollama__ollama@b6002f6` **kvcache/encoder.go:94-94** [Diff Level] (not_reached_hunk_read)
  - Potential panic/semantic change: switching to `batch.Positions.Ints()[...]` assumes `Ints()` returns a non-nil slice with at least the required length and that it stays consistent with `batch.Multimodal[*].Index`. If `Ints()` can return nil/empty (or a newly a
- `ollama__ollama@b6002f6` **model/model.go:285-285** [Diff Level] (not_reached_file_unread)
  - The change from `len(batch.Positions)` to `batch.Positions.Dim(0)` is correct for the new tensor-based API. However, there's a potential nil pointer dereference risk if `batch.Positions` is nil. Consider adding a nil check before calling `Dim(0)`, or ensure th
- `ollama__ollama@c2d08dd` **api/types.go:614-614** [Repo Level] (not_reached_hunk_read)
  - Potential integer overflow: ContextLength() returns uint, but converting to int without bounds checking could result in negative values on 32-bit systems if context length exceeds 2,147,483,647. Consider adding bounds checking or using a different approach to 
- `gofr-dev__gofr@c1a26ad` **pkg/gofr/http_server.go:42-46** [Repo Level] (cand_same_hunk_other)
  - Potential logic/config issue: `LogDisableProbes` is compared to the literal string "true". If this config is ever represented as a boolean, or uses other truthy values ("1", "TRUE"), the condition will silently fail and probes will be logged unexpectedly. Cons
- `ollama__ollama@2ed14f2` **cmd/cmd.go:800-800** [File Level] (cand_same_hunk_other)
  - The change removed digest truncation after prefix removal, causing progress bars to display full 64-character digests instead of the intended 12-character prefixes. This occurred when replacing `resp.Digest[7:19]` with an untruncated `digest` variable after `T
- `ollama__ollama@2ed14f2` **server/internal/cache/blob/chunked.go:32-35** [Diff Level] (cand_same_hunk_other)
  - If the file exists and is larger than `size`, opening it without `os.O_TRUNC` will preserve the extra data at the end of the file. This means the final file will be larger than `size` and potentially corrupt. Consider truncating the file if it is larger than `
- `ollama__ollama@2ed14f2` **server/internal/client/ollama/registry.go:477-482** [File Level] (cand_same_hunk_other)
  - Resource leak: `defer chunked.Close()` is called inside the loop, which means all chunked objects will remain open until the entire Pull() function returns, not when each individual layer download completes. This could lead to excessive open file handles when 
- `mudler__LocalAI@e466450` **core/config/application_config.go:103-103** [Diff Level] (cand_same_hunk_other)
  - Error from os.Hostname() is being ignored. If hostname retrieval fails, MachineTag will be empty which might affect downstream systems expecting this header. Consider handling the error case appropriately, perhaps by using a default value or logging the error.
- `mudler__LocalAI@e466450` **core/http/endpoints/openai/chat.go:174-174** [File Level] (not_reached_hunk_read)
  - **Issue: Header set multiple times**  The `LocalAI-Machine-Tag` header is set here at line 174, and then again at line 330 for streaming responses. This is redundant - the header set at line 174 applies to all response types.  **Suggestion:** Remove the duplic
- `gofr-dev__gofr@2c0c099` **pkg/gofr/testutil/port.go:43-45** [File Level] (not_reached_hunk_read)
  - `GetFreePort` is called three times independently; between calls another process/test can claim a previously-found free port, leading to flaky tests when a service actually binds later. If you need stability, consider reserving ports by keeping listeners open 
- `gofr-dev__gofr@5e284ae` **pkg/gofr/logging/ctx_logger.go:37-37** [File Level] (not_reached_file_unread)
  - **Incorrect Trace Info Injection for Formatted Logging Functions**  The formatted logging methods (Debugf, Logf, Infof, Noticef, Warnf, Errorf, Fatalf) are incorrectly calling `withTraceInfo(args...)` which appends a trace ID map to the variadic arguments.   *
- `microsoft__typescript-go@b970689` **internal/transformers/importelision.go:31-31** [Diff Level] (not_reached_hunk_read)
  - The addition of `ast.KindJSImportDeclaration` to the import case statement is incorrect because `JSImportDeclaration` nodes should have been processed by `typeeraser.go` and thus never reach the `ImportElisionTransformer`.
- `microsoft__typescript-go@b970689` **internal/transformers/importelision.go:169-169** [Diff Level] (not_reached_hunk_read)
  - Adding ast.KindJSImportDeclaration to the switch case is redundant because typeeraser.go is designed to handle JSImportDeclaration nodes.

## java (12)

- `kestra-io__kestra@3c2a276` **script/src/main/java/io/kestra/plugin/scripts/exec/scripts/runners/CommandsWrapper.java:167-179** [File Level] (cand_same_hunk_other)
  - `interpreter`, `beforeCommands`, and `commands` are not initialized in the default constructor, so they can be null here. Passing a null `Property<List<String>>` into `renderCommands`/`ScriptService.replaceInternalStorage(...)` is a likely NPE unless that meth
- `alibaba__spring-ai-alibaba@4bc7305` **spring-ai-alibaba-jmanus/src/main/java/com/alibaba/cloud/ai/example/manus/tool/browser/actions/MoveToAndClickAction.java:48-50** [Repo Level] (cand_same_hunk_other)
  - Potential NullPointerException: `page.viewportSize()` can return null in Playwright (e.g., when running in headless mode without explicit viewport configuration or in certain browser contexts). Accessing `.width` and `.height` directly will throw NPE. Please a
- `kestra-io__kestra@0ec45f0` **core/src/main/java/io/kestra/core/runners/pebble/functions/FileExistsFunction.java:96-97** [File Level] (cand_same_hunk_other)
  - Security/consistency: `isFileUriValid` only checks that the URI string starts with the authorized base path. Ensure the URI is normalized/canonical before comparison to avoid path trickery (e.g., encoded `..` segments or mixed casing/encoding). At minimum, con
- `kestra-io__kestra@06e7c6e` **core/src/main/java/io/kestra/core/utils/TruthUtils.java:12-14** [Repo Level] (no_issue)
  - Logical inconsistency: `isFalsy` returns `false` when condition is `null`, which means null values are treated as "not falsy". In the Assert context, this causes null assertions to incorrectly pass as "successful". Typically, null values should be considered f
- `keycloak__keycloak@805c204` **docs/maven-plugin/src/main/java/org/keycloak/guides/maven/GuideParser.java:13-13** [Diff Level] (no_issue)
  - `tileVisible` is a boolean-like attribute but the regex allows either a quoted string (valueString) OR digits (valueInt). If the template uses unquoted `true/false` (common in FreeMarker), it will not match at all; if it uses digits, `valueString` will be null
- `elastic__elasticsearch@10d682d` **x-pack/plugin/security/cli/src/main/java/org/elasticsearch/xpack/security/cli/CertificateTool.java:333-343** [Diff Level] (not_reached_hunk_read)
  - Potential issue: When `rawCaKeyUsage` is not empty but contains only whitespace/empty elements (e.g., `",,,"` or `"   ,"`), `Strings.splitStringByCommaToArray` returns an empty array. `List.of()` then creates an empty List, which causes `buildKeyUsage` to retu
- `elastic__elasticsearch@10d682d` **x-pack/plugin/security/cli/src/main/java/org/elasticsearch/xpack/security/cli/HttpCertificateCommand.java:1042-1065** [Repo Level] (not_reached_file_read)
  - `readKeyUsage` currently accepts duplicate key-usage entries (e.g. `digitalSignature,digitalSignature`) and also allows an effectively empty list when the user inputs only commas/spaces if trimming leaves empties (you return null on empty token, but `input=","
- `elastic__elasticsearch@10d682d` **x-pack/plugin/security/cli/src/main/java/org/elasticsearch/xpack/security/cli/CertGenUtils.java:124-143** [Repo Level] (not_reached_hunk_read)
  - `KEY_USAGE_BITS` is introduced as a public constant but (in this class) it is not used anywhere. Exposing an extra public map increases API surface and maintenance burden, and can confuse readers (two sources of truth: `KEY_USAGE_MAPPINGS` vs `KEY_USAGE_BITS`)
- `keycloak__keycloak@04ad5d5` **test-framework/clustering/src/main/java/org/keycloak/testframework/server/ClusteredKeycloakServer.java:47-47** [File Level] (cand_same_hunk_other)
  - Potential NPE when resolving classpath dir: `getResource(".")` can return null depending on classloader/environment (e.g., certain test runners). Consider null-checking and throwing a clearer exception. Also, `getProjectDir(...).getParent().getParent()` assume
- `keycloak__keycloak@04ad5d5` **test-framework/clustering/src/main/java/org/keycloak/testframework/server/ClusteredKeycloakServer.java:71-71** [Diff Level] (cand_same_hunk_other)
  - Avoid relying on Java `assert` for runtime validation. Assertions are typically disabled in production/test runs unless explicitly enabled, so this check may not execute. If the method can be called with null, prefer an explicit `Objects.requireNonNull(imagePe
- `elastic__elasticsearch@e355340` **server/src/main/java/org/elasticsearch/repositories/blobstore/BlobStoreRepository.java:1839-1843** [Repo Level] (not_reached_hunk_read)
  - Potential performance regression: `SNAPSHOT_FORMAT.write(...)` is now executed inline (no `executor.execute(...)`). If this write performs blocking IO to the blob store, it will directly occupy a SNAPSHOT thread and may reduce throughput / increase tail latenc
- `elastic__elasticsearch@e355340` **server/src/main/java/org/elasticsearch/snapshots/SnapshotsService.java:1431-1432** [File Level] (not_reached_hunk_read)
  - Potential NPE: `SnapshotsInProgress.get(clusterService.state()).snapshot(snapshot)` may return `null` if the snapshot entry is removed/changed between queuing `SnapshotFinalization` and execution (bigger window now that execution is async). `entry.failure()` a

## php (4)

- `appwrite__appwrite@710b8bd` **src/Appwrite/Platform/Modules/Proxy/Http/Rules/Redirect/Create.php:87-88** [File Level] (no_issue)
  - When `_APP_CONSOLE_DOMAIN` is set, `_APP_DOMAIN` is used as a fallback but is not independently added to `$deniedDomains`. If `_APP_DOMAIN` differs from `_APP_CONSOLE_DOMAIN` (e.g., separate API and Console domains), `_APP_DOMAIN` remains unprotected. It is re
- `appwrite__appwrite@710b8bd` **app/controllers/api/console.php:46-47** [Diff Level] (not_reached_hunk_read)
  - The environment variable lookup `System::getEnv('_APP_CONSOLE_DOMAIN', System::getEnv('_APP_DOMAIN', ''))` is called twice on consecutive lines (lines 46 and 47). This duplicates the logic and is inefficient. Consider storing the domain value in a variable fir
- `filamentphp__filament@77874d0` **packages/actions/src/Exports/Jobs/PrepareCsvExport.php:78-80** [File Level] (cand_same_hunk_other)
  - Using array index access [0] on a Collection object is not recommended. Use Collection methods like first() and shift() instead for better readability and safety.
- `filamentphp__filament@d47632c` **packages/support/src/helpers.php:184-188** [File Level] (cand_same_hunk_other)
  - Potential SQL correctness/safety issue: building `$column = "json_extract({$field}{$path})"` assumes `$path` already includes the comma and is correctly quoted/escaped, and that JSON extraction syntax matches the current connection settings (e.g., MySQL vs Mar

## python (9)

- `infiniflow__ragflow@7051234` **api/apps/api_app.py:618-621** [Repo Level] (not_reached_hunk_read)
  - The method `DocumentService.get_doc_ids_by_doc_names` returns `None` if no documents are found. This will cause a `TypeError` when checking `if doc_id not in doc_ids` and an `AttributeError` when calling `doc_ids.append(doc_id)`. Please ensure `doc_ids` is ini
- `infiniflow__ragflow@7051234` **api/db/services/user_canvas_version.py:38-38** [File Level] (not_reached_hunk_read)
  - The class method `delete_all_versions` uses a hardcoded service reference instead of the class reference `cls` for bulk deletion. Replace `UserCanvasVersionService.delete_by_ids` with `cls.delete_by_ids` to properly support inheritance and maintain encapsulati
- `langflow-ai__langflow@9513d15` **src/backend/base/langflow/graph/vertex/base.py:658-659** [File Level] (cand_same_hunk_other)
  - The `with suppress(asyncio.CancelledError)` context manager around `pending_task.cancel()` is redundant since `Task.cancel()` does not raise `CancelledError` (it only schedules cancellation); remove the unnecessary suppression.
- `comfyanonymous__ComfyUI@4dcd698` **comfy/ldm/cosmos/blocks.py:800-800** [File Level] (not_reached_hunk_read)
  - The checkpointing implementation exclusively processes blocks during training, omitting the forward pass for evaluation which breaks inference. This critical logic gap requires adding non-checkpointed block execution for non-training scenarios.
- `comfyanonymous__ComfyUI@4dcd698` **comfy_extras/nodes_train.py:111-112** [Diff Level] (cand_same_hunk_other)
  - `load_and_process_images`: for resize_method == "Pad" you currently just `resize` (same as Stretch), which is logically incorrect (pad should preserve aspect ratio and add borders). Either implement true padding or rename option to avoid misleading behavior.  
- `comfyanonymous__ComfyUI@4dcd698` **comfy/weight_adapter/base.py:15-16** [Repo Level] (not_reached_hunk_read)
  - The `dora_scale` argument is defined as `torch.Tensor` which implies it is mandatory. However, in many cases (like standard LoRA), this scale is not present. It is recommended to change the type hint to `Optional[torch.Tensor]` and possibly provide a default v
- `vllm-project__vllm@134705b` **vllm/logger.py:55-58** [Diff Level] (not_reached_hunk_read)
  - Serious logic issue: The @lru_cache decorator caches based on ALL arguments including *args, which breaks the 'print once' semantics. When the same message format is logged with different argument values (e.g., logger.info_once('Value: %s', 1) then logger.info
- `infiniflow__ragflow@f189316` **rag/utils/infinity_conn.py:577-577** [Repo Level] (cand_same_hunk_other)
  - The code accesses `clmns[v]` without verifying `v` exists as a key, risking KeyError during 'remove' handling when `v` is a string.
- `langflow-ai__langflow@bcfe6f9` **src/backend/base/langflow/graph/vertex/vertex_types.py:481-484** [Repo Level] (not_reached_file_unread)
  - Potential runtime error: dict_to_codeblock() now uses serialization.serialize(), whose fallback may return the original object (non-JSON-serializable). Then json.dumps(serialized) can raise `TypeError: Object of type ... is not JSON serializable`.  Suggestion:

## rust (8)

- `unionlabs__union@d840723` **lib/voyager-core/src/lib.rs:328-329** [Diff Level] (cand_same_hunk_other)
  - Consider deriving `Copy` and `Default` for `Timestamp` since it wraps a primitive `u64`. This improves ergonomics by allowing copy semantics and default initialization.  Additionally, adding `#[serde(transparent)]` is recommended to ensure the struct is serial
- `unionlabs__union@d840723` **voyager/modules/state/movement/src/main.rs:148-148** [Diff Level] (not_reached_hunk_read)
  - Aptos timestamps are typically in microseconds (as seen in `hubble/src/indexer/aptos/block_handle.rs`), but `Timestamp::from_nanos` expects nanoseconds. This will result in a timestamp that is 1000x smaller than expected. You should multiply `timestamp` by 100
- `unionlabs__union@d840723` **voyager/modules/state/movement/src/main.rs:148-148** [Diff Level] (not_reached_hunk_read)
  - `Timestamp` is a `u64` nanoseconds newtype. Here `timestamp` comes from `latest_timestamp(...)` as a raw integer—please ensure the RPC contract guarantees this value is **nanoseconds**, otherwise wrapping with `Timestamp::from_nanos` will skew time. Consider r
- `unionlabs__union@d840723` **voyager/modules/consensus/cometbls/src/main.rs:168-172** [Repo Level] (not_reached_file_unread)
  - The `Timestamp::from_nanos` method returns `Timestamp` directly (not a `Result`), so chaining `.try_into().expect(...)` is redundant and incorrect. The `try_into()` call is unnecessary here since `from_nanos` already produces the correct type.
- `unionlabs__union@d840723` **voyager/modules/consensus/ethereum/src/main.rs:167-180** [Diff Level] (cand_same_hunk_other)
  - Using .unwrap() after conversions can cause panics if the conversion fails. Consider using proper error handling with ? operator or providing more descriptive error messages.
- `unionlabs__union@d840723` **voyager/modules/consensus/movement/src/main.rs:165-165** [Repo Level] (cand_same_hunk_other)
  - There appears to be an unnecessary double conversion here. After creating a Timestamp with `Timestamp::from_nanos(timestamp)`, applying `.try_into().unwrap()` seems redundant. Consider removing the extra conversion if Timestamp::from_nanos already produces the
- `unionlabs__union@d840723` **voyager/modules/consensus/tendermint/src/main.rs:162-164** [Diff Level] (not_reached_file_unread)
  - Using `expect("should be fine")` is not proper error handling. If the conversion fails, it will panic and crash the application. Consider using proper error handling with `map_err()` to convert the error to an appropriate RPC error instead of panicking.
- `unionlabs__union@d840723` **voyager/modules/state/movement/src/main.rs:148-148** [Diff Level] (not_reached_hunk_read)
  - The `.try_into().unwrap()` call is unnecessary here. `Timestamp::from_nanos(timestamp)` already returns a `Timestamp` type directly, which matches the function's return type `RpcResult<Timestamp>`. The additional conversion attempt serves no purpose and adds u

## shell (1)

- `ClickHouse__ClickHouse@f9987c8` **tests/queries/0_stateless/03518_key_condition_binary_search.sh:25-25** [Diff Level] (cand_same_hunk_other)
  - Incorrect time zone string casing in DateTime64 column definition: 'Asia/shanghai' must be 'Asia/Shanghai' to avoid BAD_ARGUMENTS exception.

## svelte (3)

- `immich-app__immich@d38f1f5` **web/src/lib/components/asset-viewer/photo-viewer.svelte:75-75** [Diff Level] (not_reached_hunk_read)
  - `preloadImageUrl()` triggers `immichAsset(url)` in the SW, which fetches and caches the response, but it does not guarantee the browser image pipeline (decode cache) is warmed the same way as `new Image().src = ...`. This may reduce the perceived benefit of pr
- `immich-app__immich@d38f1f5` **web/src/lib/components/asset-viewer/photo-viewer.svelte:162-173** [Diff Level] (no_issue)
  - The `cancelImageUrl` call uses `imageLoaderUrl` which is a `$derived` reactive value. In Svelte 5, when the cleanup function from `onMount` runs during component unmount, reactive derived values may have already been disposed or return stale values. This could
- `immich-app__immich@d38f1f5` **web/src/lib/components/assets/thumbnail/image-thumbnail.svelte:64-72** [File Level] (no_issue)
  - Potential resource leak: If the `url` prop changes while the component is mounted, the previous URL's pending fetch request won't be cancelled. Only the final URL value will be cancelled when the component unmounts. Consider implementing an update mechanism to

## typescript (47)

- `cline__cline@ca7f02b` **src/shared/proto-conversions/state/settings-conversion.ts:12-12** [Repo Level] (not_reached_hunk_read)
  - Field name inconsistency with protobuf schema. The protobuf definition in state.proto defines this field as 'task_id' (line 27), but the code is mapping to 'ulid'. This will break protobuf serialization/deserialization because field names must match the protob
- `cline__cline@ca7f02b` **src/shared/proto-conversions/state/settings-conversion.ts:139-139** [Repo Level] (not_reached_file_read)
  - Field name should match protobuf schema. The protobuf definition defines this field as 'task_id', so the mapping should use 'task_id' to ensure proper protobuf serialization/deserialization. Map to the 'ulid' property.
- `immich-app__immich@5f47591` **server/src/utils/database.ts:29-39** [Diff Level] (no_issue)
  - The type logic here appears to force nullability on the return type, which contradicts the comment "not set all properties as nullable".  Since `Nullable<T>` is typically `T | null`, the check `Type extends Nullable<infer N>` (equivalent to `Type extends N | n
- `immich-app__immich@5f47591` **server/src/dtos/person.dto.ts:249-260** [File Level] (not_reached_hunk_read)
  - Duplicate code detected. The `mapFaces` function now manually inlines all properties that were previously handled by `mapFacesWithoutPerson`. This creates code duplication and increases maintenance burden. Consider restoring the spread operator usage: `...mapF
- `immich-app__immich@5f47591` **server/src/repositories/person.repository.ts:113-113** [Diff Level] (not_reached_hunk_read)
  - The `@GenerateSql` decorator parameters still expect entity objects with `id` properties, but the `delete` method now accepts an array of raw string IDs instead.   Update the decorator's `params` configuration to use `[[DummyValue.UUID]]` to match the new stri
- `immich-app__immich@5f47591` **server/src/repositories/person.repository.ts:337-337** [Diff Level] (not_reached_hunk_read)
  - The `?? null` is incorrectly applied to the promise object (which is always truthy) rather than the resolved value, making it ineffective for converting `undefined` to `null`; remove the nullish coalescing operator.
- `google-gemini__gemini-cli@c6e6248` **integration-tests/test-helper.ts:323-326** [File Level] (cand_same_hunk_other)
  - If `options.stdin` is an empty string, this branch won’t run, and stdin won’t be closed. Prefer checking `options.stdin !== undefined` so callers can intentionally send empty input and still close stdin to avoid child waiting for EOF.  ```suggestion     if (op
- `infiniflow__ragflow@2d06022` **web/src/components/api-service/embed-modal/index.tsx:81-81** [File Level] (cand_same_hunk_other)
  - Label 'avatarHidden' implies checking hides avatar, but implementation shows avatar when checked. Consider renaming label to 'showAvatar' or invert logic for intuitive UX.
- `bluewave-labs__Checkmate@32b54dd` **client/src/Pages/Incidents/Components/IncidentTable/index.jsx:27-29** [Diff Level] (not_reached_hunk_read)
  - GetTooltip function uses useTheme() hook but is not defined as a React component. This violates React's rules of hooks. Convert it to a proper React component or move the hook usage to a parent component.
- `bluewave-labs__Checkmate@32b54dd` **server/src/db/mongo/migration/0001_migrateStatusWindowThreshold.js:5-9** [Diff Level] (not_reached_hunk_read)
  - For improved performance with larger datasets, consider collecting promises from monitor.save() calls then resolving them concurrently using Promise.all(). This avoids sequential awaits which can slow migrations significantly.
- `bluewave-labs__Checkmate@32b54dd` **server/src/db/mongo/migration/index.js:3-5** [Diff Level] (no_issue)
  - The `runMigrations` function is an async function but lacks error handling. According to the async processing guidelines, async functions must include appropriate error handling. If `migrateStatusWindowThreshold()` throws an unhandled error, it could result in
- `bluewave-labs__Checkmate@32b54dd` **server/src/service/infrastructure/networkService.js:299-305** [Diff Level] (cand_same_hunk_other)
  - The ambiguous match check logic is flawed. Since `targetContainer` is already assigned using priority-based selection (`exactIdMatch || exactNameMatch || partialIdMatch`), only one match type can exist at a time. The `matchTypes.length > 1` condition will neve
- `bluewave-labs__Checkmate@32b54dd` **server/src/db/mongo/migration/0001_migrateStatusWindowThreshold.js:8-8** [Diff Level] (not_reached_hunk_read)
  - **Issue: Using console.log in production code**  Replace `console.log` with proper logging using the logger instance. Console logs are not ideal for production environments as they: - Cannot be controlled via log levels - Are harder to aggregate and monitor - 
- `bluewave-labs__Checkmate@29e03a6` **.github/scripts/download-translations.js:10-13** [Diff Level] (cand_same_hunk_other)
  - Missing validation for required environment variables POEDITOR_API_TOKEN and POEDITOR_PROJECT_ID; add explicit checks to exit with error if unset.
- `bluewave-labs__Checkmate@29e03a6` **.github/scripts/download-translations.js:12-12** [Diff Level] (cand_same_hunk_other)
  - `LANGUAGES` parsing should trim whitespace and drop empty entries (e.g. `"tr, en,"`). Otherwise you may request an empty/invalid language code.  ```suggestion const LANGUAGES = (process.env.LANGUAGES || 'tr,en')   .split(',')   .map(s => s.trim())   .filter(Bo
- `google-gemini__gemini-cli@77ea28a` **packages/cli/src/ui/commands/mcpCommand.ts:186-188** [Diff Level] (no_issue)
  - The DISCONNECTED status message only shows tools count but not prompts count, which is inconsistent with the CONNECTED status behavior. When the server is disconnected (cached state), both tools and prompts counts should be displayed.
- `google-gemini__gemini-cli@77ea28a` **packages/cli/src/ui/commands/mcpCommand.ts:255-263** [Diff Level] (no_issue)
  - `if (descLines)` is always truthy because `split('\n')` always returns an array. This makes the `else` branch effectively unreachable. If the intent is to handle empty/whitespace-only descriptions, check `descLines.length` and/or filter out empty lines before 
- `google-gemini__gemini-cli@77ea28a` **packages/cli/src/ui/commands/mcpCommand.ts:272-281** [File Level] (no_issue)
  - Inconsistent auth hint logic: The authentication hint is only displayed when there are tools (line 278) but not when there are only prompts (line 271). This creates an inconsistency - users with only prompts won't see the auth hint. Consider showing the auth h
- `google-gemini__gemini-cli@77ea28a` **packages/cli/src/ui/commands/promptCommands.ts:80-80** [Diff Level] (cand_same_hunk_other)
  - Argument parsing regex may not handle all edge cases properly. Consider using a more robust argument parser or adding validation for malformed input.
- `google-gemini__gemini-cli@77ea28a` **packages/core/src/tools/mcp-client.ts:77-77** [Diff Level] (no_issue)
  - `mcpServerPromptsInternal` is a module-level map that can grow without bounds if many server names are used (e.g., dynamic names in CLI sessions). Consider clearing prompts on successful disconnect paths as well (not only `onerror`) and/or providing an explici
- `google-gemini__gemini-cli@77ea28a` **packages/core/src/tools/mcp-client.ts:424-430** [File Level] (not_reached_hunk_read)
  - `discoverPrompts` and `discoverTools` are independent operations. Using `Promise.all` to execute them in parallel can improve the connection speed.
- `google-gemini__gemini-cli@77ea28a` **packages/core/src/tools/mcp-client.ts:519-522** [Diff Level] (not_reached_hunk_read)
  - Error handling relies on substring matching `'Method not found'`, which is brittle across SDK versions/locales. Prefer checking structured error codes (e.g., JSON-RPC error code -32601) if available from the SDK, or narrow to a specific error type. Otherwise y
- `google-gemini__gemini-cli@77ea28a` **packages/core/src/tools/mcp-client.ts:519-528** [File Level] (not_reached_hunk_read)
  - This error handling logic for ignoring 'Method not found' errors is duplicated in `invokeMcpPrompt`. Consider creating a reusable helper function like `isUnexpectedMCPError(error)` to centralize this behavior.
- `google-gemini__gemini-cli@0fa1bd7` **packages/cli/src/config/settings.ts:715-715** [Repo Level] (no_issue)
  - Potential env-var leakage: `updateSettingsFilePreservingFormat` only restores env-var references when the *current value* is a string (`envVarReference && typeof value === 'string'`). If an env var resolves to a non-string (number/boolean/object) and later the
- `google-gemini__gemini-cli@0fa1bd7` **packages/cli/src/utils/commentJson.ts:33-33** [Diff Level] (cand_same_hunk_other)
  - Consider adding explicit type checking before casting to avoid potential runtime errors.
- `google-gemini__gemini-cli@0fa1bd7` **packages/cli/src/utils/commentJson.ts:34-40** [Repo Level] (cand_same_hunk_other)
  - Error handling strategy: When parsing fails, the function logs and returns without throwing. Callers might expect the operation to succeed. Consider throwing an error or providing a way to handle failures more explicitly.
- `google-gemini__gemini-cli@0fa1bd7` **packages/cli/src/utils/commentJson.ts:93-94** [Diff Level] (cand_same_hunk_other)
  - Path matching uses `mapping.path.join('.')`, which becomes ambiguous if a key itself contains a dot (e.g. `{ "a.b": {"c": 1} }`). If such keys are possible in settings, use a less ambiguous encoding (e.g. JSON Pointer `/a.b/c`, or join with a delimiter that is
- `google-gemini__gemini-cli@0fa1bd7` **packages/cli/src/utils/commentJson.ts:152-152** [Diff Level] (cand_same_hunk_other)
  - The env var pattern only matches simple variable names. Consider supporting more complex patterns like default values or nested references that might be used in configuration files.
- `sveltejs__svelte@4bf1f91` **packages/svelte/src/internal/client/dom/blocks/if.js:41-41** [File Level] (not_reached_hunk_read)
  - **Type signature inconsistency**: The JSDoc comment at line 16 describes `elseif` as `[number,number]`, but here in the actual function signature, `fn` is typed to accept `elseif?: [number,number]` as an optional parameter. However, throughout the function bod
- `google-gemini__gemini-cli@d64b61e` **packages/cli/src/commands/extensions/disable.ts:19-23** [Diff Level] (cand_same_hunk_other)
  - Consider directly mapping the input string to SettingScope enum values instead of conditionally checking each possible value. This would simplify the logic and reduce duplication.
- `google-gemini__gemini-cli@d64b61e` **packages/cli/src/commands/extensions/enable.ts:22-22** [Diff Level] (not_reached_hunk_read)
  - The scope string parsing logic in `handleEnable` should be extracted to a shared utility function to prevent duplication, as the same conversion pattern is needed in multiple locations. Currently, the inline check for `'workspace'` creates maintenance overhead
- `facebook__react@b045f18` **packages/react-reconciler/src/ReactFiber.js:881-881** [File Level] (not_reached_hunk_read)
  - The `createFiberFromActivity` function doesn't initialize the `stateNode` property like `createFiberFromOffscreen` does (see line 878).   Should this function also include: ```javascript const primaryChildInstance: OffscreenInstance = {   _visibility: Offscree
- `facebook__react@b045f18` **packages/react-reconciler/src/ReactFiberBeginWork.js:871-871** [File Level] (not_reached_hunk_read)
  - The `updateActivityComponent` function creates an Offscreen child fiber internally. A few questions:  1. Should there be a feature flag check for Activity support, similar to how other experimental features are gated? 2. The function always creates an Offscree
- `facebook__react@b045f18` **packages/react-reconciler/src/ReactFiberBeginWork.js:871-883** [File Level] (not_reached_hunk_read)
  - This function largely duplicates the Offscreen/LegacyHidden mounting+updating pattern (creating/updating an Offscreen fiber, wiring `ref`, `child`, and `return`). Consider extracting a shared helper (or reusing `updateOffscreenComponent`/`updateLegacyHiddenCom
- `immich-app__immich@b7a1255` **server/src/repositories/job.repository.ts:233-233** [Diff Level] (cand_same_hunk_other)
  - The deprecated `removeJob` method should use JSDoc `@deprecated` annotation instead of a simple comment to enable proper IDE integration, including strikethrough visualization and tooltip documentation for consumers.
- `mrdoob__three.js@b55b9e9` **src/renderers/common/Renderer.js:2314-2314** [Repo Level] (not_reached_hunk_read)
  - The default value `[0, 0, 0]` for `dispatchSize` is problematic. Looking at the WebGPUBackend implementation, the validation checks `dispatchSize[0] > 0 && dispatchSize[1] > 0 && dispatchSize[2] > 0`, which will always fail with this default value. This means 
- `cline__cline@d0a8db8` **src/core/storage/state.ts:79-80** [Diff Level] (not_reached_hunk_read)
  - Consider using a conditional check or a dedicated logging utility instead of direct console.log for performance monitoring. This avoids unnecessary console output in production environments where verbose logging might not be desired.
- `cline__cline@d0a8db8` **src/core/storage/state.ts:230-231** [Diff Level] (not_reached_file_read)
  - Consider using a conditional check or a dedicated logging utility instead of direct console.log for performance monitoring. This avoids unnecessary console output in production environments where verbose logging might not be desired.
- `cline__cline@d0a8db8` **src/core/storage/state.ts:302-303** [Diff Level] (not_reached_file_read)
  - Consider using a conditional check or a dedicated logging utility instead of direct console.log for performance monitoring. This avoids unnecessary console output in production environments where verbose logging might not be desired.
- `cline__cline@d0a8db8` **src/core/storage/state.ts:341-342** [Diff Level] (not_reached_file_read)
  - Consider using a conditional check or a dedicated logging utility instead of direct console.log for performance monitoring. This avoids unnecessary console output in production environments where verbose logging might not be desired.
- `cline__cline@d0a8db8` **src/core/storage/state.ts:460-461** [Diff Level] (not_reached_hunk_read)
  - Consider using a conditional check or a dedicated logging utility instead of direct console.log for performance monitoring. This avoids unnecessary console output in production environments where verbose logging might not be desired.
- `cline__cline@d0a8db8` **src/core/storage/state.ts:625-626** [Diff Level] (cand_same_hunk_other)
  - Consider using a conditional check or a dedicated logging utility instead of direct console.log for performance monitoring. This avoids unnecessary console output in production environments where verbose logging might not be desired.
- `cline__cline@d0a8db8` **webview-ui/src/components/history/HistoryPreview.tsx:67-68** [Diff Level] (no_issue)
  - `backdropFilter` can be expensive (triggers extra compositing) and is not supported in some environments/themes. Consider providing a fallback (e.g., keep existing translucent bg/border only), and avoid duplicating the same inline style in multiple places by e
- `immich-app__immich@91b3b6a` **e2e/src/api/specs/library.e2e-spec.ts:626-626** [File Level] (no_issue)
  - Potential flakiness: directly indexing `assets.items[0]` assumes search order and non-empty results. Add an explicit assertion that `assets.count === 1` (or `items.length === 1`) before accessing, and/or pick the asset by `originalPath` to avoid order dependen
- `immich-app__immich@91b3b6a` **e2e/src/api/specs/library.e2e-spec.ts:614-614** [File Level] (no_issue)
  - Consider creating a shared helper function to encapsulate the repeated sequence of actions: rename file → trigger scan → wait for queue completion → assert asset state transitions. This would significantly reduce duplication across these similarly structured t
- `cline__cline@2195a68` **src/core/controller/index.ts:460-460** [Repo Level] (cand_same_hunk_other)
  - Remove async keyword as this method doesn't perform any asynchronous operations. This is misleading and unnecessary.
- `facebook__react@be58f26` **packages/react-reconciler/src/ReactFiberHooks.js:3264-3264** [Diff Level] (not_reached_hunk_read)
  - The added condition requiring `existingStateHook.next !== null` may cause the memoized state to be ignored for form components with a single state hook.