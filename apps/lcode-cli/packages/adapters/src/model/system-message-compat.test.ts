import assert from "node:assert/strict";
import test from "node:test";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { generateText } from "ai";
import { toAiSdkMessages } from "./transform.js";

test("OpenAI-compatible requests serialize project guidance within the leading system message", async () => {
  const messages = toAiSdkMessages(
    [
      { role: "system", content: "Built-in agent instructions." },
      { role: "system", content: "\n\n# Project model guidance\n\nSummarize the findings." },
      { role: "user", content: "Review the changes." },
    ],
    { providerKind: "openai-compatible" },
  );
  let wireMessages: unknown;
  const model = createOpenAICompatible({
    name: "wire-test",
    baseURL: "https://example.invalid",
    apiKey: "test",
    fetch: async (_input, init) => {
      wireMessages = JSON.parse(String(init?.body)).messages;
      throw new Error("request body captured");
    },
  })("wire-model");
  await assert.rejects(
    generateText({ model, messages, allowSystemInMessages: true, maxRetries: 0 }),
    /request body captured/u,
  );
  assert.deepEqual(wireMessages, [
    {
      role: "system",
      content:
        "Built-in agent instructions.\n\n# Project model guidance\n\nSummarize the findings.",
    },
    { role: "user", content: "Review the changes." },
  ]);
});
