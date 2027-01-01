import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:net";
import test from "node:test";
import { SSHBackend } from "./ssh-backend.js";
import { normalizeSSHConnectError } from "./sshAuth.js";

test("handshake error normalization retains protocol classification as its cause", () => {
  const source = Object.assign(new Error("Connection lost before handshake"), {
    level: "protocol",
  });
  const error = normalizeSSHConnectError(source);
  assert.match(error.message, /握手完成前/);
  assert.equal(error.cause, source);
});

test(
  "SSH peer closing before handshake reports a safe phase diagnostic",
  { timeout: 5000 },
  async (t) => {
    const server = createServer((socket) => {
      socket.on("error", () => {});
      // Windows 上 accept 后立刻销毁可能让客户端尚未完成 TCP 建连就超时。
      // 收到客户端 SSH 标识后再断开，明确覆盖握手未完成的分支。
      socket.once("data", () => socket.destroy());
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const logs: string[] = [];
    t.mock.method(console, "log", (...args: unknown[]) => logs.push(args.join(" ")));
    t.mock.method(console, "error", (...args: unknown[]) => logs.push(args.join(" ")));
    const backend = new SSHBackend({
      host: "127.0.0.1",
      port: address.port,
      username: "fixture",
      password: "fixture-secret",
    });
    try {
      await assert.rejects(backend.exec("true"), /handshake|认证完成前|握手|ECONNRESET/);
      assert.match(logs.join("\n"), /stage=handshake/);
      assert.match(logs.join("\n"), /route=direct/);
      assert.doesNotMatch(logs.join("\n"), /fixture-secret|127\.0\.0\.1/);
    } finally {
      backend.dispose();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);
