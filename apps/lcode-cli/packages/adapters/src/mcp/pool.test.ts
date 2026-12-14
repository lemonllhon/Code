import assert from "node:assert/strict";
import test from "node:test";
import type { McpPort, McpServerConfig, McpServerStatus } from "@lcode/contracts";
import { createMcpConnectionPool } from "./pool.js";
import { createMcpStartupCatalog } from "./pool-catalog.js";

const config: McpServerConfig = {
  type: "http",
  url: "https://mcp.example.test/tools",
  isolation: "workspace",
};

function fakeAdapter(serverName: string, onClose?: () => void) {
  let connects = 0;
  let closes = 0;
  let pings = 0;
  let ping: () => Promise<boolean> = async () => true;
  let status: McpServerStatus = {
    status: "connected",
    transport: "http",
    toolCount: 0,
    updatedAt: new Date(0).toISOString(),
  };
  const adapter: McpPort = {
    async callTool() {
      return { content: [] };
    },
    async close() {
      closes += 1;
      onClose?.();
    },
    async connectConfiguredServers() {
      return { statuses: { [serverName]: status }, tools: [] };
    },
    async connectServer() {
      connects += 1;
      status = { ...status, status: "connected" };
      return status;
    },
    async disconnectServer() {
      return { ...status, status: "disconnected" };
    },
    async listTools() {
      return [];
    },
    async pingServer() {
      pings += 1;
      return await ping();
    },
    async status() {
      return { [serverName]: status };
    },
  };
  return {
    adapter,
    counts: () => ({ connects, closes, pings }),
    setPing: (next: () => Promise<boolean>) => {
      ping = next;
    },
  };
}

test("workspace identity shares leases while session isolation and distinct identities stay separate", async () => {
  const created: ReturnType<typeof fakeAdapter>[] = [];
  const pool = createMcpConnectionPool({
    idleGraceMs: 0,
    createAdapter: ({ serverName }) => {
      const fake = fakeAdapter(serverName);
      created.push(fake);
      return fake.adapter;
    },
  });
  try {
    const first = pool.acquireLease({ sessionId: "first" });
    const second = pool.acquireLease({ sessionId: "second" });
    await first.connectServer("shared", config, {
      workspaceIdentity: " remote:one ",
      workingDirectory: "/same",
    });
    await second.connectServer("shared", config, {
      workspaceIdentity: "remote:one",
      workingDirectory: "/different",
    });
    assert.equal(created.length, 1);
    await first.close();
    assert.equal(created[0]!.counts().closes, 0);
    await second.close();
    assert.equal(created[0]!.counts().closes, 1);

    const third = pool.acquireLease();
    const fourth = pool.acquireLease();
    await third.connectServer("shared", config, {
      workspaceIdentity: "remote:one",
      workingDirectory: "/same",
    });
    await fourth.connectServer("shared", config, {
      workspaceIdentity: "remote:two",
      workingDirectory: "/same",
    });
    assert.equal(pool.stats().activeConnections, 2);
    await third.connectServer("private", { ...config, isolation: "session" });
    await fourth.connectServer("private", { ...config, isolation: "session" });
    assert.equal(pool.stats().activeConnections, 4);
  } finally {
    await pool.close();
  }
});

test("idle catalog expiry releases stale descriptors and respects a renewed entry", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 0 });
  const catalog = createMcpStartupCatalog();
  t.after(() => catalog.clear());
  const { adapter } = fakeAdapter("server");
  const connecting = adapter.connectServer("server", config);
  await catalog.remember({ adapter, connecting, catalogKey: "stale" }, () => true);
  await catalog.remember({ adapter, connecting, catalogKey: "renewed" }, () => true);
  t.mock.timers.tick(60_000);
  await catalog.remember({ adapter, connecting, catalogKey: "renewed" }, () => true);
  t.mock.timers.tick(240_000);
  // 倒拨读时钟以区分「已自动摘除」和「读取时才判为过期」。
  t.mock.timers.setTime(1);
  assert.equal(catalog.read("stale", { useStartupCatalog: true }), undefined);
  assert.deepEqual(catalog.read("renewed", { useStartupCatalog: true }), []);
});

test("cached startup catalog is identity scoped and calls wait for revalidation", async (t) => {
  const { promise: ping, resolve: resolvePing } = Promise.withResolvers<boolean>();
  const { promise: pingStarted, resolve: startPing } = Promise.withResolvers<void>();
  let sent = 0;
  const tool = { serverName: "shared", toolName: "read", inputSchema: { type: "object" } };
  const pool = createMcpConnectionPool({
    idleGraceMs: 0,
    createAdapter: ({ connectionContext, serverName }) => {
      const fake = fakeAdapter(serverName);
      if (connectionContext.workspaceKey === "remote:one") {
        fake.setPing(() => {
          startPing();
          return ping;
        });
      }
      fake.adapter.listTools = async () => [tool];
      fake.adapter.callTool = async () => {
        sent += 1;
        return { content: [] };
      };
      return fake.adapter;
    },
  });
  t.after(async () => {
    resolvePing(true);
    await pool.close();
  });
  const servers = { shared: { ...config, required: true, startupReadiness: "catalog" as const } };
  const options = { workspaceIdentity: "remote:one", useStartupCatalog: true };
  const first = pool.acquireLease();
  assert.equal((await first.connectConfiguredServers(servers, options)).readyCatalogs, undefined);
  const second = pool.acquireLease();
  const warm = await second.connectConfiguredServers(servers, options);
  assert.deepEqual(warm.readyCatalogs, ["shared"]);
  assert.deepEqual(warm.tools, [tool]);
  await pingStarted;
  const call = second.callTool({ serverName: "shared", toolName: "read" });
  assert.equal(sent, 0);
  const unrelated = await pool.acquireLease().connectConfiguredServers(servers, {
    ...options,
    workspaceIdentity: "remote:two",
  });
  assert.equal(unrelated.readyCatalogs, undefined);
  assert.equal(sent, 0);
  resolvePing(true);
  await call;
  assert.equal(sent, 1);
});

test("session-isolated connections reuse discovery without sharing the live connection", async (t) => {
  const { promise: connect, resolve: finishConnect } = Promise.withResolvers<void>();
  let created = 0;
  let sent = 0;
  const tool = { serverName: "shared", toolName: "read", inputSchema: { type: "object" } };
  const pool = createMcpConnectionPool({
    idleGraceMs: 0,
    createAdapter: ({ serverName }) => {
      const { adapter } = fakeAdapter(serverName);
      const original = adapter.connectServer;
      if (++created === 2) {
        adapter.connectServer = async (...args) => {
          await connect;
          return original(...args);
        };
      }
      adapter.listTools = async () => [tool];
      adapter.callTool = async (_, options) => {
        assert.deepEqual(options?.expectedDescriptor, tool);
        sent += 1;
        return { content: [] };
      };
      return adapter;
    },
  });
  t.after(async () => {
    finishConnect();
    await pool.close();
  });
  const servers = {
    shared: { ...config, isolation: "session" as const, startupReadiness: "catalog" as const },
  };
  const options = { workspaceIdentity: "remote:one", useStartupCatalog: true };
  const first = pool.acquireLease();
  await first.connectConfiguredServers(servers, options);
  await first.close();
  const second = pool.acquireLease();
  assert.deepEqual((await second.connectConfiguredServers(servers, options)).readyCatalogs, [
    "shared",
  ]);
  assert.equal(created, 2);
  const call = second.callTool({ serverName: "shared", toolName: "read" });
  assert.equal(sent, 0);
  finishConnect();
  await call;
  assert.equal(sent, 1);
});

test("concurrent revalidation pings and reconnects once without replacing the leased entry", async () => {
  const fake = fakeAdapter("shared");
  const pool = createMcpConnectionPool({ createAdapter: () => fake.adapter, idleGraceMs: 0 });
  try {
    const first = pool.acquireLease();
    const second = pool.acquireLease();
    await first.connectServer("shared", config);
    await second.connectServer("shared", config);
    const pingResult = Promise.withResolvers<boolean>();
    fake.setPing(() => pingResult.promise);
    const a = first.connectServer("shared", config, { revalidate: true });
    const b = second.connectServer("shared", config, { revalidate: true });
    pingResult.resolve(false);
    await Promise.all([a, b]);
    assert.deepEqual(fake.counts(), { connects: 2, closes: 0, pings: 1 });
    assert.equal((await second.status()).shared?.status, "connected");
    assert.deepEqual(await first.callTool({ serverName: "shared", toolName: "noop" }), {
      content: [],
    });
  } finally {
    await pool.close();
  }
});

for (const operation of ["close", "reconfigure"] as const) {
  test(`lease ${operation} fences new connections while closing`, async () => {
    const closed: string[] = [];
    let lease: McpPort;
    let inserted: Promise<McpServerStatus> | undefined;
    const pool = createMcpConnectionPool({
      idleGraceMs: 0,
      createAdapter: ({ serverName }) =>
        fakeAdapter(serverName, () => {
          closed.push(serverName);
          if (serverName === "first") {
            inserted = lease.connectServer("added-during-cleanup", config);
          }
        }).adapter,
    });
    try {
      lease = pool.acquireLease();
      await lease.connectServer("first", config);
      await lease.connectServer("second", config);
      if (operation === "close") {
        await lease.close();
        if (inserted) await assert.rejects(inserted, /closed/);
      } else {
        await lease.connectConfiguredServers({});
        // reconfigure 只清理快照中的旧 server；它不是关闭 admission，重入连接可成功加入新配置。
        await inserted;
      }
      assert.deepEqual(closed, ["first", "second"]);
    } finally {
      await pool.close();
    }
  });
}

test("pool close attempts every adapter even when one close fails", async () => {
  const closed: string[] = [];
  const pool = createMcpConnectionPool({
    createAdapter: ({ serverName }) =>
      fakeAdapter(serverName, () => {
        closed.push(serverName);
        if (serverName === "first") throw new Error("fixture close failure");
      }).adapter,
  });
  const lease = pool.acquireLease();
  await lease.connectServer("first", config);
  await lease.connectServer("second", config);
  await pool.close();
  assert.deepEqual(closed, ["first", "second"]);
  assert.deepEqual(pool.stats(), { activeConnections: 0, pendingCloseConnections: 0 });
  assert.throws(() => pool.acquireLease(), /pool is closed/);
});

test("default idle grace keeps released MCP connection warm across 180s and closes at 900s", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"], now: 0 });
  const created: ReturnType<typeof fakeAdapter>[] = [];
  const pool = createMcpConnectionPool({
    createAdapter: ({ serverName }) => {
      const fake = fakeAdapter(serverName);
      created.push(fake);
      return fake.adapter;
    },
  });
  try {
    const lease = pool.acquireLease({ sessionId: "sess-a" });
    await lease.connectServer("context7", config, { workingDirectory: "/ws" });
    await lease.close();
    assert.equal(created[0]!.counts().closes, 0);

    // 原 180s 窗口已过但未到 900s：连接仍保持热态可供下次会话/恢复直接零握手复用
    t.mock.timers.tick(180_000);
    await Promise.resolve();
    assert.equal(created[0]!.counts().closes, 0);

    // 达到 900s（15 分钟）后自动关闭回收
    t.mock.timers.tick(720_000);
    await Promise.resolve();
    assert.equal(created[0]!.counts().closes, 1);
  } finally {
    await pool.close();
  }
});

test("default optional MCP servers reuse verified workspace startup catalog after idle close while explicit startupReadiness=connection waits", async (t) => {
  const { promise: reconnectGate, resolve: finishReconnect } = Promise.withResolvers<void>();
  let connectAttempt = 0;
  const tool = { serverName: "docs", toolName: "lookup", inputSchema: { type: "object" } };
  const pool = createMcpConnectionPool({
    idleGraceMs: 0,
    createAdapter: ({ serverName }) => {
      const { adapter } = fakeAdapter(serverName);
      const original = adapter.connectServer;
      const attempt = ++connectAttempt;
      if (attempt >= 2) {
        adapter.connectServer = async (...args) => {
          await reconnectGate;
          return original(...args);
        };
      }
      adapter.listTools = async () => [tool];
      return adapter;
    },
  });
  t.after(async () => {
    finishReconnect();
    await pool.close();
  });

  const optionalServers: Record<string, McpServerConfig> = { docs: { ...config } };
  const connectOpts = { workspaceIdentity: "ws-opt", useStartupCatalog: true };
  const first = pool.acquireLease();
  await first.connectConfiguredServers(optionalServers, connectOpts);
  await first.close();

  // Re-acquiring after idle close returns immediately from cached verified catalog without blocking on reconnectGate!
  const second = pool.acquireLease();
  const warmSnapshot = await second.connectConfiguredServers(optionalServers, connectOpts);
  assert.deepEqual(warmSnapshot.readyCatalogs, ["docs"]);
  assert.deepEqual(warmSnapshot.tools, [tool]);

  // Explicit startupReadiness="connection" does not return until reconnectGate resolves.
  let explicitResolved = false;
  const third = pool.acquireLease();
  const explicitPromise = third
    .connectConfiguredServers(
      { docs: { ...config, startupReadiness: "connection" } },
      { workspaceIdentity: "ws-explicit", useStartupCatalog: true },
    )
    .then((res) => {
      explicitResolved = true;
      return res;
    });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(explicitResolved, false);
  finishReconnect();
  await explicitPromise;
  assert.equal(explicitResolved, true);
});
