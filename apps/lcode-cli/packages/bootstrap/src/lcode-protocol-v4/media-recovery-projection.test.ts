import assert from "node:assert/strict";
import test from "node:test";
import { SessionEventType, type SessionEvent } from "@lcode/contracts";
import { ProductProjection } from "./product-projection.js";

test("standalone media question has one original V4 interaction and resolves identically for continuous/replayable", () => {
  const spec = {
    question: "fixture recovery question",
    requestInput: {
      questions: [
        {
          question: "fixture recovery question",
          header: "Media",
          multiSelect: false,
          options: [
            { label: "Continue", description: "Use text" },
            { label: "Stop", description: "Keep failure" },
          ],
        },
      ],
    },
  };
  const live = new ProductProjection("fixture-session", "fixture-epoch");
  const replay = new ProductProjection("fixture-session", "fixture-epoch");
  const event = (type: SessionEvent["type"], payload: unknown, sequenceNumber: number) =>
    ({
      id: `event-${sequenceNumber}`,
      sessionId: "fixture-session",
      traceId: "fixture-trace",
      turnId: "fixture-turn",
      type,
      payload,
      sequenceNumber,
      timestamp: new Date(sequenceNumber),
    }) as SessionEvent;
  const requested = event(
    SessionEventType.PermissionRequested,
    {
      requestId: "media-recovery",
      toolCallId: "media-question",
      toolName: "AskUserQuestion",
      riskLevel: "low",
      input: spec.requestInput,
      reason: spec.question,
    },
    1,
  );
  live.applyEvent(requested);
  replay.applyEventAtomically(requested, () => true);
  assert.deepEqual(live.getSnapshot(), replay.getSnapshot());
  const pending = live.getSnapshot().pendingInteractions;
  assert.equal(pending.length, 1);
  assert.equal(pending[0]!.anchorRowId, null);
  assert.equal(pending[0]!.payload.kind, "userInput");
  const resolved = event(
    SessionEventType.PermissionResolved,
    {
      requestId: "media-recovery",
      toolCallId: "media-question",
      decision: "modify",
      modifiedInput: { ...spec.requestInput, answers: { [spec.question]: "user description" } },
    },
    2,
  );
  live.applyEvent(resolved);
  replay.applyEventAtomically(resolved, () => true);
  assert.deepEqual(live.getSnapshot(), replay.getSnapshot());
  assert.equal(live.getSnapshot().pendingInteractions.length, 0);
});
