import assert from "node:assert/strict";
import { createServer } from "node:net";
import test from "node:test";
import { mintBrokerSocketPath } from "./broker.js";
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
