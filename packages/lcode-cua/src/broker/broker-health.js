import { randomBytes, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_CALL_TIMEOUT_MS,
  callBrokerMethodInternal,
  normalizeNonNegativeTimeout,
  normalizePositiveTimeout,
} from "./broker-client.js";
import { BROKER_SOCKET_ENV, BrokerError, isPlainBrokerObject } from "./broker-protocol.js";

const DEFAULT_HEALTH_POLL_INTERVAL_MS = 50;
const DEFAULT_HEALTH_TRY_TIMEOUT_MS = 500;

export function validateHelperHealth(value) {
  if (!isPlainBrokerObject(value)) return undefined;
  const bundleId = value.bundleId;
  const pid = value.pid;
  if (bundleId !== null && (typeof bundleId !== "string" || bundleId.length === 0))
    return undefined;
  if (pid !== null && (!Number.isSafeInteger(pid) || pid <= 0)) return undefined;
  if (!Object.hasOwn(value, "bundleId") || !Object.hasOwn(value, "pid")) return undefined;
  // 旧进程不声明版本和扩展。仅保留有界的协议标识，不能把其它握手数据带入设置或据此推断授权。
  const { helperVersion, features } = value;
  const validVersion =
    typeof helperVersion === "string" && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/u.test(helperVersion);
  const validFeatures =
    Array.isArray(features) &&
    features.length <= 64 &&
    features.every(
      (name) => typeof name === "string" && /^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/u.test(name),
    );
  return {
    bundleId,
    pid,
    ...(validVersion ? { helperVersion } : {}),
    ...(validFeatures ? { features: [...new Set(features)] } : {}),
  };
}

function abortableDelay(ms, signal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new BrokerError("Computer Use broker health probe was aborted.", { code: "aborted" }));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener?.("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener?.("abort", onAbort, { once: true });
  });
}

export async function probeHelperHealth(socketPath, options = {}) {
  const timeoutMs = normalizePositiveTimeout(
    options.timeoutMs,
    DEFAULT_CALL_TIMEOUT_MS,
    "timeoutMs",
  );
  const pollIntervalMs = normalizeNonNegativeTimeout(
    options.pollIntervalMs,
    DEFAULT_HEALTH_POLL_INTERVAL_MS,
    "pollIntervalMs",
  );
  const perTryTimeoutMs = normalizePositiveTimeout(
    options.perTryTimeoutMs,
    DEFAULT_HEALTH_TRY_TIMEOUT_MS,
    "perTryTimeoutMs",
  );
  const hasCapability = options.capability !== undefined;
  const hasGeneration = options.generation !== undefined;
  if (hasCapability !== hasGeneration) {
    throw new BrokerError("Health probe capability and generation must be provided together.", {
      code: "invalid_request",
    });
  }

  const deadline = Date.now() + timeoutMs;
  let lastError;
  do {
    if (options.signal?.aborted) {
      throw new BrokerError("Computer Use broker health probe was aborted.", { code: "aborted" });
    }
    const remaining = Math.max(1, deadline - Date.now());
    try {
      const result = await callBrokerMethodInternal(
        {
          socketPath,
          capability: hasCapability ? options.capability : null,
          generation: hasGeneration ? options.generation : null,
          method: "broker_info",
          params: {},
          timeoutMs: Math.min(perTryTimeoutMs, remaining),
          signal: options.signal,
        },
        !hasCapability,
      );
      const health = validateHelperHealth(result);
      if (!health) {
        throw new BrokerError("Computer Use Helper returned invalid health information.", {
          code: "invalid_response",
        });
      }
      return health;
    } catch (error) {
      if (
        error instanceof BrokerError &&
        (error.code === "aborted" || error.code === "invalid_request")
      ) {
        throw error;
      }
      lastError = error;
    }
    const remainingAfterTry = deadline - Date.now();
    if (remainingAfterTry <= 0) break;
    await abortableDelay(Math.min(pollIntervalMs, remainingAfterTry), options.signal);
  } while (Date.now() < deadline);

  throw new BrokerError("Computer Use Helper health probe timed out.", {
    code: "timeout",
    details: {
      lastErrorCode: lastError instanceof BrokerError ? lastError.code : undefined,
    },
    retryable: true,
  });
}

export function mintBrokerSocketPath(options = {}) {
  if ((options.platform ?? process.platform) === "win32") {
    return `\\\\.\\pipe\\lcode-cua-broker-${randomUUID()}`;
  }
  const dir = typeof options.dir === "string" ? options.dir : tmpdir();
  // macOS 的临时目录较长；旧 UUID 文件名再追加 .pip 会越过 sockaddr_un 字节上限。
  // 保留 128 bit 随机性并统一预留 PiP 后缀，避免 broker 可用而 PiP 永久连接失败。
  const socketPath = join(dir, `lcode-${randomBytes(16).toString("base64url")}.sock`);
  const maxBytes = (options.platform ?? process.platform) === "darwin" ? 103 : 107;
  if (Buffer.byteLength(`${socketPath}.pip`) > maxBytes) {
    throw new Error(
      `Computer Use socket directory is too long (maximum ${maxBytes} UTF-8 bytes including PiP suffix).`,
    );
  }
  return socketPath;
}

export function resolveBrokerSocketPath(options = {}) {
  const env = options.env ?? process.env;
  const fromEnv = env[BROKER_SOCKET_ENV];
  if (typeof fromEnv === "string" && fromEnv.trim()) return fromEnv;
  return mintBrokerSocketPath(options);
}
