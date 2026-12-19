# Python 检视提示词（阶段五通用检视）

> 所属目录：[阶段五通用检视-各语言提示词](README.md)
>
> 代码基线：`packages/review-pi` v0.7.0（`132007d`，2026-12-01）
>
> 真源：`src/knowledge/language-rule-texts.ts`（清单正文）、`src/knowledge/language-rules.ts`（选择与拼装）。公共层（system prompt、Phase 5 公共指令、测试文件附加段）见 [README.md](README.md#3-公共层)。

## 1. 是否注入

| 项 | 值 |
|---|---|
| 语言 | Python |
| 命中扩展名 | `.py` |
| 符号解析 | 是（`python`） |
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
#### 可变默认值与共享状态
- def f(x=[]) / def f(x={}) 这类可变默认参数；类级可变属性被所有实例共享。
- 模块级可变全局跨请求/线程修改；闭包捕获循环变量。

#### 边界与空值
- 空 list/str/dict 直接取 [0]、max/min 或切片；下标/切片越界。
- 可返回 None 的调用结果未判空就使用；dict[k] 未处理缺键。
- 浮点 == 比较；// 造成意外截断；除数为零。

#### 异常
- 裸 except；过宽 except；捕获后 pass 或只打印不处理。
- raise 新异常时丢失原始 traceback（应 from err）。
- assert 校验外部输入（python -O 下会被移除）。

#### 身份与相等
- 用 is / is not 比较字符串、数字、元组等字面量。
- 用 == True / == False 判断，truthy 值会得到意外结果。

#### 资源
- 文件、socket、锁、数据库连接未用 with，异常路径泄漏。
- 生成器/迭代器长期持有资源。

#### 性能
- 循环内用 += 拼字符串；list 上反复做成员测试；循环内重复编译正则或重复属性查找。
- logging 使用 f-string 而不是惰性格式化。

#### 并发与异步
- check-then-act 竞态；共享可变状态无锁。
- async def 中调用阻塞 I/O、time.sleep、requests 或 CPU 密集任务。
- create_task 后不 await，异常被吞掉；任务生命周期无人管理。

#### 安全
- eval / exec / compile 处理不可信输入；subprocess 使用 shell=True 拼接输入。
- pickle / marshal / yaml.load 处理不可信数据；SQL 字符串拼接。
- 密钥、令牌、个人信息进日志；用 random / md5 / sha1 做安全用途；路径拼接导致穿越。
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

