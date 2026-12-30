/**
 * 配置文件与兜底规则清单（ADR-0118 修订 2026-12-30）。
 *
 * 从 open-code-review 的配置/模板规则同步并改写成中文、缺陷导向条目；
 * 针对本仓 Phase 5 注入方式优化：去掉 OCR 的工具名前言、风格/格式化/命名偏好
 * 与纯建议性条目，只保留与本次 diff 证据相关的配置语义、正确性、安全与可靠性缺陷。
 */
export const CONFIG_RULE_TEXTS = {
  package_json: `#### 依赖声明
- 本次新增依赖使用 latest 或 * 等浮动版本，导致安装不可复现；仅在版本号位于本次新增行时报告，不改既有行。
- 同一依赖同时出现在 dependencies 与 devDependencies，造成冲突或重复声明。
- scripts 中使用的工具（如 eslint、jest、prettier）未在 devDependencies 声明，干净安装/CI 下脚本失败；只在本次变更引入该脚本或工具依赖时报告。`,

  composer_json: `#### 依赖约束与解析
- 新增通配符约束（*、未约束的 dev-*、可变 VCS 引用）且没有当前 lock 文件，导致应用构建不可复现；库包的兼容版本范围不默认视为缺陷。
- 变更约束意外允许不兼容的主版本、排除仓库支持范围或与其他直接依赖冲突。
- 同一包在 require 与 require-dev 声明不一致，或生产包只能通过开发依赖获得。
- 新使用的包或必需 PHP 扩展未写入 require，导致干净生产安装失败；没有可靠公告证据时不要报已知漏洞。

#### PHP 与平台兼容
- php 约束与变更代码使用的语法/API、框架支持范围或 CI/部署运行时冲突；必需原生扩展未在 ext-* 声明，或把有可用降级路径的可选扩展写成必需。
- config.platform 掩盖生产环境实际会遇到的运行时/扩展差异（需先确认部署平台）；Composer/插件 API 要求与 CI、容器或发布工具所用版本不兼容。

#### 自动加载与包布局
- PSR-4 前缀或路径错误、前缀重叠解析到错误类、类移动后自动加载不可达；生产类只在 autoload-dev，或测试辅助类暴露到生产自动加载改变了打包行为。
- autoload.files 新增在每次 Composer 启动时执行副作用或依赖不安全的初始化顺序；目录移动/改名后 classmap、exclude、files 条目失效。

#### 脚本与插件执行
- 生命周期脚本执行破坏性命令、把不可信环境变量拼进 shell、在 CI 中要求交互输入，或调用未声明的依赖工具；Composer 脚本递归调用 Composer，或让生产安装依赖仅开发包/本地状态。
- 新增 Composer 插件未明确配置 config.allow-plugins，或通配/过宽授权允许安装/更新时执行非预期插件代码；不要仅因脚本/插件会执行代码就报，需有具体不安全命令、信任边界变化或安装失败。

#### 仓库与供应链
- secure-http 被关闭、明文仓库 URL、内嵌凭据，或新增缺少完整性与访问控制的包源；仓库优先级/规范设置使私有/公共包从非预期来源解析。
- package 或 VCS 仓库指向可变、不可验证产物而要求可复现源码；提交的清单暴露令牌、密码或私有仓库凭据（只有清单公开分发且 URL 本身泄露敏感基础设施信息时才报内部 URL）。

#### 稳定性与发布元数据
- minimum-stability 被放宽使无关开发包进入解析（尤其未配 prefer-stable），而窄约束开发依赖已足够。
- 错误的 replace、provide、conflict 声明导致 Composer 省略必需实现或接受不兼容包；type、bin、安装路径、归档 include/exclude 或框架 extra 元数据变更破坏安装或打包。
- 仅仓库确实作为包分发时才报缺失或无效的发布必需元数据；私有应用不套用发布要求。`,

  github_workflows: `#### 安全
- pull_request_target 配合 actions/checkout 检出 PR head 代码，在写权限下执行不可信代码；ref 指向 PR head 且无隔离时必须报。
- secrets 被打印到日志（如 echo 引用 secrets 值），或未仅通过 env 传给需要它的步骤。
- permissions 非最小权限：permissions: write-all 或缺少 permissions（默认宽权限）；每个 job 应只声明自身需要的权限。
- 第三方 action 仅固定到可变 tag 而非完整 commit SHA（tag 可被劫持）；actions/* 固定到 v4 可接受。
- 表达式如 github.event.issue.title 直接进入 run 脚本造成脚本注入，应通过环境变量传入。
- 令牌、密码或 API key 硬编码在工作流文件中，而非使用 secrets。

#### 正确性
- 工作流需要 git 历史（tag、merge-base、changelog）时 actions/checkout 未设 fetch-depth: 0。
- if 条件逻辑错误（如 pull_request 与 pull_request_target 混用）、布尔表达式未正确加引号。
- matrix 组合遗漏必需平台；fail-fast 为真（默认）但所有矩阵任务都必须成功时仍会提前取消。
- 自托管 runner 的多行 run 脚本未显式声明 shell；needs 引用不存在的 job 或形成循环依赖；action 输入名拼写错误被静默忽略。

#### 可靠性与维护
- job 未设置 timeout-minutes，可能无限占用 runner 资源（尤其自托管）。
- 使用已废弃语法（set-output、save-state、actions/checkout@v2/v3 且 v4 可用）；该失败却不影响整体时缺少 continue-on-error，或用 || true 吞掉真实错误。
- 容器镜像使用 latest 等可变标签导致运行不可复现（需有明确影响证据）。`,

  github_config: `#### Issue 模板
- 缺少必需字段 name、description、body；body 输入 type 不在合法值（dropdown、input、textarea、checkboxes、markdown）；dropdown 的 options 为空；表单输入缺少 id 导致无法程序化解析。

#### Release 配置
- categories[].labels 引用的标签在仓库中未定义（存在性不确定时仅作警告）；release.yml 缺少通配分类（*）可能遗漏部分 PR 的发布说明。

#### 通用结构
- YAML 缩进、特殊字符引号、锚点/别名错误导致解析失败；YAML 键拼写错误使配置项被静默忽略（需结合相邻配置或官方键名确认）。`,

  pom_xml: `#### 版本与依赖
- 本次新增行中的版本号包含 SNAPSHOT 限定符，导致构建不可复现或发布缺失；其他版本不报，版本由父 POM 管理（未声明 version）不报。
- 本次新增/修改依赖出现重复坐标，或与父 POM/dependencyManagement 的版本冲突导致解析到非预期版本（需能从当前或父 POM 证明）。
- 新增依赖缺少版本且父 POM/dependencyManagement 未管理，导致构建失败。`,

  build_gradle: `#### 版本与依赖
- 本次新增行引入 SNAPSHOT 版本依赖，影响生产构建可复现性；仅在版本号位于新增行时报告。
- 新增/修改依赖出现重复声明或动态版本（如 latest.release、+）导致生产构建不可复现；需有明确证据。`,

  cargo_toml: `#### 清单与依赖
- 新增通配符版本（*）或未固定 rev/tag 的 git 依赖，导致生产构建不可复现；存在 workspace 继承时优先使用 workspace 版本/feature。
- 依赖放错区段（dependencies、dev-dependencies、build-dependencies 或目标平台依赖），导致生产包含测试依赖或目标平台缺少依赖。

#### Edition、MSRV 与解析器
- 新包未声明 edition；仓库有 MSRV 策略时库 crate 未声明 rust-version；使用 resolver v2 及以上的 workspace 不应意外回退旧 feature 合并（需结合上下文确认）。

#### 特性
- feature 非可加或会关闭依赖 crate 的行为；可选依赖通过内部名称直接泄露为公开 API；库默认 feature 开启重型可选集成且无明确理由。

#### 发布与元数据
- 已发布 crate 缺少准确的 license/license-file、repository、description 或必要的 include/exclude；意外打包生成物、凭据、本地路径、含密测试 fixture 或大二进制。`,

  mapper_dao_xml: `#### SQL 逻辑与绑定
- mapper 接口方法名与 XML id 属性拼写不匹配导致绑定失败；动态 SQL 标签属性/字段名、SQL 关键字拼写错误。
- WHERE 条件 AND/OR 误用、JOIN 条件字段错误或缺失、动态 if test 的空值/类型判断错误、缺失逗号/括号不匹配等语法错误。

#### 性能与安全
- WHERE 条件缺失导致全表扫描；大结果集查询无 LIMIT/分页；重复子查询可抽取或优化（仅在规模可达且有证据时报告）。
- 使用 \${} 将用户输入直接拼接进 SQL（含 LIKE 拼接）存在 SQL 注入；正确使用 #{} 参数绑定或静态 SQL 不报。
- 只有具备明确执行上下文与证据时才报；上下文不完整时宁可漏报，避免误报。`,

  json: `#### 结构与语义
- 本次新增/修改导致严格 .json 语法无效（注释、尾随逗号、单引号等），而该文件会被严格 JSON 解析器读取。
- 同一对象内重复键（前值被静默覆盖）；值类型与已配置或消费方预期不符，导致配置被忽略或运行时反序列化失败。
- 配置键拼写错误导致选项静默不生效：仅当仓库内 schema、相邻配置或消费代码能证明正确键名时报告；不检查普通 JSON 数据值为拼写或文案。

#### 安全
- 明文密码、API key、令牌或连接串写入提交的 JSON 配置；区分占位符/示例值与真实凭据。`,

  yaml: `#### 结构与语义
- 缩进、冒号或引号错误导致 YAML 解析失败或层级与预期不符；重复键被静默覆盖；锚点/别名未定义或循环引用。
- 配置键拼写错误导致选项被静默忽略：仅当 schema、相邻配置或消费代码能证明正确键名时报告；不检查普通 YAML 字符串或注释拼写。
- 值类型与消费方预期不符（未加引号的布尔/数字/日期、空值、列表与映射混用）导致行为偏离；报告前确认解析器和调用方约定。

#### 安全
- 明文密码、令牌、密钥或连接串写入提交的 YAML；区分占位符与真实凭据。`,

  properties: `#### 配置错误
- 当前文件可见范围内重复键导致配置覆盖；键值对格式错误（缺少等号、多余空白等）；路径反斜杠、Unicode 等特殊字符未正确转义。
- 标准配置项键名拼写错误导致配置静默不生效（依据框架/消费方文档或相邻配置确认；不检查普通值文案拼写）。

#### 安全
- 明文密码、API key、数据库连接串等敏感信息写入提交的 .properties 文件。`,

  terraform: `#### 明文凭据
- 资源参数或 variable/locals 默认值中直接写密码、API key、访问密钥对、私钥或连接串，而不是来自密钥管理、sensitive 输入或环境数据源。
- .tfvars 中提交真实形态的密钥而非占位符；凭据类 variable（名称/描述表明密码、令牌、密钥）缺少 sensitive = true。

#### 过宽访问权限
- 安全组/防火墙/网络 ACL 对敏感端口（SSH/22、RDP/3389、数据库端口）或所有端口开放 0.0.0.0/0、::/0 或 *。
- IAM 策略、角色或资源策略授予 Action: "*" 或 Resource: "*" 而非最小权限；存储资源公开读写 ACL/公共访问且 diff 无明确公开用途说明。

#### 状态与生命周期
- diff 包含 terraform.tfstate 或 *.tfstate.backup（可能明文含资源属性与密钥，不应提交）。
- 无 diff 说明却移除/削弱关键有状态资源（数据库、持久卷、KMS 密钥）的 lifecycle prevent_destroy = true；同类有状态资源都有保护而新建资源缺失保护（作为不一致提示，非绝对规则）。

#### 版本与结构
- 同文件相邻条目已固定版本时，required_providers 或 module source 仍完全无约束（无 version 或 >= 0.0.0）；有意使用 ~> 或文档化范围不报。
- 同模块重复 resource/data-source 标签导致 terraform validate 失败；变量声明未引用或引用未声明变量（仅在 diff 模块范围内可确认）；不报 terraform fmt 可修复的格式问题。`,

  sql: `#### 破坏性与不可逆迁移
- 无归档、回填或回滚迁移的 DROP TABLE、DROP COLUMN、TRUNCATE 或无 WHERE 的 DELETE 删除生产数据。
- 缩窄列类型、缩短 VARCHAR、添加无默认值/回填的 NOT NULL 影响已有行；表/列重命名未同步更新应用 SQL（diff 中无配套代码变更）。
- 可逆的增量迁移（新增可空列、新表）且存在回滚或工具记录时不报。

#### 锁与在线迁移
- 大表 CREATE INDEX 未使用方言支持的在线方式（如 PostgreSQL CONCURRENTLY），导致 ACCESS EXCLUSIVE 或表重写锁。
- 在会重写表的引擎上执行 ALTER TABLE ... ADD COLUMN ... DEFAULT（如 PostgreSQL 11 前、旧 MySQL），或无法就地执行的 ALTER。
- 迁移在长数据回填期间保持事务打开，或把 schema 变更与长 DML 混在同一事务；锁敏感迁移缺少仓库同类迁移已有的 lock_timeout/statement_timeout（空表/小表不强求）。

#### NULL 语义
- 用 = NULL 或 != NULL 代替 IS NULL / IS NOT NULL（永不匹配）；NOT IN (子查询) 且子查询可能返回 NULL，导致谓词对所有行为 unknown。
- 对含 NULL 列使用 SUM/AVG 或 UNIQUE 约束，而周围代码把 NULL 当作 0 或竞争键；COALESCE/NULLIF/IS DISTINCT FROM 把有意义的 NULL 折叠为下游未预期的哨兵值。

#### JOIN、过滤与结果正确性
- JOIN 缺少条件造成笛卡尔积；LEFT/RIGHT JOIN 外层在 WHERE 中被要求非空，退化为内连接。
- 同类查询都有租户/组织/软删除过滤而此处遗漏，导致跨租户或包含已删除行；需要确定切片的 LIMIT/TOP/FETCH 缺少 ORDER BY；UNION 与 UNION ALL 语义与调用方依赖不一致。

#### 约束与数据完整性
- 应用视为必填、唯一或外键的列在 schema 变更中缺少 NOT NULL、UNIQUE 或 REFERENCES；父表 ON DELETE/ON UPDATE CASCADE/SET NULL 删除或置空子行与应用预期不符。
- CHECK 或排除约束与写入值不匹配，或 UNIQUE 会被现有行违反且无去重步骤；方言或现有迁移策略明确延后的约束不报。

#### 性能与索引
- WHERE/JOIN 对索引列套函数或类型转换导致无法走索引（如 DATE(timestamp)、对非 citext 列 LOWER()）；大表前导通配 LIKE '%foo' 且无 trigram 或全文索引。
- 视图/物化视图/热查询 SELECT * 导致后续加列破坏消费方；无 LIMIT/分页的无界 SELECT 进入应用代码且表规模显著；一次性管理脚本或本地检查迁移不报 SELECT *。

#### 动态 SQL 与权限边界
- EXECUTE/EXEC/sp_executesql/PREPARE 的 SQL 文本拼接不可信值而非参数占位；SECURITY DEFINER 或 SQL SECURITY DEFINER 例程把参数拼进动态 SQL 或未固定 search_path，可能提权。
- 非必要 GRANT ALL 或以超级用户/dbo 运行例程；已参数化的 sp_executesql、带绑定参数的 PREPARE 或固定 search_path 的 definer 静态 SQL 不报。`,

  protobuf: `#### 字段编号与线格式兼容
- 复用或重编号字段 tag 破坏现有客户端/服务端；修改字段类型、label（optional/repeated/required）或 oneof 成员关系导致 wire/JSON 不兼容。
- 删除字段未同时把编号和名称加入 reserved；重命名字段未考虑依赖旧名称的 JSON 客户端 json_name；纯新增新编号字段或仅注释变更不报。

#### 消息与字段设计
- proto3 中需要区分“未设置”与零值时缺少 optional；顺序有意义的场景使用 map，或按键查找更清晰的场景使用 repeated。
- oneof 留下本应用显式哨兵表达的可表示非法零态；嵌套消息重复编码同包已建模的领域概念；已有 schema 一致的 message/group 风格偏好不报。

#### 枚举与默认值
- 首个枚举值不是零值 *_UNSPECIFIED（或等价哨兵）；跨版本依赖隐式零默认而客户端把零当有效数据。
- 在旧客户端使用的数字区间中间插入新枚举值；末尾新增编号的枚举值不报。

#### 服务与 RPC 设计
- 非幂等方法被建模成可安全重试且无客户端可见副作用；多个 rpc 共用同一请求/响应消息类型造成字段意外耦合。
- 无文档化流控、页大小或截止期望的无界 streaming；缺少请求/响应包装导致原始标量请求体（正确使用的 google.api 注解与 well-known types 不报）。

#### 安全与资源限制
- 接受不可信输入的 google.protobuf.Any 未做类型白名单；不可信负载的无界 repeated/map 或递归消息深度缺少应用层限制。
- 字段默认值、示例或注释中嵌入密钥、令牌或凭据；文件路径、URL 或 SQL 片段以无约束字符串传递且服务边界无校验指引；限制在 schema 外明确执行时不报。`,
} as const;

export type ConfigRule = keyof typeof CONFIG_RULE_TEXTS;

/**
 * 未命中任何代码语言/配置规则时的中文兜底清单（同步自 OCR default.md，
 * 按其检视范围收敛为缺陷导向：只保留正确性/并发/资源/安全/性能，删去
 * 可维护性、命名风格与测试覆盖建议）。
 */
export const DEFAULT_RULE_TEXT = `#### 正确性与边界
- 本次变更引入或加重的逻辑错误、边界条件遗漏、空值/异常处理缺失或错误；只报有具体证据和失败路径的问题。
- 并发路径访问共享状态缺少同步，存在竞态或死锁风险；先确认变更确实可达并发路径。
- 文件、连接、锁、流等资源在异常或提前返回路径未释放。

#### 安全
- 不可信输入进入 SQL、命令、文件路径、URL、模板或反序列化，未参数化、校验或转义；权限校验缺失。
- 密钥、令牌、密码或其他敏感信息写入源码、日志或异常消息。

#### 性能
- 本次变更在可达路径上引入明显的重复查询、无界循环、O(n^2) 处理或大对象重复分配；不要仅凭命名或微优化猜测报告。`;
