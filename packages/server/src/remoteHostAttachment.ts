import type { Socket } from "node:net";
import { helloAckMessageSchema, type HelloMessage } from "@lcode/shared";

/** Keep the original hello/ack contract, including coalesced binary RPC bytes. */
export async function acceptRemoteHostAttachment(
  socket: Socket,
  hello: HelloMessage,
): Promise<void> {
  socket.write(JSON.stringify(hello) + "\n");
  await new Promise<void>((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    const timeout = setTimeout(() => failed(new Error("Remote Host handshake timed out")), 10_000);
    const cleanup = () => {
      clearTimeout(timeout);
      socket.removeListener("data", data);
      socket.removeListener("error", failed);
      socket.removeListener("close", closed);
    };
    const failed = (error: Error) => {
      cleanup();
      reject(error);
    };
    const closed = () => failed(new Error("Remote Host attachment closed during handshake"));
    const data = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      const newline = buffer.indexOf(10);
      if (newline < 0 && buffer.length <= 16_384) return;
      if (newline < 0 || newline > 16_384) {
        failed(new Error("Remote Host handshake too large"));
        return;
      }
      try {
        helloAckMessageSchema.parse(JSON.parse(buffer.subarray(0, newline).toString("utf8")));
      } catch {
        failed(new Error("Invalid remote Host hello-ack"));
        return;
      }
      cleanup();
      socket.pause();
      const remaining = buffer.subarray(newline + 1);
      if (remaining.length) socket.unshift(remaining);
      resolve();
    };
    socket.on("data", data);
    socket.once("error", failed);
    socket.once("close", closed);
    if (socket.destroyed) closed();
  });
}
