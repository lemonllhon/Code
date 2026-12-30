import { randomBytes } from "node:crypto";
import { appendFile } from "node:fs/promises";
import { CuaHelperError } from "../broker/broker-protocol.js";
import { HELPER_BUNDLE_ID, HELPER_CONTROL_PROTOCOL } from "../contracts/broker-helper-constants.js";
import { createMacOsPipPresenter } from "../pip/pip-presentation-macos.js";
import { createPipSessionCoordinator } from "../pip/pip-session-coordinator.js";
import { createPipSessionServer } from "../pip/pip-session-server.js";
import { parseHelperArguments } from "./helper-args.js";
import { createHelperBackend } from "./helper-backend.js";
import { withDeviceLease } from "./helper-device-lease.js";
import { createHelperBrokerServer } from "./helper-broker-server.js";
import { waitForHelperCredentialBootstrap } from "./helper-credential-bootstrap.js";
import {
  createPasteAdapter,
  createPermissionAdapter,
  loadHelperXa11y,
  readHelperPermissionStatus,
  runHelperPermissionMode,
} from "./helper-permissions.js";
import { createInstalledAppLauncher } from "./launcher/installed-app-launcher.js";
import { createDesktopChannel } from "../pip/desktop-channel.js";
import { preflightLinuxHelperCapabilities, probeHelperInput } from "./linux-helper-preflight.js";
import { receiveMacBootstrap } from "./macos-bootstrap-channel.js";
import { createXa11yProducer } from "./producer/xa11y-producer.js";

const PARENT_CHECK_INTERVAL_MS = 2000;
const STANDALONE_IDLE_TIMEOUT_MS = 300_000;

function createExitLogger(path) {
  return async (event, details = {}) => {
    if (!path) return;
    try {
      await appendFile(
        path,
        `${JSON.stringify({ timestamp: new Date().toISOString(), event, ...details })}\n`,
        { encoding: "utf8", mode: 0o600 },
      );
    } catch {
      // 诊断日志不能改变权限裁决或 Helper 生命周期；写失败只丢失诊断，不得放宽执行门。
    }
  };
}

export function sendHelperControl(type, details = {}) {
  if (typeof process.send !== "function") return;
  process.send({ protocol: HELPER_CONTROL_PROTOCOL, type, ...details });
}

function watchParent(parentPid, requestShutdown) {
  const timer = setInterval(() => {
    try {
      process.kill(parentPid, 0);
    } catch {
      requestShutdown();
    }
  }, PARENT_CHECK_INTERVAL_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}

export async function runHelperProcess(options = {}) {
  const args = options.args ?? parseHelperArguments(process.argv.slice(2));
  const logExit = options.logExit ?? createExitLogger(args.exitLogPath);
  const loadXa11y = options.loadXa11y ?? loadHelperXa11y;
  const permissionMode =
    args.permissionRequest !== undefined || args.permissionPreflight !== undefined;
  if (permissionMode) {
    if (args.permissionPreflight && (options.platform ?? process.platform) === "darwin") {
      return runHelperPermissionMode({ ...options, args, logExit });
    }
    const xa11y = options.xa11y ?? (await loadXa11y({ env: options.env }));
    return runHelperPermissionMode({ ...options, args, xa11y, logExit });
  }
  if (args.macBootstrap && (options.platform ?? process.platform) !== "darwin") {
    throw new CuaHelperError("macOS bootstrap requires macOS.", { code: "invalid_request" });
  }
  const credentials = args.macBootstrap
    ? await (options.receiveMacBootstrap ?? receiveMacBootstrap)(
        args.macBootstrap,
        args.parentPid,
        {
          onError: (error) =>
            logExit("startup_failed", {
              error: error instanceof Error ? error.message : String(error),
            }),
        },
      )
    : args.parentPid === undefined
      ? { capability: randomBytes(32).toString("base64url"), generation: 0 }
      : await (options.waitForCredentialBootstrap ?? waitForHelperCredentialBootstrap)({
          channel: options.controlChannel,
          pid: options.pid ?? process.pid,
          timeoutMs: options.credentialBootstrapTimeoutMs,
        });
  // 正常常驻模式必须先拿到一次性 IPC tuple，之后才允许加载原生绑定或绑定 socket。
  const xa11y = options.xa11y ?? (await loadXa11y({ env: options.env }));
  await preflightLinuxHelperCapabilities({
    platform: options.platform,
    env: options.env,
    xa11y,
    accessFile: options.accessFile,
  });
  let shutdownPromise;
  let server;
  let pipServer;
  let pipCoordinator;
  let idleTimer;
  const idleTimeoutMs = options.standaloneIdleTimeoutMs ?? STANDALONE_IDLE_TIMEOUT_MS;
  const desktop = createDesktopChannel();
  const platform = options.platform ?? process.platform;
  const useDesktopChannel =
    platform !== "darwin" &&
    args.parentPid !== undefined &&
    (options.env ?? process.env).LCODE_CUA_DESKTOP_CHANNEL === "1";
  const producer =
    options.producer ??
    createXa11yProducer({
      loadXa11y: async () => xa11y,
      platform: options.platform,
      requestAccess: createPermissionAdapter(xa11y, options),
      paste: createPasteAdapter(xa11y, { platform, desktop }),
      launcher:
        options.launcher ??
        createInstalledAppLauncher({
          platform: options.platform,
          env: options.env,
        }),
      motionProfile: options.motionProfile ?? (options.env ?? process.env).LCODE_CUA_MOTION_PROFILE,
    });
  let backend;
  let resolveStopped;
  const stoppedPromise = new Promise((resolve) => {
    resolveStopped = resolve;
  });
  const requestShutdown = () => {
    shutdownPromise ??= Promise.resolve()
      .then(async () => {
        if (idleTimer) clearTimeout(idleTimer);
        await pipServer?.close().catch(() => undefined);
        await backend?.dispose();
        await server?.close();
        await logExit("stopped");
      })
      .finally(() => {
        // 修复：用事件化 Promise 替代 10ms 轮询等待，消除每秒 100 次空转唤醒并避免未捕获拒绝。
        resolveStopped();
      });
    return shutdownPromise;
  };
  const touchActivity = () => {
    if (args.parentPid !== undefined || shutdownPromise) return;
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(requestShutdown, idleTimeoutMs);
    idleTimer.unref?.();
  };
  backend = createHelperBackend({
    // 设置页允许只读匿名探测。没有 Host credential tuple 时生成进程内随机秘密，确保所有
    // mutation 仍不可达；不能用空串，否则外部客户端可把“standalone”误当授权模式。
    capability: credentials.capability,
    generation: credentials.generation,
    producer,
    withDeviceLease,
    bundleId:
      options.platform === "darwin" || process.platform === "darwin" ? HELPER_BUNDLE_ID : null,
    inputProbe: () => probeHelperInput(xa11y),
    desktopStatus: () => ({
      deviceLease: true,
      windowPreview: Boolean(pipServer && pipCoordinator),
      richPaste: Boolean(pipServer && desktop.connected),
    }),
    permissionStatus: (query) => readHelperPermissionStatus(xa11y, { ...options, ...query }),
    onActivity: touchActivity,
    onTrustedCapture: async (capture) => {
      if (!pipCoordinator) return;
      const result = await pipCoordinator.bindCapture(capture);
      if (!result.accepted) {
        await logExit("pip_capture_rejected", { reason: result.reason });
      }
    },
    onPipError: async (error) => {
      const failedCoordinator = pipCoordinator;
      pipCoordinator = undefined;
      await failedCoordinator?.dispose().catch(() => undefined);
      await logExit("pip_unavailable", {
        error: error instanceof Error ? error.message : String(error),
      });
    },
    // 不能用 microtask 立刻关 server：它会先于 handleRequestLine 的响应续体执行，导致已认证
    // shutdown 在客户端表现为“可能已发送但连接断开”。推迟到下一事件循环，先完整回包再回收。
    requestShutdown: () => setImmediate(requestShutdown),
  });
  if (args.pipMode === "enabled" || useDesktopChannel) {
    try {
      const presenterFactory = options.createPipPresenter ?? createMacOsPipPresenter;
      const presenter = useDesktopChannel
        ? desktop.presenter
        : await presenterFactory({ env: options.env });
      pipCoordinator = createPipSessionCoordinator({ presenter });
    } catch (error) {
      await logExit("pip_unavailable", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    try {
      const pipServerFactory = options.createPipServer ?? createPipSessionServer;
      pipServer = await pipServerFactory({
        socketPath: args.pipSocketPath ?? `${args.socketPath}.pip`,
        desktop,
        capability: credentials.capability,
        generation: credentials.generation,
        coordinator: pipCoordinator ?? null,
        available: pipCoordinator !== undefined,
        platform: options.platform,
        onActivity: touchActivity,
      });
    } catch (error) {
      await pipCoordinator?.dispose().catch(() => undefined);
      pipCoordinator = undefined;
      await logExit("pip_server_unavailable", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  try {
    server = await createHelperBrokerServer({
      socketPath: args.socketPath,
      backend,
      platform: options.platform,
    });
  } catch (error) {
    // broker bind 失败发生在 PiP 已启动之后；若直接抛出会留下 presenter 与独立 socket。
    await pipServer?.close().catch(() => undefined);
    await backend.dispose().catch(() => undefined);
    throw error;
  }
  sendHelperControl("transport_ready", { socketPath: args.socketPath, pid: process.pid });
  sendHelperControl("ready", { socketPath: args.socketPath, pid: process.pid });
  await logExit("ready", { socketPath: args.socketPath, pid: process.pid });
  const stopWatching =
    args.parentPid === undefined ? () => {} : watchParent(args.parentPid, requestShutdown);
  touchActivity();
  const onMessage = (message) => {
    if (message?.protocol === HELPER_CONTROL_PROTOCOL && message.type === "shutdown") {
      void requestShutdown();
    }
  };
  process.on("message", onMessage);
  const onSignal = () => void requestShutdown();
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  await stoppedPromise;
  stopWatching();
  process.off("message", onMessage);
  process.off("SIGINT", onSignal);
  process.off("SIGTERM", onSignal);
  return { stopped: true };
}
