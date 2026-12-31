# 真实小样本提示词证据格式验证（2026-12-31）

样本：8 个 AACR PR（8 种仓库/语言），使用更新后提示词与 `evidence.mode=warn`，不重跑旧数据。旧对照为同一 8 PR 的 r1 旧提示词结果。

| 指标 | new prompt | old prompt |
|---|---:|---:|
| findings 数 | 28 | 25 |
| evidence 条目数 | 87 | 88 |
| 至少一条标准 path:line — code 的 finding | 25 | 12 |
| 全部 evidence 为标准格式的 finding | 25 | 3 |

## new prompt

- entry 格式：{'ref_with_body': 81, 'prose_unstructured': 5, 'ref_body_contains_cjk': 1}
- finding 格式：{'all_entries_ref_body': 25, 'no_ref_body': 3}
- 新 grounder 状态：{'grounded': 28}

## old prompt

- entry 格式：{'ref_body_contains_cjk': 53, 'ref_with_body': 18, 'hunk_or_deleted_prose': 5, 'prose_unstructured': 12}
- finding 格式：{'mixed_ref_and_nonstandard': 9, 'no_ref_body': 13, 'all_entries_ref_body': 3}
- 新 grounder 状态：{'grounded': 23, 'unverified': 1, 'unverifiable': 1}

## PR findings 数（new vs old r1）

| PR | new | old r1 |
|---|---:|---:|
| browser-use__browser-use@72f1585 | 5 | 3 |
| comfyanonymous__ComfyUI@b55c224 | 2 | 3 |
| immich-app__immich@7e2009f | 2 | 3 |
| cline__cline@419534c | 4 | 3 |
| alibaba__spring-ai-alibaba@3555a95 | 5 | 4 |
| keycloak__keycloak@805c204 | 2 | 4 |
| gofr-dev__gofr@2c0c099 | 4 | 3 |
| bitcoin__bitcoin@4ba2e48 | 4 | 2 |

## 非标准 evidence 样例（new）

- `keycloak__keycloak@805c204` 修改字段默认值属于行为变更，需确认排序语义与所有未配置该字段的输入文档一致，避免静默改变输出顺序。 `docs/maven-plugin/src/main/java/org/keycloak/guides/maven/Guide.java:9` status=grounded: ['第 9 行：`private int priority = Integer.MAX_VALUE;` 替代了原来的 `private int priority;`', '旧的默认值为 0，该字段由 `setPriority(int priority)`（第 48 行）在解析配置时写入']
- `gofr-dev__gofr@2c0c099` go.mod 的 toolchain 指令会强制指定比 go 指令更高的工具链版本；若模块并不依赖 1.23 特性，不应无意中提高构建所需工具链 `pkg/gofr/datasource/file/s3/go.mod:3` status=grounded: ['新侧第 3 行改为 `go 1.22.7`，声明最低依赖版本为 1.22.7', '新侧第 4 行新增 `toolchain go1.23.4`，要求使用 1.23.4 工具链执行本模块构建']
- `bitcoin__bitcoin@4ba2e48` 修改持久化的 CBlockIndex::nStatus 时必须同步登记 m_blockman.m_dirty_blockindex，保证内存与磁盘索引一致 `src/validation.cpp:3769` status=grounded: ['src/validation.cpp:3769 `it->second->nStatus = (it->second->nStatus & ~BLOCK_FAILED_VALID) | BLOCK_FAILED_CHILD;` 之后没有 `m_blockman.m_dirty_blockindex.insert(it->second)`', '同一函数中相邻代码（如 3763 `m_blockman.m_dirty_blockindex.insert(to_mark_failed);`）凡修改 nStatus 均登记 dirty']
