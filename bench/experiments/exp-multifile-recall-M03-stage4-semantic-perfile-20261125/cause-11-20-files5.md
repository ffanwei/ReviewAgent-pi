# Stage 4 · 11–20 归因（coverage + 读取记录）

- 实例：34；metrics：metrics_claude_20261124_160034_round_2.json

## 总览

- GT 333，覆盖 101（30.3%），漏 232
- hunk：candidate 15.8% / not-reached 84.2%；读文件 88.0%；get_file 2417 次

| 档位 | 实例 | GT | 覆盖 | 漏 | 未读文件 | 行未读 | 读了但 not-reached | candidate 未报 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 6-10 | 13 | 105 | 38.1% | 65 | 0 | 1 | 27 | 37 |
| 11-20 | 17 | 175 | 23.4% | 134 | 8 | 1 | 83 | 42 |
| 21+ | 4 | 53 | 37.7% | 33 | 1 | 1 | 23 | 8 |

## 11–20：漏检 GT 的归属

- 漏检 134 条：未读文件 8（6.0%）；读了但行未覆盖 1（0.7%）；读了但 hunk not-reached 83（61.9%）；hunk candidate 但没报 42（31.3%）。
- candidate hunk GT recall 46.2%（36/78）；not-reached hunk GT recall 5.2%（5/97）。

## 11–20 逐实例

| 实例 | 文件 | GT | 覆盖 | 漏 | 未读文件 | 行未读 | 读了但 not-reached | candidate 未报 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| cline__cline@ca7f02b | 18 | 5 | 40.0% | 3 | 0 | 0 | 3 | 0 |
| openai__codex@8c952af | 13 | 3 | 66.7% | 1 | 0 | 0 | 1 | 0 |
| sveltejs__svelte@44bec4c | 16 | 4 | 25.0% | 3 | 0 | 0 | 3 | 0 |
| browser-use__browser-use@aab7b3b | 11 | 1 | 100.0% | 0 | 0 | 0 | 0 | 0 |
| google-gemini__gemini-cli@e7ed0a4 | 13 | 1 | 0.0% | 1 | 0 | 1 | 0 | 0 |
| FreeCAD__FreeCAD@699b45c | 16 | 13 | 0.0% | 13 | 3 | 0 | 10 | 0 |
| facebook__react@b045f18 | 11 | 11 | 18.2% | 9 | 0 | 0 | 8 | 1 |
| elastic__elasticsearch@10d682d | 12 | 5 | 40.0% | 3 | 0 | 0 | 2 | 1 |
| timescale__timescaledb@7148e5c | 14 | 6 | 0.0% | 6 | 0 | 0 | 4 | 2 |
| immich-app__immich@5f47591 | 13 | 20 | 15.0% | 17 | 0 | 0 | 14 | 3 |
| appwrite__appwrite@710b8bd | 14 | 17 | 17.6% | 14 | 5 | 0 | 5 | 4 |
| langflow-ai__langflow@bcfe6f9 | 19 | 9 | 22.2% | 7 | 0 | 0 | 3 | 4 |
| unionlabs__union@d840723 | 15 | 13 | 15.4% | 11 | 0 | 0 | 6 | 5 |
| keycloak__keycloak@04ad5d5 | 19 | 13 | 30.8% | 9 | 0 | 0 | 4 | 5 |
| mpv-player__mpv@ff45a81 | 14 | 11 | 18.2% | 9 | 0 | 0 | 4 | 5 |
| bluewave-labs__Checkmate@32b54dd | 16 | 25 | 36.0% | 16 | 0 | 0 | 10 | 6 |
| comfyanonymous__ComfyUI@4dcd698 | 13 | 18 | 33.3% | 12 | 0 | 0 | 6 | 6 |
