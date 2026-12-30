import test from "node:test";
import type { McpPort } from "@lcode/contracts";
import { ToolRegistryImpl } from "../tool/registry.js";
import type { ToolExecutionContext } from "../tool/types.js";
import { registerMcpTools } from "./index.js";
import assert from "node:assert/strict";
import { createCuaTurnGate, isComputerUseCell } from "./cua-takeover.js";

const ctx = {
  sessionId: "session",
  turnId: "t",
  workingDirectory: "/path",
  workspaceIdentity: "id",
};
test("CUA scope follows stable session binding after cd and execution-set restore", async () => {
  const registry = new ToolRegistryImpl();
  const keys: string[] = [];
  const port = {
    callTool: async (request: { workspaceKey: string }) => {
      keys.push(request.workspaceKey);
      return { content: [] };
    },
  } as unknown as McpPort;
  const [name] = registerMcpTools(registry, port, [
    { serverName: "node_repl", toolName: "js", inputSchema: { type: "object" } },
  ]);
  const entry = registry.get(name!)!;
  for (const binding of [
    {},
    { cuaWorkspacePath: "/bound" },
    { cuaWorkspacePath: "/bound", workspaceIdentity: " identity " },
  ]) {
    await entry.handler({ code: "await setupComputerUseRuntime()" }, {
      sessionId: "s",
      turnId: "a",
      workspaceRoot: "/root",
      workingDirectory: "/root/sub",
      ...binding,
    } as unknown as ToolExecutionContext);
  }
  assert.deepEqual(keys, ["/root", "/bound", "identity"]);
});
test("live local CUA cell is interrupted, scoped to exact owner and turn", async () => {
  const requests: unknown[] = [];
  const gate = createCuaTurnGate(async (target) => {
    requests.push(target);
    return true;
  });
  const signal = gate.signalFor(ctx);
  const second = gate.signalFor(ctx);
  const finished = gate.signalFor(ctx);
  gate.finish(ctx, finished);
  assert.equal(signal.aborted, false);
  const [a, b] = await Promise.all([gate.takeOver(ctx), gate.takeOver(ctx)]);
  assert.equal(a && b, true);
  assert.deepEqual(requests, [{ workspaceKey: "id", sessionId: "session", turnId: "t" }]);
  assert.ok(signal.aborted && second.aborted);
  assert.equal(finished.aborted, false);
  assert.throws(() => gate.signalFor(ctx), /taken over/);
  for (const other of [
    { turnId: "next" },
    { workspaceIdentity: "other" },
    { sessionId: "other" },
  ]) {
    assert.equal(gate.signalFor({ ...ctx, ...other }).aborted, false);
  }
  assert.ok(isComputerUseCell({ code: "await setupComputerUseRuntime()" }));
  assert.equal(isComputerUseCell({ code: "await agent.browsers.list()" }), false);
});
test("failed release remains unconfirmed and no action is replayed", async () => {
  const gate = createCuaTurnGate(async () => {
    throw new Error("lost");
  });
  assert.equal(await gate.takeOver(ctx), false);
  assert.throws(() => gate.signalFor(ctx), /taken over/);
});
test("unknown, mismatched, legacy and denied replies never confirm release", async () => {
  const { releaseCuaTurn } = await import("./cua-takeover.js");
  const auth = { socketPath: "fixture", capability: "fixture", generation: 1 };
  const target = { workspaceKey: "w", sessionId: "s", turnId: "t" };
  for (const [features, receipt, expected] of [
    [["interrupt"], { stopped: true }, false],
    [["interrupt", "turnTakeover"], { stopped: true, released: true, turn_id: "old" }, false],
    [["interrupt", "turnTakeover"], { stopped: true, turn_id: "t" }, false],
    [["interrupt", "turnTakeover"], { stopped: true, released: true, turn_id: "t" }, true],
  ] as const) {
    const methods: string[] = [];
    const confirmed = await releaseCuaTurn(target, auth, async (req) => {
      methods.push(req.method);
      if (req.method === "broker_info") return { pid: 21, features };
      assert.equal(req.params?.takeover, true);
      assert.equal(req.generation, 1);
      return { structuredContent: receipt };
    });
    assert.equal(confirmed, expected);
    if (features.length === 1) assert.deepEqual(methods, ["broker_info"]);
  }
});
