import { lstat, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";

const decompressGzip = promisify(gunzip);
const MAX_BLOCKMAP_COMPRESSED_BYTES = 4 * 1024 ** 2;
const MAX_BLOCKMAP_DECOMPRESSED_BYTES = 16 * 1024 ** 2;

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
}

/**
 * 解析 gzip 压缩的 electron-builder blockmap v2 并返回声明的目标文件总字节数；
 * 任何损坏、超限或非 v2 结构统一返回 null，禁止盲信损坏的基线元数据。
 */
export async function readGzipBlockMapTotalBytes(compressed: Buffer): Promise<number | null> {
  if (compressed.byteLength === 0 || compressed.byteLength > MAX_BLOCKMAP_COMPRESSED_BYTES) {
    return null;
  }
  try {
    const rawJson = await decompressGzip(compressed, {
      maxOutputLength: MAX_BLOCKMAP_DECOMPRESSED_BYTES,
    });
    const parsed = JSON.parse(rawJson.toString("utf8")) as {
      version?: unknown;
      files?: Array<{ sizes?: unknown } | null>;
    };
    const file = parsed?.files?.[0];
    if (
      parsed?.version !== "2" ||
      parsed.files?.length !== 1 ||
      !file ||
      !Array.isArray(file.sizes) ||
      file.sizes.length === 0 ||
      !file.sizes.every(
        (size): size is number =>
          typeof size === "number" && Number.isSafeInteger(size) && size > 0,
      )
    ) {
      return null;
    }
    const total = file.sizes.reduce((sum, size) => sum + size, 0);
    return Number.isSafeInteger(total) && total > 0 ? total : null;
  } catch {
    return null;
  }
}

async function removeStaleCurrentBlockMap(
  updaterCacheDir: string,
  onError?: (error: unknown) => void,
): Promise<void> {
  const blockMapPath = join(updaterCacheDir, "current.blockmap");
  if (dirname(blockMapPath) !== updaterCacheDir) return;
  try {
    const info = await lstat(blockMapPath).catch((error: unknown) => {
      if (isMissing(error)) return undefined;
      throw error;
    });
    if (info?.isFile() && !info.isSymbolicLink()) {
      await rm(blockMapPath, { force: true, maxRetries: 5, retryDelay: 150 });
    }
  } catch (error) {
    if (!isMissing(error)) onError?.(error);
  }
}

/**
 * 修复原因：用户手动运行 NSIS 安装器覆盖安装时，NSIS 只更新 *-updater/installer.exe，不会清理或同步
 * 同目录遗留的旧版本 current.blockmap；electron-updater 随后优先读取陈旧 current.blockmap 计算差量区间，
 * 从新 installer.exe 的错位偏移拷贝数据，直到下完百余 MB 差量块才触发 SHA-512 校验失败并回退整包重下。
 * 修复依据：核对 current.blockmap 解压后的块总字节数与 installer.exe 实际字节数；缺失基线或字节数不符时
 * 立即清理陈旧 current.blockmap，并返回是否存在可用的本地 installer.exe 基线文件。
 */
export async function reconcileWindowsDifferentialBaseline(
  updaterCacheDir: string,
  onError?: (error: unknown) => void,
): Promise<boolean> {
  const installerPath = join(updaterCacheDir, "installer.exe");
  const blockMapPath = join(updaterCacheDir, "current.blockmap");
  const installerStat = await lstat(installerPath).catch((error: unknown) => {
    if (isMissing(error)) return undefined;
    onError?.(error);
    return undefined;
  });

  if (!installerStat?.isFile() || installerStat.isSymbolicLink() || installerStat.size <= 0) {
    await removeStaleCurrentBlockMap(updaterCacheDir, onError);
    return false;
  }

  const blockMapStat = await lstat(blockMapPath).catch((error: unknown) => {
    if (isMissing(error)) return undefined;
    onError?.(error);
    return undefined;
  });
  if (!blockMapStat) {
    return true;
  }
  if (
    !blockMapStat.isFile() ||
    blockMapStat.isSymbolicLink() ||
    blockMapStat.size <= 0 ||
    blockMapStat.size > MAX_BLOCKMAP_COMPRESSED_BYTES
  ) {
    if (!blockMapStat.isSymbolicLink()) {
      await removeStaleCurrentBlockMap(updaterCacheDir, onError);
    }
    return true;
  }

  try {
    const compressed = await readFile(blockMapPath);
    const declaredBytes = await readGzipBlockMapTotalBytes(compressed);
    if (declaredBytes !== installerStat.size) {
      await removeStaleCurrentBlockMap(updaterCacheDir, onError);
    }
  } catch (error) {
    if (!isMissing(error)) onError?.(error);
    await removeStaleCurrentBlockMap(updaterCacheDir, onError);
  }
  return true;
}
