import { execFile as execFileCallback } from "node:child_process";
import { CuaHelperError } from "../broker-protocol.js";

export const PLUGIN_AUTHORITY_ENV = "LCODE_CUA_PLUGIN_AUTHORITY";
export const OFFICIAL_CUA_PLUGIN_ID = "computer-use@lcode-plugins-official";
export const DEFAULT_HEALTH_TIMEOUT_MS = 30_000;
export const DEFAULT_STARTUP_DEADLINE_MS = 1_000;
export const DEFAULT_PERMISSION_LAUNCH_TIMEOUT_MS = 10_000;
export const DEFAULT_HELPER_EXIT_TIMEOUT_MS = 5_000;
export const DEFAULT_HELPER_EXIT_POLL_INTERVAL_MS = 25;
export const PERMISSION_PREFLIGHT_LOG_MAX_BYTES = 16 * 1024;

const unavailableHosts = new WeakSet();

export function helperError(message, code = "helper_unavailable", details) {
  return new CuaHelperError(message, {
    code,
    ...(details === undefined ? {} : { details }),
  });
}

export function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function nonEmptyString(value, label) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw helperError(`${label} must be a non-empty string.`, "invalid_request");
  }
  return value.trim();
}

export function optionalPositiveInteger(value, label) {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw helperError(`${label} must be a positive safe integer.`, "invalid_request");
  }
  return value;
}

export function optionalNonNegativeInteger(value, label) {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || value < 0) {
    throw helperError(`${label} must be a non-negative safe integer.`, "invalid_request");
  }
  return value;
}

export function truthy(value) {
  return (
    typeof value === "string" && ["1", "true", "yes", "on"].includes(value.trim().toLowerCase())
  );
}

export function falsey(value) {
  return (
    typeof value === "string" && ["0", "false", "no", "off"].includes(value.trim().toLowerCase())
  );
}

export function stringifyError(error) {
  return error instanceof Error ? error.message : String(error);
}

export function log(options, level, message, details) {
  const logger = options?.logger;
  const method = logger?.[level];
  if (typeof method === "function") {
    try {
      method.call(logger, message, details);
    } catch {
      // 日志注入异常不得改变安装、权限或生命周期裁决。
    }
  }
}

export function execFileResult(file, args, options = {}) {
  return new Promise((resolvePromise, rejectPromise) => {
    execFileCallback(
      file,
      args,
      {
        encoding: "utf8",
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        ...options,
      },
      (error, stdout = "", stderr = "") => {
        if (error) {
          error.stdout = stdout;
          error.stderr = stderr;
          rejectPromise(error);
          return;
        }
        resolvePromise({ stdout, stderr });
      },
    );
  });
}

export function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

export async function defaultLaunchViaLaunchServices({ args, timeoutMs }) {
  await execFileResult("/usr/bin/open", args, { timeout: timeoutMs });
}

export function buildHelperProcessArgs(spec, launcherPid) {
  if (!isRecord(spec)) {
    throw helperError("Helper launch spec must be an object.", "invalid_request");
  }
  const socketPath = nonEmptyString(spec.socketPath, "Helper socketPath");
  const pipMode =
    typeof spec.pipMode === "string" && spec.pipMode.trim() ? spec.pipMode.trim() : undefined;
  // 根因：disabled 模式仍传 PiP socket 会被 Helper 严格参数校验拒绝，且泄露一个并不存在的 transport。
  const pipSocketPath =
    pipMode === "disabled" || spec.pipSocketPath === undefined
      ? undefined
      : nonEmptyString(spec.pipSocketPath, "Helper pipSocketPath");
  if (pipSocketPath === socketPath) {
    throw helperError("Helper broker and PiP sockets must be different.", "invalid_request");
  }
  const resolvedLauncherPid = optionalPositiveInteger(
    launcherPid ?? spec.launcherPid,
    "Helper launcherPid",
  );
  const args = ["--socket", socketPath];
  if (pipSocketPath) args.push("--pip-socket", pipSocketPath);
  if (resolvedLauncherPid !== undefined) args.push("--parent-pid", String(resolvedLauncherPid));
  if (typeof spec.exitLogPath === "string" && spec.exitLogPath.trim()) {
    args.push("--exit-log", spec.exitLogPath.trim());
  }
  if (pipMode) args.push("--pip-mode", pipMode);
  if (spec.permissionRequest === "accessibility" || spec.permissionRequest === "screen_recording") {
    args.push("--permission-request", spec.permissionRequest);
  }
  if (spec.permissionPreflight === "screen_recording") {
    args.push("--permission-preflight", "screen_recording");
  }
  return args;
}

export function buildHelperOpenArgs(spec, launcherPid) {
  if (!isRecord(spec)) {
    throw helperError("Helper launch spec must be an object.", "invalid_request");
  }
  const appPath = nonEmptyString(spec.appPath, "Helper appPath");
  return [
    "-n",
    ...(spec.waitForExit === true ? ["-W"] : []),
    appPath,
    "--args",
    ...buildHelperProcessArgs(spec, launcherPid),
  ];
}

export function isCuaLocalDevelopmentRuntime(env = process.env, compiledLocalDevelopmentRuntime) {
  const compiledGate =
    typeof compiledLocalDevelopmentRuntime === "boolean"
      ? compiledLocalDevelopmentRuntime
      : env.NODE_ENV !== "production";
  return compiledGate && env.LCODE_RUNTIME_ENV !== "production";
}

export async function waitForCuaHelperStartup(startup, deadlineMs = DEFAULT_STARTUP_DEADLINE_MS) {
  if (!Number.isFinite(deadlineMs) || deadlineMs <= 0) {
    throw helperError("Helper startup deadline must be positive.", "invalid_request");
  }
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(
      () =>
        reject(
          new CuaHelperError(
            `Computer Use Helper did not become ready within ${Math.floor(deadlineMs)}ms.`,
            { code: "caller_timeout", retryable: true },
          ),
        ),
      deadlineMs,
    );
  });
  try {
    return await Promise.race([Promise.resolve(startup), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export function isScreenCaptureProbeSuccess(probe) {
  return isRecord(probe) && probe.ok === true;
}

export function markCuaProductHelperAgentEnvUnavailable(host) {
  if ((typeof host === "object" && host !== null) || typeof host === "function") {
    unavailableHosts.add(host);
  }
}

export function hasCuaProductHelperAgentEnvUnavailable(host) {
  return (
    ((typeof host === "object" && host !== null) || typeof host === "function") &&
    unavailableHosts.has(host)
  );
}

export function clearCuaProductHelperAgentEnvUnavailable(host) {
  if ((typeof host === "object" && host !== null) || typeof host === "function") {
    unavailableHosts.delete(host);
  }
}
