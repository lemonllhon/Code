import assert from "node:assert/strict";
import test from "node:test";
import {
  createRuntimeMemoryBudget,
  MIB,
  RuntimeMemoryBudgetError,
  formatRuntimeMemoryBudgetDiagnostics,
  resolveRuntimeHeapMb,
  withRuntimeHeapLimit,
} from "./runtimeMemoryBudget.js";

test("search workers use larger heaps with full aggregate reservations and preserve smaller overrides", async () => {
  assert.equal(resolveRuntimeHeapMb("search-worker", 2048 * MIB), 192);
  assert.equal(resolveRuntimeHeapMb("search-worker", 8192 * MIB), 384);
  assert.equal(resolveRuntimeHeapMb("repl-worker", 2048 * MIB), 96);
  assert.equal(resolveRuntimeHeapMb("repl-worker", 8192 * MIB), 192);
  const budget = createRuntimeMemoryBudget(async () => ({
    limitBytes: 16384 * MIB,
    availableBytes: 12288 * MIB,
  }));
  const searches = await Promise.all(
    Array.from({ length: 4 }, () => budget.acquire("search-worker")),
  );
  assert.ok(searches.every((lease) => lease.heapMb === 384));
  assert.equal(
    searches.reduce((total, lease) => total + lease.reservationBytes!, 0),
    2048 * MIB,
  );
  for (const lease of searches) lease.release();
  const smaller = await budget.acquire("search-worker", {
    nodeOptions: "--max-old-space-size=128",
  });
  assert.equal(smaller.heapMb, 128);
  assert.equal(smaller.reservationBytes, 256 * MIB);
  smaller.release();
  const constrained = createRuntimeMemoryBudget(async () => ({
    limitBytes: 2048 * MIB,
    availableBytes: 1500 * MIB,
  }));
  const low = await constrained.acquire("search-worker");
  assert.equal(low.heapMb, 192);
  assert.equal(low.reservationBytes, 320 * MIB);
  low.release();
});

test("ample machine memory admits many observed small agents beyond their former fixed startup allowances", async () => {
  let availableBytes = 12288 * MIB;
  const budget = createRuntimeMemoryBudget(async () => ({
    limitBytes: 16384 * MIB,
    availableBytes,
  }));
  const leases = [];
  try {
    for (let index = 0; index < 40; index++) {
      const lease = await budget.acquire("agent");
      leases.push(lease);
      assert.equal(lease.heapMb, 2048, "ample actual headroom preserves the requested heap tier");
      availableBytes -= 100 * MIB;
      lease.observeRss!(100 * MIB);
    }
    const final = await budget.acquire("agent");
    assert.equal(final.decision?.observedAgentCount, 40);
    assert.ok(final.decision!.agentGrowthReserveBytes < 40 * 192 * MIB);
    final.release();
  } finally {
    for (const lease of leases) lease.release();
  }
});

test("observed growth reservations shrink and recover with actual headroom without changing ownership", async () => {
  let availableBytes = 8192 * MIB;
  const budget = createRuntimeMemoryBudget(async () => ({
    limitBytes: 16384 * MIB,
    availableBytes,
  }));
  const first = await budget.acquire("agent");
  first.observeRss!(100 * MIB);
  const ample = await budget.acquire("agent");
  assert.equal(ample.decision?.pendingBytes, 192 * MIB);
  assert.equal(ample.decision?.reservedBytes, 292 * MIB);
  ample.release();
  availableBytes = 1288 * MIB;
  const tight = await budget.acquire("agent");
  assert.equal(tight.heapMb, 256);
  assert.equal(tight.decision?.agentGrowthReserveBytes, 164 * MIB);
  tight.release();
  availableBytes = 8192 * MIB;
  const restored = await budget.acquire("agent");
  assert.equal(restored.decision?.agentGrowthReserveBytes, 192 * MIB);
  restored.release();
  first.observeRss!(0);
  first.observeRss!(-1);
  first.observeRss!(Number.NaN);
  const unknown = await budget.acquire("agent");
  assert.equal(unknown.decision?.pendingBytes, 704 * MIB);
  assert.equal(unknown.decision?.observedAgentCount, 0);
  unknown.release();
  first.release();
});

test("larger search heaps cannot bypass real pressure or retain released reservations", async () => {
  let availableBytes = 8000 * MIB;
  const budget = createRuntimeMemoryBudget(async () => ({
    limitBytes: 16384 * MIB,
    availableBytes,
  }));
  const first = await budget.acquire("search-worker");
  availableBytes = 1400 * MIB;
  await assert.rejects(budget.acquire("search-worker"), RuntimeMemoryBudgetError);
  first.release();
  first.release();
  const next = await budget.acquire("search-worker");
  assert.equal(next.heapMb, 384);
  next.release();
});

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
    assert.ok(lease.reservationBytes! <= 704 * MIB);
    lease.release();
  }
});

test("16 GiB workspaces reserve startup capacity instead of every unused maximum heap", async () => {
  let availableBytes = 8192 * MIB;
  const budget = createRuntimeMemoryBudget(async () => ({
    limitBytes: 16384 * MIB,
    availableBytes,
  }));
  const leases = [];
  try {
    for (let index = 0; index < 6; index++) {
      const lease = await budget.acquire("agent");
      leases.push(lease);
      assert.equal(lease.heapMb, 2048);
      assert.equal(lease.reservationBytes, 704 * MIB);
      availableBytes -= 200 * MIB;
      lease.observeRss!(200 * MIB);
    }
    assert.equal(availableBytes / MIB, 6992);
  } finally {
    for (const lease of leases) lease.release();
  }
});

test("unsampled parallel startups stay bounded and admission recovers after release", async () => {
  const budget = createRuntimeMemoryBudget(async () => ({
    limitBytes: 16384 * MIB,
    availableBytes: 8192 * MIB,
  }));
  const results = await Promise.allSettled(
    Array.from({ length: 24 }, () => budget.acquire("agent")),
  );
  const leases = results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : []));
  assert.ok(leases.length >= 6 && leases.length < 24);
  assert.ok(leases.reduce((sum, lease) => sum + lease.reservationBytes!, 0) <= (8192 - 512) * MIB);
  for (const result of results) {
    if (result.status === "rejected") {
      assert.ok(result.reason instanceof RuntimeMemoryBudgetError);
      assert.equal(result.reason.reason, "startup-reservations");
      assert.ok(result.reason.decision);
      assert.ok(
        result.reason.decision.capacityBytes < result.reason.decision.minimumReservationBytes,
      );
    }
  }
  for (const lease of leases) lease.release();
  (await budget.acquire("agent")).release();
});

test("real RSS growth and system pressure still refuse new agents and release restores admission", async () => {
  let availableBytes = 3800 * MIB;
  const budget = createRuntimeMemoryBudget(async () => ({
    limitBytes: 16384 * MIB,
    availableBytes,
  }));
  const lease = await budget.acquire("agent");
  lease.observeRss!(3000 * MIB);
  availableBytes -= 3000 * MIB;
  await assert.rejects(budget.acquire("agent"), (error: unknown) => {
    assert.ok(error instanceof RuntimeMemoryBudgetError);
    assert.equal(error.reason, "system-pressure");
    assert.equal(error.decision?.availableBytes, 800 * MIB);
    return true;
  });
  lease.release();
  lease.observeRss!(Number.MAX_SAFE_INTEGER);
  availableBytes = 4096 * MIB;
  (await budget.acquire("agent")).release();
});

test("auxiliary agents keep separate heap caps and startup reservations", async () => {
  for (const gib of [1, 16]) {
    const budget = createRuntimeMemoryBudget(async () => ({
      limitBytes: gib * 1024 * MIB,
      availableBytes: gib * 800 * MIB,
    }));
    const lease = await budget.acquire("auxiliary-agent", {
      nodeOptions: "--max-old-space-size=4096",
    });
    assert.equal(lease.heapMb, gib === 1 ? 256 : 512);
    assert.equal(lease.reservationBytes, 448 * MIB);
    lease.release();
    const smaller = await budget.acquire("auxiliary-agent", {
      nodeOptions: "--max-old-space-size=128",
    });
    assert.equal(smaller.heapMb, 128);
    smaller.release();
  }
  const budget = createRuntimeMemoryBudget(async () => ({
    limitBytes: 16384 * MIB,
    availableBytes: 6144 * MIB,
  }));
  const leases = [];
  try {
    for (const role of ["agent", "auxiliary-agent", "auxiliary-agent", "agent"] as const)
      leases.push(await budget.acquire(role));
    assert.deepEqual(
      leases.map((lease) => lease.heapMb),
      [2048, 512, 512, 2048],
    );
    assert.deepEqual(
      leases.map((lease) => lease.reservationBytes! / MIB),
      [704, 448, 448, 704],
    );
  } finally {
    for (const lease of leases) lease.release();
  }
});

test("RSS observations keep a growth window and zero observations retain ownership until release", async () => {
  let availableBytes = 8192 * MIB;
  const budget = createRuntimeMemoryBudget(async () => ({
    limitBytes: 16384 * MIB,
    availableBytes,
  }));
  const first = await budget.acquire("agent");
  availableBytes -= 1000 * MIB;
  first.observeRss!(1000 * MIB);
  const second = await budget.acquire("agent");
  assert.equal(second.decision?.pendingBytes, 192 * MIB);
  assert.equal(second.decision?.reservedBytes, 1192 * MIB);
  second.release();
  first.observeRss!(0);
  availableBytes += 1000 * MIB;
  const third = await budget.acquire("agent");
  assert.equal(third.decision?.pendingBytes, 704 * MIB);
  third.release();
  first.release();
  first.observeRss!(Number.MAX_SAFE_INTEGER);
  const fourth = await budget.acquire("agent");
  assert.equal(fourth.decision?.reservedBytes, 0);
  fourth.release();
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

test("formatRuntimeMemoryBudgetDiagnostics summarizes reason and MiB counters without mutating message", () => {
  const errWithoutDecision = new RuntimeMemoryBudgetError("repl-worker", "worker-concurrency");
  assert.equal(
    formatRuntimeMemoryBudgetDiagnostics(errWithoutDecision),
    "reason=worker-concurrency",
  );
  assert.match(errWithoutDecision.message, /insufficient for repl-worker/);

  const errWithDecision = new RuntimeMemoryBudgetError("repl-worker", "system-pressure", {
    limitBytes: 8192 * MIB,
    availableBytes: 512 * MIB,
    hostRssBytes: 256 * MIB,
    pendingBytes: 128 * MIB,
    reservedBytes: 384 * MIB,
    headroomBytes: 512 * MIB,
    capacityBytes: 0,
    requestedHeapMb: 192,
    minimumReservationBytes: 320 * MIB,
    observedAgentCount: 1,
    agentGrowthReserveBytes: 128 * MIB,
  });
  assert.equal(
    formatRuntimeMemoryBudgetDiagnostics(errWithDecision),
    "reason=system-pressure availMiB=512 limitMiB=8192 capMiB=0 reservedMiB=384 pendingMiB=128 reqHeapMiB=192",
  );
});

test("20 GiB and 32 GiB desktop hosts cap system headroom at 512 MiB and admit degraded agents under 1.1-1.6 GiB free RAM", async () => {
  for (const [limitGiB, freeMiB, expectedHeap] of [
    [20, 1558, 512],
    [20, 1100, 256],
    [32, 1600, 512],
    [32, 1050, 256],
  ] as const) {
    const budget = createRuntimeMemoryBudget(async () => ({
      limitBytes: limitGiB * 1024 * MIB,
      availableBytes: freeMiB * MIB,
    }));
    const lease = await budget.acquire("agent");
    assert.equal(lease.decision?.headroomBytes, 512 * MIB);
    assert.equal(lease.heapMb, expectedHeap);
    lease.release();
  }
});
