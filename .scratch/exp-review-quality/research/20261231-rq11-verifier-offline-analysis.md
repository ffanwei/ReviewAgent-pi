# RQ-11 验证器离线分析（2026-12-31）

数据：2026-12-30 官方 DeepSeek flash full139 三轮 + RQ-10 target12 三轮/工具验证器 r3；纯离线重放 audits 与已有 judge metrics，不调用模型/judge。GT 位置重叠是 `path + 行号` 代理，不是判官命中。

## 1. 阶段六（主检视）验证器

full139 r1: verdicts 974，pass 885，fail 89（9.1%）；pass GT 精确位置重叠 335/885 (37.9%)，fail GT 精确位置重叠 33/89 (37.1%)；depth={'deep': 937, 'light': 37}；reasonCode={'out_of_hunk': 13, 'wrong_claim': 26, 'not_introduced': 26, 'evidence_insufficient': 2, 'impossible_failure_path': 22}

full139 r2: verdicts 969，pass 871，fail 98（10.1%）；pass GT 精确位置重叠 323/871 (37.1%)，fail GT 精确位置重叠 38/98 (38.8%)；depth={'deep': 925, 'light': 44}；reasonCode={'not_introduced': 28, 'wrong_claim': 35, 'out_of_hunk': 15, 'impossible_failure_path': 16, 'evidence_insufficient': 4}

full139 r3: verdicts 950，pass 867，fail 83（8.7%）；pass GT 精确位置重叠 330/867 (38.1%)，fail GT 精确位置重叠 33/83 (39.8%)；depth={'deep': 908, 'light': 42}；reasonCode={'not_introduced': 15, 'wrong_claim': 46, 'out_of_hunk': 8, 'impossible_failure_path': 13, 'evidence_insufficient': 1}

- 跨轮候选匹配（同 iid+file，标题 bigram Jaccard≥0.5）：匹配 203 对，判定翻转 13 对（6.4%）。
  - elastic__elasticsearch@a3bac5f x-pack/qa/repository-old-versions-compatibility/src/javaRestTest/java/org/elasticsearch/oldrepos/TestSnapshotCases.java:21 r1 pass=False(out_of_hunk) vs r3 pass=True(none) — ES_VERSION_6 常量取值写成 "5"，版本 6 用例实际加载版本 5 快照
  - elastic__elasticsearch@a3bac5f x-pack/qa/repository-old-versions-compatibility/src/javaRestTest/java/org/elasticsearch/oldrepos/TestSnapshotCases.java:24 r1 pass=False(out_of_hunk) vs r3 pass=True(none) — ES_VERSION_6_STANDARD_TOKEN_FILTER 取值写成 "5_custom_analyzer"，
  - FreeCAD__FreeCAD@a050e42 src/Mod/TechDraw/Gui/QGIViewBalloon.h:45 r1 pass=True(low_salience) vs r2 pass=False(wrong_claim) — QGIViewBalloon.h 前向声明把 ArrowType 底层类型写死在命名空间里
  - gofr-dev__gofr@c1a26ad pkg/gofr/http/middleware/logger.go:111 r1 pass=True(low_salience) vs r2 pass=False(impossible_failure_path) — 跳过探针日志时直接透传，顺带丢掉了 X-Correlation-ID 响应头和 panic 兜底恢复
  - juspay__hyperswitch@0231de6 crates/hyperswitch_connectors/src/connectors/checkout/transformers.rs:369 r1 pass=True(none) vs r2 pass=False(not_introduced) — Google Pay 预解密请求把 ECI 写死为 "06"，丢掉了解密数据里真实的 eci_indicator

## 2. 补漏验证器（coverageRepair.verification）

- full139 r1: 补漏候选 223，采纳 40（17.9%）；rv accepted 40 / rejected 183 / failed 0 / unverified 0
- full139 r2: 补漏候选 202，采纳 38（18.8%）；rv accepted 38 / rejected 164 / failed 0 / unverified 0
- full139 r3: 补漏候选 208，采纳 35（16.8%）；rv accepted 35 / rejected 173 / failed 0 / unverified 0

## 3. target12 对照（base 三轮 vs 工具验证器 r3）

target12 base r1: verdicts 137，pass 127，fail 10（7.3%）；pass GT 精确位置重叠 44/127 (34.6%)，fail GT 精确位置重叠 4/10 (40.0%)；depth={'deep': 130, 'light': 7}；reasonCode={'not_introduced': 2, 'impossible_failure_path': 6, 'wrong_claim': 1, 'evidence_insufficient': 1}

  - 补漏候选 119，采纳 14（11.8%），rv rejected 105，rv failed 0
target12 base r2: verdicts 132，pass 115，fail 17（12.9%）；pass GT 精确位置重叠 37/115 (32.2%)，fail GT 精确位置重叠 6/17 (35.3%)；depth={'deep': 127, 'light': 5}；reasonCode={'wrong_claim': 4, 'out_of_hunk': 3, 'not_introduced': 4, 'impossible_failure_path': 4, 'evidence_insufficient': 2}

  - 补漏候选 99，采纳 13（13.1%），rv rejected 86，rv failed 0
target12 base r3: verdicts 119，pass 114，fail 5（4.2%）；pass GT 精确位置重叠 44/114 (38.6%)，fail GT 精确位置重叠 1/5 (20.0%)；depth={'deep': 114, 'light': 5}；reasonCode={'out_of_hunk': 1, 'impossible_failure_path': 3, 'not_introduced': 1}

  - 补漏候选 124，采纳 16（12.9%），rv rejected 107，rv failed 0
- target12 跨轮匹配 27 对，翻转 1 对（3.7%）。

target12 工具验证器 r3: verdicts 119，pass 103，fail 16（13.4%）；pass GT 精确位置重叠 40/103 (38.8%)，fail GT 精确位置重叠 4/16 (25.0%)；depth={'deep': 114, 'light': 5}；reasonCode={'impossible_failure_path': 7, 'not_introduced': 6, 'evidence_insufficient': 2, 'wrong_claim': 1}

  - 补漏候选 121，采纳 13（10.7%），rv toolCalls 611，rv usage input 660424 output 54667 cacheRead 2277632

## 4. 初步发现

1. **阶段六驳回率约 9.3%**（2893 verdicts：2623 pass / 270 fail）；GT 位置重叠：pass 988/2623=37.7%、fail 104/270=38.5%，几乎相同，位置代理显示阶段六驳回缺乏区分度。reasonCode 合计：wrong_claim 107、not_introduced 69、impossible_failure_path 51、out_of_hunk 36、evidence_insufficient 7；跨轮同候选翻转 13/203（6.4%）。
2. **补漏验证器拒绝率远高于阶段六**：full139 三轮候选 633 / 采纳 113（17.9%），rv rejected 520（82.1%），failed 0；target12 base 接受率约 12.6%。补漏验证器只读 hunk、不能查上下文且要求“不需要未给出的上下文就能成立”，解释其高拒绝率。
3. **工具开关实验（target12 r3）没有提高接受率**（13/121=10.7%），toolCalls 611、验证器 usage≈2.99M，成本上升 15.7%；结论是工具不是主要瓶颈。
4. 限制：补漏验证器的逐候选 verdict 理由未持久化到 audit，只能看 aggregate accepted/rejected；本次 GT 重叠是位置代理，非判官标注；若需精确“驳回价值”需对驳回候选补 judge 或补 audit verdicts。
5. 下一步：稳定阶段六验证器（固定/校准 reasonCode 标准、翻转复核、阈值/多轮策略）+ 让补漏验证器与阶段六共享判定口径；再决定驳回候选降权保留/shadow，而不是直接丢。
