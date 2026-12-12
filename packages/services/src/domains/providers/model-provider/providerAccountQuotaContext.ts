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
  withAccountLock<T>(account: StoredAccount, operation: () => Promise<T>): Promise<T>;
  closed(): boolean;
  observeUsage?(
    account: StoredAccount,
    signal: AbortSignal,
  ): Promise<ProviderAccountQuotaWindow | undefined>;
}
