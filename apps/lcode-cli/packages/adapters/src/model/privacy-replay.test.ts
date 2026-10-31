import assert from "node:assert/strict";
import test from "node:test";
import type { ModelReasoningContentBlock, ModelRequest } from "@lcode/contracts";
import { executionPolicyObservationSchema, resolveProviderExecutionPolicy } from "@lcode/shared";
import { ModelPrivacyOwner } from "./privacy-owner.js";
import {
  replayFixture,
  request,
  secret,
  tokenPattern,
  unknownToken,
} from "./privacy-replay.fixture.js";

for (const metadata of [undefined, { anthropic: { signature: "" } }, { openai: {} }])
  test(`unsigned reasoning restores locally and replays after masking (${JSON.stringify(metadata)})`, async (t) => {
    const f = await replayFixture(t);
    f.reply.generate = async (r) => ({
      text: "ok",
      reasoning: [
        {
          type: "reasoning",
          text: String(r.messages[0]!.content),
          ...(metadata ? { providerOptions: metadata } : {}),
        },
      ],
      finishReason: "stop",
      usage: { inputTokens: 1, outputTokens: 1 },
    });
    const model = f.wrap();
    const result = await model.generateText(request);
    assert.equal(result.reasoning![0]!.text, `api_key=${secret}`);
    const history: ModelRequest = {
      ...request,
      messages: [
        ...request.messages,
        { role: "assistant", content: [...result.reasoning!, { type: "text", text: "ok" }] },
        { role: "user", content: "continue" },
      ],
    };
    const before = JSON.stringify(history);
    await model.generateText(history);
    assert.equal(f.calls.length, 2);
    assert.ok(!JSON.stringify(f.calls[1]!.messages).includes(secret));
    assert.equal(JSON.stringify(history), before);
  });

for (const metadata of [
  { anthropic: { signature: "fixture-signature" } },
  { anthropic: { redactedData: "fixture-ciphertext" } },
  { openai: { itemId: "fixture-item", reasoningEncryptedContent: "fixture-ciphertext" } },
  { google: { thoughtSignature: "fixture-signature" } },
  { vendor: { opaqueReference: "fixture-ref" } },
])
  test(`opaque reasoning preserves exact bytes and drops safely on provider/policy changes (${Object.keys(metadata)[0]})`, async (t) => {
    const f = await replayFixture(t);
    const model = f.wrap();
    f.reply.generate = async (r) => ({
      text: "ok",
      reasoning: [
        { type: "reasoning", text: String(r.messages[0]!.content), providerOptions: metadata },
      ],
      finishReason: "stop",
      usage: { inputTokens: 1, outputTokens: 1 },
    });
    const result = await model.generateText(request);
    const original = result.reasoning![0]!;
    assert.ok(tokenPattern.test(original.text));
    assert.deepEqual(original.providerOptions, metadata);
    const history: ModelRequest = {
      ...request,
      messages: [
        { role: "assistant", content: [original, { type: "text", text: "safe original answer" }] },
        { role: "user", content: "continue" },
      ],
    };
    const before = JSON.stringify(history);
    await model.generateText(history);
    assert.deepEqual(
      (f.calls.at(-1)!.messages[0]!.content as ModelReasoningContentBlock[])[0],
      original,
    );
    const cold = f.wrap("fixture-a", new ModelPrivacyOwner(f.store, async () => f.cipher));
    await cold.generateText(history);
    assert.deepEqual(
      (f.calls.at(-1)!.messages[0]!.content as ModelReasoningContentBlock[])[0],
      original,
    );
    for (const target of [
      f.wrap("fixture-b"),
      f.wrap("fixture-a", f.owner, () =>
        resolveProviderExecutionPolicy({ privacy: { emails: true } }),
      ),
    ]) {
      const restored = await target.generateText(history);
      assert.deepEqual(f.calls.at(-1)!.messages[0]!.content, [
        { type: "text", text: "safe original answer" },
      ]);
      assert.equal(
        executionPolicyObservationSchema.parse(restored.providerMetadata!.executionPolicy)
          .portableReasoningBlocks,
        1,
      );
    }
    assert.equal(JSON.stringify(history), before);
  });

test("legacy unknown reasoning uses a portable copy without losing tool calls or originals", async (t) => {
  const f = await replayFixture(t);
  const history: ModelRequest = {
    ...request,
    messages: [
      {
        role: "assistant",
        content: [{ type: "reasoning", text: unknownToken }],
        toolCalls: [{ id: "call", name: "Bash", input: { command: "echo fixture" } }],
      },
      { role: "tool", content: "fixture tool result", toolCallId: "call", toolName: "Bash" },
      { role: "assistant", content: [{ type: "reasoning", text: unknownToken }] },
      { role: "user", content: "continue" },
    ],
  };
  const before = JSON.stringify(history);
  const result = await f.wrap().generateText(history);
  const sent = f.calls[0]!.messages;
  assert.equal(sent.length, 3);
  assert.deepEqual(sent[0]!.toolCalls, history.messages[0]!.toolCalls);
  assert.equal(sent[1]!.content, "fixture tool result");
  assert.ok(!JSON.stringify(sent).includes(unknownToken));
  assert.equal(
    executionPolicyObservationSchema.parse(result.providerMetadata!.executionPolicy)
      .portableReasoningBlocks,
    2,
  );
  assert.equal(JSON.stringify(history), before);
});

test("sensitive opaque reasoning is omitted without registering a signed-text mapping", async (t) => {
  const f = await replayFixture(t);
  const block = {
    type: "reasoning" as const,
    text: secret,
    providerOptions: { anthropic: { signature: "unchanged-fixture" } },
  };
  const result = await f.wrap().generateText({
    ...request,
    messages: [{ role: "assistant", content: [block, { type: "text", text: "safe" }] }],
  });
  assert.deepEqual(f.calls[0]!.messages[0]!.content, [{ type: "text", text: "safe" }]);
  assert.equal(
    result.providerMetadata!.executionPolicy &&
      (result.providerMetadata!.executionPolicy as { portableReasoningBlocks: number })
        .portableReasoningBlocks,
    1,
  );
  assert.equal(block.text, secret);
  assert.equal(block.providerOptions.anthropic.signature, "unchanged-fixture");
});

for (const role of ["user", "system", "assistant", "tool"] as const)
  test(`unknown ${role} text remains fail-closed`, async (t) => {
    const f = await replayFixture(t);
    await assert.rejects(
      f.wrap().generateText({
        ...request,
        messages: [
          {
            role,
            content: unknownToken,
            ...(role === "tool" ? { toolCallId: "call", toolName: "Bash" } : {}),
          },
        ],
      }),
      /Unknown privacy placeholder/u,
    );
    assert.equal(f.calls.length, 0);
  });

test("unknown tool input is not excused by a discarded reasoning block", async (t) => {
  const f = await replayFixture(t);
  await assert.rejects(
    f.wrap().generateText({
      ...request,
      messages: [
        {
          role: "assistant",
          content: [{ type: "reasoning", text: unknownToken }],
          toolCalls: [{ id: "call", name: "Bash", input: { command: unknownToken } }],
        },
      ],
    }),
    /Unknown privacy placeholder/u,
  );
  assert.equal(f.calls.length, 0);
});

test("portable recovery does not bypass a block rule in old reasoning", async (t) => {
  const f = await replayFixture(t);
  const model = f.wrap("fixture-a", f.owner, () =>
    resolveProviderExecutionPolicy({
      privacy: { rules: [{ id: "block", pattern: "blocked-[0-9]{4}", action: "block" }] },
    }),
  );
  await assert.rejects(
    model.generateText({
      ...request,
      messages: [
        {
          role: "assistant",
          content: [
            {
              type: "reasoning",
              text: `blocked-1234 ${unknownToken}`,
              providerOptions: { anthropic: { signature: "fixture-signature" } },
            },
            { type: "text", text: "safe" },
          ],
        },
      ],
    }),
    /Privacy rule blocked/u,
  );
  assert.equal(f.calls.length, 0);
});
