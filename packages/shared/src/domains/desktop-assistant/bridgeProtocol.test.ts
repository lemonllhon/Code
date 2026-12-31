import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import {
  DESKTOP_ASSISTANT_MAX_AUDIO_PCM_BYTES,
  DESKTOP_ASSISTANT_MAX_CONTROL_FRAME_BYTES,
  isPriorityAssistantControlMessage,
  parseAssistantBridgeLine,
} from "./bridgeProtocol.js";
import { cuaTakeoverStateSchema } from "../../lcode-protocol-v4/cuaTakeover.js";

const fixturesPath = resolve(import.meta.dirname, "bridgeProtocolFixtures.json");
const fixtures = JSON.parse(readFileSync(fixturesPath, "utf8")) as {
  valid: Array<{
    name: string;
    direction: "assistantToHost" | "hostToAssistant";
    frame: Record<string, unknown>;
  }>;
  invalid: Array<{
    name: string;
    direction: "assistantToHost" | "hostToAssistant";
    expectedCode: string;
    frame: Record<string, unknown>;
  }>;
};

test("golden bridge protocol fixtures accept every valid control and audio frame", () => {
  assert.ok(fixtures.valid.length >= 20);
  for (const item of fixtures.valid) {
    const line = JSON.stringify(item.frame);
    const parsed =
      item.direction === "assistantToHost"
        ? parseAssistantBridgeLine(line, "assistantToHost")
        : parseAssistantBridgeLine(line, "hostToAssistant");
    assert.equal(parsed.ok, true, `expected valid fixture ${item.name}: ${JSON.stringify(parsed)}`);
  }
});

test("golden bridge protocol fixtures reject invalid versions, capabilities, fields and limits", () => {
  assert.ok(fixtures.invalid.length >= 12);
  for (const item of fixtures.invalid) {
    const line = JSON.stringify(item.frame);
    const parsed =
      item.direction === "assistantToHost"
        ? parseAssistantBridgeLine(line, "assistantToHost")
        : parseAssistantBridgeLine(line, "hostToAssistant");
    assert.equal(parsed.ok, false, `expected invalid fixture ${item.name} to fail`);
    if (!parsed.ok) {
      assert.equal(parsed.code, item.expectedCode, `wrong error code for ${item.name}`);
    }
  }
});

test("bridge protocol enforces control 64KiB and audio 3200B PCM / 8KiB wire limits", () => {
  const oversizedText = "x".repeat(DESKTOP_ASSISTANT_MAX_CONTROL_FRAME_BYTES);
  const oversizedControl = JSON.stringify({
    type: "assistant.submit",
    requestId: "req-big",
    bindingId: "bind-1",
    bindingGeneration: 1,
    draftVersion: 1,
    text: oversizedText,
    mode: "ask",
  });
  const controlResult = parseAssistantBridgeLine(oversizedControl, "assistantToHost");
  assert.equal(controlResult.ok, false);
  if (!controlResult.ok) assert.equal(controlResult.code, "frame_too_large");

  const valid3200 = Buffer.alloc(DESKTOP_ASSISTANT_MAX_AUDIO_PCM_BYTES, 1).toString("base64");
  const okAudio = parseAssistantBridgeLine(
    JSON.stringify({
      type: "assistant.dictationAudio",
      bindingId: "bind-1",
      bindingGeneration: 1,
      attemptId: "att-1",
      seq: 1199,
      pcmBase64: valid3200,
    }),
    "assistantToHost",
  );
  assert.equal(okAudio.ok, true);

  const tooLargePcm = Buffer.alloc(DESKTOP_ASSISTANT_MAX_AUDIO_PCM_BYTES + 2, 1).toString("base64");
  const badAudio = parseAssistantBridgeLine(
    JSON.stringify({
      type: "assistant.dictationAudio",
      bindingId: "bind-1",
      bindingGeneration: 1,
      attemptId: "att-1",
      seq: 1,
      pcmBase64: tooLargePcm,
    }),
    "assistantToHost",
  );
  assert.equal(badAudio.ok, false);
  if (!badAudio.ok) assert.equal(badAudio.code, "audio_limit_exceeded");
});

test("priority classification elevates stop, takeover, resolveApproval and dictationCancel over audio/submit", () => {
  for (const item of fixtures.valid.filter((f) => f.direction === "assistantToHost")) {
    const parsed = parseAssistantBridgeLine(JSON.stringify(item.frame), "assistantToHost");
    assert.equal(parsed.ok, true);
    if (!parsed.ok) continue;
    const expected =
      parsed.message.type === "assistant.stop" ||
      parsed.message.type === "assistant.takeOverComputerUse" ||
      parsed.message.type === "assistant.resolveApproval" ||
      parsed.message.type === "assistant.dictationCancel";
    assert.equal(isPriorityAssistantControlMessage(parsed.message), expected, item.name);
  }
});

test("cuaTakeoverStateSchema enforces strict bounded fields and rejects forged extras", () => {
  assert.equal(
    cuaTakeoverStateSchema.safeParse({
      schemaVersion: 1,
      workspaceKey: "/local/ws",
      sessionId: "sess-1",
      turnId: "turn-1",
      toolCallId: "call-1",
      state: "released",
      source: "desktop-assistant",
      seq: 1,
      occurredAt: 1_700_000_000_000,
    }).success,
    true,
  );
  assert.equal(
    cuaTakeoverStateSchema.safeParse({
      schemaVersion: 1,
      workspaceKey: "/local/ws",
      sessionId: "sess-1",
      turnId: "turn-1",
      state: "released",
      source: "desktop-assistant",
      seq: 0,
      occurredAt: 1,
    }).success,
    false,
  );
  assert.equal(
    cuaTakeoverStateSchema.safeParse({
      schemaVersion: 1,
      workspaceKey: "/local/ws",
      sessionId: "sess-1",
      turnId: "turn-1",
      state: "released",
      source: "desktop-assistant",
      seq: 1,
      occurredAt: 1,
      extra: true,
    }).success,
    false,
  );
});

test("pending submit cancellation is a scoped priority control", () => {
  const frame = {
    type: "assistant.cancelSubmission",
    bindingId: "b",
    bindingGeneration: 1,
    requestId: "stop",
    expectedSubmitRequestId: "send",
  };
  const parsed = parseAssistantBridgeLine(JSON.stringify(frame), "assistantToHost");
  assert.ok(parsed.ok && isPriorityAssistantControlMessage(parsed.message));
  for (const change of [{ expectedSubmitRequestId: " " }, { sessionId: "external" }])
    assert.equal(
      parseAssistantBridgeLine(JSON.stringify({ ...frame, ...change }), "assistantToHost").ok,
      false,
    );
});
