# ST-02 · Skill 会话放宽 50 分钟 + 生产高峰 Overlay

**状态**：DOING（2026-12-18）
**ADR**：[ADR-0154](../../../../docs/adr/0154-skill-session-timeout-default-3000s.md)
**讨论**：[discussion.md](discussion.md)

## 目标

生产高峰期批量任务失败（模型超时 + 重试超时）的稳定性修复：

1. **skill 会话超时放宽**：缺省 20 min → 50 min（唯一代码改动）；
2. **单请求级高峰放宽**：生产配置 Overlay（本文档），全部不动缺省；
3. **砍掉**「2 小时墙」机器：jobHardMs / 提前终止 / 通知上报 / not-reached 状态 / 终态计数——MR 已有等价存量（mrHard abortAt 110 min、分片即时上报 ADR-0045、not-reached 空意见 ADR-0119），REPO 任务级不限时（现状）。

## 改动面（验收口径）

| 项 | 内容 |
|---|---|
| 代码 | `DEFAULT_LIMITS.timeouts.skillPassMs` 1_200_000 → 3_000_000（config-limits.ts:560）；模板 / example / config.test 同步；删死常量 `SKILL_PASS_TIMEOUT_MS`（skill-pass.ts:51，无人引用） |
| 文档 | 使用手册模板、运行手册（数值 + 删常量表行）、规则 Skill 编写指南（10 min 过期口径 → 50 min）、ADR-0154、ADR README 索引（含 0153 补记） |
| 零改动（锁死） | `groupMaxMs` 60 min（REPO 单组口径）、`mrHardMs` 7200 s（abortAt 110 min）、`reviewTurnMs`、`groupAttempts`、MR 全链路收尾机器 |
| 验收 | 全量测试 + typecheck + build；模板逐字节同源断言继续覆盖；不做真实模型回归（上限值变更，正常会话行为不变） |

## 生产高峰 Overlay（全部不动缺省，按需套用）

```jsonc
{
  "limits": {
    "timeouts": {
      "reviewTurnMs": 300000,          // 180 s → 300 s：高峰首 token 延迟
      "oneShotMs": 600000              // 300 s → 600 s：收尾总结单请求
    },
    "retry": {
      "reviewTurnAttempts": 4,         // 3 → 4
      "maxRetryAfterMs": 120000        // 30 s → 120 s：接受网关长 Retry-After
    },
    "repoScan": {
      "timeouts": { "reviewTurnMs": 180000 },  // repo fast 档 90 s → 180 s
      "split": { "shardEstimateMs": 3600000 }  // 见下方可选行说明（键在 limits.split）
    }
  }
}
```

说明：`shardEstimateMs` 实际键为 `limits.split.shardEstimateMs`（缺省 25 min）。50 min 会话下派发截止（abortAt − 估时）若仍按 25 min 推算，85 min 后派发的片 110 min 必被 abort（token 浪费、not-reached 诚实上报）；抬到 60 min 让派发停在 50 min。现有配置不变式（`mrHardMs > mrWrapUpMs + shardEstimateMs`）仍满足。

### 可选逃生阀（按判据人工启用，刻意不做自动调参）

```jsonc
{ "limits": { "repoScan": { "groupMaxMs": 7200000 } } }   // REPO 组硬限 1 h → 2 h
```

**启用判据**（运维规则，非代码）：job.json 里 `failed` 组中 error 含 `hard timeout` 占比 ≥ 10%，或连续多次任务 exit 2 且失败原因以组硬超时为主 → 生产 config 加对应一行，下次任务生效。观测信号已齐：exit 0/2/1（run.ts:946）、job.json 每组 status+error、B-01 运行统计文件、逐组进度行。

### 高峰档 profile（时间维度的降并发，运维侧调度）

高峰时段（模型慢）可整体套用低并发档：`limits.repoScan.groupConcurrency`（已有键，缺省 5 → 高峰 2–3）+ `limits.split.concurrency` 调低 + 上述超时放宽；夜间恢复高速档。**仓内不做动态并发**（候选见 ST-03）。
