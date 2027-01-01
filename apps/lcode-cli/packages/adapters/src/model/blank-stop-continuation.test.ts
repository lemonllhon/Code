import assert from "node:assert/strict";
import test from "node:test";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { ModelErrorCode } from "@lcode/contracts";
import { finish, fixture, serverToolUse } from "./empty-stop.test-support.js";

const blank = { ...finish, text: "" };
const whitespace = { type: "text-delta", id: "x", text: " \n" };

for (const transport of ["stream", "generate", "collected"] as const) {
  test(`Responses ${transport}: a billed empty stop hands off once without repeating the request`, async () => {
    const requests: string[] = [];
    const model = createOpenAI({
      apiKey: "test-only",
      baseURL: "https://fixture.invalid",
      fetch: async (_url, init) => {
        requests.push(String(init?.body));
        const response = {
          id: "resp_fixture",
          created_at: 1,
          model: "fixture",
          status: "completed",
          output: [],
          usage: { input_tokens: 11, output_tokens: 4, total_tokens: 15 },
        };
        if (transport === "generate") return Response.json(response);
        const events = [
          { type: "response.created", response: { ...response, status: "in_progress" } },
          { type: "response.completed", response },
        ];
        return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
          headers: { "content-type": "text/event-stream" },
        });
      },
    }).responses("fixture");
    const f = fixture({ model, collectSse: transport === "collected", blankStop: true });
    const results = transport === "stream" ? await f.stream() : [await f.generate()];
    assert.equal(requests.length, 1);
    assert.doesNotMatch(requests[0]!, /allowBlankStopContinuation|blankStop/);
    assert.equal(results.length, 1);
    assert.equal(results[0]?.finishReason, "stop");
    assert.equal(results[0]?.usage.outputTokens, 4);
    assert.equal(results[0]?.blankStop, true);
    assert.equal(results[0]?.reasoningOnlyStop, undefined);
  });
}

test("whitespace stops with zero usage need explicit opt-in, independent of reasoning", async () => {
  for (const options of [
    { blankStop: true, optedOut: true },
    {},
    { blankStop: true, compact: true },
  ]) {
    for (const finishReason of ["stop", "completed", "end_turn"]) {
      const end = { ...finish, finishReason, rawFinishReason: "end_turn", totalUsage: {} };
      const f = fixture({ ...options, stream: [[whitespace, end]] });
      const g = fixture({ ...options, generated: [{ ...end, text: whitespace.text }] });
      for (const result of [(await f.stream())[0], await g.generate()]) {
        assert.equal(result?.blankStop, options.blankStop && !options.compact ? true : undefined);
        assert.equal(result?.finishReason, finishReason);
        if (result?.blankStop) assert.equal(result.providerMetadata?.rawFinishReason, "end_turn");
      }
      assert.equal(f.calls(), 1);
      assert.equal(g.calls(), 1);
    }
  }
});

test("nonstandard stops, text, tools, artifacts and server usage block a blank handoff", async () => {
  for (const rawFinishReason of ["content_filter", "refusal", "max_tokens", "unknown", {}]) {
    const end = { ...blank, rawFinishReason };
    const f = fixture({ blankStop: true, stream: [[end]] });
    assert.equal((await f.stream())[0]?.blankStop, undefined);
    const g = fixture({ blankStop: true, generated: [end] });
    assert.equal((await g.generate()).blankStop, undefined);
  }
  for (const part of [
    { type: "text-delta", text: "ok" },
    { type: "tool-input-start", toolName: "Read", id: "t" },
    {
      type: "tool-result",
      toolName: "Search",
      toolCallId: "t",
      providerExecuted: true,
      output: {},
    },
    { type: "finish-step", usage: serverToolUse },
    { type: "file" },
    { type: "source", sourceType: "url", id: "s", url: "https://fixture.invalid" },
  ]) {
    const f = fixture({ blankStop: true, stream: [[part, finish]] });
    assert.equal((await f.stream())[0]?.blankStop, undefined);
    assert.equal(f.calls(), 1);
  }
  for (const evidence of [
    { text: "ok" },
    { toolResults: [{ toolName: "Search", toolCallId: "t", providerExecuted: true, output: {} }] },
    { content: [{ type: "tool-error" }] },
    { files: [{}] },
    { sources: [{}] },
    { steps: [{ usage: serverToolUse }] },
  ]) {
    const f = fixture({ blankStop: true, generated: [{ ...blank, ...evidence }] });
    assert.equal((await f.generate()).blankStop, undefined);
    assert.equal(f.calls(), 1);
  }
});

test("a late error or duplicate finish cannot leak a blank stop before EOF", async () => {
  for (const late of [finish, { type: "error", error: new Error("fixture") }]) {
    const f = fixture({ blankStop: true, stream: [[finish, late]] });
    await assert.rejects(f.stream());
    assert.equal(f.calls(), 1);
    assert.ok(!f.events.some((event) => event.type === "finish"));
  }
});

test("an aggregate stop cannot override an earlier refusal or filter", async () => {
  for (const step of [
    { rawFinishReason: "refusal" },
    { finishReason: "content-filter" },
    { providerMetadata: { rawFinishReason: "blocked" } },
  ]) {
    const f = fixture({ blankStop: true, stream: [[{ type: "finish-step", ...step }, finish]] });
    const g = fixture({ blankStop: true, generated: [{ ...blank, steps: [step] }] });
    assert.equal((await f.stream())[0]?.blankStop, undefined);
    assert.equal((await g.generate()).blankStop, undefined);
    assert.equal(f.calls(), 1);
    assert.equal(g.calls(), 1);
  }
});

test("an explicit raw normal stop from the SDK step survives the aggregated finish", async () => {
  const f = fixture({
    blankStop: true,
    stream: [
      [
        { type: "finish-step", rawFinishReason: "end_turn" },
        { ...finish, rawFinishReason: undefined },
      ],
    ],
  });
  const [result] = await f.stream();
  assert.equal(result?.blankStop, true);
  assert.equal(result?.providerMetadata?.rawFinishReason, "end_turn");
});

for (const transport of ["stream", "generate", "collected"] as const) {
  for (const protocol of ["chat", "reasoning", "responses"] as const) {
    if (protocol === "responses" && transport === "generate") continue;
    test(`${protocol} ${transport}: structured refusal takes priority over an SDK stop`, async () => {
      let calls = 0;
      const refusal = "refusal-fixture";
      const message = {
        role: "assistant",
        refusal,
        content: null,
        ...(protocol === "reasoning" ? { reasoning_content: "checking" } : {}),
      };
      const options = {
        apiKey: "test-only",
        baseURL: "https://fixture.invalid",
        fetch: async () => {
          calls++;
          const data = { id: "fixture", created: 1, model: "fixture" };
          if (transport === "generate")
            return Response.json({
              ...data,
              choices: [{ index: 0, message, finish_reason: "stop" }],
            });
          const response = {
            id: "resp_fixture",
            created_at: 1,
            model: "fixture",
            status: "completed",
            output: [],
            usage: { input_tokens: 11, output_tokens: 4, total_tokens: 15 },
          };
          const frames =
            protocol === "responses"
              ? [
                  { type: "response.created", response: { ...response, status: "in_progress" } },
                  {
                    type: "response.refusal.delta",
                    item_id: "msg_a",
                    output_index: 0,
                    content_index: 0,
                    delta: refusal,
                  },
                  { type: "response.completed", response },
                ]
              : [
                  { ...data, choices: [{ index: 0, delta: message, finish_reason: null }] },
                  { ...data, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
                ];
          return new Response(
            frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join(""),
            {
              headers: { "content-type": "text/event-stream" },
            },
          );
        },
      };
      const model =
        protocol === "reasoning"
          ? createOpenAICompatible({ ...options, name: "fixture" }).chatModel("fixture")
          : createOpenAI(options)[protocol]("fixture");
      const f = fixture({ model, collectSse: transport === "collected", blankStop: true });
      const result = transport === "stream" ? (await f.stream())[0] : await f.generate();
      assert.equal(calls, 1);
      assert.equal(result?.blankStop, undefined);
      assert.equal(result?.reasoningOnlyStop, undefined);
      assert.equal(result?.finishReason, "content-filter");
      assert.ok(!JSON.stringify(f.events).includes(refusal));
    });
  }
}

test("business failures and cancellation supersede a blank stop", async () => {
  const failed = { ...blank, rawFinishReason: "provider_success_false" };
  for (const mode of ["generate", "stream"] as const) {
    const f = fixture({ blankStop: true, stream: [[failed]], generated: [failed] });
    await assert.rejects(f[mode]());
    assert.ok(!f.events.some((event) => event.type === "finish"));
    const g = fixture({ blankStop: true, stream: [[finish]], generated: [blank] });
    g.controller.abort();
    await assert.rejects(g[mode]());
    assert.equal(g.calls(), 0);
  }
});

test("a structured refusal cannot overwrite visible text or an explicit output limit", async () => {
  for (const [content, finishReason] of [
    ["already delivered", "stop"],
    [null, "length"],
  ] as const) {
    const message = { role: "assistant", content, refusal: "fixture" };
    const model = createOpenAI({
      apiKey: "test-only",
      baseURL: "https://fixture.invalid",
      fetch: async (_url, init) => {
        const record = {
          id: "chat",
          created: 1,
          model: "fixture",
          usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
        };
        const choice = { index: 0, finish_reason: finishReason };
        if (!JSON.parse(String(init?.body)).stream)
          return Response.json({ ...record, choices: [{ ...choice, message }] });
        const frame = { ...record, choices: [{ ...choice, delta: message }] };
        return new Response(`data: ${JSON.stringify(frame)}\n\n`, {
          headers: { "content-type": "text/event-stream" },
        });
      },
    }).chat("fixture");
    const f = fixture({ model, blankStop: true, emptyStopContinuation: true });
    for (const result of [await f.generate(), (await f.stream())[0]]) {
      assert.equal(result?.finishReason, finishReason);
      assert.equal(result?.blankStop, undefined);
    }
  }
});

test("reasoning remains distinct when both continuations are enabled", async () => {
  for (const mode of ["generate", "stream"] as const) {
    const f = fixture({ blankStop: true });
    const result = mode === "generate" ? await f.generate() : (await f.stream())[0];
    assert.equal(result?.reasoningOnlyStop, true);
    assert.equal(result?.blankStop, undefined);
    assert.equal(f.calls(), 1);
  }
});

test("a physical empty retry cannot earn another continuation", async () => {
  const first = { type: "finish", finishReason: "other", totalUsage: {} };
  for (const mode of ["generate", "stream"] as const) {
    const f = fixture({
      blankStop: true,
      stream: [[first], [finish]],
      generated: [{ ...first, text: "" }, blank],
    });
    await assert.rejects(f[mode](), (error: Error & { code: string }) => {
      assert.equal(error.code, ModelErrorCode.InvalidModelResponse);
      assert.doesNotMatch(error.message, /no usage|after reasoning/i);
      return true;
    });
    assert.equal(f.calls(), 2);
    assert.ok(!f.events.some((event) => event.type === "finish"));
  }
});

test("after a stop continuation, zero-usage incomplete ends reach Core without a physical retry", async () => {
  for (const finishReason of ["other", "unknown", "error"]) {
    const end = { type: "finish", finishReason, rawFinishReason: finishReason, totalUsage: {} };
    for (const mode of ["generate", "stream"] as const) {
      const f = fixture({
        blankStop: true,
        emptyStopContinuation: true,
        stream: [[end]],
        generated: [{ ...end, text: "" }],
      });
      const result = mode === "generate" ? await f.generate() : (await f.stream())[0];
      assert.equal(f.calls(), 1);
      assert.equal(result?.finishReason, finishReason);
      assert.equal(result?.blankStop, undefined);
    }
  }
});

test("a collected SSE incomplete end uses the stop continuation budget", async () => {
  let calls = 0;
  const model = createOpenAI({
    apiKey: "test-only",
    baseURL: "https://fixture.invalid",
    fetch: async () => {
      calls++;
      const end = {
        id: "chat",
        model: "fixture",
        created: 1,
        choices: [{ index: 0, delta: {}, finish_reason: "other" }],
      };
      return new Response(`data: ${JSON.stringify(end)}\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    },
  }).chat("fixture");
  const f = fixture({ model, collectSse: true, blankStop: true, emptyStopContinuation: true });
  const result = await f.generate();
  assert.equal(calls, 1);
  assert.equal(result.finishReason, "other");
  assert.equal(result.blankStop, undefined);
});
