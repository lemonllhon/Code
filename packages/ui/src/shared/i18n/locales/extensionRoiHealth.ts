export const extensionRoiHealthZhCN: Record<string, string> = {
  "settings.skills.roi.autoBudget": "自动注入提示词开销约 {tokens} tokens",
  "settings.skills.roi.idleAutoCount": "其中 {count} 个技能近 30 天零调用",
  "settings.skills.roi.switchIdleToManual": "闲置技能切换为手动",
  "settings.skills.roi.switching": "切换中…",
  "settings.skills.roi.usedSummary": "显式 {explicit} · 读取 {inferred}",
  "settings.skills.roi.zeroUseTokenCost": "30天 0 调用 · ~{tokens} tok",
  "settings.mcp.idle.banner": "{count} 个已启用 MCP 服务已超过 30 天未调用（可保留配置一键停用）",
  "settings.mcp.idle.disableAll": "停用闲置服务",
  "settings.mcp.idle.disabling": "停用中…",
  "settings.mcp.idle.days": "闲置 {days} 天",
  "model.health.healthy": "近 24h 正常（成功率 {rate}%，{calls} 次调用）",
  "model.health.degraded": "近 24h 波动/限流（成功率 {rate}%，限流 {rateLimited} 次）",
  "model.health.unhealthy": "近 24h 异常偏高（成功率 {rate}%，{calls} 次调用）",
  "model.health.cooldown": "当前存在冷却中的账号/模型",
  "model.health.ttft": " · 平均首字 {ms}ms",
};

export const extensionRoiHealthEnUS: Record<string, string> = {
  "settings.skills.roi.autoBudget": "Auto system-prompt overhead ~{tokens} tokens",
  "settings.skills.roi.idleAutoCount": "{count} unused in the last 30 days",
  "settings.skills.roi.switchIdleToManual": "Switch idle to manual",
  "settings.skills.roi.switching": "Switching…",
  "settings.skills.roi.usedSummary": "Skill {explicit} · Read {inferred}",
  "settings.skills.roi.zeroUseTokenCost": "0 uses (30d) · ~{tokens} tok",
  "settings.mcp.idle.banner":
    "{count} enabled MCP server(s) have had no calls for 30+ days (config kept if disabled)",
  "settings.mcp.idle.disableAll": "Disable idle servers",
  "settings.mcp.idle.disabling": "Disabling…",
  "settings.mcp.idle.days": "Idle {days}d",
  "model.health.healthy": "Healthy over 24h ({rate}% ok across {calls} calls)",
  "model.health.degraded":
    "Degraded / rate-limited over 24h ({rate}% ok, {rateLimited} rate limits)",
  "model.health.unhealthy": "Elevated errors over 24h ({rate}% ok across {calls} calls)",
  "model.health.cooldown": "Active account/model cooldown",
  "model.health.ttft": " · avg TTFT {ms}ms",
};
