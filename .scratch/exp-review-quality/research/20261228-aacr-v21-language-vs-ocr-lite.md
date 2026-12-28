# AACR v2.1 runnable（139 PR / 805 GT）：按语言 review-pi vs OCR + lite 拆分

数据：2026-12-27 precision 档默认配置 run（`20261227-p-default`）与 OCR v1.14.13 run（`20261227-ocr-v1.14.13`），共同 139 PR / 805 GT，judge deepseek-v4-pro 单轮。离线重算，无重跑。

总体：review-pi 36.1/26.3/30.4 vs OCR 32.7/33.3/33.0（B -2.6pp）；lite 触发 6 / 139 PR。

| 语言 | PR | GT | lite PR | review-pi P/R/B | OCR P/R/B | ΔB(rp−ocr) |
|---|---:|---:|---:|---|---|---:|
| C++ | 24 | 180 | 3 | 26.4/16.7/20.4 | 28.5/30.6/29.5 | -9.1 |
| TypeScript | 19 | 139 | 0 | 36.0/28.8/32.0 | 34.0/42.4/37.8 | -5.8 |
| Go | 16 | 103 | 2 | 47.7/32.0/38.3 | 46.4/35.0/39.9 | -1.6 |
| C | 16 | 92 | 1 | 40.3/30.4/34.7 | 29.1/30.4/29.7 | +5.0 |
| Java | 20 | 91 | 0 | 33.3/24.2/28.0 | 21.3/22.0/21.6 | +6.4 |
| Python | 18 | 70 | 0 | 32.8/31.4/32.1 | 42.6/42.9/42.8 | -10.7 |
| JavaScript | 8 | 60 | 0 | 36.4/20.0/25.8 | 32.3/35.0/33.6 | -7.8 |
| PHP | 5 | 25 | 0 | 50.0/36.0/41.9 | 50.0/20.0/28.6 | +13.3 |
| C# | 8 | 23 | 0 | 58.3/30.4/40.0 | 41.7/21.7/28.6 | +11.4 |
| Rust | 5 | 22 | 0 | 30.4/40.9/34.9 | 33.3/40.9/36.7 | -1.8 |

## lite vs full（全语言合计 + 有 lite 的语言）

| 分组 | PR | GT | review-pi P/R/B | OCR P/R/B |
|---|---:|---:|---|---|
| lite | 6 | 78 | 29.7/30.8/30.2 | 35.4/42.3/38.6 |
| full | 133 | 727 | 37.1/25.9/30.5 | 32.4/32.3/32.4 |

- C++：lite 3 PR/32 GT → RP 13.2/21.9/16.4 vs OCR 23.1/34.4/27.6；full 21 PR/148 GT → RP 33.8/15.5/21.3 vs OCR 30.3/29.7/30.0
- Go：lite 2 PR/25 GT → RP 33.3/20.0/25.0 vs OCR 63.6/32.0/42.6；full 14 PR/78 GT → RP 52.0/35.9/42.5 vs OCR 43.1/35.9/39.2
- C：lite 1 PR/21 GT → RP 57.1/57.1/57.1 vs OCR 41.4/66.7/51.1；full 15 PR/71 GT → RP 31.7/22.5/26.3 vs OCR 22.8/19.7/21.2

## lite PR 明细

| PR | 语言 | 变更行 | 触发 | RP 命/生/覆 | OCR 命/生/覆 |
|---|---|---:|---|---|---|
| ClickHouse__ClickHouse@3eee886 | C++ | 412 | dispatchFiles=31>20 | 1/22/1 | 1/15/1 |
| FreeCAD__FreeCAD@a050e42 | C++ | 862 | dispatchFiles=35>20 | 2/10/4 | 4/11/6 |
| FreeCAD__FreeCAD@eb761fd | C++ | 672 | dispatchFiles=25>20 | 2/6/2 | 4/13/4 |
| lvgl__lvgl@e526b2a | C | 804 | dispatchFiles=34>20 | 12/21/12 | 12/29/14 |
| microsoft__typescript-go@b970689 | Go | 933 | dispatchFiles=29>20 | 3/7/3 | 3/5/4 |
| ollama__ollama@b6002f6 | Go | 64 | dispatchFiles=22>20 | 2/8/2 | 4/6/4 |

lite 触发规则：`limits.lite.mode=auto`，`dispatchFiles > 20` 触发（`minChangedLines=0` 不按行数触发）；lite 跳过 Phase 1–4、只跑 Phase 5/6、固定 1 轮，且用 lite 工具预算（约 48 calls/片 vs fullShard 64）。
