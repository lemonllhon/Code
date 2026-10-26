import assert from "node:assert/strict";
import test from "node:test";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SharedQuotaInput } from "@lcode/provider";
import { ApiKeyPool } from "./api-key-pool-owner.js";
import { FileSharedQuotaCoordinator } from "./api-key-shared-quota.js";

const input = (attemptId: string, createdAt = Date.now()): SharedQuotaInput => ({
  providerId: "fixture",
  poolId: "team",
  keyId: "fixture",
  maxInFlight: 1,
  request: { attemptId, scopeKey: "fixture", createdAt },
  windows: [],
});

test("local acquire admits simultaneous requests; release waits for physical end", async (t) => {
  const pool = new ApiKeyPool([{ id: "fixture", apiKey: "synthetic" }]);
  pool.configureRouting({ version: 1, strategy: "reliable-first" });
  t.after(() => pool.dispose());
  const first = await pool.acquire();
  first.begin!();
  const second = await pool.acquire();
  second.begin!();
  assert.equal(pool.readRoutingDiagnostics().items[0]!.inFlight, 2);
  first.release();
  assert.equal(pool.readRoutingDiagnostics().items[0]!.inFlight, 2);
  first.end!(true);
  first.end!(true);
  assert.equal(pool.readRoutingDiagnostics().items[0]!.inFlight, 1);
  second.release();
  second.end!(true);
  assert.equal(pool.readRoutingDiagnostics().items[0]!.inFlight, 0);
  const controller = new AbortController();
  controller.abort(new Error("cancel fixture"));
  await assert.rejects(pool.acquire(controller.signal), /cancel fixture/);
  pool.dispose();
  await assert.rejects(pool.acquire(), /disposed/);
});

test("shared real quota still rejects an excessive request without concurrency limits", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "dynamic-quota-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const owner = new FileSharedQuotaCoordinator(directory);
  const value = {
    ...input("first"),
    request: { ...input("first").request, tokens: { total: 60, quality: "bound" as const } },
    windows: [
      {
        resourceId: "tokens",
        instanceId: "one",
        revision: 1,
        kind: "budget" as const,
        quality: "fresh" as const,
        unit: "tokens",
        remaining: 100,
        limit: 100,
      },
    ],
  };
  const lease = await owner.reserve(value);
  await owner.dispatch(lease);
  await assert.rejects(
    owner.reserve({ ...value, request: { ...value.request, attemptId: "blocked" } }),
    (error: unknown) => (error as { code?: string }).code === "quota-exhausted",
  );
  await owner.finish(lease, "cancelled");
});

test("shared owner expires unsent reservations and retains dispatched requests until physical end", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "dynamic-lifecycle-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let now = Date.now();
  const owner = new FileSharedQuotaCoordinator(directory, { now: () => now });
  await owner.reserve(input("unsent", now));
  const active = await owner.reserve(input("active", now));
  await owner.dispatch(active);
  now += 120_000;
  const next = await owner.reserve(input("next", now));
  const view = await owner.inspect("fixture", "team");
  assert.equal(view.inFlight, 1);
  assert.equal(view.reservations, 2);
  await owner.cancel(next);
  await owner.finish(active, "cancelled");
  // 已过期且确认结束的旧句柄可退休；迟到回调必须拒绝，不能改写后续请求。
  await assert.rejects(owner.finish(active, "cancelled"), /owner-stale/);
  assert.equal((await owner.inspect("fixture", "team")).inFlight, 0);
});

test(
  "two real processes share dynamic in-flight accounting and reclaim independently",
  { timeout: 15_000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "dynamic-process-"));
    const child = fork(
      new URL("./api-key-capacity-owner.fixture.ts", import.meta.url),
      [directory],
      {
        execArgv: ["--import", "tsx"],
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe", "ipc"],
      },
    );
    let errors = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      errors += chunk.toString();
    });
    const closed = once(child, "exit");
    t.after(async () => {
      if (child.exitCode === null) child.kill();
      await closed;
      await rm(directory, { recursive: true, force: true });
    });
    assert.deepEqual((await once(child, "message"))[0], "ready", errors);
    const owner = new FileSharedQuotaCoordinator(directory);
    const lease = await owner.reserve(input("parent"));
    await owner.dispatch(lease);
    assert.equal((await owner.inspect("fixture", "team")).inFlight, 2);
    child.send("finish");
    assert.equal((await closed)[0], 0, errors);
    assert.equal((await owner.inspect("fixture", "team")).inFlight, 1);
    await owner.finish(lease, "cancelled");
    assert.equal((await owner.inspect("fixture", "team")).inFlight, 0);
  },
);
