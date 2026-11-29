# M-09 讨论归档

## 2026-11-27 · 开票：Stage 0 回放 M-08 的 no-issue

- M-08 已证明 Phase 5 自证 no-issue 不可靠：142/158 判 no-issue，19 个含 GT，埋掉 25/69 的 GT。
- 下一步不是再让主模型判一次，而是独立证伪：在写账本前，让另一个模型检查 no-issue 的 reason/evidence 是否真的成立。
- 先做 Stage 0，零 review 成本：从 M-08 审计/请求历史还原 142 条 no-issue，逐条喂给独立证伪器，测 catch rate / false alarm。
- 判定：catch ≥50% 且 false alarm ≤15% → 进 M-09 Stage 1 10 条 smoke；catch <30% → 收口。
- 参考：M-08 证据在 `bench/experiments/exp-multifile-recall-M08-stage1-20261127/`。

## 2026-11-27 · Stage 0 结果：hunk-only 证伪器无法区分

- 142 条 no-issue；19 条所在 hunk 含 GT，且 19 条全部埋掉 GT。
- verdict：safe 38 / unsafe 6 / insufficient 86 / error 12。
- 严格 unsafe：抓到 3/19（15.8%），误判 3/123（2.4%）；但 3 条“抓到”的标的都不是 GT 关注点：  
  - React key 的 GT vs 证伪器说 `config` 空值；  
  - regex 前导 `/` 的 GT vs 证伪器说尾部 `-_.`；  
  - migration 日志/每连接执行的 GT vs 证伪器说异常被吞。  
  所以严格口径不是“抓住 GT”，只是在同一 hunk 找到了别的问题。
- 宽口径（unsafe + insufficient + error）：抓到 16/19，但误判 88/123（71.5%）；insufficient 占 60.6%，等于“几乎全部拒绝”，不是可用安全门。
- 12 条回包不可解析（8.5%）。
- 根因：hunk-only 看不到方法后续/调用方/默认值，只能大量 `insufficient`；要能判断就得给仓库/工具，等于再做一次检视，成本与 M-08 同级，且仍受 hunk 级检出限制。
- 结论：**No-Go，M-09 DROPPED**；不做 Stage 1，也不做工具版证伪器。no-issue 验证器路线收口。
