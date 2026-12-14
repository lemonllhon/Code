import type { BackgroundBashOutputResult } from "@lcode/shared";
// ============================================================
// Execution Port - subprocess execution boundary
// ============================================================

import type { ExecutionContext, TraceContext } from "../tracing/tracer.js";
import type {
  EmbeddedSearchArgv0DispatchBackend,
  EmbeddedSearchBackend,
  EmbeddedSearchInternalCliBackend,
  EmbeddedSearchNativeBinariesBackend,
  ExecutionBatchJobOutcome,
  ExecutionBatchJobSpec,
  ExecutionBatchRequest,
  ExecutionBatchResult,
  ExecutionDaemonStats,
  ExecutionEmbeddedSearchPrelude,
  ExecutionOutlineRequest,
  ExecutionOutlineResult,
  ExecutionOutlineSymbol,
  ExecutionSymbolSearchRequest,
  ExecutionSymbolSearchResult,
  ExecutionVfsGlobRequest,
  ExecutionVfsGlobResult,
  ExecutionVfsGrepEntry,
  ExecutionVfsGrepRequest,
  ExecutionVfsGrepResult,
  ExecutionVfsGrepSubmatch,
  ExecutionWorkspaceSymbolHit,
  ProjectEnvironmentResolverPort,
  ProjectExecutionContext,
} from "./execution-native.types.js";

export type {
  EmbeddedSearchArgv0DispatchBackend,
  EmbeddedSearchBackend,
  EmbeddedSearchInternalCliBackend,
  EmbeddedSearchNativeBinariesBackend,
  ExecutionBatchJobOutcome,
  ExecutionBatchJobSpec,
  ExecutionBatchRequest,
  ExecutionBatchResult,
  ExecutionDaemonStats,
  ExecutionEmbeddedSearchPrelude,
  ExecutionOutlineRequest,
  ExecutionOutlineResult,
  ExecutionOutlineSymbol,
  ExecutionSymbolSearchRequest,
  ExecutionSymbolSearchResult,
  ExecutionVfsGlobRequest,
  ExecutionVfsGlobResult,
  ExecutionVfsGrepEntry,
  ExecutionVfsGrepRequest,
  ExecutionVfsGrepResult,
  ExecutionVfsGrepSubmatch,
  ExecutionWorkspaceSymbolHit,
  ProjectEnvironmentResolverPort,
  ProjectExecutionContext,
};

export type ExecutionCommand =
  | {
      mode: "argv";
      file: string;
      args?: string[];
    }
  | {
      mode: "shell";
      command: string;
      shell?: true | string;
      /**
       * Internal Bash tool shell selection profile. This must not be exposed through hooks,
       * user config, or generic shell execution.
       */
      shellProfile?: "posix-bash";
      /**
       * LCode runtime-provided Bash shell selection. Current consumers must only use
       * this when shellProfile === "posix-bash"; generic shell execution must ignore it.
       */
      shellOverride?: ExecutionShellSelection;
    };

export type ExecutionShellDialect =
  | "cmd"
  | "posix"
  | "git-bash"
  | "powershell"
  | "fish"
  | "sh"
  | "nushell"
  | "custom";

export type ExecutionShellSource = "auto-detected" | "user-config" | "legacy-fallback";

export interface ExecutionShellDisplay {
  /**
   * Stable provider-visible shell name. Never include absolute paths here.
   * Examples: "bash", "zsh", "Git Bash", "CMD", "PowerShell 7", "system shell".
   */
  name: string;
}

export interface ExecutionShellSelection {
  /** Stable id from UI/settings or resolver-generated auto id. */
  id?: string;
  /** Human-readable diagnostic label. This can include more detail than display.name. */
  label?: string;
  /** Executable path when LCode resolved a concrete shell. Omitted for legacy shell fallback. */
  path?: string;
  /** Shell syntax and cwd capture wrapper semantics. */
  dialect: ExecutionShellDialect | "legacy-shell";
  /** Why this selection exists. */
  source: ExecutionShellSource;
  /** Provider-visible stable name. */
  display: ExecutionShellDisplay;
}

export type ExecutionShellOverride = ExecutionShellSelection;

export type ExecutionEnvBase = "inherit" | "empty";

export interface ExecutionEnvOverlay {
  base?: ExecutionEnvBase;
  set?: Record<string, string>;
  unset?: string[];
}

export interface ExecutionSandboxPolicy {
  enabled: boolean;
  profile?: string;
  dangerouslyDisableSandbox?: boolean;
  metadata?: Record<string, unknown>;
}

export interface ExecutionOutputLimit {
  maxInlineBytes?: number;
  maxBufferBytes?: number;
  /**
   * Controls whether stdout/stderr should be persisted to execution output files.
   * 通用执行的 on_truncate 在 inline 截断后开始写盘；Bash 从 spawn 起直接写盘，
   * 此选项只控制结算后的文件保留。
   */
  persistOutput?: "none" | "on_truncate" | "always";
  /** 通用执行为每路写盘硬上限；Bash 为合并文件的软阈值，每 5 秒检查，严格超出后终止。 */
  maxPersistedBytes?: number;
  /** 通用 pipe 执行的 artifact 上限；Bash 直写保留完整文件，不使用此上限。 */
  maxArtifactBytes?: number;
  /**
   * Stop the process tree when a persisted stream reaches maxPersistedBytes.
   * 仅控制通用 collector 执行。Bash 的文件软阈值在前后台都生效，不受此开关影响。
   */
  killProcessOnPersistedLimit?: boolean;
}

export interface ExecutionRequest {
  command: ExecutionCommand;
  /** Normalized absolute cwd. Bash resolves omitted or relative cwd values from the session cwd. */
  cwd?: string;
  /**
   * Effective workspace boundary for this execution (e.g. target member root in multi-directory
   * collaboration projects). Falls back to the adapter's default session workspaceRoot when omitted.
   */
  workspaceRoot?: string;
  /**
   * Internal Bash prelude used by the Bash tool only. This must never be accepted from
   * user hooks or generic command runners.
   */
  bashPrelude?: ExecutionEmbeddedSearchPrelude;
  /**
   * Internal state capture. Defaults to false and must only be enabled by the Bash tool for
   * foreground executions. This must not be used for hooks or generic shell commands.
   */
  captureCwdAfterSuccess?: boolean;
  /**
   * Internal runtime hint: true ONLY when POSIX AST analysis or a fixed read-only command
   * proves the invocation cannot mutate workspace files, Git worktree/index state, or dependencies.
   * Callers must omit or set false whenever side effects cannot be ruled out.
   */
  readOnly?: boolean;
  /**
   * Internal Bash fast-path hint: true when POSIX AST analysis proves a foreground command is
   * strictly read-only and does not rely on directory-search shell functions.
   */
  fastForegroundEligible?: boolean;
  /**
   * Internal Bash daemon lifecycle hint: true for ordinary foreground Bash tool invocations
   * on daemon-supported shells, allowing lcode-execd to run Tier-0 builtins and Tier-1 external
   * processes with external_prelude, merged streams, and native auto_on_timeout promotion.
   */
  daemonLifecycleEligible?: boolean;
  env?: ExecutionEnvOverlay;
  stdin?: string | Uint8Array;
  timeoutMs?: number;
  outputLimit?: ExecutionOutputLimit;
  sandbox?: ExecutionSandboxPolicy;
  trace?: TraceContext;
}

export type ExecutionStatus = "completed" | "failed" | "timed_out" | "cancelled" | "spawn_error";

export type ExecutionEngineKind = "execd-builtin" | "execd-external" | "node";

export type ExecutionFailureType =
  | "outcome_unknown"
  | "spawn_error"
  | "timeout"
  | "cancelled"
  | "sandbox_violation"
  | "output_limit"
  | "unknown";

export interface ExecutionFailure {
  type: ExecutionFailureType;
  message: string;
  cause?: unknown;
}

export function unknownExecutionResult(requestId: string, startedAt: Date): ExecutionResult {
  const completedAt = new Date();
  return {
    status: "failed",
    startedAt,
    completedAt,
    durationMs: Math.max(0, completedAt.getTime() - startedAt.getTime()),
    stdout: { text: "", bytes: 0, truncated: false },
    stderr: { text: "", bytes: 0, truncated: false },
    timedOut: false,
    cancelled: false,
    error: {
      type: "outcome_unknown",
      message: `outcome_unknown (${requestId}): Execution may have taken effect. Inspect the target before retrying.`,
    },
  };
}

export interface ExecutionStreamResult {
  text: string;
  bytes: number;
  truncated: boolean;
  artifactPath?: string;
  artifactBytes?: number;
  artifactTruncated?: boolean;
}

export interface ExecutionResult {
  status: ExecutionStatus;
  exitCode?: number;
  signal?: string;
  stdout: ExecutionStreamResult;
  stderr: ExecutionStreamResult;
  durationMs: number;
  timedOut: boolean;
  cancelled: boolean;
  startedAt: Date;
  completedAt: Date;
  pid?: number;
  error?: ExecutionFailure;
  /** Execution backend that fulfilled this request, for deterministic local perf telemetry. */
  engine?: ExecutionEngineKind;
  /** Internal runtime state captured after a successful command; never provider-visible output. */
  resolvedCwd?: string;
}

/** 单次有界尾读计算的 Bash 进度，不持有完整命令输出。 */
export interface ExecutionOutputPreview {
  text: string;
  fullText: string;
  totalLines: number;
  totalBytes: number;
  linesEstimated: boolean;
}

/** Bash 只发送 started/progress/completed/failed；逐 chunk 输出事件仅用于 pipe 执行。 */
export type ExecutionEvent =
  | {
      type: "started";
      pid?: number;
      timestamp: Date;
    }
  | {
      type: "stdout" | "stderr";
      chunk: Uint8Array;
      text: string;
      timestamp: Date;
    }
  | {
      type: "progress";
      elapsedMs: number;
      pid?: number;
      stdoutBytes: number;
      stderrBytes: number;
      outputPreview?: ExecutionOutputPreview;
      stdoutTail?: string;
      stderrTail?: string;
      timestamp: Date;
    }
  | {
      type: "completed";
      result: ExecutionResult;
      timestamp: Date;
    }
  | {
      type: "failed";
      error: ExecutionFailure;
      timestamp: Date;
    };

export interface ExecutionRunOptions {
  signal?: AbortSignal;
  onEvent?: (event: ExecutionEvent) => void | Promise<void>;
  context?: ExecutionContext;
}

export type BackgroundExecutionStatus = "running" | ExecutionStatus;

export interface BackgroundExecutionStartResult {
  taskId: string;
  status: "running";
  startedAt: Date;
  pid?: number;
  outputPath?: string;
  stderrPersistedOutputPath?: string;
  stdoutPersistedOutputPath?: string;
}

export interface BackgroundExecutionSnapshot {
  taskId: string;
  status: BackgroundExecutionStatus;
  startedAt: Date;
  completedAt?: Date;
  pid?: number;
  stderrBytes?: number;
  stderrTail?: string;
  stdoutBytes?: number;
  stdoutTail?: string;
  outputPath?: string;
  stderrPersistedOutputPath?: string;
  stdoutPersistedOutputPath?: string;
  result?: ExecutionResult;
  error?: ExecutionFailure;
}

export type BashBackgroundLifecycleMode = "explicit" | "auto_on_timeout";
export type BashBackgroundLifecycleResult =
  | { kind: "foreground"; result: ExecutionResult }
  | { kind: "backgrounded"; task: BackgroundExecutionStartResult };

export interface ExecutionPort {
  run(request: ExecutionRequest, options?: ExecutionRunOptions): Promise<ExecutionResult>;
  /** 后台 Bash 与前台执行共用环境解析及关闭屏障，包装端口必须保留此能力。 */
  runBashWithBackgroundLifecycle?(
    request: ExecutionRequest,
    lifecycle: { mode: BashBackgroundLifecycleMode },
    options?: ExecutionRunOptions,
  ): Promise<BashBackgroundLifecycleResult>;
  start?(
    request: ExecutionRequest,
    options?: ExecutionRunOptions,
  ): Promise<BackgroundExecutionStartResult>;
  getBackgroundTask?(taskId: string): Promise<BackgroundExecutionSnapshot | undefined>;
  /** Wait for the underlying process to settle, including after cancellation was requested. */
  waitForBackgroundTask?(
    taskId: string,
    options?: { signal?: AbortSignal },
  ): Promise<BackgroundExecutionSnapshot | undefined>;
  /** 只读已登记的后台 Bash，固定读取文件尾部 8 KiB。 */
  readBackgroundBashOutput?(taskId: string, sessionId: string): Promise<BackgroundBashOutputResult>;
  cancelBackgroundTask?(taskId: string): Promise<BackgroundExecutionSnapshot | undefined>;
  /** 同步写穿透缓存失效通知，保证 Edit/Write 后 0 ms 无脏读。 */
  invalidatePaths?(paths: readonly string[]): Promise<void>;
  /** 原生单帧 DAG 批量执行；不可用时返回 undefined 由上层回退逐任务并发 run()。 */
  runBatch?(
    request: ExecutionBatchRequest,
    options?: { signal?: AbortSignal },
  ): Promise<ExecutionBatchResult | undefined>;
  /** 原生零子进程符号骨架提取；不可用时返回 undefined 由上层回退。 */
  extractOutline?(
    request: ExecutionOutlineRequest,
    options?: { signal?: AbortSignal },
  ): Promise<ExecutionOutlineResult | undefined>;
  /** 基于 VFS 缓存的跨目录/工作区零子进程符号定义检索；不可用时返回 undefined 回退。 */
  searchSymbols?(
    request: ExecutionSymbolSearchRequest,
    options?: { signal?: AbortSignal },
  ): Promise<ExecutionSymbolSearchResult | undefined>;
  /** 基于 VFS 缓存的零子进程 Glob 文件树检索；不可用时返回 undefined 回退 ripgrep。 */
  vfsGlob?(
    request: ExecutionVfsGlobRequest,
    options?: { signal?: AbortSignal },
  ): Promise<ExecutionVfsGlobResult | undefined>;
  /** 基于 VFS 缓存的零子进程 Grep 内容搜索；不可用时返回 undefined 回退 ripgrep。 */
  vfsGrep?(
    request: ExecutionVfsGrepRequest,
    options?: { signal?: AbortSignal },
  ): Promise<ExecutionVfsGrepResult | undefined>;
  /** 读取 lcode-execd 进程内 VFS 容量、缓存命中率与通道统计。 */
  getDaemonStats?(options?: { signal?: AbortSignal }): Promise<ExecutionDaemonStats | undefined>;
  close?(): Promise<void>;
}
