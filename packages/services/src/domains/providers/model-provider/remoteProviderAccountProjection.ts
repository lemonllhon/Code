import { normalizeProviderAuthChannelId } from "@lcode/shared/provider-auth-identity";
import type {
  ProviderAccountView,
  ProviderAuthorization,
  ProviderRoutingStatusSummary,
} from "@lcode/shared";
import type { ProviderAccountRelayService } from "./providerAccountRelay.js";

export function defaultRemoteRoutingDiagnostics(): ProviderRoutingStatusSummary {
  return {
    requestedStrategy: "reliable-first",
    effectiveStrategy: "reliable-first",
    activeReservations: 0,
    coolingCount: 0,
    blockedCount: 0,
    asOf: Date.now(),
  };
}

function isMissingRemoveChannelAccountsMethod(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("Method not found: removeChannelAccounts");
}

/** 优先走宿主原子渠道删除；若远端连接的是尚未支持该方法的旧版桌面宿主，则逐账号退化删除。 */
export async function removeRemoteChannelAccounts(
  service: ProviderAccountRelayService,
  channelId: string,
  wireChannelId: string,
): Promise<ProviderAccountView> {
  if (service.removeChannelAccounts) {
    try {
      return projectCanonicalView(await service.removeChannelAccounts(wireChannelId));
    } catch (error) {
      // ProxyChannel.toService 对任意可选方法都会返回代理函数，旧版宿主会抛出 Method not found。
      if (!isMissingRemoveChannelAccountsMethod(error)) throw error;
    }
  }
  const canonical = normalizeProviderAuthChannelId(channelId);
  let latestView = projectCanonicalView(await service.getView());
  const targetIds = latestView.accounts
    .filter((account) => normalizeProviderAuthChannelId(account.channelId) === canonical)
    .map((account) => account.connectionId);
  for (const id of targetIds) {
    latestView = projectCanonicalView(await service.removeAccount(id));
  }
  return latestView;
}

export function projectCanonicalAuthorization(view: ProviderAuthorization): ProviderAuthorization {
  const channelId = normalizeProviderAuthChannelId(view.channelId);
  return channelId === view.channelId ? view : { ...view, channelId };
}

/** 仅投影 owner 已发布的公开事实；同一连接和渠道去重时以新名称条目为准。 */
export function projectCanonicalView(view: ProviderAccountView): ProviderAccountView {
  if (view.canManageOAuthPlugins) view = { ...view, canManageOAuthPlugins: false };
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
