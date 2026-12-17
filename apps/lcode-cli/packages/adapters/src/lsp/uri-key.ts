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

/**
 * 根因：仅在 win32 折叠大小写且未解析符号链接时，macOS 默认大小写不敏感 APFS 或 `/var` → `/private/var` 别名会导致同文件 URI 失配。
 * 修复依据：经异步 realpath 归并符号链接，并用 (dev, ino) 探测所在卷真实大小写敏感性，避免大小写敏感 APFS/Linux 误合并。
 */
export function createCanonicalUriKeyResolver(options?: CanonicalUriKeyOptions) {
  const realpathFn = options?.realpathFn ?? ((filePath: string) => realpath(filePath));
  const statFn = options?.statFn ?? ((filePath: string) => stat(filePath, { bigint: true }));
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
      const base = sample ? basename(sample) : "";
      const idx = base.search(/[a-z]/i);
      if (!sample || idx < 0) return process.platform !== "win32";
      const ch = base[idx]!;
      const swapped = join(
        dirname(sample),
        base.slice(0, idx) +
          (ch === ch.toLowerCase() ? ch.toUpperCase() : ch.toLowerCase()) +
          base.slice(idx + 1),
      );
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
      return (await isCaseSensitive()) ? canonical : canonical.toLowerCase();
    })();
    cache.set(uri, pending);
    return pending;
  };
}
