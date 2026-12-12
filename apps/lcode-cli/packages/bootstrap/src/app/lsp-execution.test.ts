import assert from "node:assert/strict";
import test from "node:test";
import type { ExecutionPort } from "@lcode/contracts";
import { withLspInvalidation } from "./lsp-execution.js";

test("invalidate on batch outcome unknown, explicit file invalidation and real background settlement", async () => {
  let changes = 0;
  const complete = Promise.withResolvers<void>();
  const base = {
    runBatch: async () => {
      throw Error("outcome_unknown");
    },
    invalidatePaths: async () => {},
    start: async () => ({ taskId: "bg" }),
    waitForBackgroundTask: () => complete.promise,
  } as unknown as ExecutionPort;
  const port = withLspInvalidation(base, () => {
    changes++;
  });
  await assert.rejects(port.runBatch!({ jobs: [] }), /outcome_unknown/);
  await port.invalidatePaths!(["foo.ts"]);
  await port.start!({ command: { mode: "shell", command: "fixture" } });
  assert.equal(changes, 3);
  complete.resolve();
  await complete.promise;
  assert.equal(changes, 4);
});
