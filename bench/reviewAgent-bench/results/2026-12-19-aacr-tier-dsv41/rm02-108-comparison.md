# AACR-Bench v2 · 108 整体汇总（RM-02 历史 vs 本次三档对照 · tencent 路由）

> 108 = 主集 39（`iterF91-108-c14def.jsonl`）+ 小集 69（`iterF91-108-small69.jsonl`，含 21+ 的 4 条）。
> 判分口径：仅 `deepseek-v4-pro` 单判官（thinking disabled / 8k），单轮文件级语义匹配，读 `reviews_all.json`。
> 历史 RM-02：生成 `deepseek-v4.1-flash`（裸名 = 火山路由），主集 3 reps × small69 1 rep 组合后取均值；precision/balanced/recall 三臂 skip=false，precision-skip 臂 skip=true。
> 本次：生成 `tencent/deepseek-v4.1-flash`（腾讯路由，`stripModelPrefix=false`），skip=true，1 rep，三臂只差 `reviewPriority.mr`。
> 因此：本次 **precision（skip）** 与历史 **precision-skip** 同 skip 口径；其余跨臂对照含 skip 与路由两个差异维度。

| 实验 | P | R | B | 生成意见 | 覆盖 GT / 总 GT |
|---|---:|---:|---:|---:|---:|
| RM-02 precision（4.1-flash·noskip·3 reps） | 35.0 | 29.5 | 32.0 | 515 | 200 / 676 |
| RM-02 balanced（4.1-flash·noskip·3 reps） | 33.8 | 35.4 | 34.6 | 633 | 239 / 676 |
| RM-02 recall（4.1-flash·noskip·3 reps） | 26.5 | 39.2 | 31.6 | 906 | 265 / 676 |
| RM-02 precision-skip（4.1-flash·skip·3 reps） | 42.0 | 28.3 | 33.8 | 420 | 191 / 676 |
| **本次 precision（tencent·skip·1 rep）** | **40.4** | **28.0** | **33.0** | **436** | **189 / 676** |
| **本次 balanced（tencent·skip·1 rep）** | **38.3** | **34.2** | **36.1** | **548** | **231 / 676** |
| **本次 recall（tencent·skip·1 rep）** | **33.5** | **37.6** | **35.4** | **693** | **254 / 676** |

## 本次三臂分桶（参考）

| 臂 | 数据集 | findings | P | R | B |
|---|---|---:|---:|---:|---:|
| precision | main | 225 | 37.8 | 27.0 | 31.5 |
| precision | small69 | 211 | 43.1 | 29.0 | 34.7 |
| precision | 21plus | 39 | 41.0 | 30.2 | 34.8 |
| balanced | main | 280 | 36.4 | 32.8 | 34.5 |
| balanced | small69 | 268 | 40.3 | 35.5 | 37.7 |
| balanced | 21plus | 47 | 31.9 | 32.1 | 32.0 |
| recall | main | 366 | 32.5 | 39.0 | 35.5 |
| recall | small69 | 327 | 34.6 | 36.1 | 35.3 |
| recall | 21plus | 58 | 36.2 | 43.4 | 39.5 |

## 读法

- 同口径对照（都 skip=true）：本次 precision P 40.4 / R 28.0 / B 33.0 vs 历史 precision-skip P 42.0 / R 28.3 / B 33.8 —— 同量级，B −0.8pp；findings 436 vs 420（+3.8%）。
- 三档内部排序（本次，同条件）：B：balanced 36.1 > recall 35.4 > precision 33.0；R：recall 37.6 > balanced 34.2 > precision 28.0；P：precision 40.4 > balanced 38.3 > recall 33.5。
- 路由差异（tencent vs 火山）：tencent 侧 findings 密度更低（如 recall 693 vs 历史 906，−23%）——同向抬 P 压 R；但 1 rep vs 3 reps、skip 维度也不同，不能当严格结论。
- 单 rep / 单判官，存在采样与判官方差；后续可用 `--eval-rounds 3` 追加轮次（见 summary.md runbook）。
