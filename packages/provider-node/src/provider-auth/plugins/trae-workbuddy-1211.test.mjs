import assert from "node:assert/strict";
import test from "node:test";
import { loadPatchedVendor } from "./vendor-test-support.js";
import { fixture, account } from "./backport-test-support.js";

test("Trae preserves a short continuation which matches the beginning of earlier tool arguments", async () => {
  const { NativeCalls } = await loadPatchedVendor("trae/index.mjs", ["NativeCalls"]);
  const calls = new NativeCalls();
  for (const part of ['{"steps":[', '{"', 'title":"fixture"}]}']) {
    calls.push({ index: 0, id: "one", function: { name: "plan", arguments: part } });
  }
  assert.deepEqual(JSON.parse(calls.take()[0].arguments), { steps: [{ title: "fixture" }] });
});

test("WorkBuddy AI uses the account image declaration for updated GLM models", async () => {
  const {
    _internal: { textOnly, SITES },
  } = await loadPatchedVendor("workbuddy/index.mjs");
  for (const model of ["glm-5.4", "glm-5.3-flash"])
    assert.equal(textOnly(SITES["workbuddy-ai"], model), false);
  for (const model of ["glm-5.3", "glm-5.2"])
    assert.equal(textOnly(SITES["workbuddy-ai"], model), true);
});

test("Trae catalog has Builder, enterprise tokens require vendor evidence, and refresh token expiry is independent of access", async (t) => {
  const { refreshLifetime, _internal: m } = await loadPatchedVendor("trae/index.mjs", [
    "refreshLifetime",
  ]);
  for (const id of ["trae-cn", "trae-global"])
    assert.ok(m.SITES[id].functions.includes("builder_v3"));
  const quota = { user_model_quota: { seat_pool_token_quota: 2, user_id: "server-user" } };
  assert.equal(m.tokenSeatOf(quota, {}, {}, {}), null);
  const seat = m.tokenSeatOf(quota, {}, {}, { Data: { TenantInfoBase: { ProductType: 210 } } });
  assert.equal(seat.window.limit, 20000);
  assert.equal(seat.window.unit, "tokens");
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  const fresh = refreshLifetime(now + 3600000);
  assert.equal(fresh.refreshDueAt, now + 1800000);
  assert.equal(refreshLifetime(fresh.refreshExpiresAt, fresh, true).refreshDueAt, 0);
  assert.deepEqual(refreshLifetime(undefined, fresh, false), {
    refreshExpiresAt: 0,
    refreshDueAt: 0,
  });
});

const wb = {
  type: "oauth",
  access: "access-fixture",
  refresh: "refresh-fixture",
  uid: "user-fixture",
  enterpriseId: "enterprise-a",
  expires: Date.now() + 86400000,
};
function wbRequest() {
  return new Request("https://www.workbuddy.ai/v2/chat/completions", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-lcode-workbuddy-turn": "spoof",
      "x-lcode-workbuddy-session": "spoof",
    },
    body: JSON.stringify({
      model: "fixture-model",
      messages: [{ role: "user", content: "Hello" }],
    }),
  });
}

test("WorkBuddy real Workers keep a conversation across restart and isolate remote sessions, forks and tenant switches", async (t) => {
  const make = () =>
    fixture(t, "workbuddy-ai", () => ({
      json: { choices: [{ message: { role: "assistant", content: "ok" } }] },
    }));
  async function send(f, scope, accountScope = wb) {
    const res = await f.driver.fetch(wbRequest(), {
      ...account(accountScope).context,
      requestSessionKey: JSON.stringify(scope),
      requestTurnKey: "turn-one",
    });
    assert.equal(res.status, 200);
    await res.text();
    const sent = f.calls.filter((v) => v.path.endsWith("chat/completions")).at(-1);
    assert.equal(sent.headers["x-lcode-workbuddy-session"], undefined);
    return [sent.headers["x-conversation-id"], sent.headers["x-conversation-request-id"]];
  }
  const first = await make(),
    second = await make(),
    scope = ["workspace", "remote-a", "thread"];
  const ids = await send(first, scope);
  assert.ok(ids.every(Boolean));
  assert.deepEqual(await send(second, scope), ids);
  for (const [other, creds] of [
    [["workspace", "remote-b", "thread"], wb],
    [["workspace", "remote-a", "fork"], wb],
    [scope, { ...wb, enterpriseId: "tenant-b" }],
    [scope, { ...wb, uid: "another" }],
  ])
    assert.notDeepEqual(await send(second, other, creds), ids);
});

test("WorkBuddy marks only an explicitly revoked grant, leaving a transient renewal failure recoverable", async (t) => {
  const {
    refreshed,
    _internal: { SITES },
  } = await loadPatchedVendor("workbuddy/index.mjs", ["refreshed"]);
  let status = 503;
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ code: 12153, msg: "invalid_grant: refresh token revoked" }, { status }),
  );
  await assert.rejects(refreshed(SITES["workbuddy-ai"], wb), (e) => e.signIn === undefined);
  status = 401;
  await assert.rejects(refreshed(SITES["workbuddy-ai"], wb), (e) => e.signIn === "expired");
});

test("WorkBuddy real Worker drops only a model explicitly retired for the current account", async (t) => {
  const model = "fixture-model",
    peer = "fixture-peer";
  let refusal = true;
  const f = await fixture(t, "workbuddy-ai", ({ path }) => {
    if (path.includes("/v3/config"))
      return {
        json: {
          code: 0,
          data: {
            agents: [{ name: "cli", models: [model, peer] }],
            models: [model, peer].map((id) => ({ id, credits: "x1.00" })),
          },
        },
      };
    if (path.endsWith("chat/completions"))
      return refusal
        ? {
            status: 400,
            json: { code: 11166, msg: `model [${model}] is offline since 2026-12-03` },
          }
        : { json: { choices: [{ message: { role: "assistant", content: "ok" } }] } };
    return { json: { code: 0, data: {} } };
  });
  const saved = account(wb),
    list = async (a) => (await f.driver.modelCatalog(a.context)).models.map((m) => m.id);
  assert.ok((await list(saved)).includes(model));
  const response = await f.driver.fetch(wbRequest(), saved.context);
  assert.equal((await response.json()).error.code, "model_not_found");
  const after = await list(saved);
  assert.ok(!after.includes(model));
  assert.ok(after.includes(peer));
  assert.ok((await list(account({ ...wb, uid: "other-user" }))).includes(model));
  refusal = false;
  await (await f.driver.fetch(wbRequest(), saved.context)).text();
  assert.ok((await list(saved)).includes(model));
});

test("WorkBuddy built-in and enterprise custom model requests set their own privacy declaration", async (t) => {
  const f = await fixture(t, "workbuddy-ai", () => ({
    json: { choices: [{ message: { role: "assistant", content: "ok" } }] },
  }));
  for (const model of ["fixture-model", "custom:fixture", "custom-local:fixture"]) {
    const req = wbRequest(),
      body = await req.json();
    body.model = model;
    const res = await f.driver.fetch(
      new Request(req.url, {
        method: "POST",
        headers: { "content-type": "application/json", "X-Private-Data": "false" },
        body: JSON.stringify(body),
      }),
      account(wb).context,
    );
    await res.text();
    const sent = f.calls.filter((v) => v.path.endsWith("chat/completions")).at(-1);
    assert.equal(sent.headers["x-private-data"], model === "fixture-model" ? "true" : undefined);
    if (model !== "fixture-model") assert.equal(sent.headers["x-agent-intent"], undefined);
  }
});

test("Trae returns fallback for empty endpoints and an authoritative empty catalog for disabled Builder entries", async (t) => {
  const { TraeGlobalAuthPlugin } = await loadPatchedVendor("trae/index.mjs");
  const now = Date.now();
  let epoch = now,
    phase = "good";
  t.mock.method(Date, "now", () => epoch);
  t.mock.method(globalThis, "fetch", async (url) => {
    if (new URL(url).pathname.endsWith("batch_get_detail_param"))
      return Response.json({
        function_configs: [
          {
            function: "builder_v3",
            config_info_list:
              phase === "empty"
                ? []
                : [
                    {
                      config_name: "builder-fixture",
                      usage: "chat_completion",
                      config_switch: phase === "good",
                      config_source: 1,
                      is_preset: true,
                      display_config: { display_name: "fixture" },
                      model_detail_list: [{ model_name: "fixture__dev" }],
                    },
                  ],
          },
        ],
      });
    return Response.json({ config_info_list: [] });
  });
  const hooks = await TraeGlobalAuthPlugin({ client: {} }),
    auth = { type: "oauth", access: "fixture", expires: now + 86400000, uid: "fixture" },
    provider = { models: {} };
  const list = () => hooks.provider.models(provider, { auth });
  assert.ok((await list())["builder-fixture"]);
  phase = "empty";
  epoch += 360000;
  const fallback = await list();
  assert.ok(fallback["builder-fixture"]);
  assert.equal(fallback[Symbol.for("magpie.fellBack")], true);
  phase = "disabled";
  epoch += 360000;
  assert.deepEqual(await list(), {});
  phase = "empty";
  epoch += 360000;
  assert.deepEqual(Object.keys(await list()), []);
});
