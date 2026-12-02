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

test("C10 high-threshold token_pressure skips tiny savings that leave pressure unrelieved, while applying substantial relief and preserving time_based/explicit floors", () => {
  // Simulate a 176k-token session where non-clearable history (e.g. assistant reasoning/args)
  // sits near ~174k tokens and only ~3.5k tokens of older tool outputs are reclaimable.
  const thresholdTokens = 172_800;
  const smallClearable: LocalMicrocompactMessage[] = Array.from({ length: 7 }, (_, i) => [
    {
      role: "assistant" as const,
      content: "step",
      toolCalls: [{ id: `small-${i}`, name: "Bash", input: { command: "ls" } }],
    },
    {
      role: "tool" as const,
      toolCallId: `small-${i}`,
      toolName: "Bash",
      content: i < 2 ? "line output\n".repeat(400) : "ok",
    },
  ]).flat();

  const thrashMessages: LocalMicrocompactMessage[] = [
    { role: "user", content: "non-clearable history", opaqueContextTokens: 174_000 },
    ...smallClearable,
  ];
  const skipped = maybeLocalMicrocompactMessages({
    messages: thrashMessages,
    config: { thresholdTokens },
  });
  assert.equal(skipped.decision.reason, "below_min_savings");
  assert.equal(skipped.payload, undefined);

  // Explicit minTokenSavings override still applies as requested by caller.
  const explicit = maybeLocalMicrocompactMessages({
    messages: thrashMessages,
    config: { thresholdTokens, minTokenSavings: 256 },
  });
  assert.equal(explicit.decision.reason, "applied");
  assert.ok(explicit.payload && explicit.payload.tokensSaved >= 256);

  // Time-based trigger (after idle cache expiry) keeps the low 256-token floor.
  const timeBased = maybeLocalMicrocompactMessages({
    messages: thrashMessages,
    config: { thresholdTokens },
    lastAssistantCompletedAtMs: 0,
    nowMs: 61 * 60_000,
  });
  assert.equal(timeBased.decision.reason, "applied");
  assert.equal(timeBased.payload?.trigger, "time_based");

  // Substantial relief (>= 5% of threshold and drops below threshold) applies cleanly.
  const substantialMessages: LocalMicrocompactMessage[] = [
    { role: "user", content: "non-clearable history", opaqueContextTokens: 162_000 },
    ...Array.from({ length: 7 }, (_, i) => [
      {
        role: "assistant" as const,
        content: "step",
        toolCalls: [{ id: `big-${i}`, name: "Bash", input: { command: "test" } }],
      },
      {
        role: "tool" as const,
        toolCallId: `big-${i}`,
        toolName: "Bash",
        content: i < 2 ? "detailed test log output\n".repeat(1_000) : "ok",
      },
    ]).flat(),
  ];
  const applied = maybeLocalMicrocompactMessages({
    messages: substantialMessages,
    config: { thresholdTokens },
  });
  assert.equal(applied.decision.reason, "applied");
  assert.ok(applied.payload && applied.payload.postMicrocompactTokenCount < thresholdTokens);

  // Unrelieved pressure (post >= threshold) skips when savings are between 5% and 10%,
  // but applies once savings reach >= 10% of threshold.
  const midUnrelievedMessages: LocalMicrocompactMessage[] = [
    { role: "user", content: "non-clearable history", opaqueContextTokens: 174_000 },
    ...Array.from({ length: 7 }, (_, i) => [
      {
        role: "assistant" as const,
        content: "step",
        toolCalls: [{ id: `mid-${i}`, name: "Bash", input: { command: "test" } }],
      },
      {
        role: "tool" as const,
        toolCallId: `mid-${i}`,
        toolName: "Bash",
        content: i < 2 ? "detailed test log output\n".repeat(900) : "ok",
      },
    ]).flat(),
  ];
  const skippedMid = maybeLocalMicrocompactMessages({
    messages: midUnrelievedMessages,
    config: { thresholdTokens },
  });
  assert.equal(skippedMid.decision.reason, "below_min_savings");

  const largeUnrelievedMessages: LocalMicrocompactMessage[] = [
    { role: "user", content: "non-clearable history", opaqueContextTokens: 174_000 },
    ...Array.from({ length: 7 }, (_, i) => [
      {
        role: "assistant" as const,
        content: "step",
        toolCalls: [{ id: `large-${i}`, name: "Bash", input: { command: "test" } }],
      },
      {
        role: "tool" as const,
        toolCallId: `large-${i}`,
        toolName: "Bash",
        content: i < 2 ? "detailed test log output\n".repeat(2_000) : "ok",
      },
    ]).flat(),
  ];
  const appliedLarge = maybeLocalMicrocompactMessages({
    messages: largeUnrelievedMessages,
    config: { thresholdTokens },
  });
  assert.equal(appliedLarge.decision.reason, "applied");
  assert.ok(appliedLarge.payload && appliedLarge.payload.tokensSaved >= 17_280);
});
