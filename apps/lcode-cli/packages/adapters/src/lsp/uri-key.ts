import { realpath, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface CanonicalUriKeyOptions {
  sampleUri?: string;
  sampleFilePath?: string;
  caseSensitive?: boolean;
  realpathFn?: (filePath: string) => Promise<string>;
  statFn?: (filePath: string) => Promise<{ dev: bigint; ino: bigint }>;
}

const volumeCaseCache = new Map<string, boolean>();
const volumeCaseInflight = new Map<string, Promise<boolean>>();

/**
 * 根因：此前在判断平台前无条件执行 `filePath.normalize("NFC")`，导致 Windows NTFS 与 Linux 上
 * NFC（`café.ts`）和 NFD（`cafe\u0301.ts`）两份不同文件 ID 的独立文档被误合并为同一文件。
 * 修复依据：非 macOS 平台保留原始码元序列不做 NFC 折叠；仅 macOS 规整 `/var`、`/tmp`、`/etc` 前缀与 APFS/HFS+ 归一化别名。
 */
export function normalizeDarwinAliasPath(filePath: string): string {
  if (process.platform !== "darwin") return filePath;
  return filePath.normalize("NFC").replace(/^\/(var|tmp|etc)(?=\/|$)/u, "/private/$1");
}

/** 异步获取目标文件系统真实文件身份键（`(dev, ino)`），用于区分同形不同文件并归并合法路径别名。 */
export async function probeFileIdentityKey(
  filePath: string,
  statFn: (target: string) => Promise<{ dev: bigint; ino: bigint }> = (target) =>
    stat(target, { bigint: true }),
): Promise<string | undefined> {
  try {
    const info = await statFn(resolve(filePath));
    return info.ino !== 0n ? `id:${info.dev}:${info.ino}` : undefined;
  } catch {
    return undefined;
  }
}

function swapFirstAsciiCase(name: string): string | undefined {
  const idx = name.search(/[a-z]/i);
  if (idx < 0) return undefined;
  const ch = name[idx]!;
  return (
    name.slice(0, idx) +
    (ch === ch.toLowerCase() ? ch.toUpperCase() : ch.toLowerCase()) +
    name.slice(idx + 1)
  );
}

/**
 * 异步探测给定文件或目录所在卷是否区分大小写（同一 `(dev, ino)` 判定不区分，互换路径 `ENOENT` 或不同 inode 判定区分）。
 * 结果按父目录缓存在进程内，供同步路径比对安全复用。
 */
export async function probeVolumeCaseSensitive(
  samplePath: string,
  statFn: (filePath: string) => Promise<{ dev: bigint; ino: bigint }> = (filePath) =>
    stat(filePath, { bigint: true }),
): Promise<boolean> {
  const resolved = resolve(samplePath);
  const cacheKey = dirname(resolved);
  const cached = volumeCaseCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const pending = volumeCaseInflight.get(cacheKey);
  if (pending) return pending;

  const task = (async () => {
    const swappedBase = swapFirstAsciiCase(basename(resolved));
    if (!swappedBase) return process.platform !== "win32";
    const swapped = join(cacheKey, swappedBase);
    try {
      const originalStat = await statFn(resolved);
      try {
        const swappedStat = await statFn(swapped);
        const sensitive = !(
          originalStat.ino !== 0n &&
          originalStat.dev === swappedStat.dev &&
          originalStat.ino === swappedStat.ino
        );
        volumeCaseCache.set(cacheKey, sensitive);
        return sensitive;
      } catch (swappedErr) {
        // 大小写互换路径不存在表明所在卷区分大小写。
        void swappedErr;
        volumeCaseCache.set(cacheKey, true);
        return true;
      }
    } catch (statErr) {
      // 样本路径不可访问时退回平台默认策略且不写入缓存。
      void statErr;
      return process.platform !== "win32";
    } finally {
      volumeCaseInflight.delete(cacheKey);
    }
  })();
  volumeCaseInflight.set(cacheKey, task);
  return task;
}

export function getCachedVolumeCaseSensitive(filePath?: string): boolean {
  if (filePath) {
    let cur = resolve(filePath);
    for (let i = 0; i < 6; i++) {
      const hit = volumeCaseCache.get(cur);
      if (hit !== undefined) return hit;
      const parent = dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  return process.platform !== "win32";
}

/**
 * 根因：仅在 win32 折叠大小写且未解析符号链接时，macOS 默认大小写不敏感 APFS 或 `/var` → `/private/var` 别名会导致同文件 URI 失配。
 * 修复依据：经异步 realpath 归并符号链接，并用 (dev, ino) 探测所在卷真实大小写敏感性，避免大小写敏感 APFS/Linux 误合并。
 */
export function createCanonicalUriKeyResolver(options?: CanonicalUriKeyOptions) {
  const realpathFn = options?.realpathFn ?? ((filePath: string) => realpath(filePath));
  const customStatFn = options?.statFn;
  const statFn = customStatFn ?? ((filePath: string) => stat(filePath, { bigint: true }));
  let caseSensitivePromise: Promise<boolean> | undefined;

  const isCaseSensitive = (): Promise<boolean> => {
    if (options?.caseSensitive !== undefined) return Promise.resolve(options.caseSensitive);
    if (caseSensitivePromise) return caseSensitivePromise;
    caseSensitivePromise = (async () => {
      let sample = options?.sampleFilePath;
      if (!sample && options?.sampleUri) {
        try {
          sample = resolve(fileURLToPath(options.sampleUri));
        } catch (uriErr) {
          // 样本非 file URI 时退回平台默认大小写敏感策略。
          void uriErr;
        }
      }
      if (!sample) return process.platform !== "win32";
      if (!customStatFn) return probeVolumeCaseSensitive(sample);
      const swappedBase = swapFirstAsciiCase(basename(sample));
      if (!swappedBase) return process.platform !== "win32";
      const swapped = join(dirname(sample), swappedBase);
      try {
        const originalStat = await statFn(sample);
        try {
          const swappedStat = await statFn(swapped);
          return !(
            originalStat.ino !== 0n &&
            originalStat.dev === swappedStat.dev &&
            originalStat.ino === swappedStat.ino
          );
        } catch (swappedErr) {
          // 大小写互换路径不存在表明所在卷区分大小写。
          void swappedErr;
          return true;
        }
      } catch (statErr) {
        // 样本路径不可访问时退回平台默认策略。
        void statErr;
        return process.platform !== "win32";
      }
    })();
    return caseSensitivePromise;
  };

  const cache = new Map<string, Promise<string>>();
  return (uri: string): Promise<string> => {
    const cached = cache.get(uri);
    if (cached) return cached;
    const pending = (async () => {
      let canonical: string;
      try {
        canonical = resolve(fileURLToPath(uri));
      } catch (uriErr) {
        // 非 file URI 退回原始字符串比对。
        void uriErr;
        return uri;
      }
      try {
        canonical = await realpathFn(canonical);
      } catch (realpathErr) {
        // 文件尚未落盘或为虚拟路径时保留 resolve 路径继续归并。
        void realpathErr;
      }
      const identityKey = await probeFileIdentityKey(canonical, statFn);
      if (identityKey) return identityKey;
      const normalized = normalizeDarwinAliasPath(canonical);
      return (await isCaseSensitive()) ? normalized : normalized.toLowerCase();
    })();
    cache.set(uri, pending);
    return pending;
  };
}
