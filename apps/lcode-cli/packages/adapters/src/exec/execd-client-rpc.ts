import type {
  ExecdBatchParams,
  ExecdBatchResponse,
  ExecdClientRequest,
  ExecdOutlineResponse,
  ExecdServerFrame,
  ExecdStatsSnapshot,
  ExecdVfsGrepEntry,
  ExecdWorkspaceSymbolHit,
} from "./execd-protocol.types.js";

import { isExecdOutcome } from "./execd-outcome.js";

export interface ExecdPendingEntry {
  onFrame: (frame: ExecdServerFrame) => void;
  onDisconnect: (reason: Error) => void;
  cleanup?: () => void;
}

export interface ExecdUnaryTransport {
  readonly isUnavailable: () => boolean;
  readonly isRunning: () => boolean;
  readonly nextId: (prefix: string) => string;
  readonly registerPending: (id: string, entry: ExecdPendingEntry) => void;
  readonly deletePending: (id: string) => void;
  readonly sendFrame: (frame: ExecdClientRequest) => boolean;
}

export interface ExecdSearchSymbolsResponse {
  durationMs: number;
  scannedFiles: number;
  truncated: boolean;
  symbols: ExecdWorkspaceSymbolHit[];
  errorCode?: string;
  error?: string;
}

export interface ExecdVfsGlobResponse {
  durationMs: number;
  files: string[];
  totalCandidates: number;
  candidateLimited: boolean;
  errorCode?: string;
  error?: string;
}

export interface ExecdVfsGrepResponse {
  durationMs: number;
  files: string[];
  entries: ExecdVfsGrepEntry[];
  numMatches: number;
  partialIo?: boolean;
  candidateLimited: boolean;
  errorCode?: string;
  error?: string;
}

export async function callExecdUnary<T>(
  transport: ExecdUnaryTransport,
  prefix: string,
  buildRequest: (id: string) => ExecdClientRequest,
  matchFrame: (frame: ExecdServerFrame) => T | undefined,
  options?: { signal?: AbortSignal; cancelOnAbort?: boolean; executionBatch?: boolean },
): Promise<T | undefined> {
  if (transport.isUnavailable() || options?.signal?.aborted) return undefined;
  const id = transport.nextId(prefix);
  return await new Promise<T | undefined>((resolve, reject) => {
    const unknown = () => {
      cleanup();
      transport.deletePending(id);
      reject(
        Object.assign(
          new Error(`outcome_unknown (${id}): Batch completion could not be confirmed.`),
          { code: "outcome_unknown" },
        ),
      );
    };
    const onAbort = () => {
      if (options?.cancelOnAbort && transport.isRunning()) {
        transport.sendFrame({ op: "cancel", target_id: id });
      }
      // 批次的 cancel 只是信号；仍需等待执行端的终态。
      if (options?.executionBatch) return;
      transport.deletePending(id);
      resolve(undefined);
    };
    const cleanup = () => options?.signal?.removeEventListener("abort", onAbort);
    const settle = (val: T | undefined) => {
      transport.deletePending(id);
      cleanup();
      resolve(val);
    };

    transport.registerPending(id, {
      cleanup,
      onDisconnect: () => (options?.executionBatch ? unknown() : settle(undefined)),
      onFrame: (frame) => {
        if (frame.event === "protocol_error") {
          if (options?.executionBatch) unknown();
          else settle(undefined);
          return;
        }
        const matched = matchFrame(frame);
        if (matched !== undefined) {
          settle(matched);
        } else if (options?.executionBatch) {
          unknown();
        }
      },
    });

    if (!transport.sendFrame(buildRequest(id))) {
      settle(undefined);
      return;
    }
    if (options?.signal?.aborted) {
      onAbort();
    } else {
      options?.signal?.addEventListener("abort", onAbort, { once: true });
    }
  });
}

export function callExecdOutline(
  transport: ExecdUnaryTransport,
  request: { path: string; workspaceRoot?: string; maxSymbols?: number },
  signal?: AbortSignal,
): Promise<ExecdOutlineResponse | undefined> {
  return callExecdUnary<ExecdOutlineResponse>(
    transport,
    "out",
    (id) => ({
      op: "outline",
      id,
      path: request.path,
      ...(request.workspaceRoot ? { workspace_root: request.workspaceRoot } : {}),
      ...(request.maxSymbols !== undefined ? { max_symbols: request.maxSymbols } : {}),
    }),
    (frame) =>
      frame.event === "outline_completed"
        ? {
            durationMs: frame.duration_ms,
            language: frame.language,
            totalLines: frame.total_lines,
            symbols: frame.symbols,
            error: frame.error,
          }
        : undefined,
    { signal },
  );
}

export function callExecdSearchSymbols(
  transport: ExecdUnaryTransport,
  request: {
    path: string;
    query?: string;
    kind?: string;
    glob?: string;
    workspaceRoot?: string;
    maxSymbols?: number;
  },
  signal?: AbortSignal,
): Promise<ExecdSearchSymbolsResponse | undefined> {
  return callExecdUnary<ExecdSearchSymbolsResponse>(
    transport,
    "sym",
    (id) => ({
      op: "search_symbols",
      id,
      path: request.path,
      ...(request.query ? { query: request.query } : {}),
      ...(request.kind ? { kind: request.kind } : {}),
      ...(request.glob ? { glob: request.glob } : {}),
      ...(request.workspaceRoot ? { workspace_root: request.workspaceRoot } : {}),
      ...(request.maxSymbols !== undefined ? { max_symbols: request.maxSymbols } : {}),
    }),
    (frame) =>
      frame.event === "search_symbols_completed"
        ? {
            durationMs: frame.duration_ms,
            scannedFiles: frame.scanned_files,
            truncated: frame.truncated,
            symbols: frame.symbols,
            errorCode: frame.error_code,
            error: frame.error,
          }
        : undefined,
    { signal, cancelOnAbort: true },
  );
}

export function callExecdVfsGlob(
  transport: ExecdUnaryTransport,
  request: { path: string; patterns: string[]; maxCandidates?: number },
  signal?: AbortSignal,
): Promise<ExecdVfsGlobResponse | undefined> {
  return callExecdUnary<ExecdVfsGlobResponse>(
    transport,
    "vglob",
    (id) => ({
      op: "vfs_glob",
      id,
      path: request.path,
      patterns: request.patterns,
      ...(request.maxCandidates !== undefined ? { max_candidates: request.maxCandidates } : {}),
    }),
    (frame) =>
      frame.event === "vfs_glob_completed"
        ? {
            durationMs: frame.duration_ms,
            files: frame.files,
            totalCandidates: frame.total_candidates,
            candidateLimited: frame.candidate_limited,
            errorCode: frame.error_code,
            error: frame.error,
          }
        : undefined,
    { signal, cancelOnAbort: true },
  );
}

export function callExecdVfsGrep(
  transport: ExecdUnaryTransport,
  request: {
    path: string;
    pattern: string;
    globs?: string[];
    typeGlobs?: string[];
    outputMode?: "files_with_matches" | "content" | "count";
    ignoreCase?: boolean;
    multiline?: boolean;
    onlyMatching?: boolean;
    beforeContext?: number;
    afterContext?: number;
    maxFileSizeBytes?: number;
    maxCandidates?: number;
  },
  signal?: AbortSignal,
): Promise<ExecdVfsGrepResponse | undefined> {
  return callExecdUnary<ExecdVfsGrepResponse>(
    transport,
    "vgrep",
    (id) => ({
      op: "vfs_grep",
      id,
      path: request.path,
      pattern: request.pattern,
      ...(request.globs && request.globs.length > 0 ? { globs: request.globs } : {}),
      ...(request.typeGlobs && request.typeGlobs.length > 0
        ? { type_globs: request.typeGlobs }
        : {}),
      ...(request.outputMode ? { output_mode: request.outputMode } : {}),
      ...(request.ignoreCase ? { ignore_case: true } : {}),
      ...(request.multiline ? { multiline: true } : {}),
      ...(request.onlyMatching ? { only_matching: true } : {}),
      ...(request.beforeContext ? { before_context: request.beforeContext } : {}),
      ...(request.afterContext ? { after_context: request.afterContext } : {}),
      ...(request.maxFileSizeBytes !== undefined
        ? { max_file_size_bytes: request.maxFileSizeBytes }
        : {}),
      ...(request.maxCandidates !== undefined ? { max_candidates: request.maxCandidates } : {}),
    }),
    (frame) =>
      frame.event === "vfs_grep_completed"
        ? {
            durationMs: frame.duration_ms,
            files: frame.files,
            entries: frame.entries,
            numMatches: frame.num_matches,
            partialIo: frame.partial_io,
            candidateLimited: frame.candidate_limited,
            errorCode: frame.error_code,
            error: frame.error,
          }
        : undefined,
    { signal, cancelOnAbort: true },
  );
}

export function callExecdStats(
  transport: ExecdUnaryTransport,
  signal?: AbortSignal,
): Promise<ExecdStatsSnapshot | undefined> {
  // 未拉起守护进程时直接返回 undefined，避免会话关闭或健康观测反向冷启动新子进程。
  if (!transport.isRunning()) return Promise.resolve(undefined);
  return callExecdUnary<ExecdStatsSnapshot>(
    transport,
    "stats",
    (id) => ({ op: "stats", id }),
    (frame) => (frame.event === "stats_completed" ? frame.stats : undefined),
    { signal },
  );
}

export function callExecdBatch(
  transport: ExecdUnaryTransport,
  params: ExecdBatchParams,
): Promise<ExecdBatchResponse | undefined> {
  return callExecdUnary<ExecdBatchResponse>(
    transport,
    "batch",
    (id) => ({
      op: "exec_batch",
      id,
      jobs: params.jobs,
      ...(params.cwd ? { cwd: params.cwd } : {}),
      ...(params.workspaceRoot ? { workspace_root: params.workspaceRoot } : {}),
      ...(params.extraReadRoots && params.extraReadRoots.length > 0
        ? { extra_read_roots: [...params.extraReadRoots] }
        : {}),
      ...(params.env ? { env: params.env } : {}),
      ...(params.defaultTimeoutMs !== undefined
        ? { default_timeout_ms: params.defaultTimeoutMs }
        : {}),
      ...(params.maxTotalInlineBytes !== undefined
        ? { max_total_inline_bytes: params.maxTotalInlineBytes }
        : {}),
      ...(params.failFast ? { fail_fast: true } : {}),
      ...(params.shellProgram ? { shell_program: params.shellProgram } : {}),
      ...(params.shellDialect ? { shell_dialect: params.shellDialect } : {}),
    }),
    (frame) =>
      frame.event === "batch_completed" &&
      Array.isArray(frame.results) &&
      frame.results.every(
        (job) =>
          job &&
          typeof job.skipped === "boolean" &&
          (job.skipped ? !job.outcome : isExecdOutcome(job.outcome)),
      )
        ? { durationMs: frame.duration_ms, results: frame.results }
        : undefined,
    { signal: params.signal, cancelOnAbort: true, executionBatch: true },
  );
}

export async function callExecdInvalidate(
  transport: ExecdUnaryTransport,
  paths: readonly string[],
): Promise<void> {
  if (transport.isUnavailable() || paths.length === 0 || !transport.isRunning()) return;
  const id = transport.nextId("inv");
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      transport.deletePending(id);
      resolve();
    }, 250);
    timer.unref?.();
    const cleanup = () => clearTimeout(timer);
    transport.registerPending(id, {
      cleanup,
      onDisconnect: () => resolve(),
      onFrame: (frame) => {
        if (frame.event === "invalidate_ack" || frame.event === "protocol_error") {
          transport.deletePending(id);
          cleanup();
          resolve();
        }
      },
    });
    if (!transport.sendFrame({ op: "invalidate", id, paths: [...paths] })) {
      transport.deletePending(id);
      cleanup();
      resolve();
    }
  });
}
