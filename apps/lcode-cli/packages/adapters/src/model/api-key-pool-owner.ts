import {
  RoutingError,
  RoutingRecovery,
  RateLimitWindow,
  type ProviderApiKey,
  type ProviderRoutingPolicy,
  type RoutingRequest,
  type RoutingFinish,
} from "@lcode/provider";
import {
  readApiKeyRuntimeDiagnostics,
  apiKeyLocalDiagnostics,
} from "./api-key-routing-diagnostics.js";
import { ApiKeyCooldownQueue } from "./api-key-cooldown-queue.js";
import { ApiKeyModelCooldownMap } from "./api-key-model-cooldown.js";
import { ApiKeyRouting } from "./api-key-routing.js";
import { acquireApiKeyLease, type ApiKeyAcquireExclusions } from "./api-key-acquisition.js";
import { apiKeyRecoveryError } from "./api-key-recovery-error.js";
import {
  affectedKeyIndexes,
  hasAlternateApiKey,
  resolveApiKeyObservePolicy,
} from "./api-key-quota-exhaustion.js";
import type { ApiKeyQuotaSnapshot } from "@lcode/shared";
import type { ApiKeySharedQuotaClient } from "./api-key-shared-client.js";
import type { ApiKeyLease, ApiKeyObserveOptions } from "./api-key-lease.js";
export interface ApiKeyFailoverState {
  readonly failedKeyIds: Set<string>;
  nextIndex: number;
  pool?: ApiKeyPool;
}

/** 只拥有冻结 catalog 的调度；HTTP、业务预算和持久化均由既有 owner 管理。 */
export class ApiKeyPool {
  private readonly keys: readonly ProviderApiKey[];
  private readonly next: Int32Array;
  private readonly previous: Int32Array;
  private readonly available: Uint8Array;
  private readonly positions = new Map<string, number>();
  private readonly failures: Set<string>;
  private cursor = 0;
  private count: number;
  private leases = 0;
  private disposed = false;
  private readonly closing = new AbortController();
  private readonly cooling = new ApiKeyCooldownQueue();
  private readonly modelCooldowns = new ApiKeyModelCooldownMap();
  private readonly routing: ApiKeyRouting;
  private readonly recovery = new RoutingRecovery();
  private readonly ids: readonly string[];
  constructor(
    readonly sourceKeys: readonly ProviderApiKey[],
    private readonly state?: ApiKeyFailoverState,
    private readonly shared = new RateLimitWindow(),
    private readonly quota?: { providerId: string; client: ApiKeySharedQuotaClient },
    private readonly recoveryNow: () => number = Date.now,
  ) {
    this.routing = new ApiKeyRouting(this.recovery, this.recoveryNow, quota);
    this.keys = sourceKeys.filter((key) => key.enabled !== false && key.apiKey.trim().length > 0);
    this.ids = this.keys.map((key) => key.id);
    if (!this.keys.length) throw new Error("No enabled API key is configured");
    const length = this.keys.length;
    this.count = length;
    this.failures = state?.failedKeyIds ?? new Set();
    this.next = new Int32Array(length);
    this.previous = new Int32Array(length);
    this.available = new Uint8Array(length).fill(1);
    for (let index = 0; index < length; index++) {
      const id = this.keys[index]!.id;
      if (this.positions.has(id)) throw new Error("API key IDs must be unique");
      this.positions.set(id, index);
      this.next[index] = (index + 1) % length;
      this.previous[index] = (index + length - 1) % length;
    }
    this.cursor = (state?.nextIndex ?? 0) % length;
    for (const id of this.failures) this.remove(id);
  }

  get activeLeaseCount(): number {
    return this.leases;
  }
  get routingEnabled(): boolean {
    return this.routing.enabled;
  }
  get availableCount(): number {
    this.restoreExpired();
    return this.count;
  }
  get coolingKeyCount(): number {
    this.restoreExpired();
    return this.cooling.size;
  }

  async acquire(
    signal?: AbortSignal,
    outsideTicket: (wait: () => Promise<void>, signal?: AbortSignal) => Promise<void> = (wait) =>
      wait(),
    context?: RoutingRequest,
  ): Promise<ApiKeyLease> {
    const unavailable = (id: string, model?: string) => this.routingUnavailable(id, model);
    const retryAt = (id: string, model?: string) => this.routeRetryAt(id, model);
    return acquireApiKeyLease(
      {
        signal: AbortSignal.any([
          this.closing.signal,
          this.shared.signal,
          ...(signal ? [signal] : []),
        ]),
        waitMs: () => this.waitMs(context?.modelKey),
        indexReady: () => this.routing.indexReady(context),
        prepareInline: (bounded) =>
          this.routing.prepareInline(this.ids, unavailable, context, retryAt, bounded),
        prepareIndex: (bounded) =>
          this.routing.prepareIndex(this.ids, unavailable, context, retryAt, bounded),
        reserve: (exclusions) => this.reserve(context, exclusions),
        ...(this.quota
          ? {
              prepareShared: (lease: ApiKeyLease, bounded: AbortSignal) =>
                this.quota!.client.prepare(this.quota!.providerId, lease, bounded),
            }
          : {}),
      },
      outsideTicket,
    );
  }
  private routeRetryAt(id: string, modelKey?: string): number | undefined {
    return this.recovery.retryAt(this.routing.recoveryResources(id, modelKey).all);
  }
  private routingUnavailable(id: string, modelKey?: string): boolean {
    return (
      !this.available[this.positions.get(id)!] ||
      !this.recovery.available(this.routing.recoveryResources(id, modelKey).all, this.recoveryNow())
    );
  }

  configureRouting(policy?: ProviderRoutingPolicy | null, keys = this.sourceKeys): void {
    this.routing.configure(policy, keys);
  }

  async observeSharedQuota(
    snapshot: ApiKeyQuotaSnapshot,
    coversThroughSeq?: number,
  ): Promise<void> {
    if (!this.quota || !snapshot.poolId) throw new RoutingError("routing-capability-required");
    const updates = this.routing.observeQuota(snapshot);
    await this.quota.client.coordinator.observe(
      this.quota.providerId,
      snapshot.poolId,
      updates,
      coversThroughSeq,
    );
  }
  observeRoutingQuota(snapshot: ApiKeyQuotaSnapshot): void {
    this.routing.observeQuota(snapshot);
  }
  readRoutingDiagnostics(input?: { offset?: number; limit?: number; revision?: number }) {
    return apiKeyLocalDiagnostics(
      this.routing.readDiagnostics(input),
      Boolean(this.quota),
      this.failures,
      (id) => !this.available[this.positions.get(id)!],
    );
  }

  async readRuntimeDiagnostics(input?: { offset?: number; limit?: number; revision?: number }) {
    return readApiKeyRuntimeDiagnostics(
      this.quota?.providerId ?? "",
      this.readRoutingDiagnostics(input),
      this.quota?.client,
      this.routing.readRuntimeDiagnostics(),
      this.recovery.inspect(this.recoveryNow()),
      this.recoveryNow(),
    );
  }

  reserve(context?: RoutingRequest, exclusions?: ApiKeyAcquireExclusions): ApiKeyLease {
    if (this.disposed) throw new Error("API key pool has been disposed");
    if (this.waitMs(context?.modelKey) > 0)
      throw new Error("API keys are cooling; acquire must wait before sending");
    while (this.count && this.failures.has(this.keys[this.cursor]!.id))
      this.remove(this.keys[this.cursor]!.id);
    const probe = this.count === 0;
    let reservation: ReturnType<ApiKeyRouting["reserve"]>;
    try {
      reservation = this.routing.reserve(
        this.ids,
        (id, modelKey) => this.routingUnavailable(id, modelKey),
        context,
        (id, modelKey) => this.routeRetryAt(id, modelKey),
        exclusions,
      );
    } catch (error) {
      throw apiKeyRecoveryError(
        error,
        this.recovery,
        this.ids,
        (id) => this.routing.recoveryResources(id, context?.modelKey).all,
        this.recoveryNow(),
      );
    }
    const index = reservation
      ? this.positions.get(reservation.routeId)!
      : probe
        ? this.keys.length - 1
        : this.cursor;
    const key = this.keys[index]!;
    const resources = this.routing.recoveryResources(key.id, context?.modelKey);
    const permit = reservation
      ? this.recovery.reserve(resources.all, String(reservation.sequence), this.recoveryNow())
      : undefined;
    if (permit?.probes.length) this.routing.touch(key.id);
    if (!probe) this.cursor = this.next[index]!;
    if (this.state) this.state.nextIndex = this.cursor;
    this.leases++;
    let statusCode: number | undefined;
    let rejected = false;
    let rejectedPoolId: string | undefined;
    let released = false;
    let rateObserved = false;
    let started = false,
      ended = false;
    const endOutcome = (success: boolean) =>
      context?.signal?.aborted || this.closing.signal.aborted
        ? "cancelled"
        : success
          ? "unknown"
          : "failed";
    const canRotate = () =>
      rejected &&
      !reservation?.hardBound &&
      !probe &&
      !this.disposed &&
      this.shared.remainingMs() === 0 &&
      (reservation
        ? hasAlternateApiKey({
            keys: this.keys,
            failedKeyId: key.id,
            failedPoolId: rejectedPoolId,
            isUnavailable: (id) => this.routingUnavailable(id, context?.modelKey),
          })
        : this.availableCount > 0);
    return {
      key,
      ...(reservation?.sharedQuotaInput
        ? {
            sharedQuotaInput: reservation.sharedQuotaInput,
            sharedQuotaWindows: reservation.sharedQuotaWindows,
            privateQuotaWindows: reservation.privateQuotaWindows,
          }
        : {}),
      ...(reservation
        ? {
            observeUsage: (usage: RoutingFinish) => {
              if (permit) this.recovery.observe(permit, usage.outcome, this.recoveryNow());
              reservation.observeUsage(usage);
            },
            begin: () => {
              if (permit) this.recovery.dispatch(permit, this.recoveryNow());
              try {
                const accepted = reservation.dispatch();
                if (accepted) started = true;
                return accepted;
              } catch (error) {
                if (permit) this.recovery.rollbackUnsent(permit);
                throw error;
              }
            },
            end: (success: boolean) => {
              if (ended) return;
              ended = true;
              const outcome = endOutcome(success);
              if (
                permit &&
                started &&
                !success &&
                statusCode === undefined &&
                outcome !== "cancelled" &&
                !reservation.sharedQuotaInput
              )
                this.recovery.fail(permit, [resources.model], this.recoveryNow() + 1000);
              if (permit) this.recovery.finish(permit, outcome, this.recoveryNow());
              reservation.finish({ statusCode, outcome });
            },
          }
        : {}),
      get canRotate() {
        return canRotate();
      },
      observe: (status, headers = new Headers(), options?: ApiKeyObserveOptions) => {
        if (released || this.disposed) return;
        statusCode = status;
        if (reservation) reservation.observeHeaders(headers);
        else this.routing.observe(key.id, headers, undefined, context?.modelKey);
        if (rateObserved) return;
        const now = this.recoveryNow();
        const decision = resolveApiKeyObservePolicy({
          status,
          headers,
          options,
          routed: Boolean(permit),
          quotaPoolId: key.routing?.quotaPoolId,
          resources,
          now,
        });
        if (!decision) return;
        rateObserved = true;
        // 请求级拒绝也要记住已处理，防止最终回执丢失作用域后重复写成全渠道限流。
        if (decision === "request") return;
        if (decision === "revoke") {
          rejected = true;
          this.failures.add(key.id);
          this.remove(key.id);
          return;
        }
        if (permit) {
          if (decision.affected && !reservation?.sharedQuotaInput)
            this.routing.windows.failHttp(permit, decision.affected, now, decision.feedback);
          if (decision.rejectedPoolId) rejectedPoolId = decision.rejectedPoolId;
          rejected = decision.rejected;
          this.routing.touch(key.id);
          return;
        }
        const until = this.shared.now() + decision.delayMs;
        if (decision.scope === "model" && context?.modelKey)
          return this.modelCooldowns.extend(key.id, context.modelKey, until);
        if (!decision.rejected || decision.scope === "model")
          return this.shared.extend(decision.delayMs, decision.resetAt);
        rejected = true;
        for (const i of affectedKeyIndexes(this.keys, index, decision.rejectedPoolId)) {
          this.cooling.extend(i, until);
          this.remove(this.keys[i]!.id);
        }
      },
      release: () => {
        if (released) return;
        released = true;
        if (reservation && !started) {
          if (permit) this.recovery.cancel(permit);
          reservation.cancel();
          if (permit?.probes.length) this.routing.touch(key.id);
        }
        this.leases--;
      },
    };
  }

  dispose(): void {
    this.disposed = true;
    this.closing.abort(new DOMException("API key pool disposed", "AbortError"));
    this.cooling.clear();
    this.modelCooldowns.clear();
    this.failures.clear();
    this.positions.clear();
    this.routing.dispose();
    this.recovery.clear();
  }

  private waitMs(modelKey?: string): number {
    this.restoreExpired();
    const coolingWait =
      this.count === 0 && this.cooling.nextDeadline !== undefined
        ? Math.max(0, this.cooling.nextDeadline - this.shared.now())
        : 0;
    const modelWait = this.modelCooldowns.minRemainingMs(this.ids, modelKey, this.shared.now());
    return Math.max(this.shared.remainingMs(), coolingWait, modelWait);
  }
  private restoreExpired(): void {
    let index: number | undefined;
    while ((index = this.cooling.popDue(this.shared.now())) !== undefined) {
      if (this.failures.has(this.keys[index]!.id) || this.available[index]) continue;
      if (this.count === 0) {
        this.next[index] = index;
        this.previous[index] = index;
        this.cursor = index;
      } else {
        const tail = this.previous[this.cursor]!;
        this.next[tail] = index;
        this.previous[index] = tail;
        this.next[index] = this.cursor;
        this.previous[this.cursor] = index;
      }
      this.available[index] = 1;
      this.routing.touch(this.keys[index]!.id);
      this.count++;
    }
  }

  private remove(id: string): void {
    const index = this.positions.get(id);
    if (index === undefined || !this.available[index]) return;
    this.available[index] = 0;
    this.routing.touch(id);
    this.count--;
    const next = this.next[index]!;
    const previous = this.previous[index]!;
    this.next[previous] = next;
    this.previous[next] = previous;
    if (this.cursor === index) this.cursor = next;
  }
}
