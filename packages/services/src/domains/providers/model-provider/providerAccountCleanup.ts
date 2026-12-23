import { readAntigravityHomeId, removeIsolatedAntigravityHome } from "@lcode/provider-node";
import type { RoutingRecovery } from "@lcode/provider";
import { normalizeProviderAuthChannelId } from "@lcode/shared/provider-auth-identity";
import { createServiceLogger } from "#src/foundation/logger/serviceLogger.js";
import type { StoredAccount } from "./providerAccountStoreSchema.js";

const log = createServiceLogger("provider-account-cleanup");

export function collectAntigravityHomeIds(accounts: readonly StoredAccount[]): Set<string> {
  const ids = new Set<string>();
  for (const account of accounts) {
    if (account.channelId !== "antigravity-cli") continue;
    const homeId = readAntigravityHomeId(account.grant);
    if (homeId) ids.add(homeId);
  }
  return ids;
}

export function findOrphanAntigravityHomeIds(
  before: ReadonlySet<string>,
  after: readonly StoredAccount[],
): string[] {
  if (before.size === 0) return [];
  const retained = collectAntigravityHomeIds(after);
  return [...before].filter((id) => !retained.has(id));
}

function removeAccountAndCollectOrphans(accounts: StoredAccount[], connectionId: string): string[] {
  const before = collectAntigravityHomeIds(accounts);
  const index = accounts.findIndex((item) => item.connectionId === connectionId);
  if (index >= 0) accounts.splice(index, 1);
  return findOrphanAntigravityHomeIds(before, accounts);
}

export async function retireAndCleanupAntigravityHomes(
  retirements: readonly Promise<void>[],
  orphanHomes: readonly string[],
  env?: NodeJS.ProcessEnv,
): Promise<void> {
  if (!orphanHomes.length) return;
  await Promise.all(retirements);
  await cleanupAntigravityHomes(orphanHomes, env);
}

async function runChannelEmptiedCleanup(
  onChannelEmptied: ((channelId: string) => Promise<void>) | undefined,
  channelId: string | undefined,
): Promise<void> {
  if (!onChannelEmptied || !channelId) return;
  try {
    await onChannelEmptied(channelId);
  } catch (error) {
    // 账号删除已在凭据库提交；附属个人覆盖/策略清理失败记日志但不回滚已提交删除。
    log.warn(undefined, "清理空 OAuth 渠道的本地覆盖配置失败", {
      channelId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export interface StoredAccountRemovalDeps {
  mutate: (update: (accounts: StoredAccount[]) => void) => Promise<void>;
  retireDriver: (id: string) => Promise<void>;
  abort: (id: string) => void;
  onChannelEmptied?: (channelId: string) => Promise<void>;
}

export async function removeStoredAccount(
  deps: StoredAccountRemovalDeps,
  connectionId: string,
): Promise<{ removedChannelId?: string; channelEmptied: boolean }> {
  let orphanHomes: string[] = [];
  let removedChannelId: string | undefined;
  let channelEmptied = false;
  await deps.mutate((accounts) => {
    const target = accounts.find((item) => item.connectionId === connectionId);
    removedChannelId = target ? normalizeProviderAuthChannelId(target.channelId) : undefined;
    orphanHomes = removeAccountAndCollectOrphans(accounts, connectionId);
    channelEmptied = Boolean(
      removedChannelId &&
      !accounts.some((item) => normalizeProviderAuthChannelId(item.channelId) === removedChannelId),
    );
  });
  await retireAndCleanupAntigravityHomes([deps.retireDriver(connectionId)], orphanHomes);
  if (channelEmptied) {
    await runChannelEmptiedCleanup(deps.onChannelEmptied, removedChannelId);
  }
  return { removedChannelId, channelEmptied };
}

/** 原子移除指定 OAuth 渠道下全部账号，退休其 driver、回收孤立目录并触发空渠道附属清理。 */
export async function removeStoredChannelAccounts(
  deps: StoredAccountRemovalDeps,
  channelId: string,
): Promise<string[]> {
  const canonicalChannelId = normalizeProviderAuthChannelId(channelId);
  let removedIds: string[] = [];
  let orphanHomes: string[] = [];
  await deps.mutate((accounts) => {
    const before = collectAntigravityHomeIds(accounts);
    removedIds = [];
    for (let index = accounts.length - 1; index >= 0; index -= 1) {
      if (normalizeProviderAuthChannelId(accounts[index]!.channelId) === canonicalChannelId) {
        removedIds.push(accounts[index]!.connectionId);
        accounts.splice(index, 1);
      }
    }
    orphanHomes = findOrphanAntigravityHomeIds(before, accounts);
  });
  await retireAndCleanupAntigravityHomes(
    removedIds.map((id) => deps.retireDriver(id)),
    orphanHomes,
  );
  // 即使该渠道此前已无剩余账号，整渠道删除仍幂等清理附属覆盖，消除历史孤立配置。
  await runChannelEmptiedCleanup(deps.onChannelEmptied, canonicalChannelId);
  return removedIds;
}

/** 更新账号启停状态并推进凭据与路由代次；禁用时立刻中止在途请求与缓存。 */
export async function setStoredAccountEnabled(
  deps: Pick<StoredAccountRemovalDeps, "mutate" | "abort">,
  connectionId: string,
  enabled: boolean,
): Promise<void> {
  if (typeof enabled !== "boolean") throw new Error("Invalid account enabled state");
  let disabled = false;
  await deps.mutate((accounts) => {
    const account = accounts.find((item) => item.connectionId === connectionId);
    if (!account) throw new Error("Unknown account");
    // 重复启用会让原会话误判为账号已换代。写锁内核对最新状态，只有真实转换才撤销旧绑定。
    if (account.enabled === enabled) return;
    account.enabled = enabled;
    account.generation++;
    account.routingEpoch = (account.routingEpoch ?? 0) + 1;
    disabled = !enabled;
  });
  if (disabled) deps.abort(connectionId);
}

/** 清除无调度路径中指向已删除账号的会话偏好缓存。 */
export function forgetAccountPreferences(
  preferred: Map<string, string>,
  connectionId: string,
): void {
  for (const [poolKey, accountId] of preferred.entries()) {
    if (accountId === connectionId) preferred.delete(poolKey);
  }
}

/**
 * 清除调度器内归属于已删除账号的鉴权阻断、缓存事实与冷却恢复记录。
 *
 * 根因：账号删除后 `#retireCommittedAccountDriver` 未通知调度器，导致 `until: Infinity`
 * 的 `blocked` 条目与冷却键永久残留，污染 `blockedCount` / `coolingCount` 诊断并泄漏内存。
 */
export function forgetAccountRoutingState(
  blocked: Map<string, unknown>,
  cacheFacts: Map<string, unknown>,
  recovery: Pick<RoutingRecovery, "forgetMatching">,
  connectionId: string,
): void {
  for (const key of blocked.keys()) {
    if (key === connectionId) {
      blocked.delete(key);
      continue;
    }
    try {
      const parsed = JSON.parse(key);
      if (Array.isArray(parsed) && parsed[0] === connectionId) blocked.delete(key);
    } catch {
      // 非 JSON 键已通过直接相等比较处理。
    }
  }
  for (const key of cacheFacts.keys()) {
    try {
      const parsed = JSON.parse(key);
      if (Array.isArray(parsed) && parsed[1] === connectionId) cacheFacts.delete(key);
    } catch {
      // 忽略异常键格式。
    }
  }
  recovery.forgetMatching((resourceId) => {
    try {
      const parsed = JSON.parse(resourceId);
      if (!Array.isArray(parsed)) return false;
      if (parsed[0] === "account" && parsed[2] === connectionId) return true;
      return (
        parsed.length === 5 &&
        parsed[0] !== "provider" &&
        parsed[0] !== "account" &&
        parsed[0] !== "pool" &&
        parsed[1] === connectionId
      );
    } catch {
      return false;
    }
  });
}

export async function cleanupAntigravityHomes(
  homeIds: readonly string[],
  env?: NodeJS.ProcessEnv,
): Promise<void> {
  for (const homeId of new Set(homeIds)) {
    try {
      await removeIsolatedAntigravityHome(homeId, env);
    } catch (error) {
      log.warn(undefined, "清理孤立 Antigravity 账号目录失败", {
        homeId,
        code: (error as NodeJS.ErrnoException)?.code ?? "unknown",
      });
    }
  }
}
