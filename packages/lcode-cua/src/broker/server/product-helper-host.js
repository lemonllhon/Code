import { randomBytes } from "node:crypto";
import { unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { callBrokerMethod } from "../broker-client.js";
import { mintBrokerSocketPath, probeHelperHealth } from "../broker-health.js";
import { BROKER_SOCKET_ENV, CuaHelperError } from "../broker-protocol.js";
import { createCuaHelperInstaller } from "./helper-installer.js";
import { createCredentialFreeHelperEnv } from "./macos-managed-launch.js";
import {
  createUnavailableCuaHelperHost,
  defaultLaunchProductHelper,
  normalizePermissionReport,
  waitForHelperProcessExit,
} from "./product-helper-launch.js";
import {
  DEFAULT_HEALTH_TIMEOUT_MS,
  DEFAULT_HELPER_EXIT_TIMEOUT_MS,
  DEFAULT_STARTUP_DEADLINE_MS,
  buildHelperProcessArgs,
  clearCuaProductHelperAgentEnvUnavailable,
  helperError,
  isRecord,
  log,
  markCuaProductHelperAgentEnvUnavailable,
  optionalNonNegativeInteger,
  stringifyError,
  waitForCuaHelperStartup,
} from "./server-shared.js";

export function createProductCuaHelperHost(options = {}) {
  const platform = options.platform ?? process.platform;
  if (platform !== "darwin") {
    return createUnavailableCuaHelperHost(
      "Computer Use product Helper host is only available on macOS.",
    );
  }
  const env = options.env ?? process.env;
  const installer =
    options.helperInstaller ??
    createCuaHelperInstaller({
      env,
      logger: options.logger,
      bundledAppPath: options.bundledHelperAppPath,
      platform,
    });
  const launchApplication =
    options.launchApplication ??
    ((launchOptions) =>
      defaultLaunchProductHelper({
        ...launchOptions,
        resolveIdentity: options.resolveIdentity,
        spawnProcess: options.spawnProcess,
      }));
  const healthProbe = options.healthProbe ?? probeHelperHealth;
  const brokerCall = options.callBrokerMethod ?? callBrokerMethod;
  const healthTimeoutMs = options.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS;
  const waitForProcessExit = options.waitForProcessExit ?? waitForHelperProcessExit;
  const helperExitTimeoutMs = options.helperExitTimeoutMs ?? DEFAULT_HELPER_EXIT_TIMEOUT_MS;
  const socketPath =
    options.socketPath ??
    (typeof env[BROKER_SOCKET_ENV] === "string" && env[BROKER_SOCKET_ENV].trim()
      ? env[BROKER_SOCKET_ENV].trim()
      : mintBrokerSocketPath({ platform, dir: options.socketDirectory ?? tmpdir() }));
  const pipMode = options.pipMode ?? "enabled";
  const pipSocketPath =
    pipMode === "disabled" ? undefined : (options.pipSocketPath ?? `${socketPath}.pip`);
  if (pipSocketPath !== undefined && pipSocketPath === socketPath) {
    throw helperError("Helper broker and PiP sockets must be different.", "invalid_request");
  }
  const pluginAuthority =
    options.pluginAuthority ?? (options.randomBytes ?? randomBytes)(32).toString("hex");
  const generation = optionalNonNegativeInteger(options.generation, "Helper generation") ?? 0;
  let currentHandle;
  let startup;
  let stopping;

  const transport = () => ({
    socketPath,
    ...(pipSocketPath === undefined ? {} : { pipSocketPath }),
    pluginAuthority,
    generation,
  });
  const launch = async () => {
    const helperAppPath = await installer.ensureInstalled();
    const args = buildHelperProcessArgs(
      {
        socketPath,
        ...(pipSocketPath === undefined ? {} : { pipSocketPath }),
        exitLogPath: `${socketPath}.exit.log`,
        pipMode,
      },
      options.launcherPid ?? process.pid,
    );
    const launchResult = await launchApplication({
      appPath: helperAppPath,
      args,
      timeoutMs: healthTimeoutMs,
      env: createCredentialFreeHelperEnv(env),
      credential: { capability: pluginAuthority, generation },
    });
    if (
      !isRecord(launchResult) ||
      !Number.isSafeInteger(launchResult.pid) ||
      launchResult.pid <= 0 ||
      typeof launchResult.bundleId !== "string" ||
      launchResult.bundleId.length === 0
    ) {
      await launchResult?.terminate?.().catch?.(() => undefined);
      throw helperError(
        "Computer Use Helper launcher returned an invalid process identity.",
        "invalid_response",
      );
    }
    let health;
    try {
      const healthPromise = healthProbe(socketPath, {
        timeoutMs: healthTimeoutMs,
        capability: pluginAuthority,
        generation,
      });
      health = launchResult.exited
        ? await Promise.race([
            healthPromise,
            launchResult.exited.then(({ code, signal }) => {
              throw helperError(
                `Computer Use Helper exited before health validation (code=${String(code)}, signal=${String(signal)}).`,
              );
            }),
          ])
        : await healthPromise;
      if (health.bundleId !== launchResult.bundleId || health.pid !== launchResult.pid) {
        throw helperError(
          "Computer Use Helper health identity does not match its launched process.",
          "invalid_response",
          {
            expectedBundleId: launchResult.bundleId,
            expectedPid: launchResult.pid,
            actualBundleId: health.bundleId,
            actualPid: health.pid,
          },
        );
      }
      launchResult.releaseControl?.();
    } catch (error) {
      await launchResult.terminate?.().catch(() => undefined);
      throw error;
    }
    currentHandle = {
      socketPath,
      ...(pipSocketPath === undefined ? {} : { pipSocketPath }),
      launchSocketPath: socketPath,
      pluginAuthority,
      helperAppPath,
      bundleId: health.bundleId,
      pid: health.pid,
      generation,
      // 修复：保留 terminate 句柄，供 stop() 在 RPC shutdown 超时或 socket 异常时强制回收进程。
      terminate: launchResult.terminate,
    };
    clearCuaProductHelperAgentEnvUnavailable(host);
    return currentHandle;
  };

  const start = () => {
    if (currentHandle) return Promise.resolve(currentHandle);
    if (startup) return startup;
    startup = launch()
      .catch((error) => {
        markCuaProductHelperAgentEnvUnavailable(host);
        log(options, "warn", "Computer Use Helper failed to start.", {
          error: stringifyError(error),
        });
        throw error instanceof CuaHelperError
          ? error
          : helperError(`Computer Use Helper failed to start: ${stringifyError(error)}`);
      })
      .finally(() => {
        startup = undefined;
      });
    return startup;
  };

  const stop = () => {
    if (stopping) return stopping;
    stopping = (async () => {
      await startup?.catch(() => undefined);
      const handle = currentHandle;
      if (handle) {
        await brokerCall({
          socketPath: handle.socketPath,
          capability: handle.pluginAuthority,
          generation: handle.generation ?? generation,
          method: "shutdown",
          params: {},
          timeoutMs: 1_000,
        }).catch(() => undefined);
        // 根因：shutdown ACK 只确认收到了请求；旧进程尾部仍会 unlink，直接复用会删掉新 socket。
        const exitWait = () =>
          waitForProcessExit(handle.pid, {
            timeoutMs: helperExitTimeoutMs,
            isProcessAlive: options.isProcessAlive,
          }).catch(() => false);
        let exited = await exitWait();
        // 修复：若 Helper 阻塞或 socket 断开导致 RPC shutdown 未能退出，调用 terminate() 强制回收并复查。
        if (exited !== true && typeof handle.terminate === "function") {
          await handle.terminate().catch(() => undefined);
          exited = await exitWait();
        }
        if (exited !== true) {
          throw helperError(
            "Computer Use Helper shutdown could not be confirmed before reusing its transport.",
            "helper_shutdown_unconfirmed",
            { pid: handle.pid ?? null },
          );
        }
        if (currentHandle === handle) currentHandle = undefined;
      }
      if (!socketPath.startsWith("\\\\.\\pipe\\")) {
        await unlink(socketPath).catch(() => undefined);
        if (pipSocketPath !== undefined) await unlink(pipSocketPath).catch(() => undefined);
      }
    })().finally(() => {
      stopping = undefined;
    });
    return stopping;
  };

  const restartPreservingTransport = async (restartOptions = {}) => {
    await startup?.catch(() => undefined);
    await stop();
    await restartOptions.beforeFreshStart?.();
    const handle = await start();
    return { handle, reused: true };
  };

  const host = {
    get running() {
      return currentHandle !== undefined;
    },
    get socketPath() {
      return currentHandle?.socketPath ?? null;
    },
    get pipSocketPath() {
      return currentHandle?.pipSocketPath ?? null;
    },
    get pluginAuthority() {
      return currentHandle?.pluginAuthority ?? null;
    },
    get generation() {
      return generation;
    },
    get reservedTransport() {
      return transport();
    },
    start,
    stop,
    async restart() {
      return (await restartPreservingTransport()).handle;
    },
    async restartAfterCurrentStart() {
      await startup?.catch(() => undefined);
      return (await restartPreservingTransport()).handle;
    },
    restartAfterCurrentStartPreservingTransport: restartPreservingTransport,
    async waitForTransport(timeoutMs = DEFAULT_STARTUP_DEADLINE_MS) {
      const handle = await waitForCuaHelperStartup(start(), timeoutMs);
      return {
        socketPath: handle.socketPath,
        ...(handle.pipSocketPath === undefined ? {} : { pipSocketPath: handle.pipSocketPath }),
        pluginAuthority: handle.pluginAuthority,
        generation: handle.generation ?? generation,
      };
    },
    async checkHealth(timeoutMs = healthTimeoutMs) {
      const handle = currentHandle ?? (await start());
      return healthProbe(handle.socketPath, {
        timeoutMs,
        capability: handle.pluginAuthority,
        generation: handle.generation ?? generation,
      });
    },
    async queryPermissionStatus({ probeScreenCapture = false } = {}) {
      const handle = currentHandle ?? (await start());
      return normalizePermissionReport(
        await brokerCall({
          socketPath: handle.socketPath,
          capability: handle.pluginAuthority,
          generation: handle.generation ?? generation,
          method: "permission_status",
          params: probeScreenCapture ? { probeScreenCapture: true } : {},
          timeoutMs: options.permissionTimeoutMs ?? 3_000,
        }),
      );
    },
    async queryScreenCaptureProbe() {
      const report = await host.queryPermissionStatus({ probeScreenCapture: true });
      const probe = report.screen_capture_probe;
      return isRecord(probe) && typeof probe.ok === "boolean"
        ? probe
        : { ok: false, reason: "Computer Use Helper did not return a screen-capture probe." };
    },
    async queryScreenRecordingPreflight() {
      if (typeof options.queryScreenRecordingPreflight !== "function") return undefined;
      const helperAppPath = currentHandle?.helperAppPath ?? (await installer.ensureInstalled());
      const result = await options.queryScreenRecordingPreflight({ helperAppPath, env });
      return ["granted", "denied", "unknown"].includes(result) ? result : undefined;
    },
  };
  return host;
}
