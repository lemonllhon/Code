import assert from "node:assert/strict";
import test from "node:test";
import { loadPatchedVendor } from "./vendor-test-support.js";
import { createPluginAuthFixtureDriver } from "../plugins.js";

test("Teams uses its organization portal and keeps immutable organization ids for the same user", async () => {
  const driver = createPluginAuthFixtureDriver("qoder-team", "http://127.0.0.1:1");
  assert.ok(driver);
  try {
    assert.ok((await driver.methods()).some((method) => method.label.includes("PAT")));
  } finally {
    await driver.dispose();
  }
  const { teamGrant, SITES } = await loadPatchedVendor("qoder/index.mjs", ["teamGrant", "SITES"]);
  assert.equal(SITES["qoder-team"].web, "https://qoder.com.cn");
  for (const id of ["one", "two"]) {
    const result = teamGrant(
      SITES["qoder-team"],
      { organization: { id, name: "Same label" } },
      "user",
      "mail@example.test",
    );
    assert.equal(result.orgId, id);
    assert.match(result.cardName, /Same label/);
  }
  assert.equal(teamGrant(SITES["qoder-team"], { organization_id: 123 }, 42, "").uid, "42");
  assert.throws(
    () => teamGrant(SITES["qoder-team"], { organization_id: {} }, "user", ""),
    /organization/i,
  );
  assert.deepEqual(teamGrant(SITES["qoder-cn"], {}, "user", ""), {});
  assert.throws(() => teamGrant(SITES["qoder-team"], {}, "user", ""), /organization/i);
});

test("Cursor temporary upstream failure leaves credit limits usable", async () => {
  const { statusOf } = await loadPatchedVendor("cursor/index.mjs", ["statusOf"]);
  assert.equal(
    statusOf(429, "resource_exhausted", "Network Error: temporarily unavailable").status,
    503,
  );
  assert.equal(
    statusOf(429, "resource_exhausted", "Usage limit reached, try again later").status,
    429,
  );
});

test("Grok rejected unexpired credential sets a bounded early renewal interval", async () => {
  const {
    _internal: { early },
  } = await loadPatchedVendor("grok/index.mjs");
  assert.equal(early({ expires: 60000, key: "fixture" }, 0), "120");
  assert.equal(early({ expires: 0, key: "fixture" }, 0), "");
});

test("ZCode China opens the official regional flow on BigModel and retains existing method ids", async (t) => {
  const { fixture } = await import("./backport-test-support.js");
  const { driver, calls } = await fixture(t, "bigmodel", ({ path }) => ({
    json: {
      code: 0,
      data: path.includes("/poll/")
        ? { status: "ready", token: "fixture-session", user: { id: "member" } }
        : path.includes("/billing/balance")
          ? { plans: [{ status: "active", plan_name: "Start Plan" }], balances: [] }
          : { flow_id: "fixture", authorize_url: "https://zchat.z.ai/auth" },
    },
  }));
  const methods = await driver.methods();
  assert.equal(methods.find((m) => m.kind === "local")?.id, "2");
  const cn = methods.find((m) => m.label === "Z.ai China (BigModel)");
  assert.ok(cn);
  const login = await driver.authorize(cn.id, {}, new AbortController().signal);
  assert.equal(JSON.parse(calls[0].body).provider, "zai_cn");
  const url = new URL(login.url);
  assert.equal(url.origin, "https://zchat.z.ai");
  assert.equal(
    new URL(url.searchParams.get("redirect_uri")).searchParams.get("provider"),
    "zai_cn",
  );
  const grant = await login.complete();
  assert.equal(grant.access, "fixture-session");
  const team = await driver.authorize("6", {}, new AbortController().signal);
  await assert.rejects(() => team.complete(), /team account/i);
  const intl = await fixture(t, "zai", () => ({ json: {} }));
  assert.equal(
    (await intl.driver.methods()).some((m) => m.label.includes("Z.ai China")),
    false,
  );
});
test("ZCode protected local records distinguish the selected site and offer browser authorization", async (t) => {
  const { mkdtemp, mkdir, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { zcodeLocalChallenge } = await import("./zcode-local.mjs");
  const home = await mkdtemp(join(tmpdir(), "lc-zcode-protected-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const dir = join(home, ".zcode", "v2");
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, "credentials.json"),
    JSON.stringify({ "oauth:bigmodel:access_token": "enc:v2:os:fixture" }),
  );
  assert.match(
    (await zcodeLocalChallenge("bigmodel", { home }).callback()).error,
    /system.*browser/i,
  );
  const { grantFrom } = await import("./compatibility.mjs");
  const denied = await zcodeLocalChallenge("bigmodel", { home }).callback();
  assert.throws(() => grantFrom(denied), /OAUTH_ZCODE_KEYSTORE_PROTECTED/);
  assert.doesNotMatch(
    (await zcodeLocalChallenge("zai", { home }).callback()).error,
    /system.*browser/i,
  );
  await writeFile(
    join(dir, "credentials.json"),
    JSON.stringify({ "oauth:zai:access_token": "enc:v2:os:fixture" }),
  );
  const intl = await zcodeLocalChallenge("zai", { home }).callback();
  assert.throws(() => grantFrom(intl), /OAUTH_ZCODE_KEYSTORE_PROTECTED/);
});

test("Kiro estimates the sent prompt and Devin only emits Gemini signatures on Gemini", async () => {
  const {
    _internal: { promptTokens },
  } = await loadPatchedVendor("kiro/index.mjs");
  assert.equal(promptTokens({}), 0);
  assert.ok(
    promptTokens({
      conversationState: { currentMessage: { userInputMessage: { content: "abcd".repeat(100) } } },
    }) > 0,
  );
  const { geminiExtra } = await loadPatchedVendor("devin/index.mjs", ["geminiExtra"]);
  assert.deepEqual(geminiExtra("gemini-test", "fixture", "gemini"), {
    google: { thought_signature: "fixture" },
  });
  assert.equal(geminiExtra("claude-test", "fixture", "gemini"), null);
  assert.equal(geminiExtra("gemini-test", "fixture", "other"), null);
});

test("Qoder preserves vendor content refusals without exhausting the account", async () => {
  const { failure, errorResponse } = await loadPatchedVendor("qoder/index.mjs", [
    "failure",
    "errorResponse",
  ]);
  const f = failure(406, "Session blocked");
  const response = errorResponse(f);
  assert.equal(response.status, 400);
  const { error } = await response.json();
  assert.equal(error.type, "content_filter");
  assert.equal(error.code, 406);
});
test("Teams device flow sends the organization to the host account owner", async (t) => {
  const { fixture } = await import("./backport-test-support.js");
  const { driver } = await fixture(t, "qoder-team", ({ path }) => {
    if (path.includes("/deviceToken/poll"))
      return {
        json: { token: "fixture-device", refresh_token: "fixture-refresh", user_id: "member" },
      };
    if (path.includes("/jobToken"))
      return { json: { token: "fixture-job", refresh_token: "fixture-refresh2" } };
    if (path.includes("/userinfo"))
      return {
        json: {
          id: "member",
          email: "member@example.test",
          organization_id: "org",
          organization_name: "Organization",
        },
      };
    return { status: 404 };
  });
  const auth = await driver.authorize("0", {}, new AbortController().signal);
  assert.equal(new URL(auth.url).origin, "https://qoder.com.cn");
  const cred = await auth.complete();
  assert.equal(cred.orgId, "org");
  assert.equal(cred.displayName, "member@example.test · Organization");
});

test("Antigravity revalidates an hour-old ACP offer and renews the age on identical live offers", async (t) => {
  const { ms, noteOfferedModels, probeOfferedOnce, forgetOffered } = await loadPatchedVendor(
    "agy-cli/index.mjs",
    ["ms", "noteOfferedModels", "probeOfferedOnce", "forgetOffered"],
  );
  t.mock.timers.enable({ apis: ["Date"], now: 1 });
  const offered = { availableModels: [{ modelId: "fixture" }] };
  noteOfferedModels([], offered);
  t.mock.timers.tick(3_500_000);
  noteOfferedModels([], offered);
  t.mock.timers.tick(3_599_999);
  const state = ms();
  // 保持既有探测在途，检查失效判断时不会启动真实 CLI。
  state.offeredProbePromise = Promise.resolve();
  probeOfferedOnce("fixture");
  assert.equal(state.offeredStale, false);
  t.mock.timers.tick(1);
  probeOfferedOnce("fixture");
  assert.equal(state.offeredStale, true);
  forgetOffered();
  assert.equal(state.offeredProbePromise, null);
});

test("Trae reads the CN pack table independently of Global", async () => {
  const { _internal: api } = await loadPatchedVendor("trae/index.mjs");
  const identity = (types, realm) =>
    api.identityOf(
      {
        user_entitlement_pack_list: types.map((product_type) => ({
          entitlement_base_info: { product_type },
        })),
      },
      api.SITES[realm].plans,
    );
  assert.equal(identity([], "trae-cn"), 0);
  assert.equal(identity([8], "trae-cn"), 5);
  assert.equal(identity([8, 100], "trae-cn"), 100);
  assert.equal(identity([8], "trae-global"), null);
  assert.equal(api.identityOf({}, api.SITES["trae-cn"].plans), null);
});

test("WorkBuddy carryover is bounded by the actual remaining extras", async () => {
  const { totalOf } = await loadPatchedVendor("workbuddy/index.mjs", ["totalOf"]);
  const plan = { amount: 5, limit: 5, resetsAt: "2026-12-15T00:00:00Z" };
  const extra = { amount: 2, limit: 6 };
  assert.equal(totalOf({ ...plan }, { ...extra }, 9).outlasts, 4);
  assert.equal(totalOf({ ...plan, resetsAt: undefined }, { ...extra }, 9).outlasts, undefined);
});

test("Cursor checkpoint lookup excludes another account", async () => {
  const { NativeSessionPool, historyDigest, keptControlsOf } = await loadPatchedVendor(
    "cursor/native-session.mjs",
    ["historyDigest", "keptControlsOf"],
  );
  const pool = new NativeSessionPool();
  const first = { role: "user", content: "question" };
  const history = [first, { role: "assistant", content: "answer" }];
  const chat = { model: "fixture", messages: [...history, { role: "user", content: "next" }] };
  const controls = keptControlsOf(chat, [], "workspace-session");
  const entry = {
    account: "first",
    conv: "first:selector",
    at: Date.now(),
    prefixLength: 1,
    prefixDigest: historyDigest([first]),
    controls,
    content: "answer",
    reasoning: "",
    forkable: true,
  };
  pool.saved.set("first-turn", entry);
  assert.equal(pool.savedFor("first", "selector", controls, chat).entry, entry);
  assert.equal(pool.savedFor("first", "fork", controls, chat).entry, entry);
  assert.equal(pool.savedFor("second", "selector", controls, chat).why, "none");
  assert.equal(
    pool.savedFor("first", "fork", keptControlsOf(chat, [], "another-workspace"), chat).why,
    "changed",
  );
  const edited = {
    ...chat,
    messages: [first, { role: "assistant", content: "edited" }, chat.messages.at(-1)],
  };
  assert.equal(pool.savedFor("first", "selector", controls, edited).entry, undefined);
});

test("Antigravity print-only quota reads propagate cancellation and keep mode and credential separate", async () => {
  const { createUsageReader } = await loadPatchedVendor("agy-cli/usage.mjs");
  let fp = "one";
  const calls = [];
  const read = createUsageReader(() => "agy", {
    now: () => 1000,
    signIn: async () => ({ state: "present", fp, canRenew: true, expiresAt: 6000 }),
    query: async (_agy, options) => {
      calls.push(options);
      return { windows: [] };
    },
  });
  await read({ printOnly: true });
  await read();
  fp = "two";
  const controller = new AbortController();
  await read({ printOnly: true, signal: controller.signal });
  assert.deepEqual(
    calls.map((c) => [c.printOnly, c.direct]),
    [
      [true, false],
      [false, true],
      [true, false],
    ],
  );
  assert.equal(calls[2].signal, controller.signal);
});

test("Cursor scopes a 429 to its model only with current pool evidence for that account", async () => {
  const { poolsHint, notePools, errorResponse } = await loadPatchedVendor("cursor/index.mjs", [
    "poolsHint",
    "notePools",
    "errorResponse",
  ]);
  const e = { status: 429, message: "usage limit reached" };
  notePools("fixture-a", {
    cursor: 15,
    other: 100,
    inCursor: (m) => m === "available",
    named: ["available"],
    resets: Date.now() + 3600000,
  });
  const scope = (account, model, now) =>
    errorResponse(poolsHint(account, model, e, now)).headers.get("x-lcode-rate-limit-scope");
  assert.equal(scope("fixture-a", "limited"), "model");
  assert.equal(scope("fixture-a", "available"), null);
  assert.equal(scope("fixture-b", "limited"), null);
  assert.equal(scope("fixture-a", "limited", Date.now() + 7200000), null);
});

test("cancelled quota reads cannot persist a late sign-in observation", async () => {
  const { readPluginQuota } = await import("./quota-facts.mjs");
  const controller = new AbortController();
  const hooks = {
    auth: {
      usage: async () => {
        controller.abort();
        return { signIn: "expired" };
      },
    },
  };
  await assert.rejects(
    readPluginQuota(
      "antigravity-cli",
      hooks,
      async () => ({}),
      {},
      { controller },
      true,
      () => assert.fail("late write"),
    ),
    { name: "AbortError" },
  );
});
