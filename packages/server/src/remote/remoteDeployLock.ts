import { randomUUID } from "node:crypto";
import type { IRemoteBackend, StdioStream } from "@lcode/server/remote/backend.js";
import { REMOTE_BASE } from "@lcode/server/remote/deployShared.js";
import {
  buildRemoteDeployLockCommand,
  createRemoteDeployLockMarkers,
  createRemoteDeployLockStderrReporter,
} from "@lcode/server/remote/remoteDeployLockScript.js";

const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;
const DEFAULT_HOLDER_LEASE_SECONDS = 75;
const DEFAULT_STALE_SECONDS = 90;
const DEFAULT_ACQUIRE_TIMEOUT_MS = 120_000;
const DEFAULT_RELEASE_TIMEOUT_MS = 5_000;
const MAX_LOCK_STDERR_LENGTH = 4_096;

export interface RemoteDeployLockHandle {
  ownerToken: string;
  release(): Promise<void>;
}

export interface AcquireRemoteDeployLockOptions {
  lockDir?: string;
  ownerToken?: string;
  acquireTimeoutMs?: number;
  releaseTimeoutMs?: number;
  /** 客户端持锁期间向远端 stdin 发送心跳的间隔（默认 15s）。 */
  heartbeatIntervalMs?: number;
  /** 远端持锁脚本连续未收到新客户端心跳时自动释锁退出的秒数（默认 75s）。 */
  holderLeaseSeconds?: number;
  /** 等锁方将无新心跳更新的远端锁判定为过期并回收的秒数（默认 90s）。 */
  staleSeconds?: number;
  /** 外部连接取消信号；等锁期间立即中止等待，持锁期间优先同步写 release marker 并停止心跳。 */
  signal?: AbortSignal;
}

function createDeployLockAbortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  const error = new Error("[deploy-lock] lock operation canceled");
  error.name = "AbortError";
  return error;
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

function isWritableClosed(stream: NodeJS.WritableStream): boolean {
  const state = stream as NodeJS.WritableStream & {
    destroyed?: boolean;
    writableEnded?: boolean;
  };
  return Boolean(state.destroyed || state.writableEnded);
}

function writeLockLineBestEffort(stream: StdioStream, line: string): boolean {
  if (isWritableClosed(stream.stdin)) {
    return false;
  }
  try {
    stream.stdin.write(line);
  } catch (_writeIgnored) {
    // 通道已断开或正关闭时，放弃本次心跳/释标写入并由断连或远端租约收口。
    void _writeIgnored;
    return false;
  }
  return true;
}

function destroyStreamBestEffort(stream: NodeJS.ReadableStream | NodeJS.WritableStream): void {
  try {
    (stream as NodeJS.ReadableStream & { destroy?: () => void }).destroy?.();
  } catch (_destroyIgnored) {
    // release timeout 后只尽力关闭本次 lock-holder stream；清理失败不能再次覆盖 timeout 诊断。
    void _destroyIgnored;
  }
}

function destroyLockStreamBestEffort(stream: StdioStream): void {
  try {
    // SSH channel destroy 不保证远端 waiter 收到 EOF；先结束 stdin，交由锁脚本释放自己的状态。
    stream.stdin.end();
  } catch (_endIgnored) {
    // 半开通道仍依靠远端 acquisition deadline 或租约到期收敛。
    void _endIgnored;
  }
  destroyStreamBestEffort(stream.stdin);
  destroyStreamBestEffort(stream.stdout);
  destroyStreamBestEffort(stream.stderr);
}

function createStreamClosePromise(stream: StdioStream): {
  promise: Promise<number>;
  readonly code: number | undefined;
  dispose(): void;
} {
  let disposable: { dispose(): void } | undefined;
  let exitCode: number | undefined;
  const promise = new Promise<number>((resolve) => {
    disposable = stream.onClose((code) => {
      exitCode = code;
      resolve(code);
    });
  });
  return {
    promise,
    get code() {
      return exitCode;
    },
    dispose() {
      disposable?.dispose();
    },
  };
}

export async function acquireRemoteDeployLock(
  backend: IRemoteBackend,
  options: AcquireRemoteDeployLockOptions = {},
): Promise<RemoteDeployLockHandle> {
  if (options.signal?.aborted) {
    throw createDeployLockAbortError(options.signal);
  }
  const ownerToken = options.ownerToken?.trim() || randomUUID();
  const lockDir = options.lockDir?.trim() || `${REMOTE_BASE}/.deploy.lock`;
  const acquireTimeoutMs = Math.max(
    1,
    Math.floor(options.acquireTimeoutMs ?? DEFAULT_ACQUIRE_TIMEOUT_MS),
  );
  const releaseTimeoutMs = Math.max(
    1,
    Math.floor(options.releaseTimeoutMs ?? DEFAULT_RELEASE_TIMEOUT_MS),
  );
  const heartbeatIntervalMs = Math.max(
    50,
    Math.floor(options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS),
  );
  const holderLeaseSeconds = Math.max(
    1,
    Math.floor(options.holderLeaseSeconds ?? DEFAULT_HOLDER_LEASE_SECONDS),
  );
  const staleSeconds = Math.max(1, Math.floor(options.staleSeconds ?? DEFAULT_STALE_SECONDS));
  const { acquiredMarker, heartbeatMarker, releaseMarker } =
    createRemoteDeployLockMarkers(ownerToken);
  const stream = await backend.exec(
    buildRemoteDeployLockCommand({
      lockDir,
      ownerToken,
      acquireTimeoutMs,
      holderLeaseSeconds,
      staleSeconds,
    }),
  );
  // 写心跳或释放标记时 SSH 通道可能已断开；挂接 no-op error sink 防止异步 EPIPE 变为未捕获异常。
  stream.stdin.on("error", () => {});
  const close = createStreamClosePromise(stream);
  if (options.signal?.aborted) {
    destroyLockStreamBestEffort(stream);
    close.dispose();
    throw createDeployLockAbortError(options.signal);
  }
  let stderrText = "";
  // 等锁期间把远端脚本首次锁冲突与过期回收输出到 Host 日志，避免连接日志 UI 静默停在资源包列表长达 90-120s。
  const stderrReporter = createRemoteDeployLockStderrReporter({
    lockDir,
    staleSeconds,
    onWarn: (message) => console.warn(message),
  });
  const onStderr = (chunk: Buffer | string) => {
    const text = chunk.toString();
    stderrText = `${stderrText}${text}`.slice(-MAX_LOCK_STDERR_LENGTH);
    stderrReporter.push(text);
  };
  stream.stderr.on("data", onStderr);

  try {
    await new Promise<void>((resolve, reject) => {
      let stdoutBuffer = "";
      let settled = false;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      let disconnect: { dispose(): void } | undefined;
      const onAbort = () => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        destroyLockStreamBestEffort(stream);
        reject(createDeployLockAbortError(options.signal!));
      };
      const cleanup = () => {
        disconnect?.dispose();
        options.signal?.removeEventListener("abort", onAbort);
        stream.stdout.off("data", onStdout);
        if (timeout) {
          clearTimeout(timeout);
        }
      };
      const onStdout = (chunk: Buffer | string) => {
        stdoutBuffer = `${stdoutBuffer}${chunk.toString()}`.slice(-MAX_LOCK_STDERR_LENGTH);
        if (!stdoutBuffer.includes(acquiredMarker) || settled) {
          return;
        }
        settled = true;
        cleanup();
        if (stderrReporter.hasObservedContention()) {
          console.log(`[deploy-lock] acquired lock (${lockDir}) after waiting`);
        }
        resolve();
      };
      const onTimeout = () => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        // 其他活跃 owner 持续续租时 stale recovery 不会触发，waiter 必须按 deadline 收敛。
        // deadline 后只销毁本次 waiter 的 stream，不删除远端 lock，也不 dispose 共享 backend。
        destroyLockStreamBestEffort(stream);
        reject(
          new Error(
            `[deploy-lock] lock acquisition timed out after ${acquireTimeoutMs}ms (waiter=${ownerToken}); check for an ongoing remote deployment or upload before retrying${stderrText.trim() ? `: ${stderrText.trim()}` : ""}`,
          ),
        );
      };
      // 先安装 deadline 再订阅 stdout；某些 stream 在注册 data listener 时会同步吐出缓冲 marker。
      // 若顺序相反，marker 已 resolve 后才创建的 timer 会残留到 deadline。
      timeout = setTimeout(onTimeout, acquireTimeoutMs);
      options.signal?.addEventListener("abort", onAbort, { once: true });
      // SSH socket 先于 exec channel 关闭时，不能把断线当作正常的远端锁竞争。
      disconnect = backend.onDidDisconnect?.((event) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(event.error ?? new Error("[deploy-lock] connection ended before acquisition"));
      });
      if (settled) {
        disconnect?.dispose();
        return;
      }
      stream.stdout.on("data", onStdout);
      void close.promise.then((code) => {
        if (settled) {
          return;
        }
        settled = true;
        cleanup();
        reject(
          new Error(
            `[deploy-lock] lock-holder exited before acquisition (code=${code})${stderrText.trim() ? `: ${stderrText.trim()}` : ""}`,
          ),
        );
      });
    });
  } catch (error) {
    destroyLockStreamBestEffort(stream);
    stream.stderr.off("data", onStderr);
    close.dispose();
    throw error;
  }

  let holdingActive = true;
  let releaseSent = false;
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  let holdDisconnect: { dispose(): void } | undefined;
  const stopHoldingLiveness = () => {
    if (!holdingActive) return;
    holdingActive = false;
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = undefined;
    }
    holdDisconnect?.dispose();
    holdDisconnect = undefined;
    options.signal?.removeEventListener("abort", sendReleaseMarkerOnce);
  };
  const sendReleaseMarkerOnce = () => {
    if (releaseSent) return;
    releaseSent = true;
    stopHoldingLiveness();
    if (close.code !== undefined || isWritableClosed(stream.stdin)) return;
    // 主动取消或正常释放时先同步将 release marker 与 EOF 写入通道，确保在关闭底层 SSH 前发出释锁指令。
    writeLockLineBestEffort(stream, `${releaseMarker}\n`);
    try {
      stream.stdin.end();
    } catch (_endIgnored) {
      // 底层连接已关闭时交由远端 EOF 或租约到期收口。
      void _endIgnored;
    }
  };

  if (options.signal?.aborted) {
    sendReleaseMarkerOnce();
    stream.stderr.off("data", onStderr);
    close.dispose();
    throw createDeployLockAbortError(options.signal);
  }
  options.signal?.addEventListener("abort", sendReleaseMarkerOnce, { once: true });
  holdDisconnect = backend.onDidDisconnect?.(stopHoldingLiveness);
  void close.promise.then(stopHoldingLiveness);
  heartbeatTimer = setInterval(() => {
    if (
      !holdingActive ||
      close.code !== undefined ||
      !writeLockLineBestEffort(stream, `${heartbeatMarker}\n`)
    ) {
      stopHoldingLiveness();
    }
  }, heartbeatIntervalMs);
  heartbeatTimer.unref?.();

  let releasePromise: Promise<void> | null = null;
  return {
    ownerToken,
    release() {
      if (releasePromise) return releasePromise;
      releasePromise = (async () => {
        try {
          stopHoldingLiveness();
          // 断连已让脚本退出时不再往关闭的 stdin 写 marker，避免二次释放触发 EPIPE。
          if (close.code !== undefined) {
            if (close.code !== 0) {
              throw new Error(`[deploy-lock] lock-holder already exited (code=${close.code})`);
            }
            return;
          }
          sendReleaseMarkerOnce();
          let timeout: ReturnType<typeof setTimeout> | undefined;
          const timeoutError = new Error(
            `[deploy-lock] lock-holder release timed out after ${releaseTimeoutMs}ms (owner=${ownerToken})${stderrText.trim() ? `: ${stderrText.trim()}` : ""}`,
          );
          let code: number;
          try {
            code = await Promise.race([
              close.promise,
              new Promise<never>((_resolve, reject) => {
                timeout = setTimeout(() => reject(timeoutError), releaseTimeoutMs);
              }),
            ]);
          } catch (error) {
            // 远端半开或 close 丢失时先销毁本次 owner stdio，交由 backend 后续回收。
            if (error === timeoutError) destroyLockStreamBestEffort(stream);
            throw error;
          } finally {
            if (timeout) clearTimeout(timeout);
          }
          if (code !== 0) {
            throw new Error(
              `[deploy-lock] lock-holder release failed (code=${code})${stderrText.trim() ? `: ${stderrText.trim()}` : ""}`,
            );
          }
        } finally {
          stopHoldingLiveness();
          stream.stderr.off("data", onStderr);
          close.dispose();
        }
      })();
      return releasePromise;
    },
  };
}

/** 安装目录与组件缓存复用同一事务边界，释放失败不能覆盖真正的部署失败。 */
export async function withRemoteDeployLock<T>(
  backend: IRemoteBackend,
  options: AcquireRemoteDeployLockOptions,
  task: (handle: RemoteDeployLockHandle) => Promise<T>,
): Promise<T> {
  const handle = await acquireRemoteDeployLock(backend, options);
  let outcome: { ok: true; value: T } | { ok: false; error: unknown };
  try {
    outcome = { ok: true, value: await task(handle) };
  } catch (error) {
    outcome = { ok: false, error };
  }
  try {
    await handle.release();
  } catch (error) {
    if (!outcome.ok) {
      // 主动取消或应用退出时会先同步写 release marker 再关闭底层连接；
      // 此时释放回执失败属于预期取消副作用，保留原始取消错误而不覆盖为泛化解锁失败。
      if (options.signal?.aborted || isAbortError(outcome.error)) {
        throw outcome.error;
      }
      throw new AggregateError(
        [outcome.error, error],
        outcome.error instanceof Error &&
          "code" in outcome.error &&
          outcome.error.code === "ECONNRESET"
          ? "remote deployment interrupted by SSH connection reset (ECONNRESET); deploy-lock release unconfirmed"
          : "remote deployment and deploy-lock release both failed",
        { cause: outcome.error },
      );
    }
    throw error;
  }
  if (!outcome.ok) throw outcome.error;
  return outcome.value;
}
