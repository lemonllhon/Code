import assert from "node:assert/strict";
import test from "node:test";
import { createOpenAI } from "@ai-sdk/openai";
import { generateText } from "ai";
import type { ModelInputMessage } from "@lcode/contracts";
import { toAiSdkMessages } from "./transform.js";

test("openai-responses strips non-OpenAI reasoning blocks and store=false unencrypted reasoning while keeping valid blocks", () => {
  const history: ModelInputMessage[] = [
    { role: "user", content: "check status" },
    {
      role: "assistant",
      content: [
        { type: "reasoning", text: "plain cross-model reasoning without openai metadata" },
        {
          type: "reasoning",
          text: "stored item without encrypted content",
          providerOptions: { openai: { itemId: "rs_stored_only" } },
        },
        {
          type: "reasoning",
          text: "",
          providerOptions: {
            openai: { itemId: "rs_encrypted", reasoningEncryptedContent: "enc_blob_1" },
          },
        },
        { type: "text", text: "final answer" },
      ],
    },
  ];

  // Stateless default (store !== false): strips non-OpenAI reasoning AND stored itemId references
  const stateless = toAiSdkMessages(history, {
    providerKind: "openai",
    apiFormat: "openai-responses",
  });
  assert.deepEqual(stateless[1], {
    role: "assistant",
    content: [{ type: "text", text: "final answer" }],
  });

  // store: false: strips non-OpenAI reasoning and unencrypted itemId, preserves encrypted reasoning
  const storeFalse = toAiSdkMessages(history, {
    providerKind: "openai",
    apiFormat: "openai-responses",
    providerOptions: { openai: { store: false } },
  });
  assert.deepEqual(storeFalse[1], {
    role: "assistant",
    content: [
      {
        type: "reasoning",
        text: "",
        providerOptions: {
          openai: { itemId: "rs_encrypted", reasoningEncryptedContent: "enc_blob_1" },
        },
      },
      { type: "text", text: "final answer" },
    ],
  });

  // Non-Responses protocols still preserve provider-neutral reasoning blocks untouched
  const chatMessages = toAiSdkMessages(history, {
    providerKind: "openai-compatible",
    apiFormat: "openai-chat-completions",
  });
  const chatAssistantContent = chatMessages[1]?.content;
  assert.ok(Array.isArray(chatAssistantContent));
  assert.equal(chatAssistantContent.filter((p) => p.type === "reasoning").length, 3);
});

test("real @ai-sdk/openai responses emits zero warnings for projected cross-model reasoning history", async () => {
  const history: ModelInputMessage[] = [
    { role: "user", content: "step 1" },
    {
      role: "assistant",
      content: [
        { type: "reasoning", text: "previous provider plain thinking" },
        { type: "text", text: "done step 1" },
      ],
    },
    { role: "user", content: "step 2" },
  ];

  const projected = toAiSdkMessages(history, {
    providerKind: "openai",
    apiFormat: "openai-responses",
    providerOptions: { openai: { store: false } },
  });

  const capturedWarnings: unknown[] = [];
  const prevWarningLogger = (globalThis as Record<string, unknown>).AI_SDK_LOG_WARNINGS;
  (globalThis as Record<string, unknown>).AI_SDK_LOG_WARNINGS = (options: {
    warnings?: unknown[];
  }) => {
    if (Array.isArray(options.warnings)) capturedWarnings.push(...options.warnings);
  };

  try {
    const openai = createOpenAI({
      apiKey: "test-key",
      baseURL: "https://provider.invalid/v1",
      fetch: async () =>
        new Response(
          JSON.stringify({
            id: "resp_1",
            object: "response",
            created_at: 1700000000,
            status: "completed",
            model: "gpt-5.2",
            output: [
              {
                id: "msg_1",
                type: "message",
                status: "completed",
                role: "assistant",
                content: [{ type: "output_text", text: "ok", annotations: [] }],
              },
            ],
            usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
    });

    const result = await generateText({
      model: openai.responses("gpt-5.2"),
      messages: projected,
      providerOptions: { openai: { store: false } },
    });

    assert.equal(result.text, "ok");
    assert.deepEqual(result.warnings, []);
    assert.deepEqual(capturedWarnings, []);
  } finally {
    (globalThis as Record<string, unknown>).AI_SDK_LOG_WARNINGS = prevWarningLogger;
  }
});
