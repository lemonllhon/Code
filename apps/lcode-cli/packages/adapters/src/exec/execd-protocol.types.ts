export interface ExecdEnvOverlay {
  base?: "inherit" | "empty";
  set?: Record<string, string>;
  unset?: string[];
}

export type ExecdCommandSpec =
  | {
      mode: "argv";
      file: string;
      args?: string[];
    }
  | {
      mode: "shell";
      command: string;
      shell_program?: string;
      shell_dialect?: string;
      capture_cwd?: boolean;
      external_prelude?: string;
      login_shell?: boolean;
    };

export interface ExecdOutputLimitSpec {
  max_inline_bytes?: number;
  persisted_stdout_path?: string;
  persisted_stderr_path?: string;
  max_persisted_bytes?: number;
  kill_on_persisted_limit?: boolean;
  merge_stderr_into_stdout?: boolean;
  compact_progress_cr?: boolean;
}

export interface ExecdBatchJobSpec {
  id: string;
  command: string;
  cwd?: string;
  after?: string[];
  timeout_ms?: number;
}

export type ExecdClientRequest =
  | { op: "ping"; id: string }
  | {
      op: "exec_run";
      id: string;
      command: ExecdCommandSpec;
      cwd?: string;
      workspace_root?: string;
      extra_read_roots?: string[];
      env?: ExecdEnvOverlay;
      stdin_b64?: string;
      timeout_ms?: number;
      output_limit?: ExecdOutputLimitSpec;
      force_external?: boolean;
      builtin_only?: boolean;
      kill_descendants_on_exit?: boolean;
    }
  | {
      op: "exec_batch";
      id: string;
      jobs: ExecdBatchJobSpec[];
      cwd?: string;
      workspace_root?: string;
      extra_read_roots?: string[];
      env?: ExecdEnvOverlay;
      default_timeout_ms?: number;
      max_total_inline_bytes?: number;
      fail_fast?: boolean;
      shell_program?: string;
      shell_dialect?: string;
    }
  | {
      op: "outline";
      id: string;
      path: string;
      workspace_root?: string;
      max_symbols?: number;
    }
  | {
      op: "search_symbols";
      id: string;
      path: string;
      query?: string;
      kind?: string;
      glob?: string;
      workspace_root?: string;
      max_symbols?: number;
    }
  | {
      op: "vfs_glob";
      id: string;
      path: string;
      patterns: string[];
      max_candidates?: number;
    }
  | {
      op: "vfs_grep";
      id: string;
      path: string;
      pattern: string;
      globs?: string[];
      type_globs?: string[];
      output_mode?: "files_with_matches" | "content" | "count";
      ignore_case?: boolean;
      multiline?: boolean;
      only_matching?: boolean;
      before_context?: number;
      after_context?: number;
      max_file_size_bytes?: number;
      max_candidates?: number;
    }
  | { op: "stats"; id: string }
  | {
      op: "invalidate";
      id: string;
      paths: string[];
    }
  | {
      op: "cancel";
      target_id: string;
    }
  | {
      op: "promote_background";
      target_id: string;
    }
  | {
      op: "shutdown";
      id: string;
    };

export interface ExecdStreamOutcome {
  text: string;
  bytes: number;
  truncated: boolean;
  artifact_path?: string;
  artifact_bytes?: number;
}

export type ExecdStatus = "completed" | "failed" | "timed_out" | "cancelled" | "spawn_error";

export interface ExecdOutcome {
  status: ExecdStatus;
  exit_code?: number;
  signal?: string;
  stdout: ExecdStreamOutcome;
  stderr: ExecdStreamOutcome;
  duration_ms: number;
  timed_out: boolean;
  cancelled: boolean;
  pid?: number;
  resolved_cwd?: string;
  engine: "builtin" | "external";
  error_type?: string;
  error_message?: string;
}

export interface ExecdBatchJobResult {
  id: string;
  command: string;
  skipped: boolean;
  outcome?: ExecdOutcome;
}

export interface ExecdOutlineSymbol {
  kind: string;
  name: string;
  signature: string;
  start_line: number;
  end_line: number;
}

export interface ExecdWorkspaceSymbolHit extends ExecdOutlineSymbol {
  file_path: string;
}

export interface ExecdVfsGrepSubmatch {
  text: string;
  start: number;
  end: number;
}

export interface ExecdVfsGrepEntry {
  path: string;
  line_number?: number;
  text?: string;
  matched?: boolean;
  count?: number;
  submatches?: ExecdVfsGrepSubmatch[];
}

export interface ExecdStatsSnapshot {
  host_memory_bytes: number;
  vfs_enabled: boolean;
  vfs_max_bytes: number;
  vfs_total_bytes: number;
  vfs_cached_files: number;
  vfs_cached_trees: number;
  vfs_max_trees: number;
  vfs_cached_outlines: number;
  vfs_max_outlines: number;
  vfs_generation: number;
  file_hits: number;
  file_misses: number;
  tree_hits: number;
  tree_misses: number;
  outline_hits: number;
  outline_misses: number;
  invalidations: number;
  builtin_runs: number;
  hybrid_prefix_runs: number;
  external_runs: number;
  batch_runs: number;
  outline_runs: number;
  symbol_search_runs: number;
  vfs_glob_runs: number;
  vfs_grep_runs: number;
}

export type ExecdServerFrame =
  | {
      event: "pong";
      id: string;
      protocol_version: number;
      version: string;
      pid: number;
      platform: string;
      cache_generation: number;
      cache_bytes: number;
      max_cache_bytes?: number;
    }
  | {
      event: "started";
      id: string;
      pid?: number;
    }
  | {
      event: "progress";
      id: string;
      elapsed_ms: number;
      pid?: number;
      stdout_bytes: number;
      stderr_bytes: number;
      stdout_tail: string;
      stderr_tail: string;
    }
  | {
      event: "completed";
      id: string;
      outcome: ExecdOutcome;
    }
  | {
      event: "batch_completed";
      id: string;
      duration_ms: number;
      results: ExecdBatchJobResult[];
    }
  | {
      event: "fallback_external";
      id: string;
    }
  | {
      event: "outline_completed";
      id: string;
      duration_ms: number;
      language: string;
      total_lines: number;
      symbols: ExecdOutlineSymbol[];
      error?: string;
    }
  | {
      event: "search_symbols_completed";
      id: string;
      duration_ms: number;
      scanned_files: number;
      truncated: boolean;
      symbols: ExecdWorkspaceSymbolHit[];
      error_code?: string;
      error?: string;
    }
  | {
      event: "vfs_glob_completed";
      id: string;
      duration_ms: number;
      files: string[];
      total_candidates: number;
      candidate_limited: boolean;
      error_code?: string;
      error?: string;
    }
  | {
      event: "vfs_grep_completed";
      id: string;
      duration_ms: number;
      files: string[];
      entries: ExecdVfsGrepEntry[];
      num_matches: number;
      partial_io?: boolean;
      candidate_limited: boolean;
      error_code?: string;
      error?: string;
    }
  | {
      event: "stats_completed";
      id: string;
      stats: ExecdStatsSnapshot;
    }
  | {
      event: "invalidate_ack";
      id: string;
      generation: number;
    }
  | {
      event: "shutdown_ack";
      id: string;
    }
  | {
      event: "protocol_error";
      id?: string;
      message: string;
    };

export interface ExecdRunParams {
  command: ExecdCommandSpec;
  cwd?: string;
  workspaceRoot?: string;
  extraReadRoots?: readonly string[];
  env?: ExecdEnvOverlay;
  stdinB64?: string;
  timeoutMs?: number;
  outputLimit?: ExecdOutputLimitSpec;
  forceExternal?: boolean;
  builtinOnly?: boolean;
  killDescendantsOnExit?: boolean;
  signal?: AbortSignal;
  onStarted?: (pid?: number) => void;
  onProgress?: (progress: {
    elapsedMs: number;
    pid?: number;
    stdoutBytes: number;
    stderrBytes: number;
    stdoutTail: string;
    stderrTail: string;
  }) => void;
}

export type ExecdRunResponse =
  | { kind: "completed"; outcome: ExecdOutcome }
  | { kind: "outcome_unknown"; requestId: string }
  | { kind: "fallback_external" };

export interface ManagedExecdRun {
  readonly id: string;
  readonly completion: Promise<ExecdRunResponse | undefined>;
  promoteBackground: () => void;
  cancel: () => void;
  detachAbort: () => void;
}

export interface ExecdBatchParams {
  jobs: ExecdBatchJobSpec[];
  cwd?: string;
  workspaceRoot?: string;
  extraReadRoots?: readonly string[];
  env?: ExecdEnvOverlay;
  defaultTimeoutMs?: number;
  maxTotalInlineBytes?: number;
  failFast?: boolean;
  shellProgram?: string;
  shellDialect?: string;
  signal?: AbortSignal;
}

export interface ExecdBatchResponse {
  durationMs: number;
  results: ExecdBatchJobResult[];
}

export interface ExecdOutlineResponse {
  durationMs: number;
  language: string;
  totalLines: number;
  symbols: ExecdOutlineSymbol[];
  error?: string;
}
