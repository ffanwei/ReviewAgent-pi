# 历史实验 category 分布

## 范围与去重

- evaluation: 有效结果文件 3578，精确重复 302，唯一结果文件 3276，唯一 finding 16291，缺 category 0
- bench: 有效结果文件 742，精确重复 690，唯一结果文件 52，唯一 finding 202，缺 category 0
- 合计唯一 finding：16493

## 总体分布（按七类归一）

| 类别 | 数量 | 占比 |
|---|---:|---:|
| 可靠性 | 9913 | 60.10% |
| 可维护 | 2425 | 14.70% |
| 可测试性 | 1457 | 8.83% |
| 安全 | 781 | 4.74% |
| 性能 | 663 | 4.02% |
| 可读性 | 614 | 3.72% |
| 可移植 | 389 | 2.36% |
| 非规范中文 | 251 | 1.52% |

## 非规范中文原始值

| 原始 category | 数量 |
|---|---:|
| 可维护性 | 194 |
| 兼容性 | 53 |
| 可移植性 | 3 |
| 可用性 | 1 |

## Top 20 实验

| 来源 | 实验 | findings | Top 类别 |
|---|---|---:|---|
| evaluation | aacr_bench_v2/reviewpi/arm2 | 1489 | 可靠性:742 / 可维护:356 / 可读性:143 |
| evaluation | iterF91-108/reviewpi/20261207-p-strict-full108 | 652 | 可靠性:439 / 可维护:60 / 可测试性:60 |
| evaluation | iterF91-108/reviewpi/20261130-thinkingoff-108 | 390 | 可靠性:246 / 可维护:51 / 可测试性:35 |
| evaluation | iterF91-108/reviewpi/20261130-r24-108 | 389 | 可靠性:243 / 可维护:48 / 可测试性:38 |
| evaluation | iterF91-108/reviewpi/20261201-noextra-think-108 | 388 | 可靠性:260 / 可维护:37 / 可测试性:37 |
| evaluation | iterF91-108/reviewpi/20261201-noextra-think-matched-108 | 377 | 可靠性:249 / 可维护:49 / 可测试性:26 |
| evaluation | iterF91-multifile34/reviewpi/exp-multifile-recall-M03-stage3-files4-20261124 | 375 | 可靠性:256 / 可维护:52 / 可测试性:22 |
| evaluation | iterF91-108/reviewpi/20261202-c14-c-large43 | 370 | 可靠性:205 / 可维护:60 / 可测试性:56 |
| evaluation | iterF91-108/reviewpi/20261201-relax-prompt-rest58 | 362 | 可靠性:145 / 可测试性:67 / 可读性:54 |
| evaluation | iterF91-108/reviewpi/20261201-diffonly-108 | 354 | 可靠性:233 / 可测试性:39 / 可维护:28 |
| evaluation | iterF91/reviewpi/exp-multifile-recall-M10-stage1-20261127 | 347 | 可靠性:212 / 可维护:44 / 可测试性:34 |
| evaluation | iterF91-multifile34/reviewpi/exp-multifile-recall-M03-stage2-20261124 | 346 | 可靠性:238 / 可维护:50 / 可测试性:20 |
| evaluation | iterF91-108/reviewpi/20261130-repair-off-108 | 345 | 可靠性:222 / 可维护:49 / 可测试性:22 |
| evaluation | iterF91-108/reviewpi/20261202-c14-recall-small65 | 345 | 可靠性:131 / 可测试性:64 / 可读性:54 |
| evaluation | iterF91/reviewpi/20261129-product-repair | 337 | 可靠性:213 / 可维护:32 / 可测试性:27 |
| evaluation | iterF91-108/reviewpi/20261201-relax-prompt-smoke50 | 324 | 可靠性:142 / 可维护:52 / 可测试性:48 |
| evaluation | iterF91/reviewpi/baseline-f91-v3-20261121 | 320 | 可靠性:200 / 可维护:34 / 可测试性:26 |
| evaluation | iterF91-108/reviewpi/20261202-c14-c2-large43 | 314 | 可靠性:186 / 可维护:50 / 可测试性:43 |
| evaluation | iterF91-108/reviewpi/20261201-recall-ocr-lang-smoke50 | 313 | 可靠性:127 / 可维护:56 / 可测试性:55 |
| evaluation | iterF91-multifile34/reviewpi/exp-multifile-recall-M03-stage4-20261125 | 306 | 可靠性:199 / 可维护:46 / 可测试性:22 |
