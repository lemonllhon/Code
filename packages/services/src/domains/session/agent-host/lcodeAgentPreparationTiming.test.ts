import assert from "node:assert/strict";
import test from "node:test";
import { createAgentPreparationTiming } from "./lcodeAgentPreparationTiming.js";

test("host preparation only emits finite durations and is idempotent", () => {
  let now = 0;
  const records: unknown[] = [];
  const timing = createAgentPreparationTiming(
    true,
    (record) => records.push(record),
    () => now,
  );
  now = 5;
  timing.mark("client_ready");
  now = 7;
  timing.mark("command_ready");
  now = 10;
  timing.finish("completed");
  timing.finish("failed");
  assert.deepEqual(records, [
    { outcome: "completed", totalMs: 10, client_ready: 5, command_ready: 2, browser_context: 3 },
  ]);
});

test("disabled and throwing observations never affect command preparation", () => {
  const disabled = createAgentPreparationTiming(false, () => assert.fail("disabled"));
  disabled.mark("client_ready");
  disabled.finish("failed");
  const enabled = createAgentPreparationTiming(true, () => {
    throw new Error("logger");
  });
  assert.doesNotThrow(() => enabled.finish("failed"));
});
