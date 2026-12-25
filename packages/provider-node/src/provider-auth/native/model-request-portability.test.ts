import assert from "node:assert/strict";
import test from "node:test";
import { isPortableModelRequest } from "../../index.js";

const responses = (wire: ArrayBuffer) => isPortableModelRequest("openai-responses", wire);

const bytes = (body: unknown) => new TextEncoder().encode(JSON.stringify(body)).buffer;
const user = { type: "message", role: "user", content: [{ type: "input_text", text: "Check" }] };
const call = { type: "function_call", call_id: "call_a", name: "lookup", arguments: '{"q":"one"}' };
const result = { type: "function_call_output", call_id: call.call_id, output: '{"found":true}' };
const tool = {
  type: "function",
  name: call.name,
  parameters: { type: "object", properties: { q: { type: "string" } } },
  strict: false,
};
const body = { model: "fixture", input: [user, call, result], tools: [tool] };

test("Codex: portable SDK Responses messages and local tool history keep the original bytes", () => {
  for (const input of [
    "Check",
    [{ role: "user", content: "Check" }],
    [
      { type: "message", role: "developer", content: "Use lookup" },
      user,
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "Checking" }] },
      call,
      { ...call, call_id: "call_b" },
      { ...result, call_id: "call_b" },
      result,
    ],
  ]) {
    const wire = bytes({
      ...body,
      input,
      store: false,
      stream: true,
      tool_choice: "auto",
      parallel_tool_calls: true,
      max_output_tokens: 300,
      reasoning: { effort: "high", summary: "auto" },
      include: ["reasoning.encrypted_content"],
      text: { verbosity: "medium" },
    });
    const copy = wire.slice(0);
    assert.equal(responses(wire), true);
    assert.deepEqual(wire, copy);
  }
  assert.equal(responses(bytes(body)), true);
});

test("Codex: private state, hosted tools, resource references and unknown shapes stay bound", () => {
  for (const change of [
    { previous_response_id: "ref" },
    { conversation: "c" },
    { prompt: { id: "p" } },
    { store: true },
    { input: [...body.input, { type: "reasoning", encrypted_content: "private" }] },
    { input: [user, { type: "item_reference", id: "item" }] },
    { input: [user, { type: "web_search_call", id: "search" }] },
    { input: [user, { ...call, id: "remote" }, result] },
    { input: [user, call, { ...result, output: [{ type: "input_file", file_id: "file" }] }] },
    { input: [user, { ...user, content: [{ type: "input_image", file_id: "file" }] }] },
    { tools: [tool, { type: "file_search", vector_store_ids: ["s"] }] },
    { tools: [{ ...tool, resource_id: "m" }] },
    { reasoning: { encrypted_content: "private" } },
    { tool_choice: { type: "web_search" } },
    { unknown: true },
  ])
    assert.equal(responses(bytes({ ...body, ...change })), false);
});

test("Codex: malformed data or incomplete, duplicate or reordered call pairs stay bound", () => {
  for (const input of [
    null,
    "",
    [],
    [call, result],
    [user, result],
    [user, call],
    [user, result, call],
    [user, call, result, result],
    [user, call, result, call, result],
    [user, call, { ...result, call_id: "call_b" }],
    [user, { ...call, arguments: "{" }, result],
    [user, { ...call, call_id: " " }, { ...result, call_id: " " }],
  ])
    assert.equal(responses(bytes({ ...body, input })), false);
  assert.equal(responses(new TextEncoder().encode("{").buffer), false);
  const invalid = new Uint8Array(bytes({ model: "fixture", input: "a" }));
  invalid[invalid.length - 3] = 0xff;
  assert.equal(responses(invalid.buffer), false);
});

const chatCall = {
  role: "assistant",
  content: null,
  tool_calls: [
    {
      type: "function",
      id: call.call_id,
      function: { name: call.name, arguments: call.arguments },
    },
  ],
};
const chatResult = { role: "tool", tool_call_id: call.call_id, content: result.output };
const anthropicCall = { type: "tool_use", id: call.call_id, name: call.name, input: { q: "one" } };
const anthropicResult = { type: "tool_result", tool_use_id: call.call_id, content: result.output };
const text = { type: "text", text: "Check" };
const chat = {
  model: "fixture",
  max_tokens: 128,
  messages: [
    { role: "system", content: "Use lookup" },
    { role: "user", content: "Check" },
    chatCall,
    chatResult,
  ],
  tools: [{ type: "function", function: { name: tool.name, parameters: tool.parameters } }],
  tool_choice: "auto",
  stream: true,
  stream_options: { include_usage: true },
};
const anthropic = {
  model: "fixture",
  max_tokens: 128,
  system: [text],
  messages: [
    { role: "user", content: [text] },
    { role: "assistant", content: [anthropicCall] },
    { role: "user", content: [anthropicResult] },
  ],
  tools: [{ name: tool.name, input_schema: tool.parameters }],
  tool_choice: { type: "auto" },
  stream: true,
};

for (const [protocol, wire] of [
  ["openai-chat-completions", chat],
  ["anthropic-messages", anthropic],
] as const) {
  const accepts = (changes: object) =>
    isPortableModelRequest(protocol, bytes({ ...wire, ...changes }));
  test(`${protocol}: SDK local text and function exchanges are portable only when complete`, () => {
    assert.equal(accepts({}), true);
    const options =
      protocol === "openai-chat-completions"
        ? { service_tier: "priority", reasoning_effort: "high", store: false }
        : { speed: "fast", thinking: { type: "adaptive" }, output_config: { effort: "high" } };
    assert.equal(accepts(options), true);
    assert.equal(accepts({ messages: [{ role: "user", content: "Check" }] }), true);
    assert.equal(accepts({ messages: wire.messages.slice(0, -1) }), false);
    assert.equal(accepts({ messages: [...wire.messages, wire.messages.at(-1)] }), false);
    assert.equal(accepts({ messages: [...wire.messages, ...wire.messages.slice(-2)] }), false);
    assert.equal(
      accepts({ messages: [...wire.messages.slice(0, -2), wire.messages.at(-1)] }),
      false,
    );
    assert.equal(accepts({ tools: [{ type: "web_search" }] }), false);
    assert.equal(accepts({ session_id: "remote" }), false);
    assert.equal(
      accepts({
        messages: [
          {
            role: "user",
            content: [
              { type: "image", source: { type: "url", url: "https://fixture.invalid/file" } },
            ],
          },
        ],
      }),
      false,
    );
    assert.equal(
      accepts({
        messages: [
          ...wire.messages,
          {
            role: "assistant",
            content: [{ type: "thinking", signature: "private", thinking: "" }],
          },
        ],
      }),
      false,
    );
  });
}

test("Chat and Messages cannot migrate private artifacts or use each other's wire", () => {
  assert.equal(isPortableModelRequest("openai-chat-completions", bytes(anthropic)), false);
  assert.equal(isPortableModelRequest("anthropic-messages", bytes(chat)), false);
  assert.equal(
    isPortableModelRequest(
      "openai-chat-completions",
      bytes({
        ...chat,
        messages: [
          ...chat.messages,
          { role: "assistant", content: "text", reasoning_content: "private" },
        ],
      }),
    ),
    false,
  );
  for (const changes of [{ signature: "private" }, { caller: { type: "server_tool" } }]) {
    const messages = [
      anthropic.messages[0],
      { role: "assistant", content: [{ ...anthropicCall, ...changes }] },
      anthropic.messages[2],
    ];
    assert.equal(
      isPortableModelRequest("anthropic-messages", bytes({ ...anthropic, messages })),
      false,
    );
  }
});
