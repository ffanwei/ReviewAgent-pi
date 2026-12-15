# RM-02 汇总（自动生成）

多数口径：instance + comment 下标对齐，≥2/3 判官 file_semantic_match 记为命中；P/R/B 与单判官 summary 定义对齐。

## 主集 39（3 reps）

| 臂 | rep | 判官 | P | R | B | 生成意见 | covered | 成本(M token) |
|---|---|---|---:|---:|---:|---:|---:|---:|
| precision | rep1 | deepseek-v4-pro | 34.7 | 29.0 | 31.6 | 274 | 99 | — |
| precision | rep1 | MiniMax-M3.1-Flash | 36.1 | 30.2 | 32.9 | 274 | 103 | — |
| precision | rep1 | qwen3.8-flash | 35.0 | 29.6 | 32.1 | 274 | 101 | — |
| **precision** | **rep1** | **2/3 多数** | **35.4** | **29.6** | **32.3** | 274 | 101 | 54.5 |
| precision | rep2 | deepseek-v4-pro | 35.6 | 30.8 | 33.0 | 267 | 105 | — |
| precision | rep2 | MiniMax-M3.1-Flash | 37.1 | 32.0 | 34.4 | 267 | 109 | — |
| precision | rep2 | qwen3.8-flash | 34.5 | 31.7 | 33.0 | 267 | 108 | — |
| **precision** | **rep2** | **2/3 多数** | **35.2** | **31.1** | **33.0** | 267 | 106 | 43.9 |
| precision | rep3 | deepseek-v4-pro | 32.0 | 26.1 | 28.8 | 253 | 89 | — |
| precision | rep3 | MiniMax-M3.1-Flash | 32.8 | 27.3 | 29.8 | 253 | 93 | — |
| precision | rep3 | qwen3.8-flash | 33.6 | 27.9 | 30.5 | 253 | 95 | — |
| **precision** | **rep3** | **2/3 多数** | **32.0** | **26.4** | **28.9** | 253 | 90 | 47.3 |
| balanced | rep1 | deepseek-v4-pro | 31.8 | 33.4 | 32.6 | 333 | 114 | — |
| balanced | rep1 | MiniMax-M3.1-Flash | 30.6 | 32.6 | 31.6 | 333 | 111 | — |
| balanced | rep1 | qwen3.8-flash | 30.9 | 32.6 | 31.7 | 333 | 111 | — |
| **balanced** | **rep1** | **2/3 多数** | **30.3** | **32.3** | **31.3** | 333 | 110 | 48.7 |
| balanced | rep2 | deepseek-v4-pro | 33.2 | 34.9 | 34.0 | 334 | 119 | — |
| balanced | rep2 | MiniMax-M3.1-Flash | 31.7 | 34.6 | 33.1 | 334 | 118 | — |
| balanced | rep2 | qwen3.8-flash | 31.4 | 34.0 | 32.6 | 334 | 116 | — |
| **balanced** | **rep2** | **2/3 多数** | **32.3** | **34.6** | **33.4** | 334 | 118 | 50.1 |
| balanced | rep3 | deepseek-v4-pro | 30.6 | 34.6 | 32.5 | 333 | 118 | — |
| balanced | rep3 | MiniMax-M3.1-Flash | 31.2 | 34.9 | 32.9 | 333 | 119 | — |
| balanced | rep3 | qwen3.8-flash | 31.2 | 34.6 | 32.8 | 333 | 118 | — |
| **balanced** | **rep3** | **2/3 多数** | **31.5** | **35.2** | **33.3** | 333 | 120 | 46.0 |
| recall | rep1 | deepseek-v4-pro | 26.2 | 38.7 | 31.2 | 461 | 132 | — |
| recall | rep1 | MiniMax-M3.1-Flash | 26.5 | 39.6 | 31.8 | 461 | 135 | — |
| recall | rep1 | qwen3.8-flash | 25.4 | 39.6 | 30.9 | 461 | 135 | — |
| **recall** | **rep1** | **2/3 多数** | **26.2** | **39.6** | **31.6** | 461 | 135 | 44.4 |
| recall | rep2 | deepseek-v4-pro | 24.2 | 40.2 | 30.2 | 500 | 137 | — |
| recall | rep2 | MiniMax-M3.1-Flash | 23.0 | 39.0 | 28.9 | 500 | 133 | — |
| recall | rep2 | qwen3.8-flash | 24.0 | 39.6 | 29.9 | 500 | 135 | — |
| **recall** | **rep2** | **2/3 多数** | **23.4** | **38.7** | **29.2** | 500 | 132 | 45.7 |
| recall | rep3 | deepseek-v4-pro | 25.1 | 40.5 | 31.0 | 483 | 138 | — |
| recall | rep3 | MiniMax-M3.1-Flash | 25.9 | 41.9 | 32.0 | 483 | 143 | — |
| recall | rep3 | qwen3.8-flash | 25.5 | 41.6 | 31.6 | 483 | 142 | — |
| **recall** | **rep3** | **2/3 多数** | **25.5** | **41.6** | **31.6** | 483 | 142 | 43.3 |
| combo | rep1 | deepseek-v4-pro | 25.4 | 39.0 | 30.8 | 480 | 133 | — |
| combo | rep1 | MiniMax-M3.1-Flash | 25.6 | 40.8 | 31.5 | 480 | 139 | — |
| combo | rep1 | qwen3.8-flash | 26.0 | 41.1 | 31.9 | 480 | 140 | — |
| **combo** | **rep1** | **2/3 多数** | **25.4** | **40.2** | **31.1** | 480 | 137 | 48.9 |
| combo | rep2 | deepseek-v4-pro | 24.4 | 37.8 | 29.7 | 472 | 129 | — |
| combo | rep2 | MiniMax-M3.1-Flash | 24.2 | 38.4 | 29.7 | 472 | 131 | — |
| combo | rep2 | qwen3.8-flash | 24.8 | 38.4 | 30.1 | 472 | 131 | — |
| **combo** | **rep2** | **2/3 多数** | **24.6** | **38.4** | **30.0** | 472 | 131 | 45.7 |
| combo | rep3 | deepseek-v4-pro | 27.6 | 39.3 | 32.4 | 463 | 134 | — |
| combo | rep3 | MiniMax-M3.1-Flash | 25.5 | 39.3 | 30.9 | 463 | 134 | — |
| combo | rep3 | qwen3.8-flash | 26.3 | 40.5 | 31.9 | 463 | 138 | — |
| **combo** | **rep3** | **2/3 多数** | **25.3** | **38.7** | **30.6** | 463 | 132 | 47.4 |
| precision-skip | rep1 | deepseek-v4-pro | 38.5 | 25.8 | 30.9 | 213 | 88 | — |
| precision-skip | rep1 | MiniMax-M3.1-Flash | 39.0 | 26.7 | 31.7 | 213 | 91 | — |
| precision-skip | rep1 | qwen3.8-flash | 38.0 | 26.7 | 31.4 | 213 | 91 | — |
| **precision-skip** | **rep1** | **2/3 多数** | **39.4** | **26.7** | **31.8** | 213 | 91 | 37.2 |
| precision-skip | rep2 | deepseek-v4-pro | 40.7 | 27.3 | 32.7 | 216 | 93 | — |
| precision-skip | rep2 | MiniMax-M3.1-Flash | 38.9 | 27.3 | 32.1 | 216 | 93 | — |
| precision-skip | rep2 | qwen3.8-flash | 41.2 | 28.4 | 33.6 | 216 | 97 | — |
| **precision-skip** | **rep2** | **2/3 多数** | **40.7** | **28.2** | **33.3** | 216 | 96 | 37.5 |
| precision-skip | rep3 | deepseek-v4-pro | 39.3 | 27.0 | 32.0 | 219 | 92 | — |
| precision-skip | rep3 | MiniMax-M3.1-Flash | 37.0 | 26.1 | 30.6 | 219 | 89 | — |
| precision-skip | rep3 | qwen3.8-flash | 38.8 | 28.7 | 33.0 | 219 | 98 | — |
| **precision-skip** | **rep3** | **2/3 多数** | **38.4** | **26.4** | **31.3** | 219 | 90 | 36.5 |

### 主集 39（3 reps） · 均值与 Δ（多数口径）

| 臂 | reps | P | R | B | ΔP | ΔR | ΔB | 成本(M token/rep) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| precision | 3 | 34.2 | 29.0 | 31.4 | 0.0 | 0.0 | 0.0 | 48.57 |
| balanced | 3 | 31.4 | 34.0 | 32.7 | -2.8 | 5.0 | 1.3 | 48.28 |
| recall | 3 | 25.0 | 40.0 | 30.8 | -9.2 | 10.9 | -0.6 | 44.46 |
| combo | 3 | 25.1 | 39.1 | 30.6 | -9.1 | 10.1 | -0.8 | 47.35 |
| precision-skip | 3 | 39.5 | 27.1 | 32.1 | 5.3 | -2.0 | 0.7 | 37.04 |

## 小集 69（1 rep，exploratory）

| 臂 | rep | 判官 | P | R | B | 生成意见 | covered | 成本(M token) |
|---|---|---|---:|---:|---:|---:|---:|---:|
| precision | rep1 | deepseek-v4-pro | 36.0 | 30.4 | 33.0 | 250 | 102 | — |
| precision | rep1 | MiniMax-M3.1-Flash | 36.4 | 31.0 | 33.5 | 250 | 104 | — |
| precision | rep1 | qwen3.8-flash | 36.4 | 31.3 | 33.7 | 250 | 105 | — |
| **precision** | **rep1** | **2/3 多数** | **36.0** | **31.3** | **33.5** | 250 | 105 | 44.1 |
| balanced | rep1 | deepseek-v4-pro | 36.0 | 36.4 | 36.2 | 300 | 122 | — |
| balanced | rep1 | MiniMax-M3.1-Flash | 34.7 | 35.2 | 34.9 | 300 | 118 | — |
| balanced | rep1 | qwen3.8-flash | 33.3 | 33.7 | 33.5 | 300 | 113 | — |
| **balanced** | **rep1** | **2/3 多数** | **34.7** | **35.2** | **34.9** | 300 | 118 | 36.7 |
| recall | rep1 | deepseek-v4-pro | 28.0 | 38.5 | 32.4 | 425 | 129 | — |
| recall | rep1 | MiniMax-M3.1-Flash | 28.2 | 39.1 | 32.8 | 425 | 131 | — |
| recall | rep1 | qwen3.8-flash | 28.2 | 38.8 | 32.7 | 425 | 130 | — |
| **recall** | **rep1** | **2/3 多数** | **27.8** | **38.2** | **32.2** | 425 | 128 | 34.0 |
| combo | rep1 | deepseek-v4-pro | 30.0 | 42.7 | 35.2 | 430 | 143 | — |
| combo | rep1 | MiniMax-M3.1-Flash | 29.1 | 42.4 | 34.5 | 430 | 142 | — |
| combo | rep1 | qwen3.8-flash | 29.1 | 42.4 | 34.5 | 430 | 142 | — |
| **combo** | **rep1** | **2/3 多数** | **28.4** | **41.8** | **33.8** | 430 | 140 | 37.6 |
| precision-skip | rep1 | deepseek-v4-pro | 44.6 | 29.9 | 35.8 | 204 | 100 | — |
| precision-skip | rep1 | MiniMax-M3.1-Flash | 43.1 | 29.9 | 35.3 | 204 | 100 | — |
| precision-skip | rep1 | qwen3.8-flash | 42.6 | 29.6 | 34.9 | 204 | 99 | — |
| **precision-skip** | **rep1** | **2/3 多数** | **42.2** | **29.0** | **34.3** | 204 | 97 | 42.0 |

### 小集 69（1 rep，exploratory） · 均值与 Δ（多数口径）

| 臂 | reps | P | R | B | ΔP | ΔR | ΔB | 成本(M token/rep) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| precision | 1 | 36.0 | 31.3 | 33.5 | 0.0 | 0.0 | 0.0 | 44.08 |
| balanced | 1 | 34.7 | 35.2 | 34.9 | -1.3 | 3.9 | 1.4 | 36.69 |
| recall | 1 | 27.8 | 38.2 | 32.2 | -8.2 | 6.9 | -1.4 | 34.00 |
| combo | 1 | 28.4 | 41.8 | 33.8 | -7.6 | 10.4 | 0.3 | 37.55 |
| precision-skip | 1 | 42.2 | 29.0 | 34.3 | 6.2 | -2.4 | 0.8 | 41.98 |

## 21+ 文件（1 rep，exploratory）

| 臂 | rep | 判官 | P | R | B | 生成意见 | covered | 成本(M token) |
|---|---|---|---:|---:|---:|---:|---:|---:|
| precision | rep1 | deepseek-v4-pro | 32.1 | 34.0 | 33.0 | 53 | 18 | — |
| precision | rep1 | MiniMax-M3.1-Flash | 32.1 | 34.0 | 33.0 | 53 | 18 | — |
| precision | rep1 | qwen3.8-flash | 35.8 | 37.7 | 36.7 | 53 | 20 | — |
| **precision** | **rep1** | **2/3 多数** | **32.1** | **34.0** | **33.0** | 53 | 18 | 14.9 |
| balanced | rep1 | deepseek-v4-pro | 29.0 | 39.6 | 33.5 | 69 | 21 | — |
| balanced | rep1 | MiniMax-M3.1-Flash | 31.9 | 43.4 | 36.8 | 69 | 23 | — |
| balanced | rep1 | qwen3.8-flash | 30.4 | 41.5 | 35.1 | 69 | 22 | — |
| **balanced** | **rep1** | **2/3 多数** | **30.4** | **41.5** | **35.1** | 69 | 22 | 13.0 |
| recall | rep1 | deepseek-v4-pro | 26.4 | 45.3 | 33.4 | 87 | 24 | — |
| recall | rep1 | MiniMax-M3.1-Flash | 28.7 | 52.8 | 37.2 | 87 | 28 | — |
| recall | rep1 | qwen3.8-flash | 28.7 | 52.8 | 37.2 | 87 | 28 | — |
| **recall** | **rep1** | **2/3 多数** | **28.7** | **52.8** | **37.2** | 87 | 28 | 12.5 |
| combo | rep1 | deepseek-v4-pro | 28.1 | 54.7 | 37.1 | 96 | 29 | — |
| combo | rep1 | MiniMax-M3.1-Flash | 28.1 | 56.6 | 37.6 | 96 | 30 | — |
| combo | rep1 | qwen3.8-flash | 28.1 | 56.6 | 37.6 | 96 | 30 | — |
| **combo** | **rep1** | **2/3 多数** | **28.1** | **56.6** | **37.6** | 96 | 30 | 13.2 |
| precision-skip | rep1 | deepseek-v4-pro | 40.4 | 37.7 | 39.0 | 47 | 20 | — |
| precision-skip | rep1 | MiniMax-M3.1-Flash | 40.4 | 37.7 | 39.0 | 47 | 20 | — |
| precision-skip | rep1 | qwen3.8-flash | 40.4 | 37.7 | 39.0 | 47 | 20 | — |
| **precision-skip** | **rep1** | **2/3 多数** | **40.4** | **37.7** | **39.0** | 47 | 20 | 11.3 |

### 21+ 文件（1 rep，exploratory） · 均值与 Δ（多数口径）

| 臂 | reps | P | R | B | ΔP | ΔR | ΔB | 成本(M token/rep) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| precision | 1 | 32.1 | 34.0 | 33.0 | 0.0 | 0.0 | 0.0 | 14.88 |
| balanced | 1 | 30.4 | 41.5 | 35.1 | -1.6 | 7.5 | 2.1 | 13.00 |
| recall | 1 | 28.7 | 52.8 | 37.2 | -3.3 | 18.9 | 4.2 | 12.50 |
| combo | 1 | 28.1 | 56.6 | 37.6 | -4.0 | 22.6 | 4.6 | 13.21 |
| precision-skip | 1 | 40.4 | 37.7 | 39.0 | 8.4 | 3.8 | 6.0 | 11.27 |

