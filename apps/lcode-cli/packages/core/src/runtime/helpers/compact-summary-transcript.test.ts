import assert from "node:assert/strict";
import test from "node:test";
import { CompactTrigger, type ModelRequest } from "@lcode/contracts";
import type { ModelInputMessage } from "../../agent/message-history.js";
import { projectCompactSummaryTranscript } from "./compact-summary-transcript.js";
import {
  buildCompactSummaryRequestMessages,
  prepareCompactSummaryRequestMessages,
} from "../methods/compact-active-helpers.js";
import { createMockRuntime } from "../methods/lint-runtime-fixture.js";
import { buildProviderRequestMessages } from "./provider-request-messages.js";

test("the compact runner sends the verified source map to the model only", async () => {
  const { runtime, model, storedEvents } = createMockRuntime();
  const sent: ModelRequest[] = [];
  const stream = model.streamText.bind(model);
  Object.assign(model, {
    privacyScope: "fixture",
    streamText(request: ModelRequest) {
      sent.push(request);
      return stream(request);
    },
  });
  runtime.messageHistory.addUser("Inspect the fixture");
  runtime.messageHistory.addAssistant("", [{ id: "call", name: "Read", input: {} }]);
  runtime.messageHistory.addToolResult("call", "Read", "First result", true);
  runtime.messageHistory.addAssistant("Previous response");
  runtime.messageHistory.addUser("Continue");
  runtime.messageHistory.addAssistant("New response");
  const result = await runtime.compactActiveConversation(undefined, runtime.rootTraceContext, [], {
    model,
    trigger: CompactTrigger.Manual,
  });
  assert.equal(result.outcome, "compacted");
  assert.equal(sent.length, 1);
  const request = sent[0]!;
  const verified = request.messages.filter((m, i) => request.privacyHistory?.get(i) === m);
  assert.match(JSON.stringify(verified), /First result/);
  assert.doesNotMatch(JSON.stringify(verified), /New response|Continue/);
  assert.doesNotMatch(JSON.stringify(storedEvents), /privacyHistory/);
});

test("compaction keeps privacy provenance only for completed historical messages", async () => {
  const { runtime, model } = createMockRuntime();
  const entries = (
    [
      { role: "user", content: "Prior turn" },
      { role: "assistant", content: [{ type: "reasoning", text: "omitted" }] },
      {
        role: "assistant",
        content: "old answer",
        toolCalls: [{ id: "a", name: "Read", input: {} }],
      },
      { role: "tool", toolCallId: "a", toolName: "Read", content: "old result" },
      { role: "user", content: "Historical tool result Read (a). Still real user text." },
      { role: "assistant", content: "current answer" },
    ] satisfies ModelInputMessage[]
  ).map((message) => ({ message }));
  for (const useNative of [true, false]) {
    const { messages, privacyHistory } = await prepareCompactSummaryRequestMessages(
      runtime,
      entries,
      {
        compactModel: model,
        compactPrompt: "Summarize",
        modelTraceContext: runtime.rootTraceContext,
        stripMediaForSummary: false,
        aggressiveSummaryTranscript: true,
        useNative,
      },
    );
    const selected = messages.filter((m, i) => privacyHistory?.get(i) === m);
    assert.equal(selected.length, useNative ? 3 : 2);
    assert.match(JSON.stringify(selected), /old result/);
    assert.match(JSON.stringify(selected), /old answer/);
    assert.doesNotMatch(JSON.stringify(selected), /real user text|current answer|Summarize/);
    assert.equal(selected.at(-1)?.role, useNative ? "tool" : "user");
    const prefix = await prepareCompactSummaryRequestMessages(runtime, entries.slice(0, 4), {
      compactModel: model,
      compactPrompt: "Summarize",
      modelTraceContext: runtime.rootTraceContext,
      stripMediaForSummary: false,
      preservedEntries: entries.slice(4),
      useNative,
    });
    assert.equal(prefix.privacyHistory?.size, selected.length);
  }
});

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
