import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { setImmediate as nextTurn } from "node:timers/promises";
import test from "node:test";
import { createNativeCuaHelperV2Client } from "./native-helper-v2.js";

// 用内存管道代替 --broker-stdio，绝不在开发机上发送真实键鼠事件。
const ready = {
  name: "lcode-cua-native",
  protocol: "lcode-cua-native/v2",
  version: "0.1.0",
  offlineReady: true,
  ramOnlyReplay: true,
  features: ["pointerLease", "humanYield", "liveHumanYield"],
};
function harness(t, respond, report = ready) {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stdin: new PassThrough(),
    exitCode: null,
    kill() {
      this.emit("exit");
    },
  });
  const requests = [];
  const handshakes = [];
  const send = (message) => child.stdout.write(JSON.stringify(message) + "\n");
  const intervene = (leaseId = requests[0].params.leaseId) =>
    send({ event: "human_input", leaseId });
  child.stdin.on("data", (line) => {
    const request = JSON.parse(line);
    if (request.method === "broker_info") {
      handshakes.push(request);
      if (report) send({ id: request.id, ok: true, result: report });
      return;
    }
    requests.push(request);
    const { id, params, method } = request;
    if (respond?.({ send, request, intervene })) return;
    const result =
      method === "begin_pointer_lease"
        ? { leaseId: params.leaseId, originBefore: { x: -300, y: 450 }, yieldedToHuman: false }
        : { restored: params.restore, yieldedToHuman: false };
    send({ id, ok: true, result });
  });
  const client = createNativeCuaHelperV2Client({
    platform: "win32",
    binaryPath: process.execPath,
    spawnProcess: () => child,
  });
  t.after(() => client.dispose());
  const guard = (run, signal) =>
    client.guardPointerAction("left_click_drag", {}, [-200, 590], run, { signal });
  return { child, client, guard, intervene, requests, handshakes };
}

test("the native guard denies an already paused lease and does not silently dispatch", async (t) => {
  const { guard } = harness(t, ({ send, request }) => {
    send({ id: request.id, ok: false, error: "paused_by_user" });
    return true;
  });
  const outcome = await guard(() => assert.fail("unexpected dispatch"));
  assert.equal(outcome.yieldedToHuman, true);
  assert.equal(outcome.dispatched, false);
});

test("a concurrent pointer request leaves the current lease and its restoration intact", async (t) => {
  const { guard, requests } = harness(t);
  const first = await guard(async (signal) => {
    const overlap = await guard(() => assert.fail("concurrent dispatch"));
    assert.equal(overlap.yieldedToHuman, false);
    assert.equal(overlap.dispatched, false);
    assert.equal(overlap.reason, "pointer_lease_busy");
    assert.equal(signal.aborted, false);
    return "first";
  });
  assert.equal(first.result, "first");
  assert.deepEqual(
    requests.map((request) => request.method),
    ["begin_pointer_lease", "end_pointer_lease"],
  );
  assert.equal(requests[1].params.restore, true);
});

test("a native busy reply neither yields to a user nor releases another lease", async (t) => {
  const { guard, requests, child } = harness(t, ({ request, send }) => {
    send({ id: request.id, ok: false, error: "pointer_lease_busy" });
    return true;
  });
  const busy = await guard(() => assert.fail("unexpected dispatch"));
  assert.equal(busy.yieldedToHuman, false);
  assert.equal(busy.dispatched, false);
  assert.equal(busy.reason, "pointer_lease_busy");
  assert.deepEqual(
    requests.map((request) => request.method),
    ["begin_pointer_lease"],
  );
  assert.equal(child.stdin.writableEnded, false);
});

test("a real input event before the begin response preempts dispatch", async (t) => {
  const { guard, requests } = harness(t, ({ request, intervene }) => {
    if (request.method === "begin_pointer_lease") intervene();
  });
  const outcome = await guard(() => assert.fail("unexpected dispatch"));
  assert.equal(outcome.dispatched, false);
  assert.equal(outcome.yieldedToHuman, true);
  assert.equal(requests[1].params.restore, false);
});

test("human intervention during a drag aborts the in-flight action and suppresses restoration", async (t) => {
  const { guard, intervene, requests } = harness(t);
  let count = 0;
  const outcome = await guard(async (signal) => {
    count++;
    intervene(requests[0].params.leaseId + 1);
    assert.equal(signal.aborted, false);
    intervene();
    signal.throwIfAborted();
  });
  assert.equal(outcome.dispatched, true);
  assert.equal(outcome.yieldedToHuman, true);
  assert.equal(count, 1);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].params.restore, false);
});

test("a late human input on cleanup invalidates an otherwise successful click", async (t) => {
  const { guard } = harness(t, ({ send, request }) => {
    if (request.method !== "end_pointer_lease") return false;
    send({ id: request.id, ok: true, result: { restored: false, yieldedToHuman: true } });
    return true;
  });
  const outcome = await guard(async () => "ok");
  assert.equal(outcome.yieldedToHuman, true);
  assert.equal(outcome.dispatched, true);
});

test("successful action restores once using its own lease and drag end point", async (t) => {
  const { guard, requests } = harness(t);
  assert.equal((await guard(async () => "ok")).result, "ok");
  assert.equal(requests.length, 2);
  assert.ok(Number.isSafeInteger(requests[0].params.leaseId));
  assert.equal(requests[1].params.leaseId, requests[0].params.leaseId);
  assert.equal(requests[1].params.restore, true);
  assert.deepEqual(requests[1].params.expectedTarget, { x: -200, y: 590 });
});

test("external abort during acquisition releases without any dispatch or cursor movement", async (t) => {
  const abort = new AbortController();
  const { guard, requests, child } = harness(t, () => abort.abort());
  await assert.rejects(
    guard(() => assert.fail("unexpected dispatch"), abort.signal),
    {
      name: "AbortError",
    },
  );
  assert.equal(requests.length, 1);
  assert.equal(child.stdin.writableEnded, true);
});

test("exceptions and reported failures close the lease without claiming the pointer", async (t) => {
  const { guard, requests } = harness(t);
  await assert.rejects(
    guard(async () => {
      throw new Error("stopped");
    }),
    /stopped/,
  );
  assert.equal(requests[1].params.restore, false);
  await guard(async () => ({ isError: true }));
  assert.equal(requests[3].params.restore, false);
});

test("a native child exit during a gesture stops the action, never replaying it", async (t) => {
  const { guard, child, requests } = harness(t);
  await assert.rejects(
    guard(async (signal) => {
      child.emit("exit");
      signal.throwIfAborted();
    }),
    /native_v2_process_exited/,
  );
  assert.equal(requests.length, 1);
});

test("Windows borrows for physical pointer commands including scroll, not a11y or typing", async (t) => {
  const { client, requests } = harness(t);
  for (const toolName of ["left_click", "click", "drag", "left_click_drag", "scroll"]) {
    assert.equal(client.shouldGuardTool(toolName, {}), true);
    assert.equal(client.shouldGuardTool(toolName, { strategy: "a11y" }), false);
  }
  assert.equal(client.shouldGuardTool("type", {}), false);
  await client.guardPointerAction("left_click", { strategy: "a11y" }, null, async () => "ok");
  assert.equal(requests.length, 0);
  await client.guardPointerAction("scroll", {}, null, async () => "ok");
  assert.equal(requests[1].params.expectedTarget, undefined);
  assert.equal(requests[1].params.restore, true);
});

test("cancel and dispose during an unanswered acquisition terminate that worker", async (t) => {
  for (const reason of ["abort", "dispose"]) {
    const abort = new AbortController();
    const { guard, requests, client, child } = harness(t, () => true);
    const pending = guard(() => assert.fail("unexpected dispatch"), abort.signal);
    await nextTurn();
    assert.equal(requests.length, 1);
    if (reason === "abort") abort.abort();
    else await client.dispose();
    await assert.rejects(
      pending,
      reason === "abort" ? { name: "AbortError" } : /native_v2_disposed/,
    );
    assert.equal(child.stdin.writableEnded, true);
    assert.equal(requests.length, 1);
  }
});

test("a running child must advertise live handoff once before it can start a lease", async (t) => {
  const old = harness(t, undefined, { ...ready, features: ["pointerLease", "humanYield"] });
  await assert.rejects(
    old.guard(() => assert.fail("unexpected dispatch")),
    /incompatible_manifest/,
  );
  assert.equal(old.requests.length, 0);
  const current = harness(t);
  await current.guard(async () => "ok");
  await current.guard(async () => "ok");
  assert.equal(current.handshakes.length, 1);
});

test("cancelling a pending capability handshake does not start the lease", async (t) => {
  const { child, guard, requests, handshakes } = harness(t, undefined, null);
  const controller = new AbortController();
  const pending = guard(() => assert.fail("unexpected dispatch"), controller.signal);
  assert.equal(handshakes.length, 1);
  controller.abort();
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(child.stdin.writableEnded, true);
  assert.equal(requests.length, 0);
});

test("caller stop after dispatch never restores the cursor or sends an additional action", async (t) => {
  const abort = new AbortController();
  const { guard, requests } = harness(t);
  let dispatched = 0;
  await assert.rejects(
    guard(async (signal) => {
      dispatched++;
      abort.abort();
      assert.equal(signal.aborted, true);
      return "stale";
    }, abort.signal),
    { name: "AbortError" },
  );
  assert.equal(dispatched, 1);
  assert.equal(requests[1].params.restore, false);
});

test("old and malformed native replies cannot start an unguarded action", async (t) => {
  const { guard } = harness(t, ({ send, request }) => {
    send({ id: request.id, ok: true, result: { originBefore: { x: 0, y: 0 } } });
    return true;
  });
  await assert.rejects(
    guard(() => assert.fail("unexpected dispatch")),
    /invalid_pointer_lease/,
  );
});

test("a confirmed error or uncertain dispatch cannot restore the pointer", async (t) => {
  const { guard, requests } = harness(t);
  for (const structuredContent of [
    { action_sent: false },
    { dispatch_status: "possibly_sent" },
    { dispatch_status: "not_sent" },
  ]) {
    await guard(async () => ({ structuredContent }));
    assert.equal(requests.at(-1).params.restore, false);
  }
});

test("missing binary and non-Windows clients use the original helper without duplication", async (t) => {
  for (const options of [
    { platform: "win32", binaryPath: "" },
    { platform: "darwin", binaryPath: process.execPath },
  ]) {
    const client = createNativeCuaHelperV2Client({
      ...options,
      spawnProcess() {
        assert.fail("should not spawn native helper");
      },
    });
    t.after(() => client.dispose());
    let calls = 0;
    const outcome = await client.guardPointerAction("left_click", {}, null, async () => ++calls);
    assert.equal(outcome.result, 1);
    assert.equal(calls, 1);
  }
});
