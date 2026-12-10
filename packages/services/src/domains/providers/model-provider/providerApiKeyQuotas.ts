import {
  isApiKeyAccess,
  RateLimitWindow,
  readRateLimitHint,
  resolveApiKeyAccessKeys,
  resolveProviderNetworkConfig,
  type ProviderConfigObject,
  type ProviderSettingsView,
} from "@lcode/provider";
import {
  providerApiKeyQuotaSchema,
  providerApiQuotaSnapshotSchema,
  type ProviderApiKeyQuota,
  type ProviderApiQuotaSnapshot,
} from "@lcode/shared";
import {
  resolveApiKeyQuotaAdapter,
  type ApiKeyQuotaAdapter,
} from "./providerApiKeyQuotaAdapters.js";

const API_QUOTA_TTL_MS = 60_000;
const API_QUOTA_TIMEOUT_MS = 15_000;
const API_QUOTA_MAX_KEYS = 10;
const API_QUOTA_CONCURRENCY = 4;
const API_QUOTA_MAX_BODY_BYTES = 262_144;

interface CachedEntry {
  readonly expiresAt: number;
  readonly value: ProviderApiKeyQuota;
}

export interface ApiKeyQuotaReadOptions {
  readonly force?: boolean;
  readonly keyIds?: readonly string[];
  readonly signal?: AbortSignal;
}

function safeKeyLabel(label: string | undefined): string | undefined {
  const trimmed = label?.trim();
  if (!trimmed || trimmed.length > 160) return undefined;
  if (/bearer\s|sk-[a-z0-9]{12,}|api[_-]?key|secret|token/iu.test(trimmed)) return undefined;
  return trimmed;
}

async function readBoundedJson(response: Response, signal: AbortSignal): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) return response.json();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const part = await reader.read();
      if (part.done) break;
      total += part.value.byteLength;
      if (total > API_QUOTA_MAX_BODY_BYTES) {
        await reader.cancel().catch(() => {});
        throw new Error("Response exceeds quota body limit");
      }
      chunks.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function preserveLastSuccess(
  previous: ProviderApiKeyQuota | undefined,
): Partial<ProviderApiKeyQuota> {
  if (!previous?.checkedAt) return {};
  return {
    ...(previous.currency ? { currency: previous.currency } : {}),
    ...(previous.balance !== undefined ? { balance: previous.balance } : {}),
    ...(previous.grantedBalance !== undefined ? { grantedBalance: previous.grantedBalance } : {}),
    ...(previous.toppedUpBalance !== undefined
      ? { toppedUpBalance: previous.toppedUpBalance }
      : {}),
    ...(previous.used !== undefined ? { used: previous.used } : {}),
    ...(previous.remaining !== undefined ? { remaining: previous.remaining } : {}),
    ...(previous.limit !== undefined ? { limit: previous.limit } : {}),
    ...(previous.unit ? { unit: previous.unit } : {}),
    ...(previous.resetAt ? { resetAt: previous.resetAt } : {}),
    ...(previous.isFreeTier !== undefined ? { isFreeTier: previous.isFreeTier } : {}),
    ...(previous.available !== undefined ? { available: previous.available } : {}),
    ...(previous.display ? { display: previous.display } : {}),
    checkedAt: previous.checkedAt,
    stale: true,
  };
}

/** Host 侧唯一 API Key 余额读取 owner：60s 缓存、单 Key flight 合并、受控并发与脱敏边界。 */
export class ProviderApiKeyQuotas {
  readonly #cache = new Map<string, CachedEntry>();
  readonly #flights = new Map<string, Promise<ProviderApiKeyQuota>>();
  readonly #rateLimits = new Map<string, RateLimitWindow>();
  #disposed = false;

  constructor(
    private readonly resolveTransport: (config: ProviderConfigObject) => typeof globalThis.fetch,
    private readonly now: () => number = Date.now,
  ) {}

  #windowFor(key: string): RateLimitWindow {
    let window = this.#rateLimits.get(key);
    if (!window) {
      window = new RateLimitWindow();
      this.#rateLimits.set(key, window);
    }
    return window;
  }

  invalidateProvider(providerId: string): void {
    const prefix = `${providerId}\u0000`;
    for (const key of this.#cache.keys()) if (key.startsWith(prefix)) this.#cache.delete(key);
  }

  async read(
    providerId: string,
    config: ProviderConfigObject,
    meta: { readonly saveGeneration?: string; readonly templateId?: string } = {},
    options: ApiKeyQuotaReadOptions = {},
  ): Promise<ProviderApiQuotaSnapshot> {
    if (this.#disposed) throw new DOMException("API key quota service disposed", "AbortError");
    if (!isApiKeyAccess(config.access)) {
      return providerApiQuotaSnapshotSchema.parse({
        providerId,
        supported: false,
        status: "unsupported",
        totalEnabledKeys: 0,
        truncated: false,
        items: [],
      });
    }
    const enabledKeys = resolveApiKeyAccessKeys(config.access).filter(
      (item) => item.enabled !== false && item.apiKey.trim().length > 0,
    );
    const adapter = resolveApiKeyQuotaAdapter(providerId, config, meta.templateId);
    if (!adapter) {
      return providerApiQuotaSnapshotSchema.parse({
        providerId,
        supported: false,
        status: "unsupported",
        totalEnabledKeys: enabledKeys.length,
        truncated: false,
        items: [],
      });
    }
    const requestedSet = options.keyIds?.length ? new Set(options.keyIds) : null;
    const filtered = requestedSet
      ? enabledKeys.filter((item) => requestedSet.has(item.id))
      : enabledKeys;
    const truncated = filtered.length > API_QUOTA_MAX_KEYS;
    const targetKeys = filtered.slice(0, API_QUOTA_MAX_KEYS);
    const transport = this.resolveTransport(config);
    const generation = meta.saveGeneration ?? "0";
    const results: ProviderApiKeyQuota[] = [];
    let cursor = 0;

    await Promise.all(
      Array.from({ length: Math.min(API_QUOTA_CONCURRENCY, targetKeys.length) }, async () => {
        while (cursor < targetKeys.length) {
          options.signal?.throwIfAborted();
          const index = cursor++;
          const key = targetKeys[index]!;
          results[index] = await this.#readOne(
            providerId,
            generation,
            key.id,
            key.label ?? undefined,
            key.apiKey,
            adapter,
            transport,
            Boolean(options.force),
            options.signal,
          );
        }
      }),
    );

    const anyReady = results.some((item) => item.status === "ready");
    const anyError = results.some((item) => item.status === "error");
    const status = anyReady ? "ready" : anyError ? "error" : "unknown";
    const checkedAt = results
      .map((item) => item.checkedAt)
      .filter((ts): ts is string => Boolean(ts))
      .sort()
      .at(-1);

    return providerApiQuotaSnapshotSchema.parse({
      providerId,
      adapterId: adapter.id,
      supported: true,
      status,
      totalEnabledKeys: enabledKeys.length,
      truncated,
      items: results,
      ...(checkedAt ? { checkedAt } : {}),
    });
  }

  async #readOne(
    providerId: string,
    generation: string,
    keyId: string,
    label: string | undefined,
    apiKey: string,
    adapter: ApiKeyQuotaAdapter,
    transport: typeof globalThis.fetch,
    force: boolean,
    signal?: AbortSignal,
  ): Promise<ProviderApiKeyQuota> {
    const cacheKey = `${providerId}\u0000${generation}\u0000${keyId}`;
    const cached = this.#cache.get(cacheKey);
    if (!force && cached && cached.expiresAt > this.now()) return structuredClone(cached.value);
    const inflight = this.#flights.get(cacheKey);
    if (inflight) return structuredClone(await inflight);

    const run = this.#fetchKey(
      providerId,
      cacheKey,
      keyId,
      label,
      apiKey,
      adapter,
      transport,
      cached?.value,
      signal,
    ).finally(() => {
      if (this.#flights.get(cacheKey) === run) this.#flights.delete(cacheKey);
    });
    this.#flights.set(cacheKey, run);
    return structuredClone(await run);
  }

  async #fetchKey(
    providerId: string,
    cacheKey: string,
    keyId: string,
    label: string | undefined,
    apiKey: string,
    adapter: ApiKeyQuotaAdapter,
    transport: typeof globalThis.fetch,
    previous: ProviderApiKeyQuota | undefined,
    externalSignal?: AbortSignal,
  ): Promise<ProviderApiKeyQuota> {
    const window = this.#windowFor(`${providerId}\u0000${adapter.url}`);
    const attemptedAt = new Date(this.now()).toISOString();
    const keyLabel = safeKeyLabel(label);

    if (window.remainingMs() > 0) {
      return providerApiKeyQuotaSchema.parse({
        keyId,
        ...(keyLabel ? { keyLabel } : {}),
        status: "error",
        stale: Boolean(previous?.checkedAt),
        attemptedAt,
        error: "rate_limited",
        ...preserveLastSuccess(previous),
      });
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), API_QUOTA_TIMEOUT_MS);
    const signal = externalSignal
      ? AbortSignal.any([externalSignal, controller.signal, window.signal])
      : AbortSignal.any([controller.signal, window.signal]);
    try {
      const response = await transport(adapter.url, {
        method: "GET",
        headers: adapter.headers(apiKey),
        signal,
      });
      if (response.status === 429) {
        const hint = readRateLimitHint(response.headers, this.now());
        window.extend(hint.delayMs, hint.resetAt);
        await response.body?.cancel().catch(() => {});
        return this.#storeError(cacheKey, keyId, keyLabel, attemptedAt, "rate_limited", previous);
      }
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel().catch(() => {});
        return this.#storeError(cacheKey, keyId, keyLabel, attemptedAt, "auth_failed", previous);
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        return this.#storeError(cacheKey, keyId, keyLabel, attemptedAt, "request_failed", previous);
      }
      let payload: unknown;
      try {
        payload = await readBoundedJson(response, signal);
      } catch {
        return this.#storeError(
          cacheKey,
          keyId,
          keyLabel,
          attemptedAt,
          controller.signal.aborted ? "timeout" : "invalid_response",
          previous,
        );
      }
      const parsed = adapter.parse(payload);
      if (parsed.status === "error") {
        return this.#storeError(
          cacheKey,
          keyId,
          keyLabel,
          attemptedAt,
          parsed.error ?? "invalid_response",
          previous,
        );
      }
      const value = providerApiKeyQuotaSchema.parse({
        keyId,
        ...(keyLabel ? { keyLabel } : {}),
        ...parsed,
        stale: false,
        attemptedAt,
        ...(parsed.status === "ready" ? { checkedAt: attemptedAt } : {}),
      });
      this.#cache.set(cacheKey, { expiresAt: this.now() + API_QUOTA_TTL_MS, value });
      return value;
    } catch {
      const error = controller.signal.aborted ? "timeout" : "request_failed";
      return this.#storeError(cacheKey, keyId, keyLabel, attemptedAt, error, previous);
    } finally {
      clearTimeout(timer);
    }
  }

  #storeError(
    cacheKey: string,
    keyId: string,
    keyLabel: string | undefined,
    attemptedAt: string,
    error: NonNullable<ProviderApiKeyQuota["error"]>,
    previous: ProviderApiKeyQuota | undefined,
  ): ProviderApiKeyQuota {
    const value = providerApiKeyQuotaSchema.parse({
      keyId,
      ...(keyLabel ? { keyLabel } : {}),
      status: "error",
      stale: Boolean(previous?.checkedAt),
      attemptedAt,
      error,
      ...preserveLastSuccess(previous),
    });
    this.#cache.set(cacheKey, { expiresAt: this.now() + 10_000, value });
    return value;
  }

  dispose(): void {
    this.#disposed = true;
    for (const window of this.#rateLimits.values()) window.dispose();
    this.#rateLimits.clear();
    this.#cache.clear();
    this.#flights.clear();
  }
}

export function readProviderViewApiKeyQuotas(
  quotas: ProviderApiKeyQuotas,
  view: ProviderSettingsView,
  providerId: string,
  options?: ApiKeyQuotaReadOptions,
): Promise<ProviderApiQuotaSnapshot> {
  const provider = view.providers.find((item) => item.providerId === providerId);
  if (!provider) throw new Error(`Provider 不存在: ${providerId}`);
  return quotas.read(
    providerId,
    {
      ...provider.effectiveConfig,
      network: resolveProviderNetworkConfig(provider.effectiveConfig.network, view.proxyProfiles),
    },
    { saveGeneration: String(view.revision), templateId: provider.templateId ?? undefined },
    options,
  );
}
