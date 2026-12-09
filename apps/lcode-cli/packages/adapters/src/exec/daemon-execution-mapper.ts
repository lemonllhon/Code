import { join } from "node:path";
import type {
  ExecutionFailure,
  ExecutionFailureType,
  ExecutionRequest,
  ExecutionResult,
  ExecutionStreamResult,
} from "@lcode/contracts";
import type { NetworkEgressEnvPolicy } from "../network/subprocess-env.js";
import { buildExecutionEnv } from "./execution-command.js";
import {
  DEFAULT_INLINE_OUTPUT_BYTES,
  DEFAULT_MAX_PERSISTED_OUTPUT_BYTES,
  isBashMergedOutputRequest,
  sanitizePathSegment,
} from "./execution-utils.js";
import type {
  ExecdCommandSpec,
  ExecdEnvOverlay,
  ExecdOutcome,
  ExecdOutputLimitSpec,
} from "./execd-protocol.types.js";

export function toExecdCommand(request: ExecutionRequest): ExecdCommandSpec {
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
): ExecdOutputLimitSpec {
  const maxInline = request.outputLimit?.maxInlineBytes ?? DEFAULT_INLINE_OUTPUT_BYTES;
  const persistMode = request.outputLimit?.persistOutput ?? "none";
  if (persistMode === "none") {
    return { max_inline_bytes: maxInline };
  }
  const sessionSeg = sanitizePathSegment(String(request.trace?.sessionId ?? "default-session"));
  const idSeg = crypto.randomUUID();
  const baseDir = join(outputRootDir, sessionSeg);
  return {
    max_inline_bytes: maxInline,
    persisted_stdout_path: join(baseDir, `${idSeg}.stdout.log`),
    persisted_stderr_path: join(baseDir, `${idSeg}.stderr.log`),
    max_persisted_bytes:
      request.outputLimit?.maxPersistedBytes ?? DEFAULT_MAX_PERSISTED_OUTPUT_BYTES,
    kill_on_persisted_limit: request.outputLimit?.killProcessOnPersistedLimit === true,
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
