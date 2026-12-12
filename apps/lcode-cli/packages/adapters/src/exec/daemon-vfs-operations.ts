import type {
  ExecutionDaemonStats,
  ExecutionOutlineRequest,
  ExecutionOutlineResult,
  ExecutionSymbolSearchRequest,
  ExecutionSymbolSearchResult,
  ExecutionVfsGlobRequest,
  ExecutionVfsGlobResult,
  ExecutionVfsGrepRequest,
  ExecutionVfsGrepResult,
} from "@lcode/contracts";
import type { ExecdClient } from "./execd-client.js";

export async function extractOutlineViaDaemon(
  client: ExecdClient,
  defaultWorkspaceRoot: string | undefined,
  request: ExecutionOutlineRequest,
  options?: { signal?: AbortSignal },
): Promise<ExecutionOutlineResult | undefined> {
  const response = await client.outline(
    {
      path: request.path,
      workspaceRoot: request.allowOutsideWorkspace
        ? request.workspaceRoot
        : (request.workspaceRoot ?? defaultWorkspaceRoot),
      maxSymbols: request.maxSymbols,
    },
    options?.signal,
  );
  if (!response || response.error) return undefined;
  return {
    language: response.language,
    totalLines: response.totalLines,
    durationMs: response.durationMs,
    symbols: response.symbols.map((sym) => ({
      kind: sym.kind,
      name: sym.name,
      signature: sym.signature,
      startLine: sym.start_line,
      endLine: sym.end_line,
    })),
  };
}

export async function searchSymbolsViaDaemon(
  client: ExecdClient,
  defaultWorkspaceRoot: string | undefined,
  request: ExecutionSymbolSearchRequest,
  options?: { signal?: AbortSignal },
): Promise<ExecutionSymbolSearchResult | undefined> {
  const response = await client.searchSymbols(
    {
      path: request.path,
      query: request.query,
      kind: request.kind,
      glob: request.glob,
      workspaceRoot: request.allowOutsideWorkspace
        ? request.workspaceRoot
        : (request.workspaceRoot ?? defaultWorkspaceRoot),
      maxSymbols: request.maxSymbols,
    },
    options?.signal,
  );
  if (!response) return undefined;
  return {
    durationMs: response.durationMs,
    scannedFiles: response.scannedFiles,
    truncated: response.truncated,
    ...(response.errorCode ? { errorCode: response.errorCode } : {}),
    ...(response.error ? { errorMessage: response.error } : {}),
    symbols: response.symbols.map((sym) => ({
      filePath: sym.file_path,
      kind: sym.kind,
      name: sym.name,
      signature: sym.signature,
      startLine: sym.start_line,
      endLine: sym.end_line,
    })),
  };
}

export async function vfsGlobViaDaemon(
  client: ExecdClient,
  request: ExecutionVfsGlobRequest,
  options?: { signal?: AbortSignal },
): Promise<ExecutionVfsGlobResult | undefined> {
  const response = await client.vfsGlob(request, options?.signal);
  if (!response) return undefined;
  return {
    durationMs: response.durationMs,
    files: response.files,
    totalCandidates: response.totalCandidates,
    candidateLimited: response.candidateLimited,
    ...(response.errorCode ? { errorCode: response.errorCode } : {}),
    ...(response.error ? { errorMessage: response.error } : {}),
  };
}

export async function vfsGrepViaDaemon(
  client: ExecdClient,
  request: ExecutionVfsGrepRequest,
  options?: { signal?: AbortSignal },
): Promise<ExecutionVfsGrepResult | undefined> {
  const response = await client.vfsGrep(request, options?.signal);
  if (!response) return undefined;
  return {
    durationMs: response.durationMs,
    files: response.files,
    numMatches: response.numMatches,
    partialIo: response.partialIo,
    candidateLimited: response.candidateLimited,
    ...(response.errorCode ? { errorCode: response.errorCode } : {}),
    ...(response.error ? { errorMessage: response.error } : {}),
    entries: response.entries.map((entry) => ({
      path: entry.path,
      ...(entry.line_number !== undefined ? { lineNumber: entry.line_number } : {}),
      ...(entry.text !== undefined ? { text: entry.text } : {}),
      ...(entry.matched !== undefined ? { matched: entry.matched } : {}),
      ...(entry.count !== undefined ? { count: entry.count } : {}),
      ...(entry.submatches && entry.submatches.length > 0 ? { submatches: entry.submatches } : {}),
    })),
  };
}

export async function getDaemonStatsViaDaemon(
  client: ExecdClient,
  options?: { signal?: AbortSignal },
): Promise<ExecutionDaemonStats | undefined> {
  const s = await client.stats(options?.signal);
  if (!s) return undefined;
  return {
    hostMemoryBytes: s.host_memory_bytes,
    vfsEnabled: s.vfs_enabled,
    vfsMaxBytes: s.vfs_max_bytes,
    vfsTotalBytes: s.vfs_total_bytes,
    vfsCachedFiles: s.vfs_cached_files,
    vfsCachedTrees: s.vfs_cached_trees,
    vfsMaxTrees: s.vfs_max_trees,
    vfsCachedOutlines: s.vfs_cached_outlines,
    vfsMaxOutlines: s.vfs_max_outlines,
    vfsGeneration: s.vfs_generation,
    fileHits: s.file_hits,
    fileMisses: s.file_misses,
    treeHits: s.tree_hits,
    treeMisses: s.tree_misses,
    outlineHits: s.outline_hits,
    outlineMisses: s.outline_misses,
    invalidations: s.invalidations,
    builtinRuns: s.builtin_runs,
    hybridPrefixRuns: s.hybrid_prefix_runs,
    externalRuns: s.external_runs,
    batchRuns: s.batch_runs,
    outlineRuns: s.outline_runs,
    symbolSearchRuns: s.symbol_search_runs,
    vfsGlobRuns: s.vfs_glob_runs,
    vfsGrepRuns: s.vfs_grep_runs,
  };
}
