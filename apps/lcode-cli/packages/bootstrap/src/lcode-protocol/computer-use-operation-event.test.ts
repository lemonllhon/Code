import assert from "node:assert/strict";
import test from "node:test";
import { SessionEventType, type SessionEvent } from "@lcode/contracts";
import { lcodeComputerUseOperationEventSchema } from "@lcode/shared";
import { mapComputerUseOperationEvent } from "./computer-use-operation-event.js";

test("CUA completion preserves explicit cancellation without changing the success shape", () => {
  for (const resultType of ["success", "cancelled", undefined]) {
    const event = mapComputerUseOperationEvent({
      id: "e" as SessionEvent["id"],
      sessionId: "s" as SessionEvent["sessionId"],
      turnId: "t" as SessionEvent["turnId"],
      traceId: "trace" as SessionEvent["traceId"],
      type: SessionEventType.TurnComplete,
      timestamp: new Date(10),
      sequenceNumber: 1,
      payload: { resultType },
    });
    assert.deepEqual(lcodeComputerUseOperationEventSchema.parse(event), {
      eventId: "e",
      sessionId: "s",
      turnId: "t",
      sequenceNumber: 1,
      timestamp: 10,
      kind: "turn-completed",
      ...(resultType === "cancelled" ? { interrupted: true } : {}),
    });
  }
});
