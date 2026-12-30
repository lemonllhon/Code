import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createHelperBackend } from "./helper-backend.js";
import { InputReleaseError } from "./producer/producer-errors.js";

const context = {
  workspaceKey: "workspace",
  sessionId: "session",
  runtimeScope: "main",
  clientMode: "desktop-continuous",
  deliveryKind: "desktop-continuous",
  turnId: "one",
};
const busy = { code: "controller_busy", possiblySent: false, retryable: false };
const noop = () => {};

function helper(t, withDeviceLease, work = noop) {
  const calls = [];
  const backend = createHelperBackend({
    generation: 1,
    capability: "fixture",
    withDeviceLease,
    producer: {
      async dispatch(method, _input, owner, control) {
        calls.push([method, owner.turnId]);
        if (method === "stop_computer_control") return { stopped: true };
        await work(control, owner);
        return { action_sent: true };
      },
      async dispose() {},
    },
  });
  t.after(() => backend.dispose());
  return {
    calls,
    run: (method = "key", input = {}, turnId = "one", extra) =>
      backend.execute({ method, input, context: { ...context, turnId }, ...extra }),
    stop: (turnId = "one") =>
      backend.execute({
        method: "stop_computer_control",
        input: {},
        context: { ...context, turnId },
        takeover: true,
      }),
  };
}

async function device(t) {
  const path = await mkdtemp(join(tmpdir(), "lcode-input-lease-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  const lock = join(path, "device.lock");
  const { withDeviceLease } = await import("./helper-device-lease.js");
  return { lock, lease: (work) => withDeviceLease(work, lock) };
}

test("all input and potentially launching paths share a lease, pinned reads and stop bypass it", async (t) => {
  const h = helper(t, () => {
    throw Object.assign(new Error("busy"), busy);
  });
  for (const method of [
    "key",
    "paste",
    "type",
    "left_click",
    "left_click_drag",
    "scroll",
    "set_value",
    "select_text",
    "perform_action",
    "request_access",
  ]) {
    await assert.rejects(h.run(method), busy);
  }
  await assert.rejects(h.run("get_app_state", { app_ref: { name: "app" } }), busy);
  assert.deepEqual(h.calls, []);
  await h.run("get_app_state", { app_ref: { pid: 12 } });
  await h.run("list_apps");
  await h.run("list_windows");
  await h.stop();
  assert.equal(h.calls.length, 4);
});

test("takeover during admission waits for lock cleanup, cancels queued work, never starts input", async (t) => {
  const acquiring = Promise.withResolvers();
  const granted = Promise.withResolvers();
  let attempts = 0;
  let released = false;
  const h = helper(t, async (work) => {
    attempts++;
    acquiring.resolve();
    await granted.promise;
    try {
      return await work();
    } finally {
      released = true;
    }
  });
  const active = assert.rejects(h.run(), busy);
  await acquiring.promise;
  const queued = assert.rejects(h.run(), busy);
  const stop = h.stop().then(() => assert.ok(released));
  granted.resolve();
  await Promise.all([active, queued, stop]);
  assert.equal(attempts, 1);
  assert.deepEqual(h.calls, [["stop_computer_control", "one"]]);
});

test("competing Helper cannot dispatch during cleanup or release a newer operation via late takeover", async (t) => {
  const { lease } = await device(t);
  const started = Promise.withResolvers();
  const cleanup = Promise.withResolvers();
  const released = Promise.withResolvers();
  const next = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const first = helper(t, lease, async ({ signal }) => {
    started.resolve();
    await once(signal, "abort");
    cleanup.resolve();
    await released.promise;
  });
  const second = helper(t, lease, async () => {
    next.resolve();
    await finish.promise;
  });
  const active = assert.rejects(first.run("left_click_drag"), { code: "controller_busy" });
  try {
    await started.promise;
    const stop = first.stop();
    await cleanup.promise;
    await assert.rejects(second.run(), busy);
    assert.deepEqual(second.calls, []);
    released.resolve();
    await Promise.all([active, stop]);
    const current = second.run("key", {}, "two");
    await next.promise;
    await first.stop();
    await assert.rejects(first.run("key", {}, "three"), busy);
    finish.resolve();
    await current;
    await lease(noop);
  } finally {
    released.resolve();
    finish.resolve();
  }
});

test("process keeps the lock on unconfirmed release, OS reclaims it only at exit", async (t) => {
  const { lease, lock } = await device(t);
  const program = `
    import { withDeviceLease } from "${new URL("./helper-device-lease.js", import.meta.url)}";
    import { InputReleaseError } from "${new URL("./producer/producer-errors.js", import.meta.url)}";
    try {
      await withDeviceLease(() => { throw new InputReleaseError(true, false); }, process.argv[1]);
    } catch (error) {
      process.on("message", () => process.disconnect());
      process.send(error.details);
    }
  `;
  const child = spawn(process.execPath, ["--input-type=module", "--eval", program, lock], {
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  const exited = once(child, "exit");
  try {
    const [details] = await Promise.race([once(child, "message"), exited.then(() => [])]);
    assert.equal(details?.reason, "input_release_failed");
    await assert.rejects(lease(noop), busy);
    child.send("quit");
    assert.deepEqual(await exited, [0, null]);
    await lease(noop);
  } finally {
    if (child.exitCode === null) child.kill();
    await exited;
  }
});

test("unconfirmed release beats takeover and a fresh turn cannot enter the same device", async (t) => {
  let held = false;
  const h = helper(
    t,
    async (work) => {
      if (held) throw Object.assign(new Error("busy"), busy);
      held = true;
      return work();
    },
    () => {
      throw new InputReleaseError(true, false);
    },
  );
  await assert.rejects(h.run(), { code: "internal", possiblySent: true });
  await assert.rejects(h.stop(), { code: "internal", possiblySent: true });
  await assert.rejects(h.run("key", {}, "two"), busy);
});
