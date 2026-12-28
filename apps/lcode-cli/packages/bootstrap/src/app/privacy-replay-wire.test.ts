import assert from "node:assert/strict";
import test from "node:test";
import { matrixFixture, syntheticSecret } from "./testing/global-policy-wire-fixture.js";
import { wireReply } from "./testing/global-policy-wire-response.js";

for (const streaming of ["on", "off"] as const)
  test(`real App/Runner ${streaming}: a missing historical value does not block the next turn`, async (t) => {
    const f = await matrixFixture(t, streaming);
    const token = "{{LCODE_SECRET_0123456789abcdef0123456789abcdef}}";
    const policy = { privacy: { secrets: true } };
    f.setPreferences({ privacyProtectionEnabled: false, policy });
    await f.app.setModel(
      {
        providerId: "custom:openai-chat-completions",
        modelId: "fixture",
        options: { reasoningLevel: "off", speed: "default" },
      },
      { transient: true },
    );
    f.setReply((api, _, stream) => wireReply(api, `Historical value: ${token}`, stream));
    await f.app.submitPrompt("Initial request");
    f.setPreferences({ privacyProtectionEnabled: true, policy });
    f.setAuthProtocol("openai-chat-completions");
    await f.app.setModel(
      { providerId: "oauth:zai", modelId: "fixture", options: { reasoningLevel: "off" } },
      { transient: true },
    );
    f.setReply((api, _, stream) => wireReply(api, "Done", stream));
    await f.app.submitPrompt(`Continue safely. api_key=${syntheticSecret}`);
    assert.equal(f.requests.length, 2);
    const body = f.requests[1]!.body;
    assert.ok(body.includes("Historical value: [LCODE_KNOWN_VALUE_UNAVAILABLE]"));
    assert.ok(!body.includes(token) && !body.includes(syntheticSecret));
    assert.ok(!body.includes("privacyHistory"));
  });

for (const streaming of ["on", "off"] as const)
  for (const protocol of ["anthropic-messages", "openai-chat-completions"] as const)
    test(
      `real App/Runner ${protocol} ${streaming}: reasoning survives tool-free continuation and provider change`,
      { timeout: 30000 },
      async (t) => {
        const f = await matrixFixture(t, streaming);
        f.setReply((api, token, stream) => {
          if (api === "anthropic-messages") {
            const content = [
              { type: "thinking", thinking: `api_key=${token}`, signature: "fixture-signature" },
              { type: "text", text: "safe answer" },
            ];
            const message = {
              id: "fixture",
              type: "message",
              role: "assistant",
              model: "fixture",
              content,
              stop_reason: "end_turn",
              stop_sequence: null,
              usage: { input_tokens: 12, output_tokens: 2 },
            };
            const frames = [
              { type: "message_start", message: { ...message, content: [], stop_reason: null } },
              {
                type: "content_block_start",
                index: 0,
                content_block: { type: "thinking", thinking: "" },
              },
              {
                type: "content_block_delta",
                index: 0,
                delta: { type: "thinking_delta", thinking: `api_key=${token}` },
              },
              {
                type: "content_block_delta",
                index: 0,
                delta: { type: "signature_delta", signature: "fixture-signature" },
              },
              { type: "content_block_stop", index: 0 },
              { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
              {
                type: "content_block_delta",
                index: 1,
                delta: { type: "text_delta", text: "safe answer" },
              },
              { type: "content_block_stop", index: 1 },
              {
                type: "message_delta",
                delta: { stop_reason: "end_turn", stop_sequence: null },
                usage: { output_tokens: 2 },
              },
              { type: "message_stop" },
            ];
            return {
              type: stream ? "text/event-stream" : "application/json",
              body: stream
                ? frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("")
                : JSON.stringify(message),
            };
          }
          const message = {
            role: "assistant",
            reasoning_content: `api_key=${token}`,
            content: "safe answer",
          };
          const response = {
            id: "fixture",
            object: "chat.completion",
            created: 1,
            model: "fixture",
            choices: [{ index: 0, message, finish_reason: "stop" }],
            usage: { prompt_tokens: 12, completion_tokens: 2, total_tokens: 14 },
          };
          const frames = [
            {
              id: "fixture",
              choices: [
                {
                  index: 0,
                  delta: { role: "assistant", reasoning_content: message.reasoning_content },
                  finish_reason: null,
                },
              ],
            },
            {
              id: "fixture",
              choices: [{ index: 0, delta: { content: "safe answer" }, finish_reason: null }],
            },
            { id: "fixture", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
          ];
          return {
            type: stream ? "text/event-stream" : "application/json",
            body: stream
              ? frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("") +
                "data: [DONE]\n\n"
              : JSON.stringify(response),
          };
        });
        await f.app.setModel(
          {
            providerId: `custom:${protocol}`,
            modelId: "fixture",
            // OpenAI 兼容的自定义模型要求显式速度，Anthropic 夹具没有该选项。
            options: {
              reasoningLevel: "off",
              ...(protocol === "anthropic-messages" ? {} : { speed: "default" }),
            },
          },
          { transient: true },
        );
        await f.app.submitPrompt(`api_key=${syntheticSecret}`);
        await f.app.submitPrompt("continue safely");
        assert.equal(f.requests.length, 2);
        if (protocol === "anthropic-messages") {
          const history = JSON.parse(f.requests[1]!.body).messages;
          const thinking = history
            .flatMap((m: { content: unknown }) => (Array.isArray(m.content) ? m.content : []))
            .find((b: { type: string }) => b.type === "thinking");
          assert.ok(thinking, "signed thinking is actually replayed by the SDK");
          assert.equal(thinking.signature, "fixture-signature");
          assert.ok(thinking.thinking.includes("{{LCODE_"));
        }
        f.setAuthProtocol(protocol);
        await f.app.setModel(
          { providerId: "oauth:zai", modelId: "fixture", options: { reasoningLevel: "off" } },
          { transient: true },
        );
        await f.app.submitPrompt("continue after provider change");
        assert.equal(f.requests.length, 3, "one existing Runner POST per turn");
        for (const call of f.requests) {
          assert.ok(!call.body.includes(syntheticSecret));
          assert.ok(
            call.authorization === "Bearer synthetic-auth-fixture" ||
              call.apiKey === "synthetic-auth-fixture",
          );
        }
        if (protocol === "anthropic-messages")
          assert.ok(!f.requests[2]!.body.includes("fixture-signature"));
      },
    );
