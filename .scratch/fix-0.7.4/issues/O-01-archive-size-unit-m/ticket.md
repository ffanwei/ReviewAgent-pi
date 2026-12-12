# O-01 · `limits.archive` 大小改用 M 单位（整数默认 MiB）

- Status: proposed
- Branch: `fix/0.7.4`
- Created: 2026-12-12
- Priority: P3（优化，不是缺陷）
- Area: `shared/config-limits.ts`、`shared/config-schema.ts`、`PiAgent.example.jsonc`、配置文档
- 类型：配置易用性优化；不改检视行为、不改内部字节口径

## 背景

规则包大小目前必须写字节，缺省 8 MiB / 64 MiB：

```jsonc
"limits": {
  "archive": {
    "maxArchiveBytes": 8388608,        // 8 MiB，写成 8 位数字
    "maxTotalUncompressed": 67108864   // 64 MiB
  }
}
```

七位 / 八位数字容易数错，也不直观。用户决定：**整数直接按 M（MiB）解释**，
并把缺省值调整为**压缩包 100、解压后 200**。

## 目标

- `maxArchiveBytes: 100` 表示 **100 MiB**，且作为**缺省值**（不写该键时生效）；
- `maxTotalUncompressed: 200` 表示 **200 MiB**，且作为**缺省值**；
- 解析后内部仍换算成字节（`100 * 1024 * 1024` / `200 * 1024 * 1024`），
  `RuleSkillLimits` 及其下游（`stat.size` 比较、zip 审计）不变；
- `maxEntries`（个）与 `maxCompressionRatio`（倍率）不参与本次单位变更；
- 示例配置与文档同步改为 `100` / `200`。

## 关键决策 / 待确认

1. **旧字节配置怎么办**（必须写清，避免静默放大 100 万倍）：
   - 推荐：把校验上限收紧到 M 量级（例如 `maxArchiveBytes` 1…4096、`maxTotalUncompressed` 1…65536），
     旧的 `8388608` 会因越界 **fail fast**，错误文案明确提示「该键现在以 MiB 为单位」；
   - 备选：值 ≥ 1 MiB 且能被 1 MiB 整除时按旧字节解释并告警（兼容但歧义）；
   - 不做：静默按 M 解释导致 8388608 MiB。
2. **是否同时接受带单位字符串**（`"8MiB"` / `"512KiB"`）：本次未要求，默认不做；
   若做，需定义 KB/MB 是 1024 还是 1000 进制（建议只接受 `KiB/MiB/GiB`）。
3. **错误文案**：越界 / 非整数必须带单位与示例，不能让用户猜。

## 影响面

- 仅配置解析与文档；`limits.archive` 两个键；
- 现有配置若写字节值，升级后会拒跑（预期行为，需在发布说明里写迁移）；
- `rule-skill.test.ts` 直接构造 `RuleSkillLimits`（内部字节），不受影响；
- `config.test.ts` 的缺省断言需同步（`64` → 内部 `64 * 1024 * 1024`）。

## 验收

- [ ] 缺省（不写键）：内部 `maxArchiveBytes` = 104,857,600（100 MiB）、`maxTotalUncompressed` = 209,715,200（200 MiB）；
- [ ] `"maxArchiveBytes": 100` → 内部 104,857,600；`"maxTotalUncompressed": 200` → 209,715,200；
- [ ] 越界 / 非整数 / 旧字节值 → fail fast，错误含 `MiB` 与允许范围；
- [ ] 示例配置、使用手册、运行手册中的两个键改为 `100` / `200` 并注明 MiB；
- [ ] 解析单测覆盖：缺省值、正常值、边界、旧字节值拒绝、错误文案；
- [ ] `pnpm test` / `typecheck` / `build` 通过；
- [ ] 发布说明写明「`limits.archive` 单位变更 + 缺省调整为 100/200 MiB，旧字节配置需除以 1,048,576」。

## 默认值落点

- `shared/config-limits.ts` 的 `DEFAULT_LIMITS.archive`：`100 * 1024 * 1024` / `200 * 1024 * 1024`
  （配置里不写这两个键时走这里）；
- `knowledge/rule-skill.ts` 的 `DEFAULT_RULE_SKILL_LIMITS` 是库内缺省（不传 `limits` 时用），
  建议一并改成 100/200 MiB，避免「配置文件缺省」和「库缺省」两个口径；
- 内部一律字节，配置文件里的整数只是 MiB 的缩写。

## 范围说明

0.7.4 跟踪清单的「不做」包含「新配置面 / 默认行为调整」。本项属于配置语义变更，
需要按例外登记后再进入 0.7.4；否则顺延到 0.7.5。
