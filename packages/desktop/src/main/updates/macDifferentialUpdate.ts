import { lstat, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { computeOperations } from "electron-updater/out/differentialDownloader/downloadPlanBuilder.js";
import semver from "semver";
import { logger } from "../telemetry/logger.js";
import {
  computeFileSha512Base64,
  downloadDifferentialWithConcurrency,
  RangeDownloadProtocolError,
} from "./parallelRangeDownloader.js";
import {
  buildOptimizedDifferentialSchedule,
  type OptimizedDifferentialSchedule,
} from "./parallelRangePlan.js";
import {
  downloadVerifiedUpdateArtifact,
  type UpdateArtifactFetch,
} from "./verifiedUpdateArtifact.js";

const decompress = promisify(gunzip);
const MAX_MAP_BYTES = 4 * 1024 ** 2;
const MAX_MAP_OUTPUT_BYTES = 16 * 1024 ** 2;
const MAX_RANGE_REQUESTS = 256;
type BlockMap = Parameters<typeof computeOperations>[0];
type MacDownloadOptions = Omit<Parameters<typeof downloadVerifiedUpdateArtifact>[0], "fetcher"> & {
  installedVersion: string;
  targetVersion: string;
  fetcher: (url: string, options: RequestInit) => Promise<Response>;
};

class MacDifferentialDownloadError extends Error {}

async function readBlockMap(
  url: URL,
  expectedSize: number,
  source: "installed" | "target",
  { fetcher, signal }: MacDownloadOptions,
): Promise<BlockMap> {
  const response = await fetcher(url.href, { signal });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new MacDifferentialDownloadError(
      `${source} blockmap unavailable (HTTP ${response.status})`,
    );
  }
  const chunks: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > MAX_MAP_BYTES) {
      throw new MacDifferentialDownloadError(`${source} blockmap exceeds size limit`);
    }
    chunks.push(chunk);
  }
  const json = await decompress(Buffer.concat(chunks), { maxOutputLength: MAX_MAP_OUTPUT_BYTES });
  const map = JSON.parse(json.toString("utf8")) as BlockMap;
  const file = map.files?.[0];
  if (
    map.version !== "2" ||
    map.files?.length !== 1 ||
    !file ||
    file.name !== "file" ||
    file.offset !== 0 ||
    !Array.isArray(file.sizes) ||
    !Array.isArray(file.checksums) ||
    file.sizes.length !== file.checksums.length ||
    !file.checksums.every((checksum) => typeof checksum === "string") ||
    !file.sizes.every((size) => Number.isSafeInteger(size) && size > 0) ||
    file.sizes.reduce((sum, size) => sum + size, 0) !== expectedSize
  ) {
    throw new MacDifferentialDownloadError(`${source} blockmap is invalid or mismatches DMG size`);
  }
  return map;
}

async function prepareDifferentialPlan(
  options: MacDownloadOptions,
): Promise<{ oldPath: string; schedule: OptimizedDifferentialSchedule } | string> {
  const { artifact, directory, installedVersion, targetVersion } = options;
  if (!artifact.hasExternalBlockMap) return "target manifest has no DMG blockmap";
  if (!semver.valid(installedVersion)) return "invalid installed version";
  const prefix = `LCode-${targetVersion}-mac-`;
  const suffix = artifact.fileName.slice(prefix.length);
  if (!artifact.fileName.startsWith(prefix) || !/^(x64|arm64)\.dmg$/u.test(suffix)) {
    return "target DMG filename does not match version and architecture";
  }
  const oldName = `LCode-${installedVersion}-mac-${suffix}`;
  const oldPath = join(dirname(directory), `mac-${installedVersion}`, oldName);
  const base = await lstat(oldPath).catch(() => null);
  if (!base?.isFile() || base.size === 0) return "installed DMG cache is unavailable";

  const targetUrl = new URL(artifact.url);
  const downloadRoot = "/api/v1/releases/download/";
  if (
    decodeURIComponent(targetUrl.pathname) !==
    `${downloadRoot}v${targetVersion}/${artifact.fileName}`
  ) {
    return "target DMG does not use the versioned download route";
  }
  const oldMapUrl = new URL(targetUrl.origin);
  oldMapUrl.pathname = `${downloadRoot}${encodeURIComponent(`v${installedVersion}`)}/${oldName}.blockmap`;
  targetUrl.pathname += ".blockmap";
  const oldMap = await readBlockMap(oldMapUrl, base.size, "installed", options);
  const newMap = await readBlockMap(targetUrl, artifact.size, "target", options);
  const plan = computeOperations(oldMap, newMap, logger);
  const schedule = buildOptimizedDifferentialSchedule(plan);
  // 避免因压缩块变化太多而增加大量往返请求，直接走同一版本的完整包。
  const planSummary = `ranges=${schedule.downloadTasks.length} rawRanges=${schedule.rawDownloadRangeCount} downloadBytes=${schedule.totalDownloadBytes} dmgBytes=${artifact.size}`;
  if (
    schedule.downloadTasks.length > MAX_RANGE_REQUESTS ||
    schedule.totalDownloadBytes >= artifact.size * 0.85
  ) {
    return `differential plan exceeds limits (${planSummary})`;
  }

  logger.info(
    `[auto-update] DMG differential: ${installedVersion} -> ${targetVersion} ${planSummary}`,
  );
  return { oldPath, schedule };
}

export async function downloadMacUpdateArtifact(options: MacDownloadOptions): Promise<string> {
  const { artifact, directory, installedVersion, targetVersion, signal, onProgress } = options;
  const destination = resolve(directory, artifact.fileName);
  const versions = `${installedVersion} -> ${targetVersion}`;
  let fullNetworkStarted = false;
  const fetchFullDmg: UpdateArtifactFetch = async (url, request) => {
    if (signal?.aborted) throw new Error("cancelled");
    if (!fullNetworkStarted) {
      fullNetworkStarted = true;
      onProgress?.(0, artifact.size);
    }
    return options.fetcher(url, request);
  };
  const downloadFullPackage = (): Promise<string> => {
    if (signal?.aborted) return Promise.reject(new Error("cancelled"));
    fullNetworkStarted = false;
    return downloadVerifiedUpdateArtifact({
      ...options,
      fetcher: fetchFullDmg,
      onProgress: (bytes: number, total: number) => {
        // 校验器命中目标缓存时也会报告整包字节，此时没有启动网络下载。
        if (fullNetworkStarted) onProgress?.(bytes, total);
      },
    });
  };

  // 清单未声明外部 blockmap 时同步直入 downloadVerifiedUpdateArtifact，避免无意义的磁盘探测引入额外异步帧。
  if (!artifact.hasExternalBlockMap) {
    logger.info(
      `[auto-update] DMG full download: ${versions}, target manifest has no DMG blockmap`,
    );
    return downloadFullPackage();
  }

  // 命中本地已校验目标 DMG 缓存时不启动任何网络请求，也不额外刷进度。
  const cachedInfo = await stat(destination).catch(() => null);
  if (
    cachedInfo?.isFile() &&
    cachedInfo.size === artifact.size &&
    (await computeFileSha512Base64(destination)) === artifact.sha512
  ) {
    return destination;
  }

  try {
    const prepared = await prepareDifferentialPlan(options).catch((error: unknown) => {
      if (error instanceof MacDifferentialDownloadError) throw error;
      throw new MacDifferentialDownloadError("unable to prepare DMG differential plan");
    });
    if (typeof prepared === "string") {
      if (signal?.aborted) throw new Error("cancelled");
      logger.info(`[auto-update] DMG full download: ${versions}, ${prepared}`);
      return await downloadFullPackage();
    }

    return await downloadDifferentialWithConcurrency({
      url: artifact.url,
      oldFilePath: prepared.oldPath,
      destinationPath: destination,
      expectedSize: artifact.size,
      expectedSha512: artifact.sha512,
      schedule: prepared.schedule,
      fetcher: options.fetcher,
      ...(options.concurrency !== undefined ? { concurrency: options.concurrency } : {}),
      signal,
      // 修复原因：写入完整 DMG 的进度包含旧包复制的字节，下载进度只统计网络 Range 响应体。
      onProgress: onProgress ? (p) => onProgress(p.transferred, p.total) : undefined,
    });
  } catch (error) {
    if (signal?.aborted) throw new Error("cancelled");
    // 旧 DMG 可能被清理或破坏。只在临时文件通过最终摘要校验后才允许安装。
    const reason =
      error instanceof MacDifferentialDownloadError || error instanceof RangeDownloadProtocolError
        ? error.message
        : "DMG reconstruction or verification failed";
    logger.warn(
      `[auto-update] DMG differential download failed, using full package: ${versions}, ${reason}`,
    );
    return downloadFullPackage();
  }
}
