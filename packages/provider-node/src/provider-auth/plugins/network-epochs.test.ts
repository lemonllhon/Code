import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { Worker } from "node:worker_threads";
import { createHash } from "node:crypto";
import { PluginWorkerTransport } from "./transport.js";
import type { HostApiNetworkOptions } from "../../network-transport.js";
import type { AuthDriverContext, AuthGrant } from "../driver.js";
import { requestToolContinuation } from "./tool-continuation.js";

interface Snapshot {
  epoch: number;
  network?: HostApiNetworkOptions;
  requestNetwork?: HostApiNetworkOptions;
  grant?: AuthGrant;
  rawChallenge?: number;
  env?: Record<string, string>;
}
function setup(
  t: TestContext,
  resolve?: () => Promise<HostApiNetworkOptions>,
  onCreate?: (count: number) => void,
  channel = "fixture",
) {
  let network: HostApiNetworkOptions = { httpProxy: "http://proxy-a.test:8080" };
  const workers: Worker[] = [];
  const exits: Promise<number>[] = [];
  const createWorker = () => {
    const worker = new Worker(new URL("./network-epoch-fixture.mjs", import.meta.url), {
      execArgv: [],
      stdout: true,
      stderr: true,
      workerData: { epoch: workers.length + 1 },
    });
    workers.push(worker);
    onCreate?.(workers.length);
    exits.push(new Promise((ok) => worker.once("exit", ok)));
    return worker;
  };
  const pool = new PluginWorkerTransport(
    channel,
    undefined,
    undefined,
    undefined,
    { resolveNetwork: resolve ?? (async () => network) },
    { worker: createWorker(), createWorker } as ConstructorParameters<
      typeof PluginWorkerTransport
    >[5],
  );
  let allowCloseError = false;
  t.after(() =>
    pool.dispose().catch((error: unknown) => {
      if (!allowCloseError) throw error;
    }),
  );
  return {
    pool,
    workers,
    exits,
    set: (value: HostApiNetworkOptions) => {
      network = value;
    },
    allowCloseError: () => {
      allowCloseError = true;
    },
  };
}

test("plugin network changes replace persistent workers including credentials and revoked settings", async (t) => {
  const f = setup(t);
  const first = await f.pool.call<Snapshot>("fixtureSnapshot");
  assert.equal(first.epoch, 1);
  assert.equal((await f.pool.call<Snapshot>("fixtureSnapshot")).epoch, 1);
  const policies: HostApiNetworkOptions[] = [
    { httpProxy: "http://user:fixture-password@proxy-a.test:8080" },
    { httpProxy: "http://user:fixture-new-password@proxy-a.test:8080" },
    { noProxy: "*.example.test", caCertPath: "/fixture/ca.pem", forceDirect: true },
    {
      noProxy: "*.example.test",
      caCertPath: "/fixture/ca.pem",
      forceDirect: true,
      useSystemCa: true,
    },
    {
      noProxy: "*.example.test",
      caCertPath: "/fixture/ca.pem",
      forceDirect: true,
      useSystemCa: true,
      http2: "negotiate",
      proxyTunnel: true,
    },
    {},
  ];
  for (const [index, policy] of policies.entries()) {
    f.set(policy);
    const state = await f.pool.call<Snapshot>("fixtureSnapshot");
    assert.equal(state.epoch, index + 2);
    assert.deepEqual(state.network, policy);
    assert.deepEqual(state.requestNetwork, policy);
  }
});

test("plugin active stream drains on its old network and A-B-A never reuses an earlier worker", async (t) => {
  const f = setup(t);
  const response = await f.pool.fetch(new Request("https://fixture.invalid/stream"));
  const reader = response.body!.getReader();
  assert.equal(new TextDecoder().decode((await reader.read()).value), "epoch-1");
  f.set({ httpProxy: "http://proxy-b.test:8080" });
  assert.equal((await f.pool.call<Snapshot>("fixtureSnapshot")).epoch, 2);
  f.set({ httpProxy: "http://proxy-a.test:8080" });
  assert.equal((await f.pool.call<Snapshot>("fixtureSnapshot")).epoch, 3);
  assert.notEqual(f.workers[0]!.threadId, -1);
  f.workers[0]!.postMessage({ kind: "fixture-release" });
  assert.equal((await reader.read()).done, true);
  assert.equal(await f.exits[0], 0);
});

test("plugin authorization challenge retains its network while cancellation leaves another epoch running", async (t) => {
  const f = setup(t);
  const challenge = await f.pool.call<{ challengeId: number }>("authorize");
  f.set({ httpProxy: "http://proxy-b.test:8080" });
  const next = await f.pool.call<Snapshot>("fixtureSnapshot");
  assert.equal(next.epoch, 2);
  const result = await f.pool.call<Snapshot>("complete", { challengeId: challenge.challengeId });
  assert.equal(result.epoch, 1);
  assert.equal(result.rawChallenge, 1);
  assert.equal(result.requestNetwork?.httpProxy, "http://proxy-a.test:8080");
  const second = await f.pool.call<{ challengeId: number }>("authorize");
  assert.notEqual(second.challengeId, challenge.challengeId);
  const holding = f.pool.call<Snapshot>("fixtureHold");
  assert.equal((await f.pool.call<Snapshot>("fixtureSnapshot")).epoch, 3);
  (f.pool as PluginWorkerTransport & { cancelChallenge(id: number): void }).cancelChallenge(
    second.challengeId,
  );
  f.workers[2]!.postMessage({ kind: "fixture-release" });
  assert.equal((await holding).epoch, 3);
  await assert.rejects(
    f.pool.call("complete", { challengeId: second.challengeId }),
    /no longer exists|cancelled/u,
  );
});

test("plugin network admission reads serially without holding business work", async (t) => {
  const gate = Promise.withResolvers<void>();
  let reads = 0;
  const f = setup(t, async () => {
    const read = ++reads;
    if (read === 1) await gate.promise;
    return { httpProxy: `http://proxy-${read}.test:8080` };
  });
  const old = f.pool.call<Snapshot>("fixtureHold");
  const next = f.pool.call<Snapshot>("fixtureSnapshot");
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.equal(reads, 1);
  gate.resolve();
  assert.equal((await next).epoch, 2);
  f.workers[0]!.postMessage({ kind: "fixture-release" });
  assert.equal((await old).epoch, 1);
});

for (const mode of ["dispose", "signal"] as const)
  test(
    `plugin ${mode} stops waiting for a network resolver that never settles`,
    { timeout: 2000 },
    async (t) => {
      const entered = Promise.withResolvers<void>();
      const f = setup(t, async () => {
        entered.resolve();
        return new Promise(() => {});
      });
      const controller = new AbortController();
      const waiting = f.pool.call("fixtureSnapshot", {}, undefined, controller.signal);
      const rejected = assert.rejects(waiting, { name: "AbortError" });
      await entered.promise;
      if (mode === "dispose") await f.pool.dispose();
      else controller.abort();
      await rejected;
      assert.equal(f.workers.length, 1);
    },
  );

test("cancelled network read cannot overwrite the next admitted configuration when it resolves late", async (t) => {
  const gate = Promise.withResolvers<HostApiNetworkOptions>();
  const entered = Promise.withResolvers<void>();
  let reads = 0;
  const f = setup(t, async () => {
    if (++reads === 1) {
      entered.resolve();
      return gate.promise;
    }
    return { httpProxy: "http://proxy-b.test:8080" };
  });
  const controller = new AbortController();
  const canceled = assert.rejects(
    f.pool.call("fixtureSnapshot", {}, undefined, controller.signal),
    { name: "AbortError" },
  );
  await entered.promise;
  controller.abort();
  await canceled;
  const next = await f.pool.call<Snapshot>("fixtureSnapshot");
  gate.resolve({ httpProxy: "http://stale-a.test:8080" });
  assert.equal(next.network?.httpProxy, "http://proxy-b.test:8080");
  assert.equal((await f.pool.call<Snapshot>("fixtureSnapshot")).epoch, 1);
});

test(
  "explicit authorization cancellation interrupts its running completion without disposing inference",
  { timeout: 2000 },
  async (t) => {
    const f = setup(t);
    const challenge = await f.pool.call<{ challengeId: number }>("authorize");
    const entered = new Promise<void>((resolve) =>
      f.workers[0]!.on("message", (message) => {
        if (message.kind === "fixture-completing") resolve();
      }),
    );
    const completion = assert.rejects(
      f.pool.call("complete", { challengeId: challenge.challengeId, hold: true }),
      { name: "AbortError" },
    );
    await entered;
    f.set({ httpProxy: "http://proxy-b.test:8080" });
    assert.equal((await f.pool.call<Snapshot>("fixtureSnapshot")).epoch, 2);
    f.pool.cancelChallenge(challenge.challengeId);
    await completion;
    assert.equal((await f.pool.call<Snapshot>("fixtureSnapshot")).epoch, 2);
    assert.equal(await f.exits[0], 0);
  },
);

test("plugin epochs read current credentials through the original context without caching grants", async (t) => {
  const f = setup(t);
  let grant: AuthGrant = { type: "api", key: "fixture-first" };
  const context: AuthDriverContext = {
    read: async () => grant,
    write: async () => assert.fail("no writes"),
  };
  assert.equal(
    (await f.pool.call<Snapshot>("fixtureSnapshot", { read: true }, context)).grant?.key,
    "fixture-first",
  );
  grant = { type: "api", key: "fixture-second" };
  f.set({ httpProxy: "http://proxy-b.test:8080" });
  assert.equal(
    (await f.pool.call<Snapshot>("fixtureSnapshot", { read: true }, context)).grant?.key,
    "fixture-second",
  );
  grant = { type: "api", key: "fixture-third" };
  const state = await f.pool.call<Snapshot>("fixtureSnapshot", { read: true }, context);
  assert.equal(state.epoch, 2);
  assert.equal(state.grant?.key, "fixture-third");
});

test(
  "structured tool continuation stays with its original epoch until the vendor releases its owner",
  { timeout: 2000 },
  async (t) => {
    // 只有声明了工具续接能力的渠道查询原 worker，通用 fixture 不拥有 CLI 租约。
    const f = setup(t, undefined, undefined, "antigravity-cli");
    const sessionKey = "workspace/remote/session";
    const scope = createHash("sha256").update(sessionKey).digest("hex");
    await f.pool.call("fixtureToolLease", {
      sessionScope: scope,
      model: "fixture-model",
      toolIds: ["call-1"],
    });
    f.set({ httpProxy: "http://proxy-b.test:8080" });
    const request = new Request("https://fixture.invalid/messages", {
      method: "POST",
      body: JSON.stringify({
        model: "fixture-model",
        messages: [
          {
            role: "user",
            content: [{ type: "tool_result", tool_use_id: "call-1", content: "fixture-result" }],
          },
        ],
      }),
    });
    const response = await f.pool.fetch(request, {
      requestSessionKey: sessionKey,
      read: async () => null,
      write: async () => assert.fail("no writes"),
    });
    const reader = response.body!.getReader();
    assert.equal(new TextDecoder().decode((await reader.read()).value), "epoch-1");
    f.workers[0]!.postMessage({ kind: "fixture-release" });
    assert.equal((await reader.read()).done, true);
    assert.notEqual(f.workers[0]!.threadId, -1);
    assert.equal((await f.pool.call<Snapshot>("fixtureSnapshot")).epoch, 2);
    f.workers[0]!.postMessage({
      kind: "fixture-tools",
      sessionScope: scope,
      model: "fixture-model",
      toolIds: [],
    });
    assert.equal(await f.exits[0], 0);
  },
);

test(
  "authorization on an unchanged network cannot borrow or cancel a pending tool owner",
  { timeout: 2000 },
  async (t) => {
    const f = setup(t, undefined, undefined, "antigravity-cli");
    const sessionKey = "workspace/auth-beside-tools/session";
    const scope = createHash("sha256").update(sessionKey).digest("hex");
    await f.pool.call("fixtureToolLease", { sessionScope: scope, model: "m", toolIds: ["call-1"] });
    const challenge = await f.pool.call<{ challengeId: number; epoch: number }>("authorize");
    assert.equal(challenge.epoch, 2);
    f.pool.cancelChallenge(challenge.challengeId);
    assert.equal(await f.exits[1], 0);
    assert.notEqual(f.workers[0]!.threadId, -1);
    const request = new Request("https://fixture.invalid/messages", {
      method: "POST",
      body: JSON.stringify({
        model: "m",
        messages: [{ role: "user", content: [{ type: "tool_result", tool_use_id: "call-1" }] }],
      }),
    });
    const response = await f.pool.fetch(request, {
      requestSessionKey: sessionKey,
      read: async () => null,
      write: async () => {},
    });
    const reader = response.body!.getReader();
    assert.equal(new TextDecoder().decode((await reader.read()).value), "epoch-1");
    f.workers[0]!.postMessage({ kind: "fixture-release" });
    assert.equal((await reader.read()).done, true);
    f.workers[0]!.postMessage({
      kind: "fixture-tools",
      sessionScope: scope,
      model: "m",
      toolIds: [],
    });
    assert.equal(await f.exits[0], 0);
  },
);

test("request tool matching ignores earlier history, free text and absent Host session identity", () => {
  const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  const result = { role: "user", content: [{ type: "tool_result", tool_use_id: "call-1" }] };
  assert.deepEqual(
    requestToolContinuation(bytes({ model: "m", messages: [result] }), "host")?.toolIds,
    ["call-1"],
  );
  assert.equal(
    requestToolContinuation(
      bytes({ model: "m", messages: [result, { role: "user", content: "new question" }] }),
      "host",
    ),
    undefined,
  );
  assert.deepEqual(
    requestToolContinuation(
      bytes({
        model: "m",
        messages: [
          {
            role: "user",
            content: [
              { type: "tool_result", tool_use_id: "call-1" },
              { type: "text", text: "new question" },
            ],
          },
        ],
      }),
      "host",
    )?.toolIds,
    ["call-1"],
  );
  assert.equal(
    requestToolContinuation(bytes({ model: "m", messages: [result], requestSessionKey: "forged" })),
    undefined,
  );
  // 末尾跟随 Anthropic mid-conversation-system 提醒时，仍识别其前的 tool_result 并标记非工具尾块。
  const withTrailingSystem = requestToolContinuation(
    bytes({
      model: "m",
      messages: [
        result,
        { role: "system", content: [{ type: "text", text: "TodoWrite reminder" }] },
      ],
    }),
    "host",
  );
  assert.deepEqual(withTrailingSystem?.toolIds, ["call-1"]);
  assert.equal(withTrailingSystem?.hasTrailingNonToolResultBlock, true);
  // 独立的末尾非 tool_result user 消息后即使跟 system 也不误判为实时工具续接。
  assert.equal(
    requestToolContinuation(
      bytes({
        model: "m",
        messages: [
          result,
          { role: "user", content: "new question" },
          { role: "system", content: [{ type: "text", text: "memory recall" }] },
        ],
      }),
      "host",
    ),
    undefined,
  );
});

test(
  "a crashed tool owner is retired and its missing continuation is never replayed on a new worker",
  { timeout: 2000 },
  async (t) => {
    const f = setup(t, undefined, undefined, "antigravity-cli");
    const sessionKey = "workspace/crashed/session";
    const scope = createHash("sha256").update(sessionKey).digest("hex");
    await f.pool.call("fixtureToolLease", { sessionScope: scope, model: "m", toolIds: ["call-1"] });
    f.workers[0]!.postMessage({ kind: "fixture-crash" });
    assert.equal(await f.exits[0], 2);
    assert.equal((await f.pool.call<Snapshot>("fixtureSnapshot")).epoch, 2);
    const request = new Request("https://fixture.invalid/messages", {
      method: "POST",
      body: JSON.stringify({
        model: "m",
        messages: [{ role: "user", content: [{ type: "tool_result", tool_use_id: "call-1" }] }],
      }),
    });
    const response = await f.pool.fetch(request, {
      requestSessionKey: sessionKey,
      read: async () => null,
      write: async () => {},
    });
    assert.equal(response.status, 409);
    assert.equal(
      ((await response.json()) as { error: { code: string } }).error.code,
      "OAUTH_AGY_TOOL_CONTINUATION_UNAVAILABLE",
    );
    await assert.rejects(f.pool.dispose(), /Provider worker resource cleanup failed/u);
    f.allowCloseError();
  },
);

test(
  "tool continuation reports active state, idle transition, and sanitized 409 mismatch diagnostics",
  { timeout: 2000 },
  async (t) => {
    const f = setup(t, undefined, undefined, "antigravity-cli");
    const sessionKey = "workspace/diag/session";
    const scope = createHash("sha256").update(sessionKey).digest("hex");
    let idleCount = 0;
    const diagnostics: string[] = [];
    const offIdle = f.pool.onToolContinuationIdle(() => idleCount++);
    const offDiag = f.pool.onToolContinuationDiagnostic((item) => diagnostics.push(item.reason));
    t.after(() => {
      offIdle();
      offDiag();
    });
    assert.equal(f.pool.hasActiveToolContinuation(), false);
    await f.pool.call("fixtureToolLease", {
      sessionScope: scope,
      model: "model-a",
      toolIds: ["call-1"],
    });
    assert.equal(f.pool.hasActiveToolContinuation(), true);
    assert.equal(idleCount, 0);
    const send = (model: string, toolId: string) =>
      f.pool.fetch(
        new Request("https://fixture.invalid/messages", {
          method: "POST",
          body: JSON.stringify({
            model,
            messages: [{ role: "user", content: [{ type: "tool_result", tool_use_id: toolId }] }],
          }),
        }),
        { requestSessionKey: sessionKey, read: async () => null, write: async () => {} },
      );
    assert.equal((await send("model-b", "call-1")).status, 409);
    assert.equal((await send("model-a", "call-wrong")).status, 409);
    f.workers[0]!.postMessage({
      kind: "fixture-tools",
      sessionScope: scope,
      model: "model-a",
      toolIds: [],
    });
    const until = Date.now() + 1000;
    while (f.pool.hasActiveToolContinuation() && Date.now() < until)
      await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(f.pool.hasActiveToolContinuation(), false);
    assert.equal(idleCount, 1);
    assert.equal((await send("model-a", "call-1")).status, 409);
    assert.deepEqual(diagnostics, ["model-mismatch", "tool-id-mismatch", "lease-empty"]);
  },
);

test(
  "synchronous structured-clone failure releases its pending request and allows old epoch disposal",
  { timeout: 2000 },
  async (t) => {
    const f = setup(t);
    await assert.rejects(f.pool.call("fixtureSnapshot", { invalid() {} }), {
      name: "DataCloneError",
    });
    f.set({ httpProxy: "http://proxy-b.test:8080" });
    assert.equal((await f.pool.call<Snapshot>("fixtureSnapshot")).epoch, 2);
    assert.equal(await f.exits[0], 0);
  },
);

test(
  "upload cancellation is physically drained before closing while network admission has no result",
  { timeout: 2000 },
  async (t) => {
    const f = setup(t, async () => new Promise(() => {}));
    const reading = Promise.withResolvers<void>();
    const cleanup = Promise.withResolvers<void>();
    let cancels = 0,
      closed = false;
    const request = new Request("https://fixture.invalid/messages", {
      method: "POST",
      duplex: "half",
      body: new ReadableStream<Uint8Array>(
        {
          pull() {
            reading.resolve();
          },
          cancel() {
            cancels++;
            return cleanup.promise;
          },
        },
        { highWaterMark: 0 },
      ),
    } as RequestInit);
    const fetching = assert.rejects(f.pool.fetch(request), { name: "AbortError" });
    await reading.promise;
    const closing = f.pool.dispose().then(() => {
      closed = true;
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(cancels, 1);
    assert.equal(closed, false);
    cleanup.resolve();
    await Promise.all([fetching, closing]);
    assert.equal(closed, true);
  },
);

test("CLI subprocesses use the new epoch and clear revoked CA and mixed-case proxy environment", async (t) => {
  const f = setup(t);
  f.set({
    httpProxy: "http://fixture-user:fixture-pass@proxy-a.test:8080",
    noProxy: "example.test",
    caCertPath: "/fixture/current-ca.pem",
  });
  const first = await f.pool.call<Snapshot>("fixtureCliEnv");
  assert.equal(first.env?.HTTPS_PROXY, "http://fixture-user:fixture-pass@proxy-a.test:8080");
  assert.equal(first.env?.NODE_EXTRA_CA_CERTS, "/fixture/current-ca.pem");
  f.set({ forceDirect: true });
  const next = await f.pool.call<Snapshot>("fixtureCliEnv");
  assert.equal(next.epoch, 2);
  for (const [key, value] of Object.entries(next.env ?? {})) {
    assert.ok(!/^node_extra_ca_certs$/iu.test(key));
    assert.equal(value, "");
  }
});

test(
  "cancellation between network selection and lease delivery releases the selected epoch",
  { timeout: 2000 },
  async (t) => {
    const controller = new AbortController();
    const f = setup(t, undefined, (count) => {
      if (count === 2) queueMicrotask(() => controller.abort());
    });
    await f.pool.call("fixtureSnapshot");
    f.set({ httpProxy: "http://proxy-b.test:8080" });
    await assert.rejects(f.pool.call("fixtureSnapshot", {}, undefined, controller.signal), {
      name: "AbortError",
    });
    f.set({ httpProxy: "http://proxy-c.test:8080" });
    assert.equal((await f.pool.call<Snapshot>("fixtureSnapshot")).epoch, 3);
    assert.equal(await f.exits[1], 0);
  },
);

test(
  "antigravity-cli allows detached tool continuation only for trusted compacted baselines with no live lease",
  { timeout: 2500 },
  async (t) => {
    const f = setup(t, undefined, undefined, "antigravity-cli");
    const sessionKey = "workspace/compact-baseline/session";
    const scope = createHash("sha256").update(sessionKey).digest("hex");
    const diagnostics: Array<{
      reason: string;
      allowDetachedToolContinuation?: boolean;
      hasTrailingNonToolResultBlock?: boolean;
    }> = [];
    const offDiag = f.pool.onToolContinuationDiagnostic((item) =>
      diagnostics.push({
        reason: item.reason,
        allowDetachedToolContinuation: item.allowDetachedToolContinuation,
        hasTrailingNonToolResultBlock: item.hasTrailingNonToolResultBlock,
      }),
    );
    t.after(offDiag);

    const makeToolRequest = (toolId = "call-1", trailingText?: string) =>
      new Request("https://fixture.invalid/messages", {
        method: "POST",
        body: JSON.stringify({
          model: "m",
          messages: [
            { role: "user", content: "compacted summary" },
            {
              role: "assistant",
              content: [{ type: "tool_use", id: toolId, name: "lookup", input: {} }],
            },
            {
              role: "user",
              content: [
                { type: "tool_result", tool_use_id: toolId, content: "ok" },
                ...(trailingText ? [{ type: "text", text: trailingText }] : []),
              ],
            },
          ],
        }),
      });

    // 1. 活跃租约为空时：未声明 allowDetachedToolContinuation 仍严格返回 409，并区分纯工具结果与混合尾块。
    await f.pool.call("fixtureSnapshot");
    const rejected = await f.pool.fetch(makeToolRequest(), {
      requestSessionKey: sessionKey,
      read: async () => null,
      write: async () => {},
    });
    assert.equal(rejected.status, 409);
    const rejectedMixed = await f.pool.fetch(makeToolRequest("call-1", "new user prompt"), {
      requestSessionKey: sessionKey,
      read: async () => null,
      write: async () => {},
    });
    assert.equal(rejectedMixed.status, 409);
    assert.deepEqual(diagnostics, [
      {
        reason: "lease-empty",
        allowDetachedToolContinuation: false,
        hasTrailingNonToolResultBlock: false,
      },
      {
        reason: "lease-empty",
        allowDetachedToolContinuation: false,
        hasTrailingNonToolResultBlock: true,
      },
    ]);

    // 2. 活跃租约为空且受信任压缩基线声明 allowDetachedToolContinuation=true 时：放行到当前 epoch。
    const allowed = await f.pool.fetch(makeToolRequest(), {
      requestSessionKey: sessionKey,
      allowDetachedToolContinuation: true,
      read: async () => null,
      write: async () => {},
    });
    assert.equal(allowed.status, 200);
    const readerAllowed = allowed.body!.getReader();
    assert.equal(new TextDecoder().decode((await readerAllowed.read()).value), "epoch-1");
    f.workers[0]!.postMessage({ kind: "fixture-release" });
    assert.equal((await readerAllowed.read()).done, true);
    assert.equal(diagnostics.length, 2);

    // 3. 若旧 epoch 仍持有唯一匹配租约（matches=1），即使 allowDetachedToolContinuation=true 也必须
    // 路由回该旧 epoch，保证 vendor 检测到 history_mismatch 并清理旧进程，不泄漏孤儿进程。
    await f.pool.call("fixtureToolLease", { sessionScope: scope, model: "m", toolIds: ["call-1"] });
    f.set({ httpProxy: "http://proxy-b.test:8080" });
    const routedToOld = await f.pool.fetch(makeToolRequest(), {
      requestSessionKey: sessionKey,
      allowDetachedToolContinuation: true,
      read: async () => null,
      write: async () => {},
    });
    assert.equal(routedToOld.status, 200);
    const readerOld = routedToOld.body!.getReader();
    assert.equal(new TextDecoder().decode((await readerOld.read()).value), "epoch-1");
    f.workers[0]!.postMessage({ kind: "fixture-release" });
    assert.equal((await readerOld.read()).done, true);

    // 4. 多代同时持有相同租约（matches > 1）时，即使 allowDetachedToolContinuation=true 仍必须 fail-closed 409。
    await f.pool.call("fixtureToolLease", { sessionScope: scope, model: "m", toolIds: ["call-1"] });
    const ambiguous = await f.pool.fetch(makeToolRequest(), {
      requestSessionKey: sessionKey,
      allowDetachedToolContinuation: true,
      read: async () => null,
      write: async () => {},
    });
    assert.equal(ambiguous.status, 409);
    assert.deepEqual(diagnostics[2], {
      reason: "ambiguous-epoch",
      allowDetachedToolContinuation: true,
      hasTrailingNonToolResultBlock: false,
    });

    // 清理两代租约，允许正常退出。
    for (const worker of [f.workers[0]!, f.workers[1]!]) {
      worker.postMessage({ kind: "fixture-tools", sessionScope: scope, model: "m", toolIds: [] });
    }
    assert.equal(await f.exits[0], 0);
  },
);
