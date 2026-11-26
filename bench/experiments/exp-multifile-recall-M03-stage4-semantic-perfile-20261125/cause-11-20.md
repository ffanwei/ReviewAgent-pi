# Stage 4 · 11–20 漏检归因

> 方法：零模型。把 judge 的 Golden Truth 逐条映射到 coverage 账本的 hunk 状态，并从各 shard 的 session JSON 读取 `review_get_file` 调用范围，区分“没读”“读了但 hunk 没进入候选”“候选但没报出来”。
> 数据：34 条子集；Stage 4 用 round 2，files5 用 round 2，off 用 round 3；11–20 共 17 条 / 175 GT。

## 总表（11–20）

| 运行 | GT | 覆盖 | 漏检 | 未读文件 | 行未覆盖 | 读了但 not-reached | candidate 未报 | candidate hunk GT recall | not-reached hunk GT recall |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| **Stage 4 semantic+perfile** | 175 | 50（28.6%） | 125 | **4（3.2%）** | 0 | **78（62.4%）** | **43（34.4%）** | 46.9%（38/81） | 12.8%（12/94） |
| files5 | 175 | 41（23.4%） | 134 | 8（6.0%） | 1（0.7%） | 83（61.9%） | 42（31.3%） | 46.2%（36/78） | 5.2%（5/97） |
| off | 175 | 39（22.3%） | 136 | 43（31.6%） | 10（7.4%） | 61（44.9%） | 22（16.2%） | 55.4%（31/56） | 6.7%（8/119） |

文件读取率：Stage 4 **89.1%**、files5 88.0%、off 46.3%。Stage 4 的 `get_file` 调用 2,677 次。

## 结论

1. **11–20 不是“文件没读”问题**：Stage 4 只有 4 条漏检 GT（3.2%）落在未读文件；93% 以上的文件都被打开过。
2. **主因是“读了但 hunk 没进入候选”**：78/125（62.4%）漏检 GT 位于 `not-reached` hunk。coverage 账本里这些 hunk 没有被模型明确判断过。
3. **次因是“candidate 了但没报对”**：43/125（34.4%）漏检 GT 已在 candidate hunk，但最终没有命中；candidate hunk 的 GT recall 也只有 46.9%。
4. off 的漏检结构不同：32% 是未读文件，但因为 precision 高，B 仍高于分组形态。分组形态增加了阅读量，却没有把阅读转化为候选判断。
5. **M-04 的逐 hunk 枚举是对症的**：它直接作用于 62.4% 的 not-reached 漏检。若这些 hunk 都进入 candidate，按当前 candidate hunk 的 46.9% recall，理论上限约 +36 GT（+20.6pp recall）；实际会低于此，但足以做一次正式实验。
6. 继续调分组大小/语义分组/去重不会改变这个结构：Stage 4 已把 5 文件组压到 13.7%，问题仍在 hunk 判断。

## Stage 4 11–20 逐实例

| 实例 | 文件 | GT | 覆盖 | 漏 | 未读文件 | 读了但 not-reached | candidate 未报 |
|---|---:|---:|---:|---:|---:|---:|---:|
| openai/codex | 13 | 3 | 0.0% | 3 | 0 | 3 | 0 |
| facebook/react | 11 | 11 | 9.1% | 10 | 2 | 6 | 2 |
| immich 5f47591 | 13 | 20 | 15.0% | 17 | 0 | 14 | 3 |
| bluewave/Checkmate | 16 | 25 | 28.0% | 18 | 1 | 11 | 6 |
| ComfyUI 4dcd698 | 13 | 18 | 27.8% | 13 | 0 | 6 | 7 |
| appwrite | 14 | 17 | 29.4% | 12 | 0 | 7 | 5 |
| mpv ff45a81 | 14 | 11 | 27.3% | 8 | 0 | 4 | 4 |
| langflow | 19 | 9 | 22.2% | 7 | 0 | 2 | 5 |
| keycloak 04ad5d5 | 19 | 13 | 30.8% | 9 | 0 | 5 | 4 |
| FreeCAD | 16 | 13 | 61.5% | 5 | 0 | 5 | 0 |
| unionlabs | 15 | 13 | 38.5% | 8 | 0 | 5 | 3 |
| svelte | 16 | 4 | 25.0% | 3 | 0 | 1 | 2 |
| elastic | 12 | 5 | 20.0% | 4 | 0 | 3 | 1 |
| timescale | 14 | 6 | 16.7% | 5 | 0 | 4 | 1 |
| cline | 18 | 5 | 60.0% | 2 | 1 | 1 | 0 |
| gemini-cli e7ed0a4 | 13 | 1 | 0.0% | 1 | 0 | 1 | 0 |
| browser-use | 11 | 1 | 100.0% | 0 | 0 | 0 | 0 |

## 对 M-04 的直接要求

- 在**同一个组 pass 内**加入逐 hunk 清单：文件、hunk 序号、变更行范围。
- 每个 hunk 必须给出 `candidate` 或 `no-issue`（一行理由）；仍只输出一个 findings JSON，不拆会话、不改 Finding schema。
- 重点覆盖 Stage 4 中 read=true 但 `not-reached` 的 hunk，而不是再次加大读取量。
- 门禁：11–20 B ≥ off；总 B 不低于 Stage 4 30.7；precision 回退 ≤2pp；candidate 率上升但 findings 不爆炸。
- 先 10 条 smoke 验证模型是否真的逐 hunk 回执，再上 34 条 A/B；不要直接跑 91。

## 产物

- `cause-11-20-stage4.{json,md}` / `cause-11-20-files5.{json,md}` / `cause-11-20-off.{json,md}`
- 脚本：`analyze_11_20_cause.mjs`（从 shard session 读取工具调用，兼容 `review_get_file` / `review.get_file`）
