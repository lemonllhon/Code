import { providerAccountQuotaSchema, type ProviderAccountQuota } from "@lcode/shared";
import type { StoredAccount } from "./providerAccountStoreSchema.js";
import {
  normalizeProviderAccountQuota,
  lastSuccessfulReading,
  retainPartialWindows,
} from "./providerAccountQuotaNormalization.js";
import { enrichProviderAccountQuota } from "./providerAccountAuthProjection.js";
import {
  type QuotaHost,
  createQuotaProbeLimiter,
  executeLockedDriverQuotaRead,
  waitForQuotaRead as abortable,
} from "./providerAccountQuotaContext.js";
import { createServiceLogger } from "#src/foundation/logger/serviceLogger.js";

interface QuotaSnapshot {
  readStartedAt: number;
  revision: number;
  expiresAt: number;
  value: ProviderAccountQuota;
}
interface CachedQuota extends QuotaSnapshot {
  routingEpoch: number;
  generation: number;
  routingFailures: number;
  routingRetryAt?: number;
  lastReady?: QuotaSnapshot;
}
interface Flight {
  printOnly: boolean;
  generation: number;
  promise: Promise<ProviderAccountQuota>;
  controller: AbortController;
}
const TTL = 60_000;
const TIMEOUT = 30_000;
const ROUTING_RETRY_BASE = 1000;
const ROUTING_RETRY_MAX = 30_000;
const log = createServiceLogger("provider-account-quota");

function nearLimitRefreshAt(value: ProviderAccountQuota): number {
  if (value.stale || !value.checkedAt) return Infinity;
  const nearLimit = value.windows.some(
    (window) =>
      window.kind !== "informational" &&
      ((window.usedPercent ?? 0) >= 95 ||
        (window.remaining !== undefined &&
          window.limit !== undefined &&
          window.limit > 0 &&
          window.remaining / window.limit <= 0.05)),
  );
  return nearLimit ? Date.parse(value.checkedAt) + 15_000 : Infinity;
}

// 提前读取失败只能改变展示和退避。保留原修订和原有效期，避免无故开启单次探测或放过已耗尽的窗口。
function retainReady(cached: CachedQuota, now: number): QuotaSnapshot | undefined {
  const { value, readStartedAt, revision, expiresAt } = cached.lastReady ?? cached;
  if (value.status !== "ready" || value.stale || value.partial) return;
  let until = Math.min(expiresAt, nearLimitRefreshAt(value));
  for (const window of value.windows) {
    for (const deadline of [window.resetAt, window.expiresAt, window.expiringAt])
      if (deadline) until = Math.min(until, Date.parse(deadline));
  }
  if (until > now) return { value, readStartedAt, revision, expiresAt: until };
}

/** Host-owned transient cache. Credentials and last-success readings never leave their account. */
export class ProviderAccountQuotas {
  #revision = 0;
  readonly #cache = new Map<string, CachedQuota>();
  readonly #flights = new Map<string, Flight>();
  readonly #runProbe = createQuotaProbeLimiter(4);
  constructor(
    private readonly host: QuotaHost,
    private readonly now = Date.now,
  ) {}
  peek(
    connectionId: string,
    generation: number,
    routingEpoch?: number,
  ): { revision: number; readStartedAt?: number; value: ProviderAccountQuota } | undefined {
    const cached = this.#cache.get(connectionId);
    // token 轮换不是新额度；只有授权身份代次相同才允许调度投影继续使用旧读数。
    if (
      !cached ||
      (routingEpoch !== undefined
        ? cached.routingEpoch !== routingEpoch
        : cached.generation !== generation)
    )
      return undefined;
    const now = this.now();
    const snapshot =
      cached.lastReady && cached.lastReady.expiresAt > now ? cached.lastReady : cached;
    return {
      revision: snapshot.revision,
      readStartedAt: snapshot.readStartedAt,
      value: { ...snapshot.value, stale: snapshot.value.stale || snapshot.expiresAt <= now },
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
    // 路由复用 get 的 TTL/flight 补齐读取；取消仅撤销本等待者，不终止 Host 共有读取。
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
                  nearLimitRefreshAt(cached.value) <= this.now())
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
    const accounts = await this.host.read();
    const account = accounts.find((a) => a.connectionId === connectionId);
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
      return enrichProviderAccountQuota(
        structuredClone(cached.value),
        account,
        accounts,
        this.now(),
      );
    const printOnly =
      account.channelId === "antigravity-cli" && force && recoveryRevision === undefined;
    const existing = this.#flights.get(connectionId) ?? active;
    if (existing?.generation === account.generation && !existing.controller.signal.aborted) {
      const value = await existing.promise;
      // 显式刷新必须执行 CLI print 查询。先让普通读取完成，保持账号唯一写入顺序。
      if (printOnly && !existing.printOnly) return this.#get(connectionId, force, recoveryRevision);
      const latestAccounts = await this.host.read();
      const latestAccount = latestAccounts.find((a) => a.connectionId === connectionId) ?? account;
      return enrichProviderAccountQuota(
        structuredClone(value),
        latestAccount,
        latestAccounts,
        this.now(),
      );
    }
    // 外部窗口已推进凭据版本时，旧读取即使忽略取消，也没有写缓存的资格。
    existing?.controller.abort();
    const controller = this.host.track(connectionId);
    const flight = { generation: account.generation, controller, printOnly } as Flight;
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
    const settled = await flight.promise;
    const latestAccounts = await this.host.read();
    const latestAccount = latestAccounts.find((a) => a.connectionId === connectionId) ?? account;
    return enrichProviderAccountQuota(
      structuredClone(settled),
      latestAccount,
      latestAccounts,
      this.now(),
    );
  }
  async #read(
    account: StoredAccount,
    flight: Flight,
    previous?: ProviderAccountQuota,
  ): Promise<ProviderAccountQuota> {
    const { connectionId, channelId } = account,
      { controller } = flight;
    const readStartedAt = this.now();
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
      const operation = this.#runProbe(controller.signal, () =>
        executeLockedDriverQuotaRead({
          host: this.host,
          account,
          signal: controller.signal,
          printOnly: flight.printOnly,
          assertCurrent,
          advanced: () => {
            generation++;
            flight.generation = generation;
          },
        }),
      );
      const raw = await abortable(operation, controller.signal);
      await assertCurrent();
      reading = normalizeProviderAccountQuota(channelId, raw, this.now());
      if ((channelId === "workbuddy-ai" || channelId === "workbuddy") && this.host.observeUsage) {
        const observation = await abortable(
          this.host.observeUsage(account, controller.signal),
          controller.signal,
        );
        await assertCurrent();
        // 本地显示不能挤掉第 100 个真实硬限制；没有空位时保留全部厂商窗口。
        if (observation && reading.windows.length < 100)
          reading.windows = [...reading.windows, observation];
      }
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
    const sameEpoch = cached?.routingEpoch === (latest.routingEpoch ?? 0);
    const previousFailures = sameEpoch ? cached.routingFailures : 0;
    const requestFailed = value.status === "error" && value.error === "request_failed";
    const retryable = requestFailed || value.partial === true;
    const routingFailures = retryable ? Math.min(previousFailures + 1, 6) : 0;
    const now = this.now();
    const lastReady = sameEpoch && requestFailed ? retainReady(cached, now) : undefined;
    // 短退避先于原读数到期时，正常请求不必再次等待故障中的额度接口。强制刷新仍复用同一 flight。
    const routingRetryAt = retryable
      ? Math.max(
          lastReady?.expiresAt ?? 0,
          now + Math.min(ROUTING_RETRY_BASE * 2 ** (routingFailures - 1), ROUTING_RETRY_MAX),
        )
      : undefined;
    this.#cache.set(connectionId, {
      readStartedAt,
      routingEpoch: latest.routingEpoch ?? 0,
      revision: ++this.#revision,
      generation,
      expiresAt: now + TTL,
      routingFailures,
      routingRetryAt,
      lastReady,
      value,
    });
    if (value.status === "ready" && !value.stale && !value.partial) {
      // 拒绝与下一次发送间可能发生多次刷新。同步交给唯一调度器，观察失败不能回滚真实额度。
      try {
        this.host.observeQuotaRead?.(latest);
      } catch {
        log.warn(undefined, "额度恢复核验失败，保留原冷却", { channelId });
      }
    }
    if (retryable)
      log.warn(undefined, "额度读取暂不可验证，路由将在退避后自动刷新", {
        channelId,
        status: value.status,
        error: value.error,
        printOnly: flight.printOnly,
        failures: routingFailures,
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
