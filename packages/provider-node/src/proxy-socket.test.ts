import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, type Socket } from "node:net";
import test, { type TestContext } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { SocksClient } from "socks";
import { connectNetworkProxySocket } from "./proxy-socket.js";

const banner = Buffer.from("SSH-2.0-fixture\r\n");
const tail = Buffer.from([1, 0, 255, 2]);

async function fixture(t: TestContext) {
  const peers = new Set<Socket>();
  const server = createServer((socket) => {
    peers.add(socket);
    socket.on("error", () => {});
    socket.once("data", () => {
      socket.write(Buffer.from([5, 0]));
      socket.once("data", () => {
        const reply = Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 22]);
        socket.write(Buffer.concat([reply, banner]));
      });
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    for (const peer of peers) peer.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return {
    peers,
    options: { proxyUrl: `socks5://127.0.0.1:${address.port}`, host: "fixture.invalid", port: 22 },
  };
}

test(
  "SOCKS5 leaves a paused tunnel, preserving a coalesced SSH banner and later bytes exactly once",
  { timeout: 5000 },
  async (t) => {
    const { peers, options } = await fixture(t);
    const socket = await connectNetworkProxySocket(options);
    t.after(() => {
      socket.destroy();
    });
    // 上层可能在下一次事件循环才交给 ssh2，代理库结束本轮握手后也不得恢复消费。
    await nextTurn();
    assert.ok(socket.isPaused());
    const [peer] = peers;
    peer!.end(tail);
    const parts: Buffer[] = [];
    socket.on("data", (bytes: Buffer) => parts.push(bytes));
    const ended = once(socket, "end");
    socket.resume();
    await ended;
    assert.deepEqual(Buffer.concat(parts), Buffer.concat([banner, tail]));
  },
);

test(
  "cancellation at the SOCKS5 handoff retires the socket before it reaches SSH",
  { timeout: 5000 },
  async (t) => {
    const { options } = await fixture(t);
    const controller = new AbortController();
    const connect = SocksClient.createConnection.bind(SocksClient);
    let closed: Promise<unknown> | undefined;
    t.mock.method(SocksClient, "createConnection", async (input: Parameters<typeof connect>[0]) => {
      const result = await connect(input);
      closed = once(result.socket, "close");
      result.socket.once("resume", () => controller.abort());
      return result;
    });
    await assert.rejects(
      connectNetworkProxySocket({ ...options, signal: controller.signal }),
      /取消/,
    );
    assert.ok(closed);
    await closed;
  },
);
