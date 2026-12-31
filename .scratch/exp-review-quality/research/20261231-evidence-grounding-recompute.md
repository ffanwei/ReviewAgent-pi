# 历史 evidence 新接地规则离线复算（2026-12-31）

> 数据：默认配置行（AACR full139 三轮 + CRB noskip 三轮，官方 judge 标签；不重跑模型/judge）。AACR 为 finding 级行，CRB 为 core 判定项映射子集（与既有归因报告同口径）。新接地规则直接加载编译产物 `packages/review-pi/dist/gate/evidence-grounding.js`，minMatchChars=30。

三种口径：

- `old`：旧离线重放（严格同文件片段匹配，与既有报告一致）；
- `new_full`：新规则 + `readFile` 可读任意 head 侧文件（文件存在时的提取/跨文件修复上限）；
- `new_diff`：新规则 + `readFile` 只允许读本 PR diff 中出现的文件（与生产 `buildEvidenceFileReader` 一致，当前生产形态）。

引用文件统计：{'entries_with_cited_path': 8019, 'cited_readable': 4128, 'cited_in_diff': 3751, 'cited_not_in_diff': 377, 'cited_unreadable': 1091, 'missing_file_text': 35}；AACR git diff 失败 0 次。

## AACR（1611 行，537.0/轮）

### 接地状态分布

| 口径 | grounded n(/轮) | P | unverified n(/轮) | P | unverifiable n(/轮) | P |
|---|---:|---:|---:|---:|---:|---:|
| old | 1095 (365.0) | 42.3 | 493 (164.3) | 28.0 | 23 (7.7) | 21.7 |
| new_full | 1564 (521.3) | 37.9 | 24 (8.0) | 37.5 | 23 (7.7) | 21.7 |
| new_diff | 1550 (516.7) | 38.0 | 35 (11.7) | 28.6 | 26 (8.7) | 26.9 |

### 转移矩阵（old → new）

**new_full**

| 转移 | n | n/轮 | TP | FP | P |
|---|---:|---:|---:|---:|---:|
| grounded → grounded | 1095 | 365.0 | 463 | 632 | 42.3 |
| unverified → grounded | 469 | 156.3 | 129 | 340 | 27.5 |
| unverified → unverified | 24 | 8.0 | 9 | 15 | 37.5 |
| unverifiable → unverifiable | 23 | 7.7 | 5 | 18 | 21.7 |

**new_diff**

| 转移 | n | n/轮 | TP | FP | P |
|---|---:|---:|---:|---:|---:|
| grounded → grounded | 1095 | 365.0 | 463 | 632 | 42.3 |
| unverified → grounded | 455 | 151.7 | 126 | 329 | 27.7 |
| unverified → unverified | 35 | 11.7 | 10 | 25 | 28.6 |
| unverifiable → unverifiable | 23 | 7.7 | 5 | 18 | 21.7 |
| unverified → unverifiable | 3 | 1.0 | 2 | 1 | 66.7 |

### 三轮分轮分布

| 口径 | r1 grounded/unverified/unverifiable | r2 | r3 |
|---|---|---|---|
| old | 374/142/6 | 362/167/8 | 359/184/9 |
| new_full | 512/4/6 | 516/13/8 | 536/7/9 |
| new_diff | 508/8/6 | 510/18/9 | 532/9/11 |

### 样例

**旧 unverified → 新 grounded（full）**（前 3 条）

- r1 FP `P2` 可维护 / API-CONTRACT-001 `ml/backend.go:404`；old=unverified full=grounded diff=grounded；evidence: ml/backend.go:402-404 — 接口并列声明 `Bytes() []byte`、`Floats() []float32`、`Ints() []int32`，无任何所有权说明 || ml/backend/ggml/ggml.go:1009 — Bytes() 用 `C.GoBytes` 返回副本 || ml/backend/ggml/ggml.go:1037 — Ints() 用 `unsafe.Slice` 返回张量 buffer 视图
- r1 FP `P2` 可维护 / MAINTAINABILITY-001 `packages/react-reconciler/src/ReactWorkTags.js:73`；old=unverified full=grounded diff=grounded；evidence: packages/react-reconciler/src/ReactWorkTags.js:73 — 新增 `export const ActivityComponent = 31;` || packages/react-reconciler/src/ReactFiberCommitWork.js:702、1536、1645、2170、2475、3465、4259 等多处仅有 `case OffscreenComponent:`，没有并列 `case ActivityComponent` || packages/
- r1 FP `P3` 可测试性 / TEST-COVERAGE-001 `src/unit/test_networking.c:133`；old=unverified full=grounded diff=grounded；evidence: src/unit/test_networking.c:133-139 — writeToReplica(c) 后断言 c->nwritten == 96，说明 mock_connWritev 一次写满即 break || src/unit/test_networking.c:39-42 — 只有当 mock->written + iov_len > buf_size 才会截断返回部分字节，而三个用例 buf_size 都是 1024，远大于数据量 || src/networking.c:2094-2123 — wh

**仍为 unverified（full）**（前 3 条）

- r1 FP `P2` 可维护 / MAINTAINABILITY-DUP-001 `src/joystick/hidapi/SDL_hidapi_8bitdo.c:145`；old=unverified full=unverified diff=unverified；evidence: src/joystick/hidapi/SDL_hidapi_8bitdo.c:145-147 逐个比较 USB_PRODUCT_8BITDO_SN30_Pro / SN30_Pro_BT / SF30_Pro / Pro_2 / Pro_2_BT || src/joystick/SDL_joystick.c:3180-3182 的 SDL_IsJoystick8BitDoController 返回同一批 5 个 ID 的判断，并被 SDL_hidapi_8bitdo.c:122-125 的 HIDAPI_Driv
- r1 FP `P2` 性能 / TEST-TIMEOUT-003 `x-pack/plugin/async-search/src/internalClusterTest/java/org/elasticsearch/xpack/search/AsyncSearchErrorTraceIT.java:172`；old=unverified full=unverified diff=unverified；evidence: AsyncSearchErrorTraceIT.java:172-174 — while 循环无计数/时间上限，每轮 sleep 1s 无限重试 || AsyncSearchErrorTraceIT.java:206-208、240-242 — 另两个新用例同样写法
- r1 TP `P2` 可维护 / 组合配置中把「已确认可用的规则子集」扩大为「整组规则集合」时，必须核对整组内被显式排除/延迟的规则是否已修复，避免 CI 一次性失败。 `ruff.toml:10`；old=unverified full=unverified diff=unverified；evidence: hunk 删除行：-    # TODO: Enable F821 after all errors has been fixed. Remaining errors: 7. || hunk 新增行：+    "F",  # 整组启用 Pyflakes，包含 F821 || 原配置通过 lint.select 逐条列出 S307/F401/F841，F821 处于未启用状态

## CRB（1141 行，380.3/轮）

### 接地状态分布

| 口径 | grounded n(/轮) | P | unverified n(/轮) | P | unverifiable n(/轮) | P |
|---|---:|---:|---:|---:|---:|---:|
| old | 791 (263.7) | 31.9 | 338 (112.7) | 17.8 | 12 (4.0) | 25.0 |
| new_full | 1102 (367.3) | 28.2 | 27 (9.0) | 3.7 | 12 (4.0) | 25.0 |
| new_diff | 1102 (367.3) | 28.2 | 27 (9.0) | 3.7 | 12 (4.0) | 25.0 |

### 转移矩阵（old → new）

**new_full**

| 转移 | n | n/轮 | TP | FP | P |
|---|---:|---:|---:|---:|---:|
| grounded → grounded | 791 | 263.7 | 252 | 539 | 31.9 |
| unverified → grounded | 311 | 103.7 | 59 | 252 | 19.0 |
| unverified → unverified | 27 | 9.0 | 1 | 26 | 3.7 |
| unverifiable → unverifiable | 12 | 4.0 | 3 | 9 | 25.0 |

**new_diff**

| 转移 | n | n/轮 | TP | FP | P |
|---|---:|---:|---:|---:|---:|
| grounded → grounded | 791 | 263.7 | 252 | 539 | 31.9 |
| unverified → grounded | 311 | 103.7 | 59 | 252 | 19.0 |
| unverified → unverified | 27 | 9.0 | 1 | 26 | 3.7 |
| unverifiable → unverifiable | 12 | 4.0 | 3 | 9 | 25.0 |

### 三轮分轮分布

| 口径 | r1 grounded/unverified/unverifiable | r2 | r3 |
|---|---|---|---|
| old | 271/108/4 | 264/109/3 | 256/121/5 |
| new_full | 370/9/4 | 365/8/3 | 367/10/5 |
| new_diff | 370/9/4 | 365/8/3 | 367/10/5 |

### 样例

**旧 unverified → 新 grounded（full）**（前 3 条）

- r1 TP `P1` 可靠性 / CORRECTNESS-005 `src/sentry/api/paginator.py:882`；old=unverified full=grounded diff=grounded；evidence: src/sentry/api/paginator.py:877-882 — start_offset = cursor.offset 后直接 results = list(queryset[start_offset:stop]) || src/sentry/api/paginator.py:876 — 注释「The underlying Django ORM properly handles negative slicing automatically」 || src/sentry/utils/cursors.py
- r1 FP `P2` 可维护 / MAINTAINABILITY-002 `src/sentry/api/paginator.py:821`；old=unverified full=grounded diff=grounded；evidence: src/sentry/api/paginator.py:845-911 — OptimizedCursorPaginator.get_result 与 BasePaginator.get_result(136-215) 逐行相同 || src/sentry/api/paginator.py:877-886 — 两个分支体都是 results = list(queryset[start_offset:stop])，仅 start_offset 计算不同 || src/sentry/api/paginator.py:8
- r1 FP `P2` 可维护 / MAINTAINABILITY-002 `src/sentry/api/paginator.py:821`；old=unverified full=grounded diff=grounded；evidence: src/sentry/api/paginator.py:845-911 — OptimizedCursorPaginator.get_result 与 BasePaginator.get_result(136-215) 逐行相同 || src/sentry/api/paginator.py:877-886 — 两个分支体都是 results = list(queryset[start_offset:stop])，仅 start_offset 计算不同 || src/sentry/api/paginator.py:8

**仍为 unverified（full）**（前 3 条）

- r1 TP `P1` 可靠性 / CORRECTNESS-004 `src/sentry/api/endpoints/organization_auditlogs.py:71`；old=unverified full=unverified diff=unverified；evidence: src/sentry/api/endpoints/organization_auditlogs.py:70-71 — use_optimized 与 enable_advanced 两行，后者无条件求值 || 全仓库搜索 has_global_access 仅命中 organization_auditlogs.py:71 这一行，无任何定义或其他引用 || src/sentry/api/endpoints/organization_auditlogs.py:45 — organization_context 为 R
- r1 FP `P3` 可测试性 / TESTABILITY-001 `static/app/views/explore/hooks/useGetTraceItemAttributeKeys.tsx:55`；old=unverified full=unverified diff=unverified；evidence: static/app/views/explore/hooks/useGetTraceItemAttributeKeys.tsx:55 — 新增 hook，仓库中不存在 useGetTraceItemAttributeKeys.spec.tsx || static/app/views/explore/hooks/useGetTraceItemAttributeKeys.tsx:97-102 — 非法字符白名单正则过滤逻辑从旧 hook 搬来 || static/app/views/explore/hooks/useG
- r1 FP `P2` 可测试性 / TEST-COVERAGE-001 `packages/lib/server/service/__tests__/insightsBooking.integration-test.ts:332`；old=unverified full=unverified diff=unverified；evidence: packages/lib/server/service/__tests__/insightsBooking.integration-test.ts:332-343 org 作用域只做 Prisma.sql 文本相等断言，未执行查询 || packages/lib/server/service/__tests__/insightsBooking.integration-test.ts:295-299 team 作用域同样只有文本断言 || packages/lib/server/service/__tests__/i

## 依赖 ground 信号的 severity 校准复算

| 集合 | 口径 | 规则 | 高严重级 FP(/轮) | 高严重级 TP | 高严重级 P | weighted P |
|---|---|---|---:|---:|---:|---:|
| AACR | old | 基线（不校准） | 84.3 | 181 | 41.7 | 38.5 |
| AACR | old | 证据 unverified → 降一级 | 54.3 | 144 | 46.9 | 40.4 |
| AACR | old | P0/P1 且证据 unverified → 最高 P2 | 54.3 | 144 | 46.9 | 38.9 |
| AACR | old | P0/P1 且证据非 grounded → 降一级 | 53.3 | 142 | 47.0 | 39.3 |
| AACR | old | 组合：价值类 + 证据 unverified 降一级 | 46.7 | 132 | 48.5 | 40.2 |
| AACR | old | 组合：价值类 + unverified + 无 verdict 降一级 | 45.3 | 131 | 49.1 | 40.3 |
| AACR | old | 组合：P0/P1 有任一信任缺口 → 最高 P2 | 36.0 | 113 | 51.1 | 39.0 |
| AACR | new_full | 基线（不校准） | 84.3 | 181 | 41.7 | 38.5 |
| AACR | new_full | 证据 unverified → 降一级 | 83.3 | 180 | 41.9 | 38.5 |
| AACR | new_full | P0/P1 且证据 unverified → 最高 P2 | 83.3 | 180 | 41.9 | 38.5 |
| AACR | new_full | P0/P1 且证据非 grounded → 降一级 | 82.3 | 178 | 41.9 | 38.6 |
| AACR | new_full | 组合：价值类 + 证据 unverified 降一级 | 71.0 | 166 | 43.8 | 38.6 |
| AACR | new_full | 组合：价值类 + unverified + 无 verdict 降一级 | 65.3 | 161 | 45.1 | 39.1 |
| AACR | new_full | 组合：P0/P1 有任一信任缺口 → 最高 P2 | 53.3 | 141 | 46.8 | 38.9 |
| AACR | new_diff | 基线（不校准） | 84.3 | 181 | 41.7 | 38.5 |
| AACR | new_diff | 证据 unverified → 降一级 | 81.0 | 179 | 42.4 | 38.7 |
| AACR | new_diff | P0/P1 且证据 unverified → 最高 P2 | 81.0 | 179 | 42.4 | 38.6 |
| AACR | new_diff | P0/P1 且证据非 grounded → 降一级 | 80.0 | 177 | 42.4 | 38.7 |
| AACR | new_diff | 组合：价值类 + 证据 unverified 降一级 | 69.0 | 165 | 44.4 | 38.8 |
| AACR | new_diff | 组合：价值类 + unverified + 无 verdict 降一级 | 63.3 | 160 | 45.7 | 39.3 |
| AACR | new_diff | 组合：P0/P1 有任一信任缺口 → 最高 P2 | 51.3 | 140 | 47.6 | 39.0 |
| CRB | old | 基线（不校准） | 30.0 | 96 | 51.6 | 31.1 |
| CRB | old | 证据 unverified → 降一级 | 19.0 | 81 | 58.7 | 32.5 |
| CRB | old | P0/P1 且证据 unverified → 最高 P2 | 19.0 | 81 | 58.7 | 31.1 |
| CRB | old | P0/P1 且证据非 grounded → 降一级 | 19.0 | 81 | 58.7 | 31.1 |
| CRB | old | 组合：价值类 + 证据 unverified 降一级 | 17.7 | 80 | 60.2 | 33.3 |
| CRB | old | 组合：价值类 + unverified + 无 verdict 降一级 | 15.7 | 79 | 62.7 | 33.5 |
| CRB | old | 组合：P0/P1 有任一信任缺口 → 最高 P2 | 9.3 | 64 | 69.6 | 30.9 |
| CRB | new_full | 基线（不校准） | 30.0 | 96 | 51.6 | 31.1 |
| CRB | new_full | 证据 unverified → 降一级 | 30.0 | 95 | 51.4 | 31.2 |
| CRB | new_full | P0/P1 且证据 unverified → 最高 P2 | 30.0 | 95 | 51.4 | 31.0 |
| CRB | new_full | P0/P1 且证据非 grounded → 降一级 | 30.0 | 95 | 51.4 | 31.0 |
| CRB | new_full | 组合：价值类 + 证据 unverified 降一级 | 27.7 | 92 | 52.6 | 32.1 |
| CRB | new_full | 组合：价值类 + unverified + 无 verdict 降一级 | 22.0 | 89 | 57.4 | 33.0 |
| CRB | new_full | 组合：P0/P1 有任一信任缺口 → 最高 P2 | 13.7 | 71 | 63.4 | 31.0 |
| CRB | new_diff | 基线（不校准） | 30.0 | 96 | 51.6 | 31.1 |
| CRB | new_diff | 证据 unverified → 降一级 | 30.0 | 95 | 51.4 | 31.2 |
| CRB | new_diff | P0/P1 且证据 unverified → 最高 P2 | 30.0 | 95 | 51.4 | 31.0 |
| CRB | new_diff | P0/P1 且证据非 grounded → 降一级 | 30.0 | 95 | 51.4 | 31.0 |
| CRB | new_diff | 组合：价值类 + 证据 unverified 降一级 | 27.7 | 92 | 52.6 | 32.1 |
| CRB | new_diff | 组合：价值类 + unverified + 无 verdict 降一级 | 22.0 | 89 | 57.4 | 33.0 |
| CRB | new_diff | 组合：P0/P1 有任一信任缺口 → 最高 P2 | 13.7 | 71 | 63.4 | 31.0 |

## 行级 drop unverified 诊断（非官方 B/F2）

| 集合 | 口径 | 保留 n | 保留 P | 丢弃 n(/轮) | 丢弃 TP(/轮) | 丢弃 FP(/轮) |
|---|---|---:|---:|---:|---:|---:|
| AACR | old | 1118 | 41.9 | 164.3 | 46.0 | 118.3 |
| AACR | new_full | 1587 | 37.6 | 8.0 | 3.0 | 5.0 |
| AACR | new_diff | 1576 | 37.8 | 11.7 | 3.3 | 8.3 |
| CRB | old | 803 | 31.8 | 112.7 | 20.0 | 92.7 |
| CRB | new_full | 1114 | 28.2 | 9.0 | 0.3 | 8.7 |
| CRB | new_diff | 1114 | 28.2 | 9.0 | 0.3 | 8.7 |

## 剩余 unverified 全量清单（去重后）

### AACR · new_full（24 条去重 finding）

| 轮次 | 判定 | 严重级/类别 | rule | file:line | evidence |
|---|---|---|---|---|---|
| r1 | FP | P2/可维护 | MAINTAINABILITY-DUP-001 | `src/joystick/hidapi/SDL_hidapi_8bitdo.c:145` |  — src/joystick/hidapi/SDL_hidapi_8bitdo.c:145-147 逐个比较 USB_PRODUCT_8BITDO_SN30_Pro / SN30_Pro_BT / SF30_Pro / Pro_2 / Pro_2_BT \|\| src/joystick/SDL_joystick.c:3180-3182 的 SDL_IsJoystick8BitDoController 返回同一批 5 个 ID 的判断，并被 SDL_hidapi_8bitdo.c:122-125 的 HIDAPI_Driver8BitDo_IsSupportedDevice 用来决定驱动是否接管设备 \|\| 两处都是硬编码的 product_id 比较，没有共用谓词 |
| r1 | FP | P2/性能 | TEST-TIMEOUT-003 | `x-pack/plugin/async-search/src/internalClusterTest/java/org/elasticsearch/xpack/search/AsyncSearchErrorTraceIT.java:172` |  — AsyncSearchErrorTraceIT.java:172-174 — while 循环无计数/时间上限，每轮 sleep 1s 无限重试 \|\| AsyncSearchErrorTraceIT.java:206-208、240-242 — 另两个新用例同样写法 |
| r1 | TP | P2/可维护 | 组合配置中把「已确认可用的规则子集」扩大为「整组规则集合」时，必须核对整组内被显式排除/延迟的规则是否已修复，避免 CI 一次性失败。 | `ruff.toml:10` |  — hunk 删除行：-    # TODO: Enable F821 after all errors has been fixed. Remaining errors: 7. \|\| hunk 新增行：+    "F",  # 整组启用 Pyflakes，包含 F821 \|\| 原配置通过 lint.select 逐条列出 S307/F401/F841，F821 处于未启用状态 |
| r1 | FP | P1/可靠性 | CONFIG-PERSIST-001 | `tsl/src/bgw_policy/continuous_aggregate_api.c:172` |  — tsl/src/bgw_policy/continuous_aggregate_api.c:172-180 新增 policy_refresh_cagg_get_refresh_newest_first，读 POL_REFRESH_CONF_KEY_REFRESH_NEWEST_FIRST，found 为 false 时返回 true \|\| tsl/src/bgw_policy/continuous_aggregate_api.c:720-725 policy_refresh_cagg_add 只读取 PG_GETARG(7)/(8)/(9)，没有读第 11 个参数（下标 10） \|\| tsl/src/bgw_policy/continuous_aggregate_api.c:650-663 构建 config JSON 时只写 include_tiered_data、buckets_per_batch、max_batches_per_execution，没有 refresh_newes |
| r2 | FP | P2/可维护 | MAINTAINABILITY-005 | `core/src/main/java/io/kestra/core/runners/pebble/functions/FileEmptyFunction.java:93` |  — FileEmptyFunction.java:93-102 与 FileSizeFunction.java:91-100 — isFileUriValid 方法体逐行相同 \|\| FileEmptyFunction.java:79-91 与 FileSizeFunction.java:77-89 — checkIfFileFromParentExecution 逐行相同 \|\| FileEmptyFunction.java:54-62 与 FileSizeFunction.java:52-60 — getUriFromThePath 逐行相同 |
| r2 | FP | P2/可维护 | MAINTAINABILITY-006 | `core/src/main/java/io/kestra/core/runners/pebble/functions/FileExistsFunction.java:89` |  — FileExistsFunction.java:89-98 与 FileSizeFunction.java:91-100 — isFileUriValid 方法体逐行相同 \|\| FileExistsFunction.java:75-87 与 FileSizeFunction.java:77-89 — checkIfFileFromParentExecution 逐行相同 \|\| FileExistsFunction.java:51-59 与 FileSizeFunction.java:52-60 — getUriFromThePath 逐行相同 |
| r2 | TP | P2/可维护 | OBSERVABILITY-001 | `src/core/storage/state.ts:80` |  — src/core/storage/state.ts:80, 231, 236, 303, 342, 345 — 新增 6 条 [PERF] console.log \|\| 调用链：Controller.getStateToPostToWebview (src/core/controller/index.ts:835) → getAllExtensionState (src/core/storage/state.ts:78) \|\| 同函数内共 78 处 getGlobalState、24 处 getSecret 调用 |
| r2 | TP | P2/可维护 | OBSERVABILITY-001 | `src/core/controller/models/updateApiConfigurationProto.ts:19` |  — src/core/controller/models/updateApiConfigurationProto.ts:19, 31, 37, 45, 51, 54, 59 — 均为新增的 [PERF] 日志（成功路径 6 条，catch 1 条） \|\| 调用方：webview-ui/src/components/settings/utils/useApiConfigurationHandlers.ts:30 与 webview-ui/src/components/chat/ChatTextArea.tsx:974 |
| r2 | FP | P3/可测试性 | TESTABILITY-001 | `packages/support/src/helpers.php:184` |  — 在 glob `tests/**` 与 `**/*Test.php` 中检索 generate_search_column_expression：无命中 \|\| packages/support/src/helpers.php:184-188 — 新增分支依赖三个条件（驱动名、`->` 子串、$isSearchForcedCaseInsensitive）才触发 |
| r2 | FP | P1/可靠性 | CORRECTNESS-003 | `packages/cli/src/utils/commentJson.ts:115` |  — packages/cli/src/utils/commentJson.ts:114-116 — 只要路径命中且值为字符串，就直接赋回 originalValue \|\| packages/cli/src/utils/commentJson.ts:13 与 :159 — EnvVarMapping.resolvedValue 被记录但从未被读取 \|\| packages/cli/src/config/settings.ts:417-423 — setValue 会把整个作用域对象作为 updates 交给 saveSettings，用户的新值也走同一条还原路径 |
| r2 | FP | P2/安全 | SECURITY-002 | `packages/cli/src/utils/commentJson.ts:120` |  — packages/cli/src/utils/commentJson.ts:117-120 — 仅当 typeof value === 'object' && !Array.isArray(value) 才递归，数组元素不参与还原 \|\| packages/cli/src/utils/commentJson.ts:162-169 — trackEnvVarMappings 的递归条件没有排除数组，会产出带数组下标路径的映射 \|\| packages/cli/src/utils/envVarResolver.ts:78-91 — 解析阶段对数组逐项做替换 |
| r2 | TP | P2/可靠性 | RELIABILITY-001 | `packages/cli/src/utils/commentJson.ts:39` |  — packages/cli/src/utils/commentJson.ts:34-40 — catch 中只 console.error 并 return，无返回值/无抛出 \|\| packages/cli/src/config/settings.ts:738-742 — updateSettingsFilePreservingFormat 调用后 saveSettings 直接结束，无任何结果检查 \|\| packages/cli/src/utils/commentJson.ts:47-49 — 解析通过时才写文件，两侧行为差异没有对外暴露 |
| r2 | TP | P2/可靠性 | OFFLINE-FIRST-002 | `web/src/lib/components/asset-viewer/photo-viewer.svelte:75` |  — web/src/lib/components/asset-viewer/photo-viewer.svelte:74-76 — 用 preloadImageUrl(getAssetUrl(...)) 取代 new Image() 预加载 \|\| web/src/lib/utils/sw-messaging.ts:7-9 — preloadImageUrl 只 postMessage，没有回退路径 \|\| service-worker/index.ts:14-21 install/activate 期间才开始接管；:85-89 仅 SW 收到 'preload' 才调用 immichAsset |
| r2 | FP | P2/可靠性 | PROPERTY-RENDER-001 | `core/src/main/java/io/kestra/plugin/core/execution/Assert.java:89` |  — Assert.java:88-89 — MAPPER.readValue(this.conditions.getExpression(), LIST_TYPE_REFERENCE) \|\| Property.java:365-376 — PropertyDeserializer：遇到数组转成 JSON 串，遇到普通字符串则原样保留，因此表达式形态会保持 `{{ ... }}` \|\| RunContextProperty.java:103-110 — 标准入口 asList(Class) 会先用 runContext.render 渲染再解析，且对 null property 返回空列表 |
| r2 | FP | P2/可靠性 | 对外上报字段名变更需同步消费方或保持原字段名。 | `src/services/posthog/telemetry/TelemetryService.ts:532` |  — properties: { - taskId, + ulid, modelId, ...data }（新侧 531-533 行） |
| r2 | TP | P3/可靠性 | RESOURCE-003 | `spring-ai-alibaba-jmanus/src/main/java/com/alibaba/cloud/ai/example/manus/tool/browser/actions/MoveToAndClickAction.java:73` |  — MoveToAndClickAction.java:73-77 移除红点的 evaluate 位于 try 块内、page.mouse().click 之后 \|\| MoveToAndClickAction.java:79-82 catch 中直接 return，未清理 markerId 对应元素 \|\| MoveToAndClickAction.java:63-64 红点 z-index 99999 且 24x24，属于明显干扰元素 |
| r2 | FP | P2/可维护 | API-001 | `lib/voyager-core/src/lib.rs:329` |  — lib/voyager-core/src/lib.rs:329-346 只有 from_nanos/from_secs/as_nanos/as_secs，无任何文档注释 \|\| voyager/modules/consensus/ethereum/src/main.rs:167 与 voyager/modules/consensus/movement/src/main.rs:165 都在调用 from_nanos 传入非纳秒值 |
| r3 | FP | P2/可维护 | MAINTAINABILITY-002 | `core/src/main/java/io/kestra/core/runners/pebble/functions/FileEmptyFunction.java:93` |  — FileEmptyFunction.java:93-102 的 isFileUriValid 与 FileSizeFunction.java:91-100 完全一致（同样的 authorizedBasePath 拼装与 startsWith 判断） \|\| FileEmptyFunction.java:54-62 的 getUriFromThePath 与 FileSizeFunction.java:52-60 一致 \|\| FileEmptyFunction.java:79-91 的 checkIfFileFromParentExecution 与 FileSizeFunction.java:77-89 及 FileExistsFunction 中的同名字段方法一字不差 |
| r3 | TP | P2/可维护 | MAINTAINABILITY-007 | `core/src/main/java/io/kestra/core/runners/pebble/functions/FileExistsFunction.java:89` |  — FileExistsFunction.java:89-98 的 isFileUriValid 与 FileSizeFunction.java:91-100 逐行一致 \|\| FileExistsFunction.java:51-59 的 getUriFromThePath 与 FileSizeFunction.java:52-60 一致 \|\| FileExistsFunction.java:75-87 的 checkIfFileFromParentExecution 与 FileSizeFunction.java:77-89 及 FileEmptyFunction.java:79-91 内容相同 |
| r3 | FP | P3/可维护性 | MAINTAINABILITY-009 | `src/backend/base/langflow/schema/serialize.py:1` |  — src/backend/base/langflow/schema/serialize.py:1-13 — 仅保留 str_to_uuid 与 UUIDstr，序列化函数已删除 \|\| src/backend/base/langflow/serialization/__init__.py:1 — 新增包导出 serialize，与新模块同名 \|\| src/backend/base/langflow/services/database/models/user/model.py:7 — 仍从 langflow.schema.serialize 导入 UUIDstr |
| r3 | TP | P2/可靠性 | RELIABILITY-004 | `packages/cli/src/utils/commentJson.ts:39` |  — packages/cli/src/utils/commentJson.ts:34-40 — catch 中 console.error 后直接 return;，函数返回 void \|\| packages/cli/src/config/settings.ts:419-422 — setValue 先 setNestedProperty 更新内存并重算 _merged，再调用 saveSettings \|\| packages/cli/src/config/settings.ts:738-742 — saveSettings 不检查保存结果，仅在抛错时记录日志 |
| r3 | FP | P0/可靠性 | API-BREAK-001 | `src/Mod/TechDraw/App/DrawUtil.cpp:1855` |  — src/Mod/TechDraw/App/DrawUtil.cpp:1855 — 三个函数定义（原 DrawUtil::isCosmeticVertex/isCosmeticEdge/isCenterLine）从此处的 diff 中删除 \|\| src/Mod/TechDraw/App/CosmeticExtension.cpp:71/77/78 — DU::isCosmeticVertex / DU::isCosmeticEdge / DU::isCenterLine 仍被调用 |
| r3 | TP | P1/可靠性 | CONFIG-002 | `comfy_extras/nodes_train.py:346` |  — comfy_extras/nodes_train.py:344-346 — lora_dtype 选项为 ["bf16", "fp32"]，default 为 "bf32" \|\| node_helpers.py:46-52 — string_to_torch_dtype 只判断 "fp32"/"fp16"/"bf16"，无 else 分支，其它输入返回 None |
| r3 | FP | P3/可测试性 | TESTABILITY-001 | `spring-ai-alibaba-jmanus/src/main/java/com/alibaba/cloud/ai/example/manus/tool/browser/actions/NavigateAction.java:41` |  — NavigateAction.java:41-44 — 补全逻辑以 if 内联在 execute 中，无法脱离 Page 单测 \|\| 全仓搜索 NavigateAction 只命中 BrowserUseTool.java:28,224 与 NavigateAction.java 自身，无测试文件 \|\| spring-ai-alibaba-mcp/.../NacosHelper.java:44,68 存在相同的 startsWith("http://")/startsWith("https://") 补全写法 |

### AACR · new_diff（35 条去重 finding）

| 轮次 | 判定 | 严重级/类别 | rule | file:line | evidence |
|---|---|---|---|---|---|
| r1 | FP | P1/可测试性 | TEST-COMPAT-001 | `codex-rs/core/src/config_profile.rs:30` |  — codex-rs/protocol/src/mcp_protocol.rs:368-378 — Profile 结构体已不再包含 disable_response_storage 字段 \|\| codex-rs/mcp-server/tests/suite/config.rs:107-116 — 仍写 `Profile { …, disable_response_storage: Some(false), … }` \|\| codex-rs/mcp-server/tests/suite/config.rs:54 — 测试 fixture 仍写 `disable_response_storage = false` \|\| codex-rs/core/src/config_profile.rs:25-35 — From<ConfigProfile> for Profile 已不再设置该字段 |
| r1 | FP | P2/可维护 | CONTRACT-REMOVAL-001 | `codex-rs/protocol/src/mcp_protocol.rs:373` |  — codex-rs/protocol/src/mcp_protocol.rs:373 — 删除 `pub disable_response_storage: Option<bool>,` \|\| codex-rs/mcp-server/tests/suite/config.rs:114 — `get_config_toml_parses_all_fields` 中 `Profile { ..., disable_response_storage: Some(false), ... }` 仍构造该字段 \|\| codex-rs/mcp-server/tests/suite/config.rs:54 — 测试用 config.toml 里仍写着 `disable_response_storage = false` \|\| docs/config.md:365-370、docs/zdr.md:9-15 — 仍指导用户设置 `disable_response_storage = true` |
| r1 | FP | P2/可靠性 | CORRECTNESS-003 | `rag/utils/infinity_conn.py:72` |  — rag/utils/infinity_conn.py:72-84 — 对 field_keyword 返回 True 的字段改用 filter_fulltext 拼接 \|\| conf/infinity_mapping.json:37 — entity_kwd 列 analyzer 为 whitespace-# \|\| rag/utils/infinity_conn.py:351-357 — filter_fulltext 的匹配结果受 minimum_should_match 控制，说明它是分词匹配而非等值匹配 \|\| graphrag/utils.py:436 — delete({'entity_kwd': sorted(change.removed_nodes), ...}) 直接复用该过滤器 |
| r1 | FP | P1/可靠性 | API-REMOVAL-001 | `src/Mod/TechDraw/App/DrawUtil.h:252` |  — src/Mod/TechDraw/App/DrawUtil.h 删除的声明行（原 252-254）— static bool isCosmeticVertex/ isCosmeticEdge/ isCenterLine(App::DocumentObject* owner, std::string element); \|\| src/Mod/TechDraw/App/CosmeticExtension.cpp:37 — using DU = DrawUtil; \|\| src/Mod/TechDraw/App/CosmeticExtension.cpp:71 — DU::isCosmeticVertex(getOwner(), name)) { \|\| src/Mod/TechDraw/App/CosmeticExtension.cpp:77-78 — ( DU::isCosmeticEdge(getOwner(), name) \|\| DU::isCenterLine(getOwner(),  |
| r1 | FP | P2/可维护 | MAINTAINABILITY-DUP-001 | `src/joystick/hidapi/SDL_hidapi_8bitdo.c:145` |  — src/joystick/hidapi/SDL_hidapi_8bitdo.c:145-147 逐个比较 USB_PRODUCT_8BITDO_SN30_Pro / SN30_Pro_BT / SF30_Pro / Pro_2 / Pro_2_BT \|\| src/joystick/SDL_joystick.c:3180-3182 的 SDL_IsJoystick8BitDoController 返回同一批 5 个 ID 的判断，并被 SDL_hidapi_8bitdo.c:122-125 的 HIDAPI_Driver8BitDo_IsSupportedDevice 用来决定驱动是否接管设备 \|\| 两处都是硬编码的 product_id 比较，没有共用谓词 |
| r1 | FP | P2/性能 | TEST-TIMEOUT-003 | `x-pack/plugin/async-search/src/internalClusterTest/java/org/elasticsearch/xpack/search/AsyncSearchErrorTraceIT.java:172` |  — AsyncSearchErrorTraceIT.java:172-174 — while 循环无计数/时间上限，每轮 sleep 1s 无限重试 \|\| AsyncSearchErrorTraceIT.java:206-208、240-242 — 另两个新用例同样写法 |
| r1 | TP | P2/可维护 | 组合配置中把「已确认可用的规则子集」扩大为「整组规则集合」时，必须核对整组内被显式排除/延迟的规则是否已修复，避免 CI 一次性失败。 | `ruff.toml:10` |  — hunk 删除行：-    # TODO: Enable F821 after all errors has been fixed. Remaining errors: 7. \|\| hunk 新增行：+    "F",  # 整组启用 Pyflakes，包含 F821 \|\| 原配置通过 lint.select 逐条列出 S307/F401/F841，F821 处于未启用状态 |
| r1 | FP | P1/可靠性 | CONFIG-PERSIST-001 | `tsl/src/bgw_policy/continuous_aggregate_api.c:172` |  — tsl/src/bgw_policy/continuous_aggregate_api.c:172-180 新增 policy_refresh_cagg_get_refresh_newest_first，读 POL_REFRESH_CONF_KEY_REFRESH_NEWEST_FIRST，found 为 false 时返回 true \|\| tsl/src/bgw_policy/continuous_aggregate_api.c:720-725 policy_refresh_cagg_add 只读取 PG_GETARG(7)/(8)/(9)，没有读第 11 个参数（下标 10） \|\| tsl/src/bgw_policy/continuous_aggregate_api.c:650-663 构建 config JSON 时只写 include_tiered_data、buckets_per_batch、max_batches_per_execution，没有 refresh_newes |
| r2 | FP | P2/可维护 | MAINTAINABILITY-005 | `core/src/main/java/io/kestra/core/runners/pebble/functions/FileEmptyFunction.java:93` |  — FileEmptyFunction.java:93-102 与 FileSizeFunction.java:91-100 — isFileUriValid 方法体逐行相同 \|\| FileEmptyFunction.java:79-91 与 FileSizeFunction.java:77-89 — checkIfFileFromParentExecution 逐行相同 \|\| FileEmptyFunction.java:54-62 与 FileSizeFunction.java:52-60 — getUriFromThePath 逐行相同 |
| r2 | FP | P2/可维护 | MAINTAINABILITY-006 | `core/src/main/java/io/kestra/core/runners/pebble/functions/FileExistsFunction.java:89` |  — FileExistsFunction.java:89-98 与 FileSizeFunction.java:91-100 — isFileUriValid 方法体逐行相同 \|\| FileExistsFunction.java:75-87 与 FileSizeFunction.java:77-89 — checkIfFileFromParentExecution 逐行相同 \|\| FileExistsFunction.java:51-59 与 FileSizeFunction.java:52-60 — getUriFromThePath 逐行相同 |
| r2 | FP | P1/可维护 | MAINTAIN-001 | `codex-rs/tui/src/lib.rs:132` |  — codex-rs/tui/src/lib.rs:132 — 本次删除了 `disable_response_storage: cli.oss.then_some(true),` 这一行覆盖 \|\| codex-rs/mcp-server/tests/suite/config.rs:114 — `disable_response_storage: Some(false),` 位于 `Profile { model: Some("gpt-4o".into()), model_provider: Some("openai".into()), ... }` 结构体字面量内 \|\| codex-rs/mcp-server/tests/suite/config.rs:54 — 测试用的 config.toml 片段仍写着 `disable_response_storage = false` \|\| 本 MR 同时修改了 codex-rs/protocol/src/mcp_protocol.rs（+0/-1 |
| r2 | FP | P1/可测试性 | BUILD-001 | `codex-rs/core/src/config_profile.rs:30` |  — codex-rs/core/src/config_profile.rs:28-33 — `From<ConfigProfile> for Profile` 不再设置 `disable_response_storage`（diff 删除 `disable_response_storage: config_profile.disable_response_storage,`） \|\| codex-rs/mcp-server/tests/suite/config.rs:114 — 仍存在 `disable_response_storage: Some(false),` \|\| codex-rs/mcp-server/tests/suite/config.rs:54 — TOML fixture 里仍有 `disable_response_storage = false` \|\| 全仓搜索 `disable_response_storage` 在 protocol 目录已无命中，说明 `Profile |
| r2 | TP | P2/可维护 | OBSERVABILITY-001 | `src/core/storage/state.ts:80` |  — src/core/storage/state.ts:80, 231, 236, 303, 342, 345 — 新增 6 条 [PERF] console.log \|\| 调用链：Controller.getStateToPostToWebview (src/core/controller/index.ts:835) → getAllExtensionState (src/core/storage/state.ts:78) \|\| 同函数内共 78 处 getGlobalState、24 处 getSecret 调用 |
| r2 | TP | P2/可维护 | OBSERVABILITY-001 | `src/core/controller/models/updateApiConfigurationProto.ts:19` |  — src/core/controller/models/updateApiConfigurationProto.ts:19, 31, 37, 45, 51, 54, 59 — 均为新增的 [PERF] 日志（成功路径 6 条，catch 1 条） \|\| 调用方：webview-ui/src/components/settings/utils/useApiConfigurationHandlers.ts:30 与 webview-ui/src/components/chat/ChatTextArea.tsx:974 |
| r2 | FP | P3/可测试性 | TESTABILITY-001 | `packages/support/src/helpers.php:184` |  — 在 glob `tests/**` 与 `**/*Test.php` 中检索 generate_search_column_expression：无命中 \|\| packages/support/src/helpers.php:184-188 — 新增分支依赖三个条件（驱动名、`->` 子串、$isSearchForcedCaseInsensitive）才触发 |
| r2 | FP | P1/可靠性 | CORRECTNESS-003 | `packages/cli/src/utils/commentJson.ts:115` |  — packages/cli/src/utils/commentJson.ts:114-116 — 只要路径命中且值为字符串，就直接赋回 originalValue \|\| packages/cli/src/utils/commentJson.ts:13 与 :159 — EnvVarMapping.resolvedValue 被记录但从未被读取 \|\| packages/cli/src/config/settings.ts:417-423 — setValue 会把整个作用域对象作为 updates 交给 saveSettings，用户的新值也走同一条还原路径 |
| r2 | FP | P2/安全 | SECURITY-002 | `packages/cli/src/utils/commentJson.ts:120` |  — packages/cli/src/utils/commentJson.ts:117-120 — 仅当 typeof value === 'object' && !Array.isArray(value) 才递归，数组元素不参与还原 \|\| packages/cli/src/utils/commentJson.ts:162-169 — trackEnvVarMappings 的递归条件没有排除数组，会产出带数组下标路径的映射 \|\| packages/cli/src/utils/envVarResolver.ts:78-91 — 解析阶段对数组逐项做替换 |
| r2 | TP | P2/可靠性 | RELIABILITY-001 | `packages/cli/src/utils/commentJson.ts:39` |  — packages/cli/src/utils/commentJson.ts:34-40 — catch 中只 console.error 并 return，无返回值/无抛出 \|\| packages/cli/src/config/settings.ts:738-742 — updateSettingsFilePreservingFormat 调用后 saveSettings 直接结束，无任何结果检查 \|\| packages/cli/src/utils/commentJson.ts:47-49 — 解析通过时才写文件，两侧行为差异没有对外暴露 |
| r2 | TP | P2/可靠性 | OFFLINE-FIRST-002 | `web/src/lib/components/asset-viewer/photo-viewer.svelte:75` |  — web/src/lib/components/asset-viewer/photo-viewer.svelte:74-76 — 用 preloadImageUrl(getAssetUrl(...)) 取代 new Image() 预加载 \|\| web/src/lib/utils/sw-messaging.ts:7-9 — preloadImageUrl 只 postMessage，没有回退路径 \|\| service-worker/index.ts:14-21 install/activate 期间才开始接管；:85-89 仅 SW 收到 'preload' 才调用 immichAsset |
| r2 | FP | P0/可靠性 | API-001 | `src/Mod/TechDraw/App/DrawUtil.h:250` |  — DrawUtil.h:250 附近 — 三个 static bool isCosmeticVertex/isCosmeticEdge/isCenterLine(App::DocumentObject*, std::string) 声明被删除 \|\| src/Mod/TechDraw/App/CosmeticExtension.cpp:71 — DU::isCosmeticVertex(getOwner(), name) \|\| src/Mod/TechDraw/App/CosmeticExtension.cpp:77-78 — DU::isCosmeticEdge(getOwner(), name) 与 DU::isCenterLine(getOwner(), name) |
| r2 | FP | P0/可靠性 | API-001 | `src/Mod/TechDraw/App/DrawUtil.cpp:1855` |  — DrawUtil.cpp:1855 附近 — isCosmeticVertex / isCosmeticEdge / isCenterLine 三个定义随本次改动被删除 \|\| src/Mod/TechDraw/App/CosmeticExtension.cpp:71 — DU::isCosmeticVertex(getOwner(), name) \|\| src/Mod/TechDraw/App/CosmeticExtension.cpp:77 — DU::isCosmeticEdge(getOwner(), name) \|\| src/Mod/TechDraw/App/CosmeticExtension.cpp:78 — DU::isCenterLine(getOwner(), name) |
| r2 | FP | P2/可维护 | MAINTAINABILITY-003 | `pkg/gofr/handler.go:72` |  — pkg/gofr/handler.go:66-70 — 注释宣称 injects the trace ID ... into all logs made during this request's lifecycle \|\| pkg/gofr/container/container.go:112 — metrics.NewMetricsManager(..., c.Logger) 在启动时保存 logger \|\| pkg/gofr/container/container.go:121,123 — redis.NewClient(conf, c.Logger, ...)、sql.NewSQL(conf, c.Logger, ...) 同样在启动时保存 \|\| pkg/gofr/container/container.go:167 — file.New(c.Logger) 保存的是原始 logger |
| r2 | FP | P2/可靠性 | PROPERTY-RENDER-001 | `core/src/main/java/io/kestra/plugin/core/execution/Assert.java:89` |  — Assert.java:88-89 — MAPPER.readValue(this.conditions.getExpression(), LIST_TYPE_REFERENCE) \|\| Property.java:365-376 — PropertyDeserializer：遇到数组转成 JSON 串，遇到普通字符串则原样保留，因此表达式形态会保持 `{{ ... }}` \|\| RunContextProperty.java:103-110 — 标准入口 asList(Class) 会先用 runContext.render 渲染再解析，且对 null property 返回空列表 |
| r2 | FP | P2/可靠性 | 对外上报字段名变更需同步消费方或保持原字段名。 | `src/services/posthog/telemetry/TelemetryService.ts:532` |  — properties: { - taskId, + ulid, modelId, ...data }（新侧 531-533 行） |
| r2 | TP | P3/可靠性 | RESOURCE-003 | `spring-ai-alibaba-jmanus/src/main/java/com/alibaba/cloud/ai/example/manus/tool/browser/actions/MoveToAndClickAction.java:73` |  — MoveToAndClickAction.java:73-77 移除红点的 evaluate 位于 try 块内、page.mouse().click 之后 \|\| MoveToAndClickAction.java:79-82 catch 中直接 return，未清理 markerId 对应元素 \|\| MoveToAndClickAction.java:63-64 红点 z-index 99999 且 24x24，属于明显干扰元素 |
| r2 | FP | P2/可维护 | API-001 | `lib/voyager-core/src/lib.rs:329` |  — lib/voyager-core/src/lib.rs:329-346 只有 from_nanos/from_secs/as_nanos/as_secs，无任何文档注释 \|\| voyager/modules/consensus/ethereum/src/main.rs:167 与 voyager/modules/consensus/movement/src/main.rs:165 都在调用 from_nanos 传入非纳秒值 |
| r3 | FP | P2/可维护 | MAINTAINABILITY-002 | `core/src/main/java/io/kestra/core/runners/pebble/functions/FileEmptyFunction.java:93` |  — FileEmptyFunction.java:93-102 的 isFileUriValid 与 FileSizeFunction.java:91-100 完全一致（同样的 authorizedBasePath 拼装与 startsWith 判断） \|\| FileEmptyFunction.java:54-62 的 getUriFromThePath 与 FileSizeFunction.java:52-60 一致 \|\| FileEmptyFunction.java:79-91 的 checkIfFileFromParentExecution 与 FileSizeFunction.java:77-89 及 FileExistsFunction 中的同名字段方法一字不差 |
| r3 | TP | P2/可维护 | MAINTAINABILITY-007 | `core/src/main/java/io/kestra/core/runners/pebble/functions/FileExistsFunction.java:89` |  — FileExistsFunction.java:89-98 的 isFileUriValid 与 FileSizeFunction.java:91-100 逐行一致 \|\| FileExistsFunction.java:51-59 的 getUriFromThePath 与 FileSizeFunction.java:52-60 一致 \|\| FileExistsFunction.java:75-87 的 checkIfFileFromParentExecution 与 FileSizeFunction.java:77-89 及 FileEmptyFunction.java:79-91 内容相同 |
| r3 | FP | P3/可维护性 | MAINTAINABILITY-009 | `src/backend/base/langflow/schema/serialize.py:1` |  — src/backend/base/langflow/schema/serialize.py:1-13 — 仅保留 str_to_uuid 与 UUIDstr，序列化函数已删除 \|\| src/backend/base/langflow/serialization/__init__.py:1 — 新增包导出 serialize，与新模块同名 \|\| src/backend/base/langflow/services/database/models/user/model.py:7 — 仍从 langflow.schema.serialize 导入 UUIDstr |
| r3 | TP | P2/可靠性 | RELIABILITY-004 | `packages/cli/src/utils/commentJson.ts:39` |  — packages/cli/src/utils/commentJson.ts:34-40 — catch 中 console.error 后直接 return;，函数返回 void \|\| packages/cli/src/config/settings.ts:419-422 — setValue 先 setNestedProperty 更新内存并重算 _merged，再调用 saveSettings \|\| packages/cli/src/config/settings.ts:738-742 — saveSettings 不检查保存结果，仅在抛错时记录日志 |
| r3 | TP | P1/可靠性 | RELIABILITY-001 | `pkg/gofr/http_server.go:43` |  — pkg/gofr/http_server.go:36-46 — 改动前 r.Use(Tracer, Logging, CORS, Metrics) 中 Logging 位于 CORS 之前；改动后 43、45 行单独 r.Use 注册，排在 36-40 行的 CORS、Metrics 之后 \|\| pkg/gofr/http/middleware/cors.go:18-21 — if r.Method == http.MethodOptions { w.WriteHeader(http.StatusOK); return }，直接短路不调用 inner \|\| pkg/gofr/http/middleware/logger.go:110-114 — 只有请求进入 loggingMiddleware 才会打日志和执行 panicRecovery |
| r3 | FP | P0/可靠性 | API-BREAK-001 | `src/Mod/TechDraw/App/DrawUtil.h:252` |  — src/Mod/TechDraw/App/DrawUtil.h:252 — 三个 static 声明（isCosmeticVertex/isCosmeticEdge/isCenterLine）插入位置在此处，diff 中被删除 \|\| src/Mod/TechDraw/App/CosmeticExtension.cpp:71 — DU::isCosmeticVertex(getOwner(), name) \|\| src/Mod/TechDraw/App/CosmeticExtension.cpp:77 — ( DU::isCosmeticEdge(getOwner(), name) \|\| src/Mod/TechDraw/App/CosmeticExtension.cpp:78 — DU::isCenterLine(getOwner(), name) ) ) { |
| r3 | FP | P0/可靠性 | API-BREAK-001 | `src/Mod/TechDraw/App/DrawUtil.cpp:1855` |  — src/Mod/TechDraw/App/DrawUtil.cpp:1855 — 三个函数定义（原 DrawUtil::isCosmeticVertex/isCosmeticEdge/isCenterLine）从此处的 diff 中删除 \|\| src/Mod/TechDraw/App/CosmeticExtension.cpp:71/77/78 — DU::isCosmeticVertex / DU::isCosmeticEdge / DU::isCenterLine 仍被调用 |
| r3 | TP | P1/可靠性 | CONFIG-002 | `comfy_extras/nodes_train.py:346` |  — comfy_extras/nodes_train.py:344-346 — lora_dtype 选项为 ["bf16", "fp32"]，default 为 "bf32" \|\| node_helpers.py:46-52 — string_to_torch_dtype 只判断 "fp32"/"fp16"/"bf16"，无 else 分支，其它输入返回 None |
| r3 | FP | P3/可测试性 | TESTABILITY-001 | `spring-ai-alibaba-jmanus/src/main/java/com/alibaba/cloud/ai/example/manus/tool/browser/actions/NavigateAction.java:41` |  — NavigateAction.java:41-44 — 补全逻辑以 if 内联在 execute 中，无法脱离 Page 单测 \|\| 全仓搜索 NavigateAction 只命中 BrowserUseTool.java:28,224 与 NavigateAction.java 自身，无测试文件 \|\| spring-ai-alibaba-mcp/.../NacosHelper.java:44,68 存在相同的 startsWith("http://")/startsWith("https://") 补全写法 |

### CRB · new_full（26 条去重 finding）

| 轮次 | 判定 | 严重级/类别 | rule | file:line | evidence |
|---|---|---|---|---|---|
| r1 | TP | P1/可靠性 | CORRECTNESS-004 | `src/sentry/api/endpoints/organization_auditlogs.py:71` | 新特性开关在未请求优化分页时也无条件求值，可能使整个接口失败 — src/sentry/api/endpoints/organization_auditlogs.py:70-71 — use_optimized 与 enable_advanced 两行，后者无条件求值 \|\| 全仓库搜索 has_global_access 仅命中 organization_auditlogs.py:71 这一行，无任何定义或其他引用 \|\| src/sentry/api/endpoints/organization_auditlogs.py:45 — organization_context 为 RpcUserOrganizationContext，快照中查不到 member 及该属性的定义 |
| r1 | FP | P3/可测试性 | TESTABILITY-001 | `static/app/views/explore/hooks/useGetTraceItemAttributeKeys.tsx:55` | 新增的 useGetTraceItemAttributeKeys 没有任何单测覆盖 — static/app/views/explore/hooks/useGetTraceItemAttributeKeys.tsx:55 — 新增 hook，仓库中不存在 useGetTraceItemAttributeKeys.spec.tsx \|\| static/app/views/explore/hooks/useGetTraceItemAttributeKeys.tsx:97-102 — 非法字符白名单正则过滤逻辑从旧 hook 搬来 \|\| static/app/views/explore/hooks/useGetTraceItemAttributeValues.spec.tsx:1 — 同类 hook 有对应 spec 文件 |
| r1 | FP | P2/可测试性 | TEST-COVERAGE-001 | `packages/lib/server/service/__tests__/insightsBooking.integration-test.ts:332` | org/team 授权条件的断言只比字符串，生成的 SQL 从未真正在数据库执行过 — packages/lib/server/service/__tests__/insightsBooking.integration-test.ts:332-343 org 作用域只做 Prisma.sql 文本相等断言，未执行查询 \|\| packages/lib/server/service/__tests__/insightsBooking.integration-test.ts:295-299 team 作用域同样只有文本断言 \|\| packages/lib/server/service/__tests__/insightsBooking.integration-test.ts:480-491 唯一执行 $queryRaw 的用例使用 scope: "user"，org/team 的 ANY 数组参数路径未被数据库验证 \|\| diff 中删除了原 describe("findMany") 用例（原先会真实执行 findMany 校验返回结果） |
| r1 | FP | P2/可测试性 | TESTABILITY-001 | `spec/serializers/user_serializer_spec.rb:76` | 新增的 website_name 缺少分支与守卫用例，144-146 行的同层域名分支完全没有被测试到 — spec/serializers/user_serializer_spec.rb:78-89 — 三次 stub 的场景均不进入 144-146 行的同层域名分支 \|\| app/serializers/user_serializer.rb:144-146 — elsif 分支（如 www.example.com vs forum.example.com）无对应用例 \|\| spec/serializers/user_serializer_spec.rb:11 — untrusted_attributes 清单未包含 :website_name |
| r1 | FP | P2/可靠性 | 删除原有关键运行时配置项时，应确认其行为变化已被替代方案覆盖，或同步迁移到其他配置文件/初始化器 | `config/environments/production.rb:24` | 生产环境移除了 I18n 语言回退配置，缺失翻译将不再回退到默认语言 — hunk 新侧 24-29 行删除了注释与 `config.i18n.fallbacks = true` 整段配置 \|\| 删除后该环境块内不再有任何 i18n fallbacks 设置，Rails 默认 fallbacks 为关闭状态 |
| r1 | FP | P3/可测试性 | TESTABILITY-005 | `tests/sentry/integrations/services/test_assignment_source.py:7` | 新测试类只覆盖 from_dict/to_dict，from_integration 无直接测试 — tests/sentry/integrations/services/test_assignment_source.py:7-38 — 仅 test_from_dict_empty_array / test_from_dict_inalid_data / test_from_dict_valid_data / test_to_dict 四个用例 \|\| src/sentry/integrations/services/assignment_source.py:21-25 — from_integration 用 integration.name 与 integration.id 构造 \|\| src/sentry/integrations/utils/sync.py:98、115 — 入站同步用 AssignmentSource.from_integration(integration) 作为来源 |
| r1 | FP | P2/性能 | PERF-002 | `pkg/services/authz/rbac/service.go:137` | 缓存命中但判定为拒绝时，每个不同资源名都会回退查一次数据库 — pkg/services/authz/rbac/service.go:137 — 缓存命中但 allowed 为 false 时执行该行后继续走到 service.go:139 的 getIdentityPermissions \|\| pkg/services/authz/rbac/service.go:116 — 拒绝缓存键包含 checkReq.Name 与 checkReq.ParentFolder，每个资源名一个键 \|\| pkg/services/authz/rbac/service.go:400 — getIdentityPermissions → getUserPermissions 每次都调用 s.permissionStore.GetUserPermissions |
| r1 | FP | P2/可测试性 | TESTABILITY-001 | `pkg/services/anonymous/anonimpl/anonstore/database_test.go:69` | 上限测试只覆盖“新设备被拒”，缺少“已有设备达上限仍可更新”和被拒设备未落库的断言 — database_test.go:62-69 只有一次成功创建 + 一次 ErrorIs 断言，没有 CountDevices / ListDevices 校验 \|\| anonstore/database.go:105 `func (AnonDBStore) CreateOrUpdateDevice(ctx, *Device) error` 同时承担插入与更新 \|\| impl.go:93 每次打标都会走 CreateOrUpdateDevice，已有设备靠它刷新 UpdatedAt |
| r1 | FP | P3/可测试性 | TEST-002 | `pkg/services/annotations/annotationsimpl/cleanup_test.go:98` | 新增大批量用例每次非 short 运行都要写 12 万行再删 4 万行 — pkg/services/annotations/annotationsimpl/cleanup_test.go:99-101 — createAnnotationsNum: 40003，annotationCleanupJobBatchSize: 32767 \|\| pkg/services/annotations/annotationsimpl/cleanup_test.go:116-118 — 每个子测试都会先插入并断言 40003 条注解、80006 条标签 \|\| pkg/services/annotations/annotationsimpl/xorm_store.go:608 — 内联 ID 分支只在 SQLite 且批量 > 999 时触发 |
| r2 | FP | P2/可维护 | MAINTAINABILITY-002 | `src/sentry/api/endpoints/organization_auditlogs.py:71` | 用未校验的查询参数加用户身份切换分页器，同一端点出现两套游标语义 — src/sentry/api/endpoints/organization_auditlogs.py:70-73 — use_optimized 取自 request.GET，enable_advanced 取自 is_superuser / organization_context.member.has_global_access，二者决定 paginator_cls \|\| src/sentry/api/endpoints/organization_auditlogs.py:22-31 — AuditLogQueryParamSerializer 未定义 optimized_pagination，参数不经过校验 \|\| src/sentry/api/paginator.py:238-241 与 842-843 — 两种分页器对 cursor.value 的解释不同 |
| r2 | FP | P2/可维护 | MAINTAINABILITY-003 | `src/sentry/migrations/0917_convert_org_saved_searches_to_views.py:16` | 0917 迁移改成空操作，注释指向的 0921 迁移不在本次 MR 中 — src/sentry/migrations/0917_convert_org_saved_searches_to_views.py:14-16 注释后直接 return，原 update_or_create 逻辑被删除 \|\| src/sentry/migrations/0921_convert_org_saved_searches_to_views_rerevised.py 在本 MR 变更文件与仓库快照中均不存在 \|\| tests/sentry/migrations/test_0917_convert_org_saved_searches_to_views.py 在本 MR 中被完整删除（+0/-34） |
| r2 | FP | P2/可移植 | PORTABILITY-001 | `static/app/views/explore/toolbar/toolbarVisualize.tsx:50` | 删除图表时调用 toSpliced，老浏览器会直接抛错 — static/app/views/explore/toolbar/toolbarVisualize.tsx:50 — visualizes.toSpliced(group, 1) \|\| 仓库中 toSpliced 仅出现在本次新增的 toolbarVisualize.tsx:50 与 toolbarVisualize.tsx:147 两处，static/ 下未见 toSorted / toReversed / findLast 等其他 ES2023 数组方法的既有用法或 polyfill |
| r2 | FP | P2/可测试性 | TEST-COVERAGE-001 | `packages/lib/server/service/__tests__/insightsBooking.integration-test.ts:437` | 删除了两个 Caching 测试用例，缓存逻辑不再有测试覆盖 — packages/lib/server/service/__tests__/insightsBooking.integration-test.ts:437 — 现在这里是 describe("getBaseConditions")，原 Caching 块被删除 \|\| packages/lib/server/service/insightsBooking.ts:84-95 — 缓存分支 cachedAuthConditions / cachedFilterConditions 仍保留 \|\| diff 中被删除的两个用例：should cache authorization conditions / should cache filter conditions |
| r2 | FP | P2/可靠性 | CORRECTNESS-003 | `app/controllers/admin/groups_controller.rb:71` | add_members 静默忽略无效用户名，接口仍返回成功 — app/controllers/admin/groups_controller.rb:71-75 — usernames.split(",").each { \|username\| if user = User.find_by_username(username) ... group.add(user) } \|\| app/controllers/admin/groups_controller.rb:77-78 — 循环结束后无条件 if group.save → render json: success_json \|\| config/locales/client.en.yml 中 admin.groups.add_members / selector_placeholder 表明该入口供管理员手工输入用户名 |
| r2 | FP | P3/可测试性 | TESTABILITY-001 | `spec/controllers/admin/embedding_controller_spec.rb:4` | 新增的 EmbeddingController 测试只断言继承关系，没有覆盖 show/update 的返回内容 — spec/controllers/admin/embedding_controller_spec.rb:4-6 — 仅断言子类关系 \|\| app/controllers/admin/embedding_controller.rb:5-11 — show/update 均依赖 EmbeddingSerializer，无对应测试 |
| r2 | FP | P2/可靠性 | 环境配置文件中的全局默认行为（如 I18n fallback）被移除时，需确认是否在其它配置层或环境中提供了等价设置，否则属于行为回归。 | `config/environments/profile.rb:27` | 移除了 I18n 回退配置，缺失翻译时可能直接显示 key 而非默认语言 — Hunk 删除行：`config.i18n.fallbacks = true`（原第 30-32 行区间） \|\| Hunk 新侧 27-32 行仅保留 `config.action_dispatch.x_sendfile_header` 与 `config.action_mailer.smtp_settings`，未见等价的 i18n fallback 配置 |
| r2 | FP | P2/可维护 | COMPAT-002 | `server-spi-private/src/main/java/org/keycloak/protocol/oidc/grants/OAuth2GrantType.java:102` | 删除了 public Context(Context) 拷贝构造器，破坏自定义 grant 实现的兼容性 — server-spi-private/src/main/java/org/keycloak/protocol/oidc/grants/OAuth2GrantType.java:102 — diff 在同一处删除了 `public Context(Context context) { ... }` 整段拷贝构造器 \|\| server-spi-private 模块中的 org.keycloak.protocol.oidc.grants.OAuth2GrantType 属于对外 SPI，第三方可扩展 |
| r3 | FP | P2/可维护 | MAINTAINABILITY-002 | `src/sentry/api/paginator.py:845` | 整段复制 BasePaginator.get_result（约 80 行），只有负 offset 一处不同 — src/sentry/api/paginator.py:845-911 与 136-215 逐段对应（cursor 初始化、extra、results.reverse、build_cursor、post_query_filter 均一致） \|\| src/sentry/api/paginator.py:151-152 基类里的 TODO 注释未被复制到新类 |
| r3 | FP | P3/可靠性 | RELIABILITY-005 | `packages/features/ee/workflows/api/scheduleEmailReminders.ts:46` | 取消失败清理的查询没有限定 method=EMAIL，会误取非邮件提醒 — packages/features/ee/workflows/api/scheduleEmailReminders.ts:44-51 — findMany 的 where 只有 cancelled:true 与 scheduledDate.lte，无 method 条件 \|\| packages/features/ee/workflows/api/scheduleEmailReminders.ts:57-64 — 统一按 SendGrid /v3/user/scheduled_sends 与 batch_id 取消 \|\| packages/features/ee/workflows/api/scheduleEmailReminders.ts:66-70 — 随后 prisma.workflowReminder.delete 掉任意 method 的记录 |
| r3,r3 | FP | P3/可测试性 | TEST-COVERAGE-ADD-MEMBERS-001 | `spec/controllers/admin/groups_controller_spec.rb:98` | add_members 未覆盖“用户名不存在时静默跳过”的行为 — spec/controllers/admin/groups_controller_spec.rb:98-108 — .add_members 只有成功路径一条用例 \|\| app/controllers/admin/groups_controller.rb:71-75 — usernames.split(",").each { \|username\| if user = User.find_by_username(username) then group.add(user) } \|\| diff 中删除的旧用例 it "succeeds silently when adding non-existent users" |
| r3 | FP | P3/可靠性 | LOGIC-005 | `lib/validators/email_validator.rb:8` | 同时配置白名单和黑名单时，黑名单会被 elsif 静默跳过 — lib/validators/email_validator.rb:4-8 — if whitelist.present? ... elsif blacklist.present? \|\| config/locales/server.en.yml:528-529 — 两个设置各有独立描述，未说明互斥 |
| r3 | FP | P2/可靠性 | CORRECTNESS-005 | `src/sentry/api/endpoints/organization_events_stats.py:223` | 只改写 y 轴列，equations 与 orderby 仍按原始 count 计算 — src/sentry/api/endpoints/organization_events_stats.py:221-223 — 只有 query_columns 被 transform 成 final_columns \|\| src/sentry/api/endpoints/organization_events_stats.py:240 与 245 — equations=self.get_equation_list(organization, request) 原样传入 \|\| src/sentry/api/endpoints/organization_events_stats.py:232 与 248 — orderby=self.get_orderby(request) 原样传入 |
| r3 | FP | P3/可测试性 | TEST-001 | `pkg/services/annotations/annotationsimpl/cleanup_test.go:120` | 子测试的清理语句在造数据之后才注册，造数失败会污染后续用例 — pkg/services/annotations/annotationsimpl/cleanup_test.go:116-127 — createTestAnnotations 与 assertAnnotationCount/assertAnnotationTagCount 之后才注册 t.Cleanup \|\| pkg/services/annotations/annotationsimpl/cleanup_test.go:23 与 114-115 — 所有子测试共用同一个 fakeSQL；117 行断言全表数量等于本用例的 createAnnotationsNum |
| r3 | FP | P2/可测试性 | TEST-ASSERT-001 | `pkg/apiserver/rest/dualwriter_mode3_test.go:72` | mode 3 新测试只断言 storage 结果，从不验证 legacy 侧是否被写入 — pkg/apiserver/rest/dualwriter_mode3_test.go:65-75 — 只对 obj/err 断言，未调用 m.AssertExpectations 或校验 legacy 调用 \|\| pkg/apiserver/rest/dualwriter_mode3_test.go:30-35 — 设置了 legacy mock 期望，但成功/失败分支都没有校验它是否被触发 \|\| diff 中被删除的旧测试：assert.Equal(t, 1, lsSpy.Counts("LegacyStorage.Create")) 等计数断言 |
| r3 | FP | P2/可靠性 | ERROR-SWALLOW-001 | `pkg/apiserver/rest/dualwriter_mode3.go:55` | legacy 写入错误被完全丢弃，失败时没有任何日志 — pkg/apiserver/rest/dualwriter_mode3.go:55-56 — errObjectSt 只用于记录指标，没有 log.Error \|\| pkg/apiserver/rest/dualwriter_mode3.go:44 — storage 失败有 log.Error，legacy 失败则完全没有 \|\| diff 中删除的旧代码：log.WithValues("object", created).Error(err, "unable to create object in legacy storage") |
| r3 | FP | P3/可测试性 | TEST-COVERAGE-MISSING-NEGATIVE-CASE | `testsuite/integration-arquillian/tests/base/src/test/java/org/keycloak/testsuite/federation/storage/BackwardsCompatibilityUserStorageTest.java:241` | 新增用例只验证一次成功登录，未覆盖错误码与恢复码复用 — BackwardsCompatibilityUserStorageTest.java:241-268 — 用例只做一次 startLogin + enterRecoveryCodes(…, 0, recoveryKeys) + clickSignInButton + appPage.assertCurrent() \|\| BackwardsCompatibilityUserStorageTest.java:225-230 — 同一测试类对 OTP 有错误码断言，恢复码用例没有对应断言 |

### CRB · new_diff（26 条去重 finding）

| 轮次 | 判定 | 严重级/类别 | rule | file:line | evidence |
|---|---|---|---|---|---|
| r1 | TP | P1/可靠性 | CORRECTNESS-004 | `src/sentry/api/endpoints/organization_auditlogs.py:71` | 新特性开关在未请求优化分页时也无条件求值，可能使整个接口失败 — src/sentry/api/endpoints/organization_auditlogs.py:70-71 — use_optimized 与 enable_advanced 两行，后者无条件求值 \|\| 全仓库搜索 has_global_access 仅命中 organization_auditlogs.py:71 这一行，无任何定义或其他引用 \|\| src/sentry/api/endpoints/organization_auditlogs.py:45 — organization_context 为 RpcUserOrganizationContext，快照中查不到 member 及该属性的定义 |
| r1 | FP | P3/可测试性 | TESTABILITY-001 | `static/app/views/explore/hooks/useGetTraceItemAttributeKeys.tsx:55` | 新增的 useGetTraceItemAttributeKeys 没有任何单测覆盖 — static/app/views/explore/hooks/useGetTraceItemAttributeKeys.tsx:55 — 新增 hook，仓库中不存在 useGetTraceItemAttributeKeys.spec.tsx \|\| static/app/views/explore/hooks/useGetTraceItemAttributeKeys.tsx:97-102 — 非法字符白名单正则过滤逻辑从旧 hook 搬来 \|\| static/app/views/explore/hooks/useGetTraceItemAttributeValues.spec.tsx:1 — 同类 hook 有对应 spec 文件 |
| r1 | FP | P2/可测试性 | TEST-COVERAGE-001 | `packages/lib/server/service/__tests__/insightsBooking.integration-test.ts:332` | org/team 授权条件的断言只比字符串，生成的 SQL 从未真正在数据库执行过 — packages/lib/server/service/__tests__/insightsBooking.integration-test.ts:332-343 org 作用域只做 Prisma.sql 文本相等断言，未执行查询 \|\| packages/lib/server/service/__tests__/insightsBooking.integration-test.ts:295-299 team 作用域同样只有文本断言 \|\| packages/lib/server/service/__tests__/insightsBooking.integration-test.ts:480-491 唯一执行 $queryRaw 的用例使用 scope: "user"，org/team 的 ANY 数组参数路径未被数据库验证 \|\| diff 中删除了原 describe("findMany") 用例（原先会真实执行 findMany 校验返回结果） |
| r1 | FP | P2/可测试性 | TESTABILITY-001 | `spec/serializers/user_serializer_spec.rb:76` | 新增的 website_name 缺少分支与守卫用例，144-146 行的同层域名分支完全没有被测试到 — spec/serializers/user_serializer_spec.rb:78-89 — 三次 stub 的场景均不进入 144-146 行的同层域名分支 \|\| app/serializers/user_serializer.rb:144-146 — elsif 分支（如 www.example.com vs forum.example.com）无对应用例 \|\| spec/serializers/user_serializer_spec.rb:11 — untrusted_attributes 清单未包含 :website_name |
| r1 | FP | P2/可靠性 | 删除原有关键运行时配置项时，应确认其行为变化已被替代方案覆盖，或同步迁移到其他配置文件/初始化器 | `config/environments/production.rb:24` | 生产环境移除了 I18n 语言回退配置，缺失翻译将不再回退到默认语言 — hunk 新侧 24-29 行删除了注释与 `config.i18n.fallbacks = true` 整段配置 \|\| 删除后该环境块内不再有任何 i18n fallbacks 设置，Rails 默认 fallbacks 为关闭状态 |
| r1 | FP | P3/可测试性 | TESTABILITY-005 | `tests/sentry/integrations/services/test_assignment_source.py:7` | 新测试类只覆盖 from_dict/to_dict，from_integration 无直接测试 — tests/sentry/integrations/services/test_assignment_source.py:7-38 — 仅 test_from_dict_empty_array / test_from_dict_inalid_data / test_from_dict_valid_data / test_to_dict 四个用例 \|\| src/sentry/integrations/services/assignment_source.py:21-25 — from_integration 用 integration.name 与 integration.id 构造 \|\| src/sentry/integrations/utils/sync.py:98、115 — 入站同步用 AssignmentSource.from_integration(integration) 作为来源 |
| r1 | FP | P2/性能 | PERF-002 | `pkg/services/authz/rbac/service.go:137` | 缓存命中但判定为拒绝时，每个不同资源名都会回退查一次数据库 — pkg/services/authz/rbac/service.go:137 — 缓存命中但 allowed 为 false 时执行该行后继续走到 service.go:139 的 getIdentityPermissions \|\| pkg/services/authz/rbac/service.go:116 — 拒绝缓存键包含 checkReq.Name 与 checkReq.ParentFolder，每个资源名一个键 \|\| pkg/services/authz/rbac/service.go:400 — getIdentityPermissions → getUserPermissions 每次都调用 s.permissionStore.GetUserPermissions |
| r1 | FP | P2/可测试性 | TESTABILITY-001 | `pkg/services/anonymous/anonimpl/anonstore/database_test.go:69` | 上限测试只覆盖“新设备被拒”，缺少“已有设备达上限仍可更新”和被拒设备未落库的断言 — database_test.go:62-69 只有一次成功创建 + 一次 ErrorIs 断言，没有 CountDevices / ListDevices 校验 \|\| anonstore/database.go:105 `func (AnonDBStore) CreateOrUpdateDevice(ctx, *Device) error` 同时承担插入与更新 \|\| impl.go:93 每次打标都会走 CreateOrUpdateDevice，已有设备靠它刷新 UpdatedAt |
| r1 | FP | P3/可测试性 | TEST-002 | `pkg/services/annotations/annotationsimpl/cleanup_test.go:98` | 新增大批量用例每次非 short 运行都要写 12 万行再删 4 万行 — pkg/services/annotations/annotationsimpl/cleanup_test.go:99-101 — createAnnotationsNum: 40003，annotationCleanupJobBatchSize: 32767 \|\| pkg/services/annotations/annotationsimpl/cleanup_test.go:116-118 — 每个子测试都会先插入并断言 40003 条注解、80006 条标签 \|\| pkg/services/annotations/annotationsimpl/xorm_store.go:608 — 内联 ID 分支只在 SQLite 且批量 > 999 时触发 |
| r2 | FP | P2/可维护 | MAINTAINABILITY-002 | `src/sentry/api/endpoints/organization_auditlogs.py:71` | 用未校验的查询参数加用户身份切换分页器，同一端点出现两套游标语义 — src/sentry/api/endpoints/organization_auditlogs.py:70-73 — use_optimized 取自 request.GET，enable_advanced 取自 is_superuser / organization_context.member.has_global_access，二者决定 paginator_cls \|\| src/sentry/api/endpoints/organization_auditlogs.py:22-31 — AuditLogQueryParamSerializer 未定义 optimized_pagination，参数不经过校验 \|\| src/sentry/api/paginator.py:238-241 与 842-843 — 两种分页器对 cursor.value 的解释不同 |
| r2 | FP | P2/可维护 | MAINTAINABILITY-003 | `src/sentry/migrations/0917_convert_org_saved_searches_to_views.py:16` | 0917 迁移改成空操作，注释指向的 0921 迁移不在本次 MR 中 — src/sentry/migrations/0917_convert_org_saved_searches_to_views.py:14-16 注释后直接 return，原 update_or_create 逻辑被删除 \|\| src/sentry/migrations/0921_convert_org_saved_searches_to_views_rerevised.py 在本 MR 变更文件与仓库快照中均不存在 \|\| tests/sentry/migrations/test_0917_convert_org_saved_searches_to_views.py 在本 MR 中被完整删除（+0/-34） |
| r2 | FP | P2/可移植 | PORTABILITY-001 | `static/app/views/explore/toolbar/toolbarVisualize.tsx:50` | 删除图表时调用 toSpliced，老浏览器会直接抛错 — static/app/views/explore/toolbar/toolbarVisualize.tsx:50 — visualizes.toSpliced(group, 1) \|\| 仓库中 toSpliced 仅出现在本次新增的 toolbarVisualize.tsx:50 与 toolbarVisualize.tsx:147 两处，static/ 下未见 toSorted / toReversed / findLast 等其他 ES2023 数组方法的既有用法或 polyfill |
| r2 | FP | P2/可测试性 | TEST-COVERAGE-001 | `packages/lib/server/service/__tests__/insightsBooking.integration-test.ts:437` | 删除了两个 Caching 测试用例，缓存逻辑不再有测试覆盖 — packages/lib/server/service/__tests__/insightsBooking.integration-test.ts:437 — 现在这里是 describe("getBaseConditions")，原 Caching 块被删除 \|\| packages/lib/server/service/insightsBooking.ts:84-95 — 缓存分支 cachedAuthConditions / cachedFilterConditions 仍保留 \|\| diff 中被删除的两个用例：should cache authorization conditions / should cache filter conditions |
| r2 | FP | P2/可靠性 | CORRECTNESS-003 | `app/controllers/admin/groups_controller.rb:71` | add_members 静默忽略无效用户名，接口仍返回成功 — app/controllers/admin/groups_controller.rb:71-75 — usernames.split(",").each { \|username\| if user = User.find_by_username(username) ... group.add(user) } \|\| app/controllers/admin/groups_controller.rb:77-78 — 循环结束后无条件 if group.save → render json: success_json \|\| config/locales/client.en.yml 中 admin.groups.add_members / selector_placeholder 表明该入口供管理员手工输入用户名 |
| r2 | FP | P3/可测试性 | TESTABILITY-001 | `spec/controllers/admin/embedding_controller_spec.rb:4` | 新增的 EmbeddingController 测试只断言继承关系，没有覆盖 show/update 的返回内容 — spec/controllers/admin/embedding_controller_spec.rb:4-6 — 仅断言子类关系 \|\| app/controllers/admin/embedding_controller.rb:5-11 — show/update 均依赖 EmbeddingSerializer，无对应测试 |
| r2 | FP | P2/可靠性 | 环境配置文件中的全局默认行为（如 I18n fallback）被移除时，需确认是否在其它配置层或环境中提供了等价设置，否则属于行为回归。 | `config/environments/profile.rb:27` | 移除了 I18n 回退配置，缺失翻译时可能直接显示 key 而非默认语言 — Hunk 删除行：`config.i18n.fallbacks = true`（原第 30-32 行区间） \|\| Hunk 新侧 27-32 行仅保留 `config.action_dispatch.x_sendfile_header` 与 `config.action_mailer.smtp_settings`，未见等价的 i18n fallback 配置 |
| r2 | FP | P2/可维护 | COMPAT-002 | `server-spi-private/src/main/java/org/keycloak/protocol/oidc/grants/OAuth2GrantType.java:102` | 删除了 public Context(Context) 拷贝构造器，破坏自定义 grant 实现的兼容性 — server-spi-private/src/main/java/org/keycloak/protocol/oidc/grants/OAuth2GrantType.java:102 — diff 在同一处删除了 `public Context(Context context) { ... }` 整段拷贝构造器 \|\| server-spi-private 模块中的 org.keycloak.protocol.oidc.grants.OAuth2GrantType 属于对外 SPI，第三方可扩展 |
| r3 | FP | P2/可维护 | MAINTAINABILITY-002 | `src/sentry/api/paginator.py:845` | 整段复制 BasePaginator.get_result（约 80 行），只有负 offset 一处不同 — src/sentry/api/paginator.py:845-911 与 136-215 逐段对应（cursor 初始化、extra、results.reverse、build_cursor、post_query_filter 均一致） \|\| src/sentry/api/paginator.py:151-152 基类里的 TODO 注释未被复制到新类 |
| r3 | FP | P3/可靠性 | RELIABILITY-005 | `packages/features/ee/workflows/api/scheduleEmailReminders.ts:46` | 取消失败清理的查询没有限定 method=EMAIL，会误取非邮件提醒 — packages/features/ee/workflows/api/scheduleEmailReminders.ts:44-51 — findMany 的 where 只有 cancelled:true 与 scheduledDate.lte，无 method 条件 \|\| packages/features/ee/workflows/api/scheduleEmailReminders.ts:57-64 — 统一按 SendGrid /v3/user/scheduled_sends 与 batch_id 取消 \|\| packages/features/ee/workflows/api/scheduleEmailReminders.ts:66-70 — 随后 prisma.workflowReminder.delete 掉任意 method 的记录 |
| r3,r3 | FP | P3/可测试性 | TEST-COVERAGE-ADD-MEMBERS-001 | `spec/controllers/admin/groups_controller_spec.rb:98` | add_members 未覆盖“用户名不存在时静默跳过”的行为 — spec/controllers/admin/groups_controller_spec.rb:98-108 — .add_members 只有成功路径一条用例 \|\| app/controllers/admin/groups_controller.rb:71-75 — usernames.split(",").each { \|username\| if user = User.find_by_username(username) then group.add(user) } \|\| diff 中删除的旧用例 it "succeeds silently when adding non-existent users" |
| r3 | FP | P3/可靠性 | LOGIC-005 | `lib/validators/email_validator.rb:8` | 同时配置白名单和黑名单时，黑名单会被 elsif 静默跳过 — lib/validators/email_validator.rb:4-8 — if whitelist.present? ... elsif blacklist.present? \|\| config/locales/server.en.yml:528-529 — 两个设置各有独立描述，未说明互斥 |
| r3 | FP | P2/可靠性 | CORRECTNESS-005 | `src/sentry/api/endpoints/organization_events_stats.py:223` | 只改写 y 轴列，equations 与 orderby 仍按原始 count 计算 — src/sentry/api/endpoints/organization_events_stats.py:221-223 — 只有 query_columns 被 transform 成 final_columns \|\| src/sentry/api/endpoints/organization_events_stats.py:240 与 245 — equations=self.get_equation_list(organization, request) 原样传入 \|\| src/sentry/api/endpoints/organization_events_stats.py:232 与 248 — orderby=self.get_orderby(request) 原样传入 |
| r3 | FP | P3/可测试性 | TEST-001 | `pkg/services/annotations/annotationsimpl/cleanup_test.go:120` | 子测试的清理语句在造数据之后才注册，造数失败会污染后续用例 — pkg/services/annotations/annotationsimpl/cleanup_test.go:116-127 — createTestAnnotations 与 assertAnnotationCount/assertAnnotationTagCount 之后才注册 t.Cleanup \|\| pkg/services/annotations/annotationsimpl/cleanup_test.go:23 与 114-115 — 所有子测试共用同一个 fakeSQL；117 行断言全表数量等于本用例的 createAnnotationsNum |
| r3 | FP | P2/可测试性 | TEST-ASSERT-001 | `pkg/apiserver/rest/dualwriter_mode3_test.go:72` | mode 3 新测试只断言 storage 结果，从不验证 legacy 侧是否被写入 — pkg/apiserver/rest/dualwriter_mode3_test.go:65-75 — 只对 obj/err 断言，未调用 m.AssertExpectations 或校验 legacy 调用 \|\| pkg/apiserver/rest/dualwriter_mode3_test.go:30-35 — 设置了 legacy mock 期望，但成功/失败分支都没有校验它是否被触发 \|\| diff 中被删除的旧测试：assert.Equal(t, 1, lsSpy.Counts("LegacyStorage.Create")) 等计数断言 |
| r3 | FP | P2/可靠性 | ERROR-SWALLOW-001 | `pkg/apiserver/rest/dualwriter_mode3.go:55` | legacy 写入错误被完全丢弃，失败时没有任何日志 — pkg/apiserver/rest/dualwriter_mode3.go:55-56 — errObjectSt 只用于记录指标，没有 log.Error \|\| pkg/apiserver/rest/dualwriter_mode3.go:44 — storage 失败有 log.Error，legacy 失败则完全没有 \|\| diff 中删除的旧代码：log.WithValues("object", created).Error(err, "unable to create object in legacy storage") |
| r3 | FP | P3/可测试性 | TEST-COVERAGE-MISSING-NEGATIVE-CASE | `testsuite/integration-arquillian/tests/base/src/test/java/org/keycloak/testsuite/federation/storage/BackwardsCompatibilityUserStorageTest.java:241` | 新增用例只验证一次成功登录，未覆盖错误码与恢复码复用 — BackwardsCompatibilityUserStorageTest.java:241-268 — 用例只做一次 startLogin + enterRecoveryCodes(…, 0, recoveryKeys) + clickSignInButton + appPage.assertCurrent() \|\| BackwardsCompatibilityUserStorageTest.java:225-230 — 同一测试类对 OTP 有错误码断言，恢复码用例没有对应断言 |


## 结论与口径提醒

- **AACR**：unverified 493（164.3/轮）→ new_full 24（8.0/轮）/ new_diff 35（11.7/轮）；旧 unverified 中 469/493（95.1%）恢复 grounded（full）、455/493（92.3%）在 diff-only 下也 grounded；旧 grounded 1095 条中变为 unverified 的为 full 0 / diff 0。
- **CRB**：unverified 338（112.7/轮）→ new_full 27（9.0/轮）/ new_diff 27（9.0/轮）；旧 unverified 中 311/338（92.0%）恢复 grounded（full）、311/338（92.0%）在 diff-only 下也 grounded；旧 grounded 791 条中变为 unverified 的为 full 0 / diff 0。
- 新恢复 grounded 的 cohort 精确率：AACR 27.5%、CRB 19.0%（低于旧 grounded 的 42.3% / 31.9%）。修复后 AACR grounded P 37.9% vs unverified P 37.5%（n=24），CRB grounded P 28.2% vs unverified P 3.7%（n=27）。
- **用途结论**：旧 unverified 的强 FP 信号主要来自格式假阴性；修复后 unverified 极少（AACR diff-only 约 11.7/轮、CRB 9.0/轮），且 AACR 新旧 status 的精确率差基本消失、CRB 剩余 unverified 样本量太小且 P 极低。此前基于旧 unverified 的 `drop unverified` / `unverified 降一级` 收益不能直接沿用；severity 校准表已显示收益大幅缩水。
- **口径**：`new_full` 是文件可读时的上限；`new_diff` 才接近当前生产 `buildEvidenceFileReader`（跨文件且不在 diff 内的引用会变成 `unverifiable` fail-open）。本复算只验证接地代码规则，不包含 #1 提示词格式变更的生成侧影响；历史 evidence 仍是旧提示词产物。
- 默认 `evidence.mode=warn` 仍不改变输出；若后续考虑 `drop` 或 severity 降级，请以 `new_diff` 口径与剩余 unverified 样本为准。
- 产物：`research/20261231-evidence-grounding-recompute.{py,mjs,md,json}`。
