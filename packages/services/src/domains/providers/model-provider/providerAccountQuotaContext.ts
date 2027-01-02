import type { ProviderAccountQuotaWindow } from "@lcode/shared";
import type { StoredAccount } from "./providerAccountStoreSchema.js";
import type { AuthDriver, AuthDriverContext } from "@lcode/provider-node";

/** 取消一个读取等待者不会终止原 Host flight，真实 IO 仍由账号锁收尾。 */
export function waitForQuotaRead<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new DOMException("Quota read cancelled", "AbortError"));
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    void promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

/** 额度 flight 的代次跟随原 Host 成功提交，不新增凭据状态或写入路径。 */
export function quotaReadContext(
  context: AuthDriverContext,
  assertCurrent: () => Promise<unknown>,
  advanced: () => void,
): AuthDriverContext {
  return {
    ...context,
    read: async () => {
      await assertCurrent();
      return context.read();
    },
    write: async (grant) => {
      await assertCurrent();
      await context.write(grant);
      advanced();
    },
    ...(context.captureRefreshCommit
      ? {
          captureRefreshCommit: () => {
            const commit = context.captureRefreshCommit!();
            return async (grant: Parameters<typeof context.write>[0]) => {
              // 物理轮换可脱离 caller；原 CAS 成功后才推进，不能误报 account_changed。
              await commit(grant);
              advanced();
            };
          },
        }
      : {}),
  };
}

export interface QuotaHost {
  read(): Promise<StoredAccount[]>;
  driver(account: StoredAccount): Promise<AuthDriver>;
  context(account: StoredAccount, signal: AbortSignal): AuthDriverContext;
  track(id: string): AbortController;
  untrack(id: string, controller: AbortController): void;
  withAccountLock<T>(
    account: StoredAccount,
    operation: () => Promise<T>,
    shared?: boolean,
  ): Promise<T>;
  closed(): boolean;
  observeQuotaRead?(account: StoredAccount): void;
  observeUsage?(
    account: StoredAccount,
    signal: AbortSignal,
  ): Promise<ProviderAccountQuotaWindow | undefined>;
}

export async function executeLockedDriverQuotaRead(options: {
  host: QuotaHost;
  account: StoredAccount;
  signal: AbortSignal;
  printOnly: boolean;
  assertCurrent: () => Promise<StoredAccount>;
  advanced: () => void;
}): Promise<unknown> {
  const { host, account, signal, printOnly, assertCurrent, advanced } = options;
  const initialDriver = await host.driver(account);
  return host.withAccountLock(
    account,
    async () => {
      const latest = await assertCurrent();
      const driver = await host.driver(latest);
      if (!driver.quota) return { status: "unsupported" };
      const context = host.context(latest, signal);
      return driver.quota(
        quotaReadContext({ ...context, quotaPrintOnly: printOnly }, assertCurrent, advanced),
      );
    },
    initialDriver.concurrentAccountRequests === true,
  );
}

/**
 * 根因：15~25 个启用账号同时 getQuota 时无跨账号并发限制，瞬时拉起大量插件 Worker 线程争抢 CPU/网络并触发 30s 超时。
 * 修复依据：对真实落到 Worker 的跨账号额度探测做 FIFO 有界并发治理（默认上限 4），取消信号在排队期即快速退出。
 */
export function createQuotaProbeLimiter(limit = 4) {
  let active = 0;
  const queue: Array<{ resume(): void; cancel(): void }> = [];
  const release = () => {
    active = Math.max(0, active - 1);
    while (active < limit && queue.length > 0) {
      const next = queue.shift();
      if (next) {
        active += 1;
        next.resume();
      }
    }
  };
  return async function runWithQuotaProbeSlot<T>(
    signal: AbortSignal,
    operation: () => Promise<T>,
  ): Promise<T> {
    signal.throwIfAborted();
    if (active < limit) {
      active += 1;
    } else {
      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          const idx = queue.indexOf(entry);
          if (idx >= 0) queue.splice(idx, 1);
          reject(new DOMException("Quota read cancelled", "AbortError"));
        };
        const entry = {
          resume: () => {
            signal.removeEventListener("abort", onAbort);
            resolve();
          },
          cancel: onAbort,
        };
        signal.addEventListener("abort", onAbort, { once: true });
        queue.push(entry);
      });
    }
    try {
      signal.throwIfAborted();
      return await operation();
    } finally {
      release();
    }
  };
}
