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
