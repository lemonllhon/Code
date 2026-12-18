# X01：用量统计增强（分模型 TTFT P50/P90、7×24 热力图、大小写归一化、未来时间戳保护、额度紧迫度排序）+ 零原文 Canvas AI 编程日报/小票 PNG 分享卡

- **关联记录**：[upstream-absorption-2026-12-18-candidates.md](upstream-absorption-2026-12-18-candidates.md)（`X01`）
- **状态**：实施中（2026-12-18）

## 1. 目标与边界

1. **模型 ID 大小写归一化**：
   - 在 `@lcode/shared` 的 `usage-model-aliases.ts` 新增 `normalizeUsageModelIdKey(id)`，并在 `usageModelName` 与 `projectAppUsageAliases` 支持大小写不敏感匹配与归并（保持空别名且无重复时零拷贝返回原对象）。
   - 在 `usage-query.ts` 与 `provider-usage-query.ts` 仅读投影聚合阶段按 `lower(trim(model_id))` 归并 `Claude-Sonnet-4` 与 `claude-sonnet-4` 等大小写变体，不改原始账本。
2. **未来时间戳保护**：
   - 在 `usage-analytics-query.ts` 提供 `clampUsageTimestamp(ts, now)`（允许 60s 时钟微偏，超出则钳位到 `now`），同时在 `usage.ts` 写入入口和 `usage-query.ts`（含 `queryTaskUsage`）/ `provider-usage-query.ts` 查询入口做防护，防止异常系统时钟污染连续活跃天数与 30 天保留清理。
3. **分模型 TTFT P50 / P90 与 7×24 活跃时段热力图**：
   - 复用 SQLite `model_usage.time_to_first_token_ms`（零表结构迁移），在 `usage-analytics-query.ts` 计算分模型 nearest-rank `ttftP50Ms` / `ttftP90Ms` 以及 7 星期 × 24 小时活跃矩阵 `hourlyActivity`。
   - 以向后兼容的可选字段扩展 `AppUsageSnapshot` / `ProviderUsageMetrics` / `AppUsageQueryResult`，并在 `AppUsagePanel` 与 `ProviderUsageDetails` 中展示 `UsageHourlyHeatmap` 与分模型首字延迟 P50/P90。
4. **额度紧迫度排序**：
   - 新增纯模块 `packages/ui/src/features/settings/providers/hooks/quotaUrgencySort.ts`（不改动已满 400 行的 `providerQuotaSummary.ts`）：按「已耗尽/报错 → 登录即将过期 → 剩余比例最低 → 重置最近」排序账号卡、额度窗口和 API Key 额度卡，接入 `ProviderUsageViews.tsx`、`ProviderQuotaCard.tsx` 与 `ApiProviderQuotaSection.tsx`。
5. **零原文纯 Canvas AI 编程日报 / 小票 PNG 分享卡**：
   - 新增 `packages/ui/src/features/settings/usage-stats/codingDailyShareCard.ts` 与 `CodingDailyShareDialog.tsx`，挂载于 `AppUsagePanel.tsx` 顶栏。
   - **严格零泄漏白名单**：仅消费周期标签、日期、总 Token、会话/轮次、活跃与连击天数、缓存命中率、平均/P50 TTFT、高峰时段、前 3 个经白名单字符集净化的模型名与 24 小时柱状分布；绝不接受、读取或绘制任何提示词原文、工作区路径、文件名、邮箱、账号名、connectionId 或 API Key。
   - 支持「日报卡（深色编辑风）」与「小票风（热敏纸收据风）」双主题，前端纯 Canvas 2D 本地绘制并导出 PNG，零外发请求。

## 2. 验收场景

1. `Claude-Sonnet-4` 与 `claude-sonnet-4` 归并为一个模型统计项；未来 +10 天写入记录被钳位且不破坏连续活跃天数；`queryTaskUsage` 排除未来异常行。
2. 分模型 TTFT P50/P90（如 `[100, 200, 300, 400, 900]` -> P50=`300`, P90=`900`）与 7×24 活跃矩阵计算精确。
3. 额度紧迫度排序将 `error` / `expired` / 低余量项排在最前。
4. 分享卡白名单投影与 Canvas 渲染对注入了路径、邮箱、密钥的模型名/外部字段零泄漏，且支持日报卡与小票双模式导出 PNG。
