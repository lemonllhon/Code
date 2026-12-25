import assert from "node:assert/strict";
import test from "node:test";
import { quotaRoutingFixture } from "#src/domains/providers/testing/providerAccountQuotaRefresh.fixture.js";
import { PROVIDER_ROUTING_FAILOVER_HEADER } from "@lcode/shared";

test("a refusal that declares a stronger session binding cannot authorize a transfer", async (t) => {
  const f = await quotaRoutingFixture(t, "openai-responses", 2, "codex", "model", "unknown");
  const send = (id: string) => f.send(id, undefined, "turn", { model: "model", input: "hello" });
  assert.equal((await send("first")).status, 200);
  await confirmSuccess(f, "first");
  f.setResponse(
    () =>
      new Response(null, {
        status: 401,
        headers: {
          "x-lcode-cache-portability": "provider-session-bound",
          "x-lcode-cache-ttl-ms": "100",
          "x-lcode-rate-limit-scope": "key",
        },
      }),
  );
  const refused = await send("refused");
  assert.equal(refused.headers.has(PROVIDER_ROUTING_FAILOVER_HEADER), false);
  f.advance(1000);
  assert.equal((await send("again")).headers.get("x-zcode-routing-reason"), "route-cooling");
  assert.equal(f.posts.length, 2);
});

for (const [channel, protocol, status] of [
  ["codex", "openai-responses", 402],
  ["chatgpt-api", "openai-responses", 401],
  ["copilot", "openai-chat-completions", 429],
  ["gemini", "anthropic-messages", 403],
  ["dumate", "openai-chat-completions", 402],
  ["mimo-app", "openai-chat-completions", 401],
  ["cline", "openai-chat-completions", 402],
  ["grok", "openai-responses", 401],
  ["bigmodel", "anthropic-messages", 402],
  ["zai", "anthropic-messages", 429],
  ["minimax-code", "anthropic-messages", 402],
  ["minimax-code-global", "anthropic-messages", 401],
  ["devin", "openai-chat-completions", 402],
  ["commandcode-plan", "anthropic-messages", 402],
  ["factory", "openai-responses", 402],
  ["zed", "anthropic-messages", 402],
] as const)
  test(`${channel}: a scoped ${status} hands off one self-contained continuation to a healthy account`, async (t) => {
    const f = await quotaRoutingFixture(t, protocol, 2, channel, "model", "unknown");
    const body =
      protocol === "openai-responses"
        ? { model: "model", input: "hello" }
        : { model: "model", messages: [{ role: "user", content: "hello" }], max_tokens: 100 };
    const send = (attempt: string) => f.send(attempt, undefined, "turn", body);
    assert.equal((await send("first")).status, 200);
    await confirmSuccess(f, "first");
    f.setResponse(() =>
      Response.json(
        { error: { code: "insufficient_quota" } },
        { status, headers: { "x-lcode-rate-limit-scope": "key" } },
      ),
    );
    const denial = await send("denied");
    assert.equal(denial.status, status);
    assert.equal(denial.headers.get(PROVIDER_ROUTING_FAILOVER_HEADER), "account");
    assert.equal(f.posts.length, 2);
    assert.equal(f.posts[0]!.id, f.posts[1]!.id);
    f.setResponse(() => new Response("ok"));
    assert.equal((await send("retry")).status, 200);
    assert.equal(f.posts.length, 3);
    assert.notEqual(f.posts[2]!.id, f.posts[0]!.id);
  });

async function confirmSuccess(f: Awaited<ReturnType<typeof quotaRoutingFixture>>, attempt: string) {
  const ticket = f.tickets.get(attempt)!;
  const feedback = await fetch(ticket.baseURL + "/routing/usage", {
    method: "POST",
    headers: { authorization: `Bearer ${ticket.apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({ outcome: "success" }),
  });
  assert.equal(feedback.status, 204);
}

for (const channel of [
  "claude",
  "cursor",
  "antigravity-cli",
  "workbuddy",
  "plugin-lemon-codex",
  "copilot",
])
  test(`${channel}: a managed session or automatic model cannot move on the strength of text alone`, async (t) => {
    const model = channel === "copilot" ? "auto" : "model";
    const f = await quotaRoutingFixture(t, "openai-chat-completions", 2, channel, model, "unknown");
    const send = (attempt: string) =>
      f.send(attempt, undefined, "turn", { model, messages: [{ role: "user", content: "hello" }] });
    assert.equal((await send("first")).status, 200);
    await confirmSuccess(f, "first");
    f.setResponse(() => new Response(null, { status: 402 }));
    const refused = await send("refused");
    assert.equal(refused.headers.has(PROVIDER_ROUTING_FAILOVER_HEADER), false);
    assert.equal(refused.status, 402);
    assert.equal(f.posts.length, 2);
    assert.equal(f.posts[0]!.id, f.posts[1]!.id);
  });

test("Codex only transfers a self-contained continuation before dispatch, then keeps the new account", async (t) => {
  const f = await quotaRoutingFixture(t, "openai-responses", 2, "codex", "model", "unknown");
  const reset = Date.now() + 86400_000;
  const exhausted = new Set<string>();
  f.setQuota(async (ctx) => ({
    rate_limit: {
      primary_window: {
        used_percent: exhausted.has(ctx.connectionId!) ? 100 : 20,
        reset_at: reset / 1000,
      },
    },
  }));
  const send = (attempt: string, input: unknown) =>
    f.send(attempt, undefined, "same-turn", { model: "model", input });
  const local = [
    { role: "user", content: "hello" },
    { type: "function_call", name: "read", call_id: "call_1", arguments: "{}" },
    { type: "function_call_output", call_id: "call_1", output: "ok" },
  ];
  const tied = [...local, { type: "reasoning", encrypted_content: "opaque" }];
  assert.equal((await send("first", "hello")).status, 200);
  const a = f.posts[0]!.id!;
  const b = f.ids.find((id) => id !== a)!;
  exhausted.add(a);
  f.advance(61_000);
  assert.equal((await send("unconfirmed", local)).status, 409);
  await confirmSuccess(f, "first");
  assert.equal((await send("private", tied)).status, 409);
  const { routing } = JSON.parse(f.bodies.get("private")!).error;
  assert.deepEqual(routing, {
    code: "quota-exhausted",
    scope: "account",
    phase: "admission",
    dispatch: "unsent",
    retryAt: reset,
  });
  assert.equal(f.posts.length, 1);
  assert.equal((await send("portable", local)).status, 200);
  await confirmSuccess(f, "portable");
  assert.equal((await send("next", tied)).status, 200);
  assert.deepEqual(
    f.posts.map((post) => post.id),
    [a, b, b],
  );
});
