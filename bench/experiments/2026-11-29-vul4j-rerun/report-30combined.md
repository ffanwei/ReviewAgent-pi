# VUL4J 聚合评测

- 生成时间：2026-11-29T04:27:11.658Z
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
| 案例数 | 30 |
| 真值位置数 | 122 |
| 位置级召回（micro） | 42.6%（52/122） |
| 位置级召回（macro） | 59.2% |
| 案例级召回 | 96.7% |
| P0/P1 位置召回 | 26.2%（32/122） |
| 精准度（排除测试文件） | 94.6%（53/56） |
| 精准度（全部 findings） | 85.5% |
| 未判定 findings（非测试） | 3 |
| 测试文件 findings（不计入精准度） | 6 |

> 精准度口径：只有「文件 + 行号容差」命中真值位置才算命中；VUL4J 的 truth 明确排除测试文件，因此测试文件上的 findings 单独计数；其余未判定 findings 不等于误报（数据集未标注同 diff 的其他缺陷）。

## severity 阈值扫描

> 只保留 severity 达到阈值（P0 最高）的 findings 后重新计算；P3 等于全部已知 findings。

| 阈值 | 位置召回（micro） | 精准度（非测试） | findings | 非测试 | 测试文件 | 未判定 | 案例召回 |
|---|---|---|---|---|---|---|---|
| P0–P3（全部） | 42.6%（52/122） | 94.6% | 62 | 56 | 6 | 3 | 96.7% |
| P0–P0 | 10.7%（13/122） | 100.0% | 11 | 11 | 0 | 0 | 36.7% |
| P0–P1 | 26.2%（32/122） | 100.0% | 29 | 29 | 0 | 0 | 70.0% |
| P0–P2 | 41.8%（51/122） | 96.3% | 54 | 54 | 0 | 2 | 96.7% |
| P0–P3 | 42.6%（52/122） | 94.6% | 62 | 56 | 6 | 3 | 96.7% |

## confidence 阈值扫描

> 只保留 `confidence ≥ 阈值` 的 findings 后重新计算（severity 保持主口径）；0 = 不过滤。

| 阈值 | 位置召回（micro） | 精准度（非测试） | findings | 非测试 | 测试文件 | 未判定 | 案例召回 |
|---|---|---|---|---|---|---|---|
| ≥ 0.00 | 42.6%（52/122） | 94.6% | 62 | 56 | 6 | 3 | 96.7% |
| ≥ 0.30 | 42.6%（52/122） | 94.6% | 62 | 56 | 6 | 3 | 96.7% |
| ≥ 0.50 | 40.2%（49/122） | 94.4% | 59 | 54 | 5 | 3 | 93.3% |
| ≥ 0.70 | 23.8%（29/122） | 100.0% | 29 | 29 | 0 | 0 | 66.7% |
| ≥ 0.80 | 14.8%（18/122） | 100.0% | 18 | 18 | 0 | 0 | 53.3% |

## 分案例

| 案例 | CWE | 位置召回 | 精准度（非测试） | findings | 测试文件 | 未判定 | severity |
|---|---|---|---|---|---|---|---|
| VUL4J-1 | CWE-20 | 100.0%（1/1） | 100.0% | 1 | 0 | 0 | P2:1 |
| VUL4J-12 | CWE-835 | 100.0%（1/1） | 100.0% | 3 | 2 | 0 | P2:1 P3:2 |
| VUL4J-15 | CWE-611 | 50.0%（2/4） | 100.0% | 3 | 0 | 0 | P1:1 P2:2 |
| VUL4J-16 | CWE-264 | 20.0%（1/5） | 100.0% | 1 | 0 | 0 | P0:1 |
| VUL4J-21 | CWE-254 | 66.7%（4/6） | 100.0% | 2 | 0 | 0 | P0:1 P2:1 |
| VUL4J-22 | CWE-284 | 100.0%（3/3） | 100.0% | 1 | 0 | 0 | P2:1 |
| VUL4J-25 | CWE-79 | 33.3%（1/3） | 100.0% | 4 | 0 | 0 | P1:3 P2:1 |
| VUL4J-29 | CWE-264 | 28.6%（2/7） | 100.0% | 2 | 0 | 0 | P0:1 P1:1 |
| VUL4J-30 | CWE-20 | 100.0%（1/1） | 100.0% | 1 | 0 | 0 | P2:1 |
| VUL4J-33 | CWE-77 | 66.7%（2/3） | 100.0% | 2 | 0 | 0 | P0:1 P2:1 |
| VUL4J-35 | CWE-352 | 50.0%（1/2） | 100.0% | 1 | 0 | 0 | P2:1 |
| VUL4J-38 | CWE-74 | 66.7%（2/3） | 100.0% | 2 | 0 | 0 | P2:2 |
| VUL4J-39 | CWE-200 | 33.3%（1/3） | 100.0% | 1 | 0 | 0 | P1:1 |
| VUL4J-40 | CWE-287 | 100.0%（1/1） | 100.0% | 2 | 0 | 0 | P1:1 P2:1 |
| VUL4J-41 | CWE-22 | 100.0%（1/1） | 100.0% | 2 | 1 | 0 | P1:1 P3:1 |
| VUL4J-42 | CWE-78 | 16.1%（5/31） | 100.0% | 5 | 0 | 0 | P0:1 P1:3 P2:1 |
| VUL4J-44 | CWE-310 | 100.0%（2/2） | 100.0% | 2 | 0 | 0 | P1:1 P2:1 |
| VUL4J-52 | CWE-269 | 50.0%（1/2） | 100.0% | 2 | 1 | 0 | P2:1 P3:1 |
| VUL4J-53 | CWE-835 | 100.0%（1/1） | 100.0% | 1 | 0 | 0 | P0:1 |
| VUL4J-56 | CWE-918 | 50.0%（2/4） | 100.0% | 3 | 0 | 0 | P0:1 P1:1 P2:1 |
| VUL4J-57 | CWE-532 | 50.0%（1/2） | 100.0% | 1 | 0 | 0 | P0:1 |
| VUL4J-58 | CWE-863 | 44.4%（4/9） | 100.0% | 2 | 0 | 0 | P0:1 P2:1 |
| VUL4J-61 | CWE-611 | 100.0%（1/1） | 100.0% | 3 | 1 | 0 | P2:2 P3:1 |
| VUL4J-67 | CWE-770 | 50.0%（1/2） | 100.0% | 1 | 0 | 0 | P0:1 |
| VUL4J-72 | CWE-345 | 33.3%（1/3） | 100.0% | 2 | 0 | 0 | P1:1 P2:1 |
| VUL4J-73 | CWE-522 | 0.0%（0/1） | 0.0% | 0 | 0 | 0 | - |
| VUL4J-74 | CWE-332 | 33.3%（1/3） | 100.0% | 1 | 0 | 0 | P1:1 |
| VUL4J-75 | CWE-19 | 50.0%（3/6） | 100.0% | 2 | 0 | 0 | P0:1 P1:1 |
| VUL4J-78 | CWE-502 | 57.1%（4/7） | 100.0% | 4 | 0 | 0 | P1:1 P2:2 P3:1 |
| VUL4J-79 | CWE-22 | 25.0%（1/4） | 25.0% | 5 | 1 | 3 | P1:1 P2:2 P3:2 |

## 未命中的真值位置

### VUL4J-15

- `rt/rs/extensions/providers/src/main/java/org/apache/cxf/jaxrs/provider/atom/AbstractAtomProvider.java:33-33`（SECURITY）
- `rt/rs/extensions/providers/src/main/java/org/apache/cxf/jaxrs/provider/atom/AbstractAtomProvider.java:42-42`（SECURITY）

### VUL4J-16

- `rt/rs/security/sso/saml/src/main/java/org/apache/cxf/rs/security/saml/sso/SAMLSSOResponseValidator.java:95-95`（SECURITY）
- `rt/rs/security/sso/saml/src/main/java/org/apache/cxf/rs/security/saml/sso/SAMLSSOResponseValidator.java:117-117`（SECURITY）
- `rt/rs/security/sso/saml/src/main/java/org/apache/cxf/rs/security/saml/sso/SAMLSSOResponseValidator.java:126-126`（SECURITY）
- `rt/rs/security/sso/saml/src/main/java/org/apache/cxf/rs/security/saml/sso/SAMLSSOResponseValidator.java:129-129`（SECURITY）

### VUL4J-21

- `src/main/java/org/apache/xml/security/stax/ext/InputProcessorChain.java:75-75`（SECURITY）
- `src/main/java/org/apache/xml/security/stax/ext/InputProcessorChain.java:83-83`（SECURITY）

### VUL4J-25

- `src/main/java/org/apache/sling/xss/impl/XSSAPIImpl.java:21-23`（SECURITY）
- `src/main/java/org/apache/sling/xss/impl/XSSAPIImpl.java:35-35`（SECURITY）

### VUL4J-29

- `core/src/main/java/org/apache/struts2/interceptor/CookieInterceptor.java:36-36`（SECURITY）
- `core/src/main/java/org/apache/struts2/interceptor/CookieInterceptor.java:256-259`（SECURITY）
- `core/src/main/java/org/apache/struts2/interceptor/CookieInterceptor.java:262-262`（SECURITY）
- `core/src/main/java/org/apache/struts2/interceptor/CookieInterceptor.java:296-296`（SECURITY）
- `core/src/main/java/org/apache/struts2/interceptor/CookieInterceptor.java:312-312`（SECURITY）

### VUL4J-33

- `core/src/main/java/com/opensymphony/xwork2/ognl/OgnlUtil.java:290-290`（SECURITY）

### VUL4J-35

- `core/src/main/java/org/apache/struts2/util/TokenHelper.java:30-30`（SECURITY）

### VUL4J-38

- `cas-client-core/src/main/java/org/jasig/cas/client/validation/AbstractUrlBasedTicketValidator.java:113-113`（SECURITY）

### VUL4J-39

- `server/src/main/java/org/cloudfoundry/identity/uaa/authentication/UaaAuthenticationDetails.java:15-15`（SECURITY）
- `server/src/main/java/org/cloudfoundry/identity/uaa/authentication/UaaAuthenticationDetails.java:20-22`（SECURITY）

### VUL4J-42

- `src/main/java/org/codehaus/plexus/util/cli/Commandline.java:142-142`（SECURITY）
- `src/main/java/org/codehaus/plexus/util/cli/Commandline.java:170-170`（SECURITY）
- `src/main/java/org/codehaus/plexus/util/cli/Commandline.java:177-178`（SECURITY）
- `src/main/java/org/codehaus/plexus/util/cli/Commandline.java:206-206`（SECURITY）
- `src/main/java/org/codehaus/plexus/util/cli/Commandline.java:256-256`（SECURITY）
- `src/main/java/org/codehaus/plexus/util/cli/Commandline.java:407-407`（SECURITY）
- `src/main/java/org/codehaus/plexus/util/cli/Commandline.java:500-500`（SECURITY）
- `src/main/java/org/codehaus/plexus/util/cli/Commandline.java:651-651`（SECURITY）
- `src/main/java/org/codehaus/plexus/util/cli/Commandline.java:672-672`（SECURITY）
- `src/main/java/org/codehaus/plexus/util/cli/Commandline.java:687-687`（SECURITY）
- `src/main/java/org/codehaus/plexus/util/cli/Commandline.java:698-698`（SECURITY）
- `src/main/java/org/codehaus/plexus/util/cli/shell/BourneShell.java:20-20`（SECURITY）
- `src/main/java/org/codehaus/plexus/util/cli/shell/BourneShell.java:32-48`（SECURITY）
- `src/main/java/org/codehaus/plexus/util/cli/shell/BourneShell.java:52-52`（SECURITY）
- `src/main/java/org/codehaus/plexus/util/cli/shell/BourneShell.java:57-57`（SECURITY）
- `src/main/java/org/codehaus/plexus/util/cli/shell/BourneShell.java:59-59`（SECURITY）
- `src/main/java/org/codehaus/plexus/util/cli/shell/BourneShell.java:79-79`（SECURITY）
- `src/main/java/org/codehaus/plexus/util/cli/shell/BourneShell.java:129-129`（SECURITY）
- `src/main/java/org/codehaus/plexus/util/cli/shell/BourneShell.java:135-139`（SECURITY）
- `src/main/java/org/codehaus/plexus/util/cli/shell/BourneShell.java:144-151`（SECURITY）
- `src/main/java/org/codehaus/plexus/util/cli/shell/BourneShell.java:157-157`（SECURITY）
- `src/main/java/org/codehaus/plexus/util/cli/shell/Shell.java:51-51`（SECURITY）
- `src/main/java/org/codehaus/plexus/util/cli/shell/Shell.java:71-71`（SECURITY）
- `src/main/java/org/codehaus/plexus/util/cli/shell/Shell.java:132-132`（SECURITY）
- `src/main/java/org/codehaus/plexus/util/cli/shell/Shell.java:147-149`（SECURITY）
- `src/main/java/org/codehaus/plexus/util/cli/shell/Shell.java:281-281`（SECURITY）

### VUL4J-52

- `src/main/java/org/kohsuke/groovy/sandbox/SandboxTransformer.java:140-140`（SECURITY）

### VUL4J-56

- `src/main/java/hudson/tasks/junit/SuiteResult.java:36-36`（SECURITY）
- `src/main/java/hudson/tasks/junit/SuiteResult.java:180-180`（SECURITY）

### VUL4J-57

- `src/main/java/org/jenkinsci/plugins/workflow/support/steps/build/BuildTriggerStepExecution.java:44-46`（SECURITY）

### VUL4J-58

- `src/main/java/hudson/scm/SubversionRepositoryStatus.java:11-11`（SECURITY）
- `src/main/java/hudson/scm/SubversionRepositoryStatus.java:40-40`（SECURITY）
- `src/main/java/hudson/scm/SubversionRepositoryStatus.java:52-52`（SECURITY）
- `src/main/java/hudson/scm/SubversionRepositoryStatus.java:63-66`（SECURITY）
- `src/main/java/hudson/scm/SubversionStatus.java:27-27`（SECURITY）

### VUL4J-67

- `src/main/java/org/springframework/data/mapping/PropertyPath.java:39-39`（RESOURCE）

### VUL4J-72

- `oauth2/oauth2-jose/src/main/java/org/springframework/security/oauth2/jwt/JwtIssuerValidator.java:40-40`（SECURITY）
- `oauth2/oauth2-jose/src/main/java/org/springframework/security/oauth2/jwt/JwtIssuerValidator.java:51-51`（SECURITY）

### VUL4J-73

- `core/src/main/java/org/springframework/security/authentication/encoding/PlaintextPasswordEncoder.java:54-54`（SECURITY）

### VUL4J-74

- `core/src/main/java/org/springframework/security/core/token/SecureRandomFactoryBean.java:2-2`（SECURITY）
- `core/src/main/java/org/springframework/security/core/token/SecureRandomFactoryBean.java:40-40`（SECURITY）

### VUL4J-75

- `spring-security-oauth2/src/main/java/org/springframework/security/oauth2/provider/endpoint/SpelView.java:26-26`（OTHER）
- `spring-security-oauth2/src/main/java/org/springframework/security/oauth2/provider/endpoint/SpelView.java:38-38`（OTHER）
- `spring-security-oauth2/src/main/java/org/springframework/security/oauth2/provider/endpoint/SpelView.java:43-44`（OTHER）

### VUL4J-78

- `xstream/src/java/com/thoughtworks/xstream/XStream.java:341-341`（SECURITY）
- `xstream/src/java/com/thoughtworks/xstream/XStream.java:699-699`（SECURITY）
- `xstream/src/java/com/thoughtworks/xstream/XStream.java:2513-2513`（SECURITY）

### VUL4J-79

- `src/main/java/org/zeroturnaround/zip/ZipUtil.java:1221-1221`（SECURITY）
- `src/main/java/org/zeroturnaround/zip/ZipUtil.java:1226-1226`（SECURITY）
- `src/main/java/org/zeroturnaround/zip/ZipUtil.java:1261-1261`（SECURITY）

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
| VUL4J-12 | F002 | P3 | `src/test/java/org/apache/commons/imaging/formats/jpeg/decoder/JpegDecoderTest.java:42` | 用 getResource(...).getFile() 构造 File，路径含空格或从 jar 运行时测试会失败 |
| VUL4J-12 | F003 | P3 | `src/test/java/org/apache/commons/imaging/formats/jpeg/decoder/JpegDecoderTest.java:38` | 用 2 秒硬性 timeout 断言“不挂死”，在慢速 CI 上易产生假失败 |
| VUL4J-41 | F002 | P3 | `src/test/java/org/codehaus/plexus/archiver/zip/ZipUnArchiverTest.java:214` | 新增安全测试只断言异常消息前缀，未验证目录外未落盘且未覆盖前缀相同场景 |
| VUL4J-52 | F002 | P3 | `src/test/java/org/kohsuke/groovy/sandbox/FinalizerTest.java:53` | 依赖 System.gc()/runFinalization 的 finalizer 执行断言在 CI 上不稳定 |
| VUL4J-61 | F003 | P3 | `src/test/java/apoc/load/XmlTest.java:357` | 断言硬编码 Xerces 内部报错文案，跨 JDK/解析器版本易失效 |
| VUL4J-79 | F005 | P3 | `src/test/java/org/zeroturnaround/zip/DirectoryTraversalMaliciousTest.java:45` | 测试仅断言捕获到任意 ZipException，且把系统临时目录当输出目录 |

## 复现

```bash
node scripts/eval/vul4j-eval.mjs --cases VUL4J-1,VUL4J-12,VUL4J-15,VUL4J-16,VUL4J-21,VUL4J-22,VUL4J-25,VUL4J-29,VUL4J-30,VUL4J-33,VUL4J-35,VUL4J-38,VUL4J-39,VUL4J-40,VUL4J-41,VUL4J-42,VUL4J-44,VUL4J-52,VUL4J-53,VUL4J-56,VUL4J-57,VUL4J-58,VUL4J-61,VUL4J-67,VUL4J-72,VUL4J-73,VUL4J-74,VUL4J-75,VUL4J-78,VUL4J-79 --tolerance 5
```

