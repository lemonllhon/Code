import assert from "node:assert/strict";
import test from "node:test";
import { BackgroundCompactCandidate } from "./background-candidate.js";
import { idleCompactAdmission } from "./background-admission.js";
import type { RuntimeMessageEntry } from "../agent/message-history.js";
const entries: RuntimeMessageEntry[] = [{ message: { role: "user", content: "frozen" } }];
const identity = { branch: 0, model: "fixture", entries };

test("background work borrows only an idle original ticket and never enters its foreground queue", async () => {
  let queued = 0;
  let released = 0;
  let available = true;
  const ticket = {
    release() {
      released++;
    },
    publish: async () => {},
  };
  const admission = idleCompactAdmission({
    tryAcquire: () => (available ? ticket : undefined),
    acquire: async () => {
      queued++;
      return ticket;
    },
  });
  const target = { model: { providerId: "fixture", modelId: "fixture" } };
  const borrowed = admission.tryAcquire!(target);
  assert.equal(borrowed, ticket);
  borrowed!.release();
  available = false;
  assert.equal(admission.tryAcquire!(target), undefined);
  await assert.rejects(admission.acquire(target), { name: "AbortError" });
  assert.equal(queued, 0);
  assert.equal(released, 1);
});

test("one candidate, cooldown, safe append, mutation/rewind/model invalidation", async () => {
  for (const change of [
    { branch: 1 },
    { model: "other" },
    { entries: [] },
    { entries: [{ message: { role: "user" as const, content: "edited" } }] },
  ]) {
    const slot = new BackgroundCompactCandidate<string>();
    await slot.start(identity, async () => "summary", 1);
    assert.equal(slot.take({ ...identity, ...change }), undefined);
  }
  const slot = new BackgroundCompactCandidate<string>();
  await slot.start(identity, async () => "summary", 1);
  assert.equal(
    slot.start(identity, async () => "second", 2),
    undefined,
  );
  const tail: RuntimeMessageEntry = { message: { role: "user", content: "new" } };
  assert.deepEqual(slot.take({ ...identity, entries: [...entries, tail] }), {
    value: "summary",
    appended: [tail],
  });
  assert.equal(
    slot.start(identity, async () => "third", 3),
    undefined,
  );
});

test("foreground cancellation never waits or adopts late results; dispose clears ready candidates", async () => {
  const slot = new BackgroundCompactCandidate<string>();
  let resolve!: (text: string) => void;
  let signal!: AbortSignal;
  const work = slot.start(
    identity,
    async (s) => {
      signal = s;
      return new Promise((r) => (resolve = r));
    },
    1,
  );
  slot.cancelPending();
  assert.equal(signal.aborted, true);
  assert.equal(slot.consumeDeferral(), true);
  assert.equal(slot.consumeDeferral(), false);
  resolve("late");
  await work;
  assert.equal(slot.take(identity), undefined);
  await slot.start(identity, async () => "ready", 400_000);
  slot.dispose();
  assert.equal(slot.take(identity), undefined);
});

test("C12: foreground preemption via cancelPending clears cooldown, while real failure keeps 5m cooldown", async () => {
  const preempted = new BackgroundCompactCandidate<string>();
  const abortedWork = preempted.start(
    identity,
    async (signal) =>
      new Promise<string>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      }),
    1_000,
  );
  assert.ok(abortedWork);
  assert.equal(preempted.isCoolingDown(2_000), true);
  preempted.cancelPending();
  await abortedWork;
  assert.equal(preempted.isCoolingDown(2_000), false);
  const restarted = preempted.start(identity, async () => "restarted-ok", 2_000);
  assert.ok(
    restarted,
    "mid-turn start after foreground preemption must not be blocked by cooldown",
  );
  await restarted;
  assert.equal(preempted.state, "ready");
  assert.equal(preempted.isCoolingDown(3_000), true);

  const failed = new BackgroundCompactCandidate<string>();
  const failedWork = failed.start(
    identity,
    async () => {
      throw new Error("provider failure");
    },
    10_000,
  );
  assert.ok(failedWork);
  await assert.rejects(failedWork, /provider failure/);
  assert.equal(failed.state, "idle");
  assert.equal(failed.isCoolingDown(15_000), true);
  assert.equal(
    failed.start(identity, async () => "too-soon", 15_000),
    undefined,
  );
  const afterCooldown = failed.start(identity, async () => "recovered", 10_000 + 5 * 60_000);
  assert.ok(afterCooldown);
  await afterCooldown;
  assert.equal(failed.state, "ready");
});

test("contention yield via cancelPending({ keepCooldown: true }) aborts pending work while keeping cooldown and preserving ready candidates", async () => {
  const slot = new BackgroundCompactCandidate<string>();
  let aborted = false;
  const work = slot.start(
    identity,
    async (signal) =>
      new Promise<string>((_resolve, reject) => {
        signal.addEventListener(
          "abort",
          () => {
            aborted = true;
            reject(new Error("aborted"));
          },
          { once: true },
        );
      }),
    20_000,
  );
  assert.ok(work);
  assert.equal(slot.cancelPending({ keepCooldown: true }), true);
  await work;
  assert.equal(aborted, true);
  assert.equal(slot.state, "idle");
  assert.equal(
    slot.consumeDeferral(),
    false,
    "contention yield should not trigger immediate deferral",
  );
  assert.equal(slot.isCoolingDown(25_000), true, "contention yield must keep 5m cooldown");
  assert.equal(
    slot.start(identity, async () => "blocked-by-cooldown", 25_000),
    undefined,
  );

  // Ready candidate is untouched by cancelPending
  const readyWork = slot.start(identity, async () => "ready-summary", 20_000 + 5 * 60_000);
  assert.ok(readyWork);
  await readyWork;
  assert.equal(slot.state, "ready");
  assert.equal(slot.cancelPending({ keepCooldown: true }), false);
  assert.equal(slot.state, "ready");
});
