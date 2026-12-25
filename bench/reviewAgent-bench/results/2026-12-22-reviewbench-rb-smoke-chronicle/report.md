# ReviewBench · rb-smoke-chronicle

- 日期：2026-12-22
- review-pi：`D:\Project\ReviewAgent-pi\.claude\worktrees\exp-session-swimlane`
- config：`D:\Project\bench\reviewAgent-bench\work\configs\reviewbench-current-balanced.json`
- 运行：1 个 PR，ok 1 / failed 0 / timeout 0
- judge：matcher `openai/deepseek-v4-pro` / classifier `openai/deepseek-v4-pro`
- golden hash：`fb4a77f988ee05ca` · PR set hash：`1d57ac75655b5d5d`
- 口径：ReviewBench 官方 judge（语义匹配 + 未匹配项分类）；本地 judge 模型不等于官方榜单 Claude Sonnet 5，分数仅作内部口径。

## 指标

| 口径 | Grounded P | Grounded R | Grounded F1 | Augmented P | Augmented R | Augmented F1 | candidates / golden TPs | matched TP / matched | unmatched TP / unmatched |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Macro | 0.0% | 0.0% | 0.0% | 77.8% | 41.2% | 53.8% | 9 / 10 | 0/2 | 7/7 |
| Micro | 0.0% | 0.0% | 0.0% | 77.8% | 41.2% | 53.8% | 9 / 10 | 0/2 | 7/7 |

## 按严重级（Macro）

| 分层 | Grounded P | Grounded R | Grounded F1 | Augmented P | Augmented R | Augmented F1 | candidates / golden TPs | matched TP / matched | unmatched TP / unmatched |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| high | 0.0% | — | — | 0.0% | — | — | 1 / 0 | 0/1 | 0/0 |
| low | 0.0% | 0.0% | 0.0% | 85.7% | 40.0% | 54.5% | 7 / 9 | 0/1 | 6/6 |
| medium | — | 0.0% | — | 100.0% | 50.0% | 66.7% | 1 / 1 | 0/0 | 1/1 |

## 按类别（Macro）

| 分层 | Grounded P | Grounded R | Grounded F1 | Augmented P | Augmented R | Augmented F1 | candidates / golden TPs | matched TP / matched | unmatched TP / unmatched |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| correctness | 0.0% | — | — | 66.7% | 100.0% | 80.0% | 3 / 0 | 0/1 | 2/2 |
| maintainability | — | 0.0% | — | — | 0.0% | — | 0 / 2 | 0/0 | 0/0 |
| performance | — | — | — | 100.0% | 100.0% | 100.0% | 1 / 0 | 0/0 | 1/1 |
| reliability | 0.0% | 0.0% | 0.0% | 80.0% | 57.1% | 66.7% | 5 / 3 | 0/1 | 4/4 |
| security | — | 0.0% | — | — | 0.0% | — | 0 / 3 | 0/0 | 0/0 |
| testing | — | 0.0% | — | — | 0.0% | — | 0 / 2 | 0/0 | 0/0 |

## 逐 PR

| PR | candidates | golden TPs | grounded P | grounded R | augmented P | augmented R |
|---|---:|---:|---:|---:|---:|---:|
| mheuss_chronicle_14-04ac4c02 | 9 | 10 | 0.0% | 0.0% | 77.8% | 41.2% |
