import { ProviderAccountChannels } from "./providerAccountChannels.js";
import type { StoredAccount } from "./providerAccountStoreSchema.js";
import { executeProviderAccountPool } from "./providerAccountPool.js";
import {
  resolveProviderAccountRequestAuth,
  type ProviderAccountRequestAuthArgs,
} from "./providerAccountRequestAuth.js";
import { createProviderAccountContext } from "./providerAccountContext.js";
import { ProviderAccountQuotas } from "./providerAccountQuotas.js";
import { ProviderAccountScheduler } from "./providerAccountScheduler.js";
import { readOAuthRoutingDiagnosticsSummary } from "./providerAccountRoutingDiagnostics.js";
import { normalizeProviderAuthChannelId } from "@lcode/shared/provider-auth-identity";
import { ProviderAccountCheckins } from "./providerAccountCheckins.js";
import { ProviderAccountCatalogs } from "./providerAccountCatalogRefresh.js";
import {
  readWorkBuddyUsageObservation,
  type ReadProviderUsage,
} from "./providerAccountUsageObservation.js";
import { Emitter } from "@lcode/rpc";
import { ProviderAccountRefreshOwner } from "./providerAccountRefreshOwner.js";
import { ProviderAccountDriverCleanup } from "./providerAccountDriverCleanup.js";
import {
  ProviderAccountDriverIdlePool,
  ProviderAccountInflightTracker,
  buildProviderAccountView,
  collectDisposableAccountDrivers,
} from "./providerAccountDriverIdlePool.js";
import { startProviderAccountAuthorization } from "./providerAccountAuthorizationStart.js";
import type {
  ProviderAccountView,
  ProviderAuthorization,
  ProviderRoutingPolicy,
  StartProviderAuthorization,
} from "@lcode/shared";
import type { AuthDriverNetworkOptions, AuthDriver, AuthDriverFactory } from "@lcode/provider-node";
import {
  registerProviderAccountBackupPort,
  exportProviderBackupAccounts,
  replaceProviderBackupAccounts,
} from "./providerAccountBackup.js";
export {
  getProviderAccountBackupPort,
  type ProviderAccountBackupPort,
} from "./providerAccountBackup.js";
import type { ICredentialService } from "#src/domains/providers/credential/credential.js";
import type { IProviderAccountService } from "./providerAccountService.js";
import { ProviderAccountTransport } from "./providerAccountTransport.js";
import { ProviderAccountStorage, watchProviderAccountStorage } from "./providerAccountStorage.js";
import {
  completeProviderAccountAuthorization,
  type AccountAuthorizationAttempt as Attempt,
  type AccountAuthorizationRecord,
} from "./providerAccountCompletion.js";
import {
  forgetAccountPreferences,
  removeStoredAccount,
  removeStoredChannelAccounts,
  setStoredAccountEnabled,
} from "./providerAccountCleanup.js";
export interface ProviderAccountsOptions {
  readUsage?: ReadProviderUsage;
  readRouting?: (channelId: string) => Promise<ProviderRoutingPolicy | null | undefined>;
  onChannelEmptied?: (channelId: string) => Promise<void>;
  credentials: ICredentialService;
  lockPath: string;
  watchFile?: string;
  factory?: AuthDriverFactory;
  oauthPluginRoot?: string;
  network?: (channelId: string) => AuthDriverNetworkOptions;
  channels?: readonly { id: string; name: string }[];
  driverIdleTimeoutMs?: number;
}
export class ProviderAccounts implements IProviderAccountService {
  readonly #emitter = new Emitter<ProviderAccountView>();
  readonly onDidChange = this.#emitter.event;
  readonly #attempts = new Map<string, AccountAuthorizationRecord>();
  readonly #starting = new Map<AuthDriver, AbortController>();
  readonly #drivers = new Map<string, AuthDriver>();
  readonly #driverIdle: ProviderAccountDriverIdlePool;
  readonly #inflight = new ProviderAccountInflightTracker();
  readonly #refreshOwner: ProviderAccountRefreshOwner;
  readonly #driverCleanup = new ProviderAccountDriverCleanup();
  readonly #operations = {
    read: () => this.#storage.read(),
    driver: (account: StoredAccount) => this.#driver(account),
    context: (account: StoredAccount, signal: AbortSignal) => this.#context(account, signal),
    track: (id: string) => this.#track(id),
    untrack: (id: string, controller: AbortController) => this.#untrack(id, controller),
    withAccountLock: <T>(account: StoredAccount, operation: () => Promise<T>) =>
      this.#refreshOwner.run(account.connectionId, operation),
    preferred: new Map<string, string>(),
    closed: () => this.#disposed,
    observeUsage: (account: StoredAccount, signal: AbortSignal) =>
      readWorkBuddyUsageObservation(account, this.options.readUsage, signal),
  };
  readonly #quotas = new ProviderAccountQuotas(this.#operations);
  readonly #routing = new ProviderAccountScheduler(
    (channel) => this.options.readRouting?.(channel) ?? Promise.resolve(undefined),
    this.#quotas,
  );
  readonly #checkins: ProviderAccountCheckins;
  readonly #catalogs: ProviderAccountCatalogs;
  readonly #transport = new ProviderAccountTransport(
    (ticket, request, assertTicketFresh) =>
      executeProviderAccountPool(this.#operations, ticket, request, {
        routing: this.#routing,
        quotas: this.#quotas,
        assertTicketFresh,
      }),
    (ticket, usage) => {
      if (ticket.routingInvocation) this.#routing.observeUsage(ticket.routingInvocation, usage);
    },
  );
  readonly #channels: ProviderAccountChannels;
  #revision = 0;
  #disposed = false;
  readonly #storage: ProviderAccountStorage;
  readonly #watcher: { ready: Promise<void>; dispose: () => void };
  #publishedSignature?: string;
  constructor(private readonly options: ProviderAccountsOptions) {
    this.#channels = new ProviderAccountChannels(
      options,
      this.#driverCleanup,
      async (removed) => {
        this.#revision++;
        for (const [driver, controller] of this.#starting) if (removed(driver)) controller.abort();
        for (const [key, attempt] of this.#attempts)
          if ("challenge" in attempt && removed(attempt.driver))
            await this.cancelAuthorization(key);
        for (const [id, driver] of this.#drivers) if (removed(driver)) await this.#retire(id);
      },
      () => this.#publish(true),
    );
    this.#driverIdle = new ProviderAccountDriverIdlePool(this.#drivers, {
      timeoutMs: options.driverIdleTimeoutMs,
      isClosed: () => this.#disposed,
      isBusy: (id) => this.#inflight.has(id),
      retire: (driver) => void this.#driverCleanup.retireInBackground(driver, "idle-timeout"),
    });
    this.#refreshOwner = new ProviderAccountRefreshOwner(options.lockPath);
    const { credentials, lockPath, watchFile } = options;
    this.#storage = new ProviderAccountStorage(credentials, lockPath, watchFile);
    // Channel 按字符串反射实例方法，私密备份端口必须留在 WeakMap，不能成为公开账号方法。
    registerProviderAccountBackupPort(this, {
      exportBackupAccounts: async () => exportProviderBackupAccounts(await this.#storage.read()),
      readBackupTransactionAccounts: () => this.#storage.readForBackupTransaction(),
      replaceBackupAccounts: (input) => this.#replaceBackupAccounts(input),
    });
    this.#checkins = new ProviderAccountCheckins({
      ...this.#operations,
      mutate: (update) => this.#mutate(update),
      publish: (silent) => this.#publish(silent),
      invalidateQuota: (id) => this.#quotas.invalidate(id),
      refreshCatalog: (id) => this.#catalogs.refreshAfterChange(id),
      supportsCheckin: (id) => this.#channels.supportsCheckin(id),
      activityChanged: () => void this.#revision++,
    });
    this.#checkins.start();
    this.#catalogs = new ProviderAccountCatalogs({
      ...this.#operations,
      mutate: (update) => this.#mutate(update),
      publish: (silent) => this.#publish(silent),
    });
    this.#catalogs.start();
    this.#watcher = watchProviderAccountStorage(options.watchFile, async (signal) => {
      const accounts = await this.#storage.readPublic();
      const signature = JSON.stringify(accounts);
      if (!this.#disposed && !signal.aborted && signature !== this.#publishedSignature) {
        this.#publishedSignature = signature;
        this.#revision++;
        await this.#publish(true);
      }
    });
  }
  async #mutate(update: (accounts: StoredAccount[]) => void): Promise<void> {
    // 同步记录本地已提交的公开签名，抑制同一凭据文件触发的 fs.watch 自我回弹与重复同步。
    this.#publishedSignature = await this.#storage.mutate((accounts) => {
      if (this.#disposed) throw new Error("Provider account service closed");
      update(accounts);
    });
    this.#revision++;
  }
  readRoutingDiagnostics = (channelId: string) =>
    this.#routing.readDiagnostics(normalizeProviderAuthChannelId(channelId));
  getRoutingDiagnostics = (channelId: string) =>
    readOAuthRoutingDiagnosticsSummary(this.#routing, this.options.readRouting, channelId);

  async #readView(loadChannels: boolean): Promise<ProviderAccountView> {
    await this.#watcher.ready;
    const channels = await this.#channels.channels(loadChannels);
    return buildProviderAccountView({
      revision: () => this.#revision,
      definitions: this.#channels.definitions,
      channels,
      canManageOAuthPlugins: this.#channels.enabled,
      readStored: () => this.#storage.read(),
      isCheckinRunning: (id) => this.#checkins.isRunning(id),
    });
  }
  getView = () => this.#readView(true);
  async importOAuthPlugin(ticket: string) {
    await this.#channels.install(ticket);
    return this.#publish();
  }
  async removeOAuthPlugin(id: string) {
    await this.#channels.remove(id, () => removeStoredChannelAccounts(this.#removalDeps(), id));
    return this.#publish();
  }
  async #publish(silent = false): Promise<ProviderAccountView> {
    const view = await this.#readView(!silent);
    if (!this.#disposed) this.#emitter.fire(view);
    return view;
  }
  async startAuthorization(input: StartProviderAuthorization): Promise<ProviderAuthorization> {
    await this.#channels.refresh();
    return startProviderAccountAuthorization(
      {
        ready: this.#watcher.ready,
        closed: () => this.#disposed,
        channels: this.#channels.definitions,
        factory: this.#channels.factory,
        cleanup: this.#driverCleanup,
        hostId: () => this.#storage.hostId(),
        starting: this.#starting,
        attempts: this.#attempts,
        complete: (attempt) => this.#complete(attempt),
      },
      input,
    );
  }
  async getAuthorization(attemptId: string): Promise<ProviderAuthorization> {
    return { ...this.#attempt(attemptId).view };
  }
  #attempt(id: string): AccountAuthorizationRecord {
    const attempt = this.#attempts.get(id);
    if (!attempt) throw new Error("Unknown authorization attempt");
    return attempt;
  }
  async completeAuthorization(attemptId: string, code: string): Promise<ProviderAuthorization> {
    const attempt = this.#attempt(attemptId);
    if (attempt.view.status === "pending" && "challenge" in attempt) {
      attempt.completion ??= this.#complete(attempt, code);
      await attempt.completion;
    }
    return { ...attempt.view };
  }
  async #complete(attempt: Attempt, code?: string): Promise<void> {
    await completeProviderAccountAuthorization(
      {
        closed: () => this.#disposed,
        channel: (id) => this.#channels.definitions.find((channel) => channel.id === id)!,
        mutate: (update) => this.#channels.commit(attempt.driver, () => this.#mutate(update)),
        rollback: async (update) => {
          this.#publishedSignature = await this.#storage.mutate(update);
        },
        adoptDriver: (id, driver) => {
          this.#abort(id);
          const old = this.#driverIdle.replace(id, driver);
          return old ? this.#driverCleanup.retire(old) : Promise.resolve();
        },
        refreshEnabled: async (id) => {
          if (
            (await this.#storage.read()).some(
              (account) => account.connectionId === id && account.enabled,
            )
          )
            await this.refreshModels(id);
        },
        publish: () => this.#publish(),
        retireDriver: (driver) => this.#driverCleanup.retire(driver),
      },
      attempt,
      code,
    );
  }
  async cancelAuthorization(attemptId: string): Promise<ProviderAuthorization> {
    const attempt = this.#attempt(attemptId);
    if (attempt.view.status !== "pending" || !("challenge" in attempt)) return { ...attempt.view };
    attempt.controller.abort();
    attempt.challenge.cancel?.();
    attempt.view = { ...attempt.view, status: "cancelled" };
    await this.#driverCleanup.retire(attempt.driver);
    return { ...attempt.view };
  }
  async #driver(account: StoredAccount): Promise<AuthDriver> {
    let driver = this.#drivers.get(account.connectionId);
    if (!driver) {
      driver = await this.#driverCleanup.constructDriver({
        create: () => this.#channels.factory(account.channelId),
        closed: () => this.#disposed,
        validate: async () =>
          (await this.#storage.read()).some(
            (item) => item.connectionId === account.connectionId && item.enabled,
          ),
        publish: (created) => {
          this.#drivers.set(account.connectionId, created);
          this.#driverIdle.watch(account.connectionId, created);
          return created;
        },
      });
    }
    this.#driverIdle.schedule(account.connectionId);
    return driver;
  }
  #context(account: StoredAccount, signal?: AbortSignal) {
    return {
      ...createProviderAccountContext(
        { read: () => this.#storage.read(), mutate: (update) => this.#mutate(update) },
        account,
        signal,
        () => !this.#disposed,
        () => this.#publish(),
      ),
      retainRefreshCompletion: (completion: Promise<unknown>) =>
        this.#refreshOwner.retain(account.connectionId, completion),
    };
  }
  refreshModels = (connectionId: string) => this.#catalogs.refresh(connectionId);
  #track(id: string): AbortController {
    this.#driverIdle.clear(id);
    return this.#inflight.track(id);
  }
  getQuota = (connectionId: string, force?: boolean) => this.#quotas.get(connectionId, force);
  checkinAccount = async (id: string) => (await this.#checkins.run(id), this.#publish());
  checkinAll = async (channelId?: string) => (
    await this.#checkins.runAll(
      channelId === undefined ? undefined : normalizeProviderAuthChannelId(channelId),
    ),
    this.#publish()
  );
  setAutomaticCheckin = async (id: string, enabled: boolean) => (
    await this.#checkins.setAutomatic(id, enabled), this.#publish()
  );
  #untrack(id: string, controller: AbortController): void {
    if (this.#inflight.untrack(id, controller)) this.#driverIdle.schedule(id);
  }
  #abort(id: string): void {
    this.#catalogs.invalidate(id);
    this.#checkins.invalidate(id);
    this.#quotas.invalidate(id);
    this.#inflight.abort(id);
  }
  readonly #retire = async (id: string): Promise<void> => {
    const driver = this.#driverIdle.replace(id);
    this.#abort(id);
    // 清理已删除账号的调度阻断/冷却与会话偏好缓存，防止诊断计数和路由内存泄漏。
    this.#routing.forgetAccount(id);
    forgetAccountPreferences(this.#operations.preferred, id);
    if (driver) await this.#driverCleanup.retireInBackground(driver, "account-change");
  };
  #removalDeps = () => ({
    mutate: (u: (accounts: StoredAccount[]) => void) => this.#mutate(u),
    retireDriver: this.#retire,
    abort: (id: string) => this.#abort(id),
    onChannelEmptied: this.options.onChannelEmptied,
  });
  removeAccount = async (id: string) => (
    await removeStoredAccount(this.#removalDeps(), id), this.#publish()
  );
  removeChannelAccounts = async (channelId: string) => (
    await removeStoredChannelAccounts(this.#removalDeps(), channelId), this.#publish()
  );
  setAccountEnabled = async (id: string, enabled: boolean) => (
    await setStoredAccountEnabled(this.#removalDeps(), id, enabled), this.#publish()
  );
  readonly readAccounts = async () => (await this.readAccountsSnapshot()).accounts;
  readonly readAccountsSnapshot = async () => {
    await this.#channels.refresh();
    return this.#storage.readPublicSnapshot();
  };
  async #replaceBackupAccounts(input: StoredAccount[]): Promise<void> {
    await replaceProviderBackupAccounts(input, (u) => this.#mutate(u), this.#retire);
  }
  publishBackupAccounts = () => this.#publish();
  channelName(id: string): string {
    id = normalizeProviderAuthChannelId(id);
    return this.#channels.definitions.find((channel) => channel.id === id)?.name ?? id;
  }
  readonly resolveRequestAuth = (...args: ProviderAccountRequestAuthArgs) =>
    resolveProviderAccountRequestAuth(this.#storage, this.#routing, this.#transport, ...args);
  async dispose(): Promise<void> {
    this.#disposed = true;
    this.#driverIdle.dispose();
    this.#quotas.dispose();
    this.#routing.dispose();
    this.#checkins.dispose();
    this.#catalogs.dispose();
    this.#watcher.dispose();
    this.#channels.dispose();
    const drivers = collectDisposableAccountDrivers({
      drivers: this.#drivers.values(),
      starting: this.#starting,
      attempts: this.#attempts,
    });
    for (const id of this.#inflight.keys()) this.#abort(id);
    this.#transport.dispose();
    this.#emitter.dispose();
    await this.#driverCleanup.close(drivers);
  }
}
