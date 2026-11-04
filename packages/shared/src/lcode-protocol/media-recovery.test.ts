import assert from "node:assert/strict";
import test from "node:test";
import { lcodeTurnSteerQueuedEventPayloadSchema } from "./index.js";

test("media recovery uses the same strict guide protocol and rejects undeclared sources", () => {
  const fixture = {
    pendingInputId: "recovery",
    input: "description",
    inputPreview: "description",
    inputSize: 11,
    source: "media_recovery_feedback",
    delivery: "guide",
    targetTurnId: "turn",
    queueLength: 1,
  };
  assert.equal(lcodeTurnSteerQueuedEventPayloadSchema.safeParse(fixture).success, true);
  assert.equal(
    lcodeTurnSteerQueuedEventPayloadSchema.safeParse({ ...fixture, source: "unknown" }).success,
    false,
  );
  assert.equal(
    lcodeTurnSteerQueuedEventPayloadSchema.safeParse({ ...fixture, extra: true }).success,
    false,
  );
});
