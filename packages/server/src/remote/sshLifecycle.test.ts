import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { channel as diagnostics } from "node:diagnostics_channel";
import { once } from "node:events";
import { createConnection, createServer, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import ssh2 from "ssh2";
import { SSHBackend } from "./ssh-backend.js";

const user = { host: "127.0.0.1", username: "fixture", password: "fixture" };
const hostKey = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  privateKeyEncoding: { type: "pkcs1", format: "pem" },
}).privateKey;

test(
  "disposing a direct SSH handshake closes the local socket without waiting for the peer",
  { timeout: 5000 },
  async (t) => {
    const server = createServer({ allowHalfOpen: true });
    const peers = new Set<Socket>();
    server.on("connection", (socket) => {
      peers.add(socket);
      socket.on("error", () => {});
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const clients: Socket[] = [];
    const observer = diagnostics("net.client.socket");
    const observe = (event: unknown) => {
      if (event && typeof event === "object" && "socket" in event && event.socket instanceof Socket)
        clients.push(event.socket);
    };
    observer.subscribe(observe);
    const backend = new SSHBackend({ ...user, port: address.port });
    t.after(async () => {
      observer.unsubscribe(observe);
      backend.dispose();
      for (const peer of peers) peer.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
    const connecting = once(server, "connection");
    const rejected = assert.rejects(backend.detect(), /取消/);
    const [peer] = await connecting;
    await once(peer, "data");
    const socket = clients.find((item) => item.remotePort === address.port);
    assert.ok(socket);
    backend.dispose();
    await rejected;
    assert.equal(socket.destroyed, true);
  },
);

async function fixture(t: TestContext, failHome = false) {
  let auths = 0;
  let homeQueries = 0;
  const server = new ssh2.Server({ hostKeys: [hostKey] }, (client) => {
    client.on("error", () => {});
    client.on("authentication", (context) => {
      auths++;
      context.accept();
    });
    client.on("ready", () =>
      client.on("session", (accept) => {
        accept().on("exec", (start, _reject, { command }) => {
          const channel = start();
          channel.on("error", () => {});
          if (command.includes('"$HOME"')) {
            homeQueries++;
            channel.write("/fixture-home");
            channel.exit(failHome && homeQueries === 1 ? 23 : 0);
          } else if (command.includes("uname") || command.includes("/proc/sys/kernel/ostype")) {
            channel.write(command.includes("uname -m") ? "x86_64" : "Linux");
            channel.exit(0);
          } else if (command.includes("signal") || command.includes("unknown")) {
            channel.write("partial");
            if (command.includes("signal")) channel.exit("TERM");
          } else if (command.includes("late")) {
            channel.exit(0);
            channel.write("after exit");
          } else if (command.includes("numeric")) {
            channel.exit(23);
          } else if (command.includes("disconnect")) {
            channel.write("partial");
            client.end();
            return;
          } else if (command.includes("absent") || command.includes("truncated")) {
            channel.write(command.includes("absent") ? "MISSING" : "MISS");
            channel.exit(0);
          } else {
            channel.write(command.includes("test -f") ? "OK" : "contents");
            channel.exit(0);
          }
          channel.end(() => channel.close());
        });
      }),
    );
  });
  const name = `lc-${randomUUID()}`;
  const endpoint = process.platform === "win32" ? `\\\\.\\pipe\\${name}` : join(tmpdir(), name);
  server.listen(endpoint);
  await once(server, "listening");
  const backend = new SSHBackend({
    ...user,
    openSocket: async () => {
      const socket = createConnection(endpoint);
      await once(socket, "connect");
      return socket;
    },
  });
  t.after(async () => {
    backend.dispose();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  return { backend, counts: () => ({ auths, homeQueries }) };
}

test(
  "parallel cold file probes and environment detection share one SSH connection and HOME command",
  { timeout: 5000 },
  async (t) => {
    const { backend, counts } = await fixture(t);
    const [exists, text, environment] = await Promise.all([
      backend.exists("~/present"),
      backend.readFile("~/present"),
      backend.detect(),
    ]);
    assert.equal(exists, true);
    assert.equal(text, "contents");
    assert.deepEqual(environment, { platform: "linux", arch: "x64" });
    assert.deepEqual(counts(), { auths: 1, homeQueries: 1 });
  },
);

test(
  "a failed HOME query can be retried by the next file operation only",
  { timeout: 5000 },
  async (t) => {
    const { backend, counts } = await fixture(t, true);
    await backend.detect();
    await assert.rejects(backend.readFile("~/present"), /code 23/);
    assert.deepEqual(counts(), { auths: 1, homeQueries: 1 });
    assert.equal(await backend.readFile("~/present"), "contents");
    assert.deepEqual(counts(), { auths: 1, homeQueries: 2 });
  },
);

for (const mode of ["signal", "unknown", "disconnect"]) {
  test(`SSH file probe cannot report missing after ${mode}`, { timeout: 5000 }, async (t) => {
    const { backend } = await fixture(t);
    await assert.rejects(backend.exists("~/" + mode), /code -1|断开/);
  });
  test(`SSH stream cannot report success after ${mode}`, { timeout: 5000 }, async (t) => {
    const { backend } = await fixture(t);
    const stream = await backend.exec(mode);
    stream.stdout.resume();
    assert.notEqual(await new Promise<number>((resolve) => stream.onClose(resolve)), 0);
  });
  test(`SSH read cannot return partial contents after ${mode}`, { timeout: 5000 }, async (t) => {
    const { backend } = await fixture(t);
    await backend.detect();
    await assert.rejects(backend.readFile("~/" + mode), /code -1|断开/);
  });
}

test("SSH file probes distinguish missing files from failed or incomplete probes", async (t) => {
  const { backend } = await fixture(t, true);
  await assert.rejects(backend.exists("~/present"), /code 23/);
  assert.equal(await backend.exists("~/absent"), false);
  await assert.rejects(backend.exists("~/truncated"), /文件探测/);
  await assert.rejects(backend.exists("~/numeric"), /code 23/);
  backend.dispose();
  await assert.rejects(backend.exists("~/present"), /已释放/);
});

test("a failed SSH connection is not a negative existence check", async (t) => {
  const backend = new SSHBackend({
    ...user,
    openSocket: async () => {
      throw new Error("fixture connection unavailable");
    },
  });
  t.after(() => backend.dispose());
  await assert.rejects(backend.exists("~/file"), /fixture connection unavailable/);
});

test(
  "SSH waits for stdout after exit, preserving numeric exit codes even for close-only consumers",
  { timeout: 5000 },
  async (t) => {
    const { backend } = await fixture(t);
    const stream = await backend.exec("late");
    let output = "";
    stream.stdout.on("data", (bytes) => (output += bytes.toString()));
    const result = await new Promise<{ code: number; output: string }>((resolve) =>
      stream.onClose((code) => resolve({ code, output })),
    );
    assert.deepEqual(result, { code: 0, output: "after exit" });
    for (const [cmd, expected] of [
      ["numeric", 23],
      ["normal", 0],
    ] as const) {
      const command = await backend.exec(cmd);
      assert.equal(await new Promise<number>((resolve) => command.onClose(resolve)), expected);
    }
  },
);
