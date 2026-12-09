import { createServer, type Socket } from "node:net";
import { lstat, unlink } from "node:fs/promises";
import { acquireFileLock } from "@lcode/shared/node";
import type { RemoteHostEndpoint } from "./remoteHostEndpoint.js";

interface RemoteHostRuntime {
  attach(socket: Socket): Promise<{ stop(): Promise<void> }>;
  dispose(): Promise<void>;
}

/** The service owner outlives all SSH/stdio attachments. */
export async function startRemoteHost(options: {
  endpoint: RemoteHostEndpoint;
  createRuntime(): Promise<RemoteHostRuntime>;
  onError(error: unknown): void;
  attachmentStopTimeoutMs?: number;
  /** 无客户端挂接时检查当前 daemon 是否已被新版本部署取代且无活跃执行任务，满足时优雅退役。 */
  shouldRetireWhenDetached?: () => Promise<boolean> | boolean;
  onRetire?: () => void;
  detachedCheckIntervalMs?: number;
}) {
  const release = await acquireFileLock(options.endpoint.lockPath, [25, 50, 100], 1000, 2000);
  let runtime: RemoteHostRuntime | undefined;
  const attachments = new Map<Socket, Promise<{ stop(): Promise<void> }>>();
  const cleanups = new Set<Promise<unknown>>();
  let closing: Promise<void> | undefined;
  let retiring = false;
  let evaluatingRetirement = false;
  let attachmentEpoch = 0;
  let detachedCheckTimer: ReturnType<typeof setTimeout> | undefined;
  const detachedCheckIntervalMs = Math.max(50, options.detachedCheckIntervalMs ?? 30_000);

  const clearDetachedCheckTimer = () => {
    if (detachedCheckTimer) {
      clearTimeout(detachedCheckTimer);
      detachedCheckTimer = undefined;
    }
  };

  let closeOwner!: () => Promise<void>;

  const scheduleDetachedCheck = () => {
    clearDetachedCheckTimer();
    if (
      !options.shouldRetireWhenDetached ||
      closing ||
      retiring ||
      attachments.size > 0 ||
      cleanups.size > 0
    ) {
      return;
    }
    detachedCheckTimer = setTimeout(() => {
      detachedCheckTimer = undefined;
      void evaluateDetachedRetirement();
    }, detachedCheckIntervalMs);
    detachedCheckTimer.unref?.();
  };

  const evaluateDetachedRetirement = async () => {
    if (
      !options.shouldRetireWhenDetached ||
      closing ||
      retiring ||
      evaluatingRetirement ||
      attachments.size > 0 ||
      cleanups.size > 0
    ) {
      return;
    }
    evaluatingRetirement = true;
    const observedEpoch = attachmentEpoch;
    try {
      const shouldRetire = await options.shouldRetireWhenDetached();
      if (!shouldRetire) {
        return;
      }
      // 修复依据：Windows 命名管道与内核监听队列中，客户端 connect 完成可能早于服务端下一轮 I/O 派发 connection 回调；
      // 让出一拍 I/O 事件循环后再校验代际与挂接数，避免将刚完成握手建连的新客户端误判为空闲并关闭。
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (
        closing ||
        retiring ||
        attachments.size > 0 ||
        cleanups.size > 0 ||
        attachmentEpoch !== observedEpoch
      ) {
        return;
      }
      retiring = true;
      clearDetachedCheckTimer();
      await closeOwner();
      options.onRetire?.();
    } catch (error) {
      options.onError(error);
    } finally {
      evaluatingRetirement = false;
      if (!closing && !retiring && attachments.size === 0 && cleanups.size === 0) {
        scheduleDetachedCheck();
      }
    }
  };

  const server = createServer((socket) => {
    attachmentEpoch += 1;
    clearDetachedCheckTimer();
    const attachment = Promise.resolve().then(() => runtime!.attach(socket));
    attachments.set(socket, attachment);
    const cleanup = () => {
      if (!attachments.delete(socket)) return;
      socket.destroy();
      const pending = attachment.then((handle) => handle.stop()).catch(options.onError);
      cleanups.add(pending);
      void pending.finally(() => {
        cleanups.delete(pending);
        if (attachments.size === 0 && cleanups.size === 0) {
          void evaluateDetachedRetirement();
        }
      });
    };
    socket.once("close", cleanup);
    socket.once("error", cleanup);
    void attachment.catch((error) => {
      options.onError(error);
      cleanup();
    });
  });
  try {
    if (process.platform !== "win32") {
      const stale = await lstat(options.endpoint.socketPath).catch(
        (error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT") throw error;
          return undefined;
        },
      );
      if (stale) {
        if (!stale.isSocket() || (process.getuid && stale.uid !== process.getuid())) {
          throw new Error("Invalid remote Host socket");
        }
        // Holding the lifetime lock proves no conforming service still owns this socket.
        await unlink(options.endpoint.socketPath);
      }
    }
    runtime = await options.createRuntime();
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(options.endpoint.socketPath, () => {
        server.removeListener("error", reject);
        resolve();
      });
    });
    server.on("error", options.onError);
  } catch (error) {
    clearDetachedCheckTimer();
    try {
      await runtime?.dispose();
    } finally {
      await release();
    }
    throw error;
  }
  closeOwner = (): Promise<void> => {
    if (closing) return closing;
    clearDetachedCheckTimer();
    closing = (async () => {
      const stopped = new Promise<void>((resolve) => server.close(() => resolve()));
      for (const socket of attachments.keys()) socket.destroy();
      await stopped;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        const result = await Promise.race([
          Promise.allSettled(cleanups).then(() => "stopped" as const),
          new Promise<"timed-out">((resolve) => {
            timeout = setTimeout(
              () => resolve("timed-out"),
              Math.max(0, options.attachmentStopTimeoutMs ?? 1000),
            );
          }),
        ]);
        if (result === "timed-out")
          options.onError(new Error("Remote Host attachment shutdown timed out"));
      } finally {
        if (timeout) clearTimeout(timeout);
        // A stuck connection must not prevent the owner from closing its Agent processes.
        try {
          await runtime!.dispose();
        } finally {
          await release();
        }
      }
    })();
    return closing;
  };
  scheduleDetachedCheck();
  return {
    close: closeOwner,
  };
}
