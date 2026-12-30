import assert from "node:assert/strict";
import test from "node:test";
import { createHelperBackend } from "./helper-backend.js";
import { InputReleaseError } from "./producer/producer-errors.js";

const owner = {
  workspaceKey: "w",
  sessionId: "s",
  turnId: "a",
  runtimeScope: "main",
  clientMode: "desktop-continuous",
  deliveryKind: "desktop-continuous",
};
function setup(t, work) {
  const calls = [];
  const backend = createHelperBackend({
    capability: "fixture",
    generation: 0,
    producer: {
      async dispatch(method, _input, context, control) {
        calls.push([method, context.turnId]);
        if (method === "stop_computer_control") return { stopped: true };
        await work?.(control, context);
        return { action_sent: true };
      },
      async dispose() {},
    },
  });
  t.after(() => backend.dispose());
  const call = (method, context = owner, takeover = false) =>
    backend.execute({ method, input: {}, context, ...(takeover ? { takeover } : {}) });
  return { call, calls, stop: (context = owner) => call("stop_computer_control", context, true) };
}

test("takeover waits for release and permanently blocks in-flight, queued and future same-turn work", async (t) => {
  const start = Promise.withResolvers(),
    release = Promise.withResolvers();
  let aborted = false;
  const { call, calls, stop } = setup(t, async ({ signal }) => {
    start.resolve();
    signal.addEventListener(
      "abort",
      () => {
        aborted = true;
        release.resolve();
      },
      { once: true },
    );
    await release.promise;
  });
  const first = assert.rejects(call("key"), { code: "controller_busy", retryable: false });
  await start.promise;
  const queued = assert.rejects(call("key"), { code: "controller_busy" });
  const [a, b] = await Promise.all([stop(), stop()]);
  await Promise.all([first, queued]);
  assert.equal(aborted, true);
  assert.deepEqual(a.result.structuredContent, { stopped: true, released: true, turn_id: "a" });
  assert.deepEqual(a, b);
  await assert.rejects(call("key"), { code: "controller_busy", retryable: false });
  await assert.rejects(call("stop_computer_control"), { code: "controller_busy" });
  assert.deepEqual(calls, [
    ["key", "a"],
    ["stop_computer_control", "a"],
  ]);
});
test("takeover does not clear a newer turn and leaves other owners and ordinary stop usable", async (t) => {
  const { call, calls, stop } = setup(t);
  const newer = { ...owner, turnId: "b" };
  await call("key");
  await call("key", newer);
  await assert.rejects(stop(), { code: "controller_busy" });
  assert.deepEqual(calls, [
    ["key", "a"],
    ["key", "b"],
  ]);
  await call("stop_computer_control", newer);
  await call("key", newer);
  await call("key", { ...owner, workspaceKey: "w2" });
  await call("key", { ...owner, sessionId: "s2" });
  await assert.rejects(call("key"), { code: "controller_busy" });
});
test("a completed native release error cannot turn into a successful takeover", async (t) => {
  const { call, stop } = setup(t, () => {
    throw new InputReleaseError(true, false);
  });
  await assert.rejects(call("key"), { code: "internal", possiblySent: true });
  for (let i = 0; i < 2; i++)
    await assert.rejects(stop(), {
      details: { reason: "input_release_failed", keyboard: true, pointer: false },
      retryable: false,
    });
});
test("takeover requires explicit local main identity, preserving ordinary stop", async (t) => {
  const { call, calls, stop } = setup(t);
  for (const invalid of [
    { turnId: " " },
    { turnId: undefined },
    { clientMode: "web-remote-replayable" },
    { deliveryKind: "web-remote-replayable" },
    { runtimeScope: "subagent" },
    { remoteSessionId: "r" },
  ]) {
    await assert.rejects(stop({ ...owner, ...invalid }), { code: "invalid_request" });
  }
  assert.equal(calls.length, 0);
  await call("stop_computer_control");
  await call("key");
});
