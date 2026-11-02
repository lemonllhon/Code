import assert from "node:assert/strict";
import test from "node:test";
import type { ModelEvent } from "@lcode/contracts";
import { collect, replayFixture, request, secret, tokenPattern } from "./privacy-replay.fixture.js";

test("unsigned streaming reasoning restores placeholders split at every character before finish", async (t) => {
  const f = await replayFixture(t);
  f.reply.stream = async function* (r) {
    const token = String(r.messages[0]!.content).match(tokenPattern)![0];
    yield { type: "reasoning_start", id: "r" };
    for (const text of token) yield { type: "reasoning_delta", id: "r", text };
    yield { type: "reasoning_end", id: "r", providerMetadata: { anthropic: { signature: "" } } };
    yield { type: "finish", finishReason: "stop", usage: { inputTokens: 1 } };
  };
  const events = await collect(f.wrap().streamText(request));
  assert.equal(
    events.flatMap((e) => (e.type === "reasoning_delta" ? [e.text] : [])).join(""),
    secret,
  );
  assert.equal(events.at(-1)!.type, "finish");
  assert.equal(f.calls.length, 1);
});

for (const metadata of [
  { anthropic: { signature: "fixture-signature" } },
  { openai: { reasoningEncryptedContent: "fixture-ciphertext" } },
  { google: { thoughtSignature: "fixture-signature" } },
])
  test(`late ${Object.keys(metadata)[0]} integrity metadata preserves every reasoning event and exact text`, async (t) => {
    const f = await replayFixture(t);
    let source: ModelEvent[] = [];
    f.reply.stream = async function* (r) {
      const text = String(r.messages[0]!.content);
      source = [
        { type: "reasoning_start", id: "r" },
        ...[...text].map((text) => ({ type: "reasoning_delta" as const, id: "r", text })),
        { type: "reasoning_end", id: "r", providerMetadata: metadata },
      ];
      yield* source;
      yield { type: "finish", finishReason: "stop", usage: { inputTokens: 1 } };
    };
    const events = await collect(f.wrap().streamText(request));
    assert.deepEqual(
      events.filter((e) => e.type.startsWith("reasoning_")),
      source,
    );
    const text = events.flatMap((e) => (e.type === "reasoning_delta" ? [e.text] : [])).join("");
    assert.ok(tokenPattern.test(text));
    assert.ok(!text.includes(secret));
  });

test("interleaved reasoning, text and tool events retain their order while each block restores independently", async (t) => {
  const f = await replayFixture(t);
  f.reply.stream = async function* (r) {
    const token = String(r.messages[0]!.content).match(tokenPattern)![0];
    yield { type: "reasoning_start", id: "one" };
    yield { type: "reasoning_delta", id: "one", text: token.slice(0, 9) };
    yield { type: "text_start", id: "text" };
    yield { type: "text_delta", id: "text", text: "answer" };
    yield { type: "reasoning_start", id: "two" };
    yield { type: "reasoning_delta", id: "two", text: token };
    yield {
      type: "reasoning_end",
      id: "two",
      providerMetadata: { anthropic: { signature: "fixture-signature" } },
    };
    yield { type: "reasoning_delta", id: "one", text: token.slice(9) };
    yield { type: "reasoning_end", id: "one" };
    yield { type: "tool_call", toolCall: { id: "call", name: "Bash", input: { command: token } } };
    yield { type: "text_end", id: "text" };
    yield { type: "finish", finishReason: "tool-calls", usage: { inputTokens: 1 } };
  };
  const events = await collect(f.wrap().streamText(request));
  assert.deepEqual(
    events.map((e) => e.type),
    [
      "reasoning_start",
      "text_start",
      "text_delta",
      "reasoning_start",
      "reasoning_delta",
      "reasoning_end",
      "reasoning_delta",
      "reasoning_end",
      "tool_call",
      "text_end",
      "finish",
    ],
  );
  assert.equal(
    events
      .filter((e) => e.type === "reasoning_delta" && e.id === "one")
      .map((e) => (e.type === "reasoning_delta" ? e.text : ""))
      .join(""),
    secret,
  );
  assert.ok(
    events.some((e) => e.type === "reasoning_delta" && e.id === "two" && tokenPattern.test(e.text)),
  );
  assert.deepEqual(events.find((e) => e.type === "tool_call")?.toolCall.input, { command: secret });
});

for (const finish of [true, false])
  test(`reasoning deltas without start/end use the actual terminal boundary (${finish ? "finish" : "EOF"})`, async (t) => {
    const f = await replayFixture(t);
    f.reply.stream = async function* (r) {
      yield {
        type: "reasoning_delta",
        text: String(r.messages[0]!.content).match(tokenPattern)![0],
      };
      if (finish) yield { type: "finish", finishReason: "stop", usage: { inputTokens: 1 } };
    };
    const events = await collect(f.wrap().streamText(request));
    const text = events.flatMap((e) => (e.type === "reasoning_delta" ? [e.text] : [])).join("");
    if (finish) {
      assert.equal(text, secret);
      assert.equal(events.at(-1)!.type, "finish");
    } else assert.ok(tokenPattern.test(text));
  });

test("error after buffered reasoning stops the original source and cannot publish a deferred tool call", async (t) => {
  const f = await replayFixture(t);
  let closed = false;
  f.reply.stream = async function* () {
    try {
      yield { type: "reasoning_start", id: "r" };
      yield {
        type: "tool_call",
        toolCall: { id: "call", name: "Bash", input: { command: "echo fixture" } },
      };
      yield { type: "error", error: new Error("fixture failure") };
      yield { type: "text_delta", text: "must not publish" };
    } finally {
      closed = true;
    }
  };
  const events = await collect(f.wrap().streamText(request));
  assert.deepEqual(
    events.map((e) => e.type),
    ["error"],
  );
  assert.equal(closed, true);
});

test("cancellation discards unresolved reasoning and closes the original iterator", async (t) => {
  const f = await replayFixture(t);
  const abort = new AbortController();
  let closed = false;
  f.reply.stream = async function* () {
    try {
      yield { type: "reasoning_start", id: "r" };
      yield { type: "reasoning_delta", id: "r", text: "pending" };
      abort.abort();
      yield { type: "reasoning_end", id: "r" };
    } finally {
      closed = true;
    }
  };
  await assert.rejects(
    collect(f.wrap().streamText({ ...request, abortSignal: abort.signal })),
    /abort/iu,
  );
  assert.equal(closed, true);
});

test("reasoning byte budget is bounded and retires its original iterator", async (t) => {
  const f = await replayFixture(t);
  let closed = false;
  f.reply.stream = async function* () {
    try {
      yield { type: "reasoning_start", id: "r" };
      yield { type: "reasoning_delta", id: "r", text: "x".repeat(8_000_001) };
    } finally {
      closed = true;
    }
  };
  await assert.rejects(
    collect(f.wrap().streamText(request)),
    /Privacy reasoning buffer budget exceeded/u,
  );
  assert.equal(closed, true);
});

for (const signed of [false, true])
  test(`more than 20000 small reasoning chunks retain their exact order (${signed ? "signed" : "unsigned"})`, async (t) => {
    const f = await replayFixture(t);
    const chunks = 22_000;
    f.reply.stream = async function* () {
      yield { type: "reasoning_start", id: "long" };
      for (let index = 0; index < chunks; index++)
        yield { type: "reasoning_delta", id: "long", text: "x" };
      yield {
        type: "reasoning_end",
        id: "long",
        ...(signed ? { providerMetadata: { anthropic: { signature: "fixture-signature" } } } : {}),
      };
      yield { type: "finish", finishReason: "stop", usage: { outputTokens: chunks } };
    };
    const events = await collect(f.wrap().streamText(request));
    assert.equal(events.length, chunks + 3);
    assert.equal(events[0]?.type, "reasoning_start");
    assert.equal(events.at(-1)?.type, "finish");
    assert.equal(
      events
        .filter((e) => e.type === "reasoning_delta")
        .map((e) => (e.type === "reasoning_delta" ? e.text : ""))
        .join(""),
      "x".repeat(chunks),
    );
    if (signed)
      assert.deepEqual(events.at(-2), {
        type: "reasoning_end",
        id: "long",
        providerMetadata: { anthropic: { signature: "fixture-signature" } },
      });
  });

test("a provider exception cannot flush unfinished reasoning as restored history", async (t) => {
  const f = await replayFixture(t);
  let closed = false;
  f.reply.stream = async function* () {
    try {
      yield { type: "reasoning_start", id: "r" };
      throw Error("fixture exception");
    } finally {
      closed = true;
    }
  };
  await assert.rejects(collect(f.wrap().streamText(request)), /fixture exception/u);
  assert.equal(closed, true);
});

test("abort during a buffered tail cannot publish reasoning_end or finish afterwards", async (t) => {
  const f = await replayFixture(t);
  const abort = new AbortController();
  let closed = false;
  f.reply.stream = async function* () {
    try {
      yield { type: "reasoning_start", id: "r" };
      yield { type: "reasoning_delta", id: "r", text: "{{LCODE_" };
      yield { type: "reasoning_end", id: "r" };
      yield { type: "finish", finishReason: "stop", usage: { inputTokens: 1 } };
    } finally {
      closed = true;
    }
  };
  const events: ModelEvent[] = [];
  await assert.rejects(
    (async () => {
      for await (const event of f.wrap().streamText({ ...request, abortSignal: abort.signal })) {
        events.push(event);
        if (event.type === "reasoning_delta") abort.abort();
      }
    })(),
    /abort/iu,
  );
  assert.deepEqual(
    events.map((e) => e.type),
    ["reasoning_start", "reasoning_delta"],
  );
  assert.equal(closed, true);
});
