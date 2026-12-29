import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createCuaDesktopBridge } from "./cuaDesktopBridge.js";
test("desktop bridge accepts only live turns and current focus, tears down outstanding lease", async () => {
  const calls: { requestId: string; command: { kind: string } }[] = [];
  const port = Object.assign(new EventEmitter(), {
    postMessage(value: (typeof calls)[number]) {
      calls.push(value);
    },
  });
  const context = { sessionId: "one", turnId: "active" };
  const bridge = createCuaDesktopBridge(port, () => ({
    turns: [{ kind: "turn-started", ...context }],
    focus: { kind: "focus-changed", sourceWindowId: "window", sessionId: "one", revision: 2 },
  }));
  const request = {
    kind: "prepare",
    ...context,
    leaseId: crypto.randomUUID(),
    format: "md",
    text: "bold",
  };
  assert.equal(await bridge.execute({ ...request, turnId: "closed" }), false);
  assert.equal(await bridge.execute({ ...request, format: "raw" }), false);
  assert.equal(
    await bridge.execute({ kind: "preview", ...context, sessionId: "two", data: "abc" }),
    false,
  );
  assert.equal(calls.length, 0);
  const pending = bridge.execute(request);
  port.emit("message", {
    data: { type: "cua-desktop-result", requestId: calls[0]!.requestId, ok: true },
  });
  assert.equal(await pending, true);
  const verify = bridge.execute({ ...context, kind: "verify", leaseId: request.leaseId });
  bridge.disconnect();
  assert.equal(await verify, false);
  assert.equal(calls.at(-1)?.command.kind, "reset");
  bridge.dispose();
  assert.equal(port.listenerCount("message"), 0);
});
