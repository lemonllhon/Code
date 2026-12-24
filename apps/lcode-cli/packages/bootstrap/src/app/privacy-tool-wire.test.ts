import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { matrixFixture, syntheticSecret } from "./testing/global-policy-wire-fixture.js";
import { wireReply, type Protocol } from "./testing/global-policy-wire-response.js";

function readCall(protocol: Protocol, path: string, stream: boolean) {
  const input = { file_path: path },
    args = JSON.stringify(input);
  let result: unknown, frames: unknown[];
  if (protocol === "openai-chat-completions") {
    const tool = {
      id: "fixture_read",
      type: "function",
      function: { name: "Read", arguments: args },
    };
    result = {
      id: "fixture",
      object: "chat.completion",
      created: 1,
      model: "fixture",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: null, tool_calls: [tool] },
          finish_reason: "tool_calls",
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    };
    frames = [
      {
        id: "fixture",
        choices: [
          { index: 0, delta: { tool_calls: [{ index: 0, ...tool }] }, finish_reason: null },
        ],
      },
      { id: "fixture", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
    ];
  } else if (protocol === "anthropic-messages") {
    const block = { type: "tool_use", id: "fixture_read", name: "Read", input };
    const message = {
      id: "fixture",
      type: "message",
      role: "assistant",
      model: "fixture",
      content: [block],
      stop_reason: "tool_use",
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 5 },
    };
    result = message;
    frames = [
      { type: "message_start", message: { ...message, content: [], stop_reason: null } },
      { type: "content_block_start", index: 0, content_block: { ...block, input: {} } },
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "input_json_delta", partial_json: args },
      },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 5 } },
      { type: "message_stop" },
    ];
  } else {
    const item = {
      type: "function_call",
      id: "fc_fixture",
      call_id: "fixture_read",
      name: "Read",
      arguments: args,
      status: "completed",
    };
    const response = {
      id: "resp_fixture",
      object: "response",
      created_at: 1,
      model: "fixture",
      status: "completed",
      output: [item],
      usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
    };
    result = response;
    frames = [
      { type: "response.created", response: { ...response, status: "in_progress", output: [] } },
      {
        type: "response.output_item.added",
        output_index: 0,
        item: { ...item, arguments: "", status: "in_progress" },
      },
      {
        type: "response.function_call_arguments.delta",
        item_id: item.id,
        output_index: 0,
        delta: args,
      },
      { type: "response.output_item.done", output_index: 0, item },
      { type: "response.completed", response },
    ];
  }
  return {
    type: stream ? "text/event-stream" : "application/json",
    body: stream
      ? frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("")
      : JSON.stringify(result),
  };
}

for (const streaming of ["on", "off"] as const)
  for (const protocol of [
    "openai-chat-completions",
    "openai-responses",
    "anthropic-messages",
  ] as const)
    test(
      `real Runner ${protocol}/${streaming} restores tool input and masks extracted business credentials on the next POST`,
      { timeout: 30000 },
      async (t) => {
        const f = await matrixFixture(t, streaming, ["Read"]);
        const path = join(f.dir, "fixture.json");
        const raw = "fixture-tool-result-password";
        await writeFile(path, JSON.stringify({ password: raw }));
        let turn = 0;
        f.setReply((api, token, stream) =>
          ++turn === 1 ? readCall(api, token, stream) : wireReply(api, token, stream),
        );
        f.setPreferences({
          privacyProtectionEnabled: true,
          policy: {
            privacy: { media: "guide", words: [path], wordsWhole: false },
            context: { enabled: false, background: false },
          },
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
        await f.app.submitPrompt(`Read this local file: ${path}\napi_key=${syntheticSecret}`);
        assert.equal(
          f.requests.length,
          2,
          "one model POST for tool request and one for its continuation",
        );
        const second = JSON.parse(f.requests[1]!.body);
        assert.ok(!f.requests[1]!.body.includes(raw));
        assert.ok(f.requests[1]!.body.includes("LCODE_"));
        assert.ok(
          JSON.stringify(second).includes("fixture_read"),
          "call/result pairing survives privacy projection",
        );
        assert.ok(
          JSON.stringify(second).includes("password"),
          "real Read succeeded and its file content reached the continuation",
        );
        for (const call of f.requests) {
          assert.ok(
            !call.body.includes(path.replace(/\\/gu, "\\\\")),
            "private file path stays masked on the wire",
          );
          assert.ok(!call.body.includes(syntheticSecret));
          assert.ok(
            call.authorization === "Bearer synthetic-auth-fixture" ||
              call.apiKey === "synthetic-auth-fixture",
          );
        }
      },
    );

for (const streaming of ["on", "off"] as const)
  for (const protocol of [
    "openai-chat-completions",
    "openai-responses",
    "anthropic-messages",
  ] as const)
    test(
      `real Runner ${protocol}/${streaming} pairs an unknown placeholder with a safe tool error`,
      { timeout: 30000 },
      async (t) => {
        const f = await matrixFixture(t, streaming, ["Read"]);
        const unknown = "{{LCODE_KEY_" + "a".repeat(32) + "}}";
        let turn = 0;
        f.setReply((api, token, stream) =>
          ++turn === 1
            ? readCall(api, "rejected-path/" + unknown, stream)
            : wireReply(api, token, stream),
        );
        await f.app.setModel(
          {
            providerId: `custom:${protocol}`,
            modelId: "fixture",
            options: {
              reasoningLevel: "off",
              ...(protocol === "anthropic-messages" ? {} : { speed: "default" }),
            },
          },
          { transient: true },
        );
        await f.app.submitPrompt(`Read the fixture. api_key=${syntheticSecret}`);
        assert.equal(f.requests.length, 2);
        const continuation = f.requests[1]!.body;
        assert.match(continuation, /fixture_read/u);
        assert.match(continuation, /Rebuild the arguments from the original source/u);
        assert.ok(!continuation.includes(unknown));
        assert.ok(!continuation.includes("rejected-path"));
        assert.ok(!continuation.includes(syntheticSecret));
      },
    );

for (const protocol of [
  "openai-chat-completions",
  "openai-responses",
  "anthropic-messages",
] as const)
  test(
    `real App ${protocol} media policy denies before HTTP and guides a single request`,
    { timeout: 30000 },
    async (t) => {
      const f = await matrixFixture(t);
      const selection = {
        providerId: `custom:${protocol}`,
        modelId: "fixture",
        options: { reasoningLevel: "off" },
      };
      const messages = [
        {
          role: "user" as const,
          content: [
            {
              type: "image" as const,
              mediaType: "image/png",
              dataUrl: "data:image/png;base64,FIXTURE_PRIVATE_MEDIA",
            },
          ],
        },
      ];
      f.setPreferences({ privacyProtectionEnabled: true, policy: { privacy: { media: "block" } } });
      await assert.rejects(
        f.app.generateWorkspaceText({
          selection,
          messages,
          maxOutputTokens: 64,
          querySource: "privacy-fixture",
          tools: [],
        }),
        /Privacy media blocked/u,
      );
      assert.equal(f.requests.length, 0);
      f.setPreferences({ privacyProtectionEnabled: true, policy: { privacy: { media: "guide" } } });
      await f.app.generateWorkspaceText({
        selection,
        messages,
        maxOutputTokens: 64,
        querySource: "privacy-fixture",
        tools: [],
      });
      assert.equal(f.requests.length, 1);
      assert.ok(!f.requests[0]!.body.includes("FIXTURE_PRIVATE_MEDIA"));
      assert.ok(f.requests[0]!.body.includes("local extraction"));
      assert.ok(messages[0]!.content[0]!.dataUrl.includes("FIXTURE_PRIVATE_MEDIA"));
      f.setPreferences({
        privacyProtectionEnabled: false,
        policy: { privacy: { media: "block" } },
      });
      await f.app.generateWorkspaceText({
        selection,
        prompt: "data:image/png;base64,FIXTURE_PRIVATE_MEDIA",
        maxOutputTokens: 64,
        querySource: "privacy-fixture",
        tools: [],
      });
      assert.equal(f.requests.length, 2);
      assert.ok(
        f.requests[1]!.body.includes("FIXTURE_PRIVATE_MEDIA"),
        "master switch governs media protection too",
      );
    },
  );
