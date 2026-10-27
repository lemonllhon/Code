import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { beginLocalTurnPreparation, hasLocalTurnPreparationObserver } from "@lcode/contracts";
import { localTtftFactsSchema, type CommandEnvelope } from "@lcode/shared/lcode-protocol-v4";
import { LocalTtftRecorder } from "./local-ttft.js";

test("the original recorder preserves request correlation in strict v1 preparation details", () => {
  const recorder = new LocalTtftRecorder();
  const commandId = "timing-recorder-fixture",
    sessionId = "sess_timing_recorder";
  try {
    recorder.receive(
      {
        commandId,
        sessionId,
        type: "sendText",
        issuedAt: Date.now(),
        payload: { text: "fixture" },
        ttft: { version: 1, observationId: randomUUID() },
      } as CommandEnvelope,
      false,
    );
    const finish = beginLocalTurnPreparation(
      { queryId: commandId, sessionId, turnId: "turn_fixture" },
      "request_assembly",
      "http_send",
      { requestId: "wire-fixture" },
    );
    finish();
    const facts = recorder.forSession(sessionId, commandId);
    assert.ok(facts);
    assert.equal(facts.details?.[0]?.requestId, "wire-fixture");
    assert.equal(facts.details?.[0]?.stage, "request_assembly");
    assert.ok(facts.details?.[0]?.id.endsWith(":http_send"));
    assert.ok(localTtftFactsSchema.safeParse(facts).success);
  } finally {
    recorder.clear();
  }
  assert.equal(hasLocalTurnPreparationObserver({ queryId: commandId }), false);
});
