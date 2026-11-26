# 估算：开 coverage repair 能拿回多少（v3 近似）

- 实例：91
- v3（repair on）覆盖 GT：144；M-01（off）覆盖 GT：131；差：13
- 复核：630 请求，送 1461 hunk，覆盖 896，no-issue 849，candidate 160，accepted 47，rejected 198
- 补漏产生的 CR* findings：47；其中命中 GT 9（19.1%），未命中 38，找不到对应生成意见 0
- 有 accepted 的实例 32 个，平均 ΔGT 0.63；无 accepted 的实例，平均 ΔGT -0.12
- 相关：ΔGT ~ accepted 0.205；ΔGT ~ CR 命中 GT 0.137

注意：v3 与 M-01 代码 commit 不同，且 v3 是 repair on + 旧代码；这是上限近似，不是纯 A/B。

| 实例 | v3 覆盖 | off 覆盖 | ΔGT | CR findings | CR 命中 GT | accepted | hunks sent/covered | no-issue |
|---|---:|---:|---:|---:|---:|---:|---|---:|
| immich-app__immich@5f47591 | 2 | 2 | 0 | 3 | 2 | 3 | 79/47 | 44 |
| mpv-player__mpv@dbd327d | 2 | 1 | 1 | 3 | 1 | 3 | 6/3 | 0 |
| cline__cline@d0a8db8 | 8 | 3 | 5 | 2 | 1 | 2 | 12/10 | 8 |
| ollama__ollama@2ed14f2 | 4 | 6 | -2 | 2 | 1 | 2 | 40/22 | 20 |
| ollama__ollama@b6002f6 | 3 | 2 | 1 | 1 | 1 | 1 | 43/31 | 30 |
| unionlabs__union@d840723 | 2 | 2 | 0 | 1 | 1 | 1 | 32/25 | 24 |
| linera-io__linera-protocol@024925d | 1 | 0 | 1 | 1 | 1 | 1 | 12/8 | 7 |
| cline__cline@2195a68 | 3 | 3 | 0 | 1 | 1 | 1 | 3/1 | 0 |
| openai__codex@8c952af | 2 | 2 | 0 | 3 | 0 | 3 | 46/24 | 21 |
| lvgl__lvgl@e526b2a | 5 | 6 | -1 | 3 | 0 | 3 | 58/46 | 43 |
| kestra-io__kestra@0ec45f0 | 1 | 1 | 0 | 2 | 0 | 2 | 5/5 | 3 |
| google-gemini__gemini-cli@d64b61e | 0 | 0 | 0 | 2 | 0 | 2 | 11/2 | 0 |
| timescale__timescaledb@f84194c | 1 | 0 | 1 | 2 | 0 | 2 | 73/20 | 18 |
| gofr-dev__gofr@2c0c099 | 0 | 0 | 0 | 2 | 0 | 2 | 84/66 | 64 |
| gofr-dev__gofr@5e284ae | 2 | 2 | 0 | 2 | 0 | 2 | 11/8 | 6 |
| kestra-io__kestra@3c2a276 | 3 | 0 | 3 | 1 | 0 | 1 | 33/18 | 17 |
| infiniflow__ragflow@2d06022 | 0 | 0 | 0 | 1 | 0 | 1 | 3/3 | 2 |
| FreeCAD__FreeCAD@290bdc7 | 0 | 0 | 0 | 1 | 0 | 1 | 5/4 | 3 |
| immich-app__immich@d38f1f5 | 2 | 1 | 1 | 1 | 0 | 1 | 9/6 | 5 |
| google-gemini__gemini-cli@77ea28a | 5 | 5 | 0 | 1 | 0 | 1 | 29/18 | 17 |