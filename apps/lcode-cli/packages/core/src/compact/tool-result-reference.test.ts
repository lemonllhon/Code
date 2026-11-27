import assert from "node:assert/strict";
import test from "node:test";
import { archivedToolResultReference, toolResultContentHash } from "./tool-result-reference.js";
import { maybeLocalMicrocompactMessages } from "./microcompact.js";
import type { LocalMicrocompactMessage } from "./microcompact.js";

function fixture() {
  return Array.from({ length: 9 }, (_, i) => [
    {
      role: "assistant",
      content: "inspect",
      toolCalls: [{ id: `call-${i}`, name: "Bash", input: { command: "fixture" } }],
    },
    {
      role: "tool",
      toolCallId: `call-${i}`,
      toolName: "Bash",
      content: "output\n".repeat(1000),
      isError: i === 1,
    },
  ]).flat();
}

test("C03 archives only old successful output with a durable scoped/hash reference", () => {
  const messages = fixture();
  const result = maybeLocalMicrocompactMessages({
    messages,
    config: { thresholdTokens: 1 },
    clearContent: (message) =>
      archivedToolResultReference({
        sessionId: "sess_fixture",
        toolCallId: message.toolCallId!,
        toolName: message.toolName!,
        content: message.content as string,
      }),
  });
  assert.equal(result.decision.reason, "applied");
  const reference = result.messages[1]!.content as string;
  assert.match(reference, /ReadSessionContext/);
  assert.match(reference, /sess_fixture.*call-0/);
  assert.doesNotMatch(reference, /"query"|Historical output does not prove/);
  assert.ok(reference.length < 230);
  assert.match(
    result.messages[1]!.content as string,
    new RegExp(toolResultContentHash(messages[1]!.content as string)),
  );
  assert.equal(result.messages[3], messages[3], "error is protected and shared rather than cloned");
  assert.equal(result.messages.at(-1), messages.at(-1), "recent output remains exact");
  assert.equal(messages[1]!.content, "output\n".repeat(1000), "original must not be mutated");
});

test("C03 incomplete tool groups and media cannot be cleared", () => {
  const messages: LocalMicrocompactMessage[] = fixture();
  messages[0]!.toolCalls!.push({ id: "pending", name: "Bash", input: {} as { command: string } });
  messages[5]!.content = [
    { type: "image", mediaType: "image/png", dataUrl: "data:image/png;base64,ZmFrZQ==" },
  ];
  const result = maybeLocalMicrocompactMessages({ messages, config: { thresholdTokens: 1 } });
  assert.equal(result.messages[1], messages[1]);
  assert.equal(result.messages[5], messages[5]);
});
