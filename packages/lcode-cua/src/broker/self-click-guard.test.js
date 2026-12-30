import assert from "node:assert/strict";
import test from "node:test";
import { createBrokerComputerUseRuntime } from "./runtime.js";

test("broker blocks targeting the desktop assistant by pid, bundle_id or name before dispatch", async () => {
  const calls = [];
  const runtime = createBrokerComputerUseRuntime({
    brokerSocketPath: "\\\\.\\pipe\\fixture",
    brokerCapability: "cap-fixture",
    brokerGeneration: 1,
    assistantPid: 9090,
    callBrokerMethod: async (req) => {
      calls.push(req);
      return { content: [{ type: "text", text: "ok" }] };
    },
  });

  const context = {
    runtimeScope: "main",
    workspaceKey: "/local/ws",
    sessionId: "s1",
    clientMode: "desktop-continuous",
    deliveryKind: "desktop-continuous",
  };

  for (const app_ref of [
    { pid: 9090, window_id: 1 },
    { bundle_id: "dev.lcode.dive" },
    { name: "LCode Dive" },
    { name: "lcode-desktop-assistant.exe" },
  ]) {
    const result = await runtime.execute({
      toolName: "left_click",
      arguments: { app_ref, target: { type: "element", index: 1 } },
      context,
    });
    assert.equal(result.isError, true);
    const envelope = JSON.parse(result.content[0].text);
    assert.equal(envelope.code, "permission_denied");
    assert.equal(envelope.action_sent, false);
    assert.equal(envelope.dispatch_status, "not_sent");
    assert.equal(envelope.retryable, false);
  }
  assert.equal(calls.length, 0);

  // Regular target app / diagnostic launcher PID still proceeds normally.
  const ok = await runtime.execute({
    toolName: "get_app_state",
    arguments: { app_ref: { pid: 4321, window_id: 7 } },
    context,
  });
  assert.equal(ok.isError, undefined);
  assert.equal(calls.length, 1);
  await runtime.dispose();
});
