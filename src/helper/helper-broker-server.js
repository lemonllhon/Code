import { chmod, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { TextDecoder } from "node:util";
import {
  MAX_BROKER_REQUEST_BYTES,
  handleRequestLine,
  serializeResponse,
} from "../broker/broker-protocol.js";
import { requiredHelperString } from "./helper-args.js";

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

async function removeUnixSocket(socketPath, platform) {
  if (platform === "win32") return;
  await rm(socketPath, { force: true });
}

function readRequest(socket, backend) {
  // 一条连接只承载一个请求。客户端超时、取消或退出时仅中断该连接绑定的动作。
  const connection = new AbortController();
  socket.once("close", () => connection.abort());
  socket.once("end", () => connection.abort());
  let bytes = 0;
  const chunks = [];
  let complete = false;
  const fail = (response) => {
    if (complete) return;
    complete = true;
    socket.end(serializeResponse(response));
  };
  socket.on("data", (chunk) => {
    if (complete) return;
    const newline = chunk.indexOf(0x0a);
    const part = newline < 0 ? chunk : chunk.subarray(0, newline);
    bytes += part.length;
    if (bytes > MAX_BROKER_REQUEST_BYTES) {
      fail({
        ok: false,
        error: {
          code: "request_too_large",
          message: "Computer Use broker request exceeded the 1 MiB limit.",
        },
      });
      return;
    }
    chunks.push(part);
    if (newline < 0) return;
    if (newline !== chunk.length - 1) {
      fail({
        ok: false,
        error: {
          code: "invalid_request",
          message: "Computer Use broker accepts one request per connection.",
        },
      });
      return;
    }
    complete = true;
    let line;
    try {
      line = utf8Decoder.decode(Buffer.concat(chunks, bytes));
    } catch {
      socket.end(
        serializeResponse({
          ok: false,
          error: {
            code: "invalid_request",
            message: "Computer Use broker request is not valid UTF-8.",
          },
        }),
      );
      return;
    }
    void handleRequestLine(backend, line, connection.signal).then(
      (response) => socket.end(serializeResponse(response)),
      (error) =>
        socket.end(
          serializeResponse({
            ok: false,
            error: {
              code: "internal",
              message:
                error instanceof Error ? error.message : "Computer Use Helper request failed.",
            },
          }),
        ),
    );
  });
  socket.once("error", () => {
    connection.abort();
    complete = true;
  });
}

export async function createHelperBrokerServer(options) {
  const socketPath = requiredHelperString(options?.socketPath, "Helper socket path");
  const platform = options?.platform ?? process.platform;
  await removeUnixSocket(socketPath, platform);
  const sockets = new Set();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    readRequest(socket, options.backend);
  });
  const ready = new Promise((resolveReady, rejectReady) => {
    server.once("listening", resolveReady);
    server.once("error", rejectReady);
  });
  server.listen(socketPath);
  await ready;
  if (platform !== "win32") await chmod(socketPath, 0o600);
  let closed = false;
  return {
    socketPath,
    async close() {
      if (closed) return;
      closed = true;
      for (const socket of sockets) socket.destroy();
      await new Promise((resolveClose, rejectClose) => {
        server.close((error) => (error ? rejectClose(error) : resolveClose()));
      });
      await removeUnixSocket(socketPath, platform);
    },
  };
}
