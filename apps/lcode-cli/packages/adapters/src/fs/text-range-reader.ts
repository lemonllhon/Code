import { createReadStream } from "node:fs";
import { recordRuntimeMemoryCost } from "@lcode/shared/node";
import { open, readFile } from "node:fs/promises";
import type { Stats } from "node:fs";
import {
  createFileSystemError,
  type FileSystemTextEncoding,
  type FileSystemReadTextRangeRequest,
  type FileSystemReadTextRangeResult,
} from "@lcode/contracts";
import {
  createStreamingTextDecoder,
  decodeTextBuffer,
  detectLineEndings,
  detectTextEncoding,
  normalizeLineEndings,
  shouldNormalizeLineEndings,
} from "./text-metadata.js";

const FAST_PATH_MAX_BYTES = 512 * 1024;
const AUTO_ENCODING_MAX_BYTES = 10 * 1024 * 1024;
const MAX_SELECTED_LINE_CHARS = 256 * 1024;
const MAX_SELECTED_RANGE_CHARS = 2 * 1024 * 1024;
const ENCODING_SAMPLE_BYTES = 4096;

export async function readTextFileRangeFromNode(
  request: FileSystemReadTextRangeRequest,
  info: Stats,
  signal?: AbortSignal,
): Promise<FileSystemReadTextRangeResult> {
  throwIfAborted(signal);
  assertWithinMaxBytes(request.path, info.size, request.maxBytes);

  // 未声明编码的旧范围沿用完整检测，避免 ASCII 文件头把后面的 GBK 误当成 UTF-8。
  if (
    info.size <= FAST_PATH_MAX_BYTES ||
    (request.encoding === undefined && info.size <= AUTO_ENCODING_MAX_BYTES)
  ) {
    return readRangeFast(request, info, signal);
  }

  return readRangeStreaming(request, info, signal);
}

function assertWithinMaxBytes(path: string, sizeBytes: number, maxBytes: number | undefined): void {
  if (maxBytes === undefined || sizeBytes <= maxBytes) return;
  throw createFileSystemError({
    code: "too_large",
    path,
    message: `File content (${formatFileSize(sizeBytes)}) exceeds maximum allowed size (${formatFileSize(maxBytes)}). Use offset and limit parameters to read specific portions of the file, or search for specific content instead of reading the whole file.`,
  });
}

async function readRangeFast(
  request: FileSystemReadTextRangeRequest,
  info: Stats,
  signal?: AbortSignal,
): Promise<FileSystemReadTextRangeResult> {
  throwIfAborted(signal);
  const buffer = await readFile(request.path);
  throwIfAborted(signal);
  const decoded = decodeTextBuffer({
    buffer,
    encoding: request.encoding,
    path: request.path,
  });
  const encoding = decoded.encoding;
  const rawContent = decoded.content;
  const isText = shouldNormalizeLineEndings(encoding);
  const normalized = isText ? normalizeLineEndings(rawContent) : rawContent;
  const offsetLine = normalizeOffsetLine(request.offsetLine);
  const limitLines = normalizeLimitLines(request.limitLines);
  const selectedLines: string[] = [];
  let totalLines = 0,
    characters = 0;
  // 完整检测需要有界原文，但不能再为数百万空行额外构造全文件数组。
  for (let start = 0; normalized.length > 0 && start <= normalized.length; ) {
    const newline = normalized.indexOf("\n", start);
    const end = newline < 0 ? normalized.length : newline;
    if (shouldSelectLine(totalLines, offsetLine, limitLines, selectedLines.length)) {
      characters += end - start + 1;
      if (end - start > MAX_SELECTED_LINE_CHARS || characters > MAX_SELECTED_RANGE_CHARS)
        throwRangeTooLarge(request.path);
      selectedLines.push(normalized.slice(start, end));
    }
    totalLines++;
    if (newline < 0) break;
    start = newline + 1;
  }
  recordRuntimeMemoryCost(
    "read",
    selectedLines.reduce((sum, line) => sum + line.length, 0),
  );

  return {
    path: request.path,
    content: selectedLines.join("\n"),
    encoding,
    lineEndings: isText ? detectLineEndings(rawContent) : undefined,
    bytesRead: buffer.byteLength,
    sizeBytes: info.size,
    truncated: false,
    startLine: offsetLine + 1,
    lineCount: selectedLines.length,
    totalLines,
    revision: {
      id: revisionId(info.mtimeMs, info.size),
      mtimeMs: info.mtimeMs,
      sizeBytes: info.size,
    },
  };
}

async function readRangeStreaming(
  request: FileSystemReadTextRangeRequest,
  info: Stats,
  signal?: AbortSignal,
): Promise<FileSystemReadTextRangeResult> {
  const encoding = request.encoding ?? (await detectEncodingFromHead(request.path, signal));
  const decoder = createStreamingTextDecoder(encoding);
  const selectedLines: string[] = [];
  const offsetLine = normalizeOffsetLine(request.offsetLine);
  const limitLines = normalizeLimitLines(request.limitLines);
  let selectedLine = "",
    selectedCharacters = 0,
    lastCharacter = "";
  let lineIndex = 0;
  let bytesRead = 0;
  let crlfCount = 0;
  let lfCount = 0;
  let sawAnyBytes = false;
  const consumeText = (text: string) => {
    let start = 0;
    while (start < text.length) {
      const newline = text.indexOf("\n", start);
      const end = newline < 0 ? text.length : newline;
      const fragment = text.slice(start, end);
      const selected = shouldSelectLine(lineIndex, offsetLine, limitLines, selectedLines.length);
      if (selected) {
        // 原因：原 carry 拼接了未选中的整行；显式 limit 不能防止单行无限占用主堆。
        if (
          selectedLine.length + fragment.length > MAX_SELECTED_LINE_CHARS + 1 ||
          selectedCharacters + fragment.length > MAX_SELECTED_RANGE_CHARS
        )
          throwRangeTooLarge(request.path);
        selectedLine += fragment;
        selectedCharacters += fragment.length;
      }
      if (fragment.length) lastCharacter = fragment.at(-1)!;
      if (newline < 0) break;
      if (lastCharacter === "\r") crlfCount++;
      else lfCount++;
      if (selected) {
        const line = normalizeCompletedLine(selectedLine);
        if (
          line.length > MAX_SELECTED_LINE_CHARS ||
          ++selectedCharacters > MAX_SELECTED_RANGE_CHARS
        )
          throwRangeTooLarge(request.path);
        selectedLines.push(line);
      }
      selectedLine = "";
      lastCharacter = "";
      lineIndex++;
      start = newline + 1;
    }
  };

  const stream = createReadStream(request.path);
  const abort = (): void => {
    stream.destroy(createAbortError(request.path));
  };
  signal?.addEventListener("abort", abort, { once: true });

  try {
    for await (const chunk of stream) {
      throwIfAborted(signal);
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      sawAnyBytes = sawAnyBytes || buffer.byteLength > 0;
      bytesRead += buffer.byteLength;
      consumeText(decoder.write(buffer));
    }

    consumeText(decoder.end());
    if (sawAnyBytes) {
      const normalized = normalizeCompletedLine(selectedLine);
      if (shouldSelectLine(lineIndex, offsetLine, limitLines, selectedLines.length)) {
        if (normalized.length > MAX_SELECTED_LINE_CHARS) throwRangeTooLarge(request.path);
        selectedLines.push(normalized);
      }
      lineIndex += 1;
    }
  } finally {
    signal?.removeEventListener("abort", abort);
    stream.destroy();
  }
  recordRuntimeMemoryCost("read", selectedCharacters);

  return {
    path: request.path,
    content: selectedLines.join("\n"),
    encoding,
    lineEndings: crlfCount > lfCount ? "CRLF" : "LF",
    bytesRead,
    sizeBytes: info.size,
    truncated: false,
    startLine: offsetLine + 1,
    lineCount: selectedLines.length,
    totalLines: lineIndex,
    revision: {
      id: revisionId(info.mtimeMs, info.size),
      mtimeMs: info.mtimeMs,
      sizeBytes: info.size,
    },
  };
}

function throwRangeTooLarge(path: string): never {
  throw createFileSystemError({
    code: "too_large",
    path,
    message:
      "Read range exceeds the memory safety budget (256 Ki characters per line, 2 Mi characters per range). Extract a bounded character/byte slice for long lines, or narrow the selected range.",
  });
}

async function detectEncodingFromHead(
  path: string,
  signal?: AbortSignal,
): Promise<FileSystemTextEncoding> {
  throwIfAborted(signal);
  const handle = await open(path, "r");
  try {
    const sample = Buffer.alloc(ENCODING_SAMPLE_BYTES);
    const { bytesRead } = await handle.read(sample, 0, sample.byteLength, 0);
    return detectTextEncoding(sample.subarray(0, bytesRead));
  } finally {
    await handle.close();
  }
}

function normalizeOffsetLine(offsetLine: number | undefined): number {
  return Math.max(0, Math.trunc(offsetLine ?? 0));
}

function normalizeLimitLines(limitLines: number | undefined): number | undefined {
  if (limitLines === undefined) return undefined;
  return Math.max(0, Math.trunc(limitLines));
}

function shouldSelectLine(
  lineIndex: number,
  offsetLine: number,
  limitLines: number | undefined,
  selectedCount: number,
): boolean {
  if (lineIndex < offsetLine) return false;
  return limitLines === undefined || selectedCount < limitLines;
}

function normalizeCompletedLine(line: string): string {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}

function revisionId(mtimeMs: number, sizeBytes: number): string {
  return `mtime:${Math.trunc(mtimeMs)}:size:${sizeBytes}`;
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${formatUnit(bytes / 1024)}KB`;
  return `${formatUnit(bytes / (1024 * 1024))}MB`;
}

function formatUnit(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1).replace(/\.0$/, "");
}

function throwIfAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  throw createAbortError("file range read");
}

function createAbortError(path: string): Error {
  const error = new Error(`File system operation was cancelled: ${path}`);
  error.name = "AbortError";
  return error;
}
