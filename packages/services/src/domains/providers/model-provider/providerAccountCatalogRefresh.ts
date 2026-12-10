import { readAntigravityAccountIssue } from "@lcode/shared";
import { z } from "zod";
import type { AuthDriver, AuthDriverContext } from "@lcode/provider-node";
import type { ProviderAccountView } from "@lcode/shared";
import { modelSchema, type StoredAccount } from "./providerAccountStoreSchema.js";
import { createServiceLogger } from "#src/foundation/logger/serviceLogger.js";

const log = createServiceLogger("provider-catalog");
// 空闲 Codex 目录按日维护；手动刷新与推理前凭据/额度准备仍经各自原 owner 即时执行。
const catalogTtl = (channel: string) => (channel === "codex" ? 86400_000 : 45 * 60_000);

interface CatalogHost {
  read(): Promise<StoredAccount[]>;
  driver(account: StoredAccount): Promise<AuthDriver>;
  context(
    account: StoredAccount,
    signal: AbortSignal,
  ): AuthDriverContext & { isCurrent(current: StoredAccount): boolean };
  track(id: string): AbortController;
  untrack(id: string, controller: AbortController): void;
  withAccountLock<T>(account: StoredAccount, operation: () => Promise<T>): Promise<T>;
  mutate(update: (accounts: StoredAccount[]) => void): Promise<void>;
  publish(silent?: boolean): Promise<ProviderAccountView>;
}

/** 目录刷新只经原账号 owner 提交；提取编排以免展示/签到职责继续挤入账号服务。 */
export async function refreshProviderAccountCatalog(
  host: CatalogHost,
  connectionId: string,
  now = Date.now,
  automatic = false,
) {
  const account = (await host.read()).find((item) => item.connectionId === connectionId);
  if (!account) throw new Error("Unknown account");
  if (!account.enabled || account.authorizationStatus === "expired") return host.publish();
  const controller = host.track(connectionId),
    context = host.context(account, controller.signal);
  let timedOut = false;
  // 自动扫描不能无限占用外部 IO；取消只撤销提交资格，原锁仍等待实际读取/轮换结束。
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 60_000);
  timer.unref?.();
  try {
    const catalog = await host.withAccountLock(account, async () => {
      controller.signal.throwIfAborted();
      // 其它窗口可能已在同一账号锁内刷新；自动扫描必须复读持久化时间，不能重复查询。
      if (automatic) {
        const current = (await host.read()).find((item) => item.connectionId === connectionId);
        const checked = Date.parse(current?.catalogCheckedAt ?? "");
        if (
          !current?.enabled ||
          current.authorizationStatus === "expired" ||
          (Number.isFinite(checked) && now() - checked < catalogTtl(current.channelId))
        )
          return undefined;
      }
      const driver = await host.driver(account);
      return driver.modelCatalog
        ? driver.modelCatalog(context)
        : { models: await driver.models(context), fallback: false };
    });
    if (!catalog) return host.publish(automatic);
    const models = z.array(modelSchema).parse(catalog.models);
    await host.mutate((accounts) => {
      controller.signal.throwIfAborted();
      const current = accounts.find((item) => item.connectionId === connectionId);
      // 其他 Host 重新授权时本地 controller 未必取消；检查实际读取/刷新的凭据代次。
      if (!current || !context.isCurrent(current)) throw new Error("Stale model catalog");
      // 静态 fallback 不是新事实，不能使成功目录及其计费元数据静默缩水。
      // 成功的空目录也是账号事实；旧记录没有成功时间时已有非空模型仍优先。
      if (!catalog.fallback || (!current.catalogCheckedAt && !current.models.length))
        current.models = models;
      if (catalog.fallback)
        current.error = "Model catalog unavailable; showing the last available models.";
      else {
        current.catalogCheckedAt = new Date(now()).toISOString();
        delete current.error;
      }
    });
  } catch (error) {
    if (!controller.signal.aborted || timedOut)
      await host.mutate((accounts) => {
        const current = accounts.find((item) => item.connectionId === connectionId);
        if (current && context.isCurrent(current))
          current.error =
            readAntigravityAccountIssue(
              current.channelId,
              error instanceof Error ? error.message : undefined,
            ) ?? "Unable to load models; keeping the last available catalog.";
      });
  } finally {
    clearTimeout(timer);
    host.untrack(connectionId, controller);
  }
  return host.publish(automatic);
}

/** 自动与手动目录共用同一 flight；成功时间归原账号存储，重启不丢失新鲜度。 */
export class ProviderAccountCatalogs {
  readonly #flights = new Map<string, Promise<ProviderAccountView>>();
  #timer?: ReturnType<typeof setTimeout>;
  #closed = false;
  constructor(
    private readonly host: CatalogHost & { closed(): boolean },
    private readonly now = Date.now,
  ) {}
  start(): void {
    if (this.#closed || this.#timer) return;
    const schedule = (delay: number) => {
      this.#timer = setTimeout(() => {
        this.#timer = undefined;
        void this.scan()
          .catch(() => {
            log.warn("Automatic model catalog scan failed");
          })
          .finally(() => {
            if (!this.#closed && !this.host.closed()) schedule(3600_000);
          });
      }, delay);
      this.#timer.unref?.();
    };
    schedule(120_000);
  }
  async scan(): Promise<void> {
    if (this.#closed || this.host.closed()) return;
    for (const account of await this.host.read()) {
      if (this.#closed || this.host.closed()) return;
      const checked = Date.parse(account.catalogCheckedAt ?? "");
      if (
        account.enabled &&
        account.authorizationStatus !== "expired" &&
        (!Number.isFinite(checked) || this.now() - checked >= catalogTtl(account.channelId))
      )
        await this.refresh(account.connectionId, true).catch(() => {});
    }
  }
  refresh(id: string, automatic = false): Promise<ProviderAccountView> {
    if (this.#closed || this.host.closed())
      return Promise.reject(new Error("Catalog owner closed"));
    const existing = this.#flights.get(id);
    if (existing) return existing;
    const flight = refreshProviderAccountCatalog(this.host, id, this.now, automatic).finally(() => {
      if (this.#flights.get(id) === flight) this.#flights.delete(id);
    });
    this.#flights.set(id, flight);
    return flight;
  }
  async refreshAfterChange(id: string): Promise<ProviderAccountView> {
    // 领取前已开始的读取不覆盖领取后的事实；复用原 flight 收尾，再经同一入口读取。
    await this.#flights.get(id)?.catch(() => {});
    return this.refresh(id);
  }
  invalidate(id: string): void {
    this.#flights.delete(id);
  }
  dispose(): void {
    this.#closed = true;
    clearTimeout(this.#timer);
    this.#flights.clear();
  }
}
