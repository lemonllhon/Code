import assert from "node:assert/strict";
import { createConnection } from "node:net";
import test, { type TestContext } from "node:test";
import type { ComputerUseRuntimeContext } from "@lcode/lcode-cua";
import {
  createComputerUseBridgeGlobals,
  NODE_REPL_CUA_BRIDGE_SYMBOL,
  type ComputerUseRuntimeBridge,
} from "./cua-bridge.js";
import { createNodeReplCuaBroker } from "./cua-broker.js";

async function openBroker(t: TestContext) {
  const contexts: ComputerUseRuntimeContext[] = [];
  const broker = createNodeReplCuaBroker({
    runtime: {
      async execute({ context }) {
        contexts.push(context);
        return { content: [] };
      },
      async closeSession() {},
      async dispose() {},
    },
  });
  t.after(() => broker.close());
  await broker.ready;
  return { connection: broker.connection, contexts };
}

test("the REPL socket preserves the foreground restriction for the requested action only", async (t) => {
  const { connection, contexts } = await openBroker(t);
  const active = {
    generation: 1,
    signal: new AbortController().signal,
    requestMeta: {
      session_id: "session",
      turn_id: "turn",
      workspace_path: "/fixture",
      workspace_identity: "workspace",
    },
  };
  const globals = createComputerUseBridgeGlobals({
    broker: connection,
    generation: active.generation,
    getActiveCall: () => active,
    session: () => assert.fail("no response metadata expected"),
    documentationRoot: "",
  });
  const bridge = globals[NODE_REPL_CUA_BRIDGE_SYMBOL] as ComputerUseRuntimeBridge;
  await bridge.call("left_click", { index: 3 }, { requireForeground: true });
  await bridge.call("get_app_state", {});
  const base = {
    runtimeScope: "main",
    sessionId: "session",
    turnId: "turn",
    workspacePath: "/fixture",
    workspaceIdentity: "workspace",
    workspaceKey: "workspace",
    clientMode: "desktop-continuous",
    deliveryKind: "desktop-continuous",
  };
  assert.deepEqual(contexts, [{ ...base, requireForeground: true }, base]);
});

test("the socket parser ignores non-true flags and still requires a workspace", async (t) => {
  const { connection, contexts } = await openBroker(t);
  const send = async (context: Record<string, unknown>) => {
    const socket = createConnection(connection.socketPath);
    const request = {
      token: connection.token,
      id: "fixture",
      method: "left_click",
      input: {},
      context,
    };
    socket.write(`${JSON.stringify(request)}\n`);
    socket.setEncoding("utf8");
    let response = "";
    for await (const chunk of socket) response += chunk;
    return JSON.parse(response) as { ok: boolean; error?: string };
  };
  const base = { runtimeScope: "main", sessionId: "session", workspaceKey: "workspace" };
  for (const requireForeground of [false, "true", 1, null]) {
    assert.equal((await send({ ...base, requireForeground })).ok, true);
    assert.deepEqual(contexts.pop(), base);
  }
  const invalid = await send({ sessionId: "session", requireForeground: true });
  assert.equal(invalid.ok, false);
  assert.match(invalid.error ?? "", /missing workspaceKey/);
  assert.deepEqual(contexts, []);
});
