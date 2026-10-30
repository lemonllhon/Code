import { stat } from "node:fs/promises";
import { basename, dirname } from "node:path";
import type { RgArg } from "ripgrep";
import {
  createFileSystemError,
  type FileSystemSearchTextRequest,
  type FileSystemSearchTextResult,
  type FileSystemTextSearchOutputMode,
} from "@lcode/contracts";
import {
  resolveAbsoluteRequestPath,
  throwIfAborted,
  toFileSystemError,
} from "./file-system-common.js";
import { fileTypeGlobPatterns, VCS_DIRECTORIES_TO_EXCLUDE } from "./file-search.js";
import { runBundledRipgrep } from "./ripgrep-worker.js";
import { SEARCH_MAX_CANDIDATES, SEARCH_MAX_FILE_BYTES } from "./search-bounds.js";
import { recordRuntimeMemoryCost } from "@lcode/shared/node";
import {
  finishTextSearchResult,
  parseRipgrepCountOutput,
  parseRipgrepJsonOutput,
  sortPathsByMtime,
} from "./text-search-output.js";

interface RipgrepSearchPlan {
  args: RgArg[];
  outputRoot: string;
  preopens: Record<string, string>;
}

export async function searchTextWithRipgrep(
  request: FileSystemSearchTextRequest,
  signal?: AbortSignal,
): Promise<FileSystemSearchTextResult> {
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

  let rootInfo: Awaited<ReturnType<typeof stat>>;
  try {
    throwIfAborted(signal);
    rootInfo = await stat(path);
  } catch (error) {
    throw toFileSystemError(error, path);
  }

  if (!rootInfo.isFile() && !rootInfo.isDirectory()) {
    throw createFileSystemError({
      code: "not_file",
      path,
      message: `Grep search path must be a file or directory: ${path}`,
    });
  }

  if (rootInfo.isFile() && rootInfo.size > SEARCH_MAX_FILE_BYTES) {
    throw createFileSystemError({
      code: "io_error",
      path,
      message: "Grep file exceeds the 8 MiB search limit. Use bounded Read ranges for this file.",
    });
  }

  const mode = request.outputMode ?? "files_with_matches";
  const plan = createRipgrepSearchPlan(path, rootInfo, request, mode);
  const result = await runBundledRipgrep(plan.args, plan.preopens, { signal });
  recordRuntimeMemoryCost("search", Buffer.byteLength(result.stdout));
  throwIfAborted(signal);

  if (result.code === 2) {
    throw toRipgrepFileSystemError(result.stderr, path, pattern);
  }
  if (result.code !== 0 && result.code !== 1) {
    throw createFileSystemError({
      code: "io_error",
      path,
      message: `ripgrep exited with code ${result.code}: ${result.stderr || "unknown error"}`,
    });
  }

  // glob 已在独立执行单元应用；主线程只保留安全的扩展名交集，不重复运行用户正则。
  const parseRequest = { ...request, glob: undefined };
  const parsed =
    mode === "content"
      ? parseRipgrepJsonOutput(result.stdout, plan.outputRoot, parseRequest)
      : parseRipgrepCountOutput(result.stdout, plan.outputRoot, parseRequest);
  const candidateLimited =
    parsed.files.length > SEARCH_MAX_CANDIDATES || parsed.entries.length > SEARCH_MAX_CANDIDATES;
  const files = await sortPathsByMtime(parsed.files.slice(0, SEARCH_MAX_CANDIDATES), signal);

  const output = finishTextSearchResult({
    path,
    pattern,
    mode,
    startedAt,
    request,
    files,
    entries: mode === "files_with_matches" ? [] : parsed.entries.slice(0, SEARCH_MAX_CANDIDATES),
    numMatches: parsed.numMatches,
  });
  const incompleteReason =
    result.incompleteReason ?? (candidateLimited ? "candidate_limit" : undefined);
  return {
    ...output,
    maxFileSizeBytes: SEARCH_MAX_FILE_BYTES,
    ...(incompleteReason ? { truncated: true, incompleteReason } : {}),
  };
}

function createRipgrepSearchPlan(
  path: string,
  rootInfo: Awaited<ReturnType<typeof stat>>,
  request: FileSystemSearchTextRequest,
  mode: FileSystemTextSearchOutputMode,
): RipgrepSearchPlan {
  const outputRoot = rootInfo.isDirectory() ? path : dirname(path);
  const target = rootInfo.isDirectory() ? "." : basename(path);
  const args: RgArg[] = [
    "--no-config",
    "--hidden",
    "--color",
    "never",
    "--no-heading",
    "--with-filename",
    "--max-filesize",
    String(SEARCH_MAX_FILE_BYTES),
    "--regex-size-limit",
    "2M",
    "--dfa-size-limit",
    "8M",
    "--max-columns",
    "500",
  ];

  if (request.multiline) {
    args.push("-U", "--multiline-dotall");
  }

  if (request.ignoreCase) {
    args.push("-i");
  }

  if (mode === "content") {
    args.push("--json");
    if (request.onlyMatching) {
      args.push("--only-matching");
    }
    addRipgrepContextArgs(args, request);
  } else {
    args.push("-c");
  }

  if (request.glob) {
    addRipgrepGlobArgs(args, request.glob);
  }
  if (request.type) {
    addRipgrepTypeArgs(args, request.type);
  }
  // 排除放在用户包含模式之后，避免显式 glob 重新包含版本控制内部文件。
  for (const dir of VCS_DIRECTORIES_TO_EXCLUDE) {
    args.push("--glob", `!${dir}`, "--glob", `!**/${dir}/**`);
  }

  args.push("-e", request.pattern.trim(), "--", target);

  return {
    args,
    outputRoot,
    preopens: { ".": outputRoot },
  };
}

function addRipgrepContextArgs(args: RgArg[], request: FileSystemSearchTextRequest): void {
  if (request.context !== undefined) {
    args.push("-C", String(request.context));
    return;
  }
  if (request.beforeContext !== undefined) {
    args.push("-B", String(request.beforeContext));
  }
  if (request.afterContext !== undefined) {
    args.push("-A", String(request.afterContext));
  }
}

function addRipgrepGlobArgs(args: RgArg[], glob: string): void {
  for (const pattern of splitRipgrepGlobPatterns(glob)) {
    args.push("--glob", pattern);
  }
}

function splitRipgrepGlobPatterns(glob: string): string[] {
  const patterns: string[] = [];
  for (const rawPattern of glob.split(/\s+/)) {
    if (rawPattern.includes("{") && rawPattern.includes("}")) {
      patterns.push(rawPattern);
      continue;
    }
    patterns.push(...rawPattern.split(","));
  }
  return patterns.map((pattern) => pattern.trim()).filter(Boolean);
}

function addRipgrepTypeArgs(args: RgArg[], type: string): void {
  const patterns = fileTypeGlobPatterns(type);
  if (!patterns.length)
    throw createFileSystemError({ code: "invalid_pattern", message: "Invalid file type filter" });
  for (const pattern of patterns) {
    // 类型过滤不是用户显式包含规则；用 type 保持 .ignore 优先级，避免 -g 覆盖忽略文件。
    args.push("--type-add", `lcodefilter:${pattern}`);
  }
  args.push("--type", "lcodefilter");
}

function toRipgrepFileSystemError(stderr: string, path: string, pattern: string): Error {
  const message = stderr.trim() || `ripgrep failed while searching ${path}`;
  const normalized = message.toLowerCase();

  if (
    normalized.includes("regex parse error") ||
    normalized.includes("error parsing regex") ||
    normalized.includes("unclosed")
  ) {
    return createFileSystemError({
      code: "invalid_pattern",
      path,
      message: `Invalid grep regular expression: ${pattern}`,
    });
  }

  if (normalized.includes("permission denied") || normalized.includes("os error 13")) {
    return createFileSystemError({
      code: "permission_denied",
      path,
      message,
    });
  }

  if (normalized.includes("no such file") || normalized.includes("os error 2")) {
    return createFileSystemError({
      code: "not_found",
      path,
      message,
    });
  }

  return createFileSystemError({
    code: "io_error",
    path,
    message,
  });
}
