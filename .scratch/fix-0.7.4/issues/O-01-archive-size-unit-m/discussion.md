# O-01 讨论归档

> 只增不改历史结论；结论变化写新日期段。

## 2026-12-12 · 登记

- 用户决定：`limits.archive` 的两个字节键改为**整数默认按 M（MiB）**解释，
  例如 `maxArchiveBytes: 8` = 8 MiB；归为优化项，不是缺陷。
- 动机：字节写法是 7–8 位数字，容易数错；M 写法与配置里其它人类可读数值一致。
- 已确认的口径：
  1. 只改**配置文件**的输入语义；内部 `RuleSkillLimits` 仍是字节，检视行为不变；
  2. `maxEntries` / `maxCompressionRatio` 不改；
  3. 示例与文档同步改成 `8` / `64`，并注明 MiB。
- 未决：
  1. 旧字节配置的迁移方式（推荐靠收紧上限 fail fast，并在错误里提示单位变更）；
  2. 是否额外接受 `"8MiB"` 这类字符串（本次未要求，默认不做）。
- 排期：0.7.4 清单的「不做新配置面」仍适用，需按例外登记后才能进 0.7.4，
  否则放 0.7.5。

## 2026-12-12 · 缺省值确定

- 用户确定缺省值：**压缩包 100、解压后 200**，单位 MiB。
  - `limits.archive.maxArchiveBytes` 缺省 = `100`（内部 104,857,600 字节）；
  - `limits.archive.maxTotalUncompressed` 缺省 = `200`（内部 209,715,200 字节）。
- 配置文件不写这两个键时也按 100/200 生效；`shared/config-limits.ts` 的
  `DEFAULT_LIMITS.archive` 同步调整。
- `knowledge/rule-skill.ts` 的库内缺省 `DEFAULT_RULE_SKILL_LIMITS` 建议一并对齐，
  避免「配置缺省」和「库缺省」两套数字；内部仍是字节。
- 校验范围维持 M 量级（如 `maxArchiveBytes` 1…4096、`maxTotalUncompressed` 1…65536），
  保证 100/200 合法、旧字节值 8388608 / 67108864 越界 fail fast。

## 2026-12-12 · 缺省值改为 200 / 400

- 用户改口径：缺省**压缩包 200、解压后 400**（MiB），覆盖上节的 100/200。
- 实现按 200/400 落地；校验范围不变（`maxArchiveBytes` 1…4096、`maxTotalUncompressed` 1…65536）。
- 库内缺省 `DEFAULT_RULE_SKILL_LIMITS` 同步为 200/400 MiB 的字节值，配置缺省与库缺省保持同源。
