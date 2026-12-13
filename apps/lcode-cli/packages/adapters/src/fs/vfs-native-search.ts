import {
  createFileSystemError,
  type ExecutionPort,
  type FileSystemErrorCode,
  type FileSystemSearchFilesRequest,
  type FileSystemSearchFilesResult,
  type FileSystemSearchTextEntry,
  type FileSystemSearchTextRequest,
  type FileSystemSearchTextResult,
} from "@lcode/contracts";
import { recordRuntimeMemoryCost } from "@lcode/shared/node";
import { expandNestedBraceGlobs, fileTypeGlobPatterns } from "./file-search.js";
import {
  resolveAbsoluteRequestPath,
  throwIfAborted,
  toFileSystemError,
} from "./file-system-common.js";
import { splitRipgrepGlobPatterns } from "./ripgrep-search.js";
import { SEARCH_MAX_CANDIDATES, SEARCH_MAX_FILE_BYTES } from "./search-bounds.js";
import { createOnlyMatchingEntries } from "./text-search-content.js";
import { boundRipgrepLineText, finishTextSearchResult } from "./text-search-output.js";

export type NativeVfsSearchDelegate = Pick<ExecutionPort, "vfsGlob" | "vfsGrep">;

function mapVfsErrorCode(rawCode: string, errorMessage?: string): FileSystemErrorCode {
  // 根因：Windows 上 Grep/Glob path 传入通配符或非法卷标语法时底层触发 Win32 os error 123，
  // 兼容尚未重编的预编译 lcode-execd 二进制在 TS 侧同步归一为 not_found，以进入 rethrowSearchTargetError 可恢复模型引导。
  if (
    rawCode === "io_error" &&
    errorMessage &&
    /(?:\(os error 123\)|filename, directory name, or volume label syntax is incorrect|文件名、目录名或卷标语法不正确)/iu.test(
      errorMessage,
    )
  ) {
    return "not_found";
  }
  switch (rawCode) {
    case "not_found":
    case "not_file":
    case "is_directory":
    case "permission_denied":
    case "invalid_pattern":
    case "cancelled":
    case "io_error":
      return rawCode;
    default:
      return "io_error";
  }
}

export async function trySearchFilesViaNativeVfs(
  delegate: NativeVfsSearchDelegate,
  request: FileSystemSearchFilesRequest,
  options?: { signal?: AbortSignal },
): Promise<FileSystemSearchFilesResult | undefined> {
  if (!delegate.vfsGlob) return undefined;
  const path = resolveAbsoluteRequestPath(request.path);
  const pattern = request.pattern.trim();
  const startedAt = Date.now();
  if (!pattern) {
    throw createFileSystemError({
      code: "invalid_pattern",
      path,
      message: "Glob pattern must not be empty",
    });
  }
  try {
    throwIfAborted(options?.signal);
    const patterns = expandNestedBraceGlobs(pattern);
    const res = await delegate.vfsGlob(
      {
        path,
        patterns,
        maxCandidates: SEARCH_MAX_CANDIDATES,
      },
      options,
    );
    throwIfAborted(options?.signal);
    if (!res) return undefined;
    if (res.errorCode) {
      throw createFileSystemError({
        code: mapVfsErrorCode(res.errorCode, res.errorMessage),
        path,
        message: res.errorMessage ?? "Glob search failed",
      });
    }
    const offset = request.offset ?? 0;
    const limit = request.maxResults ?? 100;
    const files = res.files.slice(offset, offset + limit);
    const incompleteReason = res.candidateLimited ? ("candidate_limit" as const) : undefined;
    return {
      path,
      pattern,
      durationMs: Math.max(0, Date.now() - startedAt),
      files,
      numFiles: files.length,
      truncated: Boolean(incompleteReason) || res.files.length > offset + limit,
      backend: "execd-vfs",
      ...(incompleteReason ? { incompleteReason } : {}),
    };
  } catch (error) {
    throw toFileSystemError(error, path);
  }
}

export async function trySearchTextViaNativeVfs(
  delegate: NativeVfsSearchDelegate,
  request: FileSystemSearchTextRequest,
  signal?: AbortSignal,
): Promise<FileSystemSearchTextResult | undefined> {
  if (!delegate.vfsGrep) return undefined;
  const path = resolveAbsoluteRequestPath(request.path);
  const pattern = request.pattern.trim();
  const startedAt = Date.now();

  if (pattern.length === 0) {
    throw createFileSystemError({
      code: "invalid_pattern",
      path,
      message: "Grep pattern must not be empty",
    });
  }

  throwIfAborted(signal);
  let typeGlobs: string[] | undefined;
  if (request.type) {
    typeGlobs = fileTypeGlobPatterns(request.type);
    if (typeGlobs.length === 0) {
      throw createFileSystemError({
        code: "invalid_pattern",
        path,
        message: "Invalid file type filter",
      });
    }
  }
  const globs = request.glob ? splitRipgrepGlobPatterns(request.glob) : undefined;
  const mode = request.outputMode ?? "files_with_matches";
  const beforeContext = request.context ?? request.beforeContext ?? 0;
  const afterContext = request.context ?? request.afterContext ?? 0;

  const res = await delegate.vfsGrep(
    {
      path,
      pattern,
      ...(globs && globs.length > 0 ? { globs } : {}),
      ...(typeGlobs && typeGlobs.length > 0 ? { typeGlobs } : {}),
      outputMode: mode,
      ignoreCase: request.ignoreCase,
      multiline: request.multiline,
      onlyMatching: request.onlyMatching,
      beforeContext,
      afterContext,
      maxFileSizeBytes: SEARCH_MAX_FILE_BYTES,
      maxCandidates: SEARCH_MAX_CANDIDATES,
    },
    { signal },
  );
  throwIfAborted(signal);
  // 旧 daemon 未报告覆盖范围；用同一目标的只读 rg 查询核对结果。
  if (!res || typeof res.partialIo !== "boolean") return undefined;

  if (res.errorCode) {
    throw createFileSystemError({
      code: mapVfsErrorCode(res.errorCode, res.errorMessage),
      path,
      message: res.errorMessage ?? "Grep search failed",
    });
  }

  let approxBytes = 0;
  const entries: FileSystemSearchTextEntry[] = [];
  if (mode === "content") {
    for (const entry of res.entries) {
      const matched = entry.matched === true;
      if (request.onlyMatching && matched && entry.submatches && entry.submatches.length > 0) {
        for (const sub of entry.submatches) {
          approxBytes += Buffer.byteLength(sub.text, "utf8");
          entries.push(
            ...createOnlyMatchingEntries({
              path: entry.path,
              text: sub.text,
              lineNumber: entry.lineNumber,
            }),
          );
        }
        continue;
      }
      const rawText = entry.text ?? "";
      approxBytes += Buffer.byteLength(rawText, "utf8");
      const firstStart = entry.submatches?.[0]?.start;
      entries.push({
        path: entry.path,
        lineNumber: entry.lineNumber,
        // 新版 lcode-execd 已在 IPC 序列化前按同一窗口裁剪并标记 lineTruncated，禁止二次偏移。
        text: entry.lineTruncated ? rawText : boundRipgrepLineText(rawText, firstStart),
        matched,
      });
    }
  } else if (mode === "count") {
    for (const entry of res.entries) {
      if (entry.count && entry.count > 0) {
        approxBytes += entry.path.length + 8;
        entries.push({ path: entry.path, count: entry.count });
      }
    }
  }
  recordRuntimeMemoryCost("search", approxBytes);

  const output = finishTextSearchResult({
    path,
    pattern,
    mode,
    startedAt,
    request,
    files: res.files,
    entries: mode === "files_with_matches" ? [] : entries.slice(0, SEARCH_MAX_CANDIDATES),
    numMatches: res.numMatches,
  });
  const incompleteReason =
    res.candidateLimited || entries.length > SEARCH_MAX_CANDIDATES
      ? ("candidate_limit" as const)
      : res.partialIo
        ? ("partial_io" as const)
        : undefined;
  return {
    ...output,
    maxFileSizeBytes: SEARCH_MAX_FILE_BYTES,
    backend: "execd-vfs",
    ...(incompleteReason ? { truncated: true, incompleteReason } : {}),
  };
}
