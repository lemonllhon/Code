import { open } from "node:fs/promises";

export const TASK_OUTPUT_INCREMENTAL_CHUNK_BYTES = 32_000;
export const TASK_OUTPUT_AUTO_CURSOR_MAX_LAG_BYTES = 512_000;

export interface IncrementalTaskFileReadInput {
  maxAutoLagBytes?: number;
  maxChunkBytes?: number;
  outputFile: string | undefined;
  requestedCursor?: number;
  savedOffset?: number;
  signal: AbortSignal;
}

export interface IncrementalTaskFileReadResult {
  available: boolean;
  content: string;
  cursorStart: number;
  hasMore: boolean;
  lossyGapBytes: number;
  nextCursor: number;
  totalBytes: number;
}

function throwIfSignalAborted(signal: AbortSignal): void {
  if (!signal.aborted) return;
  throw new DOMException("Task output wait aborted", "AbortError");
}

/**
 * 窗口未到文件末尾时，若末尾落在未闭合的 UTF-8 多字节序列中间（如 3 字节中文或 4 字节 Emoji），
 * 回退到该字符起始字节之前，让下一次增量游标从完整起始字节继续解码，避免产生 U+FFFD。
 */
export function findCompleteUtf8Boundary(slice: Buffer, atEof: boolean): number {
  if (atEof || slice.length === 0) return slice.length;

  const minScan = Math.max(0, slice.length - 4);
  for (let idx = slice.length - 1; idx >= minScan; idx--) {
    const byte = slice[idx]!;
    // 10xxxxxx 为 UTF-8 续字节，继续向前寻找起始字节。
    if ((byte & 0b1100_0000) === 0b1000_0000) continue;

    let expectedWidth = 1;
    if ((byte & 0b1000_0000) === 0) {
      expectedWidth = 1;
    } else if ((byte & 0b1110_0000) === 0b1100_0000) {
      expectedWidth = 2;
    } else if ((byte & 0b1111_0000) === 0b1110_0000) {
      expectedWidth = 3;
    } else if ((byte & 0b1111_1000) === 0b1111_0000) {
      expectedWidth = 4;
    }

    const availableBytes = slice.length - idx;
    return availableBytes < expectedWidth ? idx : slice.length;
  }

  return slice.length;
}

/**
 * 当自动游标因超大滞后窗口向前跳跃时，跳过落点处至多 3 个孤立的 UTF-8 续字节，
 * 对齐到首个合法字符起始字节。
 */
function skipLeadingUtf8ContinuationBytes(slice: Buffer): number {
  const limit = Math.min(3, slice.length);
  let offset = 0;
  while (offset < limit && (slice[offset]! & 0b1100_0000) === 0b1000_0000) {
    offset += 1;
  }
  return offset;
}

export async function readIncrementalTaskOutputFile(
  input: IncrementalTaskFileReadInput,
): Promise<IncrementalTaskFileReadResult> {
  const maxChunkBytes = input.maxChunkBytes ?? TASK_OUTPUT_INCREMENTAL_CHUNK_BYTES;
  const maxAutoLagBytes = input.maxAutoLagBytes ?? TASK_OUTPUT_AUTO_CURSOR_MAX_LAG_BYTES;

  if (!input.outputFile) {
    return {
      available: false,
      content: "",
      cursorStart: 0,
      hasMore: false,
      lossyGapBytes: 0,
      nextCursor: 0,
      totalBytes: 0,
    };
  }

  try {
    throwIfSignalAborted(input.signal);
    const handle = await open(input.outputFile, "r");
    try {
      const stat = await handle.stat();
      const totalBytes = stat.size;
      let rawStart = 0;
      let lossyGapBytes = 0;

      if (input.requestedCursor !== undefined) {
        rawStart = Math.min(Math.max(0, input.requestedCursor), totalBytes);
      } else {
        // 文件若被覆盖重建变小，从头复位，避免游标悬空在 EOF 之外。
        const baseOffset =
          input.savedOffset !== undefined && input.savedOffset <= totalBytes
            ? input.savedOffset
            : 0;
        if (totalBytes - baseOffset > maxAutoLagBytes) {
          rawStart = Math.max(0, totalBytes - maxChunkBytes);
          lossyGapBytes = Math.max(0, rawStart - baseOffset);
        } else {
          rawStart = baseOffset;
        }
      }

      if (rawStart >= totalBytes) {
        return {
          available: true,
          content: "",
          cursorStart: totalBytes,
          hasMore: false,
          lossyGapBytes: 0,
          nextCursor: totalBytes,
          totalBytes,
        };
      }

      const bytesToRead = Math.min(totalBytes - rawStart, maxChunkBytes);
      const buffer = Buffer.allocUnsafe(bytesToRead);
      let bytesRead = 0;
      while (bytesRead < bytesToRead) {
        const read = await handle.read(
          buffer,
          bytesRead,
          bytesToRead - bytesRead,
          rawStart + bytesRead,
        );
        if (read.bytesRead === 0) break;
        bytesRead += read.bytesRead;
      }
      throwIfSignalAborted(input.signal);

      const rawSlice = buffer.subarray(0, bytesRead);
      const leadSkip = lossyGapBytes > 0 ? skipLeadingUtf8ContinuationBytes(rawSlice) : 0;
      const alignedSlice = rawSlice.subarray(leadSkip);
      const atEof = rawStart + bytesRead >= totalBytes;
      const validEnd = findCompleteUtf8Boundary(alignedSlice, atEof);
      const finalSlice = alignedSlice.subarray(0, validEnd);

      const cursorStart = rawStart + leadSkip;
      const nextCursor = cursorStart + validEnd;
      return {
        available: true,
        content: finalSlice.toString("utf8"),
        cursorStart,
        hasMore: nextCursor < totalBytes,
        lossyGapBytes: lossyGapBytes > 0 ? lossyGapBytes + leadSkip : 0,
        nextCursor,
        totalBytes,
      };
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (input.signal.aborted) throwIfSignalAborted(input.signal);
    if (error instanceof Error && error.name === "AbortError") throw error;
    return {
      available: false,
      content: "",
      cursorStart: 0,
      hasMore: false,
      lossyGapBytes: 0,
      nextCursor: 0,
      totalBytes: 0,
    };
  }
}
