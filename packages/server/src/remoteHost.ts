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
}) {
  const release = await acquireFileLock(options.endpoint.lockPath, [25, 50, 100], 1000, 2000);
  let runtime: RemoteHostRuntime | undefined;
  const attachments = new Map<Socket, Promise<{ stop(): Promise<void> }>>();
  const cleanups = new Set<Promise<unknown>>();
  let closing: Promise<void> | undefined;
  const server = createServer((socket) => {
    const attachment = Promise.resolve().then(() => runtime!.attach(socket));
    attachments.set(socket, attachment);
    const cleanup = () => {
      if (!attachments.delete(socket)) return;
      socket.destroy();
      const pending = attachment.then((handle) => handle.stop()).catch(options.onError);
      cleanups.add(pending);
      void pending.finally(() => cleanups.delete(pending));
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
    try {
      await runtime?.dispose();
    } finally {
      await release();
    }
    throw error;
  }
  return {
    close(): Promise<void> {
      if (closing) return closing;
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
    },
  };
}
