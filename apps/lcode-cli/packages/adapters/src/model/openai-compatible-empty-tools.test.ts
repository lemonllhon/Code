import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";

const require = createRequire(import.meta.url);
const commonJS = require("@ai-sdk/openai-compatible") as typeof import("@ai-sdk/openai-compatible");
type Delta = Record<string, unknown>;

async function consume(
  create: typeof createOpenAICompatible,
  deltas: Delta[],
  finishReason = "stop",
  failure?: Error,
) {
  const frames = deltas.map((delta) => ({
    id: "fixture",
    model: "fixture",
    created: 0,
    choices: [{ index: 0, delta, finish_reason: null }],
  }));
  const body =
    [
      ...frames,
      { choices: [{ index: 0, delta: {}, finish_reason: finishReason }] },
      { choices: [], usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 } },
    ]
      .map((frame) => `data: ${JSON.stringify(frame)}\n\n`)
      .join("") + "data: [DONE]\n\n";
  const provider = create({
    name: "fixture",
    baseURL: "https://fixture.invalid/v1",
    fetch: async () =>
      new Response(
        failure
          ? new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(
                  new TextEncoder().encode(
                    frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join(""),
                  ),
                );
              },
              pull(controller) {
                controller.error(failure);
              },
            })
          : body,
        { headers: { "content-type": "text/event-stream" } },
      ),
  });
  const result = await provider.chatModel("fixture").doStream({
    prompt: [{ role: "user", content: [{ type: "text", text: "fixture" }] }],
    maxOutputTokens: 16,
  });
  const events = [];
  for await (const event of result.stream) events.push(event);
  return events;
}

for (const [name, create] of [
  ["esm", createOpenAICompatible],
  ["cjs", commonJS.createOpenAICompatible],
] as const) {
  for (const field of [undefined, null, []]) {
    test(`${name}: empty tool arrays preserve a continuous reasoning block (${JSON.stringify(field)})`, async () => {
      const events = await consume(
        create,
        ["first ", "第二段\n", "🦊"].map((text) => ({
          reasoning_content: text,
          ...(field === undefined ? {} : { tool_calls: field }),
        })),
      );
      assert.equal(events.filter((e) => e.type === "reasoning-start").length, 1);
      assert.equal(events.filter((e) => e.type === "reasoning-end").length, 1);
      assert.equal(
        events
          .filter((e) => e.type === "reasoning-delta")
          .map((e) => e.delta)
          .join(""),
        "first 第二段\n🦊",
      );
      const finish = events.find((e) => e.type === "finish");
      assert.equal(finish?.usage.inputTokens.total, 12);
      assert.equal(finish?.usage.outputTokens.total, 3);
    });
  }

  test(`${name}: real tools and text remain reasoning boundaries`, async () => {
    const events = await consume(
      create,
      [
        { reasoning_content: "before", tool_calls: [] },
        { content: "visible", tool_calls: [] },
        { reasoning_content: "after", tool_calls: [] },
        {
          tool_calls: [
            {
              index: 0,
              id: "call-1",
              type: "function",
              function: { name: "Read", arguments: '{"file_path":"fixture"}' },
            },
          ],
        },
      ],
      "tool_calls",
    );
    assert.equal(events.filter((e) => e.type === "reasoning-start").length, 2);
    assert.equal(events.filter((e) => e.type === "reasoning-end").length, 2);
    assert.equal(events.filter((e) => e.type === "tool-call").length, 1);
    assert.equal(
      events
        .filter((e) => e.type === "text-delta")
        .map((e) => e.delta)
        .join(""),
      "visible",
    );
  });

  test(`${name}: malformed tools remain a schema error`, async () => {
    const events = await consume(create, [{ reasoning_content: "partial", tool_calls: "invalid" }]);
    assert.ok(events.some((e) => e.type === "error"));
  });

  test(`${name}: transport failure and abort are never converted to partial success`, async () => {
    for (const error of [Error("stream disconnected"), new DOMException("aborted", "AbortError")]) {
      await assert.rejects(
        consume(create, [{ reasoning_content: "partial", tool_calls: [] }], "stop", error),
        (actual) => actual === error,
      );
    }
  });

  test(`${name}: multi-tool stream emits completed earlier tool calls before later slots finish`, async () => {
    const events = await consume(
      create,
      [
        {
          tool_calls: [
            {
              index: 0,
              id: "call-1",
              type: "function",
              function: { name: "Read", arguments: '{"file_' },
              extra_content: { google: { thought_signature: "sig-1" } },
            },
          ],
        },
        { tool_calls: [{ index: 0, function: { arguments: 'path":"a.ts"}' } }] },
        {
          tool_calls: [
            {
              index: 1,
              id: "call-2",
              type: "function",
              function: { name: "Read", arguments: '{"file_path":"b.ts"}' },
            },
          ],
        },
        { tool_calls: [{ index: 0, function: { arguments: "" } }] },
        {
          tool_calls: [
            {
              index: 2,
              id: "call-3",
              type: "function",
              function: { name: "Grep", arguments: '{"pattern":"foo"}' },
            },
          ],
        },
      ],
      "tool_calls",
    );

    const call1Done = events.findIndex((e) => e.type === "tool-call" && e.toolCallId === "call-1");
    const call2Start = events.findIndex((e) => e.type === "tool-input-start" && e.id === "call-2");
    const call2Done = events.findIndex((e) => e.type === "tool-call" && e.toolCallId === "call-2");
    const call3Start = events.findIndex((e) => e.type === "tool-input-start" && e.id === "call-3");
    const call3Done = events.findIndex((e) => e.type === "tool-call" && e.toolCallId === "call-3");

    assert.ok(call1Done >= 0 && call1Done < call2Start, "call-1 emits before call-2 starts");
    assert.ok(call2Done >= 0 && call2Done < call3Start, "call-2 emits before call-3 starts");
    assert.ok(call3Done > call3Start, "last tool call still flushes at end of stream");
    const toolCalls = events.filter((e) => e.type === "tool-call");
    assert.equal(toolCalls.length, 3);
    assert.deepEqual(
      toolCalls.map((e) => [e.toolCallId, e.toolName, e.input]),
      [
        ["call-1", "Read", '{"file_path":"a.ts"}'],
        ["call-2", "Read", '{"file_path":"b.ts"}'],
        ["call-3", "Grep", '{"pattern":"foo"}'],
      ],
    );
    assert.equal(toolCalls[0]?.providerMetadata?.fixture?.thoughtSignature, "sig-1");
  });

  test(`${name}: incomplete interleaved prior tool call stays open until flush`, async () => {
    const events = await consume(
      create,
      [
        {
          tool_calls: [
            {
              index: 0,
              id: "call-1",
              type: "function",
              function: { name: "Read", arguments: '{"file_' },
            },
          ],
        },
        {
          tool_calls: [
            {
              index: 1,
              id: "call-2",
              type: "function",
              function: { name: "Read", arguments: '{"file_path":"b.ts"}' },
            },
          ],
        },
        { tool_calls: [{ index: 0, function: { arguments: 'path":"a.ts"}' } }] },
      ],
      "tool_calls",
    );
    const toolCalls = events.filter((e) => e.type === "tool-call");
    assert.equal(toolCalls.length, 2);
    assert.deepEqual(
      toolCalls.map((e) => [e.toolCallId, e.input]),
      [
        ["call-1", '{"file_path":"a.ts"}'],
        ["call-2", '{"file_path":"b.ts"}'],
      ],
    );
  });

  test(`${name}: late non-empty arguments on an already emitted tool slot raise an error`, async () => {
    await assert.rejects(
      consume(
        create,
        [
          {
            tool_calls: [
              {
                index: 0,
                id: "call-1",
                type: "function",
                function: { name: "Read", arguments: '{"file_path":"a.ts"}' },
              },
            ],
          },
          {
            tool_calls: [
              {
                index: 1,
                id: "call-2",
                type: "function",
                function: { name: "Read", arguments: '{"file_path":"b.ts"}' },
              },
            ],
          },
          { tool_calls: [{ index: 0, function: { arguments: ',"late":true}' } }] },
        ],
        "tool_calls",
      ),
      /already completed tool call/i,
    );
  });
}

test("early tool-call emission arrives before HTTP SSE stream closes", async () => {
  const encoder = new TextEncoder();
  let streamController!: ReadableStreamDefaultController<Uint8Array>;
  const provider = createOpenAICompatible({
    name: "fixture",
    baseURL: "https://fixture.invalid/v1",
    fetch: async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            streamController = controller;
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      ),
  });
  const result = await provider.chatModel("fixture").doStream({
    prompt: [{ role: "user", content: [{ type: "text", text: "fixture" }] }],
  });
  const reader = result.stream.getReader();
  const pushDelta = (delta: Delta) =>
    streamController.enqueue(
      encoder.encode(
        `data: ${JSON.stringify({ id: "fixture", model: "fixture", created: 0, choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`,
      ),
    );
  pushDelta({
    tool_calls: [
      {
        index: 0,
        id: "call-1",
        type: "function",
        function: { name: "Read", arguments: '{"file_path":"a.ts"}' },
      },
    ],
  });
  pushDelta({
    tool_calls: [
      {
        index: 1,
        id: "call-2",
        type: "function",
        function: { name: "Read", arguments: '{"file_' },
      },
    ],
  });

  const seenBeforeClose: Array<{ type: string; toolCallId?: string }> = [];
  while (true) {
    const next = await reader.read();
    assert.equal(next.done, false);
    seenBeforeClose.push(next.value as { type: string; toolCallId?: string });
    if (next.value.type === "tool-call" && next.value.toolCallId === "call-1") {
      break;
    }
  }
  assert.ok(seenBeforeClose.some((e) => e.type === "tool-call" && e.toolCallId === "call-1"));

  pushDelta({ tool_calls: [{ index: 1, function: { arguments: 'path":"b.ts"}' } }] });
  streamController.enqueue(
    encoder.encode(
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`,
    ),
  );
  streamController.close();

  const remaining: Array<{ type: string; toolCallId?: string }> = [];
  while (true) {
    const next = await reader.read();
    if (next.done) break;
    remaining.push(next.value as { type: string; toolCallId?: string });
  }
  assert.equal(
    remaining
      .filter((e) => e.type === "tool-call")
      .map((e) => e.toolCallId)
      .join(","),
    "call-2",
  );
});

test("ten thousand empty-array deltas do not inflate blocks", async () => {
  const events = await consume(
    createOpenAICompatible,
    Array.from({ length: 10_000 }, () => ({
      reasoning_content: "x",
      tool_calls: [],
    })),
  );
  assert.equal(events.filter((e) => e.type === "reasoning-start").length, 1);
  assert.equal(events.filter((e) => e.type === "reasoning-end").length, 1);
  assert.equal(events.filter((e) => e.type === "reasoning-delta").length, 10_000);
});
