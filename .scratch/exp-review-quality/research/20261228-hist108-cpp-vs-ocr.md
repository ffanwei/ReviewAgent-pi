# 为什么历史 108 的 C++ 与 OCR 差距不大（离线）

- 旧 108 C++（14 PR / 80 GT，v2 参考意见）：repair_on 31.1/23.8/26.9 (gen 45, hit 14, cov 19, gt 80)；repair_off 33.3/26.2/29.4 (gen 42, hit 14, cov 21, gt 80)；OCR 24.7/30.0/27.1 (gen 73, hit 18, cov 24, gt 80)
- 旧 C++ repair_on 的 audit 归因：主检视 11/36 命中，覆盖 11 GT；补漏 3/9 命中，覆盖 8 GT：FreeCAD__FreeCAD@39c5968 CR001 hit=False matched=0；FreeCAD__FreeCAD@39c5968 CR004 hit=True matched=1；FreeCAD__FreeCAD@699b45c CR001 hit=True matched=6；bitcoin__bitcoin@e98c51f CR001 hit=False matched=0；ClickHouse__ClickHouse@40a4654 CR004 hit=False matched=0；ClickHouse__ClickHouse@d67628c CR002 hit=False matched=0；ClickHouse__ClickHouse@d67628c CR003 hit=False matched=0；ClickHouse__ClickHouse@f9987c8 CR001 hit=True matched=1；opencv__opencv@79afad9 CR003 hit=False matched=0
- 旧 108 C++ 14 条的变更行数中位数 99，最大 498（全为中小 PR）。

| v2.1 runnable C++ 分组 | PR | GT | review-pi | OCR |
|---|---:|---:|---|---|
| 全部 24 PR | 24 | 180 | 26.4/16.7/20.4 (gen 106, hit 28, cov 30, gt 180) | 28.5/30.6/29.5 (gen 158, hit 45, cov 55, gt 180) |
| 旧 108 已有的 14 PR（同 PR 新口径） | 14 | 75 | 36.1/17.3/23.4 (gen 36, hit 13, cov 13, gt 75) | 20.0/25.3/22.4 (gen 65, hit 13, cov 19, gt 75) |
| v2.1 新增的 10 PR | 10 | 105 | 21.4/16.2/18.4 (gen 70, hit 15, cov 17, gt 105) | 34.4/34.3/34.3 (gen 93, hit 32, cov 36, gt 105) |
| 　其中大 PR 6 条（≥300 行） | 6 | 93 | 16.7/12.9/14.5 (gen 60, hit 10, cov 12, gt 93) | 30.1/31.2/30.6 (gen 83, hit 25, cov 29, gt 93) |
| 　其中小 PR 4 条 | 4 | 12 | 50.0/41.7/45.5 (gen 10, hit 5, cov 5, gt 12) | 70.0/58.3/63.6 (gen 10, hit 7, cov 7, gt 12) |

- 同 14 个 PR 在旧 108 口径（v2 GT）：review-pi 31.1/23.8/26.9 (gen 45, hit 14, cov 19, gt 80)；OCR 24.7/30.0/27.1 (gen 73, hit 18, cov 24, gt 80)
- v2.1 C++ 各 PR 明细：

| PR | 变更行 | 组 | GT | RP 命/生/覆 | OCR 命/生/覆 |
|---|---:|---|---:|---|---|
| FreeCAD__FreeCAD@a050e42 | 862 | big6 | 13 | 2/10/4 | 4/11/6 |
| FreeCAD__FreeCAD@870d7f5 | 776 | big6 | 28 | 3/13/3 | 5/17/5 |
| FreeCAD__FreeCAD@e596925 | 725 | big6 | 21 | 0/0/0 | 8/21/10 |
| FreeCAD__FreeCAD@eb761fd | 672 | big6 | 13 | 2/6/2 | 4/13/4 |
| ClickHouse__ClickHouse@3143520 | 531 | big6 | 12 | 2/9/2 | 3/6/3 |
| ClickHouse__ClickHouse@40a4654 | 498 | shared14 | 9 | 0/5/0 | 0/16/0 |
| ClickHouse__ClickHouse@3eee886 | 412 | big6 | 6 | 1/22/1 | 1/15/1 |
| opencv__opencv@79afad9 | 307 | shared14 | 14 | 4/9/4 | 3/9/3 |
| FreeCAD__FreeCAD@39c5968 | 306 | shared14 | 3 | 0/0/0 | 1/1/1 |
| bitcoin__bitcoin@e98c51f | 254 | shared14 | 2 | 0/2/0 | 1/3/1 |
| ClickHouse__ClickHouse@36ea28a | 204 | shared14 | 2 | 1/1/1 | 1/1/1 |
| electron__electron@c486457 | 190 | shared14 | 3 | 0/1/0 | 0/1/0 |
| ClickHouse__ClickHouse@f9d51fa | 166 | small4 | 4 | 2/2/2 | 2/3/2 |
| bitcoin__bitcoin@4ba2e48 | 135 | small4 | 1 | 1/3/1 | 1/2/1 |
| ClickHouse__ClickHouse@79224f2 | 99 | shared14 | 3 | 2/3/2 | 1/2/1 |
| FreeCAD__FreeCAD@290bdc7 | 98 | shared14 | 6 | 2/4/2 | 1/5/1 |
| electron__electron@2cc5656 | 82 | shared14 | 7 | 2/3/2 | 3/6/3 |
| FreeCAD__FreeCAD@ec3da2e | 80 | small4 | 3 | 1/4/1 | 2/3/2 |
| ClickHouse__ClickHouse@f9987c8 | 76 | shared14 | 3 | 0/1/0 | 0/5/0 |
| ClickHouse__ClickHouse@d67628c | 71 | shared14 | 2 | 0/2/0 | 0/9/0 |
| electron__electron@6084595 | 64 | shared14 | 4 | 0/2/0 | 0/4/0 |
| FreeCAD__FreeCAD@699b45c | 56 | shared14 | 13 | 2/3/2 | 2/2/8 |
| bitcoin__bitcoin@724546e | 34 | small4 | 4 | 1/1/1 | 2/2/2 |
| opencv__opencv@e3e45c8 | 11 | shared14 | 4 | 0/0/0 | 0/1/0 |

## v2.1 C++ 参考意见所在 hunk 的检视状态

| 分组 | ? | candidate | cause:budget | cause:no-signal | cause:output-truncated | not-reached | not_in_diff |
|---|---|---|---|---|---|---|---|
| big6 | 2 | 29 | 15 | 26 | 21 | 62 | 0 |
| shared14 | 1 | 33 | 0 | 40 | 0 | 40 | 1 |
| small4 | 0 | 9 | 0 | 3 | 0 | 3 | 0 |

## 这 6 条大 C++ PR 在旧 v2 review-pi arm2 里的状态

- ClickHouse__ClickHouse@3143520: {'status': 'skipped', 'skip_reason': 'diff-too-large'}
- ClickHouse__ClickHouse@3eee886: {'status': 'failed', 'skip_reason': None}
- FreeCAD__FreeCAD@870d7f5: {'status': 'skipped', 'skip_reason': 'diff-too-large'}
- FreeCAD__FreeCAD@a050e42: {'status': 'skipped', 'skip_reason': 'diff-too-large'}
- FreeCAD__FreeCAD@e596925: {'status': 'skipped', 'skip_reason': 'diff-too-large'}
- FreeCAD__FreeCAD@eb761fd: {'status': 'skipped', 'skip_reason': 'diff-too-large'}
