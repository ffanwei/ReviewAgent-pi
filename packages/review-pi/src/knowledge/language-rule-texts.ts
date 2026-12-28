/**
 * 语言缺陷清单正文（ADR-0118）：从 open-code-review 的语言规则中**只保留
 * 缺陷导向条目**，翻译为中文；拼写、命名、注释、格式、风格类条目已删除。
 *
 * 支持 6 种语言的规则清单（java / typescript / python / go / cpp / rust）；
 * 其中 rust 仅用于 Phase 5 规则注入，codeintel 的 AST 解析器仍不支持 rust。
 * 规则在 Phase 5（候选生成）按组/变更文件注入，不进入 system prompt。
 *
 * 2026-12-28：各语言清单已同步 open-code-review 对应规则文档（中文）：
 * cpp（cpp.md + c.md）、typescript（ts_js_tsx_jsx.md）、python（python.md）、
 * rust（rust.md）；`CPP_OCR_SYNC_RULE_TEXT` 为 cpp 文本的别名。
 */
export const LANGUAGE_RULE_TEXTS = {
  java: `#### 空值与契约
- 可能返回 null 的调用结果、字段或集合元素被直接解引用；Optional.get 未先 isPresent；equals/hashCode 依赖的字段可为空。
- 拆箱时可能为 null 的包装类型直接参与运算。
- 可能触发 NPE 的代码路径（结合数据来源与调用链确认，而非仅凭命名猜测）。

#### 逻辑与边界
- if / 三元条件取反、优先级或短路求值写错，导致分支与意图不符；逻辑表达式缺少括号导致执行顺序与意图不一致。
- 数组、List、String 的下标与长度边界；循环首尾元素、空集合。
- switch 缺少 break 造成意外穿透；有意的穿透没有注释说明；return/break/continue 用错层级。
- 可能无法终止的循环或递归；边界条件处理错误（尤其索引与数组长度检查）。

#### 异常与错误路径
- 捕获异常后静默吞掉、只打印不处理、丢失 cause。
- catch 范围过宽，把不该处理的异常也吞掉。
- finally / 资源关闭覆盖主异常，或错误路径没有释放资源。
- 在 finally 中 return/throw 覆盖原有结果。

#### 并发
- check-then-act 竞态；需要原子性的多步复合操作没有同步。
- 双重检查锁的单例/缓存实现缺少 volatile 或正确的同步（不安全的延迟初始化）。
- 多线程环境修改 ArrayList / HashMap 等非线程安全集合，或共享可变状态无同步。
- 不报：方法内局部变量、只读访问、单线程上下文、不可变对象（final 指向不可变对象）、已有正确同步的代码、设计为单线程使用的组件（如 Builder 构建阶段、临时 DTO）。

#### 资源与生命周期
- 流、连接、锁、事务未在所有可达路径关闭；try-with-resources 可用却手写 close。
- 在循环内 defer/close，延迟到方法结束才释放。

#### 性能
- 循环内执行数据库查询或远程调用；N+1 查询（应批量查询）。
- 无分页处理大数据集；嵌套循环 O(n^2) 或更高复杂度且存在明显更优解。

#### 死代码与拼写
- 永远不可达的代码块（条件恒假分支、return 之后的代码）。
- 声明但从未读取或引用的变量；大段被注释掉的代码（无保留意图）。
- 变量名、方法名或类名在声明处拼写错误（引用处不报）；日志或异常消息中影响可读性的拼写错误。

#### 安全
- SQL、命令、路径、模板由不可信输入拼接，未参数化/校验/转义。
- 日志或异常泄露密钥、令牌、个人信息。
- 不可信数据的反序列化，或使用弱随机数生成安全令牌。`,

  typescript: `#### 空值与类型
- 可能为 null/undefined 的值被直接解引用、解构或调用；非空断言 ! 用在可能为空的位置。
- any / 类型断言掩盖了会在运行时失败的形状；可选链之后仍假设对象存在。
- 访问属性或解构前未做空值检查，可能触发空指针异常；避免使用 any，确需使用时说明原因。
- 禁止嵌套三元表达式。

#### 异步与 Promise
- async 函数没有处理 rejection；Promise 未 await、未 catch 或返回后被丢弃。
- 相互独立的异步任务被串行 await，造成不必要的延迟（性能）；独立任务优先 Promise.all 并行，有依赖的按顺序执行。
- 在 async 函数中执行阻塞操作，卡住事件循环。
- 错误处理缺失或把失败转成默认值，掩盖真实错误；async 函数应有错误处理和非技术用户也能理解的错误信息。
- 优先 async/await，避免回调地狱。

#### 比较与转换
- == / != 引发隐式类型转换，导致与意图不符的比较结果；使用严格相等 === / !==。
- NaN、-0、浮点相等；parseInt 缺少 radix；JSON.parse 未处理异常。
- 数值/字符串转换失败后继续使用结果。

#### 代码质量
- 重复逻辑可抽取为公共函数。
- 复杂业务逻辑缺少清晰注释；避免给显而易见的代码加注释。
- 硬编码业务相关字符串（尤其 URL 路径和业务数字）；简单 UI 文案可放宽。
- 禁止使用 var 声明变量，使用 let 或 const。

#### 资源与生命周期
- 事件监听、定时器、订阅、AbortController 未在卸载/错误路径清理。
- 闭包捕获循环变量或可变外部状态，回调看到的是最终值。
- 组件卸载后仍 setState 或写外部状态。

#### React
- Hooks 在条件/循环中调用，破坏调用顺序；Hooks 只能顶层调用且只能在 React 函数中调用。
- useEffect 依赖缺失、清理缺失，或造成重复订阅/无限循环。
- render 期间执行副作用（如 API 调用、DOM 操作）；在组件内部定义新组件导致状态丢失。
- 状态放在合适的层级，避免不必要的状态提升。
- 合理使用 React.memo、useMemo、useCallback，避免过度优化。
- 避免使用内联 style 属性（动态样式除外）。

#### 死代码与拼写
- 永远不可达的代码块（条件恒假分支、return 之后的代码）。
- 声明但从未读取或引用的变量；大段被注释掉的代码（无保留意图）。
- 变量名、函数名、组件名或 Props 属性名拼写错误；日志或错误消息中影响可读性的拼写错误。

#### 安全
- innerHTML、document.write 插入未转义的用户输入；eval / Function / 字符串形式 setTimeout/setInterval。
- 修改原生对象原型；密钥、令牌写进源码或日志。
- 用户输入未做 XSS 转义；服务端请求的 URL/路径由不可信输入拼接，造成 SSRF 或路径穿越。

#### 运行时边界
- 数组/切片下标越界；空数组取首元素；除零或 NaN 传播。`,

  python: `#### 死代码与拼写
- 永远不可达的代码块（条件恒假分支，return、raise、break、continue 之后的代码）。
- 声明但从未读取或引用的变量、导入或函数参数；大段被注释掉的代码（无保留意图）。
- 变量、函数、类或模块名在声明处拼写错误（引用处不报）；日志或异常消息中影响可读性的拼写错误。
- 不要报告 .pyi 存根文件中未使用的导入、变量或参数（存根只声明接口，不执行）。

#### 可变默认值与共享状态
- def f(x=[]) / def f(x={}) 这类可变默认参数；默认值只创建一次并被所有调用共享，应使用 None 并在函数体内构造。
- 类级可变属性被所有实例共享（本意是每实例独立时）；模块级可变全局跨请求/线程修改；闭包捕获循环变量。
- 函数从不修改参数或共享默认值是有意且有文档的缓存/哨兵时不要误报。

#### 边界与空值
- 空 list/str/dict 直接取 [0]、max/min 或切片；下标/范围/切片越界，尤其首尾元素。
- 可返回 None 的调用结果未判空就使用；dict[k] 未处理缺键，set/dict 操作假设键存在。
- 浮点 == 比较；// 造成意外截断；除数为零；集合元素类型与假设不一致（混合 None/数字/字符串）。
- 调用方或类型契约已排除、或上游校验过的边界输入不要报。

#### 异常
- 裸 except 会吞掉 KeyboardInterrupt 和 SystemExit；至少捕获 Exception，优先具体异常类型。
- 过宽 except；捕获后 pass、静默丢弃或只打印不处理；try 块过宽掩盖真实出错位置。
- raise 新异常时丢失原始 traceback（应 from err）；错误被过早转成字符串或丢弃上下文。
- assert 校验外部输入（python -O 下会被移除）。

#### 身份与相等
- 用 is / is not 比较字符串、数字、元组等字面量；is 仅用于单例和哨兵。
- 用 == True / == False 判断，truthy 值会得到意外结果；优先直接做真值判断。
- 用 ==/!= 与 None 比较属于风格偏好，仅作次要建议。

#### 资源
- 文件、socket、锁、数据库连接未用 with，异常路径泄漏；可用上下文管理器却手动 open/close。
- try 中获取的资源在 finally/错误路径清理不完整；生成器/迭代器长期持有资源。
- 短生命周期脚本或由外层 with/框架管理的句柄不要报。

#### 性能
- 循环内用 += 拼字符串；list 上反复做成员测试；循环内重复编译正则或重复属性查找。
- 应使用生成器避免一次性构造大列表；logging 使用 f-string 而不是惰性格式化。
- 仅在代码位于热点路径且数据规模足够时才报性能问题。

#### 并发与异步
- check-then-act 竞态；共享可变状态无锁；假设复合更新是原子的。
- async def 中调用阻塞 I/O、time.sleep、requests 或 CPU 密集任务。
- create_task 后不 await，异常被吞掉；任务生命周期无人管理。
- 线程间/任务间共享可变状态无同步；GIL 下 CPU 密集任务用 threading 而非 multiprocessing。
- 无线程/进程/异步调用证据的局部变量和只读共享数据不要报。

#### 安全
- eval / exec / compile 处理不可信输入；subprocess 使用 shell=True 拼接输入。
- pickle / marshal / yaml.load（未用 SafeLoader）处理不可信数据；SQL 字符串拼接。
- 密钥、令牌、个人信息进日志；用 random / md5 / sha1 做安全用途；路径拼接导致穿越。`,

  go: `#### 错误、panic 与契约
- 返回的 error 被忽略、覆盖或转成默认成功值；best-effort 必须能证明失败是安全且有文档/上下文依据的。
- 需要 errors.Is / errors.As 时用 %v 丢掉了 cause；包装 nil；返回误导性哨兵错误；公开边界泄露内部/敏感细节；需要保留身份时用 %w。
- request / worker / library / cleanup 路径使用 panic、log.Fatal、os.Exit 或 must 风格辅助函数，而本可返回错误。不可能的内部不变量或文档化的编程契约不要报。
- defer 覆盖主错误、吞掉 Close/Commit/Rollback 错误，或清理失败后仍返回成功。

#### nil、接口与值语义
- typed nil 指针/map/slice/函数/channel/error 存入非 nil 接口后当非 nil 使用；先确认具体赋值与接口检查。
- nil map 写入；nil channel 被意外使用（永久阻塞）；输入或构造器实际可能产生的 nil 指针解引用。
- 复制包含 Mutex/RWMutex/Once/Pool/atomic 等不可复制状态的值（值接收者、赋值、返回、append、map 值、序列化）；仅在值可能已被使用后复制时报告。
- 值接收者或拷贝只修改副本，而调用方期望共享状态（结构体含 map/slice/指针/锁/atomic）；有意不可变值对象不要报。
- sync.Once 用于失败后需要重试的工作；Once.Do 在闭包 panic 或返回 error 后不会再次执行。

#### context、goroutine 与取消
- request 作用域使用 Background/TODO 或新建 context，应继承调用方 deadline、取消、value 或追踪；独立后台任务除外。
- context.Context 存进 struct 或替换为自定义接口，应作为首参显式传递（外部接口或生命周期明确时除外）。
- context.WithCancel/WithTimeout/WithDeadline 的 cancel 未在不再需要时调用；所有权转移且会取消时除外。
- 阻塞 I/O、等待、重试、select 缺少超时/取消，而依赖可能卡住；先确认操作可能比调用方存活更久。
- goroutine 可能因等待 channel/锁/I/O/无限重试而超过 owner 生命周期、缺少关闭、错误/完成无法观察。
- fire-and-forget goroutine 捕获请求局部可变数据、在 handler 返回后写响应、panic 无恢复或与清理竞态；不要要求 join 独立后台工作。
- 闭包捕获循环变量或可变外部状态，后续看到更晚的值；核对 go 版本与 go 1.22 range 变量语义差异。

#### channel、锁与共享状态
- 仅在能证明状态会被并发访问时报告竞态/死锁；不可变数据、每 goroutine 局部变量、所有权保证同步的不报。
- 并发读写 map/slice/指针/计数器/缓存/复合状态无同步；check-then-act 交错。
- 持锁执行阻塞 I/O、channel 操作、回调、网络/数据库调用或长 CPU 计算；报告死锁前先检查锁顺序。
- RLock 下修改受保护数据；字段用锁保护却被无锁修改；同一状态的原子与非原子访问混用。
- 发送/接收因对端停止、缓冲满或未 select 关闭/取消而永久阻塞；有明确对端的同步交接不报。
- 多个可能的 channel 关闭者、向已关闭 channel 发送、重复关闭；先确认 sender/owner 责任。
- select default 忙等、丢必要工作或绕过取消；无退避/取消的无界重试。
- WaitGroup 的 Add 与 Wait 竞态、漏 Done、复制后使用、计数无法归零。

#### 定时器与资源
- ticker/timer 在工作结束后仍被 owner 持有并运行，可能继续触发、持有可达状态或保活工作；不要把缺少 Stop 仅当作 GC 泄漏（Go 1.23+ 未引用定时器可回收，旧语义与 GODEBUG 不同）。
- 重复/select 循环中的 time.After 仅在证明有成本时报告（Go 1.23 前大量未到期定时器、高频分配路径、定时器 owner 被保留）；Go 1.23+ 不单独当作泄漏。
- timer reset/stop 代码假设单一 Go 版本行为；AfterFunc 的 reset/stop 不等待已启动回调，未同步时回调可重叠。
- http.Response.Body、sql.Rows、文件、socket、压缩流、事务、锁未在所有可达路径关闭；交给调用方/框架负责关闭的资源不报。
- 循环内 defer 在函数多轮或无限迭代时延迟关闭文件/响应体/rows/锁/事务到返回；静态有界小循环或每轮返回的辅助函数不报。
- sql.Rows 循环漏行后未检查 rows.Err、提前退出未关闭 rows；出站 HTTP 缺 body 清理/请求 context/超时；事务 Begin 后有返回路径缺 rollback/commit。

#### 集合、切片与数值边界
- 返回/缓存/传入 slice、map、byte buffer 的底层存储随后被复用/修改，导致其他 owner 看到变化（先确认所有权；zero-copy API 可能有意）。
- append 到与调用方/共享底层数组的 slice 且修改逃逸；保留大 buffer 的小切片导致内存滞留。
- 可到达的下标、切片、长度算术或容量假设在空/边界输入越界。
- 整数转换、窄化、有符号/无符号比较、大小计算、分配或偏移算术溢出、截断、回绕，或负数转成巨大 size；注意 int 宽度依架构。
- 并发或返回结果依赖生命周期后复用可变 buffer、encoder/decoder/scanner 或包级/全局状态。

#### 安全边界
- 仅在确认攻击者控制或信任边界后报告；优先给出具体利用路径与修复。
- SQL、命令、URL、路径、头、模板、正则或序列化数据由不可信输入拼接，缺少参数化/校验/转义/白名单/scheme/host/path 限制；os/exec 参数数组比 shell 安全但仍需校验参数。
- 路径穿越、跟随符号链接、不安全解压、不安全临时文件、权限/属主假设导致暴露或覆盖文件。
- html/template 被替换为 text/template 处理 HTML、用不可信内容构造 trusted template 类型或上下文不匹配的转义；非 HTML 输出不默认报 text/template。
- SSRF 或凭据泄露：不可信目的地、缺少必需 allowlist、重定向到内网、敏感头跨主机转发。
- 密钥、凭据、令牌、Authorization 头、私钥或敏感个人信息写入日志/错误/源码/配置。
- math/rand 或 math/rand/v2 用于安全敏感密钥、令牌、会话 ID、重置码、nonce、盐；要求 crypto/rand 或审查过的密码学构造；模拟/采样/负载均衡/测试不报。
- reflect、unsafe、cgo、unsafe pointer 转换、手写内存/布局假设或自定义密码学缺少窄文档化不变量与必要边界/生命周期检查；普通反射不报。

#### 测试与检视范围
- 默认只检视生产 Go 变更；*_test.go 仅在显式包含时检视。
- 只针对具体的变更正确性、并发、错误或边界失败模式建议测试；优先确定性测试，不要求基于时序的易抖动竞态测试。
- 不要为了 gofmt、go vet、Staticcheck、linter 或编译器已能确定的问题制造阻塞性发现。`,

  cpp: `#### 资源与所有权
- new/delete、new[]/delete[]、malloc/free 不配对；异常路径或错误路径泄漏；用裸指针管理动态内存。
- unique_ptr/shared_ptr/weak_ptr 误用；shared_ptr 循环引用未用 weak_ptr 打破；所有权不清晰导致重复释放、释放后使用。
- RAII 缺失：资源未在构造时获取、析构时释放；应优先使用栈对象和 RAII 封装，避免手动管理资源。
- free 后未将指针置空，可能导致重复释放或悬垂引用。

#### 空值与生命周期
- 空指针解引用；悬垂引用/迭代器；返回局部变量或临时对象的引用。
- move/forward 之后继续使用对象；对象切片；迭代器在容器修改后失效。

#### 边界与未定义行为
- 数组/vector/string 下标越界；指针算术越界；越界 memcpy/strcpy；循环边界/长度计算错误。
- 有符号整数溢出；除零；未初始化变量；格式化字符串与参数不匹配。
- 释放后使用、重复释放、跨线程共享生命周期不明确的对象。
- 分配大小计算溢出或截断、未检查 malloc/realloc 返回值即使用。

#### 字符串与内存安全
- 缓冲区溢出；使用 strcpy/strcat/sprintf/gets 等无长度检查函数处理外部输入；应使用 strncpy/strncat/snprintf 等有界版本并保证正确终止。
- 命令/路径/SQL 拼接不可信输入；路径穿越、不安全解压、临时文件权限；SSRF 或敏感头跨主机转发。
- 不可信数据的反序列化；使用弱随机数生成安全令牌；密钥/令牌/个人信息进日志或错误。

#### 异常安全与异常处理
- catch (...) 吞掉所有异常，或捕获后静默忽略错误；应捕获具体异常类型并处理。
- 析构函数抛异常；异常路径资源未释放或状态不一致。
- 捕获后继续使用已失效的对象。

#### const 正确性与 auto
- 成员函数可标记 const 而未标记；参数应按 const 引用传递却按值传递；指针/引用中 const 位置错误；const 成员变量使用不当。
- 复杂类型未使用 auto；简单类型过度使用 auto；应使用 auto&/const auto& 避免不必要的拷贝。

#### STL 容器与算法
- 应优先使用 STL 容器而非裸数组；应使用 STL 算法替代手写循环。
- 容器类型选择不当，忽略其性能与复杂度特征（如查找/插入退化、循环内重复分配）。

#### 死代码与拼写
- 永远不可达的代码块（条件恒假分支、return 之后的代码）。
- 声明但从未读取或引用的变量；大段被注释掉的代码（无保留意图）。
- 变量名/常量名/函数名在声明处拼写错误（调用处不报）；日志或异常消息中影响可读性的拼写错误。

#### 并发
- 数据竞争；锁顺序死锁；锁未释放；条件变量虚假唤醒/丢失唤醒。
- 原子与非原子访问混用；共享对象无同步。

#### 性能
- 循环内拷贝大对象（应按 const 引用传递）；不必要的 shared_ptr 拷贝。
- O(n^2) 查找且存在明显更优解；循环内重复分配。`,

  rust: `#### 拼写
- 类型名、函数名、变量名、枚举变体、trait 名或模块名在声明处拼写错误（调用处不报）。
- 日志、panic、错误或公开诊断消息中影响可读性的拼写错误。

#### 所有权与生命周期
- 返回的引用错误、借用值逃逸有效作用域、或生命周期关系导致 API 不健全或不可用。
- 为满足借用而引入过多或不必要的 clone()；能用借用、迭代器、Cow 或所有权转移更清晰且开销更低时避免 clone。
- 无真正共享可变需求却用 RefCell/Cell/Mutex 绕过所有权；Rc<RefCell<T>>/Arc<Mutex<T>> 循环引用未用 Weak 打破。

#### 错误处理与 panic
- 生产/库路径中失败可恢复或可传播时使用 unwrap()、expect()、panic!、todo!、unimplemented!。
- 错误被过早转成字符串或丢弃上下文；Result/Option 被忽略、吞掉或映射为误导性默认值。
- 公开 API 对普通非法输入 panic 而非返回类型化错误（除非 panic 明确表示编程不变量）。

#### unsafe 边界
- unsafe 块范围过大或掩盖多个不相关不变量；unsafe 块/fn/unsafe impl Send/Sync 缺少或过期的安全说明。
- 裸指针解引用缺少有效性、对齐、初始化、别名和生命周期保证；FFI 边界未校验空指针、长度、所有权转移、编码或分配器兼容性。
- 无文档化不变量时使用 static mut、未检查 transmute、MaybeUninit、mem::zeroed 或手动 drop。

#### 并发与共享状态
- Mutex/RwLock/RefCell 守卫持有过久（尤其跨用户代码或可能阻塞的操作）；async 任务中跨 .await 持有同步锁。
- 共享状态、缓存初始化、文件创建或原子操作的 check-then-act 竞态。
- 原子操作内存序过弱或过强；unsafe Send/Sync 实现未证明内部状态线程安全。

#### 异步与取消安全
- JoinHandle 被丢弃后无法观察失败、取消或关闭；Future 在部分写入、加锁、事务或资源清理处不满足取消安全。
- async 函数在请求/工作路径调用同步文件、网络或进程 API 阻塞运行时。
- 重试循环缺少退避、超时、取消传播或次数上限。

#### 集合、迭代器与性能
- 热点路径上不必要的分配（重复 String 构造、format!、collect()、to_vec()）；已知容量时未预分配。
- 能降低复杂度的场景使用嵌套循环 O(n^2) 查找而非 HashMap/HashSet/排序/索引。
- 优先使用迭代器适配器和标准库集合 API；避免过度密集的迭代器链遮蔽错误处理或副作用。

#### 类型与 API 设计
- 用枚举、newtype 和类型化 ID 建模领域状态，避免 bool、字符串或原始整数表示非法状态。
- 设计可复用 API 时优先 From/TryFrom/AsRef/Borrow/IntoIterator 等标准转换和借用 trait。
- 公开结构体、枚举、trait 和错误应有清晰命名、可见性、trait derive 与文档。
- 公开 API 避免暴露具体集合或同步类型，保留 slice/迭代器/trait 或更窄抽象的灵活性。

#### 宏与元编程
- 仅在 diff 实际定义 macro_rules! 或过程宏时报告，不对普通宏调用报告。
- 同一 $x:expr 在展开中出现多次导致表达式或副作用重复执行；应在宏内先绑定一次。
- 导出或公开使用的宏引用项时未加 $crate::，跨 crate 调用时解析错误或绑定错误项。
- token-tree（$t:tt）片段重新发出时缺少括号，改变运算符优先级；expr 片段和完整展开本身按完整表达式解析。
- 过程宏对非法输入使用 unwrap()/expect()/panic!，而非 syn::Error/compile_error! 并带有效 span。
- 宏卫生假设失效：生成标识符依赖调用处作用域，或同一模块多次调用时项冲突。

#### 安全
- 路径、URL、命令、SQL 与序列化输入未校验即使用；用未检查的字符串拼接构造 shell 命令或 SQL。
- 日志泄露密钥、令牌、凭据、私钥或个人信息。
- 整数转换、字节切片和长度计算存在溢出、截断或 UTF-8 边界错误。
- 加密、随机数、认证与授权使用未经充分审查的 crate 并显式处理错误；不要手写临时实现。`,
} as const;

/**
 * 2026-12-28：同步 open-code-review 的 C++ / C 规则（中文）后的别名；
 * 与 `LANGUAGE_RULE_TEXTS.cpp` 同一文本，保留常量名供测试与实验变体引用。
 */
export const CPP_OCR_SYNC_RULE_TEXT = LANGUAGE_RULE_TEXTS.cpp;

export type AstLanguage = keyof typeof LANGUAGE_RULE_TEXTS;
