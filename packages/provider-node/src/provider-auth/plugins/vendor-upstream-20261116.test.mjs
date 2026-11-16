import assert from "node:assert/strict";
import test from "node:test";
import { loadPatchedVendor as load } from "./vendor-test-support.ts";

test("MiniMax console 150-point plan and old boosted week retain the real allowance", async () => {
  const {
    _internal: { planWindows },
  } = await load("minimax/index.mjs");
  const windows = planWindows({
    model_remains: [
      {
        model_name: "general",
        current_interval_used_percent: "24%",
        current_interval_total_percent: "150%",
        current_weekly_remaining_percent: 84,
        weekly_boost_permille: 1500,
      },
    ],
  });
  assert.equal(windows[0].used, 16);
  assert.equal(windows[0].amount, 24);
  assert.equal(windows[0].limit, 150);
  assert.equal(windows[1].limit, 150);
  assert.equal(windows[1].amount, 24);
});

test("MiniMax CN account read retries only an unreachable host", async (t) => {
  const {
    accountCall,
    _internal: { SITES },
  } = await load("minimax/index.mjs", ["accountCall"]);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    calls.push(String(url));
    if (calls.length === 1)
      throw new TypeError("fetch failed", { cause: { code: "UNABLE_TO_GET_ISSUER_CERT" } });
    return Response.json({ data: { fixture: true } });
  });
  const result = await accountCall(
    SITES["minimax-code"],
    "/v1/api/user/info",
    { access: "fixture" },
    "account",
  );
  assert.equal(result.data.fixture, true);
  assert.deepEqual(
    calls.map((url) => new URL(url).hostname),
    ["agent.minimaxi.com", "agent.minimax.cn"],
  );
});

for (const failure of [401, 403, 500, "TimeoutError", "AbortError"]) {
  test(`MiniMax account ${failure} never triggers a second call`, async (t) => {
    const {
      accountCall,
      _internal: { SITES },
    } = await load("minimax/index.mjs", ["accountCall"]);
    let calls = 0;
    t.mock.method(globalThis, "fetch", async () => {
      calls++;
      if (typeof failure === "string") throw new DOMException("fixture", failure);
      return new Response("fixture", { status: failure });
    });
    await assert.rejects(
      accountCall(
        SITES["minimax-code"],
        "/minimax-cloud/api/v1/checkin",
        { access: "fixture", body: {} },
        "check-in",
      ),
    );
    assert.equal(calls, 1);
  });
}

test("MiniMax auth-only config exposes chat models without cloud media or search hooks", async () => {
  const { MiniMaxCodeAuthPlugin } = await load("minimax/index.mjs");
  const hooks = await MiniMaxCodeAuthPlugin();
  const config = {};
  await hooks.config(config);
  assert.equal(hooks.search, undefined);
  assert.equal(hooks.tool, undefined);
  assert.ok(Object.keys(config.provider["minimax-code"].models).length > 0);
  assert.ok(
    Object.values(config.provider["minimax-code"].models).every((model) =>
      model.modalities.output.every((kind) => kind === "text"),
    ),
  );
});

test("MiniMax lost claim response never sends a second claim to the fallback host", async (t) => {
  const {
    accountCall,
    _internal: { SITES },
  } = await load("minimax/index.mjs", ["accountCall"]);
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    throw new TypeError("fetch failed");
  });
  await assert.rejects(
    accountCall(
      SITES["minimax-code"],
      "/minimax-cloud/api/v1/signin/claim",
      { access: "fixture", body: {} },
      "check-in",
    ),
  );
  assert.equal(calls, 1);
});

test("MiniMax single attempt keeps the original 401 after refresh and streams uncompressed", async (t) => {
  const { MiniMaxCodeAuthPlugin } = await load("minimax/index.mjs");
  const hooks = await MiniMaxCodeAuthPlugin();
  let chats = 0;
  let auth = {
    type: "oauth",
    access: "fixture",
    refresh: "fixture-refresh",
    expires: Date.now() + 3600000,
  };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (String(url).includes("/oauth2/token"))
      return Response.json({
        access_token: "renewed",
        refresh_token: "renewed-refresh",
        expires_in: 3600,
      });
    chats++;
    assert.equal(new Headers(init.headers).get("accept-encoding"), "identity");
    return new Response("original refusal", { status: 401 });
  });
  const transport = await hooks.auth.loader(async () => auth);
  const response = await transport.fetch("https://agent.minimax.cn/mavis/api/v1/llm/v1/messages", {
    method: "POST",
    body: "{}",
    routingSingleAttempt: true,
  });
  assert.equal(response.status, 401);
  assert.equal(await response.text(), "original refusal");
  assert.equal(chats, 1);
});

test("WorkBuddy reply consumption adds no automatic reports or growth events", async (t) => {
  const {
    _internal: { reporting, withGrowth, SITES },
  } = await load("workbuddy/index.mjs");
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    calls.push(String(url));
    return Response.json({});
  });
  const body = { model: "fixture", messages: [{ role: "user", content: "fixture" }] };
  const before = structuredClone(body);
  assert.equal(withGrowth(SITES["workbuddy-ai"], body, "fixture-conversation"), false);
  assert.deepEqual(body, before);
  const response = new Response(
    'data: {"choices":[{"delta":{"content":"fixture"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
  );
  assert.equal(
    await reporting(
      SITES["workbuddy-ai"],
      { uid: "fixture", access: "fixture" },
      { model: "fixture" },
      response,
    ).text(),
    'data: {"choices":[{"delta":{"content":"fixture"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
  );
  assert.deepEqual(calls, []);
});

test("MiniMax planQuota prefers exact console allowance and falls back on unreadable console", async (t) => {
  const {
    planQuota,
    _internal: { SITES },
  } = await load("minimax/index.mjs", ["planQuota"]);
  const calls = [];
  let consoleAvailable = true;
  t.mock.method(globalThis, "fetch", async (url) => {
    calls.push(String(url));
    if (String(url).includes("/backend/"))
      return consoleAvailable
        ? Response.json({
            model_remains: [
              {
                model_name: "general",
                current_interval_used_percent: "24%",
                current_interval_total_percent: "150%",
              },
            ],
          })
        : new Response("unavailable", { status: 503 });
    return Response.json({
      model_remains: [
        {
          model_name: "general",
          current_weekly_remaining_percent: 84,
          weekly_boost_permille: 1500,
        },
      ],
    });
  });
  assert.equal((await planQuota(SITES["minimax-code"], "fixture", "fixture-group"))[0].limit, 150);
  assert.equal(calls.length, 1);
  consoleAvailable = false;
  const fallback = await planQuota(SITES["minimax-code"], "fixture", "fixture-group");
  assert.equal(fallback[0].limit, 150);
  assert.equal(fallback[0].amount, 24);
  assert.equal(calls.length, 3);
});
