import assert from "node:assert/strict";
import test from "node:test";
import { createPluginAuthFixtureDriver } from "../plugins.js";
import { quickFixture, type QuickReply } from "./aws-quick-test-support.js";

test("Quick stale-thread failure preserves capacity status and never emits a hidden retry", async (t) => {
  let calls = 0;
  const f = await quickFixture(t, {
    reply: () =>
      ++calls === 1
        ? [
            { type: "text_delta", payload: { delta: "fixture answer" } },
            { type: "message_complete", payload: {} },
          ]
        : [{ type: "error", code: "ThrottlingException", payload: { message: "capacity busy" } }],
  });
  const messages: unknown[] = [{ role: "user", content: "first" }];
  const first = await f.driver.fetch(f.request(messages), f.context);
  const answer = (await first.json()) as QuickReply;
  messages.push(answer.choices[0]!.message, { role: "user", content: "next" });
  const rejected = await f.driver.fetch(f.request(messages), f.context);
  assert.equal(rejected.status, 429, await rejected.clone().text());
  await rejected.text();
  assert.equal(f.turns.length, 2);
});

test("Quick empty EOF cannot become a successful response", async (t) => {
  const f = await quickFixture(t, { reply: () => [{ type: "message_complete", payload: {} }] });
  const response = await f.driver.fetch(
    f.request([{ role: "user", content: "answer" }]),
    f.context,
  );
  assert.equal(response.status, 502, await response.clone().text());
  await response.text();
  assert.equal(f.turns.length, 1);
});

test("Quick over-limit system/history and unknown models are rejected before user_message", async (t) => {
  const f = await quickFixture(t);
  const tooLarge = await f.driver.fetch(
    f.request([
      { role: "system", content: "大".repeat(22000) },
      { role: "user", content: "answer" },
    ]),
    f.context,
  );
  assert.equal(tooLarge.status, 413, await tooLarge.clone().text());
  const { error } = (await tooLarge.json()) as {
    error: { code: string; type: string; message: string };
  };
  assert.equal(error.code, "aws_quick_frame_limit");
  assert.equal(error.type, "invalid_request_error");
  assert.match(error.message, /single-frame limit.*reduce context or tool definitions/i);
  const unknown = await f.driver.fetch(
    f.request([{ role: "user", content: "answer" }], { model: "claude-invented" }),
    f.context,
  );
  assert.equal(unknown.status, 400);
  await unknown.text();
  assert.equal(f.turns.length, 0);
});

test(
  "Quick cancellation interrupts a waiting turn and physically releases its socket",
  { timeout: 10000 },
  async (t) => {
    const ready = Promise.withResolvers<void>();
    const f = await quickFixture(t, {
      reply: () => {
        ready.resolve();
        return [];
      },
    });
    const controller = new AbortController();
    const request = f.driver.fetch(f.request([{ role: "user", content: "wait" }]), {
      ...f.context,
      signal: controller.signal,
    });
    const cancelled = assert.rejects(request, /abort|cancel/i);
    await ready.promise;
    controller.abort();
    await cancelled;
    await f.driver.dispose?.();
    assert.equal(f.wss.clients.size, 0);
    assert.equal(f.turns.length, 1);
  },
);

test(
  "Quick production Worker returns text/usage, reuses only a strict Host-scoped history and releases sockets",
  { timeout: 20000 },
  async (t) => {
    const f = await quickFixture(t);
    const messages: unknown[] = [{ role: "user", content: "first" }];
    const first = await f.driver.fetch(f.request(messages), f.context);
    assert.equal(first.status, 200, await first.clone().text());
    const answer = (await first.json()) as QuickReply;
    assert.equal(answer.choices[0]!.message.content, "fixture answer");
    assert.equal(answer.usage.prompt_tokens, 15);
    messages.push(answer.choices[0]!.message, { role: "user", content: "second" });
    const second = await f.driver.fetch(f.request(messages), f.context);
    assert.equal(second.status, 200, await second.clone().text());
    await second.text();
    assert.equal(f.turns[0]!.thread_id, f.turns[1]!.thread_id);
    assert.doesNotMatch(f.turns[1]!.text, /first/);
    const other = await f.driver.fetch(f.request(messages), {
      ...f.context,
      requestSessionKey: "different-workspace/remote/session",
    });
    assert.equal(other.status, 200, await other.clone().text());
    await other.text();
    assert.notEqual(f.turns[0]!.thread_id, f.turns[2]!.thread_id);
    const edited = await f.driver.fetch(
      f.request([{ role: "user", content: "edited" }, ...messages.slice(1)]),
      f.context,
    );
    assert.equal(edited.status, 200, await edited.clone().text());
    await edited.text();
    assert.notEqual(f.turns[1]!.thread_id, f.turns[3]!.thread_id);
    assert.equal(f.turns.length, 4);
    await f.driver.dispose?.();
    assert.equal(f.wss.clients.size, 0);
  },
);

test(
  "Quick production Worker returns declared tools and continues their result once",
  { timeout: 15000 },
  async (t) => {
    const f = await quickFixture(t, {
      reply: (p) => [
        {
          type: "text_delta",
          payload: {
            delta: p.text.includes("fixture-result")
              ? "finished"
              : '<tool_call>{"name":"lookup","arguments":{"path":"file"}}</tool_call>',
          },
        },
        { type: "message_complete", payload: {} },
      ],
    });
    const tools = [
      {
        type: "function",
        function: {
          name: "lookup",
          description: "look up",
          parameters: { type: "object", properties: { path: { type: "string" } } },
        },
      },
    ];
    const messages: unknown[] = [{ role: "user", content: "look up file" }];
    const response = await f.driver.fetch(f.request(messages, { tools }), f.context);
    assert.equal(response.status, 200, await response.clone().text());
    const answer = (await response.json()) as QuickReply;
    const call = answer.choices[0]!.message.tool_calls![0]!;
    assert.equal(call.function.name, "lookup");
    assert.deepEqual(JSON.parse(call.function.arguments), { path: "file" });
    messages.push(answer.choices[0]!.message, {
      role: "tool",
      tool_call_id: call.id,
      content: "fixture-result",
    });
    const next = await f.driver.fetch(f.request(messages, { tools }), f.context);
    assert.equal(next.status, 200, await next.clone().text());
    assert.match(await next.text(), /finished/);
    assert.equal(f.turns.length, 2);
    assert.equal(f.turns[0]!.thread_id, f.turns[1]!.thread_id);
  },
);

test("Quick real quota preserves distinct pools and unknown values without invented resets", async (t) => {
  const f = await quickFixture(t);
  const quota = (await f.driver.quota!(f.context)) as { windows: Record<string, unknown>[] };
  assert.equal(quota.windows.length, 3);
  assert.equal(quota.windows[0]!.remaining, 0.5);
  assert.equal(quota.windows[1]!.remaining, 0.5);
  assert.equal(quota.windows[2]!.quality, "partial");
  assert.equal(quota.windows[2]!.amount, undefined);
  assert.ok(quota.windows.every((window) => window.resetsAt === undefined));
  assert.equal(f.turns.length, 0);
});

test("Amazon Quick exposes one channel, three authorization methods and honest mode models", async (t) => {
  const driver = createPluginAuthFixtureDriver("aws-quick", "http://127.0.0.1:1");
  assert.ok(driver);
  t.after(() => driver.dispose?.());
  const methods = await driver.methods();
  assert.deepEqual(
    methods.map((m) => [m.id, m.kind]),
    [
      ["0", "browser"],
      ["1", "browser"],
      ["2", "local"],
    ],
  );
  const catalog = await driver.modelCatalog!({
    read: async () => ({ type: "oauth", access: "fixture", expires: Date.now() + 3600000 }),
    write: async () => assert.fail("catalog must not persist credentials"),
  });
  assert.deepEqual(catalog.models.map((m) => m.id).sort(), [
    "advanced",
    "balanced",
    "fast",
    "smart",
  ]);
  for (const model of catalog.models) {
    assert.equal(model.protocol, "openai-chat-completions");
    assert.equal(model.contextWindow, 1_000_000);
    assert.equal(model.routingPortability, "provider-session-bound");
  }
});
