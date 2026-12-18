import type { IUsageStatsService } from "@lcode/services";
import {
  derivePassiveModelHealth,
  type PassiveModelHealthBadge,
  type ProviderUsageSnapshot,
} from "@lcode/shared";

const HEALTH_CACHE_TTL_MS = 60_000;

interface PassiveHealthStore {
  snapshot: ProviderUsageSnapshot | null;
  fetchedAt: number;
  inFlight: Promise<ProviderUsageSnapshot | null> | null;
  version: number;
  listeners: Set<() => void>;
}

const stores = new WeakMap<IUsageStatsService, PassiveHealthStore>();

function getStore(service: IUsageStatsService): PassiveHealthStore {
  let store = stores.get(service);
  if (!store) {
    store = {
      snapshot: null,
      fetchedAt: 0,
      inFlight: null,
      version: 0,
      listeners: new Set(),
    };
    stores.set(service, store);
  }
  return store;
}

export function subscribePassiveHealth(
  service: IUsageStatsService | undefined,
  listener: () => void,
): () => void {
  if (!service) return () => {};
  const store = getStore(service);
  store.listeners.add(listener);
  return () => store.listeners.delete(listener);
}

export function getPassiveHealthVersion(service: IUsageStatsService | undefined): number {
  return service ? getStore(service).version : 0;
}

/** 仅在用户主动打开模型选择器时按需拉取本地 24h 用量聚合，60s 缓存，零后台轮询、零主动探测。 */
export function ensurePassiveModelHealthSnapshot(
  service: IUsageStatsService | undefined,
  nowMs = Date.now(),
): void {
  if (!service) return;
  const store = getStore(service);
  if (store.snapshot && nowMs - store.fetchedAt < HEALTH_CACHE_TTL_MS) return;
  if (store.inFlight) return;
  store.inFlight = service
    .getProviderUsageSnapshot({ range: "24h", connectionType: "all", limit: 100 })
    .then((snapshot) => {
      store.snapshot = snapshot;
      store.fetchedAt = Date.now();
      store.version += 1;
      for (const listener of Array.from(store.listeners)) listener();
      return snapshot;
    })
    .catch(() => null)
    .finally(() => {
      store.inFlight = null;
    });
}

export function readCachedPassiveModelHealth(
  service: IUsageStatsService | undefined,
  providerId: string,
  modelId: string,
  cooldownUntil?: number,
  nowMs = Date.now(),
): PassiveModelHealthBadge {
  const snapshot = service ? getStore(service).snapshot : null;
  if (!snapshot) {
    return derivePassiveModelHealth({ cooldownUntil, nowMs });
  }
  const normalizedModel = modelId.toLowerCase();
  const group = snapshot.models.find(
    (entry) =>
      (entry.providerId === providerId || entry.providerId === `oauth:${providerId}`) &&
      entry.modelId?.toLowerCase() === normalizedModel,
  );
  const recentRequests = snapshot.requests.filter(
    (req) =>
      (req.providerId === providerId || req.providerId === `oauth:${providerId}`) &&
      req.modelId.toLowerCase() === normalizedModel,
  );
  return derivePassiveModelHealth({ group, recentRequests, cooldownUntil, nowMs });
}
