# B-XX · <一句话标题>

- Status: open
- Branch: `fix/0.7.4`
- Created: YYYY-MM-DD
- Priority: P0 | P1 | P2 | P3
- Area: <模块 / 文件>

## 现象

<用户看到什么；命令、模式（review / repo-review）、版本、模型。>

## 最小复现

```bash
<命令>
```

- 输入：<diff / 仓库 / 配置文件路径>
- 配置：<只列与缺陷相关的键>
- 频率：必现 / 偶发（x/y）

## 期望 / 实际

| | 期望 | 实际 |
|---|---|---|
| 退出码 | | |
| stdout | | |
| `run.json` / 产物 | | |
| MCP 上报 | | |
| 日志 | | |

## 影响面

<崩溃 / 退出码 / 产物 / MCP / 续跑 / 仅日志；影响哪些版本、哪些模式。>

## 证据

- `review-pi.log`：<路径>
- `run.json` / `audit`：<路径>
- stdout / stderr：<路径或摘录>
- 其他：

## 初步归因

<模块 / 文件 / 函数；不确定就写“待定位”。>

## 修复方案

<最小改动；是否改变默认行为；是否需要迁移或兼容。>

## 验收标准

- [ ] <可执行的断言：测试名 / 命令 / 产物字段>
- [ ] <回归：既有行为不变>

## 回归结果

```text
pnpm test:
pnpm typecheck:
pnpm build:dist:
pnpm test:replay:（涉及提示词/工具时才需要）
```

## 风险 / 回滚

<影响面、兼容性、回滚方式。>
