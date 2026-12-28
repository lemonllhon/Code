import assert from "node:assert/strict";
import test from "node:test";
import { runHostShutdownPhases } from "./hostShutdownPhases.js";
import { stringifyHostLogArg } from "../telemetry/hostLog.js";

test("service timeout captures pending owners at the deadline and still fails shutdown", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const logs: Record<string, unknown>[] = [];
  const gate = Promise.withResolvers<void>();
  let ranLast = false;
  const closing = runHostShutdownPhases(
    [
      {
        name: "service-dispose",
        run: () => gate.promise,
        timeoutMs: 3_500,
        pendingResources: () => [{ name: "computer-use-helper", elapsedMs: Date.now() }],
      },
      {
        name: "last",
        run: async () => {
          ranLast = true;
        },
      },
    ],
    { phaseTimeoutMs: 5_000, log: (_, details) => logs.push(details) },
  );
  await Promise.resolve();
  t.mock.timers.tick(3_500);
  const result = await closing;
  gate.resolve();
  assert.equal(ranLast, true);
  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.timedOutPhases, ["service-dispose"]);
  assert.deepEqual(logs, [
    {
      elapsedMs: 3_500,
      phase: "service-dispose",
      timeoutMs: 3_500,
      pendingResources: [{ name: "computer-use-helper", elapsedMs: 3_500 }],
    },
  ]);
});

test("shutdown observes synchronous phase throws and still runs later phases", async () => {
  const ran: string[] = [];
  const result = await runHostShutdownPhases(
    [
      {
        name: "sync",
        run: () => {
          throw new Error("sync failure");
        },
      },
      {
        name: "async",
        run: async () => {
          throw new Error("async failure");
        },
      },
      {
        name: "last",
        run: async () => {
          ran.push("last");
        },
      },
    ],
    { phaseTimeoutMs: 100, log: () => {} },
  );
  assert.deepEqual(ran, ["last"]);
  assert.deepEqual(result.failedPhases, ["sync", "async"]);
  assert.equal(result.exitCode, 1);
});

test("Host logs preserve nested errors, codes, aggregate causes and cyclic context", () => {
  const cause = Object.assign(new Error("connection lost"), { code: "ECONNRESET" });
  const error = new AggregateError([cause], "cleanup failed", { cause });
  const details: Record<string, unknown> = { error };
  details.self = details;
  const logged = JSON.parse(stringifyHostLogArg(details));
  assert.equal(logged.error.message, "cleanup failed");
  assert.equal(logged.error.errors[0].code, "ECONNRESET");
  assert.equal(logged.error.cause.message, "connection lost");
  assert.equal(logged.self, "[Circular]");
  assert.deepEqual(
    JSON.parse(stringifyHostLogArg({ at: new Date(0), bytes: Buffer.from([1, 2]) })),
    { at: new Date(0).toISOString(), bytes: { type: "Buffer", data: [1, 2] } },
  );
});
