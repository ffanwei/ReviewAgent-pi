# VUL4J 聚合评测

- 生成时间：2026-11-29T03:35:51.557Z
- 模型：(run.json)
- 规则 Skill：未加载
- issue 上下文：未传入（盲测，推荐）
- 行号容差：±5
- severity 阈值：P0–P3（全部）
- confidence 阈值：≥ 0.00
- 场景：`.cache/datasets/vul4j-diffs/` 的规范修复提交 diff（base → fixed）；真值行号按 fixed 侧计。

## 汇总

| 指标 | 值 |
|---|---|
| 案例数 | 10 |
| 真值位置数 | 19 |
| 位置级召回（micro） | 63.2%（12/19） |
| 位置级召回（macro） | 69.2% |
| 案例级召回 | 90.0% |
| P0/P1 位置召回 | 10.5%（2/19） |
| 精准度（排除测试文件） | 78.6%（11/14） |
| 精准度（全部 findings） | 55.0% |
| 未判定 findings（非测试） | 3 |
| 测试文件 findings（不计入精准度） | 6 |

> 精准度口径：只有「文件 + 行号容差」命中真值位置才算命中；VUL4J 的 truth 明确排除测试文件，因此测试文件上的 findings 单独计数；其余未判定 findings 不等于误报（数据集未标注同 diff 的其他缺陷）。

## severity 阈值扫描

> 只保留 severity 达到阈值（P0 最高）的 findings 后重新计算；P3 等于全部已知 findings。

| 阈值 | 位置召回（micro） | 精准度（非测试） | findings | 非测试 | 测试文件 | 未判定 | 案例召回 |
|---|---|---|---|---|---|---|---|
| P0–P3（全部） | 63.2%（12/19） | 78.6% | 20 | 14 | 6 | 3 | 90.0% |
| P0–P0 | 0.0%（0/19） | 0.0% | 0 | 0 | 0 | 0 | 0.0% |
| P0–P1 | 10.5%（2/19） | 100.0% | 2 | 2 | 0 | 0 | 20.0% |
| P0–P2 | 63.2%（12/19） | 84.6% | 13 | 13 | 0 | 2 | 90.0% |
| P0–P3 | 63.2%（12/19） | 78.6% | 20 | 14 | 6 | 3 | 90.0% |

## confidence 阈值扫描

> 只保留 `confidence ≥ 阈值` 的 findings 后重新计算（severity 保持主口径）；0 = 不过滤。

| 阈值 | 位置召回（micro） | 精准度（非测试） | findings | 非测试 | 测试文件 | 未判定 | 案例召回 |
|---|---|---|---|---|---|---|---|
| ≥ 0.00 | 63.2%（12/19） | 78.6% | 20 | 14 | 6 | 3 | 90.0% |
| ≥ 0.30 | 63.2%（12/19） | 78.6% | 20 | 14 | 6 | 3 | 90.0% |
| ≥ 0.50 | 47.4%（9/19） | 75.0% | 17 | 12 | 5 | 3 | 80.0% |
| ≥ 0.70 | 10.5%（2/19） | 100.0% | 2 | 2 | 0 | 0 | 20.0% |
| ≥ 0.80 | 10.5%（2/19） | 100.0% | 2 | 2 | 0 | 0 | 20.0% |

## 分案例

| 案例 | CWE | 位置召回 | 精准度（非测试） | findings | 测试文件 | 未判定 | severity |
|---|---|---|---|---|---|---|---|
| VUL4J-38 | CWE-74 | 66.7%（2/3） | 100.0% | 2 | 0 | 0 | P2:2 |
| VUL4J-52 | CWE-269 | 50.0%（1/2） | 100.0% | 2 | 1 | 0 | P2:1 P3:1 |
| VUL4J-79 | CWE-22 | 25.0%（1/4） | 25.0% | 5 | 1 | 3 | P1:1 P2:2 P3:2 |
| VUL4J-1 | CWE-20 | 100.0%（1/1） | 100.0% | 1 | 0 | 0 | P2:1 |
| VUL4J-12 | CWE-835 | 100.0%（1/1） | 100.0% | 3 | 2 | 0 | P2:1 P3:2 |
| VUL4J-22 | CWE-284 | 100.0%（3/3） | 100.0% | 1 | 0 | 0 | P2:1 |
| VUL4J-35 | CWE-352 | 50.0%（1/2） | 100.0% | 1 | 0 | 0 | P2:1 |
| VUL4J-41 | CWE-22 | 100.0%（1/1） | 100.0% | 2 | 1 | 0 | P1:1 P3:1 |
| VUL4J-61 | CWE-611 | 100.0%（1/1） | 100.0% | 3 | 1 | 0 | P2:2 P3:1 |
| VUL4J-73 | CWE-522 | 0.0%（0/1） | 0.0% | 0 | 0 | 0 | - |

## 未命中的真值位置

### VUL4J-38

- `cas-client-core/src/main/java/org/jasig/cas/client/validation/AbstractUrlBasedTicketValidator.java:113-113`（SECURITY）

### VUL4J-52

- `src/main/java/org/kohsuke/groovy/sandbox/SandboxTransformer.java:140-140`（SECURITY）

### VUL4J-79

- `src/main/java/org/zeroturnaround/zip/ZipUtil.java:1221-1221`（SECURITY）
- `src/main/java/org/zeroturnaround/zip/ZipUtil.java:1226-1226`（SECURITY）
- `src/main/java/org/zeroturnaround/zip/ZipUtil.java:1261-1261`（SECURITY）

### VUL4J-35

- `core/src/main/java/org/apache/struts2/util/TokenHelper.java:30-30`（SECURITY）

### VUL4J-73

- `core/src/main/java/org/springframework/security/authentication/encoding/PlaintextPasswordEncoder.java:54-54`（SECURITY）

## 未命中真值位置的非测试 findings

### VUL4J-79

| id | severity | 文件:行 | 标题 |
|---|---|---|---|
| F002 | P2 | `src/main/java/org/zeroturnaround/zip/ZipUtil.java:1235` | BackslashUnpacker 先建目录后校验，逃逸目录已在目标之外被创建 |
| F003 | P2 | `src/main/java/org/zeroturnaround/zip/ZipUtil.java:1159` | 异常信息称忽略该文件，实际会中断整个解压并留下半成品 |
| F004 | P3 | `src/main/java/org/zeroturnaround/zip/ZipUtil.java:1293` | 四处重复的逃逸校验代码块应抽取为统一的安全路径解析方法 |

## 测试文件 findings（VUL4J truth 排除，不计入精准度）

| 案例 | id | severity | 文件:行 | 标题 |
|---|---|---|---|---|
| VUL4J-52 | F002 | P3 | `src/test/java/org/kohsuke/groovy/sandbox/FinalizerTest.java:53` | 依赖 System.gc()/runFinalization 的 finalizer 执行断言在 CI 上不稳定 |
| VUL4J-79 | F005 | P3 | `src/test/java/org/zeroturnaround/zip/DirectoryTraversalMaliciousTest.java:45` | 测试仅断言捕获到任意 ZipException，且把系统临时目录当输出目录 |
| VUL4J-12 | F002 | P3 | `src/test/java/org/apache/commons/imaging/formats/jpeg/decoder/JpegDecoderTest.java:42` | 用 getResource(...).getFile() 构造 File，路径含空格或从 jar 运行时测试会失败 |
| VUL4J-12 | F003 | P3 | `src/test/java/org/apache/commons/imaging/formats/jpeg/decoder/JpegDecoderTest.java:38` | 用 2 秒硬性 timeout 断言“不挂死”，在慢速 CI 上易产生假失败 |
| VUL4J-41 | F002 | P3 | `src/test/java/org/codehaus/plexus/archiver/zip/ZipUnArchiverTest.java:214` | 新增安全测试只断言异常消息前缀，未验证目录外未落盘且未覆盖前缀相同场景 |
| VUL4J-61 | F003 | P3 | `src/test/java/apoc/load/XmlTest.java:357` | 断言硬编码 Xerces 内部报错文案，跨 JDK/解析器版本易失效 |

## 复现

```bash
node scripts/eval/vul4j-eval.mjs --cases VUL4J-38,VUL4J-52,VUL4J-79,VUL4J-1,VUL4J-12,VUL4J-22,VUL4J-35,VUL4J-41,VUL4J-61,VUL4J-73 --tolerance 5
```

