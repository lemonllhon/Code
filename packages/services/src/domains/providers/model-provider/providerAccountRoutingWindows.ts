import type { AuthModel } from "@lcode/provider-node";
import type { RoutingWindow } from "@lcode/provider";
import type { ProviderAccountQuotaWindow } from "@lcode/shared";
import type { ProviderAccountQuotas } from "./providerAccountQuotas.js";

function codexRateLimitAllowed(
  channel: string,
  cached: ReturnType<ProviderAccountQuotas["peek"]>,
  now: number,
): boolean | undefined {
  const value = cached?.value;
  // 旧周期、失败回显或部分结果都不能给当前账号授权，也不能延续上个周期的拒绝。
  if (
    channel !== "codex" ||
    !value ||
    value.status !== "ready" ||
    value.stale ||
    value.partial ||
    value.windows.some((w) => w.kind === "rate" && w.resetAt && Date.parse(w.resetAt) <= now)
  )
    return;
  return value.rateLimitAllowed;
}

/** 原额度 owner 的只读投影；不保存额外读数、借记或恢复状态。 */
export function providerAccountRoutingWindows(
  channel: string,
  connectionId: string,
  model: AuthModel,
  cached: ReturnType<ProviderAccountQuotas["peek"]>,
  demands: Record<string, number>,
  now: number,
) {
  // ZCode bucket 使用小写模型名；沿驱动同一规则匹配，避免漏掉实际限额。
  const matchesModel = (id: string) =>
    id === model.id ||
    ((channel === "zai" || channel === "bigmodel") && id.toLowerCase() === model.id.toLowerCase());
  const sources = (cached?.value.windows ?? []).filter(
    (window) =>
      (!window.modelId || matchesModel(window.modelId)) &&
      (!window.includedModelIds || window.includedModelIds.some(matchesModel)) &&
      !window.excludedModelIds?.some(matchesModel) &&
      !(
        channel === "copilot" &&
        (window.id === "completions" ||
          (window.id === "premium_interactions" &&
            model.billing?.kind === "multiplier" &&
            model.billing.multiplier === 0 &&
            (!model.billing.validUntil || Date.parse(model.billing.validUntil) > now)))
      ),
  );
  return projectAccountWindows(channel, connectionId, sources, cached, demands, now);
}

export function projectAccountWindows(
  channel: string,
  connectionId: string,
  sources: ProviderAccountQuotaWindow[],
  cached: ReturnType<ProviderAccountQuotas["peek"]>,
  demands: Record<string, number>,
  now: number,
) {
  const rateLimitAllowed = codexRateLimitAllowed(channel, cached, now);
  const windows: RoutingWindow[] = sources.map((window) => {
    const sharedPool =
      (window.scope === "organization" || window.scope === "shared") && window.quotaPoolId;
    const resourceId = JSON.stringify([
      channel,
      sharedPool ? window.scope : "account",
      sharedPool || connectionId,
      window.id,
      window.unit ?? null,
    ]);
    if (window.unit === "requests") demands[resourceId] = 1;
    const resetAt = window.resetAt ? Date.parse(window.resetAt) : undefined;
    const wholeBalanceExpiring =
      !window.expiresAt &&
      window.expiringAt &&
      window.expiringAmount !== undefined &&
      window.expiringAmount > 0 &&
      window.remaining !== undefined &&
      window.expiringAmount === window.remaining;
    const expiresAt = window.expiresAt
      ? Date.parse(window.expiresAt)
      : wholeBalanceExpiring
        ? Date.parse(window.expiringAt!)
        : undefined;
    return {
      resourceId,
      shared: Boolean(sharedPool),
      instanceId:
        window.instanceId ??
        (window.resetMode === "fixed" ? window.resetAt : undefined) ??
        "unverified-period",
      stableId: window.stableId ?? !/^window-|^group-|^bucket-/u.test(window.id),
      resetMode: window.resetMode ?? "unknown",
      revision: cached!.revision,
      kind:
        window.unlimited ||
        window.id === "reset-credits" ||
        // 只旁置与明确允许相冲突的满额百分比。原始读数仍用于展示和临界刷新。
        (rateLimitAllowed === true && window.kind === "rate" && window.usedPercent === 100)
          ? "informational"
          : (window.kind ?? (wholeBalanceExpiring ? "expiring-balance" : "unknown")),
      quality:
        cached!.value.stale || (resetAt !== undefined && resetAt <= now)
          ? "stale"
          : (window.quality ?? (cached!.value.partial ? "partial" : "fresh")),
      remaining: window.remaining,
      limit: window.limit,
      usedPercent: window.usedPercent,
      unit: window.unit,
      resetAt,
      ...(expiresAt !== undefined && Number.isFinite(expiresAt) ? { expiresAt } : {}),
    };
  });
  return { windows, rateLimitAllowed, sources };
}

export interface RoutingAccount {
  connectionId: string;
  generation: number;
  routingEpoch?: number;
  channelId: string;
}
export interface AccountModelRoute<T extends RoutingAccount> {
  account: T;
  model: AuthModel;
}

export function resolveAffectedRecoveryResources(
  resources: { account: string; provider: string; model: string; shared: string[] },
  scope: string | undefined,
  status: number,
): string[] {
  // request 作用域表示单会话/单线程局部请求错误，不把共享账号模型打入全局 cooling/probing，避免挤压并发会话。
  if (scope === "request") return [];
  if (scope === "key") return [resources.account];
  if (scope === "model") return [resources.model];
  if (scope === "shared" || scope === "pool") return resources.shared;
  if (scope === "provider" || status === 429) return [resources.provider];
  return [resources.model];
}

export function buildAccountActualDemands(
  windows: readonly RoutingWindow[],
  usage: { outcome?: string; workUnits?: number; inputTokens?: number; outputTokens?: number },
): Record<string, number> {
  const actualDemands: Record<string, number> = {};
  for (const window of windows) {
    // 修复：按次额度窗口在非取消结算时补齐 requests=1 实际消耗，使账本核销与到期预测可用。
    if (window.unit === "requests" && usage.outcome !== "cancelled")
      actualDemands[window.resourceId] = 1;
    if (window.unit === "tokens" && usage.workUnits !== undefined)
      actualDemands[window.resourceId] = usage.workUnits;
    if (window.unit === "input_tokens" && usage.inputTokens !== undefined)
      actualDemands[window.resourceId] = usage.inputTokens;
    if (window.unit === "output_tokens" && usage.outputTokens !== undefined)
      actualDemands[window.resourceId] = usage.outputTokens;
  }
  return actualDemands;
}

export function isChannelRecoveryResource(channel: string, id: string): boolean {
  try {
    const resource = JSON.parse(id);
    return (
      resource[0] === channel ||
      ((resource[0] === "provider" || resource[0] === "account") && resource[1] === channel) ||
      (resource[0] === "pool" && JSON.parse(resource[1])[0] === channel)
    );
  } catch {
    return false;
  }
}
