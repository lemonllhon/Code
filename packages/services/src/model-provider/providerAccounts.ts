import {
  PROVIDER_AUTH_CHANNELS,
  loadProviderAuthChannels,
  projectProviderAccount,
  type StoredAccount,
} from "./providerAccountStoreSchema.js";
import { executeProviderAccountPool } from "./providerAccountPool.js";
import {
  resolveProviderAccountRequestAuth,
  type ProviderAccountRequestAuthArgs,
} from "./providerAccountRequestAuth.js";
import { createProviderAccountContext } from "./providerAccountContext.js";
import { ProviderAccountQuotas } from "./providerAccountQuotas.js";
import { ProviderAccountScheduler } from "./providerAccountScheduler.js";
import type { ProviderRoutingPolicy } from "@lcode/shared";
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
import { startProviderAccountAuthorization } from "./providerAccountAuthorizationStart.js";
import {
  type ProviderAccountChannel,
  type ProviderAccountView,
  type ProviderAuthorization,
  type StartProviderAuthorization,
} from "@lcode/shared";
import { createAuthDriver, type AuthDriver, type AuthDriverFactory } from "@lcode/provider-node";
import {
  registerProviderAccountBackupPort,
  exportProviderBackupAccounts,
  replaceProviderBackupAccounts,
} from "./providerAccountBackup.js";
export {
  getProviderAccountBackupPort,
  type ProviderAccountBackupPort,
} from "./providerAccountBackup.js";
import type { ICredentialService } from "../credential/credential.js";
import type { IProviderAccountService } from "./providerAccountService.js";
import { ProviderAccountTransport } from "./providerAccountTransport.js";
import { ProviderAccountStorage, watchProviderAccountStorage } from "./providerAccountStorage.js";
import {
  completeProviderAccountAuthorization,
  type AccountAuthorizationAttempt as Attempt,
  type AccountAuthorizationRecord,
} from "./providerAccountCompletion.js";
export interface ProviderAccountsOptions {
  readUsage?: ReadProviderUsage;
  readRouting?: (channelId: string) => Promise<ProviderRoutingPolicy | null | undefined>;
  credentials: ICredentialService;
  lockPath: string;
  watchFile?: string;
  factory?: AuthDriverFactory;
  channels?: readonly { id: string; name: string }[];
}
export class ProviderAccounts implements IProviderAccountService {
  readonly #emitter = new Emitter<ProviderAccountView>();
  readonly onDidChange = this.#emitter.event;
  readonly #attempts = new Map<string, AccountAuthorizationRecord>();
  readonly #starting = new Map<AuthDriver, AbortController>();
  readonly #drivers = new Map<string, AuthDriver>();
  readonly #inflight = new Map<string, Set<AbortController>>();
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
    (ticket, request) =>
      executeProviderAccountPool(this.#operations, ticket, request, this.#routing, this.#quotas),
    (ticket, usage) => {
      if (ticket.routingInvocation) this.#routing.observeUsage(ticket.routingInvocation, usage);
    },
  );
  #channels?: Promise<readonly ProviderAccountChannel[]>;
  #revision = 0;
  #disposed = false;
  readonly #storage: ProviderAccountStorage;
  readonly #factory: AuthDriverFactory;
  readonly #watcher: { ready: Promise<void>; dispose: () => void };
  #publishedSignature?: string;
  constructor(private readonly options: ProviderAccountsOptions) {
    this.#factory = options.factory ?? createAuthDriver;
    this.#refreshOwner = new ProviderAccountRefreshOwner(options.lockPath);
    this.#storage = new ProviderAccountStorage(options.credentials, options.lockPath);
    // Channel 按字符串反射实例方法，私密备份端口必须留在 WeakMap，不能成为公开账号方法。
    registerProviderAccountBackupPort(this, {
      exportBackupAccounts: async () => exportProviderBackupAccounts(await this.#storage.read()),
      readBackupTransactionAccounts: () => this.#storage.readForBackupTransaction(),
      replaceBackupAccounts: (input) => this.#replaceBackupAccounts(input),
    });
    this.#checkins = new ProviderAccountCheckins({
      ...this.#operations,
      mutate: (update) => this.#mutate(update),
      publish: () => this.#publish(),
      invalidateQuota: (id) => this.#quotas.invalidate(id),
      refreshCatalog: (id) => this.#catalogs.refreshAfterChange(id),
      supportsCheckin: async (id) =>
        (await this.getView()).channels.some(
          (channel) => channel.id === id && channel.checkinSupported,
        ),
      activityChanged: () => {
        this.#revision++;
      },
    });
    this.#checkins.start();
    this.#catalogs = new ProviderAccountCatalogs({
      ...this.#operations,
      mutate: (update) => this.#mutate(update),
      publish: () => this.#publish(),
    });
    this.#catalogs.start();
    this.#watcher = watchProviderAccountStorage(options.watchFile, async (signal) => {
      const accounts = await this.#storage.readPublic();
      const signature = JSON.stringify(accounts);
      if (!this.#disposed && !signal.aborted && signature !== this.#publishedSignature) {
        this.#publishedSignature = signature;
        this.#revision++;
        await this.#publish();
      }
    });
  }
  async #mutate(update: (accounts: StoredAccount[]) => void): Promise<void> {
    await this.#storage.mutate((accounts) => {
      if (this.#disposed) throw new Error("Provider account service closed");
      update(accounts);
    });
    this.#revision++;
  }
  readRoutingDiagnostics(channelId: string) {
    return this.#routing.readDiagnostics(normalizeProviderAuthChannelId(channelId));
  }

  async getView(): Promise<ProviderAccountView> {
    await this.#watcher.ready;
    const definitions = this.options.channels ?? PROVIDER_AUTH_CHANNELS;
    // 关闭后仍可读取持久化的账号结果，但不能为冷渠道列表新建 driver。
    if (!this.#channels && !this.#disposed) {
      this.#channels = this.#driverCleanup.construct(() =>
        loadProviderAuthChannels(definitions, this.#factory, (driver) =>
          this.#driverCleanup.retireInBackground(driver, "channel-discovery"),
        ),
      );
    }
    const channels = this.#channels
      ? await this.#channels
      : definitions.map((channel) => ({ ...channel, methods: [] }));
    // 读取前冻结版本，旧快照不能冒用渠道初始化期间产生的新版本覆盖新视图。
    const revision = this.#revision;
    const stored = await this.#storage.read();
    const accounts = stored.map((account) =>
      projectProviderAccount(account, this.#checkins.isRunning(account.connectionId)),
    );
    return { revision, channels, accounts };
  }
  async #publish(): Promise<ProviderAccountView> {
    const view = await this.getView();
    if (!this.#disposed) this.#emitter.fire(view);
    return view;
  }
  async startAuthorization(input: StartProviderAuthorization): Promise<ProviderAuthorization> {
    return startProviderAccountAuthorization(
      {
        ready: this.#watcher.ready,
        closed: () => this.#disposed,
        channels: this.options.channels ?? PROVIDER_AUTH_CHANNELS,
        factory: this.#factory,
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
        channel: (id) =>
          (this.options.channels ?? PROVIDER_AUTH_CHANNELS).find((channel) => channel.id === id)!,
        mutate: (update) => this.#mutate(update),
        rollback: (update) => this.#storage.mutate(update),
        adoptDriver: (id, driver) => {
          this.#abort(id);
          const old = this.#drivers.get(id);
          if (driver) this.#drivers.set(id, driver);
          else this.#drivers.delete(id);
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
    await attempt.driver.dispose?.();
    return { ...attempt.view };
  }
  async #driver(account: StoredAccount): Promise<AuthDriver> {
    let driver = this.#drivers.get(account.connectionId);
    if (!driver) {
      driver = await this.#driverCleanup.constructDriver({
        create: () => this.#factory(account.channelId),
        closed: () => this.#disposed,
        validate: async () =>
          (await this.#storage.read()).some(
            (item) => item.connectionId === account.connectionId && item.enabled,
          ),
        publish: (created) => {
          this.#drivers.set(account.connectionId, created);
          return created;
        },
      });
    }
    return driver;
  }
  #context(
    account: StoredAccount,
    signal?: AbortSignal,
  ): ReturnType<typeof createProviderAccountContext> {
    const context = createProviderAccountContext(
      { read: () => this.#storage.read(), mutate: (update) => this.#mutate(update) },
      account,
      signal,
      () => !this.#disposed,
      () => this.#publish(),
    );
    return {
      ...context,
      retainRefreshCompletion: (completion) =>
        this.#refreshOwner.retain(account.connectionId, completion),
    };
  }
  async refreshModels(connectionId: string): Promise<ProviderAccountView> {
    return this.#catalogs.refresh(connectionId);
  }
  #track(id: string): AbortController {
    const controller = new AbortController();
    let set = this.#inflight.get(id);
    if (!set) {
      set = new Set();
      this.#inflight.set(id, set);
    }
    set.add(controller);
    return controller;
  }
  getQuota(connectionId: string, force?: boolean) {
    return this.#quotas.get(connectionId, force);
  }
  async checkinAccount(id: string) {
    await this.#checkins.run(id);
    return this.#publish();
  }
  async checkinAll(channelId?: string) {
    await this.#checkins.runAll(
      channelId === undefined ? undefined : normalizeProviderAuthChannelId(channelId),
    );
    return this.#publish();
  }
  async setAutomaticCheckin(id: string, enabled: boolean) {
    await this.#checkins.setAutomatic(id, enabled);
    return this.#publish();
  }
  #untrack(id: string, controller: AbortController): void {
    const set = this.#inflight.get(id);
    set?.delete(controller);
    if (!set?.size) this.#inflight.delete(id);
  }
  #abort(id: string): void {
    this.#catalogs.invalidate(id);
    this.#checkins.invalidate(id);
    this.#quotas.invalidate(id);
    for (const controller of this.#inflight.get(id) ?? []) controller.abort();
    this.#inflight.delete(id);
  }
  #retireCommittedAccountDriver(id: string): void {
    const driver = this.#drivers.get(id);
    this.#drivers.delete(id);
    this.#abort(id);
    if (driver) this.#driverCleanup.retireInBackground(driver, "account-change");
  }
  async removeAccount(connectionId: string): Promise<ProviderAccountView> {
    await this.#mutate((accounts) => {
      const index = accounts.findIndex((item) => item.connectionId === connectionId);
      if (index >= 0) accounts.splice(index, 1);
    });
    this.#retireCommittedAccountDriver(connectionId);
    return this.#publish();
  }
  async setAccountEnabled(connectionId: string, enabled: boolean): Promise<ProviderAccountView> {
    if (typeof enabled !== "boolean") throw new Error("Invalid account enabled state");
    await this.#mutate((accounts) => {
      const account = accounts.find((item) => item.connectionId === connectionId);
      if (!account) throw new Error("Unknown account");
      account.enabled = enabled;
      account.generation++;
      account.routingEpoch = (account.routingEpoch ?? 0) + 1;
    });
    if (!enabled) this.#abort(connectionId);
    return this.#publish();
  }
  readonly readAccounts = () => this.#storage.readPublic();
  async #replaceBackupAccounts(input: StoredAccount[]): Promise<void> {
    const changedIds = await replaceProviderBackupAccounts(input, (update) => this.#mutate(update));
    for (const id of changedIds) this.#retireCommittedAccountDriver(id);
  }
  publishBackupAccounts(): Promise<ProviderAccountView> {
    return this.#publish();
  }
  channelName(id: string): string {
    id = normalizeProviderAuthChannelId(id);
    return (
      (this.options.channels ?? PROVIDER_AUTH_CHANNELS).find((channel) => channel.id === id)
        ?.name ?? id
    );
  }
  readonly resolveRequestAuth = (...args: ProviderAccountRequestAuthArgs) =>
    resolveProviderAccountRequestAuth(this.#storage, this.#routing, this.#transport, ...args);
  async dispose(): Promise<void> {
    this.#disposed = true;
    this.#quotas.dispose();
    this.#routing.dispose();
    this.#checkins.dispose();
    this.#catalogs.dispose();
    this.#watcher.dispose();
    for (const controller of this.#starting.values()) controller.abort();
    for (const attempt of this.#attempts.values()) {
      if (!("challenge" in attempt)) continue;
      attempt.controller.abort();
      attempt.challenge.cancel?.();
    }
    for (const id of this.#inflight.keys()) this.#abort(id);
    this.#transport.dispose();
    this.#emitter.dispose();
    await this.#driverCleanup.close([
      ...this.#drivers.values(),
      ...this.#starting.keys(),
      ...[...this.#attempts.values()]
        .filter((item): item is Attempt => "challenge" in item)
        .map((item) => item.driver),
    ]);
  }
}
