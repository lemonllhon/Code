import { randomUUID } from "node:crypto";
import {
  RoutingScheduler,
  readRateLimitQuotaWindows,
  readRateLimitScope,
  readRoutingCacheFacts,
  type RoutingCacheFacts,
  type ProviderRoutingPolicy,
  type ProviderApiKey,
  type RoutingCandidate,
  type RoutingRequest,
  type RoutingWindow,
  type RoutingFinish,
} from "@lcode/provider";
import { apiKeyQuotaSnapshotSchema, type ApiKeyQuotaSnapshot } from "@lcode/shared";

import {
  apiKeyRoutingPolicy,
  buildApiKeyActualDemands,
  buildApiKeySharedQuotaInput,
} from "./api-key-routing-policy.js";
import { prepareApiKeyIndex } from "./api-key-index-preparation.js";
import type { ApiKeyAcquireExclusions } from "./api-key-acquisition.js";
const WORK_QUANTUM = 4096;
/** 原池内的投影；共享资源身份由配置明确声明，不从显示名称或 URL 猜测。 */
export class ApiKeyRouting {
  constructor(
    private readonly coordinated = false,
    private readonly now: () => number = Date.now,
  ) {}
  private scheduler?: RoutingScheduler;
  private signature?: string;
  private configured = false;
  private policyInput?: ProviderRoutingPolicy | null;
  private keys: readonly ProviderApiKey[] = [];
  private readonly byId = new Map<string, ProviderApiKey>();
  private readonly pools = new Set<string>();
  private readonly windows = new Map<string, RoutingWindow[]>();
  private revision = 0;
  private readonly cacheFacts = new Map<string, RoutingCacheFacts>();
  private catalogIds?: readonly string[];
  private unavailable: (id: string, modelKey?: string) => boolean = () => false;
  private context?: RoutingRequest;
  private availableAt: (id: string, modelKey?: string) => number | undefined = () => undefined;
  private excludedKeys?: ReadonlySet<string>;
  private excludedPools?: ReadonlySet<string>;
  get enabled(): boolean {
    return Boolean(this.policyInput && this.scheduler);
  }

  configure(
    policy?: ProviderRoutingPolicy | null,
    keys: readonly ProviderApiKey[] = this.keys,
  ): void {
    if (this.configured && policy === this.policyInput && keys === this.keys) return;
    this.configured = true;
    this.policyInput = policy;
    const catalogChanged = keys !== this.keys;
    if (catalogChanged) {
      this.keys = keys;
      this.byId.clear();
      this.pools.clear();
      for (const key of keys) {
        this.byId.set(key.id, key);
        if (key.routing?.quotaPoolId) this.pools.add(key.routing.quotaPoolId);
      }
    }
    const effective = policy ? apiKeyRoutingPolicy(policy, keys) : policy;
    const signature = JSON.stringify(effective ?? null);
    if (this.signature === signature && !catalogChanged) return;
    this.signature = signature;
    if (!policy) {
      // 开关只撤销未派发权限，不能洗掉同 owner 的在途和共享额度借记。
      this.scheduler?.invalidatePending();
      return;
    }
    if (this.scheduler) this.scheduler.setPolicy(effective!);
    else this.scheduler = new RoutingScheduler(effective!, { now: this.now });
    this.catalogIds = undefined;
  }

  private bindIndex(
    ids: readonly string[],
    unavailable: (id: string, modelKey?: string) => boolean,
    availableAt: (id: string, modelKey?: string) => number | undefined,
  ): void {
    this.unavailable = unavailable;
    this.availableAt = availableAt;
    if (this.scheduler && this.catalogIds !== ids) {
      this.scheduler.setDirectory(ids, (id, input) => this.candidate(id, input?.modelKey));
      this.catalogIds = ids;
    }
  }
  indexReady(request?: RoutingRequest): boolean {
    return (
      !this.enabled ||
      Boolean(
        this.scheduler?.indexReady(
          request ?? { attemptId: "prepare", scopeKey: "prepare", workUnits: WORK_QUANTUM },
        ),
      )
    );
  }
  prepareInline(
    ids: readonly string[],
    unavailable: (id: string, modelKey?: string) => boolean,
    request: RoutingRequest | undefined,
    availableAt: (id: string, modelKey?: string) => number | undefined,
    signal: AbortSignal,
  ): boolean {
    if (!this.enabled || !this.scheduler) return true;
    this.bindIndex(ids, unavailable, availableAt);
    return Boolean(
      this.scheduler
        .prepareIndexed({
          ...(request ?? { attemptId: "prepare", scopeKey: "prepare", workUnits: WORK_QUANTUM }),
          signal,
        })
        .next().done,
    );
  }
  async prepareIndex(
    ids: readonly string[],
    unavailable: (id: string, modelKey?: string) => boolean,
    request: RoutingRequest | undefined,
    availableAt: (id: string, modelKey?: string) => number | undefined,
    signal: AbortSignal,
  ): Promise<void> {
    if (!this.enabled || !this.scheduler) return;
    this.bindIndex(ids, unavailable, availableAt);
    await prepareApiKeyIndex(
      this.scheduler,
      request ?? { attemptId: "prepare", scopeKey: "prepare", workUnits: WORK_QUANTUM },
      signal,
    );
  }
  reserve(
    ids: readonly string[],
    unavailable: (id: string, modelKey?: string) => boolean,
    request?: RoutingRequest,
    availableAt: (id: string, modelKey?: string) => number | undefined = () => undefined,
    exclusions?: ApiKeyAcquireExclusions,
  ) {
    if (!this.enabled || !this.scheduler) return undefined;
    this.bindIndex(ids, unavailable, availableAt);
    const context = request ?? {
      attemptId: randomUUID(),
      scopeKey: randomUUID(),
      workUnits: WORK_QUANTUM,
    };
    this.context = context;
    let lease: ReturnType<RoutingScheduler["reserveIndexed"]>;
    let localContext = context;
    if (!exclusions || (exclusions.keys.size === 0 && exclusions.pools.size === 0)) {
      lease = this.scheduler.reserveIndexed(context);
    } else {
      // 同池换 Key 也须共享调度器的子尝试 ID，否则前一个未派发的 gate 会因 Key 指纹不同而拒绝。
      localContext = { ...context, attemptId: `${context.attemptId}#${exclusions.attemptIndex}` };
      const touched: string[] = [...exclusions.keys];
      if (exclusions.pools.size > 0) {
        for (const id of ids) {
          const poolId = this.byId.get(id)?.routing?.quotaPoolId;
          if (poolId && exclusions.pools.has(poolId) && !exclusions.keys.has(id)) touched.push(id);
        }
      }
      this.excludedKeys = exclusions.keys;
      this.excludedPools = exclusions.pools;
      try {
        if (touched.length <= 256) {
          for (const id of touched) this.scheduler.touchDirectory(id);
          lease = this.scheduler.reserveIndexed(localContext);
        } else {
          const candidates = ids
            .filter(
              (id) =>
                !exclusions.keys.has(id) &&
                !(
                  this.byId.get(id)?.routing?.quotaPoolId &&
                  exclusions.pools.has(this.byId.get(id)!.routing!.quotaPoolId!)
                ),
            )
            .map((id) => this.candidate(id, localContext.modelKey));
          lease = this.scheduler.reserve(candidates, localContext);
        }
      } finally {
        this.excludedKeys = undefined;
        this.excludedPools = undefined;
        if (touched.length <= 256) for (const id of touched) this.scheduler.touchDirectory(id);
      }
    }
    const chosen = this.candidate(lease.routeId, context.modelKey);
    const selectedKey = this.byId.get(lease.routeId)!;
    // 首次响应才可能声明账号绑定；按本租约保存，避免被同 Key 并发响应的缓存声明覆盖。
    let responseCache: RoutingCacheFacts | undefined;
    return {
      ...lease,
      sharedQuotaInput: this.coordinated
        ? buildApiKeySharedQuotaInput(
            selectedKey,
            localContext,
            lease.createdAt,
            chosen.windows,
            this.sharedWindows(selectedKey.routing?.quotaPoolId),
            this.policyInput,
          )
        : undefined,
      sharedQuotaWindows: () => this.sharedWindows(selectedKey.routing?.quotaPoolId),
      observeHeaders: (headers: Headers) => {
        responseCache =
          this.observe(lease.routeId, headers, selectedKey, context.modelKey) ?? responseCache;
      },
      finish: (result: RoutingFinish) =>
        lease.finish({
          ...result,
          ...(responseCache
            ? { cacheUntil: responseCache.validUntil, portability: responseCache.portability }
            : {}),
        }),
      observeUsage: (result: RoutingFinish) => {
        const actualDemands = buildApiKeyActualDemands(chosen.windows, result);
        lease.observeUsage({
          ...result,
          ...(Object.keys(actualDemands).length ? { actualDemands } : {}),
        });
      },
    };
  }

  observeQuota(input: ApiKeyQuotaSnapshot): void {
    this.applyQuota(input);
  }
  private applyQuota(input: ApiKeyQuotaSnapshot, retainedOwner = false, modelKey?: string): void {
    const snapshot = apiKeyQuotaSnapshotSchema.parse(input);
    if (!retainedOwner && snapshot.keyId && !this.byId.has(snapshot.keyId))
      throw new Error("Unknown routing key");
    if (!retainedOwner && snapshot.poolId && !this.pools.has(snapshot.poolId))
      throw new Error("Unknown routing pool");
    const owner = JSON.stringify(
      snapshot.poolId
        ? ["pool", snapshot.poolId]
        : modelKey
          ? ["model", snapshot.keyId, modelKey]
          : ["key", snapshot.keyId],
    );
    const prior = this.windows.get(owner) ?? [];
    const next = snapshot.windows.map((window) => ({
      ...window,
      shared: Boolean(snapshot.poolId),
      coordinated: Boolean(snapshot.poolId) && this.coordinated,
      resourceId: JSON.stringify([owner, window.resourceId]),
    }));
    const merged = new Map(prior.map((window) => [window.resourceId, window]));
    for (const window of next) {
      // 同一修订重放不能改写已确认余额，否则重复快照可绕过耗尽判断。
      if ((merged.get(window.resourceId)?.revision ?? -1) >= window.revision) continue;
      merged.set(window.resourceId, window);
      this.scheduler?.observeQuota(window);
    }
    this.windows.set(owner, [...merged.values()]);
    if (snapshot.keyId) this.scheduler?.touchDirectory(snapshot.keyId);
    if (snapshot.poolId) this.scheduler?.touchQuotaGroup(snapshot.poolId);
  }

  observe(id: string, headers: Headers, retainedKey?: ProviderApiKey, modelKey?: string) {
    const key = retainedKey ?? this.byId.get(id);
    if (!key) return;
    const cache = readRoutingCacheFacts(headers, this.now());
    if (cache) {
      this.cacheFacts.set(id, cache);
      this.scheduler?.touchDirectory(id);
    }
    // 单模型或单 Key 的 0 余量不能覆盖同池的其他候选。请求级拒绝也不是额度读数。
    const scope = readRateLimitScope(headers);
    if (scope === "request" || (scope === "model" && !modelKey)) return cache;
    const pool = scope === "key" || scope === "model" ? undefined : key.routing?.quotaPoolId;
    const windows = readRateLimitQuotaWindows(headers, this.now(), () => ++this.revision);
    if (windows.length)
      this.applyQuota(
        { ...(pool ? { poolId: pool } : { keyId: id }), windows },
        Boolean(retainedKey),
        scope === "model" ? modelKey : undefined,
      );
    return cache;
  }

  private candidate(id: string, modelKey?: string): RoutingCandidate {
    const key = this.byId.get(id)!;
    const windows = [...(this.windows.get(JSON.stringify(["key", id])) ?? [])];
    const pool = key.routing?.quotaPoolId;
    if (pool) windows.push(...(this.windows.get(JSON.stringify(["pool", pool])) ?? []));
    if (modelKey && this.windows.size)
      windows.push(...(this.windows.get(JSON.stringify(["model", id, modelKey])) ?? []));
    const rawCache = this.cacheFacts.get(id),
      cache = rawCache && rawCache.validUntil > this.now() ? rawCache : undefined;
    return {
      id,
      generation: "pool",
      availableAt: this.availableAt(id, modelKey),
      portability: cache?.portability ?? "portable",
      cacheSwitchCost: cache?.switchCost,
      quotaGroupId: key.routing?.quotaPoolId,
      cacheGroupId: cache?.groupId,
      windows,
      ...(key.enabled === false
        ? { unavailable: "key-disabled" }
        : this.excludedKeys?.has(id) ||
            (key.routing?.quotaPoolId && this.excludedPools?.has(key.routing.quotaPoolId)) ||
            this.unavailable(id, modelKey)
          ? { unavailable: "route-cooling" }
          : {}),
    };
  }
  sharedWindows(poolId?: string): RoutingWindow[] {
    return (this.windows.get(JSON.stringify(["pool", poolId])) ?? []).map(
      ({ shared: _shared, coordinated: _coordinated, ...window }) => window,
    );
  }
  recoveryResources(id: string, modelKey?: string) {
    const key = JSON.stringify(["key", id]);
    const model = JSON.stringify(["model", id, modelKey ?? null]);
    const pool = this.byId.get(id)?.routing?.quotaPoolId;
    const shared = pool
      ? this.coordinated
        ? undefined
        : JSON.stringify(["pool", pool])
      : "provider";
    return {
      key,
      model,
      shared,
      all: ["provider", key, model, ...(shared && shared !== "provider" ? [shared] : [])],
    };
  }
  touch(id: string): void {
    this.scheduler?.touchDirectory(id);
  }
  readDiagnostics(input: { offset?: number; limit?: number; revision?: number } = {}) {
    const offset = input.offset ?? 0,
      limit = input.limit ?? 50;
    if (
      !Number.isInteger(offset) ||
      offset < 0 ||
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 100
    )
      throw new Error("Invalid routing diagnostic page");
    const revision = this.scheduler?.routingRevision ?? 0;
    if (input.revision !== undefined && input.revision !== revision)
      throw new Error("policy-conflict");
    const context = this.context ?? { attemptId: "preview", scopeKey: "preview" };
    const items = this.keys.slice(offset, offset + limit).map((key) => {
      const candidate = this.candidate(key.id, context.modelKey);
      const plan = this.enabled ? this.scheduler?.plan([candidate], context) : undefined;
      return {
        keyId: key.id,
        inFlight: this.scheduler?.routingInFlight(key.id) ?? 0,
        enabled: key.enabled !== false,
        quotaPoolId: key.routing?.quotaPoolId,
        cacheGroupId: candidate.cacheGroupId,
        cacheFacts: structuredClone(this.cacheFacts.get(key.id)),
        strategy: plan?.effectiveStrategy,
        fallbackReason: plan?.fallbackReason,
        reason: plan?.excluded[key.id] ?? plan?.reason ?? "legacy",
        windows: candidate.windows.map((window) => ({
          ...window,
          available: plan?.available[window.resourceId],
          availableSource: "local-preview" as const,
        })),
        tokenEstimate: context.tokens,
      };
    });
    return {
      revision,
      source: "executor-preview" as const,
      total: this.keys.length,
      offset,
      nextOffset: offset + limit < this.keys.length ? offset + limit : undefined,
      items,
      index: this.scheduler?.indexDiagnostics(),
    };
  }
  readRuntimeDiagnostics() {
    return this.scheduler?.readDiagnostics() ?? null;
  }
  dispose(): void {
    this.scheduler?.dispose();
    this.windows.clear();
  }
}
