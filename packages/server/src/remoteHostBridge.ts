import { spawn } from "node:child_process";
import { open } from "node:fs/promises";
import { connect, type Socket } from "node:net";
import { join } from "node:path";
import type { Readable, Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import type { RemoteHostEndpoint } from "./remoteHostEndpoint.js";

export function connectRemoteHost(socketPath: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect(socketPath);
    const timeout = setTimeout(
      () => socket.destroy(new Error("Remote Host connect timed out")),
      1000,
    );
    socket.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    socket.once("connect", () => {
      clearTimeout(timeout);
      resolve(socket);
    });
  });
}

/** Start at most one execution owner; competing launches are fenced by its lifetime lock. */
export async function attachRemoteHost(options: {
  endpoint: RemoteHostEndpoint;
  launch(): Promise<void>;
  signal?: AbortSignal;
  startupTimeoutMs?: number;
}): Promise<Socket> {
  const deadline = Date.now() + (options.startupTimeoutMs ?? 10_000);
  let launched = false;
  for (;;) {
    options.signal?.throwIfAborted();
    try {
      const socket = await connectRemoteHost(options.endpoint.socketPath);
      if (options.signal?.aborted) {
        socket.destroy();
        options.signal.throwIfAborted();
      }
      return socket;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ECONNREFUSED") throw error;
      if (!launched) {
        options.signal?.throwIfAborted();
        launched = true;
        await options.launch();
      }
      if (Date.now() >= deadline)
        throw new Error("Remote Host startup timed out", { cause: error });
      await delay(50, undefined, { signal: options.signal });
    }
  }
}

export async function launchRemoteHost(endpoint: RemoteHostEndpoint): Promise<void> {
  const log = await open(join(endpoint.directory, "server.log"), "a", 0o600);
  try {
    const child = spawn(
      process.execPath,
      [...process.execArgv, process.argv[1]!, "--remote-host-daemon"],
      {
        detached: true,
        windowsHide: true,
        stdio: ["ignore", "ignore", log.fd],
        env: process.env,
      },
    );
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
    child.unref();
  } finally {
    await log.close();
  }
}

/** EOF only detaches the client; it never sends a shutdown command to the owner. */
export function bridgeRemoteHost(input: Readable, output: Writable, socket: Socket): Promise<void> {
  return new Promise((resolve, reject) => {
    let failure: Error | undefined;
    const failed = (error: Error) => {
      failure = error;
      socket.destroy();
    };
    const detached = () => socket.end();
    input.once("end", detached);
    input.once("error", failed);
    output.once("error", failed);
    socket.once("error", failed);
    socket.once("close", () => {
      input.unpipe(socket);
      socket.unpipe(output);
      input.removeListener("end", detached);
      input.removeListener("error", failed);
      output.removeListener("error", failed);
      input.pause();
      if (failure) reject(failure);
      else resolve();
    });
    input.pipe(socket);
    socket.pipe(output, { end: false });
    if (input.readableEnded || input.destroyed) socket.end();
  });
}
