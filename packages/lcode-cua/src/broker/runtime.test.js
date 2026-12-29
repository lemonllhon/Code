import assert from "node:assert/strict";
import { createServer } from "node:net";
import test from "node:test";
import { BrokerError, mintBrokerSocketPath } from "./broker.js";
import { createComputerUseRuntime } from "../../index.js";
import { createBrokerComputerUseRuntime, UNAVAILABLE_TEXT } from "./runtime.js";

function mainContext(overrides = {}) {
  return {
    sessionId: "session-1",
    runtimeScope: "main",
    workspaceKey: "ws-key",
    ...overrides,
  };
}

function assertUnavailable(result, message) {
  assert.deepEqual(
    result,
    {
      content: [{ type: "text", text: UNAVAILABLE_TEXT }],
      isError: true,
    },
    message,
  );
}

test("broker runtime rejects malformed dynamic credentials without throwing", async () => {
  let runtime;
  assert.doesNotThrow(() => {
    runtime = createBrokerComputerUseRuntime({
      brokerSocketPath: 42,
      brokerCapability: {},
      brokerGeneration: "0",
      env: { LCODE_CUA_PERMISSION_BROKER_SOCKET: Symbol("bad") },
    });
  });
  assertUnavailable(
    await runtime.execute({ toolName: "list_apps", context: mainContext() }),
    "malformed credentials must fail closed",
  );
});

test("public createComputerUseRuntime rejects subagent calls, invalid input, and post-dispose execution", async () => {
  const calls = [];
  const runtime = createBrokerComputerUseRuntime({
    brokerSocketPath: "test-socket",
    brokerCapability: "test-authority",
    brokerGeneration: 0,
    async callBrokerMethod(request) {
      calls.push(request);
      return { content: [{ type: "text", text: "ok" }] };
    },
  });

  assertUnavailable(
    await runtime.execute({
      toolName: "list_apps",
      context: mainContext({ runtimeScope: "subagent" }),
    }),
    "subagent runtimeScope must fail closed without touching broker",
  );
  assertUnavailable(
    await runtime.execute({ toolName: "   ", context: mainContext() }),
    "blank toolName must fail closed",
  );
  assert.equal(calls.length, 0);

  await runtime.closeSession(mainContext());
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "close_session");

  await runtime.dispose();
  assertUnavailable(
    await runtime.execute({ toolName: "list_apps", context: mainContext() }),
    "disposed runtime must fail closed",
  );
  assert.equal(calls.length, 1);

  const publicRuntime = createComputerUseRuntime({ env: {} });
  assertUnavailable(
    await publicRuntime.execute({ toolName: "list_apps", context: mainContext() }),
    "missing broker credentials must fail closed on public entry",
  );
});

test("broker runtime preserves authenticated product errors instead of reporting build unavailable", async (t) => {
  const socketPath = mintBrokerSocketPath();
  const server = createServer((socket) => {
    let pending = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      pending += chunk;
      const newline = pending.indexOf("\n");
      if (newline < 0) return;
      const request = JSON.parse(pending.slice(0, newline));
      socket.end(
        `${JSON.stringify({
          id: request.id,
          ok: false,
          error: {
            code: "app_not_found",
            message: "No installed application matched QQ",
            details: { app_ref: { name: "QQ" } },
            possibly_sent: false,
            retryable: false,
          },
        })}\n`,
      );
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, resolve);
  });
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(() => resolve());
      }),
  );

  const runtime = createBrokerComputerUseRuntime({
    brokerSocketPath: socketPath,
    brokerCapability: "test-authority",
    brokerGeneration: 0,
  });
  const result = await runtime.execute({
    toolName: "get_app_state",
    arguments: { app_ref: { name: "QQ" } },
    context: mainContext(),
  });

  assert.equal(result.isError, true);
  assert.doesNotMatch(result.content[0].text, /not available in this build/u);
  assert.deepEqual(JSON.parse(result.content[0].text), {
    code: "app_not_found",
    message: "No installed application matched QQ",
    details: { app_ref: { name: "QQ" } },
    action_sent: false,
    dispatch_status: "not_sent",
    retryable: false,
  });
});

test("broker runtime execute deadline covers the producer launch readiness budget", async () => {
  let brokerRequest;
  const runtime = createBrokerComputerUseRuntime({
    brokerSocketPath: "test-socket",
    brokerCapability: "test-authority",
    brokerGeneration: 0,
    async callBrokerMethod(request) {
      brokerRequest = request;
      return { content: [] };
    },
  });

  await runtime.execute({
    toolName: "get_app_state",
    arguments: { app_ref: { name: "QQ" } },
    context: mainContext(),
  });

  assert.equal(brokerRequest.method, "execute");
  assert.equal(brokerRequest.timeoutMs, 30_000);
});

test("long key probes the current Helper, fails closed on legacy, budgets all repeats", async () => {
  const calls = [];
  let features;
  const runtime = createBrokerComputerUseRuntime({
    brokerSocketPath: "test-socket",
    brokerCapability: "fixture",
    brokerGeneration: 2,
    async callBrokerMethod(req) {
      calls.push(req);
      if (req.method === "broker_info") return { bundleId: null, pid: 1, features };
      return { content: [] };
    },
  });
  const request = {
    toolName: "key",
    arguments: { text: "a", hold_seconds: 6, repeat: 2 },
    context: mainContext(),
  };
  const legacy = await runtime.execute(request);
  assert.equal(legacy.isError, true);
  assert.equal(JSON.parse(legacy.content[0].text).dispatch_status, "not_sent");
  assert.deepEqual(
    calls.map(({ method }) => method),
    ["broker_info"],
  );
  features = ["interrupt"];
  const before = Date.now();
  assert.deepEqual(await runtime.execute(request), { content: [] });
  const key = calls.at(-1);
  assert.equal(key.timeoutMs, 17000);
  assert.ok(
    key.params.deadlineAtMs >= before + 16000 && key.params.deadlineAtMs <= Date.now() + 17000,
  );
  const tooLong = await runtime.execute({
    ...request,
    arguments: { text: "a", hold_seconds: 60, repeat: 2 },
  });
  assert.equal(tooLong.isError, true);
  assert.equal(calls.length, 3);
});

test("client stop fences a key queued behind a feature probe", async () => {
  const health = Promise.withResolvers();
  const observed = [];
  const runtime = createBrokerComputerUseRuntime({
    brokerSocketPath: "socket",
    brokerCapability: "auth",
    brokerGeneration: 1,
    async callBrokerMethod(req) {
      if (req.method === "broker_info") return health.promise;
      observed.push(req);
      return { content: [] };
    },
  });
  const context = mainContext();
  const pending = runtime.execute({
    toolName: "key",
    arguments: { text: "a", hold_seconds: 9 },
    context,
  });
  await runtime.execute({ toolName: "stop_computer_control", context });
  health.resolve({ bundleId: null, pid: 1, features: ["interrupt"] });
  assert.equal((await pending).isError, true);
  assert.deepEqual(
    observed.map((req) => req.params.method),
    ["stop_computer_control"],
  );
});

test("rich formatting requires a capable Helper, plain paste works unchanged", async () => {
  const calls = [];
  let features;
  const runtime = createBrokerComputerUseRuntime({
    brokerSocketPath: "fixture",
    brokerCapability: "ok",
    brokerGeneration: 1,
    async callBrokerMethod(req) {
      calls.push(req.method);
      if (req.method === "broker_info") return { pid: 1, bundleId: null, features };
      return { content: [] };
    },
  });
  const paste = (format) =>
    runtime.execute({
      toolName: "paste",
      arguments: { format, text: "abc" },
      context: mainContext(),
    });
  assert.equal((await paste("md")).isError, true);
  assert.deepEqual(await paste("text"), { content: [] });
  features = ["richPaste"];
  assert.deepEqual(await paste("html"), { content: [] });
  assert.deepEqual(calls, ["broker_info", "execute", "broker_info", "execute"]);
});

test("disposing a runtime aborts an outstanding request and retains possible dispatch status", async () => {
  const dispatch = Promise.withResolvers();
  const runtime = createBrokerComputerUseRuntime({
    brokerSocketPath: "fixture",
    brokerCapability: "ok",
    brokerGeneration: 1,
    async callBrokerMethod(req) {
      dispatch.resolve();
      await new Promise((resolve) => req.signal.addEventListener("abort", resolve, { once: true }));
      throw new BrokerError("aborted", { code: "aborted", possiblySent: true, retryable: true });
    },
  });
  const action = runtime.execute({
    toolName: "type",
    arguments: { text: "text" },
    context: mainContext(),
  });
  await dispatch.promise;
  await runtime.dispose();
  const error = JSON.parse((await action).content[0].text);
  assert.equal(error.dispatch_status, "possibly_sent");
  assert.equal(error.retryable, false);
});
