/* Windows NSIS / Linux AppImage 差量更新与三端 electron-updater 整包下载的 6 路并发 Range 加速器。 */
import { CancellationError } from "builder-util-runtime";
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { computeOperations } from "electron-updater/out/differentialDownloader/downloadPlanBuilder.js";
import {
  type CancellationTokenLike,
  compressGzipBuffer,
  fetchGzipBlockMap,
  fetchRemoteByteSlice,
  normalizeOptionalHeaders,
  parseRawDeflateBlockMap,
  readCachedGzipBlockMap,
  readEmbeddedAppImageBlockMap,
  runWithUpdaterCancellationToken,
} from "./electronUpdaterBlockMaps.js";
import {
  downloadDifferentialWithConcurrency,
  downloadFullWithConcurrency,
  type ParallelDownloadProgress,
  type RangeCapableFetch,
} from "./parallelRangeDownloader.js";
import {
  buildOptimizedDifferentialSchedule,
  DEFAULT_MIN_PARALLEL_FULL_BYTES,
} from "./parallelRangePlan.js";

interface HttpExecutorDownloadOptions {
  readonly headers?: Record<string, string> | null;
  readonly cancellationToken: CancellationTokenLike;
  readonly sha512?: string | null;
  onProgress?: (progress: ParallelDownloadProgress) => void;
}

interface HttpExecutorLike {
  download(
    url: URL | string,
    destination: string,
    options: HttpExecutorDownloadOptions,
  ): Promise<string>;
}

interface ResolvedFileLike {
  readonly url: URL;
  readonly info: {
    readonly size?: number;
    readonly sha512?: string;
    readonly blockMapSize?: number;
  };
}

interface ProviderLike {
  getBlockMapFiles(
    baseUrl: URL,
    oldVersion: string,
    newVersion: string,
    oldVersionUrl?: string | null,
  ): Promise<[URL, URL]>;
}

interface DownloadUpdateOptionsLike {
  readonly updateInfoAndProvider: {
    readonly info: { readonly version: string };
    readonly provider: ProviderLike;
  };
  readonly requestHeaders?: Record<string, string> | null;
  readonly cancellationToken: CancellationTokenLike;
}

export interface AcceleratableAutoUpdater {
  httpExecutor?: HttpExecutorLike | null;
  downloadedUpdateHelper?: { readonly cacheDir: string } | null;
  previousBlockmapBaseUrlOverride?: string | null;
  _testOnlyOptions?: { readonly isUseDifferentialDownload?: boolean } | null;
  readonly app?: { readonly version: string };
  listenerCount(event: string): number;
  emit(event: string, ...args: unknown[]): boolean;
  differentialDownloadInstaller?: (
    fileInfo: ResolvedFileLike,
    downloadUpdateOptions: DownloadUpdateOptionsLike,
    installerPath: string,
    provider: ProviderLike,
    oldInstallerFileName: string,
  ) => Promise<boolean>;
  downloadDifferential?: (
    fileInfo: ResolvedFileLike,
    oldFile: string,
    updateFile: string,
    provider: ProviderLike,
    downloadUpdateOptions: DownloadUpdateOptionsLike,
  ) => Promise<boolean>;
}

export interface UpdaterAcceleratorOptions {
  getFetcher: () => RangeCapableFetch;
  getExpectedArtifact: () => { url: string; size: number; sha512: string } | null;
  getInstalledVersion: () => string;
  logger: {
    info: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
  };
}

const acceleratedUpdaters = new WeakSet<object>();

/**
 * 为真实 electron-updater 实例注入三端统一的 6 路并发 Range 差量与整包下载加速器。
 * 保持 Main `autoUpdater.ts` 唯一状态所有者、签名校验与待安装缓存目录约定不变。
 */
export function installAutoUpdaterDownloadAccelerator(
  updaterTarget: object,
  options: UpdaterAcceleratorOptions,
): void {
  const updater = updaterTarget as AcceleratableAutoUpdater;
  if (!updater || typeof updater !== "object" || !updater.httpExecutor) {
    return;
  }
  if (acceleratedUpdaters.has(updater)) {
    return;
  }
  acceleratedUpdaters.add(updater);

  const executor = updater.httpExecutor;
  const originalDownload = executor.download.bind(executor);

  executor.download = async (url, destination, downloadOptions) => {
    const targetUrl = typeof url === "string" ? url : url.href;
    const expected = options.getExpectedArtifact();
    const expectedSize = expected && expected.url === targetUrl ? expected.size : null;
    const expectedSha512 = downloadOptions.sha512 ?? expected?.sha512 ?? null;

    if (
      expectedSize === null ||
      expectedSize < DEFAULT_MIN_PARALLEL_FULL_BYTES ||
      !expectedSha512
    ) {
      return originalDownload(url, destination, downloadOptions);
    }

    return runWithUpdaterCancellationToken(downloadOptions.cancellationToken, async (signal) =>
      downloadFullWithConcurrency({
        url: targetUrl,
        destinationPath: destination,
        expectedSize,
        expectedSha512,
        fetcher: options.getFetcher(),
        requestHeaders: normalizeOptionalHeaders(downloadOptions.headers),
        signal,
        onProgress: (progress) => downloadOptions.onProgress?.(progress),
      }),
    );
  };

  if (typeof updater.differentialDownloadInstaller === "function") {
    updater.differentialDownloadInstaller = async (
      fileInfo,
      downloadUpdateOptions,
      installerPath,
      _providerArg,
      oldInstallerFileName,
    ) => {
      try {
        if (
          updater._testOnlyOptions != null &&
          !updater._testOnlyOptions.isUseDifferentialDownload
        ) {
          return true;
        }
        const cacheDir = updater.downloadedUpdateHelper?.cacheDir;
        const expectedSize = fileInfo.info.size;
        const expectedSha512 = fileInfo.info.sha512;
        if (!cacheDir || !expectedSize || !expectedSha512) {
          return true;
        }
        const provider = downloadUpdateOptions.updateInfoAndProvider.provider;
        const oldVersion = updater.app?.version ?? options.getInstalledVersion();
        const newVersion = downloadUpdateOptions.updateInfoAndProvider.info.version;
        const [oldBlockMapUrl, newBlockMapUrl] = await provider.getBlockMapFiles(
          fileInfo.url,
          oldVersion,
          newVersion,
          updater.previousBlockmapBaseUrlOverride,
        );
        const headers = normalizeOptionalHeaders(downloadUpdateOptions.requestHeaders);
        const fetcher = options.getFetcher();

        await runWithUpdaterCancellationToken(
          downloadUpdateOptions.cancellationToken,
          async (signal) => {
            const newBlockMap = await fetchGzipBlockMap(newBlockMapUrl, fetcher, headers, signal);
            const pendingBlockMapPath = join(dirname(installerPath), "current.blockmap");
            await writeFile(
              pendingBlockMapPath,
              await compressGzipBuffer(JSON.stringify(newBlockMap)),
            );
            const oldBlockMap =
              (await readCachedGzipBlockMap(cacheDir)) ??
              (await fetchGzipBlockMap(oldBlockMapUrl, fetcher, headers, signal));
            const operations = computeOperations(oldBlockMap, newBlockMap, options.logger);
            const schedule = buildOptimizedDifferentialSchedule(operations);
            options.logger.info(
              `[auto-update] Windows differential: ${oldVersion} -> ${newVersion} rawRanges=${schedule.rawDownloadRangeCount} parallelRanges=${schedule.downloadTasks.length} downloadBytes=${schedule.totalDownloadBytes} fullBytes=${expectedSize}`,
            );
            await downloadDifferentialWithConcurrency({
              url: fileInfo.url.href,
              oldFilePath: join(cacheDir, oldInstallerFileName),
              destinationPath: installerPath,
              expectedSize,
              expectedSha512,
              schedule,
              fetcher,
              requestHeaders: headers,
              signal,
              onProgress:
                updater.listenerCount("download-progress") > 0
                  ? (progress) => updater.emit("download-progress", progress)
                  : undefined,
            });
          },
        );
        return false;
      } catch (err) {
        if (err instanceof CancellationError || downloadUpdateOptions.cancellationToken.cancelled) {
          throw err instanceof CancellationError ? err : new CancellationError();
        }
        options.logger.error(
          `Cannot download differentially, fallback to full download: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`,
        );
        if (updater._testOnlyOptions != null) {
          throw err;
        }
        return true;
      }
    };
  }

  if (typeof updater.downloadDifferential === "function") {
    updater.downloadDifferential = async (
      fileInfo,
      oldFile,
      updateFile,
      _provider,
      downloadUpdateOptions,
    ) => {
      try {
        const expectedSize = fileInfo.info.size;
        const expectedSha512 = fileInfo.info.sha512;
        const blockMapSize = fileInfo.info.blockMapSize;
        if (!expectedSize || !expectedSha512 || !blockMapSize) {
          return true;
        }
        const headers = normalizeOptionalHeaders(downloadUpdateOptions.requestHeaders);
        const fetcher = options.getFetcher();

        await runWithUpdaterCancellationToken(
          downloadUpdateOptions.cancellationToken,
          async (signal) => {
            const tailOffset = expectedSize - (blockMapSize + 4);
            const tailBytes = await fetchRemoteByteSlice({
              url: fileInfo.url.href,
              start: tailOffset,
              endInclusive: expectedSize - 1,
              totalSize: expectedSize,
              fetcher,
              headers,
              signal,
            });
            const newBlockMap = await parseRawDeflateBlockMap(
              tailBytes.subarray(0, tailBytes.length - 4),
            );
            const oldBlockMap = await readEmbeddedAppImageBlockMap(oldFile);
            const operations = computeOperations(oldBlockMap, newBlockMap, options.logger);
            const schedule = buildOptimizedDifferentialSchedule(operations);
            options.logger.info(
              `[auto-update] AppImage differential: rawRanges=${schedule.rawDownloadRangeCount} parallelRanges=${schedule.downloadTasks.length} downloadBytes=${schedule.totalDownloadBytes} fullBytes=${expectedSize}`,
            );
            await downloadDifferentialWithConcurrency({
              url: fileInfo.url.href,
              oldFilePath: oldFile,
              destinationPath: updateFile,
              expectedSize,
              expectedSha512,
              schedule,
              fetcher,
              requestHeaders: headers,
              appendTailBytes: tailBytes,
              signal,
              onProgress:
                updater.listenerCount("download-progress") > 0
                  ? (progress) => updater.emit("download-progress", progress)
                  : undefined,
            });
          },
        );
        return false;
      } catch (err) {
        if (err instanceof CancellationError || downloadUpdateOptions.cancellationToken.cancelled) {
          throw err instanceof CancellationError ? err : new CancellationError();
        }
        options.logger.error(
          `Cannot download differentially, fallback to full download: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`,
        );
        return process.platform === "linux";
      }
    };
  }
}
