import { join } from "node:path";
import type {
  ExecutionFailure,
  ExecutionFailureType,
  ExecutionRequest,
  ExecutionResult,
  ExecutionStreamResult,
} from "@lcode/contracts";
import type { NetworkEgressEnvPolicy } from "../network/subprocess-env.js";
import { applyBashSourcesToExecutionRequest } from "./bash-startup-script.js";
import { buildExecutionEnv, resolveExecutionCommand } from "./execution-command.js";
import {
  DEFAULT_INLINE_OUTPUT_BYTES,
  DEFAULT_MAX_PERSISTED_OUTPUT_BYTES,
  isBashMergedOutputRequest,
  sanitizePathSegment,
} from "./execution-utils.js";
import {
  type ShellInitSnapshotManager,
  revalidateShellInitSnapshotForExecution,
  supportsShellInitSnapshot,
} from "./shell-init-snapshot.js";
import type {
  ExecdCommandSpec,
  ExecdEnvOverlay,
  ExecdOutcome,
  ExecdOutputLimitSpec,
} from "./execd-protocol.types.js";

const PRELUDE_SENTINEL = "__LCODE_EXECD_PRELUDE_SENTINEL__";

export async function prepareExecdExternalShellOptions(
  request: ExecutionRequest,
  context: {
    network?: NetworkEgressEnvPolicy;
    outputRootDir: string;
    platform: NodeJS.Platform;
    processEnv: NodeJS.ProcessEnv;
    shellInitSnapshots: ShellInitSnapshotManager;
  },
): Promise<{ externalPrelude?: string; loginShell?: boolean } | undefined> {
  if (request.command.mode !== "shell" || request.command.shellProfile !== "posix-bash") {
    return undefined;
  }
  const env = buildExecutionEnv(request.env, {
    network: context.network,
    platform: context.platform,
    processEnv: context.processEnv,
  });
  const resolved = resolveExecutionCommand(request.command, {
    cwd: request.cwd,
    env,
    platform: context.platform,
  });
  const snapshotEnv = resolved.envOverlay ? { ...env, ...resolved.envOverlay } : env;
  const useSnapshot = resolved.shell === false && supportsShellInitSnapshot(resolved.cwdDialect);
  const snapshot = useSnapshot
    ? await revalidateShellInitSnapshotForExecution(
        await context.shellInitSnapshots.getOrCreate({
          env: snapshotEnv,
          rootDir: context.outputRootDir,
          shellDialect: resolved.cwdDialect,
          shellPath: resolved.file,
        }),
      )
    : undefined;
  const sessionId = sanitizePathSegment(String(request.trace?.sessionId ?? "unknown-session"));
  const withSources = applyBashSourcesToExecutionRequest(
    { ...request, command: { ...request.command, command: PRELUDE_SENTINEL } },
    {
      leadingSources: snapshot
        ? [{ optional: true, path: snapshot.path, shellPath: snapshot.shellPath }]
        : [],
      rootDir: context.outputRootDir,
      sessionId,
      shellDialect: resolved.cwdDialect,
    },
  );
  const wrapped = withSources.command.mode === "shell" ? withSources.command.command : "";
  const sentinelIdx = wrapped.lastIndexOf(PRELUDE_SENTINEL);
  const externalPrelude = sentinelIdx > 0 ? wrapped.slice(0, sentinelIdx).trimEnd() : undefined;
  const loginShell = useSnapshot && !snapshot;
  return externalPrelude || loginShell ? { externalPrelude, loginShell } : undefined;
}

export function toExecdCommand(
  request: ExecutionRequest,
  shellOptions?: { externalPrelude?: string; loginShell?: boolean },
): ExecdCommandSpec {
  if (request.command.mode === "argv") {
    return {
      mode: "argv",
      file: request.command.file,
      args: request.command.args ?? [],
    };
  }
  return {
    mode: "shell",
    command: request.command.command,
    ...(typeof request.command.shell === "string"
      ? { shell_program: request.command.shell }
      : request.command.shellOverride?.path
        ? { shell_program: request.command.shellOverride.path }
        : {}),
    ...(request.command.shellOverride?.dialect
      ? { shell_dialect: request.command.shellOverride.dialect }
      : {}),
    capture_cwd: request.captureCwdAfterSuccess === true,
    ...(shellOptions?.externalPrelude ? { external_prelude: shellOptions.externalPrelude } : {}),
    ...(shellOptions?.loginShell ? { login_shell: true } : {}),
  };
}

export function toExecdEnv(
  request: ExecutionRequest,
  envContext: {
    network?: NetworkEgressEnvPolicy;
    platform: NodeJS.Platform;
    processEnv: NodeJS.ProcessEnv;
  },
): ExecdEnvOverlay | undefined {
  if (!request.env) return undefined;
  if (request.env.base === "empty") {
    const fullEmptyEnv = buildExecutionEnv(request.env, envContext);
    const set: Record<string, string> = {};
    for (const [k, v] of Object.entries(fullEmptyEnv)) {
      if (v !== undefined) set[k] = v;
    }
    return { base: "empty", set };
  }
  return {
    base: "inherit",
    ...(request.env.set ? { set: request.env.set } : {}),
    ...(request.env.unset ? { unset: request.env.unset } : {}),
  };
}

export function toExecdOutputLimit(
  request: ExecutionRequest,
  outputRootDir: string,
  options?: { forcePersistPaths?: boolean; idSegment?: string },
): ExecdOutputLimitSpec {
  const maxInline = request.outputLimit?.maxInlineBytes ?? DEFAULT_INLINE_OUTPUT_BYTES;
  const mergeStderr = isBashMergedOutputRequest(request);
  // 原因：Bash shell 命令（cargo/pnpm/curl/vitest）常吐出成千上万字节同行 '\r' 进度刷新帧，
  // 在 StreamCollector 侧流式压缩裸 '\r' 覆盖（保留 '\r\n'），避免虚占 30KB 内联预算；argv（如 Git）保持原样。
  const compactProgressCr = request.command.mode === "shell";
  const persistMode = request.outputLimit?.persistOutput ?? "none";
  if (persistMode === "none" && !options?.forcePersistPaths) {
    return {
      max_inline_bytes: maxInline,
      ...(mergeStderr ? { merge_stderr_into_stdout: true } : {}),
      ...(compactProgressCr ? { compact_progress_cr: true } : {}),
    };
  }
  const sessionSeg = sanitizePathSegment(String(request.trace?.sessionId ?? "default-session"));
  const idSeg = options?.idSegment ?? crypto.randomUUID();
  const baseDir = join(outputRootDir, sessionSeg);
  return {
    max_inline_bytes: maxInline,
    persisted_stdout_path: join(baseDir, `${idSeg}.stdout.log`),
    ...(mergeStderr ? {} : { persisted_stderr_path: join(baseDir, `${idSeg}.stderr.log`) }),
    max_persisted_bytes:
      request.outputLimit?.maxPersistedBytes ?? DEFAULT_MAX_PERSISTED_OUTPUT_BYTES,
    kill_on_persisted_limit: request.outputLimit?.killProcessOnPersistedLimit === true,
    ...(mergeStderr ? { merge_stderr_into_stdout: true } : {}),
    ...(compactProgressCr ? { compact_progress_cr: true } : {}),
  };
}

export function toExecutionResultFromExecd(
  request: ExecutionRequest,
  outcome: ExecdOutcome,
  startedAt: Date,
): ExecutionResult {
  const completedAt = new Date(startedAt.getTime() + Math.max(0, outcome.duration_ms));
  const rawStdout: ExecutionStreamResult = {
    text: outcome.stdout.text,
    bytes: outcome.stdout.bytes,
    truncated: outcome.stdout.truncated,
    ...(outcome.stdout.artifact_path ? { artifactPath: outcome.stdout.artifact_path } : {}),
    ...(outcome.stdout.artifact_bytes !== undefined
      ? { artifactBytes: outcome.stdout.artifact_bytes }
      : {}),
  };
  const rawStderr: ExecutionStreamResult = {
    text: outcome.stderr.text,
    bytes: outcome.stderr.bytes,
    truncated: outcome.stderr.truncated,
    ...(outcome.stderr.artifact_path ? { artifactPath: outcome.stderr.artifact_path } : {}),
    ...(outcome.stderr.artifact_bytes !== undefined
      ? { artifactBytes: outcome.stderr.artifact_bytes }
      : {}),
  };

  const mergeStderrIntoStdout = isBashMergedOutputRequest(request);
  const stdout: ExecutionStreamResult =
    mergeStderrIntoStdout && rawStderr.bytes > 0
      ? mergeBashStreams(rawStdout, rawStderr, request)
      : rawStdout;
  const stderr: ExecutionStreamResult = mergeStderrIntoStdout
    ? { text: "", bytes: 0, truncated: false }
    : rawStderr;

  const error: ExecutionFailure | undefined = outcome.error_message
    ? {
        type: (outcome.error_type as ExecutionFailureType | undefined) ?? "unknown",
        message: outcome.error_message,
      }
    : undefined;

  return {
    status: outcome.status,
    exitCode: outcome.exit_code,
    signal: outcome.signal,
    stdout,
    stderr,
    durationMs: outcome.duration_ms,
    timedOut: outcome.timed_out,
    cancelled: outcome.cancelled,
    startedAt,
    completedAt,
    pid: outcome.pid,
    engine: outcome.engine === "builtin" ? "execd-builtin" : "execd-external",
    ...(error ? { error } : {}),
    ...(outcome.resolved_cwd ? { resolvedCwd: outcome.resolved_cwd } : {}),
  };
}

function mergeBashStreams(
  out: ExecutionStreamResult,
  err: ExecutionStreamResult,
  request: ExecutionRequest,
): ExecutionStreamResult {
  const maxInline = request.outputLimit?.maxInlineBytes ?? DEFAULT_INLINE_OUTPUT_BYTES;
  const sep = out.text.length > 0 && !out.text.endsWith("\n") && err.text.length > 0 ? "\n" : "";
  const combined = `${out.text}${sep}${err.text}`;
  const combinedBuf = Buffer.from(combined, "utf8");
  const truncated = out.truncated || err.truncated || combinedBuf.byteLength > maxInline;
  const text =
    combinedBuf.byteLength > maxInline
      ? combinedBuf.subarray(0, maxInline).toString("utf8")
      : combined;
  return {
    text,
    bytes: out.bytes + err.bytes,
    truncated,
    ...(out.artifactPath
      ? { artifactPath: out.artifactPath, artifactBytes: out.artifactBytes }
      : err.artifactPath
        ? { artifactPath: err.artifactPath, artifactBytes: err.artifactBytes }
        : {}),
  };
}
