# Go 检视提示词（阶段五通用检视）

> 所属目录：[阶段五通用检视-各语言提示词](README.md)
>
> 代码基线：`packages/review-pi` v0.7.0（`132007d`，2026-12-01）
>
> 真源：`src/knowledge/language-rule-texts.ts`（清单正文）、`src/knowledge/language-rules.ts`（选择与拼装）。公共层（system prompt、Phase 5 公共指令、测试文件附加段）见 [README.md](README.md#3-公共层)。

## 1. 是否注入

| 项 | 值 |
|---|---|
| 语言 | Go |
| 命中扩展名 | `.go` |
| 符号解析 | 是（`go`） |
| 注入开关 | `limits.languageRules.mr` / `limits.languageRules.repo`，默认均 `false` |
| 注入位置 | Phase 5（Deep Reasoning）的 user 消息末尾 |

## 2. L2 语言清单前缀

### MR 模式

```text
以下是与本次变更文件语言相关的缺陷检查清单。
只把清单用于本次新增/修改行；不要报仓库里本来存在、且不是本次变更引入或加重的问题。
命中真实缺陷才产出候选，不要为了覆盖清单而报风格、命名、拼写、注释类问题。
```

### 全仓 repo 模式

```text
以下是与本组文件语言相关的缺陷检查清单。
只把清单用于发现可被具体证据与失败场景支撑的问题；命中真实缺陷才产出候选，不要为了覆盖清单而报风格、命名、拼写、注释类问题。
```

## 3. L3 语言清单正文

```text
#### 错误、panic 与契约
- 返回的 error 被忽略、覆盖或转成默认成功值；best-effort 必须能证明失败是安全的。
- 需要 errors.Is / errors.As 时用 %v 丢掉了 cause；包装 nil；公开边界泄露内部错误。
- request / worker / library / cleanup 路径使用 panic、log.Fatal、os.Exit，而本可返回错误。
- defer 覆盖主错误、吞掉 Close/Commit/Rollback 错误，或清理失败后仍返回成功。

#### nil、接口与值语义
- typed nil 存入接口后当非 nil 使用；nil map 写入；nil channel 永久阻塞；nil 指针解引用。
- 复制包含 Mutex/RWMutex/Once/atomic 等不可复制状态的值。
- 值接收者或拷贝只修改副本，而调用方期望共享状态。
- sync.Once 用于失败后需要重试的工作。

#### context、goroutine 与取消
- request 作用域使用 Background/TODO；context 存进 struct；cancel 未调用。
- 阻塞 I/O、等待、重试、select 缺少超时/取消，可能永久挂起。
- goroutine 可能永久等待 channel/锁/I/O 而无法退出；错误无人观察。
- 闭包捕获循环变量或可变外部状态（注意 go 1.22 前后的语义差异）。

#### channel、锁与共享状态
- 并发读写 map/slice/指针/计数器无同步；check-then-act 交错。
- 持锁执行 I/O、回调、网络/数据库调用或长计算；RLock 下修改数据。
- 多个关闭者、向已关闭 channel 发送、重复关闭；select default 忙等或丢任务。
- WaitGroup 的 Add 与 Wait 竞态、漏 Done、复制后使用、计数无法归零。

#### 定时器与资源
- ticker/timer 在工作结束后仍在运行并持有状态；reset/stop 的版本语义处理错误。
- http body、sql.Rows、文件、连接、压缩流、事务未在所有路径关闭；rows.Err 未检查。
- 循环内 defer 延迟关闭文件/连接/行/锁/事务到函数返回。

#### 集合、切片与数值边界
- 返回/缓存 slice 或 buffer，底层数组随后被复用或修改，导致数据被串改。
- append 到与调用方共享底层数组的 slice；保留大 buffer 的小切片。
- 下标、切片、长度计算越界；整数转换/溢出/负值转成巨大分配或偏移。

#### 安全边界
- SQL、命令、URL、路径、模板、正则由不可信输入拼接，缺少参数化/校验/转义/白名单。
- 路径穿越、不安全解压、临时文件权限；SSRF 或敏感头跨主机转发。
- 密钥/令牌/个人信息进日志或错误；math/rand 用于安全场景；unsafe/reflect/cgo 无边界检查。
```

## 4. 拼装后的形态

```text
[L1 Phase 5 公共指令]        ← 见 README §3.2（MR）/ §3.4（repo）
[L1b 测试文件附加段]         ← 仅 MR，见 README §3.3
[L2 语言清单前缀]            ← 本文件 §2
<rules for="路径1, 路径2">
[L3 语言清单正文]            ← 本文件 §3
</rules>
```

开关关闭时只发送 L1（MR 还会带 L1b），不出现前缀与 `<rules>` 块；本遍没有命中本语言扩展名时也不会出现。

