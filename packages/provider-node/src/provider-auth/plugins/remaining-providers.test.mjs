import assert from "node:assert/strict";
import test from "node:test";
import { loadPatchedVendor } from "./vendor-test-support.js";
import { discoverCatalog } from "./catalog-operation.mjs";
import { isPluginRefreshRequest } from "./refresh-policy.mjs";

test("a missing plugin list is a fallback while an authoritative empty list is a result", async () => {
  const base = {
    provider: { api: "https://fixture.invalid", models: { one: { name: "One" } } },
    scope: { controller: new AbortController() },
    channel: "grok",
    currentGrant: async () => ({}),
    check() {},
    operation: "modelCatalog",
  };
  const read = (models) =>
    discoverCatalog({ ...base, hooks: { provider: { models: async () => models } } });
  assert.deepEqual((await read({})).value, { models: [] });
  const missing = await read(undefined);
  assert.equal(missing.value.fallback, true);
  assert.equal(missing.value.models[0]?.id, "one");
});

test("Cursor model policy rejection points to the dashboard and keeps the account signed in", async () => {
  const { statusOf } = await loadPatchedVendor("cursor/index.mjs", ["statusOf"]);
  const refusal = statusOf(
    401,
    "unauthenticated",
    "Review Data Policy: acknowledge Fable's data retention policy",
  );
  assert.equal(refusal.status, 403);
  assert.match(refusal.message, /cursor\.com\/dashboard\/restricted_models\/claude-fable-5/);
  assert.equal(statusOf(401, "unauthenticated", "expired").status, 401);
});

test("Kiro routes management by credential type and validates the enterprise renewal endpoint", async () => {
  const { tokenType, kiroTokenEndpoint } = await loadPatchedVendor("kiro/index.mjs", [
    "tokenType",
    "kiroTokenEndpoint",
  ]);
  assert.equal(tokenType({ method: "machine-token" }), "KIRO_MACHINE_TOKEN");
  assert.equal(tokenType({ method: "external-idp" }), "EXTERNAL_IDP");
  const trusted =
    "https://login.microsoftonline.com/12345678-1234-4234-8234-123456789abc/oauth2/v2.0/token";
  assert.equal(kiroTokenEndpoint(trusted), trusted);
  assert.equal(kiroTokenEndpoint(trusted.replace("https:", "http:")), "");
  assert.equal(kiroTokenEndpoint(trusted.replace(".com/", ".com.example.invalid/")), "");
  const { refresh } = await loadPatchedVendor("kiro/index.mjs", ["refresh"]);
  await assert.rejects(
    refresh({ method: "external-idp", refresh: "fixture", idePath: "fixture", tokenURL: "" }),
    /Kiro IDE/,
  );
  assert.equal(
    isPluginRefreshRequest("kiro", trusted, {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: "fixture",
        client_id: "fixture-client",
      }),
    }),
    true,
  );
});

test("MiniMax reuses the last completed rotation within its region", async () => {
  const { latest, renewed } = await loadPatchedVendor("minimax/index.mjs", ["latest", "renewed"]);
  const a = { refresh: "first" };
  for (const [prev, next] of [
    ["first", "second"],
    ["second", "third"],
  ])
    renewed.set("cn\n" + prev, { got: { refresh: next }, at: Date.now() - 120_000, saved: true });
  assert.equal(latest({ id: "cn" }, a).refresh, "third");
  assert.equal(latest({ id: "global" }, a).refresh, "first");
});

test("Factory lists Droid 1.21.1 models with their exact windows and rates", async () => {
  const {
    _internal: { MODELS },
  } = await loadPatchedVendor("factory/index.mjs");
  const astra = MODELS.find((m) => m.id === "gpt-6.2-astra");
  assert.deepEqual([astra?.context, astra?.output, astra?.rate], [1050000, 128000, 3.2]);
  assert.equal(MODELS.find((m) => m.id === "gemini-4-neon")?.context, 1048576);
});

test(
  "Qoder cancels a silent first-event reader when its call is aborted",
  { timeout: 3000 },
  async () => {
    const { opened } = await loadPatchedVendor("qoder/index.mjs", ["opened"]);
    const call = new AbortController();
    let cancelled = 0;
    const body = new ReadableStream({
      cancel() {
        cancelled++;
      },
    });
    const first = opened(new Response(body), [], call.signal);
    call.abort();
    assert.equal(cancelled, 1);
    await assert.rejects(first, { name: "AbortError" });
    assert.equal(body.locked, false);
  },
);

test("Qoder persists changed expiry independently of a credential rotation", async () => {
  const { saveQoderRenewal } = await loadPatchedVendor("qoder/index.mjs", ["saveQoderRenewal"]);
  const a = { access: "a", refresh: "b", expires: 100 };
  const writes = [];
  const rotated = new WeakSet();
  const save = async (next) => writes.push(next);
  await saveQoderRenewal(a, { ...a }, save, rotated);
  assert.equal(writes.length, 0);
  const later = { ...a, expires: 200 };
  await saveQoderRenewal(a, later, save, rotated);
  assert.deepEqual(writes, [later]);
  assert.equal(rotated.has(later), false);
  const next = { ...later, refresh: "new" };
  await saveQoderRenewal(later, next, save, rotated);
  assert.deepEqual(writes, [later, next]);
  assert.equal(rotated.has(next), true);
});

test("Trae accepts known bare enterprise hosts and nested seat claims", async () => {
  const { traeHost, fromAuth, SITES } = await loadPatchedVendor("trae/index.mjs", [
    "traeHost",
    "fromAuth",
    "SITES",
  ]);
  assert.equal(traeHost("console.enterprise.trae.cn"), "https://console.enterprise.trae.cn");
  assert.equal(traeHost("console.enterprise.trae.cn.example.invalid"), "");
  assert.equal(traeHost("http://console.enterprise.trae.cn"), "");
  const access =
    "x." + Buffer.from(JSON.stringify({ data: { scope: "saas" } })).toString("base64url") + ".x";
  assert.equal(
    fromAuth({ type: "oauth", access }, SITES["trae-cn"]).host,
    "https://console.enterprise.trae.cn",
  );
});

test("ZCode empty success envelope reports a protocol error without rejecting real results", async () => {
  const { spentSaid } = await loadPatchedVendor("zcode/index.mjs", ["spentSaid"]);
  const failure = await spentSaid(Response.json({ code: 0, msg: "" }));
  assert.equal(failure.status, 400);
  assert.match((await failure.json()).error.message, /version/i);
  assert.equal((await spentSaid(Response.json({ code: 0, msg: "", data: [] }))).status, 200);
});

test("Zen Free keeps the upstream 429 and retry header with the free-tier diagnosis", async () => {
  const { limitSaid } = await loadPatchedVendor("zen-free/provider.mjs");
  const res = await limitSaid(
    Response.json(
      { error: { name: "FreeUsageLimitError", message: "Free usage limit reached" } },
      { status: 429, headers: { "retry-after": "90" } },
    ),
  );
  assert.equal(res.status, 429);
  assert.equal(res.headers.get("retry-after"), "90");
  assert.match((await res.json()).error.message, /allowance|free tier/i);
  const other = {
    error: { type: "rate_limit", message: "previous FreeUsageLimitError was resolved" },
  };
  assert.deepEqual(await (await limitSaid(Response.json(other, { status: 429 }))).json(), other);
  const { statedDirectory } = await loadPatchedVendor("zen-free/provider.mjs");
  assert.equal(statedDirectory({ instructions: "<cwd>/other</cwd>" }, "responses"), undefined);
});
