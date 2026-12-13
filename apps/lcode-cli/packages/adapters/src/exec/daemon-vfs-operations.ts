import type {
  ExecutionBatchRequest,
  ExecutionBatchResult,
  ExecutionDaemonStats,
  ExecutionEnvOverlay,
  ExecutionOutlineRequest,
  ExecutionOutlineResult,
  ExecutionSymbolSearchRequest,
  ExecutionSymbolSearchResult,
  ExecutionVfsGlobRequest,
  ExecutionVfsGlobResult,
  ExecutionVfsGrepRequest,
  ExecutionVfsGrepResult,
} from "@lcode/contracts";
import type { NodeExecutionAdapterOptions } from "./execution-adapter-types.js";
import { DEFAULT_TIMEOUT_MS } from "./execution-utils.js";
import { toExecdEnv, toExecutionResultFromExecd } from "./daemon-execution-mapper.js";
import type { ExecdClient } from "./execd-client.js";
import type {
  ExecdClientTransport,
  ExecdLifecycleOwnerKind,
  ManagedExecdHandle,
} from "./execd-lifecycle.types.js";

export function createStandaloneExecdHandle(params: {
  client: ExecdClient;
  workspaceKey: string;
  ownerKind: ExecdLifecycleOwnerKind;
  ownerId: string;
  isProtected?: () => boolean;
  hasUnsettledBackgroundTasks: () => boolean;
}): ManagedExecdHandle {
  return {
    handleId: `standalone:${params.ownerId}`,
    workspaceKey: params.workspaceKey,
    ownerKind: params.ownerKind,
    ownerId: params.ownerId,
    leaseCount: () => 1,
    isProtected: () => Boolean(params.isProtected?.()),
    hasUnsettledWork: () =>
      params.client.inspectSnapshot().inFlightRequests > 0 || params.hasUnsettledBackgroundTasks(),
    inspectSnapshot: () => params.client.inspectSnapshot(),
    refreshStats: async (signal) => {
      await params.client.stats(signal);
    },
    trimCache: (trimParams, signal) => params.client.trimCache(trimParams, signal),
    tryPark: (expected) =>
      params.client.tryPark({
        ...expected,
        stillEligible: () =>
          !params.isProtected?.() &&
          !params.hasUnsettledBackgroundTasks() &&
          (expected?.stillEligible?.() ?? true),
      }),
  };
}

export async function runBatchViaDaemon(
  client: ExecdClientTransport,
  request: ExecutionBatchRequest,
  context: {
    defaultWorkspaceRoot?: string;
    outputRootDir: string;
    network?: NodeExecutionAdapterOptions["network"];
    platform: NodeJS.Platform;
    processEnv: NodeJS.ProcessEnv;
  },
  options?: { signal?: AbortSignal },
): Promise<ExecutionBatchResult | undefined> {
  if (options?.signal?.aborted) return undefined;
  const startedAt = new Date();
  const env = request.env
    ? toExecdEnv(
        { command: { mode: "shell", command: "" }, env: request.env as ExecutionEnvOverlay },
        {
          network: context.network,
          platform: context.platform,
          processEnv: context.processEnv,
        },
      )
    : undefined;
  const response = await client.batch({
    jobs: request.jobs.map((job) => ({
      id: job.id,
      command: job.command,
      ...(job.cwd ? { cwd: job.cwd } : {}),
      ...(job.after && job.after.length > 0 ? { after: job.after } : {}),
      ...(job.timeoutMs !== undefined && job.timeoutMs > 0 ? { timeout_ms: job.timeoutMs } : {}),
    })),
    cwd: request.cwd,
    workspaceRoot: request.workspaceRoot ?? context.defaultWorkspaceRoot,
    extraReadRoots: [context.outputRootDir],
    env,
    defaultTimeoutMs:
      request.defaultTimeoutMs !== undefined && request.defaultTimeoutMs > 0
        ? request.defaultTimeoutMs
        : DEFAULT_TIMEOUT_MS,
    maxTotalInlineBytes: request.maxTotalInlineBytes,
    failFast: request.failFast,
    shellProgram: request.shellProgram,
    shellDialect: request.shellDialect,
    signal: options?.signal,
  });
  if (!response) return undefined;
  return {
    durationMs: response.durationMs,
    results: response.results.map((entry) => ({
      id: entry.id,
      command: entry.command,
      skipped: entry.skipped,
      ...(entry.outcome
        ? {
            result: toExecutionResultFromExecd(
              { command: { mode: "shell", command: entry.command } },
              entry.outcome,
              startedAt,
            ),
          }
        : {}),
    })),
  };
}

export async function extractOutlineViaDaemon(
  client: ExecdClientTransport,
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
  client: ExecdClientTransport,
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
  client: ExecdClientTransport,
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
  client: ExecdClientTransport,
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
      ...(entry.line_truncated ? { lineTruncated: true } : {}),
      ...(entry.submatches && entry.submatches.length > 0 ? { submatches: entry.submatches } : {}),
    })),
  };
}

export async function getDaemonStatsViaDaemon(
  client: ExecdClientTransport,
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
