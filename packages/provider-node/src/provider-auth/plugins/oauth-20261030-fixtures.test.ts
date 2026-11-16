import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { account, fixture } from "./backport-test-support.js";
import { loadPatchedVendor } from "./vendor-test-support.js";

const grant = {
  type: "oauth" as const,
  access: "fixture-access",
  refresh: "fixture-refresh",
  uid: "fixture-user",
  machineId: "fixture-machine",
  expires: Date.now() + 3600_000,
};

test("Cline default routing omits upstream pin and cannot retry inside a Runner permit", async (t) => {
  const f = await fixture(t, "cline", () => ({
    status: 503,
    json: { error: { message: "no matching upstream" } },
  }));
  const response = await f.driver.fetch(
    new Request("https://api.cline.bot/api/v1/chat/completions", {
      method: "POST",
      body: JSON.stringify({
        model: "cline-pass/deepseek-v4-pro",
        messages: [{ role: "user", content: "fixture" }],
      }),
    }),
    account({ type: "api", key: "fixture-key" }).context,
  );
  assert.equal(response.status, 503);
  await response.text();
  const posts = f.calls.filter((call) => call.path.endsWith("/chat/completions"));
  assert.equal(posts.length, 1);
  // Cline 已撤回被服务端拒绝的默认 pin；仍验证真正的请求体及单 POST 边界。
  assert.equal(JSON.parse(posts[0]!.body).providerOptions, undefined);
});

test("WorkBuddy model default effort fills only an absent setting", async () => {
  const { _internal: m } = await loadPatchedVendor("workbuddy/index.mjs");
  for (const effort of [undefined, "none", "low"] as const) {
    const chat = {
      model: "fixture",
      ...(effort === undefined ? {} : { reasoning_effort: effort }),
    };
    m.withDefaultEffort(chat, [{ id: "fixture", effort: "high" }]);
    assert.equal(chat.reasoning_effort, effort ?? "high");
  }
});

test("Kiro hosted search is rejected before an unbudgeted model loop", async (t) => {
  const f = await fixture(t, "kiro", () => ({ json: {} }));
  const response = await f.driver.fetch(
    new Request("https://runtime.us-east-1.kiro.dev/messages", {
      method: "POST",
      body: JSON.stringify({
        model: "auto",
        messages: [{ role: "user", content: "fixture" }],
        tools: [{ type: "web_search_20250305", name: "web_search" }],
      }),
    }),
    account({
      ...grant,
      profileArn: "arn:aws:codewhisperer:us-east-1:123456789012:profile/test",
      method: "social",
    }).context,
  );
  assert.equal(response.status, 400);
  await response.text();
  assert.equal(
    f.calls.some((call) => call.path === "/generateAssistantResponse"),
    false,
  );
});
for (const channel of ["workbuddy", "workbuddy-ai"])
  test(`${channel} gzip, explicit effort and Host session/turn remain isolated`, async (t) => {
    const f = await fixture(t, channel, ({ path }) =>
      path.endsWith("/chat/completions")
        ? { status: 400, json: { code: 11101, msg: "fixture schema" } }
        : { json: {} },
    );
    const a = account(grant);
    const base =
      channel === "workbuddy" ? "https://copilot.tencent.com" : "https://www.workbuddy.ai";
    for (const [session, turn] of [
      ["workspace-a/remote-a/session", "turn-a"],
      ["workspace-a/remote-a/session", "turn-a"],
      ["workspace-a/remote-a/session", "turn-b"],
      ["workspace-b/remote-a/session", "turn-a"],
      ["workspace-a/remote-b/session", "turn-a"],
    ]) {
      const response = await f.driver.fetch(
        new Request(base + "/v2/chat/completions", {
          method: "POST",
          headers: { "x-lcode-workbuddy-turn": "untrusted", "x-conversation-id": "untrusted" },
          body: JSON.stringify({
            model: "deepseek-v4.1-flash",
            messages: [{ role: "user", content: "same prompt" }],
            reasoning_effort: "none",
            __lcode_task_key: "untrusted",
          }),
        }),
        { ...a.context, requestSessionKey: session, requestTurnKey: turn },
      );
      assert.equal(response.status, 400);
      await response.text();
    }
    const posts = f.calls.filter((c) => c.path.endsWith("/chat/completions"));
    assert.equal(posts.length, 5);
    for (const post of posts) {
      assert.equal(post.headers["content-encoding"], "gzip");
      assert.equal(post.headers["x-lcode-workbuddy-turn"], undefined);
      const body = JSON.parse(gunzipSync(post.bytes).toString());
      assert.equal(body.reasoning_effort, "none");
      assert.equal(body.__lcode_task_key, undefined);
    }
    assert.equal(posts[0]!.headers["x-conversation-id"], posts[2]!.headers["x-conversation-id"]);
    assert.equal(
      posts[0]!.headers["x-conversation-request-id"],
      posts[1]!.headers["x-conversation-request-id"],
    );
    assert.notEqual(
      posts[0]!.headers["x-conversation-request-id"],
      posts[2]!.headers["x-conversation-request-id"],
    );
    assert.equal(new Set(posts.map((p) => p.headers["x-conversation-id"])).size, 3);
  });

test("WorkBuddy Messages remains uncompressed and strips private turn fields", async (t) => {
  const f = await fixture(t, "workbuddy", () => ({ json: {} }));
  const response = await f.driver.fetch(
    new Request("https://copilot.tencent.com/v1/messages", {
      method: "POST",
      body: JSON.stringify({
        model: "claude-sonnet-4-6",
        system: "fixture",
        messages: [{ role: "user", content: "hello" }],
        __lcode_task_key: "untrusted",
      }),
    }),
    { ...account(grant).context, requestSessionKey: "workspace/session", requestTurnKey: "turn" },
  );
  await response.text();
  const post = f.calls.find((c) => c.path.endsWith("/messages"))!;
  assert.equal(post.headers["content-encoding"], undefined);
  assert.equal(JSON.parse(post.body).__lcode_task_key, undefined);
  assert.equal(JSON.parse(post.body).system, "fixture");
});

for (const channel of ["qoder", "qoder-cn"])
  test(`${channel} stale job token renews once without a second model POST`, async (t) => {
    const f = await fixture(t, channel, ({ path }) =>
      path.includes("/jobToken/refresh")
        ? {
            json: {
              token: "fixture-next",
              refresh_token: "fixture-next-refresh",
              expires_in: 3600,
            },
          }
        : path.includes("/model/list")
          ? { json: { chat: [{ key: "fixture", enable: true, max_input_tokens: 64000 }] } }
          : { status: 401, json: { code: "105", message: "Login expired" } },
    );
    const a = account(grant);
    const [model] = await f.driver.models(a.context);
    const response = await f.driver.fetch(
      new Request(model!.baseURL + "/chat/completions", {
        method: "POST",
        body: JSON.stringify({
          model: model!.id,
          messages: [{ role: "user", content: "fixture" }],
        }),
      }),
      a.context,
    );
    assert.equal(response.status, 401);
    await response.text();
    assert.equal(a.grant().access, "fixture-next");
    assert.equal(f.calls.filter((c) => c.path.includes("/jobToken/refresh")).length, 1);
    assert.equal(f.calls.filter((c) => c.path.includes("/sse/agent_chat_generation")).length, 1);
  });

for (const outcome of [0, 1003, 3007, "malformed"])
  test(`ZCode gift claim ${outcome} keeps strict side effects without inventing reward`, async (t) => {
    const f = await fixture(t, "zai", ({ path, body }) =>
      path.includes("/marketing/touch")
        ? {
            json: {
              code: 0,
              data: {
                deliveries: ["first", "second"].map((id) => ({
                  banner: {
                    buttons: [{ action: { type: "claim_zcode_plan", args: { plan_id: id } } }],
                  },
                })),
              },
            },
          }
        : path.includes("/billing/claim")
          ? JSON.parse(body).plan_id === "first"
            ? { json: { code: 0 } }
            : outcome === "malformed"
              ? { text: "{}" }
              : { json: { code: outcome } }
          : { json: {} },
    );
    const jwt =
      "fixture." +
      Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString(
        "base64url",
      ) +
      ".fixture";
    const a = account({
      type: "oauth",
      access: "fixture.key",
      expires: 0,
      refresh: JSON.stringify({ site: "zai", key: "fixture.key", jwt, device: "fixture-device" }),
    });
    const result = await f.driver.checkin!(a.context);
    assert.equal(
      result.outcome,
      outcome === "malformed" ? "failed" : outcome === 3007 ? "captcha" : "claimed",
    );
    assert.deepEqual(result.effects, { quotaChanged: true, catalogChanged: true });
    assert.equal(result.credit, undefined);
    assert.equal("message" in result, false);
    assert.equal(f.calls.filter((c) => c.path.includes("/billing/claim")).length, 2);
  });

test("WorkBuddy explicit zero check-in reward survives native hook", async (t) => {
  const f = await fixture(t, "workbuddy", ({ path }) => ({
    json: {
      code: 0,
      data: path.endsWith("status") ? { active: true } : { credit: 0, streak_days: 0 },
    },
  }));
  const result = await f.driver.checkin!(account(grant).context);
  assert.equal(result.outcome, "claimed");
  assert.equal(result.credit, 0);
});

test("native WorkBuddy check-in cannot accept an oversized status response", async (t) => {
  const f = await fixture(t, "workbuddy", ({ path }) => ({
    json: {
      code: 0,
      data: path.endsWith("status")
        ? { active: true, padding: "x".repeat(1024 * 1024) }
        : { credit: 12 },
    },
  }));
  const result = await f.driver.checkin!(account(grant).context).catch(() => ({
    outcome: "failed",
  }));
  assert.equal(result.outcome, "failed");
  assert.equal(
    f.calls.some((c) => c.path.endsWith("daily-checkin")),
    false,
  );
});
