# TypeScript / JavaScript 检视提示词（阶段五通用检视）

> 所属目录：[阶段五通用检视-各语言提示词](README.md)
>
> 代码基线：`packages/review-pi` v0.7.0（`132007d`，2026-12-01）
>
> 真源：`src/knowledge/language-rule-texts.ts`（清单正文）、`src/knowledge/language-rules.ts`（选择与拼装）。公共层（system prompt、Phase 5 公共指令、测试文件附加段）见 [README.md](README.md#3-公共层)。

## 1. 是否注入

| 项 | 值 |
|---|---|
| 语言 | TypeScript / JavaScript |
| 命中扩展名 | `.ts` `.tsx` `.js` `.jsx` `.mjs` `.cjs` |
| 符号解析 | 是（`typescript`，TS 与 JS 共用） |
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
#### 空值与类型
- 可能为 null/undefined 的值被直接解引用、解构或调用；非空断言 ! 用在可能为空的位置。
- any / 类型断言掩盖了会在运行时失败的形状；可选链之后仍假设对象存在。

#### 异步与 Promise
- async 函数没有处理 rejection；Promise 未 await、未 catch 或返回后被丢弃。
- 相互独立的异步任务被串行 await，造成不必要的延迟（性能）。
- 在 async 函数中执行阻塞操作，卡住事件循环。
- 错误处理缺失或把失败转成默认值，掩盖真实错误。

#### 比较与转换
- == / != 引发隐式类型转换，导致与意图不符的比较结果。
- NaN、-0、浮点相等；parseInt 缺少 radix；JSON.parse 未处理异常。
- 数值/字符串转换失败后继续使用结果。

#### 资源与生命周期
- 事件监听、定时器、订阅、AbortController 未在卸载/错误路径清理。
- 闭包捕获循环变量或可变外部状态，回调看到的是最终值。
- 组件卸载后仍 setState 或写外部状态。

#### React
- Hooks 在条件/循环中调用，破坏调用顺序。
- useEffect 依赖缺失、清理缺失，或造成重复订阅/无限循环。
- render 期间执行副作用；在组件内部定义新组件导致状态丢失。

#### 安全
- innerHTML、document.write 插入未转义的用户输入；eval / Function / 字符串形式 setTimeout。
- 修改原生对象原型；密钥、令牌写进源码或日志。
- 服务端请求的 URL/路径由不可信输入拼接，造成 SSRF 或路径穿越。

#### 运行时边界
- 数组/切片下标越界；空数组取首元素；除零或 NaN 传播。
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

