import type { FileTextSlice } from "@lcode/shared";

function getUtf8SequenceLength(leadByte: number): number | null {
  if ((leadByte & 0x80) === 0x00) return 1;
  if ((leadByte & 0xe0) === 0xc0) return 2;
  if ((leadByte & 0xf0) === 0xe0) return 3;
  if ((leadByte & 0xf8) === 0xf0) return 4;
  return null;
}

/**
 * 文本按字节上限截断时，末尾可能落在多字节 UTF-8 字符中间。
 * 回退掉末尾不完整的 UTF-8 序列，避免解码末尾出现 U+FFFD 乱码。
 */
export function trimIncompleteTrailingUtf8(buffer: Buffer): Buffer {
  const length = buffer.length;
  if (length === 0) {
    return buffer;
  }

  let index = length - 1;
  let continuationCount = 0;
  while (index >= 0 && continuationCount < 3 && (buffer[index]! & 0xc0) === 0x80) {
    index -= 1;
    continuationCount += 1;
  }

  if (index < 0) {
    return buffer;
  }

  const expectedLength = getUtf8SequenceLength(buffer[index]!);
  if (expectedLength === null) {
    return buffer;
  }

  return length - index < expectedLength ? buffer.subarray(0, index) : buffer;
}

export function isProbablyBinary(buffer: Buffer): boolean {
  if (buffer.length === 0) {
    return false;
  }
  let suspiciousBytes = 0;
  for (const value of buffer) {
    if (value === 0) {
      return true;
    }
    const isCommonWhitespace = value === 9 || value === 10 || value === 12 || value === 13;
    const isControlChar =
      (value >= 1 && value <= 8) || (value >= 14 && value <= 31) || value === 127;
    if (!isCommonWhitespace && isControlChar) {
      suspiciousBytes += 1;
    }
  }
  return suspiciousBytes / buffer.length > 0.3;
}

export function decodeTextFileSlice(params: {
  path: string;
  chunk: Buffer;
  offset: number;
  totalBytes: number;
}): FileTextSlice {
  const isBinary = isProbablyBinary(params.chunk);
  const isTruncated = params.offset + params.chunk.length < params.totalBytes;
  const safeChunk =
    !isBinary && isTruncated ? trimIncompleteTrailingUtf8(params.chunk) : params.chunk;
  return {
    path: params.path,
    content: isBinary ? "" : safeChunk.toString("utf-8"),
    offset: params.offset,
    bytesRead: safeChunk.length,
    totalBytes: params.totalBytes,
    truncated: params.offset + safeChunk.length < params.totalBytes,
    isBinary,
  };
}
