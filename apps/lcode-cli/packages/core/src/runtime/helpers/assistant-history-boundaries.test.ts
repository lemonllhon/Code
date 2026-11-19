import assert from "node:assert/strict";
import test from "node:test";
import { createRuntimeUserEntry, type RuntimeMessageEntry } from "../../agent/message-history.js";
import { buildProviderRequestMessages } from "./provider-request-messages.js";

const prose =
  "Earlier assistant commentary is an unverified observation, while the recorded tool result remains the evidence for the task. "
    .repeat(4)
    .trim();
const reasoning = {
  type: "reasoning" as const,
  text: "private fixture",
  providerOptions: { fixture: { signature: "signed-proof" } },
};
const media = {
  type: "image" as const,
  mediaType: "image/png",
  dataUrl: "data:image/png;base64,ZmFrZQ==",
};
const step = (id: string, text = prose): RuntimeMessageEntry => ({
  message: {
    role: "assistant",
    content: [reasoning, { type: "text", text }, media],
    toolCalls: [{ id, name: "Read", input: { path: `fixture-${id}` } }],
  },
});
const result = (id: string): RuntimeMessageEntry => ({
  message: { role: "tool", content: `Unique evidence ${id}`, toolCallId: id, toolName: "Read" },
});

for (const useMidConversationSystem of [true, false]) {
  test(`completed same-turn tool steps fold typed prose without changing protocol (MCS=${useMidConversationSystem})`, () => {
    const entries: RuntimeMessageEntry[] = [createRuntimeUserEntry("Inspect fixtures.")];
    for (let i = 0; i < 40; i++)
      entries.push(
        step(`call-${i}`, i % 2 ? prose.replace("observation", "note") : prose),
        result(`call-${i}`),
      );
    const original = structuredClone(entries);
    const projection = buildProviderRequestMessages({
      entries,
      useMidConversationSystem,
      applyCacheControl: true,
    });
    assert.equal(projection.messages.length, entries.length);
    for (let i = 1; i < entries.length; i += 2) {
      const source = entries[i]!;
      assert.ok(source.kind !== "attachment");
      const message = projection.messages[i]!;
      assert.ok(Array.isArray(message.content));
      assert.deepEqual(message.content[0], reasoning);
      assert.deepEqual(message.content[2], media);
      assert.deepEqual(message.toolCalls, source.message.toolCalls);
      assert.deepEqual(projection.messages[i + 1]!.content, `Unique evidence call-${(i - 1) / 2}`);
      assert.match(
        JSON.stringify(message.content[1]),
        i === 1 ? /Historical assistant reply/ : /Prior assistant paragraph/,
      );
      assert.equal(projection.sourceEntries[i], entries[i]);
    }
    assert.equal(projection.diagnostics.assistantHistory.attributedMessageCount, 40);
    assert.equal(projection.diagnostics.assistantHistory.foldedParagraphCount, 19);
    assert.equal(projection.diagnostics.assistantHistory.deltaParagraphCount, 20);
    assert.ok(projection.diagnostics.assistantHistory.savedCharacters > 10_000);
    assert.equal(projection.diagnostics.cacheControlIndex, entries.length - 1);
    assert.deepEqual(entries, original);
    assert.deepEqual(
      buildProviderRequestMessages({
        entries: structuredClone(entries),
        useMidConversationSystem,
        applyCacheControl: true,
      }),
      projection,
    );
  });
}

test("pending calls, prefill, query continuation, opaque windows and attachment-only closures stay intact", () => {
  const pending = step("pending");
  const continuation: RuntimeMessageEntry = {
    ...step("continued"),
    queryScope: "output_token_continuation",
  };
  const prefill: RuntimeMessageEntry = { message: { role: "assistant", content: prose } };
  const entries: RuntimeMessageEntry[] = [
    createRuntimeUserEntry("Inspect."),
    pending,
    continuation,
    { message: { role: "user", content: "metadata" }, metadata: { source: "legacy_synthetic" } },
    prefill,
  ];
  const projected = buildProviderRequestMessages({ entries });
  assert.deepEqual(
    projected.messages.filter((m) => m.role === "assistant"),
    [pending, continuation, prefill].map((e) => {
      assert.ok(e.kind !== "attachment");
      return e.message;
    }),
  );
  assert.equal(projected.diagnostics.assistantHistory.attributedMessageCount, 0);
  const closed = step("closed");
  assert.ok(closed.kind !== "attachment");
  assert.deepEqual(
    buildProviderRequestMessages({ entries: [closed, result("closed")] }).messages[0]!.content,
    closed.message.content,
  );
});

test("partial output remains intact through query continuation and multiple pending calls require all results", () => {
  const partial: RuntimeMessageEntry = { message: { role: "assistant", content: prose } };
  const query: RuntimeMessageEntry = {
    ...createRuntimeUserEntry("Continue."),
    queryScope: "output_token_continuation",
  };
  const pending = step("one");
  assert.ok(pending.kind !== "attachment");
  pending.message.toolCalls!.push({ id: "two", name: "Read", input: {} });
  const entries = [
    createRuntimeUserEntry("Inspect."),
    partial,
    query,
    pending,
    result("one"),
    createRuntimeUserEntry("Compare."),
  ];
  const projected = buildProviderRequestMessages({ entries });
  assert.equal(projected.messages[1]!.content, prose);
  assert.deepEqual(projected.messages[3], pending.message);
});

test("a system attachment before continuation cannot steal protection from the partial assistant", () => {
  const entries: RuntimeMessageEntry[] = [
    createRuntimeUserEntry("Inspect."),
    { message: { role: "assistant", content: prose } },
    { message: { role: "system", content: "Fixture runtime context." } },
    { ...createRuntimeUserEntry("Resume partial."), queryScope: "output_token_continuation" },
    { message: { role: "assistant", content: "Partial completed." } },
    createRuntimeUserEntry("Continue the task."),
  ];
  assert.equal(buildProviderRequestMessages({ entries }).messages[1]!.content, prose);
});

test("trusted continuation summaries retain their original prose even with assistant role", () => {
  const summary: RuntimeMessageEntry = {
    message: { role: "assistant", content: prose },
    metadata: { source: "legacy_synthetic", compactProvenance: "summary" },
  };
  const entries = [
    createRuntimeUserEntry("Start."),
    summary,
    structuredClone(summary),
    createRuntimeUserEntry("Resume."),
  ];
  const projected = buildProviderRequestMessages({ entries });
  assert.equal(projected.diagnostics.assistantHistory.foldedParagraphCount, 0);
  assert.equal(projected.diagnostics.assistantHistory.attributedMessageCount, 0);
  assert.ok(String(projected.messages[1]!.content).endsWith(prose));
});

test("Markdown protection is local to code and quotations, including fences crossing text blocks", () => {
  const content = `${prose}\n\n\`\`\`text\n${prose}\n\`\`\`\n\n> ${prose}\n\n    ${prose}\n\n${prose}`;
  const entries: RuntimeMessageEntry[] = [
    createRuntimeUserEntry(prose),
    { message: { role: "assistant", content } },
    {
      message: {
        role: "assistant",
        content: [
          { type: "text", text: `\`\`\`\n${prose}` },
          { type: "text", text: `${prose}\n\`\`\`\n\n${prose}` },
        ],
      },
    },
    createRuntimeUserEntry("Compare the evidence."),
  ];
  const before = structuredClone(entries);
  const projection = buildProviderRequestMessages({ entries });
  const text = String(projection.messages[1]!.content);
  assert.ok(text.includes(`\`\`\`text\n${prose}\n\`\`\``));
  assert.ok(text.includes(`> ${prose}`));
  assert.ok(text.includes(`    ${prose}`));
  assert.match(text, /Prior assistant paragraph/);
  assert.equal(projection.messages[0]!.content, prose);
  const blocks = projection.messages[2]!.content;
  assert.ok(Array.isArray(blocks));
  assert.ok(blocks[0]?.type === "text" && blocks[0].text.includes(`\`\`\`\n${prose}`));
  assert.ok(blocks[1]?.type === "text" && blocks[1].text.startsWith(`${prose}\n\`\`\``));
  assert.deepEqual(entries, before);
});
