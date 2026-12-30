import assert from "node:assert/strict";
import test from "node:test";
import { createBrokerComputerUseRuntime } from "./runtime.js";
const params = () => ({
  app_ref: { pid: 44, window_id: 7 },
  pointer_only: true,
  include_screenshot: false,
  tree_shown_to_model: false,
});
function fixture({ features = ["pointerContext"], response, probe } = {}) {
  const calls = [];
  const runtime = createBrokerComputerUseRuntime({
    brokerSocketPath: "fixture",
    brokerCapability: "fixture",
    brokerGeneration: 3,
    async callBrokerMethod(req) {
      calls.push(req);
      if (req.method === "broker_info") {
        await probe?.();
        return { pid: 2, bundleId: null, features };
      }
      return (
        response?.() ?? {
          content: [{ type: "text", text: "ignored" }],
          structuredContent: {
            app: { pid: 44 },
            window: { window_id: 7 },
            pointer: { role: "button", name: "Go", description: null },
          },
        }
      );
    },
  });
  const run = (args = params(), context = {}) =>
    runtime.execute({
      toolName: "get_app_state",
      arguments: args,
      context: {
        runtimeScope: "main",
        sessionId: "s",
        workspaceKey: "wk",
        clientMode: "desktop-continuous",
        deliveryKind: "desktop-continuous",
        ...context,
      },
    });
  return { run, calls };
}
test("pointer-only mode cannot be downgraded to a full state read", async () => {
  const f = fixture({ features: ["interrupt"] });
  assert.equal((await f.run()).isError, true);
  assert.deepEqual(
    f.calls.map((c) => c.method),
    ["broker_info"],
  );
});
test("a pointer query is local, explicitly pinned and incompatible with image or tree export", async () => {
  const f = fixture();
  for (const patch of [
    { include_screenshot: true },
    { tree_shown_to_model: true },
    { pointer_only: "true" },
    { app_ref: { name: "Example" } },
    { app_ref: { pid: 4 } },
    { extra_field: 1 },
  ]) {
    assert.equal((await f.run({ ...params(), ...patch })).isError, true);
  }
  for (const context of [
    { clientMode: "web-remote-replayable" },
    { deliveryKind: "web-remote-replayable" },
    { remoteSessionId: "remote" },
  ])
    assert.equal((await f.run(params(), context)).isError, true);
  assert.equal(f.calls.length, 0);
});
test("the authenticated pointer probe pins its input across the asynchronous boundary", async () => {
  const req = params();
  const f = fixture({
    probe() {
      req.app_ref.pid = 999;
      req.include_screenshot = true;
    },
  });
  const res = await f.run(req);
  assert.deepEqual(
    f.calls.map((c) => c.method),
    ["broker_info", "execute"],
  );
  assert.deepEqual(f.calls[1].params.input, params());
  assert.deepEqual(JSON.parse(res.content[0].text), res.structuredContent);
});
test("reject unexpected pointer payloads without exposing content", async () => {
  for (const patch of [
    { window: { window_id: 8 } },
    { elements: [{ value: "private" }] },
    { pointer: { role: "secure_text_field", name: "private", description: null } },
    { pointer: { role: "button", name: "x", value: "private" } },
  ]) {
    const f = fixture({
      response: () => ({
        content: [{ type: "text", text: "private" }],
        structuredContent: {
          app: { pid: 44 },
          window: { window_id: 7 },
          pointer: { role: "button", name: "test", description: null },
          ...patch,
        },
      }),
    });
    const res = await f.run();
    assert.equal(res.isError, true);
    assert.ok(!JSON.stringify(res).includes("private"));
  }
});
