/* 自动更新多路并发 Range 下载的底层句柄写入、206 校验、单分片瞬态退避重试与单调进度追踪工具。 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { isTransientAutoUpdateNetworkError } from "./autoUpdaterRuntimeDefaults.js";
import type { ScheduledCopyTask } from "./parallelRangePlan.js";

const LOCAL_COPY_BUFFER_BYTES = 256 * 1024;
const SEGMENT_RETRY_DELAYS_MS = [200, 500] as const;

export interface RangeCapableResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly statusText: string;
  readonly headers?: { get(name: string): string | null };
  readonly body: AsyncIterable<Uint8Array> | null;
}

export type RangeCapableFetch = (
  url: string,
  options: { signal?: AbortSignal; headers?: Record<string, string> },
) => Promise<RangeCapableResponse>;

export interface ParallelDownloadProgress {
  readonly transferred: number;
  readonly total: number;
  readonly delta: number;
  readonly percent: number;
  readonly bytesPerSecond: number;
}

export class RangeDownloadProtocolError extends Error {}

function isRetriableHttpStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

export function throwIfRangeAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new Error("cancelled");
  }
}

export async function cancelRangeBodyQuietly(
  body: AsyncIterable<Uint8Array> | null | undefined,
): Promise<void> {
  const cancellable = body as { cancel?: () => Promise<void> } | null | undefined;
  if (typeof cancellable?.cancel === "function") {
    try {
      await cancellable.cancel();
    } catch (_cancelIgnored) {
      // 取消异常响应流时忽略底层连接已断开的次生错误，保持主失败原因。
      void _cancelIgnored;
    }
  }
}

export async function computeFileSha512Base64(filePath: string): Promise<string> {
  const hash = createHash("sha512");
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest("base64");
}

export interface MonotonicProgressTracker {
  emitZero(): void;
  add(bytes: number): void;
  rollbackAttempt(bytes: number): void;
}

export function createMonotonicProgressTracker(
  totalBytes: number,
  onProgress?: (progress: ParallelDownloadProgress) => void,
): MonotonicProgressTracker {
  const startedAt = Date.now();
  let rawBytes = 0;
  let highWater = 0;

  const emit = (nextHighWater: number, delta: number) => {
    if (!onProgress || totalBytes <= 0) return;
    const elapsedSec = Math.max(0.05, (Date.now() - startedAt) / 1000);
    const percent = Math.min(100, (nextHighWater / totalBytes) * 100);
    onProgress({
      transferred: nextHighWater,
      total: totalBytes,
      delta,
      percent,
      bytesPerSecond: Math.round(nextHighWater / elapsedSec),
    });
  };

  return {
    emitZero(): void {
      emit(0, 0);
    },
    add(bytes: number): void {
      if (bytes <= 0) return;
      rawBytes += bytes;
      if (rawBytes > highWater) {
        const clamped = Math.min(totalBytes, rawBytes);
        const delta = clamped - highWater;
        highWater = clamped;
        if (delta > 0) emit(highWater, delta);
      }
    },
    rollbackAttempt(bytes: number): void {
      if (bytes > 0) {
        rawBytes = Math.max(0, rawBytes - bytes);
      }
    },
  };
}

export async function writeBufferFully(
  handle: FileHandle,
  buffer: Uint8Array,
  length: number,
  position: number,
): Promise<void> {
  let offset = 0;
  while (offset < length) {
    const { bytesWritten } = await handle.write(buffer, offset, length - offset, position + offset);
    if (bytesWritten <= 0) {
      throw new Error("Short file write during update download");
    }
    offset += bytesWritten;
  }
}

export async function executeLocalCopyTasks(params: {
  oldHandle: FileHandle;
  outHandle: FileHandle;
  tasks: readonly ScheduledCopyTask[];
  signal: AbortSignal;
}): Promise<void> {
  const { oldHandle, outHandle, tasks, signal } = params;
  if (tasks.length === 0) return;
  const scratch = Buffer.allocUnsafe(LOCAL_COPY_BUFFER_BYTES);
  for (const task of tasks) {
    let copied = 0;
    while (copied < task.length) {
      throwIfRangeAborted(signal);
      const toRead = Math.min(scratch.byteLength, task.length - copied);
      const { bytesRead } = await oldHandle.read(scratch, 0, toRead, task.oldStart + copied);
      if (bytesRead <= 0) {
        throw new RangeDownloadProtocolError(
          `Baseline file truncated at offset ${task.oldStart + copied}`,
        );
      }
      await writeBufferFully(outHandle, scratch, bytesRead, task.destOffset + copied);
      copied += bytesRead;
    }
  }
}

export function validate206Headers(
  response: RangeCapableResponse,
  rangeStart: number,
  rangeEndInclusive: number,
  remoteTotalSize: number,
): void {
  const expectedContentRange = `bytes ${rangeStart}-${rangeEndInclusive}/${remoteTotalSize}`;
  const actualContentRange = response.headers?.get("content-range") ?? null;
  if (response.status !== 206 || actualContentRange !== expectedContentRange || !response.body) {
    throw new RangeDownloadProtocolError(`invalid Range response (HTTP ${response.status})`);
  }
}

export async function streamRangeResponseToOffset(params: {
  response: RangeCapableResponse;
  expectedLength: number;
  destOffset: number;
  outHandle: FileHandle;
  signal: AbortSignal;
  onChunkBytes: (bytes: number) => void;
}): Promise<void> {
  const { response, expectedLength, destOffset, outHandle, signal, onChunkBytes } = params;
  let written = 0;
  for await (const rawChunk of response.body!) {
    throwIfRangeAborted(signal);
    const chunk =
      rawChunk instanceof Uint8Array ? rawChunk : new Uint8Array(rawChunk as ArrayBufferLike);
    if (chunk.byteLength === 0) continue;
    if (written + chunk.byteLength > expectedLength) {
      throw new RangeDownloadProtocolError("Range body exceeds declared length");
    }
    await writeBufferFully(outHandle, chunk, chunk.byteLength, destOffset + written);
    written += chunk.byteLength;
    onChunkBytes(chunk.byteLength);
  }
  if (written !== expectedLength) {
    throw new RangeDownloadProtocolError("Range body is incomplete");
  }
}

export async function fetchAndWriteSingleRangeWithRetry(params: {
  url: string;
  resolveUrl?: () => string;
  onAttemptFailed?: (failedUrl: string) => void;
  onChunkWritten?: (bytes: number) => void;
  rangeStart: number;
  rangeEndExclusive: number;
  destOffset: number;
  remoteTotalSize: number;
  headers?: Record<string, string>;
  fetcher: RangeCapableFetch;
  outHandle: FileHandle;
  signal: AbortSignal;
  tracker: MonotonicProgressTracker;
}): Promise<void> {
  const {
    url,
    resolveUrl,
    onAttemptFailed,
    onChunkWritten,
    rangeStart,
    rangeEndExclusive,
    destOffset,
    remoteTotalSize,
    headers,
    fetcher,
    outHandle,
    signal,
    tracker,
  } = params;
  const rangeEndInclusive = rangeEndExclusive - 1;
  const expectedLength = rangeEndExclusive - rangeStart;
  const rangeHeader = `bytes=${rangeStart}-${rangeEndInclusive}`;
  const maxAttempts = SEGMENT_RETRY_DELAYS_MS.length + 1;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    throwIfRangeAborted(signal);
    if (attempt > 0) {
      await delay(SEGMENT_RETRY_DELAYS_MS[attempt - 1]!, undefined, { signal }).catch(() => {
        throwIfRangeAborted(signal);
      });
    }
    const targetUrl = resolveUrl ? resolveUrl() : url;
    let attemptBytes = 0;
    try {
      const response = await fetcher(targetUrl, {
        signal,
        headers: { ...headers, Range: rangeHeader },
      });
      if (isRetriableHttpStatus(response.status) && attempt + 1 < maxAttempts) {
        await cancelRangeBodyQuietly(response.body);
        onAttemptFailed?.(targetUrl);
        continue;
      }
      try {
        validate206Headers(response, rangeStart, rangeEndInclusive, remoteTotalSize);
      } catch (validationErr) {
        await cancelRangeBodyQuietly(response.body);
        throw validationErr;
      }
      await streamRangeResponseToOffset({
        response,
        expectedLength,
        destOffset,
        outHandle,
        signal,
        onChunkBytes: (len) => {
          attemptBytes += len;
          tracker.add(len);
          onChunkWritten?.(len);
        },
      });
      return;
    } catch (err) {
      tracker.rollbackAttempt(attemptBytes);
      if (signal.aborted) {
        throw new Error("cancelled");
      }
      const canRetry =
        attempt + 1 < maxAttempts &&
        !(err instanceof RangeDownloadProtocolError) &&
        isTransientAutoUpdateNetworkError(err);
      if (!canRetry) {
        throw err;
      }
      onAttemptFailed?.(targetUrl);
    }
  }
}

export async function runRangeWorkerPool<T>(
  items: readonly T[],
  concurrency: number,
  workerFn: (item: T) => Promise<void>,
): Promise<void> {
  if (items.length === 0) return;
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  const runners = Array.from({ length: workerCount }, async () => {
    while (nextIndex < items.length) {
      const current = items[nextIndex]!;
      nextIndex += 1;
      await workerFn(current);
    }
  });
  await Promise.all(runners);
}
