import type { AuthDriverContext, AuthGrant } from "@lcode/provider-node";
import { createServiceLogger } from "#src/foundation/logger/serviceLogger.js";
import { grantSchema, type StoredAccount } from "./providerAccountStoreSchema.js";

const log = createServiceLogger("provider-account-auth");

export function createProviderAccountContext(
  store: {
    read(): Promise<StoredAccount[]>;
    mutate(update: (accounts: StoredAccount[]) => void): Promise<void>;
  },
  account: StoredAccount,
  signal?: AbortSignal,
  ownerActive: () => boolean = () => true,
  publish?: () => Promise<unknown>,
): AuthDriverContext & { isCurrent(current: StoredAccount): boolean } {
  let generation = account.generation;
  const restoreEpoch = account.restoreEpoch;
  const reportSignIn = async (
    status: "expired" | "kept" | "renewed",
    expectedGeneration: number,
    rotating = false,
  ) => {
    if (!rotating) signal?.throwIfAborted();
    let previousStatus: StoredAccount["authorizationStatus"];
    let committedGeneration = expectedGeneration;
    await store.mutate((accounts) => {
      if (!rotating) signal?.throwIfAborted();
      const current = accounts.find((item) => item.connectionId === account.connectionId);
      if (
        !ownerActive() ||
        !current?.enabled ||
        current.generation !== expectedGeneration ||
        current.restoreEpoch !== restoreEpoch
      )
        throw new Error("Stale account sign-in report");
      previousStatus = current.authorizationStatus;
      committedGeneration = current.generation;
      current.authorizationStatus = status;
    });
    // 仅记录脱敏状态迁移（不含邮箱/凭据），便于区分真实掉授权与瞬态异常。
    if (previousStatus !== status) {
      const detail = {
        connectionId: account.connectionId,
        channelId: account.channelId,
        previousStatus: previousStatus ?? "none",
        status,
        generation: committedGeneration,
      };
      if (status === "expired") log.warn(undefined, "账号授权状态变更为已过期", detail);
      else log.info(undefined, "账号授权状态已更新", detail);
    }
    await publish?.();
  };
  const writeGrant = async (
    grant: AuthGrant,
    rotating: boolean,
    expectedGeneration = generation,
  ) => {
    if (!rotating) signal?.throwIfAborted();
    await store.mutate((accounts) => {
      if (!rotating) signal?.throwIfAborted();
      const current = accounts.find((item) => item.connectionId === account.connectionId);
      // 轮换成功后的收尾可脱离 caller，但删除、禁用、重新授权和 Host 退休仍需 fencing。
      if (
        !ownerActive() ||
        !current ||
        !current.enabled ||
        current.generation !== expectedGeneration ||
        current.restoreEpoch !== restoreEpoch
      )
        throw new Error("Stale account credential update");
      current.grant = grantSchema.parse(grant);
      current.generation++;
      current.routingEpoch ??= 0;
      generation = current.generation;
    });
  };
  return {
    isCurrent: (current) =>
      current.enabled && current.generation === generation && current.restoreEpoch === restoreEpoch,
    signal,
    connectionId: account.connectionId,
    read: async () => {
      signal?.throwIfAborted();
      const current = (await store.read()).find(
        (item) => item.connectionId === account.connectionId,
      );
      if (!current || !current.enabled || current.restoreEpoch !== restoreEpoch)
        throw new Error("Account unavailable");
      generation = current.generation;
      return current.grant as AuthGrant;
    },
    write: (grant) => writeGrant(grant, false),
    captureRefreshCommit: () => {
      const expectedGeneration = generation;
      return (grant) => writeGrant(grant, true, expectedGeneration);
    },
    captureSignInReport: () => {
      const expectedGeneration = generation;
      return (status) => reportSignIn(status, expectedGeneration, true);
    },
    reportSignIn: (status) => reportSignIn(status, generation),
  };
}
