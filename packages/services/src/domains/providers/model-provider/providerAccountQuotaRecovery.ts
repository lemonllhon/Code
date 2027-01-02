import {
  quotaRecoveryHint,
  type HttpCooldownFeedback,
  type RoutingRecovery,
  type RoutingRecoveryPermit,
  type RoutingWindow,
} from "@lcode/provider";
import type { AuthModel } from "@lcode/provider-node";
import type { ProviderAccountQuotaWindow } from "@lcode/shared";
import { PROVIDER_AUTH_CHANNELS } from "./providerAccountStoreSchema.js";
import { windowSource } from "./providerAccountQuotaNormalization.js";
import {
  codexCreditHint,
  completeAccountQuota,
  recoverAccountCredit,
} from "./providerAccountCreditRecovery.js";
import type { ProviderAccountQuotas } from "./providerAccountQuotas.js";
import {
  projectAccountWindows,
  providerAccountRoutingWindows,
  resolveAffectedRecoveryResources,
  type RoutingAccount,
} from "./providerAccountRoutingWindows.js";

type Cached = ReturnType<ProviderAccountQuotas["peek"]>;
type Projection = ReturnType<typeof providerAccountRoutingWindows>;

const accountKey = (a: RoutingAccount) =>
  JSON.stringify(["account", a.channelId, a.connectionId, a.routingEpoch ?? 0]);
const modelKey = (a: RoutingAccount, model: AuthModel) =>
  JSON.stringify([a.channelId, a.connectionId, a.routingEpoch ?? 0, model.protocol, model.id]);
const poolKey = (window: RoutingWindow) => JSON.stringify(["pool", window.resourceId]);
const builtins = new Set(PROVIDER_AUTH_CHANNELS.map(({ id }) => id));

export function accountRecoveryKeys(
  account: RoutingAccount,
  model: AuthModel,
  windows: RoutingWindow[],
) {
  const provider = JSON.stringify(["provider", account.channelId]);
  const key = accountKey(account);
  const selected = modelKey(account, model);
  const shared = windows.filter((window) => window.shared).map(poolKey);
  return {
    account: key,
    provider,
    model: selected,
    shared: shared.length ? shared : [provider],
    all: [provider, key, selected, ...shared],
  };
}

type Keys = ReturnType<typeof accountRecoveryKeys>;

// 固定插件常只返回名称和用量。仅在恢复核验时按原归一化来源配对，绝不把数组下标当稳定身份。
function recoveryWindow(
  channel: string,
  window: RoutingWindow,
  raw: ProviderAccountQuotaWindow,
): RoutingWindow {
  if (window.kind === "informational") return window;
  if (raw.scope === "unknown") return { ...window, stableId: false };
  if (!builtins.has(channel) || raw.stableId === false || raw.kind === "unknown") return window;
  const named =
    !window.shared &&
    !window.stableId &&
    /^window-\d+$/u.test(raw.id) &&
    !!raw.name &&
    raw.name !== "Allowance";
  if (!named && (window.kind !== "unknown" || !window.stableId)) return window;
  // 上游已规范为数值读数，类别仅供比较，不改变原准入窗口、借记或计费方式。同源重名由共享层拒绝。
  return {
    ...window,
    ...(named
      ? { resourceId: JSON.stringify([channel, "named", windowSource(raw)]), stableId: true }
      : {}),
    kind:
      window.kind === "unknown" ? (raw.remaining === undefined ? "rate" : "budget") : window.kind,
  };
}

// 使用与准入相同的过滤结果。账号、模型和共享池的额度证明不能跨范围互相解除。
function evidence(channel: string, projection: Projection, keys?: Keys) {
  const groups = new Map<string, RoutingWindow[]>();
  for (const [index, window] of projection.windows.entries()) {
    const raw = projection.sources[index]!;
    if (raw.provenance) continue;
    const specific =
      raw.modelId || raw.includedModelIds || raw.excludedModelIds || raw.scope === "model";
    const target = window.shared ? poolKey(window) : specific ? keys?.model : keys?.account;
    if (!target) continue;
    const group = groups.get(target) ?? [];
    group.push(recoveryWindow(channel, window, raw));
    groups.set(target, group);
  }
  return groups;
}

function trusted(account: RoutingAccount, cached: Cached): cached is NonNullable<Cached> {
  return (
    completeAccountQuota(cached) &&
    // 缓存已按 connectionId 读取，旧版专用额度读数可能省略该字段，但不能接受明确的异账号数据。
    (!cached.value.connectionId || cached.value.connectionId === account.connectionId) &&
    (!cached.value.channelId || cached.value.channelId === account.channelId)
  );
}

export function observeAccountQuota(
  owner: RoutingRecovery,
  account: RoutingAccount,
  keys: Keys,
  projection: Projection,
  cached: Cached,
  now: number,
) {
  if (!trusted(account, cached) || !keys.all.some((key) => owner.recoveryHint(key))) return;
  recoverAccountCredit(account.channelId, owner, keys.account, cached, now);
  for (const [key, windows] of evidence(account.channelId, projection, keys))
    owner.observeQuotaRecovery(key, windows, now, cached.readStartedAt);
}

/** 两次手动刷新之间可能没有模型请求。额度提交后也将已耗尽的窗口交给原恢复 owner。 */
export function observeAccountQuotaRead(
  owner: RoutingRecovery,
  account: RoutingAccount & { models: readonly AuthModel[] },
  cached: Cached,
  now: number,
) {
  if (!trusted(account, cached)) return;
  const key = accountKey(account);
  // 同一池可能只适用于非首个模型。按原池身份一次投影，避免对每个模型重复扫描全部共享池。
  const pools = cached.value.windows.filter((w) => w.quotaPoolId);
  if (pools.length) {
    const projection = projectAccountWindows(
      account.channelId,
      account.connectionId,
      pools,
      cached,
      {},
      now,
    );
    for (const [pool, windows] of evidence(account.channelId, projection))
      owner.observeQuotaRecovery(pool, windows, now, cached.readStartedAt);
  }
  for (const [index, model] of account.models.entries()) {
    if (!(index === 0 && owner.recoveryHint(key)) && !owner.recoveryHint(modelKey(account, model)))
      continue;
    const projection = providerAccountRoutingWindows(
      account.channelId,
      account.connectionId,
      model,
      cached,
      {},
      now,
    );
    observeAccountQuota(
      owner,
      account,
      accountRecoveryKeys(account, model, projection.windows),
      projection,
      cached,
      now,
    );
  }
}

export function recordAccountHttpFailure(
  owner: RoutingRecovery,
  permit: RoutingRecoveryPermit,
  account: RoutingAccount,
  model: AuthModel,
  keys: Keys,
  cached: Cached,
  now: number,
  feedback: HttpCooldownFeedback,
) {
  const { statusCode, rateLimitScope } = feedback;
  if (!statusCode) return;
  const affected = resolveAffectedRecoveryResources(keys, rateLimitScope, statusCode);
  if (!(statusCode === 402 || statusCode === 429) || affected.includes(keys.provider)) {
    owner.failHttp(permit, affected, now, feedback);
    return;
  }
  // 拒绝可能晚于准入时的读数，必须取当前修订；无快照时只能等待看到耗尽、恢复两个阶段。
  const current = trusted(account, cached) ? cached : undefined;
  // 部分失败的旧快照可能仍有已耗尽项。降级为空基线会让其他窗口的刷新错误解除冷却。
  if (!current && cached?.value.windows.length) {
    owner.failHttp(permit, affected, now, feedback);
    return;
  }
  const projection = providerAccountRoutingWindows(
    account.channelId,
    account.connectionId,
    model,
    current,
    {},
    now,
  );
  const groups = evidence(account.channelId, projection, keys);
  for (const key of affected) {
    const extra =
      account.channelId === "codex" && statusCode === 402 && key === keys.account
        ? codexCreditHint(current, now)
        : undefined;
    const hint = quotaRecoveryHint(groups.get(key) ?? [], now, extra) ?? extra;
    owner.failHttp(permit, [key], now, feedback, hint);
  }
}
