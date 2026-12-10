/** 仅兼容已发布的 CLI 渠道名称；旧 HTTP antigravity 不属于该迁移。 */
export function normalizeProviderAuthChannelId(channelId: string): string {
  return channelId === "agy-cli" ? "antigravity-cli" : channelId;
}

/** 调用者须先尊重显式存在的自定义 API Provider，不能凭名字覆盖其身份。 */
export function normalizeOAuthProviderId(providerId: string): string {
  return providerId === "oauth:agy-cli" ? "oauth:antigravity-cli" : providerId;
}
