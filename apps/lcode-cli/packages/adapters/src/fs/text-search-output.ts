import { stat } from "node:fs/promises";
import { basename, isAbsolute, join, normalize } from "node:path";
import {
  createFileSystemError,
  type FileSystemSearchTextEntry,
  type FileSystemSearchTextRequest,
  type FileSystemSearchTextResult,
  type FileSystemTextSearchOutputMode,
} from "@lcode/contracts";
import { createGlobMatcher, matchesFileType, toPosixRelative } from "./file-search.js";
import { createOnlyMatchingEntries } from "./text-search-content.js";
import { throwIfAborted } from "./file-system-common.js";
import { SEARCH_MAX_LINE_COLUMNS } from "./search-bounds.js";

const DEFAULT_GREP_HEAD_LIMIT = 250;

interface ParsedTextSearch {
  entries: FileSystemSearchTextEntry[];
  files: string[];
  numMatches: number;
}

interface FinishTextSearchParams {
  path: string;
  pattern: string;
  mode: FileSystemTextSearchOutputMode;
  startedAt: number;
  request: FileSystemSearchTextRequest;
  files: string[];
  entries: FileSystemSearchTextEntry[];
  numMatches: number;
}

export function parseRipgrepJsonOutput(
  stdout: string,
  outputRoot: string,
  request: FileSystemSearchTextRequest,
): ParsedTextSearch {
  const entries: FileSystemSearchTextEntry[] = [];
  const files = new Set<string>();
  const shouldKeep = createTextResultFilter(outputRoot, request);
  let numMatches = 0;

  for (const line of splitOutputLines(stdout)) {
    const event = parseRipgrepJsonEvent(line, request.path);
    if (event.type !== "match" && event.type !== "context") continue;

    const rawPath = event.data?.path?.text;
    if (!rawPath) continue;

    const path = resolveRipgrepOutputPath(outputRoot, rawPath);
    if (!shouldKeep(path)) continue;

    const matched = event.type === "match";
    if (matched) {
      files.add(path);
      numMatches += 1;
    }

    if (request.onlyMatching && matched) {
      const submatches = event.data?.submatches ?? [];
      if (submatches.length > 0) {
        const lineNumber =
          typeof event.data?.line_number === "number" ? event.data.line_number : undefined;
        for (const submatch of submatches) {
          entries.push(
            ...createOnlyMatchingEntries({
              path,
              text: submatch.match?.text ?? "",
              lineNumber,
            }),
          );
        }
        continue;
      }
    }

    const firstSubmatchStart = event.data?.submatches?.[0]?.start;
    entries.push({
      path,
      lineNumber: typeof event.data?.line_number === "number" ? event.data.line_number : undefined,
      text: boundRipgrepLineText(
        stripTrailingLineEnding(event.data?.lines?.text ?? ""),
        firstSubmatchStart,
      ),
      matched,
    });
  }

  return { entries, files: [...files], numMatches };
}

export function parseRipgrepCountOutput(
  stdout: string,
  outputRoot: string,
  request: FileSystemSearchTextRequest,
): ParsedTextSearch {
  const entries: FileSystemSearchTextEntry[] = [];
  const files = new Set<string>();
  const shouldKeep = createTextResultFilter(outputRoot, request);
  let numMatches = 0;

  for (const line of splitOutputLines(stdout)) {
    const separatorIndex = line.lastIndexOf(":");
    if (separatorIndex <= 0 || !/^\d+$/.test(line.slice(separatorIndex + 1))) {
      throw createFileSystemError({
        code: "io_error",
        path: request.path,
        message: "Invalid ripgrep count record",
      });
    }

    const rawPath = line.slice(0, separatorIndex);
    const count = Number(line.slice(separatorIndex + 1));
    if (!Number.isSafeInteger(count))
      throw createFileSystemError({
        code: "io_error",
        path: request.path,
        message: "Invalid ripgrep match count",
      });
    if (count === 0) continue;

    const path = resolveRipgrepOutputPath(outputRoot, rawPath);
    if (!shouldKeep(path)) continue;

    files.add(path);
    numMatches += count;
    entries.push({ path, count });
  }

  return { entries, files: [...files], numMatches };
}

export function finishTextSearchResult(params: FinishTextSearchParams): FileSystemSearchTextResult {
  if (params.mode === "files_with_matches") {
    const limited = applyHeadLimit(params.files, params.request.headLimit, params.request.offset);
    return {
      path: params.path,
      pattern: params.pattern,
      mode: params.mode,
      durationMs: Math.max(0, Date.now() - params.startedAt),
      files: limited.items,
      entries: [],
      numMatches: params.numMatches,
      truncated: limited.truncated,
      appliedLimit: limited.appliedLimit,
      appliedOffset: limited.appliedOffset,
    };
  }

  const limited = applyHeadLimit(params.entries, params.request.headLimit, params.request.offset);
  return {
    path: params.path,
    pattern: params.pattern,
    mode: params.mode,
    durationMs: Math.max(0, Date.now() - params.startedAt),
    files: params.files,
    entries: limited.items,
    numMatches: params.numMatches,
    truncated: limited.truncated,
    appliedLimit: limited.appliedLimit,
    appliedOffset: limited.appliedOffset,
  };
}

export async function sortPathsByMtime(paths: string[], signal?: AbortSignal): Promise<string[]> {
  const unique = [...new Set(paths)];
  const withStats: Array<{ path: string; mtimeMs: number }> = [];
  // 原因：海量匹配时同时 stat 会放大句柄和 Promise 峰值；保持原顺序但分批查询。
  for (let start = 0; start < unique.length; start += 32) {
    throwIfAborted(signal);
    withStats.push(
      ...(await Promise.all(
        unique.slice(start, start + 32).map(async (path) => {
          try {
            const info = await stat(path);
            return { path, mtimeMs: Number(info.mtimeMs) };
          } catch {
            return { path, mtimeMs: 0 };
          }
        }),
      )),
    );
  }
  throwIfAborted(signal);
  withStats.sort((left, right) => {
    const timeComparison = right.mtimeMs - left.mtimeMs;
    return timeComparison === 0 ? left.path.localeCompare(right.path) : timeComparison;
  });
  return withStats.map((item) => item.path);
}

function splitOutputLines(stdout: string): string[] {
  return stdout
    .split("\n")
    .map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line))
    .filter((line, index, lines) => line.length > 0 || index < lines.length - 1);
}

interface RipgrepJsonEvent {
  type?: string;
  data?: {
    path?: { text?: string };
    lines?: { text?: string };
    submatches?: Array<{ match?: { text?: string }; start?: number; end?: number }>;
    line_number?: number;
  };
}

// 原因：ripgrep 在 --json 模式下会忽略 --max-columns 并原样输出整行（如 3MB 的单行打包字符串），
// 导致单条匹配撑爆 Grep 20KB 内联预算并遮蔽其余命中；按首个 submatch 的 UTF-8 字节偏移截取安全预览窗口。
export function boundRipgrepLineText(text: string, firstMatchByteStart?: number): string {
  if (text.length <= SEARCH_MAX_LINE_COLUMNS) return text;
  if (text.includes("\n")) {
    return text
      .split("\n")
      .map((line) => boundSingleSearchLine(line))
      .join("\n");
  }
  return boundSingleSearchLine(text, firstMatchByteStart);
}

function boundSingleSearchLine(line: string, firstMatchByteStart?: number): string {
  if (line.length <= SEARCH_MAX_LINE_COLUMNS) return line;
  const buf = Buffer.from(line, "utf8");
  const leadContextBytes = 160;
  const maxWindowBytes = SEARCH_MAX_LINE_COLUMNS * 4;
  let startByte =
    typeof firstMatchByteStart === "number" && firstMatchByteStart > leadContextBytes
      ? Math.min(firstMatchByteStart, buf.length) - leadContextBytes
      : 0;
  while (
    startByte > 0 &&
    startByte < buf.length &&
    (buf[startByte]! & 0b1100_0000) === 0b1000_0000
  ) {
    startByte += 1;
  }
  let endByte = Math.min(buf.length, startByte + maxWindowBytes);
  while (
    endByte > startByte &&
    endByte < buf.length &&
    (buf[endByte]! & 0b1100_0000) === 0b1000_0000
  ) {
    endByte -= 1;
  }
  const codepoints = Array.from(buf.subarray(startByte, endByte).toString("utf8"));
  const sliced =
    codepoints.length > SEARCH_MAX_LINE_COLUMNS
      ? codepoints.slice(0, SEARCH_MAX_LINE_COLUMNS).join("")
      : codepoints.join("");
  const hasLeading = startByte > 0;
  const hasTrailing = endByte < buf.length || codepoints.length > SEARCH_MAX_LINE_COLUMNS;
  return `${hasLeading ? "…" : ""}${sliced}${hasTrailing ? `… [line truncated, ${line.length} chars]` : ""}`;
}

function parseRipgrepJsonEvent(line: string, path: string): RipgrepJsonEvent {
  try {
    return JSON.parse(line) as RipgrepJsonEvent;
  } catch (error) {
    throw createFileSystemError({
      code: "io_error",
      path,
      message: "Failed to parse ripgrep JSON output",
      cause: error,
    });
  }
}

function createTextResultFilter(
  root: string,
  request: FileSystemSearchTextRequest,
): (path: string) => boolean {
  const globMatcher = request.glob ? createGlobMatcher(request.glob) : undefined;

  return (path) => {
    const relativePath = toPosixRelative(root, path);
    if (globMatcher && !globMatcher(relativePath, basename(path))) return false;
    if (request.type && !matchesFileType(path, request.type)) return false;
    return true;
  };
}

export function resolveRipgrepOutputPath(root: string, rawPath: string): string {
  if (isAbsolute(rawPath)) return normalize(rawPath);
  const withoutLeadingDot = rawPath.startsWith("./") ? rawPath.slice(2) : rawPath;
  return normalize(join(root, withoutLeadingDot));
}

function stripTrailingLineEnding(value: string): string {
  return value.replace(/\r?\n$/, "");
}

function applyHeadLimit<T>(
  items: T[],
  headLimit: number | undefined,
  offset = 0,
): { items: T[]; appliedLimit?: number; appliedOffset?: number; truncated: boolean } {
  if (headLimit === 0) {
    return {
      items: items.slice(offset),
      appliedOffset: offset > 0 ? offset : undefined,
      truncated: false,
    };
  }

  const effectiveLimit = headLimit ?? DEFAULT_GREP_HEAD_LIMIT;
  const sliced = items.slice(offset, offset + effectiveLimit);
  const truncated = items.length - offset > effectiveLimit;

  return {
    items: sliced,
    appliedLimit: truncated ? effectiveLimit : undefined,
    appliedOffset: offset > 0 ? offset : undefined,
    truncated,
  };
}
