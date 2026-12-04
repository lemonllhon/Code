import { readAntigravityHomeId, removeIsolatedAntigravityHome } from "@lcode/provider-node";
import { createServiceLogger } from "../logger/serviceLogger.js";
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

export function removeAccountAndCollectOrphans(
  accounts: StoredAccount[],
  connectionId: string,
): string[] {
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

export async function removeStoredAccount(
  mutate: (update: (accounts: StoredAccount[]) => void) => Promise<void>,
  connectionId: string,
  retireDriver: (id: string) => Promise<void>,
): Promise<void> {
  let orphanHomes: string[] = [];
  await mutate((accounts) => {
    orphanHomes = removeAccountAndCollectOrphans(accounts, connectionId);
  });
  await retireAndCleanupAntigravityHomes([retireDriver(connectionId)], orphanHomes);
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
