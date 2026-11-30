import type { AuthDriver, AuthDriverFactory } from "@lcode/provider-node";
import type { ProviderAccountView } from "@lcode/shared";
import type { AccountAuthorizationRecord } from "./providerAccountCompletion.js";
import {
  loadProviderAuthChannels,
  projectProviderAccount,
  type StoredAccount,
} from "./providerAccountStoreSchema.js";

export const DEFAULT_DRIVER_IDLE_TIMEOUT_MS = 5 * 60_000;

/**
 * 管理已提交账号常驻 driver 的空闲超时回收。
 * 每个插件 AuthDriver 持有独立 V8 Worker Isolate；长时间空闲后回收可显著压降 utility_host RSS，
 * 下次请求按需重建，且绝不打断进行中的请求。
 */
export class ProviderAccountDriverIdlePool {
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    private readonly drivers: Map<string, AuthDriver>,
    private readonly options: {
      timeoutMs?: number;
      isClosed: () => boolean;
      isBusy: (id: string) => boolean;
      retire: (driver: AuthDriver) => void;
    },
  ) {}

  clear(id: string): void {
    const timer = this.#timers.get(id);
    if (!timer) return;
    clearTimeout(timer);
    this.#timers.delete(id);
  }

  schedule(id: string): void {
    this.clear(id);
    const timeoutMs = this.options.timeoutMs ?? DEFAULT_DRIVER_IDLE_TIMEOUT_MS;
    if (
      this.options.isClosed() ||
      timeoutMs <= 0 ||
      this.options.isBusy(id) ||
      !this.drivers.has(id)
    )
      return;
    const timer = setTimeout(() => {
      this.#timers.delete(id);
      if (this.options.isClosed() || this.options.isBusy(id)) return;
      const driver = this.drivers.get(id);
      if (!driver) return;
      this.drivers.delete(id);
      this.options.retire(driver);
    }, timeoutMs);
    timer.unref?.();
    this.#timers.set(id, timer);
  }

  dispose(): void {
    for (const timer of this.#timers.values()) clearTimeout(timer);
    this.#timers.clear();
  }
}

export async function buildProviderAccountView(options: {
  revision: () => number;
  definitions: readonly { id: string; name: string }[];
  channelsPromise?: Promise<readonly import("@lcode/shared").ProviderAccountChannel[]>;
  readStored: () => Promise<readonly StoredAccount[]>;
  isCheckinRunning: (connectionId: string) => boolean;
}): Promise<ProviderAccountView> {
  const channels = options.channelsPromise
    ? await options.channelsPromise
    : options.definitions.map((channel) => ({ ...channel, methods: [] }));
  // 读取前冻结版本，旧快照不能冒用渠道初始化期间产生的新版本覆盖新视图。
  const revision = options.revision();
  const stored = await options.readStored();
  return {
    revision,
    channels,
    accounts: stored.map((account) =>
      projectProviderAccount(account, options.isCheckinRunning(account.connectionId)),
    ),
  };
}

export async function probeSingleChannelCheckinSupport(options: {
  channelId: string;
  definitions: readonly { id: string; name: string }[];
  factory: AuthDriverFactory;
  retire: (driver: AuthDriver) => void | Promise<void>;
}): Promise<boolean> {
  const channel = options.definitions.find((item) => item.id === options.channelId);
  if (!channel) return false;
  const [probed] = await loadProviderAuthChannels([channel], options.factory, options.retire, 1);
  return Boolean(probed?.checkinSupported);
}

export function collectDisposableAccountDrivers(options: {
  drivers: Iterable<AuthDriver>;
  starting: Map<AuthDriver, AbortController>;
  attempts: Map<string, AccountAuthorizationRecord>;
}): AuthDriver[] {
  for (const controller of options.starting.values()) controller.abort();
  const attemptDrivers: AuthDriver[] = [];
  for (const attempt of options.attempts.values()) {
    if (!("challenge" in attempt)) continue;
    attempt.controller.abort();
    attempt.challenge.cancel?.();
    attemptDrivers.push(attempt.driver);
  }
  return [...options.drivers, ...options.starting.keys(), ...attemptDrivers];
}

export class ProviderAccountInflightTracker {
  readonly #inflight = new Map<string, Set<AbortController>>();

  has(id: string): boolean {
    return this.#inflight.has(id);
  }

  keys(): IterableIterator<string> {
    return this.#inflight.keys();
  }

  track(id: string): AbortController {
    const controller = new AbortController();
    let set = this.#inflight.get(id);
    if (!set) {
      set = new Set();
      this.#inflight.set(id, set);
    }
    set.add(controller);
    return controller;
  }

  untrack(id: string, controller: AbortController): boolean {
    const set = this.#inflight.get(id);
    set?.delete(controller);
    if (set?.size) return false;
    this.#inflight.delete(id);
    return true;
  }

  abort(id: string): void {
    for (const controller of this.#inflight.get(id) ?? []) controller.abort();
    this.#inflight.delete(id);
  }
}
