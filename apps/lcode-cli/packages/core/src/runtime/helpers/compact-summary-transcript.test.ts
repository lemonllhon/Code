import assert from "node:assert/strict";
import test from "node:test";
import type { ModelInputMessage } from "../../agent/message-history.js";
import { projectCompactSummaryTranscript } from "./compact-summary-transcript.js";
import { buildCompactSummaryRequestMessages } from "../methods/compact-active-helpers.js";
import { buildProviderRequestMessages } from "./provider-request-messages.js";

test("C08 standalone summary retains tool evidence without executable calls or signed reasoning", () => {
  const messages: ModelInputMessage[] = [
    {
      role: "assistant",
      content: [
        { type: "text", text: "Investigating the reported failure" },
        {
          type: "reasoning",
          text: "private intermediate detail",
          providerOptions: { fixture: { signature: "opaque-proof" } },
        },
      ],
      toolCalls: [{ id: "call-fixture", name: "Bash", input: { command: "fixture-check" } }],
    },
    {
      role: "tool",
      toolCallId: "call-fixture",
      toolName: "Bash",
      isError: true,
      content: "Synthetic check failed with exit 1",
    },
  ];
  const original = JSON.stringify(messages);
  const projected = projectCompactSummaryTranscript(messages);
  assert.equal(
    projected.some((message) => message.role === "tool" || message.toolCalls?.length),
    false,
  );
  assert.match(JSON.stringify(projected), /call-fixture/);
  assert.match(JSON.stringify(projected), /fixture-check/);
  assert.match(JSON.stringify(projected), /failed with exit 1/);
  assert.doesNotMatch(JSON.stringify(projected), /private intermediate detail|opaque-proof/);
  assert.equal(JSON.stringify(messages), original);
});

test("C03 historical media remains typed while tool results become transcript evidence", () => {
  const dataUrl = "data:image/png;base64,ZmFrZQ==";
  const projected = projectCompactSummaryTranscript([
    {
      role: "tool",
      toolName: "Read",
      toolCallId: "image-fixture",
      content: [{ type: "image", mediaType: "image/png", dataUrl }],
    },
  ]);
  assert.equal(projected[0]?.role, "user");
  assert.match(JSON.stringify(projected), new RegExp(dataUrl));
  assert.ok(
    Array.isArray(projected[0]?.content) &&
      projected[0].content.some((block) => block.type === "image"),
  );
});

test("C08 transcript projection is confined to summary requests and retains the final instruction", () => {
  const entries = [
    {
      message: {
        role: "assistant" as const,
        content: "Inspect",
        toolCalls: [{ id: "call", name: "Read", input: { file_path: "fixture.ts" } }],
      },
    },
    {
      message: {
        role: "tool" as const,
        toolCallId: "call",
        toolName: "Read",
        content: "original file detail",
      },
    },
  ];
  const summary = buildCompactSummaryRequestMessages(entries, "Summarize the current task");
  assert.equal(
    summary.some((message) => message.role === "tool" || message.toolCalls?.length),
    false,
  );
  assert.match(JSON.stringify(summary.at(-1)), /Summarize the current task/);
  const normal = buildProviderRequestMessages({ entries, applyCacheControl: false }).messages;
  assert.equal(normal[0]?.toolCalls?.[0]?.id, "call");
  assert.equal(normal[1]?.role, "tool");
});
