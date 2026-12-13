import type { IProviderAccountService, IProviderSettingsService } from "@lcode/services";
import type {
  ProviderAccount,
  ProviderAccountQuota,
  ProviderAccountView,
  ProviderApiQuotaSnapshot,
} from "@lcode/shared";
import { normalizeProviderAuthChannelId } from "@lcode/shared/provider-auth-identity";
import type { OAuthAccountQuotaEntry } from "./providerQuotaSummary.js";

const DEFAULT_CACHE_TTL_MS = 60_000;

interface CachedOAuthEntry {
  quota: ProviderAccountQuota;
  fetchedAt: number;
}

interface OAuthCacheStore {
  view: ProviderAccountView | null;
  viewFlight: Promise<ProviderAccountView | null> | null;
  subscribed: boolean;
  quotas: Map<string, CachedOAuthEntry>;
  flights: Map<string, Promise<ProviderAccountQuota | null>>;
  version: number;
  listeners: Set<() => void>;
}

interface CachedApiEntry {
  snapshot: ProviderApiQuotaSnapshot;
  fetchedAt: number;
}

interface ApiCacheStore {
  snapshots: Map<string, CachedApiEntry>;
  flights: Map<string, Promise<ProviderApiQuotaSnapshot | null>>;
  version: number;
  listeners: Set<() => void>;
}

// 按服务实例严格隔离缓存，切换工作区或远端 Host 后旧环境数据不会串用且自动 GC。
const oauthStores = new WeakMap<IProviderAccountService, OAuthCacheStore>();
const apiStores = new WeakMap<IProviderSettingsService, ApiCacheStore>();

function getOAuthStore(service: IProviderAccountService): OAuthCacheStore {
  let store = oauthStores.get(service);
  if (!store) {
    store = {
      view: null,
      viewFlight: null,
      subscribed: false,
      quotas: new Map(),
      flights: new Map(),
      version: 0,
      listeners: new Set(),
    };
    oauthStores.set(service, store);
  }
  return store;
}

function getApiStore(service: IProviderSettingsService): ApiCacheStore {
  let store = apiStores.get(service);
  if (!store) {
    store = {
      snapshots: new Map(),
      flights: new Map(),
      version: 0,
      listeners: new Set(),
    };
    apiStores.set(service, store);
  }
  return store;
}

function notify(store: { version: number; listeners: Set<() => void> }): void {
  store.version++;
  for (const listener of Array.from(store.listeners)) listener();
}

function areQuotaValuesEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return JSON.stringify(left) === JSON.stringify(right);
}

function applyAccountView(store: OAuthCacheStore, view: ProviderAccountView): void {
  if (store.view && store.view.revision > view.revision) return;
  store.view = view;
  const activeIds = new Set(view.accounts.map((account) => account.connectionId));
  for (const connectionId of Array.from(store.quotas.keys())) {
    if (!activeIds.has(connectionId)) store.quotas.delete(connectionId);
  }
  notify(store);
}

export function publishOAuthAccountView(
  service: IProviderAccountService | undefined,
  view: ProviderAccountView,
): void {
  if (!service) return;
  applyAccountView(getOAuthStore(service), view);
}

export function publishOAuthQuota(
  service: IProviderAccountService | undefined,
  connectionId: string,
  quota: ProviderAccountQuota,
  now = Date.now(),
): void {
  if (!service) return;
  const store = getOAuthStore(service);
  if (quota.status === "removed") {
    if (store.quotas.delete(connectionId)) {
      notify(store);
    }
    return;
  }
  const previous = store.quotas.get(connectionId);
  store.quotas.set(connectionId, { quota, fetchedAt: now });
  // 命中 60s 缓存重复发布等价读数时只续期 fetchedAt，不递增版本号驱动全侧栏同步重渲染。
  if (!previous || !areQuotaValuesEqual(previous.quota, quota)) {
    notify(store);
  }
}

export function publishApiQuotaSnapshot(
  service: IProviderSettingsService | undefined,
  providerId: string,
  snapshot: ProviderApiQuotaSnapshot,
  now = Date.now(),
): void {
  if (!service) return;
  const store = getApiStore(service);
  const previous = store.snapshots.get(providerId);
  store.snapshots.set(providerId, { snapshot, fetchedAt: now });
  if (!previous || !areQuotaValuesEqual(previous.snapshot, snapshot)) {
    notify(store);
  }
}

/** 清理已删除 API 供应商的余额快照与在途请求标记，避免旧缓存残留。 */
export function invalidateApiProviderQuota(
  service: IProviderSettingsService | undefined,
  providerId: string,
): void {
  if (!service) return;
  const store = apiStores.get(service);
  if (!store) return;
  const removedSnapshot = store.snapshots.delete(providerId);
  const removedFlight = store.flights.delete(providerId);
  if (removedSnapshot || removedFlight) notify(store);
}

function ensureOAuthView(
  service: IProviderAccountService,
  store: OAuthCacheStore,
): Promise<ProviderAccountView | null> {
  if (!store.subscribed && typeof service.onDidChange === "function") {
    store.subscribed = true;
    service.onDidChange((nextView) => applyAccountView(store, nextView));
  }
  if (store.view) return Promise.resolve(store.view);
  if (store.viewFlight) return store.viewFlight;
  const flight = Promise.resolve()
    .then(() => service.getView())
    .then(
      (view) => {
        applyAccountView(store, view);
        return view;
      },
      () => null,
    )
    .finally(() => {
      if (store.viewFlight === flight) store.viewFlight = null;
    });
  store.viewFlight = flight;
  return flight;
}

function accountsForChannel(
  view: ProviderAccountView | null,
  channelId: string,
): ProviderAccount[] {
  if (!view) return [];
  const target = normalizeProviderAuthChannelId(channelId);
  return view.accounts.filter(
    (account) =>
      account.enabled !== false && normalizeProviderAuthChannelId(account.channelId) === target,
  );
}

/** 仅读取当前服务实例的单账号 OAuth 额度 60s 内存缓存，不发起任何网络或 RPC 请求。 */
export function readCachedOAuthAccountQuota(
  service: IProviderAccountService | undefined,
  connectionId: string,
  ttlMs = DEFAULT_CACHE_TTL_MS,
  now = Date.now(),
): ProviderAccountQuota | null {
  if (!service) return null;
  const cached = oauthStores.get(service)?.quotas.get(connectionId);
  if (!cached || now - cached.fetchedAt >= ttlMs) return null;
  return cached.quota;
}

/** 仅读取当前服务实例的内存缓存，不发起任何网络或 RPC 请求。 */
export function readCachedOAuthChannelEntries(
  service: IProviderAccountService | undefined,
  channelId: string,
): OAuthAccountQuotaEntry[] {
  if (!service) return [];
  const store = oauthStores.get(service);
  if (!store?.view) return [];
  const entries: OAuthAccountQuotaEntry[] = [];
  for (const account of accountsForChannel(store.view, channelId)) {
    const cached = store.quotas.get(account.connectionId);
    if (cached) entries.push({ account, quota: cached.quota });
  }
  return entries;
}

/** 仅读取当前服务实例的 API 余额内存缓存，不发起任何网络或 RPC 请求。 */
export function readCachedApiProviderQuota(
  service: IProviderSettingsService | undefined,
  providerId: string,
): ProviderApiQuotaSnapshot | null {
  if (!service) return null;
  return apiStores.get(service)?.snapshots.get(providerId)?.snapshot ?? null;
}

/** 按需拉取单个 OAuth 渠道的启用账号额度；命中 60s 缓存时不重复请求上游。 */
export async function ensureOAuthChannelQuotas(
  service: IProviderAccountService,
  channelId: string,
  options: { force?: boolean; ttlMs?: number } = {},
): Promise<OAuthAccountQuotaEntry[]> {
  const store = getOAuthStore(service);
  const view = await ensureOAuthView(service, store);
  const accounts = accountsForChannel(view, channelId);
  if (!accounts.length) return [];
  const ttlMs = options.ttlMs ?? DEFAULT_CACHE_TTL_MS;
  const now = Date.now();
  await Promise.all(
    accounts.map(async (account) => {
      const cached = store.quotas.get(account.connectionId);
      if (!options.force && cached && now - cached.fetchedAt < ttlMs) return;
      const existing = store.flights.get(account.connectionId);
      if (existing && !options.force) {
        await existing;
        return;
      }
      const flight = Promise.resolve()
        .then(() => service.getQuota(account.connectionId, Boolean(options.force)))
        .then(
          (quota) => {
            // 修复：账号在额度请求在途期间被删除时，不得把 removed 结果写回缓存。
            if (
              quota.status === "removed" ||
              (store.view &&
                !store.view.accounts.some((item) => item.connectionId === account.connectionId))
            ) {
              store.quotas.delete(account.connectionId);
              notify(store);
              return null;
            }
            const previous = store.quotas.get(account.connectionId);
            store.quotas.set(account.connectionId, { quota, fetchedAt: Date.now() });
            if (!previous || !areQuotaValuesEqual(previous.quota, quota)) {
              notify(store);
            }
            return quota;
          },
          () => null,
        )
        .finally(() => {
          if (store.flights.get(account.connectionId) === flight) {
            store.flights.delete(account.connectionId);
          }
        });
      store.flights.set(account.connectionId, flight);
      await flight;
    }),
  );
  return readCachedOAuthChannelEntries(service, channelId);
}

/** 按需拉取单个 API 供应商余额；命中 60s 缓存时不重复请求上游。 */
export async function ensureApiProviderQuota(
  service: IProviderSettingsService,
  providerId: string,
  options: { force?: boolean; ttlMs?: number } = {},
): Promise<ProviderApiQuotaSnapshot | null> {
  const reader = service.getApiKeyQuotas;
  if (!reader) return null;
  const store = getApiStore(service);
  const ttlMs = options.ttlMs ?? DEFAULT_CACHE_TTL_MS;
  const cached = store.snapshots.get(providerId);
  if (!options.force && cached && Date.now() - cached.fetchedAt < ttlMs) {
    return cached.snapshot;
  }
  const existing = store.flights.get(providerId);
  if (existing && !options.force) return existing;
  const flight = Promise.resolve()
    .then(() => reader.call(service, providerId, { force: Boolean(options.force) }))
    .then(
      (snapshot) => {
        if (store.flights.get(providerId) !== flight) return null;
        const previous = store.snapshots.get(providerId);
        store.snapshots.set(providerId, { snapshot, fetchedAt: Date.now() });
        if (!previous || !areQuotaValuesEqual(previous.snapshot, snapshot)) {
          notify(store);
        }
        return snapshot;
      },
      () => null,
    )
    .finally(() => {
      if (store.flights.get(providerId) === flight) store.flights.delete(providerId);
    });
  store.flights.set(providerId, flight);
  return flight;
}

export function subscribeQuotaCache(
  oauthService: IProviderAccountService | undefined,
  apiService: IProviderSettingsService | undefined,
  listener: () => void,
): () => void {
  const cleanups: Array<() => void> = [];
  if (oauthService) {
    const store = getOAuthStore(oauthService);
    store.listeners.add(listener);
    cleanups.push(() => store.listeners.delete(listener));
  }
  if (apiService) {
    const store = getApiStore(apiService);
    store.listeners.add(listener);
    cleanups.push(() => store.listeners.delete(listener));
  }
  return () => {
    for (const dispose of cleanups) dispose();
  };
}

export function getQuotaCacheSnapshotKey(
  oauthService: IProviderAccountService | undefined,
  apiService: IProviderSettingsService | undefined,
): string {
  const oauthVersion = oauthService ? (oauthStores.get(oauthService)?.version ?? 0) : 0;
  const apiVersion = apiService ? (apiStores.get(apiService)?.version ?? 0) : 0;
  return `${oauthVersion}:${apiVersion}`;
}
