/* electron-updater 差量更新所需的 gzip / AppImage 嵌入 blockmap 解析与 CancellationToken 桥接工具。 */
import { CancellationError } from "builder-util-runtime";
import { open, readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { gunzip, gzip, inflateRaw } from "node:zlib";
import type { computeOperations } from "electron-updater/out/differentialDownloader/downloadPlanBuilder.js";
import type { RangeCapableFetch } from "./parallelRangeDownloader.js";

export type BlockMap = Parameters<typeof computeOperations>[0];

const decompressGzip = promisify(gunzip);
export const compressGzipBuffer = promisify(gzip);
const decompressRawDeflate = promisify(inflateRaw);
const MAX_BLOCKMAP_COMPRESSED_BYTES = 4 * 1024 * 1024;
const MAX_BLOCKMAP_JSON_BYTES = 16 * 1024 * 1024;

export interface CancellationTokenLike {
  readonly cancelled?: boolean;
  createPromise<R>(
    callback: (
      resolve: (value: R) => void,
      reject: (error: Error) => void,
      onCancel: (callback: () => void) => void,
    ) => void,
  ): Promise<R>;
}

export function normalizeOptionalHeaders(
  headers: Record<string, string> | null | undefined,
): Record<string, string> | undefined {
  if (!headers) return undefined;
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (typeof value === "string") result[key] = value;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

export function runWithUpdaterCancellationToken<T>(
  token: CancellationTokenLike,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  return token.createPromise<T>((resolve, reject, onCancel) => {
    const abortController = new AbortController();
    if (token.cancelled) {
      abortController.abort();
      reject(new CancellationError());
      return;
    }
    onCancel(() => abortController.abort());
    void run(abortController.signal).then(resolve, (err: unknown) => {
      if (abortController.signal.aborted || token.cancelled) {
        reject(new CancellationError());
        return;
      }
      reject(err instanceof Error ? err : new Error(String(err)));
    });
  });
}

export async function fetchGzipBlockMap(
  url: URL,
  fetcher: RangeCapableFetch,
  headers: Record<string, string> | undefined,
  signal: AbortSignal,
): Promise<BlockMap> {
  const response = await fetcher(url.href, {
    signal,
    ...(headers ? { headers } : {}),
  });
  if (!response.ok || !response.body) {
    throw new Error(`Cannot download "${url.href}", status ${response.status}`);
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const raw of response.body) {
    if (signal.aborted) throw new Error("cancelled");
    const chunk = Buffer.from(raw);
    total += chunk.byteLength;
    if (total > MAX_BLOCKMAP_COMPRESSED_BYTES) {
      throw new Error(`Blockmap "${url.href}" exceeds ${MAX_BLOCKMAP_COMPRESSED_BYTES} bytes`);
    }
    chunks.push(chunk);
  }
  if (total === 0) {
    throw new Error(`Blockmap "${url.href}" is empty`);
  }
  const decompressed = await decompressGzip(Buffer.concat(chunks), {
    maxOutputLength: MAX_BLOCKMAP_JSON_BYTES,
  });
  return JSON.parse(decompressed.toString("utf8")) as BlockMap;
}

export async function readCachedGzipBlockMap(cacheDir: string): Promise<BlockMap | null> {
  try {
    const compressed = await readFile(join(cacheDir, "current.blockmap"));
    if (compressed.byteLength === 0 || compressed.byteLength > MAX_BLOCKMAP_COMPRESSED_BYTES) {
      return null;
    }
    const raw = await decompressGzip(compressed, { maxOutputLength: MAX_BLOCKMAP_JSON_BYTES });
    return JSON.parse(raw.toString("utf8")) as BlockMap;
  } catch (_missingOrCorruptIgnored) {
    // 本地缓存不存在或损坏时回退远端旧版本 blockmap 下载。
    void _missingOrCorruptIgnored;
    return null;
  }
}

export async function readEmbeddedAppImageBlockMap(filePath: string): Promise<BlockMap> {
  const handle = await open(filePath, "r");
  try {
    const info = await handle.stat();
    if (info.size <= 8) {
      throw new Error("AppImage baseline too small for embedded blockmap");
    }
    const sizeBuf = Buffer.allocUnsafe(4);
    await handle.read(sizeBuf, 0, 4, info.size - 4);
    const mapLength = sizeBuf.readUInt32BE(0);
    if (mapLength <= 0 || mapLength > MAX_BLOCKMAP_COMPRESSED_BYTES || mapLength + 4 >= info.size) {
      throw new Error(`Invalid AppImage embedded blockmap size: ${mapLength}`);
    }
    const dataBuf = Buffer.allocUnsafe(mapLength);
    await handle.read(dataBuf, 0, mapLength, info.size - 4 - mapLength);
    const raw = await decompressRawDeflate(dataBuf, { maxOutputLength: MAX_BLOCKMAP_JSON_BYTES });
    return JSON.parse(raw.toString("utf8")) as BlockMap;
  } finally {
    await handle.close();
  }
}

export async function parseRawDeflateBlockMap(deflatedBytes: Uint8Array): Promise<BlockMap> {
  const raw = await decompressRawDeflate(deflatedBytes, {
    maxOutputLength: MAX_BLOCKMAP_JSON_BYTES,
  });
  return JSON.parse(raw.toString("utf8")) as BlockMap;
}

export async function fetchRemoteByteSlice(params: {
  url: string;
  start: number;
  endInclusive: number;
  totalSize: number;
  fetcher: RangeCapableFetch;
  headers: Record<string, string> | undefined;
  signal: AbortSignal;
}): Promise<Buffer> {
  const expectedLen = params.endInclusive - params.start + 1;
  const response = await params.fetcher(params.url, {
    signal: params.signal,
    headers: { ...params.headers, Range: `bytes=${params.start}-${params.endInclusive}` },
  });
  const expectedRange = `bytes ${params.start}-${params.endInclusive}/${params.totalSize}`;
  if (
    response.status !== 206 ||
    response.headers?.get("content-range") !== expectedRange ||
    !response.body
  ) {
    throw new Error(`Embedded blockmap Range failed (HTTP ${response.status})`);
  }
  const chunks: Buffer[] = [];
  let received = 0;
  for await (const raw of response.body) {
    if (params.signal.aborted) throw new Error("cancelled");
    const buf = Buffer.from(raw);
    received += buf.byteLength;
    if (received > expectedLen) throw new Error("Embedded blockmap Range overflow");
    chunks.push(buf);
  }
  if (received !== expectedLen) throw new Error("Embedded blockmap Range truncated");
  return Buffer.concat(chunks);
}
