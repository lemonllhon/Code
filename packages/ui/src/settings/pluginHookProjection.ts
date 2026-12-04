import type { Hook, LCodeAvailablePluginSummary, LCodePluginInfo } from "@lcode/shared";
import { canonicalizeLCodePluginId } from "@lcode/shared";
import type { WorkspaceHookReviewRequestPayload } from "@lcode/shared/lcode-protocol-v4";
import type { HookScope, PluginHookRow } from "@/settings/HooksList.js";
import { isUserVisiblePluginId, resolvePluginDisplayName } from "@/settings/pluginStoreListing.js";

export function isEditableHook(hook: Hook): boolean {
  return hook.editable ?? (!hook.location || hook.location.source === "zcode");
}

export function isReadOnlyLCodeHook(hook: Hook): boolean {
  return hook.editable === false && (hook.location?.source ?? "zcode") === "zcode";
}

export function isInCompatibilitySection(hook: Hook): boolean {
  return !isEditableHook(hook) && !isReadOnlyLCodeHook(hook);
}

/**
 * 解析「最新 review binding」对应的 scope 切换目标。
 */
export function resolveLatestReviewScopeTarget(
  bindings: Record<
    string,
    {
      request: { interactionId: string; createdAt: number; workspaceIdentity?: string };
      workspacePath: string;
    }
  >,
  workspaceTabs: readonly { workspacePath: string; workspaceIdentity?: string }[],
): { interactionId: string; scopeKey: string } | null {
  let latest: {
    interactionId: string;
    createdAt: number;
    workspaceIdentity?: string;
    workspacePath: string;
  } | null = null;
  for (const binding of Object.values(bindings)) {
    if (!latest || binding.request.createdAt > latest.createdAt) {
      latest = {
        interactionId: binding.request.interactionId,
        createdAt: binding.request.createdAt,
        workspaceIdentity: binding.request.workspaceIdentity,
        workspacePath: binding.workspacePath,
      };
    }
  }
  if (!latest) return null;
  const scopeKeyOf = (tab: { workspacePath: string; workspaceIdentity?: string }) =>
    tab.workspaceIdentity?.trim() || tab.workspacePath;
  const identity = latest.workspaceIdentity?.trim();
  const tab = identity
    ? workspaceTabs.find((candidate) => scopeKeyOf(candidate) === identity)
    : workspaceTabs.find((candidate) => candidate.workspacePath === latest!.workspacePath);
  return tab ? { interactionId: latest.interactionId, scopeKey: scopeKeyOf(tab) } : null;
}

/**
 * 基于当前已对齐 target 与 configScope 的 plugins 投影构建插件 Hook 行。
 * 修复依据：
 * 1. 过滤隐藏插件、未物化（missing）插件与未启用插件，与 Skills/Commands 口径一致；
 * 2. plugins/list(configScope) 本身已按 User/Workspace 返回生效集合，不再以 installedPlugins.scope
 *    反过滤导致商店安装插件在 Workspace 下消失或内置插件被打上“作用域未知”徽章。
 */
export function buildScopedPluginHookRows(params: {
  plugins: readonly Pick<
    LCodePluginInfo,
    "enabled" | "hookDetails" | "id" | "name" | "packageStatus"
  >[];
  availablePlugins: readonly LCodeAvailablePluginSummary[];
  scope: HookScope;
}): PluginHookRow[] {
  const expectedScope = params.scope === "project" ? "workspace" : "user";
  const listingById = new Map(
    params.availablePlugins.map((plugin) => [canonicalizeLCodePluginId(plugin.id), plugin.listing]),
  );
  return params.plugins
    .filter(
      (plugin) =>
        plugin.enabled && plugin.packageStatus !== "missing" && isUserVisiblePluginId(plugin.id),
    )
    .flatMap((plugin) => {
      const canonicalId = canonicalizeLCodePluginId(plugin.id);
      return (plugin.hookDetails ?? []).map((detail) => ({
        detail,
        pluginEnabled: plugin.enabled,
        pluginId: canonicalId,
        pluginName: plugin.name,
        pluginScope: expectedScope,
        pluginIconItem: {
          name: plugin.name,
          listing: listingById.get(canonicalId),
        },
      }));
    });
}

/**
 * 将实时会话审核 binding 中的 trustState 覆盖合并到静态 hooks 列表中，
 * 避免会话中刚通过或撤销信任后设置页仍停留在旧快照。
 */
export function mergeLiveWorkspaceHookTrustStates(
  hooks: readonly Hook[],
  reviewBindings: Record<
    string,
    { request: WorkspaceHookReviewRequestPayload; workspacePath: string }
  >,
  workspacePath: string | null | undefined,
  workspaceIdentity: string | undefined,
): Hook[] {
  const targetKey = workspaceIdentity?.trim() || workspacePath?.trim() || "";
  if (!targetKey) return [...hooks];
  const matchingBindings = Object.values(reviewBindings)
    .filter((binding) => {
      const bindingId = binding.request.workspaceIdentity?.trim();
      if (bindingId) return bindingId === targetKey;
      return !workspaceIdentity?.trim() && binding.workspacePath === workspacePath;
    })
    .sort((left, right) => right.request.createdAt - left.request.createdAt);
  const latestRequest = matchingBindings[0]?.request;
  if (!latestRequest) return [...hooks];
  const liveByReviewItemId = new Map(
    latestRequest.items.map((item) => [item.reviewItemId, item] as const),
  );
  return hooks.map((hook) => {
    const wh = hook.workspaceHook;
    if (!wh || wh.bundleDigest !== latestRequest.bundleDigest) return hook;
    const liveItem = liveByReviewItemId.get(wh.reviewItemId);
    if (!liveItem || liveItem.trustState === wh.trustState) return hook;
    return {
      ...hook,
      workspaceHook: {
        ...wh,
        trustState: liveItem.trustState,
      },
    };
  });
}

export function hookMatchesQuery(hook: Hook, normalizedQuery: string): boolean {
  if (!normalizedQuery) return true;
  return [
    hook.event,
    hook.type,
    hook.matcher,
    hook.command,
    ...(hook.args ?? []),
    hook.location?.directoryPath,
  ].some((value) => value?.toLowerCase().includes(normalizedQuery));
}

export function pluginHookMatchesQuery(
  hook: PluginHookRow,
  normalizedQuery: string,
  locale: string,
): boolean {
  if (!normalizedQuery) return true;
  const displayName = hook.pluginIconItem
    ? resolvePluginDisplayName(hook.pluginIconItem, locale)
    : hook.pluginName;
  return [
    hook.pluginName,
    displayName,
    hook.detail.event,
    hook.detail.type,
    hook.detail.matcher,
    hook.detail.command,
    ...(hook.detail.args ?? []),
    hook.detail.sourcePath,
  ].some((value) => value?.toLowerCase().includes(normalizedQuery));
}
