import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { remoteTargetSchema } from "@lcode/shared";
import { createRemoteBackend } from "@lcode/server/remote/create-backend.js";
import { listenFree } from "../../../scripts/test-support/free-port.mjs";
import { openCloudflareAccessSocket } from "../src/host/workspace-runtime/cloudflareAccessSocket.ts";
import { resolveSshSettingsProxy } from "../src/host/workspace-runtime/sshSettingsProxy.ts";

const { Server: SshServer } = createRequire(import.meta.url)("ssh2");
const hostKey = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
}).privateKey;

// 旧测试的本机 TCP 链路偶发在首包前断开或阻塞清理。专用管道隔离测试服务，仍经过真实子进程与 ssh2。
const relay = `
  const socket = require("node:net").connect(process.argv[1]);
  socket.on("error", () => process.exit(2));
  process.stdin.pipe(socket).pipe(process.stdout);
`;

async function createFixture(t, program = relay) {
  const children = [];
  const servers = [];
  let directConnections = 0;
  let backend;
  t.after(async () => {
    backend?.dispose();
    for (const { child } of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    }
    await Promise.all(children.map(({ closed }) => closed));
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
    assert.equal(directConnections, 0, "must never connect directly, even after tunnel failure");
  });
  // 目标 TCP 端口只监听错误的直连。真正的 SSH 端点仅提供给本次测试子进程。
  const direct = createServer((socket) => {
    directConnections++;
    socket.destroy();
  });
  const directPort = await listenFree(direct);
  servers.push(direct);
  const target = remoteTargetSchema.parse({
    kind: "ssh",
    host: "127.0.0.1",
    port: directPort,
    username: "fixture",
    password: "fixture-password",
    cloudflareAccess: true,
  });
  assert.equal(target.cloudflareAccess, true);
  const open = await resolveSshSettingsProxy(target, () =>
    assert.fail("unexpected settings lookup"),
  );
  assert.equal(open, openCloudflareAccessSocket);
  return {
    async connectTo(server, { earlyBanner = false } = {}) {
      const name = `lc-${randomUUID()}`;
      const endpoint = process.platform === "win32" ? `\\\\.\\pipe\\${name}` : join(tmpdir(), name);
      if (server) {
        server.listen(endpoint);
        await once(server, "listening");
        servers.push(server);
      }
      backend = await createRemoteBackend(target, {
        sshProxy: async (destination, signal) => {
          const socket = await open(destination, signal, {
            findExecutable: async () => process.execPath,
            spawnProcess: (executable, args, options) => {
              assert.equal(executable, process.execPath);
              assert.deepEqual(args, ["access", "ssh", "--hostname", target.host]);
              assert.equal(options.shell, false);
              const child = spawn(executable, ["-e", program, endpoint], options);
              children.push({ child, closed: once(child, "close") });
              return child;
            },
          });
          // 强制服务端首包早于 ssh2 绑定回调到达，避免只在慢链路下通过。
          if (earlyBanner && !socket.readableLength) await once(socket, "readable");
          return socket;
        },
      });
      return backend;
    },
    async verifyReaped() {
      assert.equal(children.length, 1, "expected one process for the physical SSH connection");
      await children[0].closed;
    },
  };
}

test(
  "Cloudflare Access carries concurrent SSH probes over one child and reports remote disconnect",
  { timeout: 30_000 },
  async (t) => {
    const fixture = await createFixture(t);
    let peer;
    let authentications = 0;
    const server = new SshServer({ hostKeys: [hostKey] }, (client) => {
      peer = client;
      client.on("error", () => {});
      client.on("authentication", (auth) => {
        if (auth.method !== "password") return auth.reject(["password"]);
        assert.equal(auth.username, "fixture");
        assert.equal(auth.password, "fixture-password");
        authentications++;
        auth.accept();
      });
      client.on("ready", () =>
        client.on("session", (accept) => {
          accept().on("exec", (start, _reject, { command }) => {
            const stream = start();
            stream.write(command.includes("uname -m") ? "x86_64" : "Linux");
            stream.exit(0);
            stream.end(() => stream.close());
          });
        }),
      );
    });
    const backend = await fixture.connectTo(server, { earlyBanner: true });
    const results = await Promise.all([backend.detect(), backend.detect()]);
    for (const result of results) assert.deepEqual(result, { platform: "linux", arch: "x64" });
    assert.equal(authentications, 1);
    const disconnected = new Promise((resolve) => backend.onDidDisconnect(resolve));
    peer.end();
    await disconnected;
    await fixture.verifyReaped();
    await assert.rejects(backend.detect());
  },
);

test(
  "SSH authentication failure closes the tunnel without retrying directly",
  { timeout: 30_000 },
  async (t) => {
    const fixture = await createFixture(t);
    const server = new SshServer({ hostKeys: [hostKey] }, (client) => {
      client.on("error", () => {});
      client.on("authentication", (auth) => auth.reject(["password"]));
    });
    const backend = await fixture.connectTo(server);
    await assert.rejects(backend.detect(), /SSH 认证失败/);
    await fixture.verifyReaped();
  },
);

test(
  "disposing a stalled Cloudflare SSH handshake reaps the child",
  { timeout: 30_000 },
  async (t) => {
    const fixture = await createFixture(t);
    const banner = Promise.withResolvers();
    const backend = await fixture.connectTo(
      createServer((socket) => {
        socket.on("error", () => {});
        let prefix = "";
        socket.on("data", (bytes) => {
          prefix += bytes.toString();
          if (prefix.length >= 8) banner.resolve(prefix);
        });
      }),
    );
    const pending = backend.detect();
    const bytes = await Promise.race([banner.promise, pending]);
    assert.match(bytes, /^SSH-2\.0-/);
    backend.dispose();
    await assert.rejects(pending, /取消|已释放/);
    await fixture.verifyReaped();
  },
);

test(
  "an early proxy exit never exposes its stderr or retries directly",
  { timeout: 30_000 },
  async (t) => {
    const fixture = await createFixture(
      t,
      "process.stderr.write('fixture-sensitive-message'); process.exitCode = 3",
    );
    const backend = await fixture.connectTo();
    await assert.rejects(backend.detect(), (error) => {
      assert.match(error.message, /Cloudflare Access/);
      assert.doesNotMatch(String(error), /fixture-sensitive-message/);
      return true;
    });
    await fixture.verifyReaped();
  },
);
