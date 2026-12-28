import assert from "node:assert/strict";
import test from "node:test";
import { createRuntimeUserEntry, type RuntimeMessageEntry } from "../../agent/message-history.js";
import { buildProviderRequestMessages } from "./provider-request-messages.js";
import { privacyHistoryEndIndex } from "./provider-entry-origins.js";

const paragraph = "Earlier assistant observation, not a new tool response. ".repeat(5).trim();
const assistant = (content: string): RuntimeMessageEntry => ({
  message: { role: "assistant", content },
});

test("privacy replay stops at the actual turn input even after steering and continuation", () => {
  const current = createRuntimeUserEntry("Resume the fixture.");
  const entries: RuntimeMessageEntry[] = [
    createRuntimeUserEntry("Initial request."),
    assistant("Old reply."),
    current,
    assistant("Still in progress."),
    createRuntimeUserEntry("Additional instructions.", {
      source: "real_user",
      inputPresentation: "user_steer",
    }),
    { ...createRuntimeUserEntry("Continue."), queryScope: "output_token_continuation" },
    createRuntimeUserEntry("Synthetic notice.", { source: "legacy_synthetic" }),
  ];
  for (const useMidConversationSystem of [true, false]) {
    for (const length of [3, entries.length]) {
      const projection = buildProviderRequestMessages({
        entries: entries.slice(0, length),
        useMidConversationSystem,
      });
      assert.equal(privacyHistoryEndIndex(projection), 2);
      assert.equal(projection.sourceEntries[2], current);
      assert.equal(privacyHistoryEndIndex({ messages: projection.messages }), undefined);
      assert.equal(
        privacyHistoryEndIndex({ ...projection, sourceEntries: projection.sourceEntries.slice(1) }),
        undefined,
      );
    }
    const synthetic = buildProviderRequestMessages({
      entries: entries.slice(3),
      useMidConversationSystem,
    });
    assert.equal(privacyHistoryEndIndex(synthetic), undefined);
  }
});

for (const useMidConversationSystem of [true, false]) {
  test(`historical prose keeps its role and repeated paragraphs keep a stable prefix across turns (MCS=${useMidConversationSystem})`, () => {
    const entries = [
      createRuntimeUserEntry("Investigate the fixture."),
      assistant(`${paragraph}\n\nFirst distinct finding.`),
      createRuntimeUserEntry("Continue."),
      assistant(`${paragraph}\n\nSecond distinct finding.`),
      createRuntimeUserEntry("Apply the repair."),
      assistant(paragraph),
    ];
    const before = structuredClone(entries);
    const project = () => buildProviderRequestMessages({ entries, useMidConversationSystem });
    const first = project();
    const prefix = buildProviderRequestMessages({
      entries: entries.slice(0, 3),
      useMidConversationSystem,
    });
    assert.deepEqual(first.messages.slice(0, 3), prefix.messages);
    assert.equal(first.messages[1]!.role, "assistant");
    assert.equal(first.messages[1]!.content, `${paragraph}\n\nFirst distinct finding.`);
    assert.doesNotMatch(JSON.stringify(first.messages), /Historical assistant reply:/);
    assert.doesNotMatch(JSON.stringify(first.messages), /(?:Retained|Prior) assistant paragraph/);
    assert.match(String(first.messages[3]!.content), /Second distinct finding/);
    assert.equal(first.messages.at(-1)!.content, paragraph, "active turn remains intact");
    assert.deepEqual(first, project(), "projection does not accumulate markers");
    assert.deepEqual(entries, before, "canonical entries stay unchanged");
    assert.equal(first.sourceEntries[3], entries[3]);
    // 冷恢复仅重新载入 canonical 事实，不持久化派生标记或去重状态。
    assert.deepEqual(
      buildProviderRequestMessages({ entries: structuredClone(entries), useMidConversationSystem })
        .messages,
      first.messages,
    );
  });
}

test("user evidence, code, quoted transcripts and native windows are not rewritten", () => {
  const protectedEntries: RuntimeMessageEntry[] = [
    createRuntimeUserEntry(paragraph),
    { message: { role: "tool", content: paragraph, toolCallId: "call" } },
    assistant(`\`\`\`text\n${paragraph}\n\`\`\``),
    assistant(`> ${paragraph}`),
    assistant(`    ${paragraph}`),
    {
      ...assistant(paragraph),
      metadata: {
        source: "legacy_synthetic",
        nativeWindow: {
          protocol: "openai-responses",
          version: 1,
          scopeKey: "a".repeat(64),
          modelId: "fixture-current",
          payload: "opaque",
          requestShapeHash: "b".repeat(64),
        },
      },
    },
  ];
  const entries = [...protectedEntries, createRuntimeUserEntry("Compare the quoted evidence.")];
  const result = buildProviderRequestMessages({ entries, applyCacheControl: true });
  protectedEntries.forEach((entry, index) => {
    assert.ok(entry.kind !== "attachment");
    assert.deepEqual(result.messages[index]!.content, entry.message.content);
  });
  assert.equal(result.diagnostics.cacheControlIndex, entries.length - 1);
  assert.equal(result.diagnostics.latestRealUserMessageIndex, entries.length - 1);
  assert.equal(
    buildProviderRequestMessages({ entries: [assistant(paragraph)] }).messages[0]!.content,
    paragraph,
  );
});
