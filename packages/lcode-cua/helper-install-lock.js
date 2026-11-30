import { mkdir, rm, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { CuaHelperError } from "./broker.js";

const activeInstallLocks = new Map();
const INSTALL_LOCK_TIMEOUT_MS = 30_000;
const INSTALL_LOCK_STALE_MS = 60_000;

// 修复：Main（授权/拖拽）与 Local Host（运行/预检）会并发调用 ensureInstalled；
// 通过 installRoot 下的目录锁与进程内队列串行化，防止并发 rename/回滚互相破坏。
export async function withHelperInstallLock(installRoot, task, onCleanupError) {
  const key = resolve(installRoot);
  const previous = activeInstallLocks.get(key) ?? Promise.resolve();
  let releaseInProcess;
  const current = new Promise((resolveLock) => {
    releaseInProcess = resolveLock;
  });
  const chained = previous.catch(() => undefined).then(() => current);
  activeInstallLocks.set(key, chained);
  await previous.catch(() => undefined);
  const lockDir = join(key, ".cua-install.lock");
  let acquired = false;
  try {
    await mkdir(key, { recursive: true, mode: 0o700 });
    const deadline = Date.now() + INSTALL_LOCK_TIMEOUT_MS;
    while (!acquired) {
      try {
        await mkdir(lockDir, { mode: 0o700 });
        acquired = true;
      } catch (error) {
        if (error?.code !== "EEXIST") throw error;
        const lockStat = await stat(lockDir).catch(() => undefined);
        if (lockStat && Date.now() - lockStat.mtimeMs > INSTALL_LOCK_STALE_MS) {
          await rm(lockDir, { recursive: true, force: true }).catch(() => undefined);
          continue;
        }
        if (Date.now() >= deadline) {
          throw new CuaHelperError("Timed out waiting for Computer Use Helper install lock.", {
            code: "install_failed",
          });
        }
        await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
      }
    }
    return await task();
  } finally {
    if (acquired) {
      await rm(lockDir, { recursive: true, force: true }).catch(onCleanupError);
    }
    releaseInProcess();
    if (activeInstallLocks.get(key) === chained) activeInstallLocks.delete(key);
  }
}
