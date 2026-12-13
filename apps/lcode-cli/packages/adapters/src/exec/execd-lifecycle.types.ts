import type {
  ExecdBatchJobResult,
  ExecdBatchJobSpec,
  ExecdCommandSpec,
  ExecdEnvOverlay,
  ExecdOutlineSymbol,
  ExecdOutputLimitSpec,
  ExecdRunResponse,
  ExecdStatsSnapshot,
  ExecdWorkspaceSymbolHit,
  ExecdVfsGrepEntry,
} from "./execd-protocol.types.js";

export type { ExecdRunResponse };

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

export type ExecdLifecycleTier = "cold" | "active" | "trimmed" | "quiesced";

export type ExecdLifecycleOwnerKind = "session" | "project-native" | "workflow" | "standalone";

export interface ExecdPongResponse {
  protocolVersion: number;
  version: string;
  pid: number;
  platform: string;
  cacheGeneration: number;
  cacheBytes: number;
  maxCacheBytes: number;
  capabilities: string[];
  activeWorks: number;
  lingeringPipeReaders: number;
}

export interface ExecdTrimCacheParams {
  targetFileBytes: number;
  dropTrees?: boolean;
  dropOutlines?: boolean;
  stopWatchers?: boolean;
}

export interface ExecdTrimCacheResponse {
  freedFileBytes: number;
  remainingFileBytes: number;
  remainingFiles?: number;
  remainingTrees: number;
  remainingOutlines: number;
  activeWatchers: number;
  generation: number;
}

export type ExecdTryParkOutcome =
  | {
      status: "parked";
      generation: number;
      pid?: number;
      ackMs: number;
      closeMs: number;
      exitUnconfirmed: boolean;
      stats?: ExecdStatsSnapshot;
    }
  | { status: "rejected"; reason: string; activeWorks?: number; lingeringPipeReaders?: number }
  | { status: "skipped"; reason: string }
  | { status: "unsupported" };

export interface ExecdClientSnapshot {
  running: boolean;
  parking: boolean;
  closing: boolean;
  closed: boolean;
  circuitOpen: boolean;
  exitUnconfirmed: boolean;
  tier: ExecdLifecycleTier;
  generation: number;
  pid?: number;
  inFlightRequests: number;
  activitySeq: number;
  lastDemandStartMonoMs?: number;
  lastDemandEndMonoMs?: number;
  lastParkedAtMonoMs?: number;
  fastRewakeCount: number;
  lastKnownVfsBytes: number;
  lastKnownCachedFiles: number;
  lastKnownCachedTrees: number;
  lastKnownCachedOutlines: number;
  supportsTrimCache?: boolean;
  supportsTryPark?: boolean;
}

export type ExecdLifecycleEvent =
  | {
      type: "spawned";
      generation: number;
      pid: number;
      isRewake: boolean;
      parkedDurationMs?: number;
      fastRewake: boolean;
    }
  | {
      type: "trimmed";
      generation: number;
      pid?: number;
      tier: "trimmed" | "quiesced";
      freedFileBytes: number;
      remainingFileBytes: number;
      activeWatchers: number;
    }
  | {
      type: "parked";
      generation: number;
      pid?: number;
      idleMs: number;
      ackMs: number;
      closeMs: number;
      stats?: ExecdStatsSnapshot;
    }
  | {
      type: "park_rejected";
      generation: number;
      pid?: number;
      reason: string;
    }
  | {
      type: "exit_unconfirmed";
      generation: number;
      pid?: number;
      phase: "park" | "close";
    };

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

export interface ExecdClientTransport {
  isRunning(): boolean;
  isCircuitOpen(): boolean;
  run(params: ExecdRunParams): Promise<ExecdRunResponse | undefined>;
  startManagedRun(params: ExecdRunParams): ManagedExecdRun;
  batch(params: ExecdBatchParams): Promise<ExecdBatchResponse | undefined>;
  invalidate(paths: readonly string[]): Promise<void>;
  outline(
    request: { path: string; workspaceRoot?: string; maxSymbols?: number },
    signal?: AbortSignal,
  ): Promise<ExecdOutlineResponse | undefined>;
  searchSymbols(
    request: {
      path: string;
      query?: string;
      kind?: string;
      glob?: string;
      workspaceRoot?: string;
      maxSymbols?: number;
    },
    signal?: AbortSignal,
  ): Promise<ExecdSearchSymbolsResponse | undefined>;
  vfsGlob(
    request: { path: string; patterns: string[]; maxCandidates?: number },
    signal?: AbortSignal,
  ): Promise<ExecdVfsGlobResponse | undefined>;
  vfsGrep(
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
  ): Promise<ExecdVfsGrepResponse | undefined>;
  stats(signal?: AbortSignal): Promise<ExecdStatsSnapshot | undefined>;
  close(): Promise<void>;
}

export interface ManagedExecdHandle {
  readonly handleId: string;
  readonly workspaceKey: string;
  readonly ownerKind: ExecdLifecycleOwnerKind | "workspace-pool";
  readonly ownerId: string;
  readonly leaseCount: () => number;
  readonly isProtected: () => boolean;
  readonly hasUnsettledWork: () => boolean;
  readonly inspectSnapshot: () => ExecdClientSnapshot;
  readonly refreshStats?: (signal?: AbortSignal) => Promise<void>;
  readonly trimCache: (
    params: ExecdTrimCacheParams,
    signal?: AbortSignal,
  ) => Promise<ExecdTrimCacheResponse | "unsupported" | undefined>;
  readonly tryPark: (expected?: {
    generation?: number;
    activitySeq?: number;
    stillEligible?: () => boolean;
  }) => Promise<ExecdTryParkOutcome>;
}
