import { createHash } from "node:crypto";
import { watch, type FSWatcher } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, dirname, isAbsolute } from "node:path";
import {
  automaticJava,
  automaticRust,
  matchingRoots,
  pathKey,
  readLsp,
  type UserLspConfig,
} from "./lspSettingsHelpers.js";

/**
 * 根因：单飞探测仅按 (root, dataBaseDir) 复用，写后并发读会搭便车拿到写前旧探测快照。
 * 修复依据：写操作与外部配置变更均递增代次并清空在途表，读路径携带起始代次隔离复用并复核。
 */
export function createInspectSingleFlight(
  inspect: (root: string, dataBaseDir: string) => Promise<unknown>,
) {
  const flights = new Map<string, Promise<unknown>>();
  let generation = 0;
  return {
    currentGeneration: () => generation,
    invalidate() {
      generation++;
      flights.clear();
    },
    run(root: string, dataBaseDir: string, gen: number): Promise<unknown> {
      const key = `${pathKey(root)}\0${pathKey(dataBaseDir)}\0${gen}`;
      const existing = flights.get(key);
      if (existing) return existing;
      const flight = Promise.resolve()
        .then(() => inspect(root, dataBaseDir))
        .finally(() => {
          if (flights.get(key) === flight) flights.delete(key);
        });
      flights.set(key, flight);
      return flight;
    },
  };
}

const DEFAULT_DEBOUNCE_MS = 80;
const RETRY_BUSY_MS = 60;

export function computeLspConfigFingerprint(doc: Record<string, unknown> | undefined): string {
  const payload = JSON.stringify([
    doc?.lsp ?? null,
    typeof doc?.lspReloadToken === "string" ? doc.lspReloadToken : null,
    doc?.lspAutoFetchDependencies === true,
    doc?.lspMavenAutoFetchConfirmed === true,
  ]);
  return createHash("sha256").update(payload).digest("hex").slice(0, 16);
}

function sameFileName(a: string, b: string): boolean {
  if (process.platform === "win32" || process.platform === "darwin") {
    return a.normalize("NFC").toLowerCase() === b.normalize("NFC").toLowerCase();
  }
  return a === b;
}

function tryReadLsp(doc: Record<string, unknown> | undefined): UserLspConfig | undefined {
  if (!doc) return undefined;
  try {
    return readLsp(doc);
  } catch {
    return undefined;
  }
}

export function shouldCancelAllDependenciesOnExternalDoc(
  doc: Record<string, unknown> | undefined,
  previousDoc?: Record<string, unknown>,
): boolean {
  if (!doc) return true;
  const config = tryReadLsp(doc);
  if (!config || !config.enabled || config.servers !== undefined) return true;
  if (doc.lspAutoFetchDependencies !== true) return true;
  const nextRust = automaticRust(config);
  const nextJava = automaticJava(config) && doc.lspMavenAutoFetchConfirmed === true;
  if (!nextRust && !nextJava) return true;
  const prevConfig = tryReadLsp(previousDoc);
  if (prevConfig) {
    const prevRust = automaticRust(prevConfig);
    const prevJava = automaticJava(prevConfig) && previousDoc?.lspMavenAutoFetchConfirmed === true;
    if ((prevRust && !nextRust) || (prevJava && !nextJava)) return true;
  }
  return false;
}

export async function cancelRevokedDependenciesOnExternalDoc(
  path: string,
  doc: Record<string, unknown> | undefined,
  previousDoc: Record<string, unknown> | undefined,
  dependencies: { rootsFor(path: string): string[]; cancel(path?: string, root?: string): void },
): Promise<void> {
  if (shouldCancelAllDependenciesOnExternalDoc(doc, previousDoc)) {
    dependencies.cancel(path);
    return;
  }
  const config = tryReadLsp(doc);
  if (!config) {
    dependencies.cancel(path);
    return;
  }
  const activeRoots = dependencies.rootsFor(path);
  for (const root of activeRoots) {
    const matches = await matchingRoots(config.trustedRoots, root);
    if (!matches.includes(true)) dependencies.cancel(path, root);
  }
}

/**
 * 监听当前用户 CLI 配置文件（`~/.lcode/cli/config.json`）的外部/跨窗口变更：
 * - 使用非保活 `fs.watch` 监听配置所在目录，按 80ms 防抖收敛原子替换事件；
 * - 通过 LSP 字段指纹严格去重自写回声，避免 `updateLspSettings` 重复广播；
 * - 仅在检测到外部真实变化（含非法 JSON 恢复或删除）时通知 Host 失效探测、广播 UI 与活跃 CLI 热更新。
 */
export function createLspConfigWatcher(params: {
  currentConfigPath: () => string;
  onExternalChange: (
    path: string,
    doc: Record<string, unknown> | undefined,
    previousDoc: Record<string, unknown> | undefined,
  ) => void | Promise<void>;
  debounceMs?: number;
}) {
  const debounceMs = params.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  let disposed = false;
  let watcher: FSWatcher | undefined;
  let watchedDir: string | undefined;
  let watchedFile: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastPath: string | undefined;
  let lastFingerprint: string | undefined;
  let lastDoc: Record<string, unknown> | undefined;
  let inFlight = false;
  let queuedRetry = false;

  const closeWatcher = () => {
    try {
      watcher?.close();
    } catch (closeError) {
      // 关闭监视器失败时仅丢弃旧句柄，不阻断 Host 释放或路径切换。
      void closeError;
    }
    watcher = undefined;
    watchedDir = undefined;
    watchedFile = undefined;
  };

  const scheduleCheck = (expectedPath: string, delayMs = debounceMs, busyRetried = false) => {
    if (disposed) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      void verifyExternalChange(expectedPath, busyRetried);
    }, delayMs);
    timer.unref?.();
  };

  const verifyExternalChange = async (expectedPath: string, busyRetried = false): Promise<void> => {
    if (disposed || params.currentConfigPath() !== expectedPath) return;
    if (inFlight) {
      queuedRetry = true;
      return;
    }
    inFlight = true;
    try {
      let doc: Record<string, unknown> | undefined;
      let nextFingerprint: string;
      try {
        const raw = await readFile(expectedPath, "utf8");
        try {
          const parsed: unknown = JSON.parse(raw);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            doc = parsed as Record<string, unknown>;
            nextFingerprint = computeLspConfigFingerprint(doc);
          } else {
            nextFingerprint = `raw:${createHash("sha256").update(raw).digest("hex").slice(0, 16)}`;
          }
        } catch {
          nextFingerprint = `raw:${createHash("sha256").update(raw).digest("hex").slice(0, 16)}`;
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT") {
          doc = undefined;
          nextFingerprint = computeLspConfigFingerprint(undefined);
        } else if (!busyRetried && (code === "EBUSY" || code === "EPERM" || code === "EACCES")) {
          // Windows 原子 rename 瞬间可能短暂占锁，延后一次复核避免吞掉真实外部修改。
          scheduleCheck(expectedPath, RETRY_BUSY_MS, true);
          return;
        } else {
          return;
        }
      }
      if (disposed || params.currentConfigPath() !== expectedPath) return;
      if (lastPath === expectedPath && lastFingerprint === nextFingerprint) return;
      const previousDoc = lastPath === expectedPath ? lastDoc : undefined;
      lastPath = expectedPath;
      lastFingerprint = nextFingerprint;
      lastDoc = doc;
      await params.onExternalChange(expectedPath, doc, previousDoc);
    } finally {
      inFlight = false;
      if (queuedRetry && !disposed) {
        queuedRetry = false;
        scheduleCheck(expectedPath);
      }
    }
  };

  const ensureWatching = (path: string) => {
    if (disposed || !isAbsolute(path)) return;
    const dir = dirname(path);
    const file = basename(path);
    if (watcher && watchedDir === dir && watchedFile === file) return;
    closeWatcher();
    try {
      const handle = watch(dir, { persistent: false }, (_eventType, filename) => {
        if (disposed || watcher !== handle) return;
        if (typeof filename === "string" && filename.length > 0 && !sameFileName(filename, file)) {
          return;
        }
        scheduleCheck(path);
      });
      handle.unref?.();
      handle.on("error", () => {
        if (watcher === handle) closeWatcher();
      });
      watcher = handle;
      watchedDir = dir;
      watchedFile = file;
    } catch {
      // 首次启动时 `.lcode/cli` 目录可能尚未创建；待后续写入或读取时按需挂载。
      closeWatcher();
    }
  };

  return {
    syncObserved(path: string, doc: Record<string, unknown> | undefined, source: "read" | "write") {
      if (disposed || !isAbsolute(path) || path !== params.currentConfigPath()) return;
      // 防抖期的普通读取若提前确认新指纹，监听器会吞掉外部撤权和对应的取消通知。
      if (lastPath !== path || source === "write") {
        lastPath = path;
        lastFingerprint = computeLspConfigFingerprint(doc);
        lastDoc = doc;
      }
      ensureWatching(path);
    },
    dispose() {
      disposed = true;
      lastDoc = undefined;
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      closeWatcher();
    },
  };
}
