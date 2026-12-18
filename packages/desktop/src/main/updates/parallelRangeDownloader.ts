/* 全平台自动更新多路并发 HTTP Range 下载与差量随机偏移落盘协调器（统一复用于 Windows / macOS / Linux）。 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, rename, rm, stat, type FileHandle } from "node:fs/promises";
import { dirname } from "node:path";
import {
  cancelRangeBodyQuietly,
  computeFileSha512Base64,
  createMonotonicProgressTracker,
  executeLocalCopyTasks,
  fetchAndWriteSingleRangeWithRetry,
  type MonotonicProgressTracker,
  type ParallelDownloadProgress,
  type RangeCapableFetch,
  type RangeCapableResponse,
  RangeDownloadProtocolError,
  runRangeWorkerPool,
  streamRangeResponseToOffset,
  throwIfRangeAborted,
  writeBufferFully,
} from "./parallelRangeIo.js";
import {
  buildFullDownloadChunks,
  DEFAULT_MIN_PARALLEL_FULL_BYTES,
  DEFAULT_RANGE_CHUNK_BYTES,
  DEFAULT_RANGE_CONCURRENCY,
  type OptimizedDifferentialSchedule,
  type ScheduledRangeDownloadTask,
} from "./parallelRangePlan.js";
import {
  createRangeMirrorCoordinator,
  fetchWithMirrorFailover,
  type RangeMirrorSwitchOptions,
} from "./parallelRangeMirrorSwitch.js";

export {
  computeFileSha512Base64,
  RangeDownloadProtocolError,
  type ParallelDownloadProgress,
  type RangeCapableFetch,
  type RangeCapableResponse,
};

async function closeQuietly(handle: FileHandle | null): Promise<void> {
  if (!handle) return;
  try {
    await handle.close();
  } catch (_closeIgnored) {
    // 清理异常分支中的临时文件句柄时忽略已关闭错误，保留原始下载失败原因。
    void _closeIgnored;
  }
}

async function removeQuietly(filePath: string): Promise<void> {
  try {
    await rm(filePath, { force: true });
  } catch (_rmIgnored) {
    // 清理临时 .partial 文件失败（例如根本未创建）不应覆盖主错误。
    void _rmIgnored;
  }
}

/**
 * 执行三端统一的差量并发下载与本地基线拼合，写入临时文件并通过 size + SHA-512 校验后原子落盘到 destinationPath。
 */
export async function downloadDifferentialWithConcurrency(options: {
  url: string;
  oldFilePath: string;
  destinationPath: string;
  expectedSize: number;
  expectedSha512: string;
  schedule: OptimizedDifferentialSchedule;
  fetcher: RangeCapableFetch;
  requestHeaders?: Record<string, string>;
  appendTailBytes?: Uint8Array;
  concurrency?: number;
  signal?: AbortSignal;
  onProgress?: (progress: ParallelDownloadProgress) => void;
}): Promise<string> {
  const {
    url,
    oldFilePath,
    destinationPath,
    expectedSize,
    expectedSha512,
    schedule,
    fetcher,
    requestHeaders,
    appendTailBytes,
    concurrency = DEFAULT_RANGE_CONCURRENCY,
    signal,
    onProgress,
  } = options;

  const tailLength = appendTailBytes?.byteLength ?? 0;
  if (schedule.totalOutputBytes + tailLength !== expectedSize) {
    throw new RangeDownloadProtocolError(
      `Differential schedule output ${schedule.totalOutputBytes + tailLength} mismatches expected ${expectedSize}`,
    );
  }

  throwIfRangeAborted(signal);
  await mkdir(dirname(destinationPath), { recursive: true });
  const tempPath = `${destinationPath}.partial-${process.pid}-${randomUUID()}`;
  const runAbort = new AbortController();
  const onCallerAbort = () => runAbort.abort();
  signal?.addEventListener("abort", onCallerAbort, { once: true });

  let oldHandle: FileHandle | null = null;
  let outHandle: FileHandle | null = null;
  try {
    throwIfRangeAborted(signal);
    oldHandle = await open(oldFilePath, "r");
    outHandle = await open(tempPath, "wx");
    await outHandle.truncate(expectedSize);

    const tracker = createMonotonicProgressTracker(schedule.totalDownloadBytes, onProgress);
    if (schedule.totalDownloadBytes > 0) {
      tracker.emitZero();
    }

    const activeOut = outHandle;
    const activeOld = oldHandle;

    await Promise.all([
      executeLocalCopyTasks({
        oldHandle: activeOld,
        outHandle: activeOut,
        tasks: schedule.copyTasks,
        signal: runAbort.signal,
      }),
      runRangeWorkerPool<ScheduledRangeDownloadTask>(
        schedule.downloadTasks,
        concurrency,
        async (task) => {
          await fetchAndWriteSingleRangeWithRetry({
            url,
            rangeStart: task.rangeStart,
            rangeEndExclusive: task.rangeEndExclusive,
            destOffset: task.destOffset,
            remoteTotalSize: expectedSize,
            headers: requestHeaders,
            fetcher,
            outHandle: activeOut,
            signal: runAbort.signal,
            tracker,
          });
        },
      ),
      tailLength > 0
        ? writeBufferFully(activeOut, appendTailBytes!, tailLength, schedule.totalOutputBytes)
        : Promise.resolve(),
    ]);

    throwIfRangeAborted(signal);
    await outHandle.close();
    outHandle = null;
    await oldHandle.close();
    oldHandle = null;

    const actualStat = await stat(tempPath);
    if (actualStat.size !== expectedSize) {
      throw new Error(
        `Update artifact size mismatch: expected ${expectedSize}, received ${actualStat.size}`,
      );
    }
    const actualSha512 = await computeFileSha512Base64(tempPath);
    if (actualSha512 !== expectedSha512) {
      throw new Error("Update artifact SHA-512 checksum mismatch");
    }
    throwIfRangeAborted(signal);
    await rm(destinationPath, { force: true });
    await rename(tempPath, destinationPath);
    return destinationPath;
  } catch (err) {
    runAbort.abort();
    await closeQuietly(outHandle);
    await closeQuietly(oldHandle);
    await removeQuietly(tempPath);
    if (signal?.aborted) {
      throw new Error("cancelled");
    }
    throw err;
  } finally {
    signal?.removeEventListener("abort", onCallerAbort);
  }
}

async function streamFull200BodyToHandle(params: {
  response: RangeCapableResponse;
  expectedSize: number;
  outHandle: FileHandle;
  signal: AbortSignal;
  tracker: MonotonicProgressTracker;
}): Promise<string> {
  const { response, expectedSize, outHandle, signal, tracker } = params;
  const hash = createHash("sha512");
  let written = 0;
  for await (const rawChunk of response.body!) {
    throwIfRangeAborted(signal);
    const chunk = Buffer.from(rawChunk);
    if (chunk.byteLength === 0) continue;
    if (written + chunk.byteLength > expectedSize) {
      throw new Error(
        `Update artifact size mismatch: expected ${expectedSize}, received more bytes`,
      );
    }
    hash.update(chunk);
    await writeBufferFully(outHandle, chunk, chunk.byteLength, written);
    written += chunk.byteLength;
    tracker.add(chunk.byteLength);
  }
  if (written !== expectedSize) {
    throw new Error(`Update artifact size mismatch: expected ${expectedSize}, received ${written}`);
  }
  return hash.digest("base64");
}

/**
 * 执行整包下载：对 >= minParallelBytes（默认 4 MiB）的安装包启用首块 206 零额外 RTT 探测 + 6 路并发 Range 随机偏移落盘；
 * 若服务端忽略 Range 返回 200 OK，则首块连接无缝流式落盘整包；对 < 4 MiB 的小文件保持单次普通 GET。
 */
export async function downloadFullWithConcurrency(options: {
  url: string;
  fallbackUrls?: readonly string[];
  slowLinkOptions?: RangeMirrorSwitchOptions;
  destinationPath: string;
  expectedSize: number;
  expectedSha512: string;
  fetcher: RangeCapableFetch;
  requestHeaders?: Record<string, string>;
  concurrency?: number;
  chunkBytes?: number;
  minParallelBytes?: number;
  signal?: AbortSignal;
  emitInitialZeroProgress?: boolean;
  onProgress?: (progress: ParallelDownloadProgress) => void;
}): Promise<string> {
  const {
    url,
    fallbackUrls,
    slowLinkOptions,
    destinationPath,
    expectedSize,
    expectedSha512,
    fetcher,
    requestHeaders,
    concurrency = DEFAULT_RANGE_CONCURRENCY,
    chunkBytes = DEFAULT_RANGE_CHUNK_BYTES,
    minParallelBytes = DEFAULT_MIN_PARALLEL_FULL_BYTES,
    signal,
    emitInitialZeroProgress = false,
    onProgress,
  } = options;

  throwIfRangeAborted(signal);
  await mkdir(dirname(destinationPath), { recursive: true });
  const tempPath = `${destinationPath}.partial-${process.pid}-${randomUUID()}`;
  const runAbort = new AbortController();
  const onCallerAbort = () => runAbort.abort();
  signal?.addEventListener("abort", onCallerAbort, { once: true });

  let outHandle: FileHandle | null = null;
  try {
    outHandle = await open(tempPath, "wx");
    const tracker = createMonotonicProgressTracker(expectedSize, onProgress);
    if (emitInitialZeroProgress) {
      tracker.emitZero();
    }

    const useParallelProbe =
      expectedSize >= minParallelBytes && expectedSize > chunkBytes && concurrency > 1;
    const mirror = createRangeMirrorCoordinator({
      primaryUrl: url,
      fallbackUrls,
      remoteTotalSize: expectedSize,
      fetcher,
      requestHeaders,
      options: slowLinkOptions,
    });
    let inlineSha512: string | null = null;

    if (!useParallelProbe) {
      const response = await fetchWithMirrorFailover({
        mirror,
        fetcher,
        signal: runAbort.signal,
        headers: requestHeaders,
      });
      inlineSha512 = await streamFull200BodyToHandle({
        response,
        expectedSize,
        outHandle,
        signal: runAbort.signal,
        tracker,
      });
    } else {
      const chunks = buildFullDownloadChunks(expectedSize, chunkBytes);
      const firstChunk = chunks[0]!;
      const firstEndInclusive = firstChunk.endExclusive - 1;
      const probeResponse = await fetchWithMirrorFailover({
        mirror,
        fetcher,
        signal: runAbort.signal,
        headers: { ...requestHeaders, Range: `bytes=0-${firstEndInclusive}` },
      });

      const expectedFirstRange = `bytes 0-${firstEndInclusive}/${expectedSize}`;
      const actualFirstRange = probeResponse.headers?.get("content-range") ?? null;

      if (probeResponse.status === 200) {
        inlineSha512 = await streamFull200BodyToHandle({
          response: probeResponse,
          expectedSize,
          outHandle,
          signal: runAbort.signal,
          tracker,
        });
      } else if (probeResponse.status === 206 && actualFirstRange === expectedFirstRange) {
        await outHandle.truncate(expectedSize);
        const activeOut = outHandle;
        const remainingChunks = chunks.slice(1);
        const onChunkWritten = (len: number) => {
          mirror.recordBytes(len);
          void mirror.maybeSwitchOnSlowLink(runAbort.signal);
        };
        await Promise.all([
          streamRangeResponseToOffset({
            response: probeResponse,
            expectedLength: firstChunk.endExclusive - firstChunk.start,
            destOffset: 0,
            outHandle: activeOut,
            signal: runAbort.signal,
            onChunkBytes: (len) => {
              tracker.add(len);
              onChunkWritten(len);
            },
          }),
          runRangeWorkerPool(remainingChunks, Math.max(1, concurrency - 1), async (chunk) => {
            await fetchAndWriteSingleRangeWithRetry({
              url: mirror.currentUrl(),
              resolveUrl: () => mirror.currentUrl(),
              onAttemptFailed: (failedUrl) => mirror.switchOnFailure(failedUrl),
              onChunkWritten,
              rangeStart: chunk.start,
              rangeEndExclusive: chunk.endExclusive,
              destOffset: chunk.start,
              remoteTotalSize: expectedSize,
              headers: requestHeaders,
              fetcher,
              outHandle: activeOut,
              signal: runAbort.signal,
              tracker,
            });
          }),
        ]);
      } else {
        await cancelRangeBodyQuietly(probeResponse.body);
        throw new Error(`Invalid initial Range response: HTTP ${probeResponse.status}`);
      }
    }

    throwIfRangeAborted(signal);
    await outHandle.close();
    outHandle = null;

    const actualStat = await stat(tempPath);
    if (actualStat.size !== expectedSize) {
      throw new Error(
        `Update artifact size mismatch: expected ${expectedSize}, received ${actualStat.size}`,
      );
    }
    const actualSha512 = inlineSha512 ?? (await computeFileSha512Base64(tempPath));
    if (actualSha512 !== expectedSha512) {
      throw new Error("Update artifact SHA-512 checksum mismatch");
    }
    throwIfRangeAborted(signal);
    await rm(destinationPath, { force: true });
    await rename(tempPath, destinationPath);
    return destinationPath;
  } catch (err) {
    runAbort.abort();
    await closeQuietly(outHandle);
    await removeQuietly(tempPath);
    if (signal?.aborted) {
      throw new Error("cancelled");
    }
    throw err;
  } finally {
    signal?.removeEventListener("abort", onCallerAbort);
  }
}
