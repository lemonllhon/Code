import { randomBytes } from "node:crypto";
import { readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mintBrokerSocketPath } from "../broker-health.js";
import { createCredentialFreeHelperEnv } from "./macos-managed-launch.js";
import {
  DEFAULT_PERMISSION_LAUNCH_TIMEOUT_MS,
  PERMISSION_PREFLIGHT_LOG_MAX_BYTES,
  buildHelperOpenArgs,
  defaultLaunchViaLaunchServices,
  execFileResult,
  helperError,
  isRecord,
  log,
  processIsAlive,
  stringifyError,
} from "./server-shared.js";

export class CuaHelperLifecycleManager {
  #disposeManaged;
  #current;
  #disposed = false;
  #tail = Promise.resolve();
  #disposedValues = new WeakSet();

  constructor(dispose) {
    this.#disposeManaged = dispose;
  }

  async #disposeOnce(managed) {
    if (managed === undefined || managed === null) return;
    if (
      (typeof managed === "object" || typeof managed === "function") &&
      this.#disposedValues.has(managed)
    ) {
      return;
    }
    if (typeof managed === "object" || typeof managed === "function") {
      this.#disposedValues.add(managed);
    }
    await this.#disposeManaged?.(managed);
  }

  async acquire(options) {
    const operation = this.#tail.then(async () => {
      if (this.#disposed) return undefined;
      if (typeof options?.isAdmitted === "function" && !options.isAdmitted()) {
        return undefined;
      }
      if (
        this.#current !== undefined &&
        (typeof options?.shouldRetainCurrent !== "function" ||
          options.shouldRetainCurrent(this.#current))
      ) {
        return this.#current;
      }
      if (this.#current !== undefined) {
        const previous = this.#current;
        this.#current = undefined;
        await this.#disposeOnce(previous);
      }
      const managed = await options?.create?.();
      if (this.#disposed) {
        await this.#disposeOnce(managed);
        return undefined;
      }
      this.#current = managed;
      return managed;
    });
    this.#tail = operation.catch(() => undefined);
    return operation;
  }

  peek() {
    return this.#current;
  }

  get disposed() {
    return this.#disposed;
  }

  async dispose(managed) {
    this.#disposed = true;
    const operation = this.#tail.then(async () => {
      const target = managed ?? this.#current;
      if (target === this.#current) this.#current = undefined;
      await this.#disposeOnce(target);
    });
    this.#tail = operation.catch(() => undefined);
    return operation;
  }
}

function workspaceRegistryKey(context) {
  const identity = context?.workspaceIdentity?.trim();
  if (identity) return identity;
  const path = context?.workspacePath?.trim();
  return path || undefined;
}

export class CuaProductHelperWorkspaceRegistry {
  #enabled = new Set();

  setEnabled(context, enabled) {
    const key = workspaceRegistryKey(context);
    if (!key) return;
    if (enabled) this.#enabled.add(key);
    else this.#enabled.delete(key);
  }

  isEnabled(context) {
    const key = workspaceRegistryKey(context);
    return key ? this.#enabled.has(key) : false;
  }

  delete(context) {
    const key = workspaceRegistryKey(context);
    return key ? this.#enabled.delete(key) : false;
  }

  clear() {
    this.#enabled.clear();
  }

  get size() {
    return this.#enabled.size;
  }
}

function parseProcessRows(stdout) {
  return String(stdout ?? "")
    .split(/\r?\n/u)
    .map((line) => /^\s*(\d+)\s+(.+)$/u.exec(line))
    .filter(Boolean)
    .map((match) => ({ pid: Number(match[1]), command: match[2] }));
}

async function defaultListProcesses() {
  const { stdout } = await execFileResult("/bin/ps", ["-axo", "pid=,command="]);
  return parseProcessRows(stdout);
}

function helperParentPid(command) {
  // 根因：启动器已统一写出 --parent-pid；只识别旧参数会把当前 Helper 永久漏出孤儿回收。
  const canonical = /(?:^|\s)--parent-pid(?:=|\s+)(\d+)(?:\s|$)/u.exec(command);
  if (canonical) return Number(canonical[1]);
  const legacy = /(?:^|\s)--launcher-pid(?:=|\s+)(\d+)(?:\s|$)/u.exec(command);
  return legacy ? Number(legacy[1]) : undefined;
}

function looksLikeCuaHelperCommand(command) {
  return /\/(?:LCode Computer Use|LCode Computer Use Dev)\.app\/Contents\/MacOS\//u.test(command);
}

export async function reapOrphanedHelpers(options = {}) {
  if ((options.platform ?? process.platform) !== "darwin") return;
  const dependencies = options.dependencies ?? {};
  const listProcesses = dependencies.listProcesses ?? defaultListProcesses;
  const isAlive = dependencies.isProcessAlive ?? processIsAlive;
  const terminate = dependencies.terminate ?? ((pid) => process.kill(pid, "SIGTERM"));
  try {
    const rows = await listProcesses();
    for (const row of rows) {
      if (
        !Number.isSafeInteger(row?.pid) ||
        row.pid <= 1 ||
        row.pid === process.pid ||
        typeof row.command !== "string" ||
        !looksLikeCuaHelperCommand(row.command)
      ) {
        continue;
      }
      const parentPid = helperParentPid(row.command);
      if (!parentPid || isAlive(parentPid)) continue;
      await terminate(row.pid);
      log(options, "info", "Reaped orphaned Computer Use Helper.", {
        pid: row.pid,
        parentPid,
      });
    }
  } catch (error) {
    log(options, "warn", "Could not reap orphaned Computer Use Helpers.", {
      error: stringifyError(error),
    });
  }
}

async function requestPermissionViaLaunchServices(kind, options = {}) {
  const platform = options.platform ?? process.platform;
  if (platform !== "darwin") {
    return { ok: false, reason: "Computer Use permissions are only available on macOS." };
  }
  try {
    const helperAppPath = options.helperAppPath ?? (await options.ensureInstalled?.());
    if (!helperAppPath) {
      throw helperError("Computer Use Helper app path is required.", "helper_bundle_missing");
    }
    const socketPath =
      options.socketPath ?? mintBrokerSocketPath({ platform, dir: options.socketDirectory });
    const ownedExitLogPath = options.exitLogPath ? undefined : `${socketPath}.permission.exit.log`;
    const args = buildHelperOpenArgs(
      {
        appPath: helperAppPath,
        socketPath,
        permissionRequest: kind,
        exitLogPath: options.exitLogPath ?? ownedExitLogPath,
      },
      options.launcherPid ?? process.pid,
    );
    try {
      await (options.launchApplication ?? defaultLaunchViaLaunchServices)({
        appPath: helperAppPath,
        args,
        timeoutMs: options.timeoutMs ?? DEFAULT_PERMISSION_LAUNCH_TIMEOUT_MS,
        env: createCredentialFreeHelperEnv(options.env ?? process.env),
      });
      return { ok: true };
    } finally {
      if (ownedExitLogPath) await rm(ownedExitLogPath, { force: true }).catch(() => undefined);
    }
  } catch (error) {
    return { ok: false, reason: stringifyError(error) };
  }
}

export function requestHelperAccessibilityPermissionViaLaunchServices(options = {}) {
  return requestPermissionViaLaunchServices("accessibility", options);
}

export function requestHelperScreenRecordingPermissionViaLaunchServices(options = {}) {
  return requestPermissionViaLaunchServices("screen_recording", options);
}

async function readPermissionPreflightState(exitLogPath) {
  const file = await stat(exitLogPath);
  if (!file.isFile() || file.size <= 0 || file.size > PERMISSION_PREFLIGHT_LOG_MAX_BYTES) {
    return undefined;
  }
  const lines = (await readFile(exitLogPath, "utf8"))
    .split(/\r?\n/u)
    .filter((line) => line.length > 0);
  if (lines.length !== 1) return undefined;
  try {
    const record = JSON.parse(lines[0]);
    if (
      !isRecord(record) ||
      record.event !== "permission_preflight" ||
      record.capability !== "screen_recording" ||
      !["granted", "denied", "unknown"].includes(record.state)
    ) {
      return undefined;
    }
    return record.state;
  } catch {
    return undefined;
  }
}

export async function queryHelperScreenRecordingPreflightViaLaunchServices(options = {}) {
  const platform = options.platform ?? process.platform;
  if (platform !== "darwin") return undefined;
  const env = options.env ?? process.env;
  const socketDirectory = options.socketDirectory ?? tmpdir();
  const socketPath = options.socketPath ?? mintBrokerSocketPath({ platform, dir: socketDirectory });
  const exitLogPath = join(
    socketDirectory,
    `.lcode-cua-screen-preflight-${process.pid}-${randomBytes(12).toString("hex")}.jsonl`,
  );
  try {
    const helperAppPath = options.helperAppPath ?? (await options.ensureInstalled?.());
    if (!helperAppPath) return undefined;
    const args = buildHelperOpenArgs(
      {
        appPath: helperAppPath,
        socketPath,
        exitLogPath,
        permissionPreflight: "screen_recording",
        waitForExit: true,
      },
      options.launcherPid ?? process.pid,
    );
    await (options.launchApplication ?? defaultLaunchViaLaunchServices)({
      appPath: helperAppPath,
      args,
      timeoutMs: options.timeoutMs ?? DEFAULT_PERMISSION_LAUNCH_TIMEOUT_MS,
      env: createCredentialFreeHelperEnv(env),
    });
    return await readPermissionPreflightState(exitLogPath);
  } catch {
    // 新进程预检只是修正常驻进程的陈旧 TCC 报告；失败时由 services 沿用原报告，
    // 不能把启动/诊断异常伪造成 granted 或 denied。
    return undefined;
  } finally {
    await rm(exitLogPath, { force: true }).catch(() => undefined);
  }
}
