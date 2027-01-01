import assert from "node:assert/strict";
import test from "node:test";
import type { RemoteTarget } from "@lcode/shared";
import { createWindowRemoteConnectionRegistry } from "./windowRemoteConnectionRegistry.js";
import type { WindowRemoteConnectionCloseEvent } from "./windowRemoteConnectionRegistry.js";

const targets: RemoteTarget[] = [
  { kind: "ssh", host: "example.invalid", username: "tester" },
  { kind: "wsl", distro: "TestDistro", user: "tester" },
  { kind: "docker", container: "test-container" },
];

function disconnectedFixture() {
  const closing = Promise.withResolvers<void>();
  const attempts: {
    close: (event: WindowRemoteConnectionCloseEvent) => void;
    disposals: number;
  }[] = [];
  const disposeErrors: unknown[] = [];
  let id = 0;
  const registry = createWindowRemoteConnectionRegistry({
    createId: () => `disconnected-${++id}`,
    onConnectionDisposeError: (error) => disposeErrors.push(error),
    connect: async () => {
      const attempt = { close: (_event: WindowRemoteConnectionCloseEvent) => {}, disposals: 0 };
      attempts.push(attempt);
      return {
        services: {},
        onDidClose: (listener: typeof attempt.close) => {
          attempt.close = listener;
          return { dispose() {} };
        },
        dispose() {
          attempt.disposals++;
          return attempts[0] === attempt ? closing.promise : Promise.resolve();
        },
      };
    },
  });
  const connect = (requestId: string, target = targets[0]!) =>
    registry.connect({ requestId, target, remoteAssets: {} });
  return { registry, attempts, closing, connect, disposeErrors };
}

const disconnected = { exitCode: -1, signal: null };
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

test("a disconnected transport is disposed immediately and same-device reconnect waits for it", async () => {
  const f = disconnectedFixture();
  const original = await f.connect("first");
  f.attempts[0]!.close(disconnected);
  assert.equal(f.registry.getSession(original.remoteSessionId)?.state, "disconnected");
  const next = f.connect("next");
  await flush();
  assert.equal(f.attempts[0]!.disposals, 1, "the old handle cannot wait for window shutdown");
  assert.equal(f.attempts.length, 1, "no new backend before old cleanup completes");
  await f.connect("other-device", targets[1]!);
  assert.equal(f.attempts.length, 2, "another device is independent");
  f.closing.resolve();
  const replacement = await next;
  f.attempts[0]!.close(disconnected);
  assert.equal(f.registry.getSession(replacement.remoteSessionId)?.state, "online");
  await f.registry.dispose();
  assert.deepEqual(
    f.attempts.map((attempt) => attempt.disposals),
    [1, 1, 1],
  );
});

test("failed disconnected cleanup blocks replacement and remains visible at window shutdown", async () => {
  const f = disconnectedFixture();
  await f.connect("first");
  f.attempts[0]!.close(disconnected);
  const next = assert.rejects(f.connect("next"), /Resource cleanup failed/);
  f.closing.reject(new Error("remote drain failed"));
  await next;
  assert.equal(f.attempts.length, 1);
  assert.equal(f.disposeErrors.length, 1);
  await assert.rejects(f.connect("retry"), /Resource cleanup failed/);
  await assert.rejects(f.registry.dispose(), /Remote connection cleanup failed/);
  assert.equal(f.attempts[0]!.disposals, 1);
});

test("cancelling a replacement waiting for transport cleanup never starts its backend", async () => {
  const f = disconnectedFixture();
  await f.connect("first");
  f.attempts[0]!.close(disconnected);
  const next = assert.rejects(f.connect("next"), /已取消/);
  f.registry.cancelConnect("next");
  await next;
  f.closing.resolve();
  await flush();
  assert.equal(f.attempts.length, 1);
  await f.registry.dispose();
});

test("window shutdown waits for disconnected cleanup after its logical session is removed", async () => {
  const f = disconnectedFixture();
  const original = await f.connect("first");
  f.attempts[0]!.close(disconnected);
  const removing = f.registry.disposeSession(original.remoteSessionId);
  let stopped = false;
  const stopping = f.registry.dispose().then(() => {
    stopped = true;
  });
  await flush();
  assert.equal(stopped, false);
  f.closing.resolve();
  await Promise.all([removing, stopping]);
  assert.equal(f.attempts[0]!.disposals, 1);
});

test("a synchronous reconnect from the close notification waits for original disposal", async () => {
  const gate = Promise.withResolvers<void>();
  let listener: (event: WindowRemoteConnectionCloseEvent) => void = () => {};
  let attempts = 0;
  let id = 0;
  let replacement: Promise<unknown> | undefined;
  const registry = createWindowRemoteConnectionRegistry({
    createId: () => `sync-${++id}`,
    onSessionClosed: () => {
      replacement = registry.connect({ requestId: "next", target: targets[0]!, remoteAssets: {} });
    },
    connect: async () => {
      const first = ++attempts === 1;
      return {
        services: {},
        onDidClose: (callback: typeof listener) => {
          listener = callback;
          return { dispose() {} };
        },
        dispose: () => (first ? gate.promise : Promise.resolve()),
      };
    },
  });
  await registry.connect({ requestId: "first", target: targets[0]!, remoteAssets: {} });
  listener(disconnected);
  await flush();
  assert.equal(attempts, 1);
  gate.resolve();
  await replacement;
  assert.equal(attempts, 2);
  await registry.dispose();
});

test("workspace lookup preserves explicit logical sessions without weakening ambiguous legacy routing", async (t) => {
  for (const target of targets) {
    let serial = 0;
    const registry = createWindowRemoteConnectionRegistry({
      createId: () => `${target.kind}-${++serial}`,
      connect: async () => ({ services: {}, dispose() {} }),
    });
    t.after(() => registry.dispose());
    const scope = { workspacePath: "/fixture/mixed", workspaceIdentity: "fixture-identity" };
    const first = await registry.connect({
      requestId: "first",
      target,
      remoteAssets: {},
      ...scope,
    });
    const second = await registry.connect({
      requestId: "second",
      target,
      remoteAssets: {},
      ...scope,
    });
    assert.throws(() => registry.findSessionForWorkspace(scope), /多个 logical session/);
    for (const session of [first, second]) {
      assert.equal(
        registry.findSessionForWorkspace({ ...scope, remoteSessionId: session.remoteSessionId })
          ?.remoteSessionId,
        session.remoteSessionId,
      );
    }
    for (const wrong of [
      { ...scope, remoteSessionId: "missing" },
      { ...scope, remoteSessionId: "" },
      { ...scope, remoteSessionId: 42 as unknown as string },
      { ...scope, remoteSessionId: first.remoteSessionId, workspacePath: "/wrong" },
      { ...scope, remoteSessionId: first.remoteSessionId, workspaceIdentity: "other" },
    ])
      assert.throws(() => registry.findSessionForWorkspace(wrong));
    await registry.disposeSession(first.remoteSessionId);
    assert.throws(() =>
      registry.findSessionForWorkspace({ ...scope, remoteSessionId: first.remoteSessionId }),
    );
    assert.equal(registry.findSessionForWorkspace(scope)?.remoteSessionId, second.remoteSessionId);
    const unbound = await registry.connect({
      requestId: "unbound-device",
      target,
      remoteAssets: {},
      workspacePath: "/fixture/unbound",
    });
    assert.throws(
      () =>
        registry.findSessionForWorkspace({
          workspacePath: "/fixture/unbound",
          remoteSessionId: unbound.remoteSessionId,
        }),
      /workspaceIdentity/,
    );
  }
});

test("registry shutdown waits for every transport even when one disposal throws synchronously", async () => {
  const gate = Promise.withResolvers<void>();
  const calls: string[] = [];
  let id = 0;
  let settled = false;
  const registry = createWindowRemoteConnectionRegistry({
    createId: () => `shutdown-${++id}`,
    connect: async ({ target }) => ({
      services: {},
      dispose: () => {
        calls.push(target.kind);
        if (target.kind === "ssh") throw new Error("sync close failed");
        return gate.promise;
      },
    }),
  });
  for (const target of targets.slice(0, 2))
    await registry.connect({ requestId: target.kind, target, remoteAssets: {} });
  const closing = registry.dispose();
  const checked = assert.rejects(closing, AggregateError).then(() => {
    settled = true;
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(calls.sort(), ["ssh", "wsl"]);
  assert.equal(settled, false);
  gate.resolve();
  await checked;
  await assert.rejects(registry.dispose(), AggregateError);
  assert.equal(calls.length, 2);
});

test("a throwing close subscription cannot skip the physical connection owner", async () => {
  let closed = 0;
  const registry = createWindowRemoteConnectionRegistry({
    createId: () => "close-subscription",
    connect: async () => ({
      services: {},
      onDidClose: () => ({
        dispose: () => {
          throw new Error("unsubscribe failed");
        },
      }),
      dispose: () => {
        closed++;
      },
    }),
  });
  await registry.connect({ requestId: "request", target: targets[0]!, remoteAssets: {} });
  await assert.rejects(registry.dispose(), AggregateError);
  assert.equal(closed, 1);
});

test("native IO holds the original WSL transport until release and rejects stale device generations", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const services = { marker: "original-device" };
  let disposed = 0;
  const registry = createWindowRemoteConnectionRegistry({
    createId: () => "native-device",
    wslIdleTtlMs: 100,
    connect: async () => ({
      services,
      dispose: () => {
        disposed++;
      },
    }),
  });
  t.after(() => registry.dispose());
  const session = await registry.connect({
    requestId: "native-request",
    target: targets[1]!,
    remoteAssets: {},
  });
  const generation = registry.getSession(session.remoteSessionId)!.generation;
  assert.equal(registry.resolveDeviceServices(session.remoteSessionId, generation), services);
  assert.throws(
    () => registry.resolveDeviceServices(session.remoteSessionId, generation + 1),
    /changed/,
  );
  const release = registry.retainNativeOperation(session.remoteSessionId, generation);
  await registry.disposeSession(session.remoteSessionId);
  t.mock.timers.tick(1000);
  assert.equal(disposed, 0);
  assert.throws(
    () => registry.resolveDeviceServices(session.remoteSessionId, generation),
    /changed/,
  );
  release();
  release();
  t.mock.timers.tick(100);
  await Promise.resolve();
  assert.equal(disposed, 1);
});

test("cached SSH connection releases only its last idle workspace owner", async () => {
  const releases: string[] = [];
  let id = 0;
  let disposed = 0;
  const target = targets[0]!;
  const registry = createWindowRemoteConnectionRegistry({
    createId: () => `memory-${++id}`,
    connect: async () => ({
      services: {},
      dispose: () => {
        disposed++;
      },
    }),
    releaseWorkspace: async (_services, context) => {
      releases.push(context.workspaceIdentity || context.workspacePath);
    },
  });
  const connect = (requestId: string) =>
    registry.connect({
      requestId,
      target,
      remoteAssets: {},
      workspacePath: "/fixture",
      workspaceIdentity: "memory-fixture",
    });
  const first = await connect("first");
  const second = await connect("second");
  await registry.disposeSession(first.remoteSessionId);
  assert.deepEqual(releases, []);
  registry.setWorkspaceRunningTaskCount({
    workspacePath: "/fixture",
    workspaceIdentity: "memory-fixture",
    runningTaskCount: 1,
  });
  await registry.disposeSession(second.remoteSessionId);
  assert.deepEqual(releases, []);
  registry.setWorkspaceRunningTaskCount({
    workspacePath: "/fixture",
    workspaceIdentity: "memory-fixture",
    runningTaskCount: 0,
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(releases, ["memory-fixture"]);
  assert.equal(disposed, 0, "SSH transport cache stays alive after its Agent is reclaimed");
  await registry.dispose();
  assert.equal(disposed, 1);
});

test("SSH reattach waits for the previous workspace cleanup and keeps its new generation", async () => {
  const release = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  let id = 0;
  const registry = createWindowRemoteConnectionRegistry({
    createId: () => `reattach-${++id}`,
    connect: async () => ({ services: {}, dispose: () => {} }),
    releaseWorkspace: async () => {
      entered.resolve();
      await release.promise;
    },
  });
  const connect = (requestId: string) =>
    registry.connect({
      requestId,
      target: targets[0]!,
      remoteAssets: {},
      workspacePath: "/fixture",
      workspaceIdentity: "memory-fixture",
    });
  const first = await connect("first");
  const closing = registry.disposeSession(first.remoteSessionId);
  await entered.promise;
  let ready = false;
  const next = connect("next").then((session) => {
    ready = true;
    return session;
  });
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(ready, false);
  release.resolve();
  await closing;
  const session = await next;
  assert.equal(registry.getSession(session.remoteSessionId)?.state, "online");
  await registry.dispose();
});

test("SSH direct, Cloudflare, default proxy and saved profiles use separate physical connections", async () => {
  const { registry, attempts } = fixture();
  const target = { kind: "ssh" as const, host: "example.invalid", username: "tester" };
  const direct = registry.connect({ requestId: "direct", target, remoteAssets: {} });
  const proxied = registry.connect({
    requestId: "proxied",
    target: { ...target, useProxy: true },
    remoteAssets: {},
  });
  const sameProxy = registry.connect({
    requestId: "same-proxy",
    target: { ...target, useProxy: true },
    remoteAssets: {},
  });
  const savedProxies = ["first", "second", "first"].map((proxyProfileId, index) =>
    registry.connect({
      requestId: `saved-${index}`,
      target: { ...target, useProxy: true, proxyProfileId },
      remoteAssets: {},
    }),
  );
  const tunnels = ["first", "second"].map((id) =>
    registry.connect({
      requestId: `tunnel-${id}`,
      target: { ...target, cloudflareAccess: true },
      remoteAssets: {},
    }),
  );
  assert.equal(attempts.length, 5);
  for (const attempt of attempts) attempt.finish();
  await Promise.all([direct, proxied, sameProxy, ...savedProxies, ...tunnels]);
  await registry.dispose();
});
function fixture() {
  let id = 0;
  const attempts: {
    signal: AbortSignal;
    finish: () => void;
    disposals: number;
  }[] = [];
  const registry = createWindowRemoteConnectionRegistry({
    createId: () => `session-${++id}`,
    connect: ({ signal }) =>
      new Promise<{ services: object; dispose(): void }>((resolve) => {
        const attempt = {
          signal,
          disposals: 0,
          finish: () =>
            resolve({
              services: {},
              dispose: () => {
                attempt.disposals += 1;
              },
            }),
        };
        attempts.push(attempt);
      }),
  });
  return { registry, attempts };
}

for (const target of targets) {
  test(`${target.kind}: last waiter cancellation aborts and retry cannot reuse the retired entry`, async () => {
    const { registry, attempts } = fixture();
    const first = registry.connect({ requestId: "first", target, remoteAssets: {} });
    const rejected = assert.rejects(first, /已取消/);
    registry.cancelConnect("first");
    await rejected;
    assert.equal(attempts[0]!.signal.aborted, true);
    const second = registry.connect({ requestId: "second", target, remoteAssets: {} });
    assert.equal(attempts.length, 2);
    attempts[0]!.finish();
    attempts[1]!.finish();
    const session = await second;
    assert.equal(registry.getSession(session.remoteSessionId)?.state, "online");
    assert.equal(attempts[0]!.disposals, 1, "late old handle is disposed exactly once");
    await registry.dispose();
    assert.equal(attempts[1]!.disposals, 1);
  });
}

for (const target of targets.filter((target) => target.kind !== "docker")) {
  test(`${target.kind}: one cancelled waiter preserves the other shared owner`, async () => {
    const { registry, attempts } = fixture();
    const first = registry.connect({ requestId: "first", target, remoteAssets: {} });
    const rejected = assert.rejects(first, /已取消/);
    const second = registry.connect({ requestId: "second", target, remoteAssets: {} });
    registry.cancelConnect("first");
    await rejected;
    assert.equal(attempts.length, 1);
    assert.equal(attempts[0]!.signal.aborted, false);
    attempts[0]!.finish();
    await second;
    await registry.dispose();
    assert.equal(attempts[0]!.disposals, 1);
  });
}

test("shutdown disposes a handle that arrives after disposal began", async () => {
  const { registry, attempts } = fixture();
  const connecting = registry.connect({
    requestId: "first",
    target: targets[2]!,
    remoteAssets: {},
  });
  const rejected = assert.rejects(connecting, /已取消/);
  await registry.dispose();
  await rejected;
  attempts[0]!.finish();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(attempts[0]!.disposals, 1);
});
