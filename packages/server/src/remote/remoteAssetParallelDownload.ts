import { createWriteStream } from "node:fs";
import { mkdir, open, type FileHandle } from "node:fs/promises";
import { dirname } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

export const PARALLEL_RANGE_CHUNK_BYTES = 4 * 1024 * 1024;
export const DEFAULT_PARALLEL_RANGE_CONCURRENCY = 6;
const MAX_CHUNK_ATTEMPTS = 3;

interface ByteRangeChunk {
  index: number;
  start: number;
  end: number;
}

export interface DownloadRemoteAssetArchiveParams {
  candidates: readonly string[];
  fileLabel: string;
  targetPath: string;
  fetchImpl: typeof globalThis.fetch;
  allowParallelRange: boolean;
  concurrency?: number;
  chunkBytes?: number;
  onResolvedUrl?: (url: string) => void;
  reportProgress: (totalBytes: number | null) => (transferredBytes: number, force: boolean) => void;
}

/**
 * 下载远端组件归档：
 * - 非 bundled 网络源以首块 `Range: bytes=0-(chunkBytes-1)` 发起单次探测：
 *   1. 若源返回 `200 OK`，直接流式落盘，零额外请求开销；
 *   2. 若源返回 `206 Partial Content` 且总大小 `<= chunkBytes`，首块已包含完整归档，单次请求直接落盘；
 *   3. 若源返回 `206 Partial Content` 且总大小 `> chunkBytes`，复用重定向后的签名直链并发拉取剩余分片（默认 6 路）。
 */
export async function downloadRemoteAssetArchive(
  params: DownloadRemoteAssetArchiveParams,
): Promise<string> {
  const chunkBytes = Math.max(64 * 1024, params.chunkBytes ?? PARALLEL_RANGE_CHUNK_BYTES);
  const concurrency = Math.max(1, params.concurrency ?? DEFAULT_PARALLEL_RANGE_CONCURRENCY);
  const errors: string[] = [];

  for (const candidate of params.candidates) {
    let probeResponse: Response;
    try {
      probeResponse = params.allowParallelRange
        ? await params.fetchImpl(candidate, {
            headers: { Range: `bytes=0-${chunkBytes - 1}` },
          })
        : await params.fetchImpl(candidate);
    } catch (error) {
      errors.push(`${candidate} -> ${String(error)}`);
      continue;
    }

    if (!probeResponse.ok) {
      errors.push(`${candidate} -> HTTP ${probeResponse.status}`);
      continue;
    }

    params.onResolvedUrl?.(candidate);
    const parsedRange =
      params.allowParallelRange && probeResponse.status === 206
        ? parseContentRangeHeader(probeResponse.headers.get("content-range"))
        : null;

    if (!parsedRange || parsedRange.start !== 0) {
      if (probeResponse.status === 206) {
        // Content-Range 异常缺失或偏移非 0 时安全退回无 Range 完整单流下载。
        await cancelBodyQuietly(probeResponse);
        const fallbackResponse = await params.fetchImpl(candidate);
        if (!fallbackResponse.ok) {
          throw new Error(
            `[remote-assets] fallback full GET failed for ${params.fileLabel}: HTTP ${fallbackResponse.status}`,
          );
        }
        await writeFullResponseToFile(fallbackResponse, params.targetPath, params.reportProgress);
        return candidate;
      }
      await writeFullResponseToFile(probeResponse, params.targetPath, params.reportProgress);
      return candidate;
    }

    const totalBytes = parsedRange.totalBytes;
    const firstChunkEnd = Math.min(parsedRange.end, totalBytes - 1);
    const progress = params.reportProgress(totalBytes);
    await mkdir(dirname(params.targetPath), { recursive: true });
    const fileHandle = await open(params.targetPath, "w");
    let transferredBytes = 0;
    const onBytes = (delta: number) => {
      transferredBytes += delta;
      progress(transferredBytes, false);
    };

    try {
      await fileHandle.truncate(totalBytes);
      const remainingChunks = buildRemainingChunks(firstChunkEnd + 1, totalBytes, chunkBytes);
      const directDownloadUrl = probeResponse.url?.trim() || candidate;
      const abortController = new AbortController();

      const firstChunkTask = streamResponseSliceToFileHandle({
        response: probeResponse,
        fileHandle,
        offset: 0,
        expectedBytes: firstChunkEnd + 1,
        signal: abortController.signal,
        onBytes,
      });

      if (remainingChunks.length === 0) {
        await firstChunkTask;
        progress(transferredBytes, true);
        return candidate;
      }

      let cursor = 0;
      const workerCount = Math.min(Math.max(1, concurrency - 1), remainingChunks.length);
      const workers = Array.from({ length: workerCount }, async () => {
        while (!abortController.signal.aborted) {
          const chunk = remainingChunks[cursor];
          cursor += 1;
          if (!chunk) {
            return;
          }
          await downloadRangeChunkWithRetry({
            directUrl: directDownloadUrl,
            fallbackUrl: candidate,
            chunk,
            fetchImpl: params.fetchImpl,
            fileHandle,
            signal: abortController.signal,
            onBytes,
          });
        }
      });

      try {
        await Promise.all([firstChunkTask, ...workers]);
      } catch (error) {
        abortController.abort(error);
        throw error;
      }

      progress(transferredBytes, true);
      return candidate;
    } finally {
      await fileHandle.close();
    }
  }

  throw new Error(`[remote-assets] failed to fetch ${params.fileLabel}: ${errors.join("; ")}`);
}

function buildRemainingChunks(
  startOffset: number,
  totalBytes: number,
  chunkBytes: number,
): ByteRangeChunk[] {
  const chunks: ByteRangeChunk[] = [];
  let index = 1;
  for (let start = startOffset; start < totalBytes; start += chunkBytes) {
    chunks.push({
      index,
      start,
      end: Math.min(start + chunkBytes - 1, totalBytes - 1),
    });
    index += 1;
  }
  return chunks;
}

async function downloadRangeChunkWithRetry(params: {
  directUrl: string;
  fallbackUrl: string;
  chunk: ByteRangeChunk;
  fetchImpl: typeof globalThis.fetch;
  fileHandle: FileHandle;
  signal: AbortSignal;
  onBytes: (delta: number) => void;
}): Promise<void> {
  const expectedBytes = params.chunk.end - params.chunk.start + 1;
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= MAX_CHUNK_ATTEMPTS; attempt += 1) {
    params.signal.throwIfAborted();
    let chunkWritten = 0;
    const url = attempt === 1 ? params.directUrl : params.fallbackUrl || params.directUrl;
    try {
      const response = await params.fetchImpl(url, {
        headers: { Range: `bytes=${params.chunk.start}-${params.chunk.end}` },
        signal: params.signal,
      });
      if (response.status !== 206) {
        await cancelBodyQuietly(response);
        throw new Error(
          `Range chunk #${params.chunk.index} expected HTTP 206, received ${response.status}`,
        );
      }
      await streamResponseSliceToFileHandle({
        response,
        fileHandle: params.fileHandle,
        offset: params.chunk.start,
        expectedBytes,
        signal: params.signal,
        onBytes: (delta) => {
          chunkWritten += delta;
          params.onBytes(delta);
        },
      });
      return;
    } catch (error) {
      if (chunkWritten > 0) {
        params.onBytes(-chunkWritten);
      }
      if (params.signal.aborted) {
        throw error;
      }
      lastError = error;
      if (attempt < MAX_CHUNK_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, 150 * attempt));
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function streamResponseSliceToFileHandle(params: {
  response: Response;
  fileHandle: FileHandle;
  offset: number;
  expectedBytes: number;
  signal: AbortSignal;
  onBytes: (delta: number) => void;
}): Promise<void> {
  if (!params.response.body) {
    throw new Error("Range response body is empty");
  }
  const reader = params.response.body.getReader();
  let written = 0;
  try {
    while (true) {
      params.signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (!value || value.byteLength === 0) {
        continue;
      }
      if (written + value.byteLength > params.expectedBytes) {
        throw new Error(
          `Range slice overflow: expected ${params.expectedBytes} bytes, exceeded by ${written + value.byteLength - params.expectedBytes}`,
        );
      }
      let sliceOffset = 0;
      while (sliceOffset < value.byteLength) {
        const result = await params.fileHandle.write(
          value,
          sliceOffset,
          value.byteLength - sliceOffset,
          params.offset + written + sliceOffset,
        );
        if (result.bytesWritten <= 0) {
          throw new Error("Zero bytes written to component archive");
        }
        sliceOffset += result.bytesWritten;
      }
      written += value.byteLength;
      params.onBytes(value.byteLength);
    }
    if (written !== params.expectedBytes) {
      throw new Error(
        `Truncated Range slice: expected ${params.expectedBytes} bytes, received ${written}`,
      );
    }
  } finally {
    reader.releaseLock();
  }
}

async function writeFullResponseToFile(
  response: Response,
  targetPath: string,
  createReporter: (totalBytes: number | null) => (transferredBytes: number, force: boolean) => void,
): Promise<void> {
  if (!response.body) {
    throw new Error("response body is empty");
  }
  await mkdir(dirname(targetPath), { recursive: true });
  const output = createWriteStream(targetPath, { flags: "w" });
  const reportProgress = createReporter(parseContentLength(response.headers.get("content-length")));
  let transferredBytes = 0;
  const byteMeter = new Transform({
    transform(chunk, _encoding, callback) {
      transferredBytes += chunk.byteLength;
      reportProgress(transferredBytes, false);
      callback(null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(response.body as globalThis.ReadableStream), byteMeter, output);
  reportProgress(transferredBytes, true);
}

function parseContentRangeHeader(
  header: string | null,
): { start: number; end: number; totalBytes: number } | null {
  if (!header) {
    return null;
  }
  const match = /^bytes\s+(\d+)-(\d+)\/(\d+)$/iu.exec(header.trim());
  if (!match) {
    return null;
  }
  const start = Number.parseInt(match[1]!, 10);
  const end = Number.parseInt(match[2]!, 10);
  const totalBytes = Number.parseInt(match[3]!, 10);
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    !Number.isSafeInteger(totalBytes) ||
    start < 0 ||
    end < start ||
    totalBytes <= end
  ) {
    return null;
  }
  return { start, end, totalBytes };
}

function parseContentLength(header: string | null): number | null {
  if (!header) {
    return null;
  }
  const parsed = Number.parseInt(header, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

async function cancelBodyQuietly(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch (_err) {
    // 取消丢弃的探测响应流失败不影响后续回退下载。
    void _err;
  }
}
