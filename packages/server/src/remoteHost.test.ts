import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { mkdtemp, rm, chmod, writeFile, symlink, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { Emitter } from "@lcode/rpc";
import { prepareRemoteHostEndpoint } from "./remoteHostEndpoint.js";
import { startRemoteHost } from "./remoteHost.js";
import { attachRemoteHost, connectRemoteHost } from "./remoteHostBridge.js";
import { connectRemote } from "./remote/connect.js";
import { acceptRemoteHostAttachment } from "./remoteHostAttachment.js";
import type { IRemoteBackend } from "./remote/backend.js";

async function endpointFixture(t: test.TestContext) {
  const root = await mkdtemp(join(tmpdir(), "lcode-reconnect-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  return {
    root,
    endpoint: await prepareRemoteHostEndpoint({
      dataRoot: root,
      hostId: "desktop-fixture",
      environment: "test",
      temporaryRoot: root,
    }),
  };
}

test(
  "a real detached task completes through stdio disconnect and reconnect without a second execution",
  { timeout: 30_000 },
  async (t) => {
    const { endpoint } = await endpointFixture(t);
    let ownerPid: number | undefined;
    let taskPid: number | undefined;
    const bridges: ReturnType<typeof spawn>[] = [];
    t.after(async () => {
      if (ownerPid) {
        try {
          process.kill(ownerPid, "SIGTERM");
        } catch {}
      }
      for (const child of bridges) if (child.exitCode === null) child.kill();
      if (taskPid) {
        try {
          process.kill(taskPid, "SIGTERM");
        } catch {}
      }
      await delay(150);
    });
    t.mock.method(console, "log", () => {});
    const attach = async () => {
      const closed = new Emitter<number>();
      const child = spawn(
        process.execPath,
        [
          "--import",
          "tsx",
          fileURLToPath(new URL("./remoteHost.fixture.ts", import.meta.url)),
          "--bridge",
        ],
        {
          cwd: process.cwd(),
          env: { ...process.env, LCODE_TEST_ENDPOINT: JSON.stringify(endpoint) },
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
        },
      );
      bridges.push(child);
      child.once("close", (code) => closed.fire(code ?? 1));
      const backend: IRemoteBackend = {
        detect: async () => ({ platform: "linux", arch: "x64" }),
        exec: async () => ({
          stdin: child.stdin!,
          stdout: child.stdout!,
          stderr: child.stderr!,
          onClose: closed.event,
        }),
        upload: async () => {
          throw new Error("unexpected upload");
        },
        exists: async () => false,
        readFile: async () => "",
        dispose: () => {
          if (child.exitCode === null) child.kill();
        },
      };
      return connectRemote(backend, {
        skipDeploy: true,
        remoteHostId: "desktop-fixture",
        handshakeTimeout: 15_000,
      });
    };
    const first = await attach();
    const initial = await first.client
      .getChannel("fixture")
      .call<{ pid: number; agentPid: number; executions: number }>("start", []);
    ownerPid = initial.pid;
    taskPid = initial.agentPid;
    assert.equal(initial.executions, 1);
    await first.disposeAndWait();
    process.kill(ownerPid, 0);
    await delay(250);
    const second = await attach();
    let snapshot = await second.client.getChannel("fixture").call<{
      pid: number;
      agentPid: number;
      progress: number;
      completed: boolean;
      executions: number;
    }>("snapshot", []);
    assert.equal(snapshot.pid, initial.pid);
    assert.equal(snapshot.agentPid, initial.agentPid);
    assert.ok(snapshot.progress > 0);
    assert.equal(snapshot.completed, false, "the original task is still running after reconnect");
    await second.client.getChannel("fixture").call("finish", []);
    for (let i = 0; i < 100 && !snapshot.completed; i++) {
      await delay(25);
      snapshot = await second.client.getChannel("fixture").call("snapshot", []);
    }
    assert.equal(snapshot.completed, true);
    assert.ok(snapshot.progress > 0);
    assert.equal(snapshot.executions, 1);
    await second.disposeAndWait();
  },
);

test("concurrent attachments share one service and detaching does not dispose it", async (t) => {
  const { endpoint } = await endpointFixture(t);
  let launches = 0;
  let disposed = 0;
  const owner = await startRemoteHost({
    endpoint,
    onError: () => {},
    createRuntime: async () => {
      launches++;
      return {
        attach: async () => ({ stop: async () => {} }),
        dispose: async () => {
          disposed++;
        },
      };
    },
  });
  t.after(() => owner.close());
  const sockets = await Promise.all([
    connectRemoteHost(endpoint.socketPath),
    connectRemoteHost(endpoint.socketPath),
  ]);
  for (const socket of sockets) socket.destroy();
  await delay(20);
  assert.equal(disposed, 0);
  await assert.rejects(
    startRemoteHost({
      endpoint,
      onError: () => {},
      createRuntime: async () => {
        launches++;
        throw new Error("duplicate");
      },
    }),
    /Timed out/,
  );
  assert.equal(launches, 1);
  await owner.close();
  assert.equal(disposed, 1);
});

test("cancelled connection admission never launches a service", async (t) => {
  const { endpoint } = await endpointFixture(t);
  const abort = new AbortController();
  abort.abort();
  let launches = 0;
  await assert.rejects(
    attachRemoteHost({
      endpoint,
      signal: abort.signal,
      launch: async () => {
        launches++;
      },
    }),
  );
  assert.equal(launches, 0);
});

test("endpoint keys isolate data directories, Desktop identities, environments and server versions", async (t) => {
  const { root, endpoint } = await endpointFixture(t);
  const keys = await Promise.all(
    [
      { dataRoot: root, hostId: "other", environment: "test" },
      { dataRoot: root, hostId: "desktop-fixture", environment: "production" },
      { dataRoot: join(root, "other"), hostId: "desktop-fixture", environment: "test" },
      { dataRoot: root, hostId: "desktop-fixture", environment: "test", version: "5.8.8" },
    ].map((input) => prepareRemoteHostEndpoint({ ...input, temporaryRoot: root })),
  );
  assert.equal(new Set([endpoint.socketPath, ...keys.map((key) => key.socketPath)]).size, 5);
  if (process.platform !== "win32") {
    await chmod(endpoint.directory, 0o777);
    await assert.rejects(
      prepareRemoteHostEndpoint({
        dataRoot: root,
        hostId: "desktop-fixture",
        environment: "test",
        temporaryRoot: root,
      }),
      /not private/,
    );
    await chmod(endpoint.directory, 0o700);
  }
});

test("attachment handshake preserves binary frames received with the ack", async (t) => {
  const { endpoint } = await endpointFixture(t);
  const expected = Buffer.from([0, 255, 128, 10, 239, 191, 189]);
  let resolvePayload!: (payload: Buffer) => void;
  let rejectPayload!: (error: unknown) => void;
  const payload = new Promise<Buffer>((resolve, reject) => {
    resolvePayload = resolve;
    rejectPayload = reject;
  });
  const server = createServer((socket) => {
    void acceptRemoteHostAttachment(socket, {
      type: "lcode-hello",
      version: "fixture",
      platform: "linux",
      arch: "x64",
      pid: process.pid,
    }).then(() => {
      socket.once("data", resolvePayload);
      socket.resume();
    }, rejectPayload);
  });
  await new Promise<void>((resolve) => server.listen(endpoint.socketPath, resolve));
  const socket = await connectRemoteHost(endpoint.socketPath);
  t.after(async () => {
    socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  await new Promise<void>((resolve) => socket.once("data", () => resolve()));
  socket.write(
    Buffer.concat([
      Buffer.from(
        JSON.stringify({ type: "lcode-hello-ack", version: "fixture", clientId: "fixture" }) + "\n",
      ),
      expected,
    ]),
  );
  assert.deepEqual(await payload, expected);
});

test("a failed attachment leaves the owner available for the next connection", async (t) => {
  const { endpoint } = await endpointFixture(t);
  let attempts = 0;
  let disposed = 0;
  const errors: unknown[] = [];
  const owner = await startRemoteHost({
    endpoint,
    onError: (error) => errors.push(error),
    createRuntime: async () => ({
      attach() {
        if (++attempts === 1) throw new Error("bad attachment");
        return Promise.resolve({ stop: async () => {} });
      },
      dispose: async () => {
        disposed++;
      },
    }),
  });
  t.after(() => owner.close());
  const first = await connectRemoteHost(endpoint.socketPath);
  await new Promise<void>((resolve) => first.once("close", () => resolve()));
  const second = await connectRemoteHost(endpoint.socketPath);
  t.after(() => second.destroy());
  await delay(20);
  assert.equal(attempts, 2);
  assert.equal(disposed, 0);
  assert.ok(errors.some((error) => String(error).includes("bad attachment")));
});

test(
  "endpoint links and non-socket files are refused without deleting the target",
  {
    skip: process.platform === "win32" ? "POSIX filesystem socket boundary" : false,
  },
  async (t) => {
    const { root, endpoint } = await endpointFixture(t);
    const input = {
      dataRoot: root,
      hostId: "desktop-fixture",
      environment: "test",
      temporaryRoot: root,
    };
    await rm(endpoint.directory, { recursive: true });
    await symlink(root, endpoint.directory, "dir");
    await assert.rejects(prepareRemoteHostEndpoint(input), /not private/);
    await rm(endpoint.directory);
    await prepareRemoteHostEndpoint(input);
    await writeFile(endpoint.socketPath, "preserve me");
    let created = false;
    await assert.rejects(
      startRemoteHost({
        endpoint,
        onError: () => {},
        createRuntime: async () => {
          created = true;
          throw new Error("unexpected");
        },
      }),
      /Invalid remote Host socket/,
    );
    assert.equal(created, false);
    assert.equal(await readFile(endpoint.socketPath, "utf8"), "preserve me");
  },
);

test("owner shutdown disposes the runtime even when attachment cleanup is stuck", async (t) => {
  const { endpoint } = await endpointFixture(t);
  let enterStop!: () => void;
  let releaseStop!: () => void;
  const stopEntered = new Promise<void>((resolve) => {
    enterStop = resolve;
  });
  const stopGate = new Promise<void>((resolve) => {
    releaseStop = resolve;
  });
  let disposed = 0;
  const owner = await startRemoteHost({
    endpoint,
    onError: () => {},
    attachmentStopTimeoutMs: 10,
    createRuntime: async () => ({
      attach: async () => ({
        stop: async () => {
          enterStop();
          await stopGate;
        },
      }),
      dispose: async () => {
        disposed++;
      },
    }),
  });
  t.after(async () => {
    releaseStop();
    await owner.close();
  });
  const socket = await connectRemoteHost(endpoint.socketPath);
  await delay(5);
  socket.destroy();
  await stopEntered;
  const closing = owner.close();
  try {
    await delay(50);
    assert.equal(
      disposed,
      1,
      "explicit owner shutdown must reach Agent disposal despite a stuck RPC cleanup",
    );
  } finally {
    releaseStop();
    await closing;
  }
});

test("superseded owner preserves active detached work and retires cleanly once idle", async (t) => {
  const { endpoint } = await endpointFixture(t);
  let activeTasks = 1;
  let superseded = true;
  let disposed = 0;
  let retired = 0;
  let retiredDone!: () => void;
  const retiredPromise = new Promise<void>((resolve) => {
    retiredDone = resolve;
  });
  const owner = await startRemoteHost({
    endpoint,
    onError: () => {},
    detachedCheckIntervalMs: 50,
    shouldRetireWhenDetached: async () => superseded && activeTasks === 0,
    onRetire: () => {
      retired++;
      retiredDone();
    },
    createRuntime: async () => ({
      attach: async () => ({ stop: async () => {} }),
      dispose: async () => {
        disposed++;
      },
    }),
  });
  t.after(() => owner.close());
  const socket = await connectRemoteHost(endpoint.socketPath);
  await delay(10);
  socket.destroy();
  await delay(90);
  assert.equal(retired, 0, "must not retire while detached task is still active");
  assert.equal(disposed, 0);

  activeTasks = 0;
  await retiredPromise;
  assert.equal(retired, 1);
  assert.equal(disposed, 1);
});

test("async retirement check aborts if a new attachment arrives before retirement commits", async (t) => {
  const { endpoint } = await endpointFixture(t);
  let allowCheckResolve!: () => void;
  let checkEntered!: () => void;
  let checkCalls = 0;
  const entered = new Promise<void>((resolve) => {
    checkEntered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    allowCheckResolve = resolve;
  });
  let retired = 0;
  let disposed = 0;
  const owner = await startRemoteHost({
    endpoint,
    onError: () => {},
    detachedCheckIntervalMs: 5_000,
    shouldRetireWhenDetached: async () => {
      if (++checkCalls === 1) {
        checkEntered();
        await gate;
        return true;
      }
      return false;
    },
    onRetire: () => {
      retired++;
    },
    createRuntime: async () => ({
      attach: async () => ({ stop: async () => {} }),
      dispose: async () => {
        disposed++;
      },
    }),
  });
  t.after(() => owner.close());
  const first = await connectRemoteHost(endpoint.socketPath);
  await delay(10);
  first.destroy();
  await entered;

  const second = await connectRemoteHost(endpoint.socketPath);
  t.after(() => second.destroy());
  allowCheckResolve();
  await delay(30);
  assert.equal(retired, 0);
  assert.equal(disposed, 0);
});
