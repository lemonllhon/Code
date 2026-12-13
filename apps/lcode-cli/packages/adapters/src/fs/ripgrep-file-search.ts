import {
  createFileSystemError,
  type FileSystemSearchFilesRequest,
  type FileSystemSearchFilesResult,
} from "@lcode/contracts";
import {
  resolveAbsoluteRequestPath,
  throwIfAborted,
  toFileSystemError,
} from "./file-system-common.js";
import { expandNestedBraceGlobs, VCS_DIRECTORIES_TO_EXCLUDE } from "./file-search.js";
import {
  isRipgrepOnlyVanishedChildEntries,
  statRipgrepSearchTarget,
  toRipgrepScanError,
} from "./ripgrep-search-target.js";
import { resolveRipgrepOutputPath, sortPathsByMtime } from "./text-search-output.js";
import { runBundledRipgrep } from "./ripgrep-worker.js";
import { SEARCH_MAX_CANDIDATES } from "./search-bounds.js";

export async function searchFilesWithRipgrep(
  request: FileSystemSearchFilesRequest,
  options?: { signal?: AbortSignal },
): Promise<FileSystemSearchFilesResult> {
  const path = resolveAbsoluteRequestPath(request.path),
    startedAt = Date.now();
  if (!request.pattern.trim())
    throw createFileSystemError({
      code: "invalid_pattern",
      path,
      message: "Glob pattern must not be empty",
    });
  try {
    if (!(await statRipgrepSearchTarget(path, options?.signal)).isDirectory())
      throw createFileSystemError({ code: "not_file", path, message: "Glob requires a directory" });
    const args = ["--no-config", "--files", "--hidden", "--color", "never"];
    for (const globPattern of expandNestedBraceGlobs(request.pattern.trim())) {
      args.push("--glob", globPattern);
    }
    for (const dir of VCS_DIRECTORIES_TO_EXCLUDE)
      args.push("--glob", `!${dir}`, "--glob", `!**/${dir}/**`);
    args.push("--", ".");
    const result = await runBundledRipgrep(args, { ".": path }, options);
    throwIfAborted(options?.signal);
    if (result.code !== 0 && result.code !== 1 && result.code !== 2)
      throw new Error(result.stderr || "Glob search failed");
    const names = result.stdout.split(/\r?\n/u).filter(Boolean);
    if (
      result.code === 2 &&
      names.length === 0 &&
      !(await isRipgrepOnlyVanishedChildEntries(result.stderr, path, options?.signal))
    ) {
      throw await toRipgrepScanError(result.stderr, path, options?.signal);
    }
    const candidates = names
      .slice(0, SEARCH_MAX_CANDIDATES)
      .map((name) => resolveRipgrepOutputPath(path, name));
    const sorted = await sortPathsByMtime(candidates, options?.signal),
      offset = request.offset ?? 0,
      limit = request.maxResults ?? 100;
    const files = sorted.slice(offset, offset + limit);
    const incompleteReason =
      result.incompleteReason ??
      (names.length > SEARCH_MAX_CANDIDATES
        ? "candidate_limit"
        : result.code === 2
          ? "partial_io"
          : undefined);
    return {
      path,
      pattern: request.pattern.trim(),
      durationMs: Date.now() - startedAt,
      files,
      numFiles: files.length,
      truncated: !!incompleteReason || sorted.length > offset + limit,
      ...(incompleteReason ? { incompleteReason } : {}),
    };
  } catch (error) {
    throw toFileSystemError(error, path);
  }
}
