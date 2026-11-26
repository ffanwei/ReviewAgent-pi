# Stage 4 · 11–20 归因（coverage + 读取记录）

- 实例：34；metrics：metrics_claude_20261124_145315_round_3.json

## 总览

- GT 333，覆盖 73（21.9%），漏 260
- hunk：candidate 8.7% / not-reached 91.3%；读文件 46.3%；get_file 537 次

| 档位 | 实例 | GT | 覆盖 | 漏 | 未读文件 | 行未读 | 读了但 not-reached | candidate 未报 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 6-10 | 13 | 105 | 22.9% | 81 | 3 | 7 | 47 | 24 |
| 11-20 | 17 | 175 | 22.3% | 136 | 43 | 10 | 61 | 22 |
| 21+ | 4 | 53 | 18.9% | 43 | 14 | 8 | 13 | 8 |

## 11–20：漏检 GT 的归属

- 漏检 136 条：未读文件 43（31.6%）；读了但行未覆盖 10（7.4%）；读了但 hunk not-reached 61（44.9%）；hunk candidate 但没报 22（16.2%）。
- candidate hunk GT recall 55.4%（31/56）；not-reached hunk GT recall 6.7%（8/119）。

## 11–20 逐实例

| 实例 | 文件 | GT | 覆盖 | 漏 | 未读文件 | 行未读 | 读了但 not-reached | candidate 未报 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cline__cline@ca7f02b | 18 | 5 | 0.0% | 5 | 2 | 0 | 3 | 0 |
| immich-app__immich@5f47591 | 13 | 20 | 10.0% | 18 | 4 | 3 | 11 | 0 |
| openai__codex@8c952af | 13 | 3 | 66.7% | 1 | 0 | 0 | 1 | 0 |
| browser-use__browser-use@aab7b3b | 11 | 1 | 100.0% | 0 | 0 | 0 | 0 | 0 |
| google-gemini__gemini-cli@e7ed0a4 | 13 | 1 | 0.0% | 1 | 0 | 1 | 0 | 0 |
| FreeCAD__FreeCAD@699b45c | 16 | 13 | 46.2% | 7 | 4 | 0 | 3 | 0 |
| sveltejs__svelte@44bec4c | 16 | 4 | 0.0% | 4 | 1 | 0 | 2 | 1 |
| appwrite__appwrite@710b8bd | 14 | 17 | 11.8% | 15 | 7 | 2 | 5 | 1 |
| facebook__react@b045f18 | 11 | 11 | 27.3% | 8 | 3 | 1 | 3 | 1 |
| elastic__elasticsearch@10d682d | 12 | 5 | 20.0% | 4 | 0 | 1 | 2 | 1 |
| keycloak__keycloak@04ad5d5 | 19 | 13 | 15.4% | 11 | 8 | 0 | 2 | 1 |
| timescale__timescaledb@7148e5c | 14 | 6 | 0.0% | 6 | 3 | 0 | 2 | 1 |
| bluewave-labs__Checkmate@32b54dd | 16 | 25 | 28.0% | 18 | 5 | 0 | 11 | 2 |
| unionlabs__union@d840723 | 15 | 13 | 15.4% | 11 | 3 | 1 | 4 | 3 |
| langflow-ai__langflow@bcfe6f9 | 19 | 9 | 11.1% | 8 | 2 | 0 | 3 | 3 |
| comfyanonymous__ComfyUI@4dcd698 | 13 | 18 | 33.3% | 12 | 1 | 0 | 7 | 4 |
| mpv-player__mpv@ff45a81 | 14 | 11 | 36.4% | 7 | 0 | 1 | 2 | 4 |
