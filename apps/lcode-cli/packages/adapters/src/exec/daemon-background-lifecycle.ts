import {
  unknownExecutionResult,
  type BackgroundExecutionSnapshot,
  type BashBackgroundLifecycleResult,
  type ExecutionRequest,
  type ExecutionResult,
  type ExecutionRunOptions,
} from "@lcode/contracts";
import { BACKGROUND_BASH_OUTPUT_MAX_BYTES, type BackgroundBashOutputResult } from "@lcode/shared";
import { readBashOutput } from "./bash-file-output.js";
import { createBashResourceTelemetry } from "./bash-resource-telemetry.js";
import {
  prepareExecdExternalShellOptions,
  toExecdCommand,
  toExecdEnv,
  toExecdOutputLimit,
  toExecutionResultFromExecd,
} from "./daemon-execution-mapper.js";
import type { ExecdClientTransport, ManagedExecdRun } from "./execd-lifecycle.types.js";
import {
  backgroundTaskSnapshot,
  type NodeExecutionAdapterOptions,
} from "./execution-adapter-types.js";
import {
  BASH_RUNTIME_OUTPUT_LIMIT_BYTES,
  DEFAULT_TIMEOUT_MS,
  isBashMergedOutputRequest,
} from "./execution-utils.js";
import { resolveLegacyExecutionOutputEncoding } from "./outputEncoding.js";
import { ShellInitSnapshotManager } from "./shell-init-snapshot.js";

interface DaemonBackgroundTaskRecord extends BackgroundExecutionSnapshot {
  readonly sessionId: string | undefined;
  readonly isBash: boolean;
  readonly handle: ManagedExecdRun;
  readonly completion: Promise<BackgroundExecutionSnapshot>;
  resolveCompletion: (snapshot: BackgroundExecutionSnapshot) => void;
}

export class DaemonBackgroundLifecycleManager {
  private readonly tasks = new Map<string, DaemonBackgroundTaskRecord>();
  private readonly shellInitSnapshots = new ShellInitSnapshotManager();
  private readonly legacyEncoding: string | null;

  constructor(
    private readonly client: ExecdClientTransport,
    private readonly outputRootDir: string,
    private readonly platform: NodeJS.Platform,
    private readonly processEnv: NodeJS.ProcessEnv,
    private readonly workspaceRoot: string | undefined,
    private readonly options: NodeExecutionAdapterOptions,
  ) {
    this.legacyEncoding = resolveLegacyExecutionOutputEncoding({
      platform: this.platform,
      processEnv: this.processEnv,
    });
  }

  hasTask(taskId: string): boolean {
    return this.tasks.has(taskId);
  }

  hasUnsettledTasks(): boolean {
    for (const r of this.tasks.values()) if (!r.result) return true;
    return false;
  }

  getBackgroundTask(taskId: string): BackgroundExecutionSnapshot | undefined {
    const record = this.tasks.get(taskId);
    return record ? backgroundTaskSnapshot(record) : undefined;
  }

  async waitForBackgroundTask(
    taskId: string,
    options: { signal?: AbortSignal } = {},
  ): Promise<BackgroundExecutionSnapshot | undefined> {
    const record = this.tasks.get(taskId);
    if (!record) return undefined;
    if (record.result || options.signal?.aborted) return backgroundTaskSnapshot(record);
    const signal = options.signal;
    if (!signal) return await record.completion;
    return await new Promise<BackgroundExecutionSnapshot>((resolve) => {
      const onAbort = () => resolve(backgroundTaskSnapshot(record));
      signal.addEventListener("abort", onAbort, { once: true });
      void record.completion.then((snap) => {
        signal.removeEventListener("abort", onAbort);
        resolve(snap);
      });
    });
  }

  async readBackgroundBashOutput(
    workId: string,
    sessionId: string,
  ): Promise<BackgroundBashOutputResult | undefined> {
    const record = this.tasks.get(workId);
    if (!record) return undefined;
    if (record.sessionId !== sessionId || !record.isBash || !record.outputPath) {
      return { kind: "unavailable", workId };
    }
    const snap = backgroundTaskSnapshot(record);
    const status = snap.result ? snap.status : "running";
    try {
      const out = await readBashOutput(
        record.outputPath,
        BACKGROUND_BASH_OUTPUT_MAX_BYTES,
        true,
        this.legacyEncoding,
      );
      return {
        kind: "output",
        workId,
        status,
        output: out.text,
        truncated: out.truncated,
        outputPath: record.outputPath,
      };
    } catch (error) {
      const code = error instanceof Error && "code" in error ? String(error.code) : undefined;
      if (code === "ENOENT" && (status === "running" || record.error?.type === "outcome_unknown")) {
        const output = record.stdoutTail ?? "";
        const truncated = (record.stdoutBytes ?? 0) > Buffer.byteLength(output);
        return { kind: "output", workId, status, output, truncated, outputPath: record.outputPath };
      }
      return { kind: "read_failed", workId, code };
    }
  }

  cancelBackgroundTask(taskId: string): BackgroundExecutionSnapshot | undefined {
    const record = this.tasks.get(taskId);
    if (!record) return undefined;
    if (record.status === "running") {
      record.handle.cancel();
    }
    return backgroundTaskSnapshot(record);
  }

  async close(): Promise<void> {
    for (const record of this.tasks.values()) {
      if (record.status === "running") {
        record.handle.cancel();
      }
    }
    await this.shellInitSnapshots.cleanup();
  }

  /**
   * 原因：旧实现因 lcode-execd 缺少 auto_on_timeout 后台晋升与外部 Shell prelude 注入，把所有非只读前台 Bash 锁死在 builtinOnly=true 并退回 Node；
   * 修复依据：先零开销尝试 Tier-0 内建；未命中且请求标记了 fastForegroundEligible / daemonLifecycleEligible 时，
   * 在 lcode-execd 上托管完整 Tier-1 执行并在前台预算到期时通过 promote_background 原地热落盘晋升后台。
   */
  async runAutoBackgroundLifecycle(
    request: ExecutionRequest,
    options: ExecutionRunOptions,
    tryTier0Builtin: () => Promise<ExecutionResult | undefined>,
  ): Promise<BashBackgroundLifecycleResult | undefined> {
    if (options.signal?.aborted) return undefined;
    if (!request.fastForegroundEligible) {
      const builtinRes = await tryTier0Builtin();
      if (builtinRes) return { kind: "foreground", result: builtinRes };
    }
    if (!request.fastForegroundEligible && !request.daemonLifecycleEligible) return undefined;

    const shellOptions = request.fastForegroundEligible
      ? undefined
      : await prepareExecdExternalShellOptions(request, {
          network: this.options.network,
          outputRootDir: this.outputRootDir,
          platform: this.platform,
          processEnv: this.processEnv,
          shellInitSnapshots: this.shellInitSnapshots,
        });
    if (options.signal?.aborted) return undefined;

    const taskId = `exec_${crypto.randomUUID()}`;
    const startedAt = new Date();
    const isBash = isBashMergedOutputRequest(request);
    const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const outputLimit = toExecdOutputLimit(
      {
        ...request,
        outputLimit: {
          ...request.outputLimit,
          maxPersistedBytes: BASH_RUNTIME_OUTPUT_LIMIT_BYTES,
          persistOutput: "on_truncate",
        },
      },
      this.outputRootDir,
      { forcePersistPaths: true, idSegment: taskId },
    );
    const outputPath = outputLimit.persisted_stdout_path;
    const stderrPath = outputLimit.persisted_stderr_path;
    const stdinB64 =
      request.stdin === undefined
        ? undefined
        : typeof request.stdin === "string"
          ? Buffer.from(request.stdin, "utf8").toString("base64")
          : Buffer.from(request.stdin).toString("base64");

    type State = "preparing" | "foreground" | "backgrounded" | "terminal";
    let state: State = "preparing";
    let timeoutTimer: NodeJS.Timeout | undefined;
    let resourceTelemetry: ReturnType<typeof createBashResourceTelemetry> | undefined;
    let resolveForegroundOrBg: (res: BashBackgroundLifecycleResult | undefined) => void = () => {};
    const outcomePromise = new Promise<BashBackgroundLifecycleResult | undefined>((resolve) => {
      resolveForegroundOrBg = resolve;
    });

    let resolveRecordCompletion: (snap: BackgroundExecutionSnapshot) => void = () => {};
    const recordCompletion = new Promise<BackgroundExecutionSnapshot>((resolve) => {
      resolveRecordCompletion = resolve;
    });

    const clearDeadline = () => {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
        timeoutTimer = undefined;
      }
    };

    const handle = this.client.startManagedRun({
      command: toExecdCommand(request, shellOptions),
      cwd: request.cwd,
      workspaceRoot: request.workspaceRoot ?? this.workspaceRoot,
      extraReadRoots: [this.outputRootDir],
      env: toExecdEnv(request, {
        network: this.options.network,
        platform: this.platform,
        processEnv: this.processEnv,
      }),
      stdinB64,
      timeoutMs: undefined,
      outputLimit,
      builtinOnly: false,
      killDescendantsOnExit: true,
      signal: options.signal,
      onStarted: (pid) => {
        record.pid = pid;
        if (pid !== undefined && isBash && this.options.onToolExecResource && !resourceTelemetry) {
          resourceTelemetry = createBashResourceTelemetry({
            platform: this.platform,
            processGroupId: pid,
            onComplete: this.options.onToolExecResource,
          });
        }
        if (state === "preparing") {
          state = "foreground";
          if (timeoutMs > 0) {
            timeoutTimer = setTimeout(commitBackground, timeoutMs);
            timeoutTimer.unref?.();
          }
        }
        if (state !== "backgrounded") {
          void options.onEvent?.({ type: "started", pid, timestamp: new Date() });
        }
      },
      onProgress: (prog) => {
        record.pid = prog.pid ?? record.pid;
        record.stdoutBytes = prog.stdoutBytes;
        record.stderrBytes = prog.stderrBytes;
        record.stdoutTail = prog.stdoutTail;
        record.stderrTail = prog.stderrTail;
        if (state === "backgrounded") return;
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

    const record: DaemonBackgroundTaskRecord = {
      taskId,
      sessionId: request.trace?.sessionId ? String(request.trace.sessionId) : undefined,
      isBash,
      startedAt,
      handle,
      outputPath,
      stdoutPersistedOutputPath: outputPath,
      stderrPersistedOutputPath: stderrPath,
      completion: recordCompletion,
      resolveCompletion: resolveRecordCompletion,
      status: "running",
    };

    const commitBackground = () => {
      if (state !== "foreground" || options.signal?.aborted) return;
      state = "backgrounded";
      clearDeadline();
      handle.detachAbort();
      handle.promoteBackground();
      this.tasks.set(taskId, record);
      resolveForegroundOrBg({
        kind: "backgrounded",
        task: {
          taskId,
          status: "running",
          startedAt,
          pid: record.pid,
          outputPath,
          stdoutPersistedOutputPath: outputPath,
          ...(stderrPath ? { stderrPersistedOutputPath: stderrPath } : {}),
        },
      });
    };

    void handle.completion.then((response) => {
      clearDeadline();
      if (!response || response.kind === "fallback_external") {
        resourceTelemetry?.finish("error");
        if (state === "backgrounded") {
          const failedRes: ExecutionResult = {
            status: "spawn_error",
            stdout: { text: "", bytes: 0, truncated: false },
            stderr: { text: "", bytes: 0, truncated: false },
            durationMs: Math.max(0, Date.now() - startedAt.getTime()),
            timedOut: false,
            cancelled: false,
            startedAt,
            completedAt: new Date(),
            engine: "execd-external",
            error: {
              type: "spawn_error",
              message: "lcode-execd disconnected during background task",
            },
          };
          this.finalizeRecord(record, failedRes);
          return;
        }
        state = "terminal";
        resolveForegroundOrBg(undefined);
        return;
      }

      const result =
        response.kind === "outcome_unknown"
          ? unknownExecutionResult(response.requestId, startedAt)
          : toExecutionResultFromExecd(request, response.outcome, startedAt);
      if (result.error?.type === "outcome_unknown") {
        result.pid = record.pid;
        result.stdout = {
          text: record.stdoutTail ?? "",
          bytes: record.stdoutBytes ?? 0,
          truncated: Boolean(record.stdoutBytes),
        };
        result.stderr = {
          text: record.stderrTail ?? "",
          bytes: record.stderrBytes ?? 0,
          truncated: Boolean(record.stderrBytes),
        };
      }
      resourceTelemetry?.finish(
        result.timedOut
          ? "timeout"
          : result.cancelled || result.signal
            ? "killed"
            : result.status === "spawn_error" || result.error?.type === "outcome_unknown"
              ? "error"
              : "completed",
      );

      if (state === "backgrounded") {
        this.finalizeRecord(record, result);
        return;
      }
      if (state === "terminal") return;
      state = "terminal";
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
        void options.onEvent?.({ type: "completed", result, timestamp: result.completedAt });
      }
      resolveForegroundOrBg({ kind: "foreground", result });
    });

    return await outcomePromise;
  }

  private finalizeRecord(record: DaemonBackgroundTaskRecord, result: ExecutionResult): void {
    record.status = result.status;
    record.completedAt = result.completedAt;
    record.pid = result.pid ?? record.pid;
    record.result = result;
    record.error = result.error;
    record.resolveCompletion(backgroundTaskSnapshot(record));
  }
}
