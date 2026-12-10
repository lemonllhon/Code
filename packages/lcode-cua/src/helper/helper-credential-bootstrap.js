import {
  CuaHelperError,
  createHelperBootstrapRequest,
  parseHelperBootstrapCredentials,
} from "../broker/broker-protocol.js";

const DEFAULT_CREDENTIAL_BOOTSTRAP_TIMEOUT_MS = 10_000;
const MAX_CREDENTIAL_BOOTSTRAP_TIMEOUT_MS = 30_000;

export function waitForHelperCredentialBootstrap(options = {}) {
  const channel = options.channel ?? process;
  const timeoutMs = options.timeoutMs ?? DEFAULT_CREDENTIAL_BOOTSTRAP_TIMEOUT_MS;
  if (
    !Number.isFinite(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > MAX_CREDENTIAL_BOOTSTRAP_TIMEOUT_MS
  ) {
    return Promise.reject(
      new CuaHelperError("Helper credential bootstrap timeout is invalid.", {
        code: "invalid_request",
      }),
    );
  }
  const request = createHelperBootstrapRequest({
    pid: options.pid ?? process.pid,
    ...(options.nonce === undefined ? {} : { nonce: options.nonce }),
  });
  if (
    typeof channel?.on !== "function" ||
    typeof channel?.off !== "function" ||
    typeof channel?.once !== "function" ||
    typeof channel?.send !== "function" ||
    channel.connected === false
  ) {
    return Promise.reject(
      new CuaHelperError("Helper credential bootstrap IPC is unavailable.", {
        code: "broker_unavailable",
      }),
    );
  }

  return new Promise((resolveBootstrap, rejectBootstrap) => {
    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      channel.off("message", onMessage);
      channel.off("disconnect", onDisconnect);
    };
    const fail = (message, code = "broker_unavailable") => {
      if (settled) return;
      settled = true;
      cleanup();
      rejectBootstrap(new CuaHelperError(message, { code }));
    };
    const onDisconnect = () => {
      fail("Helper credential bootstrap IPC disconnected.");
    };
    const onMessage = (message) => {
      if (settled) return;
      const credentials = parseHelperBootstrapCredentials(message);
      if (!credentials || credentials.pid !== request.pid || credentials.nonce !== request.nonce) {
        fail("Helper credential bootstrap response is invalid.", "invalid_request");
        return;
      }
      settled = true;
      cleanup();
      resolveBootstrap({
        capability: credentials.capability,
        generation: credentials.generation,
      });
    };
    const timer = setTimeout(() => fail("Helper credential bootstrap timed out."), timeoutMs);
    timer.unref?.();
    channel.on("message", onMessage);
    channel.once("disconnect", onDisconnect);
    try {
      // 根因：SEA 会在入口完整性检查后才注册 message listener；由 Helper 主动 challenge，
      // Host 收到后再回凭据，避免父进程 spawn 后盲发造成静默丢消息。
      channel.send(request, (error) => {
        if (error) fail(`Helper credential bootstrap request failed: ${error.message}`);
      });
    } catch (error) {
      fail(
        `Helper credential bootstrap request failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  });
}
