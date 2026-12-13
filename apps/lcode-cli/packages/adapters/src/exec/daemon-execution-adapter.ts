import { unknownExecutionResult } from "@lcode/contracts";
import type {
  BackgroundExecutionSnapshot,
  BackgroundExecutionStartResult,
  BashBackgroundLifecycleMode,
  BashBackgroundLifecycleResult,
  ExecutionBatchRequest,
  ExecutionBatchResult,
  ExecutionDaemonStats,
  ExecutionOutlineRequest,
  ExecutionOutlineResult,
  ExecutionPort,
  ExecutionRequest,
  ExecutionResult,
  ExecutionRunOptions,
  ExecutionSymbolSearchRequest,
  ExecutionSymbolSearchResult,
  ExecutionVfsGlobRequest,
  ExecutionVfsGlobResult,
  ExecutionVfsGrepRequest,
  ExecutionVfsGrepResult,
} from "@lcode/contracts";
import type { BackgroundBashOutputResult } from "@lcode/shared";
import { buildExecutionEnv } from "./execution-command.js";
import { DEFAULT_TIMEOUT_MS, resolveDefaultOutputRootDir } from "./execution-utils.js";
import type { NodeExecutionAdapterOptions } from "./execution-adapter-types.js";
import { createNodeExecutionAdapter } from "./node-execution-adapter.js";
import { resolveExecdBinaryPath } from "./execd-binary-resolver.js";
import { ExecdClient } from "./execd-client.js";
import type {
  ExecdClientTransport,
  ExecdLifecycleOwnerKind,
  ManagedExecdHandle,
} from "./execd-lifecycle.types.js";
import type { ExecdLeasePool } from "./execd-lease-pool.js";
import { DaemonBackgroundLifecycleManager } from "./daemon-background-lifecycle.js";
import {
  toExecdCommand,
  toExecdEnv,
  toExecdOutputLimit,
  toExecutionResultFromExecd,
} from "./daemon-execution-mapper.js";
import {
  createStandaloneExecdHandle,
  extractOutlineViaDaemon,
  getDaemonStatsViaDaemon,
  runBatchViaDaemon,
  searchSymbolsViaDaemon,
  vfsGlobViaDaemon,
  vfsGrepViaDaemon,
} from "./daemon-vfs-operations.js";

export interface DaemonExecutionAdapterOptions extends NodeExecutionAdapterOptions {
  execdBinaryPath?: string;
  fallbackPort?: ExecutionPort;
  workspaceRoot?: string;
  workspaceIdentity?: string;
  allowDevRepoFallback?: boolean;
  execdLeasePool?: ExecdLeasePool;
  ownerKind?: ExecdLifecycleOwnerKind;
  ownerId?: string;
  isolatedExecd?: boolean;
  isLifecycleProtected?: () => boolean;
}

export class DaemonExecutionAdapter implements ExecutionPort {
  private readonly fallback: ExecutionPort;
  private readonly client: ExecdClientTransport | undefined;
  private readonly standaloneHandle: ManagedExecdHandle | undefined;
  private readonly lifecycleManager: DaemonBackgroundLifecycleManager | undefined;
  private readonly outputRootDir: string;
  private readonly platform: NodeJS.Platform;
  private readonly processEnv: NodeJS.ProcessEnv;
  private readonly workspaceRoot: string | undefined;

  constructor(private readonly options: DaemonExecutionAdapterOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.processEnv = options.processEnv ?? process.env;
    this.workspaceRoot = options.workspaceRoot;
    this.outputRootDir = options.outputRootDir ?? resolveDefaultOutputRootDir(this.processEnv);
    this.fallback = options.fallbackPort ?? createNodeExecutionAdapter(options);

    const binaryPath = resolveExecdBinaryPath({
      execdBinaryPath: options.execdBinaryPath,
      platform: this.platform,
      processEnv: this.processEnv,
      allowDevRepoFallback: options.allowDevRepoFallback,
    });
    if (binaryPath) {
      const daemonBaseEnv = buildExecutionEnv(undefined, {
        network: options.network,
        platform: this.platform,
        processEnv: this.processEnv,
      });
      const workspaceKey =
        options.workspaceIdentity?.trim() || options.workspaceRoot || "__default__";
      if (options.execdLeasePool) {
        this.client = options.execdLeasePool.acquireLease({
          workspaceKey,
          binaryPath,
          spawnEnv: daemonBaseEnv,
          ownerKind: options.ownerKind,
          ownerId: options.ownerId,
          isolated: options.isolatedExecd,
          isProtected: options.isLifecycleProtected,
          hasUnsettledBackgroundTasks: () => this.hasUnsettledBackgroundTasks(),
        });
      } else {
        const directClient = new ExecdClient(binaryPath, daemonBaseEnv);
        this.client = directClient;
        this.standaloneHandle = createStandaloneExecdHandle({
          client: directClient,
          workspaceKey,
          ownerKind: options.ownerKind ?? "standalone",
          ownerId: options.ownerId ?? workspaceKey,
          isProtected: options.isLifecycleProtected,
          hasUnsettledBackgroundTasks: () => this.hasUnsettledBackgroundTasks(),
        });
      }
      this.lifecycleManager = new DaemonBackgroundLifecycleManager(
        this.client,
        this.outputRootDir,
        this.platform,
        this.processEnv,
        this.workspaceRoot,
        options,
      );
    }
  }

  hasUnsettledBackgroundTasks(): boolean {
    return this.lifecycleManager?.hasUnsettledTasks() ?? false;
  }

  getStandaloneManagedHandle(): ManagedExecdHandle | undefined {
    return this.standaloneHandle;
  }

  async run(
    request: ExecutionRequest,
    options: ExecutionRunOptions = {},
  ): Promise<ExecutionResult> {
    options.signal?.throwIfAborted();
    if (!this.client || !this.canAttemptDaemon(request)) {
      return await this.fallback.run(request, options);
    }
    const builtinOnly = Boolean(request.bashPrelude) && !request.fastForegroundEligible;
    const daemonResult = await this.tryRunViaDaemon(request, options, builtinOnly);
    if (daemonResult) return daemonResult;
    options.signal?.throwIfAborted();
    return await this.fallback.run(request, options);
  }

  async runBashWithBackgroundLifecycle(
    request: ExecutionRequest,
    lifecycle: { mode: BashBackgroundLifecycleMode },
    options: ExecutionRunOptions = {},
  ): Promise<BashBackgroundLifecycleResult> {
    options.signal?.throwIfAborted();
    if (lifecycle.mode === "explicit" || !this.fallback.runBashWithBackgroundLifecycle) {
      if (!this.fallback.runBashWithBackgroundLifecycle) {
        return { kind: "foreground", result: await this.run(request, options) };
      }
      return await this.fallback.runBashWithBackgroundLifecycle(request, lifecycle, options);
    }

    if (this.client && this.lifecycleManager && this.canAttemptDaemon(request)) {
      const daemonLifecycleRes = await this.lifecycleManager.runAutoBackgroundLifecycle(
        request,
        options,
        () => this.tryRunViaDaemon(request, options, true),
      );
      if (daemonLifecycleRes) {
        return daemonLifecycleRes;
      }
    }

    options.signal?.throwIfAborted();
    return await this.fallback.runBashWithBackgroundLifecycle(request, lifecycle, options);
  }

  async start(
    request: ExecutionRequest,
    options?: ExecutionRunOptions,
  ): Promise<BackgroundExecutionStartResult> {
    if (!this.fallback.start) {
      throw new Error("Background execution start is not supported");
    }
    return await this.fallback.start(request, options);
  }

  async getBackgroundTask(taskId: string): Promise<BackgroundExecutionSnapshot | undefined> {
    if (this.lifecycleManager?.hasTask(taskId)) {
      return this.lifecycleManager.getBackgroundTask(taskId);
    }
    return await this.fallback.getBackgroundTask?.(taskId);
  }

  async waitForBackgroundTask(
    taskId: string,
    options?: { signal?: AbortSignal },
  ): Promise<BackgroundExecutionSnapshot | undefined> {
    if (this.lifecycleManager?.hasTask(taskId)) {
      return await this.lifecycleManager.waitForBackgroundTask(taskId, options);
    }
    return await this.fallback.waitForBackgroundTask?.(taskId, options);
  }

  async readBackgroundBashOutput(
    taskId: string,
    sessionId: string,
  ): Promise<BackgroundBashOutputResult> {
    if (this.lifecycleManager?.hasTask(taskId)) {
      const res = await this.lifecycleManager.readBackgroundBashOutput(taskId, sessionId);
      if (res) return res;
    }
    if (!this.fallback.readBackgroundBashOutput) {
      return { kind: "unavailable", workId: taskId };
    }
    return await this.fallback.readBackgroundBashOutput(taskId, sessionId);
  }

  async cancelBackgroundTask(taskId: string): Promise<BackgroundExecutionSnapshot | undefined> {
    if (this.lifecycleManager?.hasTask(taskId)) {
      return this.lifecycleManager.cancelBackgroundTask(taskId);
    }
    return await this.fallback.cancelBackgroundTask?.(taskId);
  }

  async invalidatePaths(paths: readonly string[]): Promise<void> {
    if (!this.client || paths.length === 0) return;
    await this.client.invalidate(paths);
  }

  runBatch(
    request: ExecutionBatchRequest,
    options?: { signal?: AbortSignal },
  ): Promise<ExecutionBatchResult | undefined> {
    if (!this.client) return Promise.resolve(undefined);
    return runBatchViaDaemon(
      this.client,
      request,
      {
        defaultWorkspaceRoot: this.workspaceRoot,
        outputRootDir: this.outputRootDir,
        network: this.options.network,
        platform: this.platform,
        processEnv: this.processEnv,
      },
      options,
    );
  }

  extractOutline(
    request: ExecutionOutlineRequest,
    options?: { signal?: AbortSignal },
  ): Promise<ExecutionOutlineResult | undefined> {
    if (!this.client) return Promise.resolve(undefined);
    return extractOutlineViaDaemon(this.client, this.workspaceRoot, request, options);
  }

  searchSymbols(
    request: ExecutionSymbolSearchRequest,
    options?: { signal?: AbortSignal },
  ): Promise<ExecutionSymbolSearchResult | undefined> {
    if (!this.client) return Promise.resolve(undefined);
    return searchSymbolsViaDaemon(this.client, this.workspaceRoot, request, options);
  }

  vfsGlob(
    request: ExecutionVfsGlobRequest,
    options?: { signal?: AbortSignal },
  ): Promise<ExecutionVfsGlobResult | undefined> {
    if (!this.client) return Promise.resolve(undefined);
    return vfsGlobViaDaemon(this.client, request, options);
  }

  vfsGrep(
    request: ExecutionVfsGrepRequest,
    options?: { signal?: AbortSignal },
  ): Promise<ExecutionVfsGrepResult | undefined> {
    if (!this.client) return Promise.resolve(undefined);
    return vfsGrepViaDaemon(this.client, request, options);
  }

  getDaemonStats(options?: { signal?: AbortSignal }): Promise<ExecutionDaemonStats | undefined> {
    if (!this.client) return Promise.resolve(undefined);
    return getDaemonStatsViaDaemon(this.client, options);
  }

  async close(): Promise<void> {
    await Promise.allSettled([
      this.lifecycleManager?.close(),
      this.client?.close(),
      this.fallback.close?.(),
    ]);
  }

  private canAttemptDaemon(request: ExecutionRequest): boolean {
    if (request.sandbox?.profile) return false;
    if (request.outputLimit?.persistOutput === "always") return false;
    if (
      request.command.mode === "shell" &&
      request.command.shellOverride?.source === "user-config" &&
      request.command.shellOverride.path
    ) {
      return false;
    }
    return true;
  }

  private async tryRunViaDaemon(
    request: ExecutionRequest,
    options: ExecutionRunOptions,
    builtinOnly: boolean,
  ): Promise<ExecutionResult | undefined> {
    if (!this.client || options.signal?.aborted) return undefined;
    const startedAt = new Date();
    const command = toExecdCommand(request);
    const env = toExecdEnv(request, {
      network: this.options.network,
      platform: this.platform,
      processEnv: this.processEnv,
    });
    const outputLimit = toExecdOutputLimit(request, this.outputRootDir);
    const stdinB64 =
      request.stdin === undefined
        ? undefined
        : typeof request.stdin === "string"
          ? Buffer.from(request.stdin, "utf8").toString("base64")
          : Buffer.from(request.stdin).toString("base64");
    const rawTimeout = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const timeoutMs = rawTimeout > 0 ? rawTimeout : undefined;

    const response = await this.client.run({
      command,
      cwd: request.cwd,
      // 原因：多目录协作项目（projectMemberId）中单条 Bash 的 context.workspaceRoot 已切到目标成员目录；
      // 与 runBatch / extractOutline 对齐优先使用 request.workspaceRoot，使跨成员命令直接命中目标成员 VFS 边界。
      workspaceRoot: request.workspaceRoot ?? this.workspaceRoot,
      extraReadRoots: [this.outputRootDir],
      env,
      stdinB64,
      timeoutMs,
      outputLimit,
      builtinOnly,
      signal: options.signal,
      onStarted: (pid) => {
        void options.onEvent?.({ type: "started", pid, timestamp: new Date() });
      },
      onProgress: (prog) => {
        void options.onEvent?.({
          type: "progress",
          elapsedMs: prog.elapsedMs,
          pid: prog.pid,
          stdoutBytes: prog.stdoutBytes,
          stderrBytes: prog.stderrBytes,
          stdoutTail: prog.stdoutTail,
          stderrTail: prog.stderrTail,
          timestamp: new Date(),
        });
      },
    });

    if (!response || response.kind === "fallback_external") {
      return undefined;
    }

    const result =
      response.kind === "outcome_unknown"
        ? unknownExecutionResult(response.requestId, startedAt)
        : toExecutionResultFromExecd(request, response.outcome, startedAt);
    if (
      result.error &&
      (result.status === "spawn_error" || result.error.type === "outcome_unknown")
    ) {
      void options.onEvent?.({
        type: "failed",
        error: result.error,
        timestamp: result.completedAt,
      });
    } else {
      void options.onEvent?.({
        type: "completed",
        result,
        timestamp: result.completedAt,
      });
    }
    return result;
  }
}

export function createDaemonExecutionAdapter(
  options: DaemonExecutionAdapterOptions = {},
): ExecutionPort {
  return new DaemonExecutionAdapter(options);
}
