import {
  providerAccountQuotaSchema,
  type ProviderAccountQuota,
  type ProviderAccountQuotaWindow,
} from "@lcode/shared";
import type { AuthDriver, AuthDriverContext } from "@lcode/provider-node";
import type { StoredAccount } from "./providerAccountStoreSchema.js";
import { normalizeProviderAccountQuota } from "./providerAccountQuotaNormalization.js";
import { createServiceLogger } from "../logger/serviceLogger.js";

interface QuotaHost {
  read(): Promise<StoredAccount[]>;
  driver(account: StoredAccount): Promise<AuthDriver>;
  context(account: StoredAccount, signal: AbortSignal): AuthDriverContext;
  track(id: string): AbortController;
  untrack(id: string, controller: AbortController): void;
  withAccountLock<T>(account: StoredAccount, operation: () => Promise<T>): Promise<T>;
  closed(): boolean;
}
interface CachedQuota {
  routingEpoch: number;
  revision: number;
  generation: number;
  expiresAt: number;
  routingFailures: number;
  routingRetryAt?: number;
  value: ProviderAccountQuota;
}
interface Flight {
  generation: number;
  promise: Promise<ProviderAccountQuota>;
  controller: AbortController;
}
const TTL = 60_000;
const TIMEOUT = 30_000;
const ROUTING_RETRY_BASE = 1000;
const ROUTING_RETRY_MAX = 30_000;
const log = createServiceLogger("provider-account-quota");

function lastSuccessfulReading(previous?: ProviderAccountQuota): Partial<ProviderAccountQuota> {
  if (!previous?.checkedAt) return {};
  // 失败只能回显同一账号上一份成功事实，账期和部分成功标记须与其窗口一起保留。
  const { windows, checkedAt, plan, balance, partial, planExpiresAt, renewal } = previous;
  return {
    windows: windows.map((window) => ({ ...window, quality: "stale" as const })),
    checkedAt,
    stale: true,
    ...(plan ? { plan } : {}),
    ...(balance ? { balance } : {}),
    ...(partial ? { partial } : {}),
    ...(planExpiresAt ? { planExpiresAt } : {}),
    ...(renewal ? { renewal } : {}),
  };
}

function windowSource(window: ProviderAccountQuotaWindow): string {
  // 沿用原窗口身份，只比较原来源字段；不制造新 resource id、账期或覆盖水位。
  return JSON.stringify([
    /^window-|^group-|^bucket-/u.test(window.id) ? window.name : undefined,
    window.unit,
    window.pool,
    window.modelId,
    window.scope,
    window.quotaPoolId,
    window.includedModelIds,
    window.excludedModelIds,
  ]);
}
function retainPartialWindows(
  reading: ReturnType<typeof normalizeProviderAccountQuota>,
  previous?: ProviderAccountQuota,
): ReturnType<typeof normalizeProviderAccountQuota> {
  if (reading.status === "error" || reading.status === "unsupported") return reading;
  let partial = reading.partial === true;
  const windows: ProviderAccountQuotaWindow[] = [];
  const conflicts = new Set<string>();
  for (const window of reading.windows) {
    const index = windows.findIndex((current) => current.id === window.id);
    if (index < 0) windows.push(window);
    else {
      // 重复 id 的提示/无限行可能遮住真实限制；保留原 resource id，去掉矛盾权限并交给原独占探测。
      partial = true;
      conflicts.add(window.id);
      const first = windows[index]!;
      windows[index] = {
        id: first.id,
        name: first.name,
        ...(first.unit ? { unit: first.unit } : {}),
        kind: "unknown",
        quality: "partial",
      };
    }
  }
  for (const prior of previous?.checkedAt ? previous.windows : []) {
    if (
      conflicts.has(prior.id) ||
      prior.unlimited ||
      prior.kind === "informational" ||
      prior.id === "reset-credits"
    )
      continue;
    const index = windows.findIndex((window) => window.id === prior.id);
    // 部分结果换了来源不能覆盖原事实；完整权威读取必须接受套餐/模型成员变化，避免旧来源永久阻断恢复。
    if (partial && index >= 0 && windowSource(windows[index]!) !== windowSource(prior)) {
      partial = true;
      windows[index] = { ...prior, quality: "stale" };
    }
  }
  // 来源冲突也属于部分读取；将本次遗漏的原限制事实一并保留，恢复仍走同一缓存和退避。
  if (partial && previous?.checkedAt)
    for (const prior of previous.windows)
      if (
        !prior.unlimited &&
        prior.kind !== "informational" &&
        prior.id !== "reset-credits" &&
        !windows.some((window) => window.id === prior.id)
      )
        windows.push({ ...prior, quality: "stale" });
  if (windows.length > 100) {
    // DTO 有界时优先保留原限制事实；新显示行可以在下一次完整读取恢复。
    const retained = windows.filter((window) => window.quality === "stale");
    return {
      ...reading,
      partial: true,
      windows: [...retained, ...windows.filter((window) => window.quality !== "stale")].slice(
        0,
        100,
      ),
    };
  }
  return { ...reading, ...(partial ? { partial: true } : {}), windows };
}

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new DOMException("Quota read cancelled", "AbortError"));
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    void promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

/** Host-owned transient cache. Credentials and last-success readings never leave their account. */
export class ProviderAccountQuotas {
  #revision = 0;
  readonly #cache = new Map<string, CachedQuota>();
  readonly #flights = new Map<string, Flight>();
  constructor(
    private readonly host: QuotaHost,
    private readonly now = Date.now,
  ) {}

  peek(
    connectionId: string,
    generation: number,
    routingEpoch?: number,
  ): { revision: number; value: ProviderAccountQuota } | undefined {
    const cached = this.#cache.get(connectionId);
    // token 轮换不是新额度；只有授权身份代次相同才允许调度投影继续使用旧读数。
    if (
      !cached ||
      (routingEpoch !== undefined
        ? cached.routingEpoch !== routingEpoch
        : cached.generation !== generation)
    )
      return undefined;
    return {
      revision: cached.revision,
      value: { ...cached.value, stale: cached.value.stale || cached.expiresAt <= this.now() },
    };
  }

  invalidate(connectionId: string): void {
    this.#flights.get(connectionId)?.controller.abort();
    this.#flights.delete(connectionId);
    this.#cache.delete(connectionId);
  }
  dispose(): void {
    for (const id of this.#flights.keys()) this.invalidate(id);
    this.#cache.clear();
  }
  #empty(
    connectionId: string,
    status: ProviderAccountQuota["status"],
    channelId?: string,
  ): ProviderAccountQuota {
    return {
      connectionId,
      ...(channelId ? { channelId } : {}),
      source: "upstream",
      status,
      windows: [],
      stale: false,
    };
  }
  routingRetryAt(connectionIds: readonly string[]): number | undefined {
    // 账号复读或策略读取可能跨过截止时间；已到期仍是恢复事实，由下一 attempt 准备新读数。
    const deadlines = connectionIds
      .map((id) => this.#cache.get(id)?.routingRetryAt)
      .filter((at): at is number => at !== undefined);
    return deadlines.length ? Math.min(...deadlines) : undefined;
  }
  async prepareRouting(connectionIds: readonly string[], signal: AbortSignal): Promise<void> {
    const ids = [...new Set(connectionIds)];
    let next = 0;
    const check = () => {
      signal.throwIfAborted();
      if (this.host.closed())
        throw new DOMException("Provider account service closed", "AbortError");
    };
    check();
    // 原路由只 peek 陈旧读数，探测后没有新修订便会一直拒绝；复用 get 的 TTL/flight，
    // 在预留和推理账号锁之前补齐读取。取消仅撤销本等待者，不终止 Host 共有读取。
    await Promise.all(
      Array.from({ length: Math.min(4, ids.length) }, async () => {
        while (next < ids.length) {
          check();
          const id = ids[next++]!;
          const cached = this.#cache.get(id);
          // 展示失败缓存不能锁住路由 60 秒；到期复用原读取 flight 恢复，不清探测或消费借记。
          await abortable(
            this.#get(
              id,
              false,
              (cached?.routingRetryAt !== undefined && cached.routingRetryAt <= this.now()) ||
                (cached &&
                  cached.routingRetryAt === undefined &&
                  !cached.value.stale &&
                  this.now() - Date.parse(cached.value.checkedAt ?? "") >= 15_000 &&
                  cached.value.windows.some(
                    (window) =>
                      window.kind !== "informational" &&
                      ((window.usedPercent ?? 0) >= 95 ||
                        (window.remaining !== undefined &&
                          window.limit !== undefined &&
                          window.limit > 0 &&
                          window.remaining / window.limit <= 0.05)),
                  ))
                ? cached.revision
                : undefined,
            ),
            signal,
          );
          check();
        }
      }),
    );
    check();
  }
  async get(connectionId: string, force = false): Promise<ProviderAccountQuota> {
    return this.#get(connectionId, force);
  }
  async #get(
    connectionId: string,
    force: boolean,
    recoveryRevision?: number,
  ): Promise<ProviderAccountQuota> {
    if (!connectionId || typeof connectionId !== "string" || typeof force !== "boolean")
      throw new Error("Invalid quota request");
    if (this.host.closed())
      return { ...this.#empty(connectionId, "error"), error: "service_closed" };
    const active = this.#flights.get(connectionId);
    const account = (await this.host.read()).find((a) => a.connectionId === connectionId);
    if (!account || !account.enabled) {
      this.invalidate(connectionId);
      return this.#empty(connectionId, account ? "disabled" : "removed", account?.channelId);
    }
    const cached = this.#cache.get(connectionId);
    // 账号异步复读期间另一等待者可能已恢复缓存；旧修订的恢复请求不能再强刷新读数。
    const recover = recoveryRevision !== undefined && cached?.revision === recoveryRevision;
    if (
      !force &&
      !recover &&
      cached?.generation === account.generation &&
      cached.expiresAt > this.now()
    )
      return structuredClone(cached.value);
    const existing = this.#flights.get(connectionId) ?? active;
    if (existing?.generation === account.generation && !existing.controller.signal.aborted)
      return structuredClone(await existing.promise);
    // 外部窗口已推进凭据版本时，旧读取即使忽略取消，也没有写缓存的资格。
    existing?.controller.abort();
    const controller = this.host.track(connectionId);
    const flight = { generation: account.generation, controller } as Flight;
    // token 轮换不改变额度身份；刷新失败不能把同一授权已知的耗尽事实丢成未知。
    const previous =
      cached?.routingEpoch === (account.routingEpoch ?? 0) ? cached.value : undefined;
    flight.promise = this.#read(account, flight, previous)
      .catch(() => ({
        ...this.#empty(connectionId, "error", account.channelId),
        error: "request_failed" as const,
        attemptedAt: new Date(this.now()).toISOString(),
        ...lastSuccessfulReading(previous),
      }))
      .finally(() => {
        // 最终本地复读或DTO校验也可能失败；所有终态都须释放flight，避免手动刷新永久复用拒绝结果。
        if (this.#flights.get(connectionId) === flight) this.#flights.delete(connectionId);
      });
    this.#flights.set(connectionId, flight);
    return structuredClone(await flight.promise);
  }
  async #read(
    account: StoredAccount,
    flight: Flight,
    previous?: ProviderAccountQuota,
  ): Promise<ProviderAccountQuota> {
    const { connectionId, channelId } = account,
      { controller } = flight;
    const timer = setTimeout(() => controller.abort(), TIMEOUT);
    let generation = account.generation;
    let reading: ReturnType<typeof normalizeProviderAccountQuota>;
    let changed = false;
    const current = async () =>
      (await this.host.read()).find((a) => a.connectionId === connectionId);
    const assertCurrent = async () => {
      controller.signal.throwIfAborted();
      const latest = await current();
      if (!latest?.enabled || latest.generation !== generation || latest.channelId !== channelId) {
        changed = true;
        throw new Error("Stale quota read");
      }
      return latest;
    };
    try {
      const operation = this.host.withAccountLock(account, async () => {
        const latest = await assertCurrent();
        const driver = await this.host.driver(latest);
        if (!driver.quota) return { status: "unsupported" };
        const context = this.host.context(latest, controller.signal);
        return driver.quota({
          ...context,
          read: async () => {
            await assertCurrent();
            return context.read();
          },
          write: async (grant) => {
            await assertCurrent();
            await context.write(grant);
            // 当前quota自行刷新token是同一读取；只有这次CAS成功可接受下一代凭据。
            generation++;
            flight.generation = generation;
          },
        });
      });
      const raw = await abortable(operation, controller.signal);
      await assertCurrent();
      reading = normalizeProviderAccountQuota(channelId, raw, this.now());
    } catch {
      reading = {
        status: "error",
        windows: [],
        error: changed ? "account_changed" : "request_failed",
      };
    } finally {
      clearTimeout(timer);
      this.host.untrack(connectionId, controller);
    }
    const latest = await current();
    if (this.host.closed() || !latest || !latest.enabled) {
      return this.host.closed()
        ? { ...this.#empty(connectionId, "error", channelId), error: "service_closed" }
        : this.#empty(connectionId, latest ? "disabled" : "removed", channelId);
    }
    if (
      latest.generation !== generation ||
      latest.channelId !== channelId ||
      this.#flights.get(connectionId) !== flight
    ) {
      return { ...this.#empty(connectionId, "error", channelId), error: "account_changed" };
    }
    reading = retainPartialWindows(reading, previous);
    const attemptedAt = new Date(this.now()).toISOString();
    const value = providerAccountQuotaSchema.parse({
      ...this.#empty(connectionId, reading.status, channelId),
      ...reading,
      attemptedAt,
      ...(reading.status === "ready"
        ? { checkedAt: attemptedAt }
        : reading.status === "unknown" &&
            previous?.checkedAt &&
            reading.windows.some((window) => window.quality === "stale")
          ? // 部分空结果仍携带旧事实；成功时间不能在中间丢失，否则下一次失败会清掉额度与 probe 约束。
            { checkedAt: previous.checkedAt }
          : {}),
      ...(reading.status === "error" ? lastSuccessfulReading(previous) : {}),
    });
    const cached = this.#cache.get(connectionId);
    const previousFailures =
      cached?.routingEpoch === (latest.routingEpoch ?? 0) ? cached.routingFailures : 0;
    const retryable =
      (value.status === "error" && value.error === "request_failed") || value.partial === true;
    const routingFailures = retryable ? Math.min(previousFailures + 1, 6) : 0;
    const routingRetryAt = retryable
      ? this.now() + Math.min(ROUTING_RETRY_BASE * 2 ** (routingFailures - 1), ROUTING_RETRY_MAX)
      : undefined;
    this.#cache.set(connectionId, {
      routingEpoch: latest.routingEpoch ?? 0,
      revision: ++this.#revision,
      generation,
      expiresAt: this.now() + TTL,
      routingFailures,
      routingRetryAt,
      value,
    });
    if (retryable)
      log.warn(undefined, "额度读取暂不可验证，路由将在退避后自动刷新", {
        channelId,
        status: value.status,
        stale: value.stale,
        partial: value.partial === true,
        revision: this.#revision,
        retryAt: routingRetryAt,
      });
    else if (previousFailures > 0 && value.status === "ready")
      log.info(undefined, "额度读取已恢复", { channelId, status: value.status });
    return value;
  }
}
