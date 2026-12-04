import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const AGY_HOME_ID = /^[a-z0-9]{8,32}$/;

/** 读取 Antigravity CLI 副账号 grant 中经过格式校验的隔离目录标识。 */
export function readAntigravityHomeId(grant: unknown): string | undefined {
  if (!grant || typeof grant !== "object") return undefined;
  const metadata = (grant as { metadata?: unknown }).metadata;
  if (!metadata || typeof metadata !== "object") return undefined;
  const id = (metadata as { agyHome?: unknown }).agyHome;
  return typeof id === "string" && AGY_HOME_ID.test(id) ? id : undefined;
}

/** 删除不再被引用的 Antigravity CLI 副账号隔离目录，仅限定在 lcode-agy-bridge/accounts 下。 */
export async function removeIsolatedAntigravityHome(
  homeId: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  if (!AGY_HOME_ID.test(homeId)) return false;
  const base = env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  const directory = join(base, "lcode-agy-bridge", "accounts", homeId);
  await rm(directory, {
    recursive: true,
    force: true,
    ...(process.platform === "win32" ? { maxRetries: 3, retryDelay: 25 } : {}),
  });
  return true;
}
