import assert from "node:assert/strict";
import test from "node:test";
import { loadPatchedVendor as load, sseData } from "./vendor-test-support.ts";
import { fetchPluginModel } from "./worker-fetch.mjs";

test("WorkBuddy Kimi call-only history gains only the required space", async () => {
  const { _internal: w } = await load("workbuddy/index.mjs");
  for (const model of ["kimi-k3.1-pro", "kimi-k3.1-pro-highspeed", "kimi-k3", "glm-fixture"]) {
    const body = {
      model,
      messages: [
        {
          role: "assistant",
          content: null,
          tool_calls: [{ id: "call", function: { name: "lookup", arguments: "{}" } }],
        },
        { role: "tool", tool_call_id: "call", content: "evidence" },
      ],
    };
    const before = structuredClone(body);
    w.callText(body);
    assert.equal(body.messages[0].content, model.startsWith("kimi-k3.1-pro") ? " " : null);
    assert.deepEqual(body.messages[0].tool_calls, before.messages[0].tool_calls);
    assert.deepEqual(body.messages[1], before.messages[1]);
  }
});

test("Factory sessions take the whole Host scope, not caller headers or a shared prefix", async () => {
  const { _internal: f } = await load("factory/index.mjs");
  const sent = [];
  const common = "workspace/" + "x".repeat(200);
  const send = async (scope, forged) =>
    fetchPluginModel({
      channel: "factory",
      provider: { id: "factory" },
      model: { id: "fixture" },
      requestSessionKey: scope,
      signal: new AbortController().signal,
      hooks: {
        "chat.headers": async (input, output) => {
          output.headers[f.CONVERSATION] = input.sessionID;
        },
      },
      loader: {
        baseURL: "https://fixture.invalid/v1",
        fetch: async (request) => {
          const h = new Headers(request.headers);
          sent.push(f.sessionId(h.get(f.CONVERSATION), h.get("x-magpie-subagent"), "fallback"));
          return Response.json({ ok: true });
        },
      },
      request: {
        url: "https://fixture.invalid/v1/chat/completions",
        method: "POST",
        headers: {
          "x-lcode-session-id": "forged",
          "x-magpie-factory-conversation": forged,
          "x-magpie-subagent": forged,
        },
        body: new TextEncoder().encode(
          JSON.stringify({ model: "fixture", messages: [{ role: "user", content: "hi" }] }),
        ),
      },
    });
  await send(common + "/session-a", "forged-a");
  await send(common + "/session-a", "forged-b");
  await send(common + "/session-b", "forged-a");
  await send(undefined, "forged-a");
  await send(undefined, "forged-a");
  assert.equal(sent[0], sent[1]);
  assert.notEqual(sent[0], sent[2]);
  assert.notEqual(sent[0], "fallback");
  assert.notEqual(sent[3], sent[4], "missing Host scope must not fall back to caller session ID");
});

test("Factory Gemini serializes model first for a long request without dropping content", async () => {
  const { _internal: f } = await load("factory/index.mjs");
  const contents = [{ role: "user", parts: [{ text: "fixture text ".repeat(60_000) }] }];
  const original = JSON.stringify({
    contents,
    generationConfig: { maxOutputTokens: 40 },
    model: "fixture-model",
    custom: true,
  });
  const projected = f.geminiBody("fixture-model", original);
  assert.match(projected, /^\{"model":/);
  assert.deepEqual(JSON.parse(projected).contents, contents);
  assert.equal(JSON.parse(projected).custom, true);
});

test("Trae enterprise output limits follow the catalog and explicit smaller requests", async () => {
  const { _internal: t } = await load("trae/index.mjs");
  const entry = {
    config_name: "AI/fixture",
    config_source: 2,
    usage: "chat_completion",
    is_custom_model: true,
    status: true,
    model_detail_list: [
      { model_name: "fixture", provider: "fixture", max_tokens: 8192, prompt_max_tokens: 64000 },
    ],
  };
  for (const asked of [undefined, 1000, 16384]) {
    const body = t.chatBody(
      {
        model: "AI/fixture",
        messages: [{ role: "user", content: "hi" }],
        ...(asked ? { max_tokens: asked } : {}),
      },
      "chat_v3",
      "",
      0,
      null,
      "",
      false,
      null,
      entry,
    );
    assert.equal(body.max_tokens, asked ? Math.min(asked, 8192) : 8192);
    assert.equal(body.enterprise_custom_hyper_params.max_tokens, body.max_tokens);
    assert.equal(body.config_source, 2);
  }
});

for (const stream of [false, true])
  test(`Trae drops only truncated incomplete calls and preserves text (stream=${stream})`, async () => {
    const { openai, _internal: t } = await load("trae/index.mjs", ["openai"]);
    for (const args of ['{"path":"fixture', '{"path":"fixture"}']) {
      const parts = (async function* () {
        yield { text: "Visible before call." };
        yield { call: { id: "call", name: "write", arguments: args } };
        yield { usage: { completion_tokens: 2000 }, finish: "stop" };
      })();
      const res = await openai(
        { model: "fixture", stream },
        parts,
        () => {},
        t.SITES["trae-cn"],
        4096,
        2000,
      );
      if (stream) {
        const events = sseData(await res.text());
        assert.equal(
          events.map((e) => e.choices?.[0]?.delta?.content ?? "").join(""),
          "Visible before call.",
        );
        const calls = events.flatMap((e) => e.choices?.[0]?.delta?.tool_calls ?? []);
        assert.equal(calls.length, args.endsWith("}") ? 1 : 0);
        assert.equal(
          events
            .map((e) => e.choices?.[0]?.finish_reason)
            .filter(Boolean)
            .at(-1),
          args.endsWith("}") ? "tool_calls" : "length",
        );
      } else {
        const choice = (await res.json()).choices[0];
        assert.equal(choice.message.content, "Visible before call.");
        assert.equal(choice.message.tool_calls?.length ?? 0, args.endsWith("}") ? 1 : 0);
        assert.equal(choice.finish_reason, args.endsWith("}") ? "tool_calls" : "length");
      }
    }
  });

test("Kiro exhausted bonus is displayed but does not make a full month spendable", async () => {
  const { _internal: k } = await load("kiro/index.mjs");
  const now = Date.parse("2026-11-23T00:00:00Z");
  const usage = (status) =>
    k.usageOf(
      {
        subscriptionInfo: { subscriptionTitle: "KIRO PRO" },
        usageBreakdownList: [
          {
            displayName: "Credits",
            currentUsageWithPrecision: 100,
            usageLimitWithPrecision: 100,
            nextDateReset: now / 1000 + 86400,
            bonuses: [
              {
                status,
                displayName: "Fixture bonus",
                currentUsage: 1,
                usageLimit: 20,
                expiresAt: now / 1000 + 172800,
              },
            ],
          },
        ],
      },
      now,
    ).windows;
  assert.ok(usage("ACTIVE")[0].aside);
  assert.equal(usage("ACTIVE")[0].__lcodeKiroBonusPool, true);
  assert.equal(usage("ACTIVE")[1].__lcodeKiroBonusActive, true);
  assert.notEqual(usage("EXHAUSTED")[0].aside, true);
  assert.equal(usage("EXHAUSTED")[1].__lcodeKiroBonusActive, false);
  assert.ok(usage("EXHAUSTED").some((w) => w.name === "Fixture bonus"));
});

test("ZCode rechecks late plans without posting the first plan twice", async () => {
  const { claimDaily } = await load("zcode/index.mjs", ["claimDaily"]);
  const savedFetch = globalThis.fetch;
  const savedNow = Date.now;
  let clock = Date.parse("2026-11-23T15:59:59Z");
  let late = false;
  const claims = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(input);
    if (url.pathname.includes("claim")) {
      claims.push(JSON.parse(init.body));
      return Response.json({ code: 0, data: {} });
    }
    if (!url.pathname.includes("marketing/touch"))
      return Response.json({ code: 0, data: { configs: {} } });
    const ids = ["fixture-first", ...(late ? ["fixture-late"] : [])];
    return Response.json({
      code: 0,
      data: {
        deliveries: ids.map((id) => ({
          banner: {
            background: { args: { zcode_plan: { name: id } } },
            buttons: [{ action: { type: "claim_zcode_plan", args: { plan_id: id } } }],
          },
        })),
      },
    });
  };
  try {
    Date.now = () => clock;
    const state = { site: "zai", jwt: "fixture", device: "fixture", uid: "fixture-account" };
    const first = await claimDaily(state);
    assert.equal(first.outcome, "claimed");
    assert.ok(first.until);
    late = true;
    assert.equal((await claimDaily(state)).outcome, "claimed");
    assert.equal(claims.filter((p) => p.plan_id === "fixture-first").length, 1);
    assert.equal(claims.filter((p) => p.plan_id === "fixture-late").length, 1);
    assert.equal((await claimDaily(state)).outcome, "done");
    assert.equal(claims.length, 2);
    assert.equal((await claimDaily({ ...state, jwt: "fixture-other-account" })).outcome, "claimed");
    assert.equal(claims.length, 4);
    clock += 1000;
    assert.equal((await claimDaily(state)).outcome, "claimed");
    assert.equal(claims.length, 6, "the original account can claim again after Beijing midnight");
  } finally {
    globalThis.fetch = savedFetch;
    Date.now = savedNow;
  }
});

test("fetchPluginModel reuses parsed payload and derives Responses prompt_cache_key plus chat.headers session affinity when x-lcode-session-id was stripped", async () => {
  let observedHeaderSession = null;
  let observedWireBody = null;
  const rawBody = JSON.stringify({
    model: "fixture-responses",
    input: [{ role: "user", content: "hello" }],
  });
  await fetchPluginModel({
    channel: "zai",
    provider: { id: "zai" },
    model: { id: "fixture-responses" },
    decodedBody: rawBody,
    parsedPayload: JSON.parse(rawBody),
    requestSessionKey: '["workspace-a",null,"sess-1"]',
    signal: new AbortController().signal,
    hooks: {
      "chat.headers": async (input, output) => {
        observedHeaderSession = input.sessionID;
        output.headers["x-session-id"] = input.sessionID;
      },
    },
    loader: {
      baseURL: "https://fixture.invalid/v1",
      fetch: async (_req, init) => {
        observedWireBody = JSON.parse(init.body);
        return Response.json({ ok: true });
      },
    },
    request: {
      url: "https://fixture.invalid/v1/responses",
      method: "POST",
      headers: {},
      body: new TextEncoder().encode(rawBody),
    },
  });
  assert.equal(typeof observedHeaderSession, "string");
  assert.equal(observedHeaderSession.length, 64);
  assert.equal(observedWireBody.prompt_cache_key, observedHeaderSession);
  assert.doesNotMatch(observedHeaderSession, /workspace-a|sess-1/);
});
