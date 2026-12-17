import assert from "node:assert/strict";
import test from "node:test";
import {
  createRuntimeMemoryBudget,
  runtimeMemoryBudget,
  RuntimeMemoryBudgetError,
  RUNTIME_MEMORY_SAMPLE_PREFIX,
} from "@lcode/shared/node";
import { LCodeAgentProcessManager } from "./lcodeAgentProcessManager.js";

const workspace = { workspacePath: process.cwd() };
const commandResolver = () => ({
  command: process.execPath,
  args: ["-e", "process.stdin.resume(); process.stdin.on('end', () => process.exit(0))"],
});

test(
  "owned numeric samples update the original lease; root exit clears observed RSS before release",
  { timeout: 10_000 },
  async (t) => {
    const sampled = Promise.withResolvers<void>();
    const observations: number[] = [];
    let released = 0;
    t.mock.method(runtimeMemoryBudget, "acquire", async () => ({
      heapMb: 512,
      reservationBytes: 768 * 1024 * 1024,
      observeRss(bytes: number) {
        observations.push(bytes);
        if (bytes > 0) sampled.resolve();
      },
      release() {
        released++;
      },
    }));
    const manager = new LCodeAgentProcessManager({
      commandResolver: () => ({
        command: process.execPath,
        args: [
          "-e",
          `process.stderr.write(${JSON.stringify(RUNTIME_MEMORY_SAMPLE_PREFIX)}+JSON.stringify({version:1,pid:process.pid,at:Date.now(),rssBytes:123456,heapUsedBytes:123,heapLimitBytes:1000,externalBytes:0,arrayBufferBytes:0,sources:{readReturnedChars:0,readPeakChars:0,searchReturnedBytes:0,searchPeakBytes:0}})+"\\n");process.stdin.resume();process.stdin.on("end",()=>process.exit(0));`,
        ],
      }),
    });
    try {
      await manager.getClient(workspace);
      await sampled.promise;
    } finally {
      await manager.disposeAllAndWait();
    }
    assert.deepEqual(observations, [123456, 0]);
    assert.equal(released, 1);
  },
);

test("memory refusal never publishes a process owner", async (t) => {
  const warn = t.mock.method(console, "warn", (..._args: unknown[]) => {});
  t.mock.method(runtimeMemoryBudget, "acquire", async () => {
    throw new RuntimeMemoryBudgetError("agent", "startup-reservations");
  });
  const manager = new LCodeAgentProcessManager({ commandResolver });
  await assert.rejects(manager.getClient(workspace, "conversation-history"), /memory budget/);
  const diagnostic = warn.mock.calls.find((call) =>
    call.arguments.includes("LCode agent memory budget refused"),
  );
  assert.deepEqual(diagnostic?.arguments[2], {
    startupSource: "conversation-history",
    role: "agent",
    lane: "primary",
    reason: "startup-reservations",
    decision: undefined,
  });
  assert.deepEqual(manager.listOwnedWorkspaceTargets(), []);
  await manager.disposeAllAndWait();
});

test("plugin and MCP status admission use the auxiliary role while chat retains its own role", async (t) => {
  const roles: string[] = [];
  t.mock.method(
    runtimeMemoryBudget,
    "acquire",
    async (role: Parameters<typeof runtimeMemoryBudget.acquire>[0]) => {
      roles.push(role);
      throw new Error("fixture memory refusal");
    },
  );
  for (const lane of [undefined, "plugin", "mcp-status"] as const) {
    const manager = new LCodeAgentProcessManager({ commandResolver, lane });
    try {
      await assert.rejects(manager.getClient(workspace), /fixture memory refusal/);
      assert.deepEqual(manager.listOwnedWorkspaceTargets(), []);
    } finally {
      await manager.disposeAllAndWait();
    }
  }
  assert.deepEqual(roles, ["agent", "auxiliary-agent", "auxiliary-agent"]);
});

test(
  "six cold workspace clients keep working under the simulated 16 GiB budget",
  { timeout: 30_000 },
  async (t) => {
    const mib = 1024 * 1024;
    let availableBytes = 8192 * mib;
    const budget = createRuntimeMemoryBudget(async () => ({
      limitBytes: 16384 * mib,
      availableBytes,
    }));
    let owned = 0;
    t.mock.method(
      runtimeMemoryBudget,
      "acquire",
      async (...[role, options]: Parameters<typeof runtimeMemoryBudget.acquire>) => {
        const lease = await budget.acquire(role, options);
        owned++;
        let observed = 0;
        return {
          ...lease,
          observeRss(bytes: number) {
            availableBytes += observed - bytes;
            observed = bytes;
            lease.observeRss!(bytes);
          },
          release() {
            availableBytes += observed;
            observed = 0;
            owned--;
            lease.release();
          },
        };
      },
    );
    const sample = {
      version: 1,
      rssBytes: 200 * mib,
      heapUsedBytes: 100 * mib,
      heapLimitBytes: 2048 * mib,
      externalBytes: 0,
      arrayBufferBytes: 0,
      sources: {
        readReturnedChars: 0,
        readPeakChars: 0,
        searchReturnedBytes: 0,
        searchPeakBytes: 0,
      },
    };
    const script = `
    process.stderr.write(${JSON.stringify(RUNTIME_MEMORY_SAMPLE_PREFIX)} + JSON.stringify({ ...${JSON.stringify(sample)}, pid: process.pid, at: Date.now() }) + '\\n');
    const lines = require('node:readline').createInterface({ input: process.stdin });
    lines.on('line', line => {
      const request = JSON.parse(line);
      if (request.method) process.stdout.write(JSON.stringify({ id: request.id, result: { pid: process.pid, heapLimit: require('node:v8').getHeapStatistics().heap_size_limit } }) + '\\n');
    });
    lines.on('close', () => process.exit(0));`;
    const manager = new LCodeAgentProcessManager({
      commandResolver: () => ({ command: process.execPath, args: ["-e", script] }),
    });
    try {
      const clients = await Promise.all(
        Array.from({ length: 6 }, (_, index) =>
          manager.getClient({
            ...workspace,
            workspaceIdentity: `memory-workspace-${index}`,
          }),
        ),
      );
      const results = await Promise.all(
        clients.map((client) =>
          client.request<{ pid: number; heapLimit: number }>("runtime/capabilities", {}),
        ),
      );
      assert.equal(new Set(results.map((result) => result.pid)).size, 6);
      assert.ok(results.every((result) => result.heapLimit >= 2048 * mib));
      assert.equal(owned, 6);
      assert.equal(manager.listOwnedWorkspaceTargets().length, 6);
    } finally {
      await manager.disposeAllAndWait();
    }
    assert.equal(owned, 0);
    assert.equal(availableBytes, 8192 * mib);
  },
);

test("dispose during memory admission releases the reservation without spawning", async (t) => {
  const admission = Promise.withResolvers<{ heapMb: number; release(): void }>();
  const entered = Promise.withResolvers<void>();
  let released = 0;
  t.mock.method(runtimeMemoryBudget, "acquire", () => {
    entered.resolve();
    return admission.promise;
  });
  const manager = new LCodeAgentProcessManager({ commandResolver });
  const starting = manager.getClient(workspace);
  const rejected = assert.rejects(starting, /cancelled/);
  await entered.promise;
  const closing = manager.disposeAllAndWait();
  admission.resolve({
    heapMb: 256,
    release: () => {
      released++;
    },
  });
  await rejected;
  await closing;
  assert.equal(released, 1);
  assert.deepEqual(manager.listOwnedWorkspaceTargets(), []);
});

test("startup preparation runs within the existing recovery and memory admission boundaries", async (t) => {
  const firstAdmission = Promise.withResolvers<void>();
  const launchStarted = Promise.withResolvers<void>();
  const readEnvironment = Promise.withResolvers<void>();
  const releaseEnvironment = Promise.withResolvers<void>();
  const steps: string[] = [];
  t.mock.method(runtimeMemoryBudget, "acquire", async () => {
    steps.push("budget");
    throw new Error("fixture memory refusal");
  });
  const manager = new LCodeAgentProcessManager({
    commandResolver: () => {
      launchStarted.resolve();
      return commandResolver();
    },
    waitForSpawnAdmission: async () => {
      steps.push("admission");
      await firstAdmission.promise;
    },
    resolveSpawnEnv: async () => {
      steps.push("env");
      readEnvironment.resolve();
      await releaseEnvironment.promise;
      return {};
    },
  });
  const starting = assert.rejects(manager.getClient(workspace), /fixture memory refusal/);
  await launchStarted.promise;
  const beforeFirstAdmission = [...steps];
  firstAdmission.resolve();
  await readEnvironment.promise;
  const duringPreparation = [...steps];
  releaseEnvironment.resolve();
  try {
    await starting;
    assert.ok(!beforeFirstAdmission.includes("env"));
    assert.deepEqual(duringPreparation, ["admission", "env"]);
    assert.deepEqual(steps, ["admission", "env", "admission", "budget"]);
    assert.deepEqual(manager.listOwnedWorkspaceTargets(), []);
  } finally {
    await manager.disposeAllAndWait();
  }
});

test("spawn failure releases its lease so a later request can retry", async (t) => {
  const reservations = new Set<symbol>();
  t.mock.method(runtimeMemoryBudget, "acquire", async () => {
    const token = Symbol();
    reservations.add(token);
    return {
      heapMb: 256,
      release: () => {
        reservations.delete(token);
      },
    };
  });
  const manager = new LCodeAgentProcessManager({
    commandResolver: () => ({ command: "lcode-memory-fixture-does-not-exist" }),
  });
  const client = await manager.getClient(workspace);
  await assert.rejects(client.request("runtime/capabilities", {}, undefined, { timeoutMs: 1000 }));
  await manager.disposeAllAndWait();
  assert.equal(reservations.size, 0);
});

test("Agent reservation stays owned until the existing process-tree cleanup barrier completes", async (t) => {
  let released = 0;
  t.mock.method(runtimeMemoryBudget, "acquire", async () => ({
    heapMb: 256,
    release: () => {
      released++;
    },
  }));
  const manager = new LCodeAgentProcessManager({ commandResolver });
  const client = await manager.getClient(workspace);
  const cleanup = client.disposeAndWait.bind(client);
  const exited = Promise.withResolvers<void>();
  const releaseCleanup = Promise.withResolvers<void>();
  t.mock.method(client, "disposeAndWait", async () => {
    await cleanup();
    exited.resolve();
    await releaseCleanup.promise;
  });
  const closing = manager.disposeAllAndWait();
  await exited.promise;
  assert.equal(released, 0);
  releaseCleanup.resolve();
  await closing;
  assert.equal(released, 1);
});

test(
  "an idle-release reply cannot retire an Agent acquired by newer demand",
  { timeout: 15_000 },
  async (t) => {
    const manager = new LCodeAgentProcessManager({
      commandResolver: () => ({
        command: process.execPath,
        args: [
          "-e",
          `
        const lines = require('node:readline').createInterface({ input: process.stdin });
        lines.on('line', line => {
          const request = JSON.parse(line);
          if (request.method !== 'workspace/readIdleState') throw new Error('unexpected probe');
          process.stdout.write(JSON.stringify({ id: request.id, result: { idle: true } }) + '\\n');
        });
      `,
        ],
      }),
    });
    t.after(() => manager.disposeAllAndWait());
    assert.equal(await manager.releaseIdleWorkspace(workspace), false);
    const client = await manager.getClient(workspace);
    const request = client.request.bind(client);
    const reply = Promise.withResolvers<{ idle: boolean }>();
    t.mock.method(client, "request", () => reply.promise);
    const probe = manager.releaseIdleWorkspace(workspace);
    assert.equal(await manager.getClient(workspace), client);
    reply.resolve({ idle: true });
    assert.equal(await probe, false);
    assert.equal(manager.getExistingClient(workspace), client);

    t.mock.method(client, "request", async () => ({ idle: false }));
    assert.equal(await manager.releaseIdleWorkspace(workspace), false);
    t.mock.method(client, "request", async () => {
      throw new Error("legacy fixture");
    });
    assert.equal(await manager.releaseIdleWorkspace(workspace), false);
    t.mock.method(client, "request", request);
    assert.equal(await manager.releaseIdleWorkspace(workspace), true);
    assert.equal(manager.getResourceCounts().live, 0);
    assert.notEqual(await manager.getClient(workspace), client);
  },
);

test(
  "a busy workspace retires on a later stdio idle notice only while its intent is current",
  { timeout: 15_000 },
  async (t) => {
    const cleaned = Promise.withResolvers<void>();
    const manager = new LCodeAgentProcessManager({
      onProcessCleanupCompleted: async () => cleaned.resolve(),
      commandResolver: () => ({
        command: process.execPath,
        args: [
          "-e",
          `
        const lines = require('node:readline').createInterface({ input: process.stdin });
        let idle = false;
        const send = (message) => process.stdout.write(JSON.stringify(message) + '\\n');
        lines.on('line', (line) => {
          const request = JSON.parse(line);
          if (request.method === 'workspace/readPresentation') idle = true;
          if (request.method === 'session/events') idle = false;
          send({ id: request.id, result: { idle } });
          if (request.method === 'workspace/readPresentation') send({ method: 'workspace/idle', params: {} });
        });
      `,
        ],
      }),
    });
    t.after(() => manager.disposeAllAndWait());
    const client = await manager.getClient(workspace);
    assert.equal(await manager.releaseIdleWorkspace(workspace), false);
    assert.equal(manager.getExistingClient(workspace), client);
    manager.cancelIdleWorkspaceRelease(workspace);
    const notification = Promise.withResolvers<void>();
    const noticeListener = client.onNotification(({ method }) => {
      if (method === "workspace/idle") notification.resolve();
    });
    await client.request("workspace/readPresentation", {}, undefined, { lifecycle: "observation" });
    await notification.promise;
    noticeListener.dispose();
    assert.equal(client.pendingRequestCount, 0);
    assert.equal(manager.getExistingClient(workspace), client);

    // 重新离开后按新的意图回收，之前取消的通知不能为它结算。
    await client.request("session/events", {}, undefined, { lifecycle: "observation" });
    assert.equal(await manager.releaseIdleWorkspace(workspace), false);
    await client.request("workspace/readPresentation", {}, undefined, { lifecycle: "observation" });
    await Promise.race([
      cleaned.promise,
      new Promise<never>((_, reject) => {
        const timer = setTimeout(() => reject(new Error("Agent did not retire")), 5_000);
        timer.unref();
      }),
    ]);
    assert.equal(manager.getExistingClient(workspace), undefined);
  },
);

test("concurrent worktree maintenance shares a cold Agent and settles it after the last request", async (t) => {
  let reservations = 0;
  t.mock.method(runtimeMemoryBudget, "acquire", async () => {
    reservations++;
    return {
      heapMb: 256,
      release: () => {
        reservations--;
      },
    };
  });
  const manager = new LCodeAgentProcessManager({ commandResolver });
  const lifecycle: string[] = [];
  manager.onRuntimeLifecycle(({ state }) => lifecycle.push(state));
  const first = Promise.withResolvers<void>();
  const bothEntered = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  t.after(async () => {
    first.resolve();
    second.resolve();
    await manager.disposeAllAndWait();
  });
  let clientUsed: unknown;
  const a = manager.withMaintenanceClient(workspace, async (client) => {
    clientUsed = client;
    await first.promise;
  });
  const b = manager.withMaintenanceClient(workspace, async (client) => {
    assert.equal(client, clientUsed);
    bothEntered.resolve();
    await second.promise;
    throw new Error("maintenance fixture failed");
  });
  await bothEntered.promise;
  assert.equal(reservations, 1);
  assert.equal(manager.getExistingClient(workspace), undefined);
  first.resolve();
  await a;
  assert.equal(reservations, 1);
  second.resolve();
  await assert.rejects(b, /maintenance fixture failed/);
  assert.equal(reservations, 0);
  assert.equal(manager.getResourceCounts().live, 0);
  assert.deepEqual(lifecycle, []);
});

test(
  "normal workspace demand adopts the maintenance Agent and keeps it reusable",
  { timeout: 10_000 },
  async (t) => {
    const manager = new LCodeAgentProcessManager({ commandResolver });
    t.after(() => manager.disposeAllAndWait());
    const ready = Promise.withResolvers<void>();
    const settle = Promise.withResolvers<void>();
    t.after(() => settle.resolve());
    const lifecycle: string[] = [];
    const available = Promise.withResolvers<void>();
    manager.onRuntimeLifecycle(({ state }) => {
      lifecycle.push(state);
      if (state === "available") available.resolve();
    });
    const maintenance = manager.withMaintenanceClient(workspace, async (client) => {
      ready.resolve();
      await settle.promise;
      return client;
    });
    await ready.promise;
    const client = await manager.getClient(workspace);
    settle.resolve();
    assert.equal(await maintenance, client);
    assert.equal(manager.getExistingClient(workspace), client);
    await available.promise;
    assert.deepEqual(lifecycle, ["available"]);
  },
);

test(
  "primary chat startup reclaims idle auxiliary process on memory budget pressure while protecting in-flight auxiliary RPCs",
  { timeout: 20_000 },
  async (t) => {
    const mib = 1024 * 1024;
    let availableBytes = 1050 * mib;
    const budget = createRuntimeMemoryBudget(async () => ({
      limitBytes: 20 * 1024 * mib,
      availableBytes,
    }));
    t.mock.method(
      runtimeMemoryBudget,
      "acquire",
      async (...[role, options]: Parameters<typeof runtimeMemoryBudget.acquire>) => {
        const lease = await budget.acquire(role, options);
        availableBytes -= 450 * mib;
        let released = false;
        return {
          ...lease,
          release() {
            if (released) return;
            released = true;
            availableBytes += 450 * mib;
            lease.release();
          },
        };
      },
    );

    const responderScript = `
      const lines = require('node:readline').createInterface({ input: process.stdin });
      lines.on('line', line => {
        const req = JSON.parse(line);
        if (req.method === 'runtime/capabilities' && req.params?.hold) {
          setTimeout(() => {
            process.stdout.write(JSON.stringify({ id: req.id, result: { pid: process.pid } }) + '\\n');
          }, 250);
          return;
        }
        if (req.method) {
          process.stdout.write(JSON.stringify({ id: req.id, result: { pid: process.pid } }) + '\\n');
        }
      });
      lines.on('close', () => process.exit(0));
    `;

    const pluginManager = new LCodeAgentProcessManager({
      lane: "plugin",
      idleTimeoutMs: 90_000,
      commandResolver: () => ({ command: process.execPath, args: ["-e", responderScript] }),
    });
    const chatManager = new LCodeAgentProcessManager({
      commandResolver: () => ({ command: process.execPath, args: ["-e", responderScript] }),
      reclaimMemoryUnderPressure: async () => (await pluginManager.reclaimIdleImmediate()) > 0,
    });
    t.after(async () => {
      await chatManager.disposeAllAndWait();
      await pluginManager.disposeAllAndWait();
    });

    const pluginWorkspace = { workspacePath: process.cwd(), workspaceIdentity: "plugin-aux" };
    const pluginClient = await pluginManager.getClient(pluginWorkspace);

    // 1. 插件辅助进程有在飞 RPC 时受保护，不能被抢占杀掉
    const inflight = pluginClient.request<{ pid: number }>("runtime/capabilities", { hold: true });
    await assert.rejects(
      chatManager.getClient({ workspacePath: process.cwd(), workspaceIdentity: "chat-blocked" }),
      /memory budget/i,
    );
    assert.equal(pluginClient.isDisposed, false);
    await inflight;

    // 2. 插件辅助进程空闲后，主聊天启动在首次预算不足时自动回收它并成功拿到连接
    const chatClient = await chatManager.getClient({
      workspacePath: process.cwd(),
      workspaceIdentity: "chat-admitted",
    });
    assert.equal(pluginClient.isDisposed, true);
    assert.equal(pluginManager.getResourceCounts().live, 0);
    const pong = await chatClient.request<{ pid: number }>("runtime/capabilities", {});
    assert.equal(typeof pong.pid, "number");
  },
);
