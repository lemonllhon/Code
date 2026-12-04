import { normalizeProviderAuthChannelId } from "@lcode/shared/provider-auth-identity";
import type { ProviderAccountView, ProviderAuthorization } from "@lcode/shared";

export function projectCanonicalAuthorization(view: ProviderAuthorization): ProviderAuthorization {
  const channelId = normalizeProviderAuthChannelId(view.channelId);
  return channelId === view.channelId ? view : { ...view, channelId };
}

/** 仅投影 owner 已发布的公开事实；同一连接和渠道去重时以新名称条目为准。 */
export function projectCanonicalView(view: ProviderAccountView): ProviderAccountView {
  if (
    !view.channels.some((channel) => channel.id === "agy-cli") &&
    !view.accounts.some((account) => account.channelId === "agy-cli")
  )
    return view;
  const channels = new Map<string, ProviderAccountView["channels"][number]>();
  for (const channel of view.channels) {
    const id = normalizeProviderAuthChannelId(channel.id);
    if (!channels.has(id) || id === channel.id)
      channels.set(id, id === channel.id ? channel : { ...channel, id, name: "Antigravity CLI" });
  }
  const accounts = new Map<string, ProviderAccountView["accounts"][number]>();
  for (const account of view.accounts) {
    const channelId = normalizeProviderAuthChannelId(account.channelId);
    if (!accounts.has(account.connectionId) || channelId === account.channelId)
      accounts.set(
        account.connectionId,
        channelId === account.channelId ? account : { ...account, channelId },
      );
  }
  return { ...view, channels: [...channels.values()], accounts: [...accounts.values()] };
}
