import { spawn } from "node:child_process";
import {
  DEV_CUA_HELPER_BUNDLE_ID,
  HELPER_BUNDLE_ID,
  HELPER_CONTROL_PROTOCOL,
} from "../../contracts/broker-helper-constants.js";
import {
  CuaHelperError,
  createHelperBootstrapCredentials,
  parseHelperBootstrapRequest,
} from "../broker-protocol.js";
import { resolveHelperPermissionSubjectIdentity } from "./helper-bundle-identity.js";
import { launchManagedMacHelper } from "./macos-managed-launch.js";
import {
  DEFAULT_HELPER_EXIT_POLL_INTERVAL_MS,
  DEFAULT_HELPER_EXIT_TIMEOUT_MS,
  helperError,
  isRecord,
  processIsAlive,
  stringifyError,
} from "./server-shared.js";

export function createUnavailableCuaHelperHost(
  reason = "Computer Use is not available in this build.",
) {
  const reject = () => Promise.reject(helperError(reason));
  return {
    get running() {
      return false;
    },
    get socketPath() {
      return null;
    },
    get pluginAuthority() {
      return null;
    },
    get reservedTransport() {
      return undefined;
    },
    start: reject,
    stop: async () => {},
    restart: reject,
    restartAfterCurrentStart: reject,
    restartAfterCurrentStartPreservingTransport: reject,
    waitForTransport: reject,
    checkHealth: reject,
    queryScreenCaptureProbe: async () => ({ ok: false, reason }),
    queryScreenRecordingPreflight: async () => undefined,
    queryPermissionStatus: reject,
  };
}

function normalizePermissionState(value) {
  return ["granted", "stale", "denied", "unknown"].includes(value) ? value : "unknown";
}

export function normalizePermissionReport(report) {
  if (!isRecord(report)) {
    throw helperError(
      "Computer Use Helper returned an invalid permission report.",
      "invalid_response",
    );
  }
  return {
    ...report,
    grant_owner: typeof report.grant_owner === "string" ? report.grant_owner : null,
    accessibility: normalizePermissionState(report.accessibility),
    screen_recording: normalizePermissionState(report.screen_recording),
  };
}

export async function defaultLaunchProductHelper(options) {
  const identity = await (options.resolveIdentity ?? resolveHelperPermissionSubjectIdentity)(
    options.appPath,
    { platform: "darwin" },
  );
  if (identity.bundleId === HELPER_BUNDLE_ID) {
    return launchManagedMacHelper({ ...options, identity });
  }
  if (identity.bundleId !== DEV_CUA_HELPER_BUNDLE_ID) {
    throw helperError("Unrecognized Computer Use Helper bundle identity.");
  }
  const child = (options.spawnProcess ?? spawn)(identity.executablePath, options.args, {
    env: options.env,
    stdio: ["ignore", "ignore", "pipe", "ipc"],
    windowsHide: true,
  });
  let startupStderr = "";
  const captureStartupStderr = (chunk) => {
    // 原生加载器消息可以含安装路径。仅在握手期间保留有界前缀，用于固定分类。
    const remaining = 4096 - startupStderr.length;
    if (remaining > 0)
      startupStderr +=
        chunk.subarray?.(0, remaining).toString() ?? String(chunk).slice(0, remaining);
  };
  child.stderr?.on?.("data", captureStartupStderr);
  child.stderr?.resume();
  let observedExit = false;
  const exited = new Promise((resolveExit) => {
    child.once("exit", (code, signal) => {
      observedExit = true;
      resolveExit({ code, signal });
    });
  });
  const terminate = async () => {
    if (observedExit || !child.pid || child.exitCode !== null || child.signalCode !== null) return;
    child.kill();
    let timer;
    try {
      await Promise.race([
        exited,
        new Promise((resolveTimeout) => {
          timer = setTimeout(resolveTimeout, DEFAULT_HELPER_EXIT_TIMEOUT_MS);
          timer.unref?.();
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };
  const bootstrap = await new Promise((resolveBootstrap, rejectBootstrap) => {
    let settled = false;
    let requestSeen = false;
    const cleanup = () => {
      clearTimeout(timer);
      child.off("message", onMessage);
      child.off("error", onError);
      child.off("exit", onExit);
      child.stderr?.off?.("data", captureStartupStderr);
      startupStderr = "";
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectBootstrap(error);
    };
    const onError = (error) => {
      const code = ["ENOENT", "EACCES", "EPERM", "ENOEXEC"].includes(error?.code)
        ? error.code
        : "spawn-error";
      fail(helperError(`Computer Use Helper spawn failed (category=${code}).`));
    };
    const onExit = (code, signal) => {
      const failure = /code signature|code signing/iu.test(startupStderr)
        ? "code-signature"
        : /dyld|library not loaded|bad cpu type/iu.test(startupStderr)
          ? "native-loader"
          : "early-exit";
      fail(
        helperError(
          `Computer Use Helper exited before credential bootstrap (code=${String(code)}, signal=${String(signal)}; category=${failure}).`,
        ),
      );
    };
    const onMessage = (message) => {
      if (message?.protocol === HELPER_CONTROL_PROTOCOL && message.type === "error") {
        fail(
          helperError(
            "Computer Use Helper rejected credential bootstrap (category=helper-control-error).",
          ),
        );
        return;
      }
      const request = parseHelperBootstrapRequest(message);
      if (requestSeen || !request || request.pid !== child.pid) {
        fail(
          helperError(
            "Computer Use Helper returned an invalid credential bootstrap challenge.",
            "invalid_response",
          ),
        );
        return;
      }
      requestSeen = true;
      let credentials;
      try {
        credentials = createHelperBootstrapCredentials({
          pid: request.pid,
          nonce: request.nonce,
          capability: options.credential.capability,
          generation: options.credential.generation,
        });
        child.send(credentials, (error) => {
          if (error) {
            fail(
              helperError(
                "Computer Use Helper credential bootstrap failed (category=credential-send-failed).",
              ),
            );
            return;
          }
          if (settled) return;
          settled = true;
          cleanup();
          resolveBootstrap(request);
        });
      } catch (error) {
        fail(
          error instanceof CuaHelperError
            ? error
            : helperError(
                `Computer Use Helper credential bootstrap failed: ${stringifyError(error)}`,
              ),
        );
      }
    };
    const timer = setTimeout(
      () => fail(helperError("Computer Use Helper credential bootstrap timed out.")),
      options.timeoutMs,
    );
    timer.unref?.();
    child.on("message", onMessage);
    child.once("error", onError);
    child.once("exit", onExit);
  }).catch(async (error) => {
    // 握手未通过时外层尚未拿到 handle，必须在 spawn 所有者处回收这个进程。
    await terminate().catch(() => undefined);
    throw error;
  });
  return {
    bundleId: identity.bundleId,
    executablePath: identity.executablePath,
    pid: bootstrap.pid,
    exited,
    releaseControl() {
      child.disconnect?.();
      child.unref?.();
    },
    terminate,
  };
}

export async function waitForHelperProcessExit(pid, options = {}) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  const isAlive = options.isProcessAlive ?? processIsAlive;
  const timeoutMs = options.timeoutMs ?? DEFAULT_HELPER_EXIT_TIMEOUT_MS;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_HELPER_EXIT_POLL_INTERVAL_MS;
  const deadline = Date.now() + timeoutMs;
  while (isAlive(pid)) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) return false;
    await new Promise((resolveDelay) =>
      setTimeout(resolveDelay, Math.min(pollIntervalMs, remaining)),
    );
  }
  return true;
}
