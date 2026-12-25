# CRB GT 位置分析（本地数据，启发式）

> 数据：`offline/golden_comments/*.json` 173 条；官方 GT **没有 file/line 字段**，
> 只有 `comment / severity / category`。本分析从本地 PR diff 反推锚点：
> 文件路径 token → diff 文件列表；代码标识符/反引号片段 → added/deleted/context 行；
> 显式 `line N` → 文件内位置；都找不到 → 不在 diff / 无位置。

## 总览

| 分类 | 数量 | 占 173 |
|---|---:|---:|
| 明确锚在测试文件（文件 token 指向测试路径） | 3 | 1.7% |
| 仅代码符号出现在测试文件（测试代码问题） | 8 | 4.6% |
| **测试文件合计（以上两行）** | **11** | **6.4%** |
| 命名文件在 diff 内、无行级证据 | 9 | 5.2% |
| 代码 token 在 diff 的变更/上下文行内 | 125 | 72.3% |
| 代码 token 完全不在 diff（疑似 hunk 外） | 18 | 10.4% |
| 无任何代码 token（泛化建议） | 10 | 5.8% |

## 测试文件 GT（11 条）

明确文件 token：

| category | 文件 | 内容 |
|---|---|---|
| bug | `spec/fabricators/category_fabricator.rb` | 两个 fabricator 内容互换 |
| test_gap | `tests/sentry/.../test_consumer.py` | monkeypatch 后 sleep 不生效 |
| test_gap | 同上 | 同上的另一条表述 |

代码符号只出现在测试文件（人工复核均为测试代码问题）：

| category | 测试文件 | 内容 |
|---|---|---|
| bug | OrganizationCacheTest.java | Cleanup alias 用错 |
| bug | AssertEvents.java | isAccessTokenId 子串/比较反转 |
| concurrency | GroupTest.java | reader 线程未等待，deletedAll 竞争 |
| style | test_assignment_source.py | 测试方法名拼写错误 |
| style | test_assignment_source.py | empty_array 实际测 empty dict |
| style | test_results_consumer.py | 魔法数 50 重复 |
| doc_defect | test_results_consumer.py | 测试 docstring 与实际不符 |
| test_gap | test_detector.py | group_2 期望值写错（6 vs 10） |

含义：`testFiles.skip=true` 下这 11 条 GT **在输入阶段就不可达**（占 6.4%）。

## 疑似超出 diff hunk 的 GT（本地强证据 6 条）

| category | 指向 | 证据 |
|---|---|---|
| concurrency | `BlockedEmail.should_block_email?` | 生产方法不在 diff；只有 spec 改了 |
| bug | `mobile/user.scss:497` | 文件不在该 PR 的 5 个变更文件里 |
| bug | `.d-header .panel` / non-Ember header | 对应 CSS 文件不在 diff |
| bug | `OptimizedCursorPaginator` negative offset | 该类不在 sentry PR 的 6 个变更文件里 |
| bug | `BasePaginator.get_result` start_offset | 同上 |
| bug | `OptimizedCursorPaginator.get_item_key` | 同上 |

另有 12 条“代码 token 不在 diff”的注释更像泛化建议或标识符抽取失败，
不能直接判定为 hunk 外；因此：

- **保守不可达上限**：测试文件 11 + 强证据 hunk 外 6 = **17 条（9.8%）** → 理论 recall 上限约 **90.2%**；
- **激进上限**：测试文件 11 + 全部 18 条 token 不在 diff = **29 条（16.8%）** → 上限约 **83.2%**。

## 局限

- 启发式，不是官方元数据；文件 token 多路径歧义、泛化标识符会造成误判；
- 125 条“token 在 diff 内”只证明提到了 diff 里的代码，不证明锚在变更行；
- 后台还有一条 GitHub review comment 锚点恢复任务，完成后可独立校验这组数字。
