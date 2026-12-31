# evidence unverified 原因分析（2026-12-31）

> 数据：默认配置行（AACR full139 三轮 + CRB noskip 三轮，官方 judge 标签）；只分析 `grounding=unverified` 的 finding。unverified 定义与产品 `evidence-grounding.ts` 一致：有 evidence，但没有任何 evidence 条目的可解析代码片段能在 head 侧**finding 所在文件**中匹配。
> 本分析对每条 unverified finding 再做启发式检查：提取 backtick 内容 / 去掉中文说明后的代码片段，看代码是否其实存在于 finding 文件、是否存在于被引用的其他文件、是否只给了中文/符号描述、或确实找不到。分类为启发式，可能低估/高估；分类只看原因，不改变产品口径。

## AACR：unverified 493 条（164.3/轮，P 28.0）

| 主原因 | n | n/轮 | 占比 | TP | FP | P |
|---|---:|---:|---:|---:|---:|---:|
| format_extraction | 420 | 140.0 | 85.2% | 121 | 299 | 28.8 |
| cross_file_exists | 34 | 11.3 | 6.9% | 6 | 28 | 17.6 |
| cross_file_code_not_found | 18 | 6.0 | 3.7% | 4 | 14 | 22.2 |
| code_not_found | 11 | 3.7 | 2.2% | 3 | 8 | 27.3 |
| old_or_diff_context | 7 | 2.3 | 1.4% | 3 | 4 | 42.9 |
| prose_only | 3 | 1.0 | 0.6% | 1 | 2 | 33.3 |

证据条目特征（可重叠）：

| 特征 | 条数 |
|---|---:|
| cross_file_ref | 274 |
| any_backtick | 236 |
| zero_code_seg | 185 |
| no_ref_prefix | 166 |
| all_zero_code | 3 |

样例：

**format_extraction**

- `P2` 可维护 / API-CONTRACT-001 / file `ml/backend.go` / FP；evidence: ['ml/backend.go:402-404 — 接口并列声明 `Bytes() []byte`、`Floats() []float32`、`Ints() []int32`，无任何所有权说明', 'ml/backend/ggml/ggml.go:1009 — Bytes() 用 `C.GoBytes` 返回副本']
- `P2` 可维护 / MAINTAINABILITY-001 / file `packages/react-reconciler/src/ReactWorkTags.js` / FP；evidence: ['packages/react-reconciler/src/ReactWorkTags.js:73 — 新增 `export const ActivityComponent = 31;`', 'packages/react-reconciler/src/ReactFiberCommitWork.js:702、1536、1645、2170、2475、3465、4259 等多处仅有 `case OffscreenComponent:`，没有并列 `case ActivityComponent`']

**code_not_found**

- `P2` 可移植 / 将 public 枚举改为 enum class 时应评估并处理隐式转 int 的调用点兼容性 / file `src/Mod/TechDraw/App/DrawViewDimension.h` / FP；evidence: ['-    enum RefType', '+    enum class RefType']
- `P2` 性能 / TEST-TIMEOUT-003 / file `x-pack/plugin/async-search/src/internalClusterTest/java/org/elasticsearch/xpack/search/AsyncSearchErrorTraceIT.java` / FP；evidence: ['AsyncSearchErrorTraceIT.java:172-174 — while 循环无计数/时间上限，每轮 sleep 1s 无限重试', 'AsyncSearchErrorTraceIT.java:206-208、240-242 — 另两个新用例同样写法']

**cross_file_code_not_found**

- `P1` 可靠性 / ZK-MULTI-INDEX-001 / file `src/Storages/ObjectStorageQueue/ObjectStorageQueueIFileMetadata.cpp` / FP；evidence: ['ObjectStorageQueueIFileMetadata.cpp:279-281 — check_processing_id_path_idx=0、remove_processing_id_path_idx=1、remove_processing_path_idx=2', 'ObjectStorageQueueIFileMetadata.cpp:283-285 — 实际只 push 了 2 个请求：remove(processing_node_id_path, version) 与 remove(processing_node_path, -1)']
- `P0` 可靠性 / CONCURRENCY-001 / file `src/backend/base/langflow/graph/vertex/vertex_types.py` / FP；evidence: ['src/backend/base/langflow/graph/vertex/vertex_types.py:149（本次改为 await）— await self._log_transaction_async(source=self, target=requester, flow_id=str(flow_id), status="success")', 'src/backend/base/langflow/graph/vertex/base.py:621 — get_result: async with self._lock']

**cross_file_exists**

- `P1` 可测试性 / TEST-COMPAT-001 / file `codex-rs/core/src/config_profile.rs` / FP；evidence: ['codex-rs/protocol/src/mcp_protocol.rs:368-378 — Profile 结构体已不再包含 disable_response_storage 字段', 'codex-rs/mcp-server/tests/suite/config.rs:107-116 — 仍写 `Profile { …, disable_response_storage: Some(false), … }`']
- `P2` 可靠性 / RELIABILITY-003 / file `src/Common/ThreadStatus.h` / FP；evidence: ['src/Common/ThreadStatus.h:157-162 — 新增注释 "If false, asserts that the thread is not already attached to a different group"', 'src/Interpreters/ThreadStatusExt.cpp:190-191 — else if (!allow_existing_group) throw Exception(LOGICAL_ERROR, "Thread ({}) is already attached to a group ...")']

**old_or_diff_context**

- `P2` 可靠性 / 删除认证模式相关的分支计算时，必须确认所有依赖它的行为都有等价替代，避免抹平不同认证模式的处理差异。 / file `codex-rs/core/src/client.rs` / FP；evidence: ['hunk 1 删除 `let auth_mode = auth_manager.as_ref().and_then(|m| m.auth())...`', 'hunk 1 删除 `let store = prompt.store && auth_mode != Some(AuthMode::ChatGPT);`']
- `P3` 安全 / PRIVACY-001 / file `web/src/service-worker/index.ts` / FP；evidence: ['web/src/service-worker/index.ts:45-48 — const cached = await cache.match(url); if (response) return response;，命中后不发网络请求', 'web/src/service-worker/index.ts:34-41 — deleteOldCaches 仅删除名字不等于 CACHE 的缓存，判定依据只有构建 version']

**prose_only**

- `P2` 可靠性 / CORRECTNESS-005 / file `server/src/service/infrastructure/networkService.js` / hit；evidence: ['server/src/service/infrastructure/networkService.js:162-168 — expectedValue 匹配成功与失败两条路径都 return httpResponse', 'server/src/service/infrastructure/networkService.js:171-188 — jsonPath 校验块位于 expectedValue 分支之后，已不可达']
- `P3` 可移植 / PORTABILITY-001 / file `src/Common/JemallocNodumpAllocatorImpl.cpp` / FP；evidence: ['src/Common/JemallocNodumpAllocatorImpl.cpp:35-45 — 只有 MADV_DONTDUMP 与 MADV_NOCORE 两个分支，缺少 #else', 'src/Common/JemallocNodumpSTLAllocator.h:86 — 注释声称该类型用于排除 core dump 中的敏感数据']

## CRB：unverified 338 条（112.7/轮，P 17.8）

| 主原因 | n | n/轮 | 占比 | TP | FP | P |
|---|---:|---:|---:|---:|---:|---:|
| format_extraction | 266 | 88.7 | 78.7% | 49 | 217 | 18.4 |
| cross_file_exists | 26 | 8.7 | 7.7% | 6 | 20 | 23.1 |
| code_not_found | 18 | 6.0 | 5.3% | 5 | 13 | 27.8 |
| old_or_diff_context | 15 | 5.0 | 4.4% | 0 | 15 | 0.0 |
| cross_file_code_not_found | 10 | 3.3 | 3.0% | 0 | 10 | 0.0 |
| prose_only | 3 | 1.0 | 0.9% | 0 | 3 | 0.0 |

证据条目特征（可重叠）：

| 特征 | 条数 |
|---|---:|
| cross_file_ref | 165 |
| zero_code_seg | 146 |
| no_ref_prefix | 118 |
| any_backtick | 117 |
| all_zero_code | 3 |

样例：

**format_extraction**

- `P1` 可靠性 / CORRECTNESS-005 / file `src/sentry/api/paginator.py` / hit；evidence: ['src/sentry/api/paginator.py:877-882 — start_offset = cursor.offset 后直接 results = list(queryset[start_offset:stop])', 'src/sentry/api/paginator.py:876 — 注释「The underlying Django ORM properly handles negative slicing automatically」']
- `P2` 可维护 / MAINTAINABILITY-002 / file `src/sentry/api/paginator.py` / FP；evidence: ['src/sentry/api/paginator.py:845-911 — OptimizedCursorPaginator.get_result 与 BasePaginator.get_result(136-215) 逐行相同', 'src/sentry/api/paginator.py:877-886 — 两个分支体都是 results = list(queryset[start_offset:stop])，仅 start_offset 计算不同']

**code_not_found**

- `P1` 可靠性 / CORRECTNESS-004 / file `src/sentry/api/endpoints/organization_auditlogs.py` / hit；evidence: ['src/sentry/api/endpoints/organization_auditlogs.py:70-71 — use_optimized 与 enable_advanced 两行，后者无条件求值', '全仓库搜索 has_global_access 仅命中 organization_auditlogs.py:71 这一行，无任何定义或其他引用']
- `P2` 兼容性 / 埋点事件标识属于对外契约，不应在无迁移方案的情况下改名 / file `static/app/components/replays/breadcrumbs/breadcrumbItem.tsx` / FP；evidence: ["第114行：-      trackAnalytics('replay.view_html', {", "第114行：+      trackAnalytics('replay.view-html', {"]

**cross_file_exists**

- `P2` 可靠性 / RELIABILITY-002 / file `src/sentry/integrations/source_code_management/commit_context.py` / FP；evidence: ['src/sentry/integrations/source_code_management/commit_context.py:585-596 — try/except Exception as e，最后 logger.info("get_environment_info.no-environment", extra={"issue_id": issue.id, "error": e}) 并 return ""', 'src/sentry/integrations/github/integration.py:409 — environment=self.get_environment_info(issue) 位于 for issue in issues 推导式内，逐条调用']
- `P3` 可测试性 / TESTING-004 / file `tests/sentry/api/endpoints/test_browser_reporting_collector.py` / FP；evidence: ['diff 删除 tests/sentry/api/endpoints/test_browser_reporting_collector.py 中 test_logs_request_data_if_option_enabled，其中含 mock_logger_info.assert_any_call("browser_report_received", extra={"request_body": self.report_data})', 'src/sentry/issues/endpoints/browser_reporting_collector.py:93 — logger.info("browser_report_received", extra={"request_body": request.data})']

**old_or_diff_context**

- `P2` 可测试性 / test-coverage-removed / file `tests/sentry/grouping/test_parameterization.py` / FP；evidence: ['删除 `def test_parameterize_regex_experiment():`，其中断言 `normalized == "blah <foo>barbaz <foo>ooo"` 与 `assert len(parameterizer.get_successful_experiments()) == 1`', '删除 `def test_parameterize_regex_experiment_cached_compiled():`，其中用 mock 断言 `pattern` 属性只调用一次 (`mocked_pattern.assert_called_once()`)']
- `P2` 可测试性 / 删除某个公开类方法的全部测试时，需在同一提交内提供等价或迁移后的覆盖，避免该方法的边界行为失去回归保护。 / file `spec/models/site_setting_spec.rb` / FP；evidence: ["Hunk 1 删除了 `it 'works with a http host'`、`it 'works with a https host'`、`it 'works with multiple hosts'` 四个 it 块", "Hunk 1 的删除覆盖了 `expect(SiteSetting.allows_embeddable_host?('https://not-eviltrout.com')).to eq(false)` 这一防前缀误判断言"]

**cross_file_code_not_found**

- `P3` 可测试性 / TESTING-005 / file `tests/sentry/replays/test_project_replay_summarize_breadcrumbs.py` / FP；evidence: ['tests/sentry/replays/test_project_replay_summarize_breadcrumbs.py:274-276 — assert "logs" in call_args 之后只有 assert not any(...)', 'src/sentry/replays/endpoints/project_replay_summarize_breadcrumbs.py:165-168 — gen_request_data 在无数据时返回空列表，测试无法据此区分']
- `P3` 可测试性 / TESTABILITY-001 / file `static/app/views/explore/hooks/useGetTraceItemAttributeKeys.tsx` / FP；evidence: ['static/app/views/explore/hooks/useGetTraceItemAttributeKeys.tsx:55 — 新增 hook，仓库中不存在 useGetTraceItemAttributeKeys.spec.tsx', 'static/app/views/explore/hooks/useGetTraceItemAttributeKeys.tsx:97-102 — 非法字符白名单正则过滤逻辑从旧 hook 搬来']

**prose_only**

- `P3` 可靠性 / SCRIPT-EXIT-CODE-001 / file `scripts/test-gcal-webhooks.sh` / FP；evidence: ['scripts/test-gcal-webhooks.sh:17 — `exit 0`', 'scripts/test-gcal-webhooks.sh:46-49 — 检测到 “limited to 10 tunnels per hour” 后调用 cleanup']
- `P2` 可靠性 / RELIABILITY-002 / file `scripts/test-gcal-webhooks.sh` / FP；evidence: ['scripts/test-gcal-webhooks.sh:17 — cleanup 中固定执行 exit 0', 'scripts/test-gcal-webhooks.sh:46-50 — 限流分支调用 cleanup']

## 结论

- 这里多数 unverified 并不是“模型完全编造代码”：大量 evidence 是“路径:行号 — 中文说明 + 反引号代码片段”的混合格式，接地函数要求整段片段逐字命中，中文说明/行前缀/反引号/跨文件引用会导致无法匹配；还有一部分只是中文/符号描述，根本没有可核对代码片段。
- 真正的 `code_not_found`（清理后仍找不到、也无跨文件引用命中）需要人工抽查；其中可能包含模型改写、只写符号名、引用 diff 旧代码或文件版本差异，不能一概等同于 hallucination。
- 因此若要把 evidence grounding 用作降级/过滤信号，应先区分“格式不可核对”和“语义/代码不存在”：前者可通过 evidence 格式规范/更宽容的提取修复，后者才更接近模型证据问题。
- 产物：`research/20261231-unverified-evidence-causes.{py,md,json}`。
