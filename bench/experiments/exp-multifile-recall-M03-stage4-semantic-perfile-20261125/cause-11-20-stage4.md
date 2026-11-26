# Stage 4 · 11–20 归因（coverage + 读取记录）

- 实例：34；metrics：metrics_claude_20261125_chunkmerge_round_2.json

## 总览

- GT 333，覆盖 109（32.7%），漏 224
- hunk：candidate 17.3% / not-reached 82.7%；读文件 89.1%；get_file 2677 次

| 档位 | 实例 | GT | 覆盖 | 漏 | 未读文件 | 行未读 | 读了但 not-reached | candidate 未报 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 6-10 | 13 | 105 | 41.9% | 61 | 0 | 0 | 18 | 43 |
| 11-20 | 17 | 175 | 28.6% | 125 | 4 | 0 | 78 | 43 |
| 21+ | 4 | 53 | 28.3% | 38 | 3 | 0 | 19 | 16 |

## 11–20：漏检 GT 的归属

- 漏检 125 条：未读文件 4（3.2%）；读了但行未覆盖 0（0.0%）；读了但 hunk not-reached 78（62.4%）；hunk candidate 但没报 43（34.4%）。
- candidate hunk GT recall 46.9%（38/81）；not-reached hunk GT recall 12.8%（12/94）。

## 11–20 逐实例

| 实例 | 文件 | GT | 覆盖 | 漏 | 未读文件 | 行未读 | 读了但 not-reached | candidate 未报 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| browser-use__browser-use@aab7b3b | 11 | 1 | 100.0% | 0 | 0 | 0 | 0 | 0 |
| cline__cline@ca7f02b | 18 | 5 | 60.0% | 2 | 1 | 0 | 1 | 0 |
| FreeCAD__FreeCAD@699b45c | 16 | 13 | 61.5% | 5 | 0 | 0 | 5 | 0 |
| google-gemini__gemini-cli@e7ed0a4 | 13 | 1 | 0.0% | 1 | 0 | 0 | 1 | 0 |
| openai__codex@8c952af | 13 | 3 | 0.0% | 3 | 0 | 0 | 3 | 0 |
| elastic__elasticsearch@10d682d | 12 | 5 | 20.0% | 4 | 0 | 0 | 3 | 1 |
| timescale__timescaledb@7148e5c | 14 | 6 | 16.7% | 5 | 0 | 0 | 4 | 1 |
| facebook__react@b045f18 | 11 | 11 | 9.1% | 10 | 2 | 0 | 6 | 2 |
| sveltejs__svelte@44bec4c | 16 | 4 | 25.0% | 3 | 0 | 0 | 1 | 2 |
| immich-app__immich@5f47591 | 13 | 20 | 15.0% | 17 | 0 | 0 | 14 | 3 |
| unionlabs__union@d840723 | 15 | 13 | 38.5% | 8 | 0 | 0 | 5 | 3 |
| keycloak__keycloak@04ad5d5 | 19 | 13 | 30.8% | 9 | 0 | 0 | 5 | 4 |
| mpv-player__mpv@ff45a81 | 14 | 11 | 27.3% | 8 | 0 | 0 | 4 | 4 |
| appwrite__appwrite@710b8bd | 14 | 17 | 29.4% | 12 | 0 | 0 | 7 | 5 |
| langflow-ai__langflow@bcfe6f9 | 19 | 9 | 22.2% | 7 | 0 | 0 | 2 | 5 |
| bluewave-labs__Checkmate@32b54dd | 16 | 25 | 28.0% | 18 | 1 | 0 | 11 | 6 |
| comfyanonymous__ComfyUI@4dcd698 | 13 | 18 | 27.8% | 13 | 0 | 0 | 6 | 7 |
