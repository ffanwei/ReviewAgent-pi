# RQ-09（H9）数据与工装噪声、testFiles.skip 口径

- 来源：CRB 根因分析 §6/§9 H9
- 假设：官方数据/工装存在少量噪声与配置取舍，影响指标边界；需要在结论中明确标注，避免误读。
- 证据：官方 offline 数据 `getsentry/sentry#92393`（spans buffer diff）4 条 golden 实为 `OptimizedCursorPaginator`（来自 sentry-greptile#1 的改写），4/173（2.3%）不可达；step2 抽取丢 10/7/12 条 findings（~2–3%，≈1 条潜在 TP/臂，如 cal10967 createEvent）；testFiles.skip=true 每臂丢 101 个测试文件，GT 分析显示 11 条 golden（6.4%，含 4 条 test_gap）位于测试文件；三臂合并 46/173 golden 未命中，recall 上限估计 83–90%。
- 验证：在分析报告/脚本中标注不可达 golden 与口径；评估 testFiles.skip=false 对 F2 的净影响（历史 filtered-B 去 test 意见仅 +1.5pp all P / +0.3 F2）；必要时向数据方反馈 92393。
- 验收：口径说明文档 + 可选 skip 对照数据。
