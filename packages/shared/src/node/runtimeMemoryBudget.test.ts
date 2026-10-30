import assert from "node:assert/strict";
import test from "node:test";
import {
  createRuntimeMemoryBudget,
  MIB,
  resolveRuntimeHeapMb,
  withRuntimeHeapLimit,
} from "./runtimeMemoryBudget.js";

test("1 GiB admission reserves aggregate agent capacity and releases idempotently", async () => {
  const budget = createRuntimeMemoryBudget(async () => ({
    limitBytes: 1024 * MIB,
    availableBytes: 800 * MIB,
  }));
  const results = await Promise.allSettled([budget.acquire("agent"), budget.acquire("agent")]);
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
  const first = results.find((result) => result.status === "fulfilled");
  assert.ok(first?.status === "fulfilled");
  assert.match(
    String(
      (results.find((result) => result.status === "rejected") as PromiseRejectedResult).reason,
    ),
    /memory budget/i,
  );
  first.value.release();
  first.value.release();
  const retry = await budget.acquire("agent");
  assert.equal(retry.heapMb, 256);
  retry.release();
});

test("Agent tiers use constrained memory and explicit larger or smaller budgets", async () => {
  assert.deepEqual(
    [1, 2, 4, 8, 16, 32, 64].map((gib) => resolveRuntimeHeapMb("agent", gib * 1024 * MIB)),
    [256, 256, 512, 1024, 2048, 4096, 4096],
  );
  for (const [nodeOptions, expected] of [
    [undefined, 2048],
    ["--max-old-space-size=4096", 4096],
    ["--max_old_space_size 128", 128],
    ["--max-old-space-size=8192", 4096],
  ] as const) {
    const budget = createRuntimeMemoryBudget(async () => ({
      limitBytes: 16 * 1024 * MIB,
      availableBytes: 12 * 1024 * MIB,
    }));
    const lease = await budget.acquire("agent", { nodeOptions });
    assert.equal(lease.heapMb, expected);
    assert.ok(lease.reservationBytes! > lease.heapMb * MIB);
    lease.release();
  }
});

test("pressure reduces the selected Agent heap without claiming unreserved capacity", async () => {
  const budget = createRuntimeMemoryBudget(async () => ({
    limitBytes: 4 * 1024 * MIB,
    availableBytes: 800 * MIB,
  }));
  const lease = await budget.acquire("agent");
  assert.equal(lease.heapMb, 256);
  await assert.rejects(budget.acquire("agent"), /memory budget/);
  lease.release();
});

test("actual RSS credits only its own outstanding reservation and ignores released observations", async () => {
  let availableBytes = 1800 * MIB;
  const budget = createRuntimeMemoryBudget(async () => ({
    limitBytes: 8 * 1024 * MIB,
    availableBytes,
  }));
  const first = await budget.acquire("agent");
  assert.equal(first.heapMb, 512);
  availableBytes -= 600 * MIB;
  await assert.rejects(budget.acquire("agent"), /memory budget/);
  first.observeRss!(600 * MIB);
  const second = await budget.acquire("agent");
  assert.equal(second.heapMb, 256);
  first.release();
  first.release();
  first.observeRss!(Number.MAX_SAFE_INTEGER);
  second.release();
  (await budget.acquire("agent")).release();
});

test("heap normalization preserves unrelated quoted options and prevents percentage/young overrides", async () => {
  const original =
    '--require "C:\\tools space\\preload.cjs" --trace-warnings --max_old_space_size=4096 --max-semi-space-size=512 --max-old-space-size-percentage=80';
  const normalized = withRuntimeHeapLimit(original, 192);
  assert.equal(
    normalized,
    '--require "C:\\tools space\\preload.cjs" --trace-warnings --max-old-space-size=192 --max-semi-space-size=16',
  );
  assert.match(withRuntimeHeapLimit("--max-old-space-size 64", 4096), /--max-old-space-size=64 /);
  const budget = createRuntimeMemoryBudget(async () => ({
    limitBytes: 16 * 1024 * MIB,
    availableBytes: 10 * 1024 * MIB,
  }));
  const percentage = await budget.acquire("agent", {
    nodeOptions: "--max-old-space-size=8192 --max-old-space-size-percentage=10",
  });
  assert.equal(percentage.heapMb, 1024);
  percentage.release();
  await assert.rejects(
    budget.acquire("agent", { nodeOptions: "--max-old-space-size=broken" }),
    /Invalid Node heap/,
  );
});

test("memory pressure refuses a new Worker without taking a lease", async () => {
  let availableBytes = 100 * MIB;
  const budget = createRuntimeMemoryBudget(async () => ({
    limitBytes: 1024 * MIB,
    availableBytes,
  }));
  await assert.rejects(budget.acquire("repl-worker"), /memory budget/i);
  availableBytes = 650 * MIB;
  const worker = await budget.acquire("repl-worker");
  await assert.rejects(budget.acquire("repl-worker"), /memory budget/i);
  worker.release();
  (await budget.acquire("repl-worker")).release();
});
