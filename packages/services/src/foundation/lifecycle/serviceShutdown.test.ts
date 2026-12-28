import assert from "node:assert/strict";
import test from "node:test";
import { ServiceShutdown } from "./serviceShutdown.js";

test("a pending Helper cannot prevent storage cleanup after the Agent has settled", async () => {
  const shutdown = new ServiceShutdown();
  const agent = Promise.withResolvers<void>();
  const helper = Promise.withResolvers<void>();
  const sqlite = Promise.withResolvers<void>();
  const calls: string[] = [];
  const closing = shutdown.disposeLocal({
    consumers: [{ name: "agent-service", run: () => agent.promise }],
    stopHelper: () => {
      calls.push("helper");
      return helper.promise;
    },
    storage: [
      { name: "runtime-environment", run: () => calls.push("runtime") },
      { name: "sqlite-0", run: () => sqlite.resolve() },
    ],
    release: () => calls.push("release"),
  });
  assert.deepEqual(calls, []);
  assert.deepEqual(
    shutdown.pending().map((step) => step.name),
    ["agent-service"],
  );
  agent.resolve();
  await sqlite.promise;
  assert.deepEqual(calls, ["helper", "runtime"]);
  helper.resolve();
  await closing;
  assert.deepEqual(calls, ["helper", "runtime", "release"]);
  assert.deepEqual(shutdown.pending(), []);
});

test("a pending runtime cannot prevent Helper shutdown and both errors survive", async () => {
  const shutdown = new ServiceShutdown();
  const runtime = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const helperError = new Error("unconfirmed");
  const runtimeError = new Error("runtime failure");
  const calls: string[] = [];
  const closing = shutdown.disposeLocal({
    consumers: [],
    stopHelper: () => {
      calls.push("helper");
      throw helperError;
    },
    storage: [
      {
        name: "runtime-environment",
        run: () => {
          started.resolve();
          return runtime.promise;
        },
      },
      { name: "sqlite-0", run: () => calls.push("sqlite") },
    ],
    release: () => calls.push("release"),
  });
  await started.promise;
  assert.deepEqual(calls, ["helper"]);
  runtime.reject(runtimeError);
  function causes(error: unknown): unknown[] {
    if (error instanceof AggregateError) return error.errors.flatMap(causes);
    if (error instanceof Error && error.cause) return causes(error.cause);
    return [error];
  }
  await assert.rejects(closing, (error) => {
    assert.ok(error instanceof AggregateError);
    assert.deepEqual(causes(error), [helperError, runtimeError]);
    const branches = error.errors[0].cause;
    assert.ok(branches instanceof AggregateError);
    assert.deepEqual(
      branches.errors.map((failure: Error) => failure.message),
      [
        "Resource cleanup failed: computer-use-helper",
        "Resource cleanup failed: runtime-environment",
      ],
    );
    return true;
  });
  assert.deepEqual(calls, ["helper", "sqlite", "release"]);
  assert.deepEqual(shutdown.pending(), []);
});
