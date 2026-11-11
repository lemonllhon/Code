import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { SearchCapacity } from "./search-capacity.js";
import { SEARCH_MAX_CONCURRENT } from "./search-bounds.js";
import {
  runBundledRipgrep,
  setRipgrepTimeoutMsForTests,
  setRipgrepWorkerFactoryForTests,
} from "./ripgrep-worker.js";

test("capacity hands released slots to FIFO waiters without admitting more than two", async () => {
  const capacity = new SearchCapacity(2, 2);
  const first = (await capacity.acquire(undefined, 1_000))!;
  const second = (await capacity.acquire(undefined, 1_000))!;
  const order: number[] = [];
  const third = capacity.acquire(undefined, 1_000).then((release) => {
    order.push(3);
    return release!;
  });
  const fourth = capacity.acquire(undefined, 1_000).then((release) => {
    order.push(4);
    return release!;
  });
  await assert.rejects(capacity.acquire(undefined, 1_000), /waiting capacity/);
  assert.deepEqual(order, []);
  first();
  first();
  const releaseThird = await third;
  assert.deepEqual(order, [3]);
  second();
  const releaseFourth = await fourth;
  assert.deepEqual(order, [3, 4]);
  releaseThird();
  releaseFourth();
});

test("queued cancellation and timeout never consume a slot or reappear after release", async () => {
  const capacity = new SearchCapacity(1, 2);
  const release = (await capacity.acquire(undefined, 1_000))!;
  const controller = new AbortController();
  const cancelled = assert.rejects(capacity.acquire(controller.signal, 1_000), {
    name: "AbortError",
  });
  controller.abort();
  await cancelled;
  assert.equal(await capacity.acquire(undefined, 5), undefined);
  const next = capacity.acquire(undefined, 1_000);
  release();
  const releaseNext = (await next)!;
  releaseNext();
  await assert.rejects(capacity.acquire(AbortSignal.abort(), 1_000), { name: "AbortError" });
  assert.equal(await capacity.acquire(undefined, 0), undefined);
});

test("bundled searches hold capacity through real worker termination and cancel queued work", async (t) => {
  let finishTermination: () => void = () => {};
  const termination = new Promise<void>((resolve) => {
    finishTermination = resolve;
  });
  const workers: EventEmitter[] = [];
  let terminations = 0;
  t.after(
    setRipgrepWorkerFactoryForTests(() => {
      const worker = Object.assign(new EventEmitter(), {
        terminate: async () => {
          terminations++;
          await termination;
          return 0;
        },
      });
      workers.push(worker);
      return worker;
    }),
  );
  const runningController = new AbortController();
  const first = assert.rejects(
    runBundledRipgrep([], { ".": process.cwd() }, { signal: runningController.signal }),
    { name: "AbortError" },
  );
  const others = Array.from({ length: SEARCH_MAX_CONCURRENT - 1 }, () =>
    runBundledRipgrep([], { ".": process.cwd() }),
  );
  while (workers.length < SEARCH_MAX_CONCURRENT)
    await new Promise<void>((done) => setImmediate(done));
  const queueController = new AbortController();
  const queued = assert.rejects(
    runBundledRipgrep([], { ".": process.cwd() }, { signal: queueController.signal }),
    { name: "AbortError" },
  );
  queueController.abort();
  await queued;
  const fourth = runBundledRipgrep([], { ".": process.cwd() });
  runningController.abort();
  await new Promise<void>((done) => setImmediate(done));
  assert.equal(terminations, 1);
  assert.equal(
    workers.length,
    SEARCH_MAX_CONCURRENT,
    "slot cannot be reused while termination is pending",
  );
  finishTermination();
  await first;
  while (workers.length < SEARCH_MAX_CONCURRENT + 1)
    await new Promise<void>((done) => setImmediate(done));
  for (const worker of workers.slice(1))
    worker.emit("message", { type: "result", result: { code: 0, stdout: "", stderr: "" } });
  await Promise.all([...others, fourth]);
  assert.equal(
    terminations,
    SEARCH_MAX_CONCURRENT + 1,
    "cancelled queued request never creates a worker",
  );
});

test("queued searches exhaust their original deadline without starting another worker", async (t) => {
  const workers: EventEmitter[] = [];
  t.after(setRipgrepTimeoutMsForTests(1_000));
  t.after(
    setRipgrepWorkerFactoryForTests(() => {
      const worker = Object.assign(new EventEmitter(), { terminate: async () => 0 });
      workers.push(worker);
      return worker;
    }),
  );
  const running = Array.from({ length: SEARCH_MAX_CONCURRENT }, () =>
    runBundledRipgrep([], { ".": process.cwd() }),
  );
  while (workers.length < SEARCH_MAX_CONCURRENT)
    await new Promise<void>((done) => setImmediate(done));
  const restoreDeadline = setRipgrepTimeoutMsForTests(5);
  try {
    const waiting = await runBundledRipgrep([], { ".": process.cwd() });
    assert.equal(waiting.incompleteReason, "timeout");
    assert.equal(workers.length, SEARCH_MAX_CONCURRENT);
  } finally {
    restoreDeadline();
  }
  for (const worker of workers)
    worker.emit("message", { type: "result", result: { code: 0, stdout: "", stderr: "" } });
  await Promise.all(running);
});

test("receiving a released slot does not reset the search's original total deadline", async (t) => {
  let now = 0;
  t.mock.method(Date, "now", () => now);
  t.after(setRipgrepTimeoutMsForTests(1_000));
  const workers: EventEmitter[] = [];
  t.after(
    setRipgrepWorkerFactoryForTests(() => {
      const worker = Object.assign(new EventEmitter(), { terminate: async () => 0 });
      workers.push(worker);
      return worker;
    }),
  );
  const running = Array.from({ length: SEARCH_MAX_CONCURRENT }, () =>
    runBundledRipgrep([], { ".": process.cwd() }),
  );
  while (workers.length < SEARCH_MAX_CONCURRENT)
    await new Promise<void>((done) => setImmediate(done));
  const waiting = runBundledRipgrep([], { ".": process.cwd() });
  now = 1_001;
  workers[0]!.emit("message", { type: "result", result: { code: 0, stdout: "", stderr: "" } });
  assert.equal((await waiting).incompleteReason, "timeout");
  assert.equal(workers.length, SEARCH_MAX_CONCURRENT);
  for (const worker of workers.slice(1))
    worker.emit("message", { type: "result", result: { code: 0, stdout: "", stderr: "" } });
  await Promise.all(running);
});
