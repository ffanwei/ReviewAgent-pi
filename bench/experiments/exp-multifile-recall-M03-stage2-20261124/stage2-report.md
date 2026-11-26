# M-03 Stage 2：34 条 group-only vs off

- 新：D:\Project\bench\aacr-bench\evaluation\results\iterF91-multifile34\reviewpi\exp-multifile-recall-M03-stage2-20261124
- 旧：D:\Project\bench\aacr-bench\evaluation\results\iterF91-multifile34\reviewpi\exp-multifile-recall-M03-stage2-off-20261124
- judge 轮数：on 2 / off 3

## 质量

| 运行 | P | R | B | 覆盖 GT | 生成 | 命中 |
|---|---:|---:|---:|---:|---:|---:|
| group-only | 26.6% | 30.6% | **28.5%** | 102.0 | 346.0 | 92.0 |
| M-01 off | 46.1% | 21.5% | **29.3%** | 71.7 | 131.0 | 60.3 |

- ΔB = **-0.9pp**；成对 bootstrap 95% CI -6.0 ~ 4.4pp（5000 次）
- ΔR = 9.1pp；ΔP = -19.5pp

## 分档

| 档位 | 样本 | 新 P/R/B | 旧 P/R/B | ΔB |
|---|---:|---|---|---:|
| 6-10 | 13 | 32.6% / 39.0% / 35.5% | 43.8% / 22.9% / 30.0% | 5.5pp |
| 11-20 | 17 | 23.7% / 23.4% / 23.6% | 46.4% / 21.7% / 29.6% | -6.0pp |
| 21+ | 4 | 23.7% / 37.7% / 29.1% | 50.9% / 18.2% / 26.9% | 2.3pp |

## 机制与成本

| 指标 | group-only | M-01 off | 倍数/备注 |
|---|---:|---:|---|
| 组数 / 均值每组样本 | 136 / 4.00 | 34 / 1.00 | — |
| candidate hunk | 15.8% | — | no-issue 预期 0（repair off） |
| not-reached hunk | 84.2% | — | — |
| 回执覆盖（candidate） | 15.8% | — | 不含 no-issue |
| tools / 文件 | 9.42 | — | — |
| findings / GT | 346 / 333 | — | — |
| 非缓存 token | 6,933,410 | 2,076,404 | 3.34x |
| 总 token（含缓存） | 98,703,650 | 26,665,076 | 3.70x |
| 耗时求和 | 10,815s | 7,257s | 1.49x |

## 与 OCR（34 条子集）

| 运行 | 非缓存 token | 含缓存总 token | 耗时求和 |
|---|---:|---:|---:|
| group-only | 6,933,410 | 98,703,650 | 10,815s |
| OCR | 17,917,129 | 133,376,201 | 11,681s |
| 比例 | 0.39x | 0.74x | 0.93x |

## 逐样本

| 实例 | 档位 | 组数 | 新 P/R/B | 旧 P/R/B | ΔB | token | 秒 |
|---|---|---:|---|---|---:|---:|---:|
| microsoft__typescript-go@b970689 | 21+ | 12 | 21.7% / 40.0% / NaN% | 33.3% / 6.7% / NaN% | NaNpp | 877,399 | 1513 |
| lvgl__lvgl@e526b2a | 21+ | 9 | 30.8% / 42.9% / NaN% | 75.0% / 28.6% / NaN% | NaNpp | 479,396 | 495 |
| ollama__ollama@b6002f6 | 21+ | 7 | 30.8% / 36.4% / NaN% | 66.7% / 24.2% / NaN% | NaNpp | 531,516 | 880 |
| keycloak__keycloak@04ad5d5 | 11-20 | 6 | 18.2% / 30.8% / NaN% | 53.3% / 20.5% / NaN% | NaNpp | 309,795 | 480 |
| gofr-dev__gofr@2c0c099 | 21+ | 6 | 7.1% / 16.7% / NaN% | 0.0% / 0.0% / NaN% | NaNpp | 248,515 | 367 |
| bluewave-labs__Checkmate@32b54dd | 11-20 | 5 | 32.0% / 38.0% / NaN% | 58.3% / 25.3% / NaN% | NaNpp | 216,226 | 327 |
| comfyanonymous__ComfyUI@4dcd698 | 11-20 | 5 | 27.3% / 33.3% / NaN% | 60.0% / 33.3% / NaN% | NaNpp | 236,414 | 352 |
| browser-use__browser-use@aab7b3b | 11-20 | 5 | 14.3% / 100.0% / NaN% | 20.0% / 100.0% / NaN% | NaNpp | 152,277 | 194 |
| comfyanonymous__ComfyUI@0bb6023 | 6-10 | 5 | 66.7% / 100.0% / NaN% | 50.0% / 66.7% / NaN% | NaNpp | 61,111 | 111 |
| cline__cline@ca7f02b | 11-20 | 4 | 20.0% / 40.0% / NaN% | 0.0% / 0.0% / NaN% | NaNpp | 217,016 | 277 |
| immich-app__immich@5f47591 | 11-20 | 4 | 42.9% / 15.0% / NaN% | 66.7% / 10.0% / NaN% | NaNpp | 243,033 | 273 |
| sveltejs__svelte@44bec4c | 11-20 | 4 | 12.5% / 25.0% / NaN% | 0.0% / 0.0% / NaN% | NaNpp | 348,659 | 463 |
| appwrite__appwrite@710b8bd | 11-20 | 4 | 33.3% / 17.6% / NaN% | 66.7% / 11.8% / NaN% | NaNpp | 127,511 | 247 |
| mpv-player__mpv@0b0330f | 6-10 | 4 | 16.7% / 66.7% / NaN% | 33.3% / 66.7% / NaN% | NaNpp | 157,003 | 251 |
| timescale__timescaledb@7148e5c | 11-20 | 4 | 0.0% / 0.0% / NaN% | 0.0% / 0.0% / NaN% | NaNpp | 168,260 | 260 |
| FreeCAD__FreeCAD@699b45c | 11-20 | 4 | 0.0% / 0.0% / NaN% | 100.0% / 46.2% / NaN% | NaNpp | 76,638 | 106 |
| langflow-ai__langflow@bcfe6f9 | 11-20 | 4 | 18.2% / 22.2% / NaN% | 25.0% / 11.1% / NaN% | NaNpp | 225,780 | 447 |
| unionlabs__union@d840723 | 11-20 | 3 | 40.0% / 15.4% / NaN% | 50.0% / 15.4% / NaN% | NaNpp | 180,132 | 213 |
| kestra-io__kestra@3c2a276 | 6-10 | 3 | 35.7% / 22.7% / NaN% | 0.0% / 0.0% / NaN% | NaNpp | 136,756 | 188 |
| openai__codex@8c952af | 11-20 | 3 | 14.3% / 66.7% / NaN% | 33.3% / 44.4% / NaN% | NaNpp | 144,195 | 183 |
| immich-app__immich@d38f1f5 | 6-10 | 3 | 20.6% / 38.5% / NaN% | 100.0% / 7.7% / NaN% | NaNpp | 169,312 | 349 |
| facebook__react@b045f18 | 11-20 | 3 | 37.5% / 13.6% / NaN% | 88.9% / 24.2% / NaN% | NaNpp | 276,139 | 464 |
| elastic__elasticsearch@10d682d | 11-20 | 3 | 22.2% / 40.0% / NaN% | 25.0% / 20.0% / NaN% | NaNpp | 263,780 | 380 |
| gofr-dev__gofr@c1a26ad | 6-10 | 3 | 22.2% / 75.0% / NaN% | 0.0% / 0.0% / NaN% | NaNpp | 102,510 | 174 |
| google-gemini__gemini-cli@e7ed0a4 | 11-20 | 3 | 0.0% / 0.0% / NaN% | 0.0% / 0.0% / NaN% | NaNpp | 129,528 | 150 |
| mpv-player__mpv@ff45a81 | 11-20 | 3 | 28.6% / 18.2% / NaN% | 60.0% / 36.4% / NaN% | NaNpp | 204,577 | 352 |
| ollama__ollama@2ed14f2 | 6-10 | 3 | 50.0% / 40.0% / NaN% | 53.3% / 35.6% / NaN% | NaNpp | 154,023 | 203 |
| google-gemini__gemini-cli@77ea28a | 6-10 | 2 | 46.4% / 34.2% / NaN% | 66.7% / 26.3% / NaN% | NaNpp | 72,870 | 137 |
| alibaba__spring-ai-alibaba@4bc7305 | 6-10 | 2 | 37.5% / 37.5% / NaN% | 100.0% / 12.5% / NaN% | NaNpp | 53,649 | 137 |
| kestra-io__kestra@0ec45f0 | 6-10 | 2 | 10.0% / 16.7% / NaN% | 41.7% / 27.8% / NaN% | NaNpp | 63,109 | 112 |
| kestra-io__kestra@06e7c6e | 6-10 | 2 | 22.2% / 66.7% / NaN% | 28.6% / 66.7% / NaN% | NaNpp | 85,871 | 208 |
| keycloak__keycloak@805c204 | 6-10 | 2 | 75.0% / 25.0% / NaN% | 100.0% / 33.3% / NaN% | NaNpp | 66,580 | 156 |
| immich-app__immich@b7a1255 | 6-10 | 2 | 42.9% / 42.9% / NaN% | 40.0% / 28.6% / NaN% | NaNpp | 67,838 | 167 |
| immich-app__immich@91b3b6a | 6-10 | 2 | 31.3% / 35.7% / NaN% | 0.0% / 0.0% / NaN% | NaNpp | 85,992 | 199 |
