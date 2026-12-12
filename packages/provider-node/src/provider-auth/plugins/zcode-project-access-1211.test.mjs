import assert from "node:assert/strict";
import test from "node:test";
import { loadPatchedVendor } from "./vendor-test-support.js";
import { fixture, account } from "./backport-test-support.js";
import { isPluginAuxiliaryRequest } from "./auxiliary-request.ts";

test("ZCode exchanges only the selected project's key on a copy refusal and checks token lifetime", async (t) => {
  const {
    _internal: { located },
  } = await loadPatchedVendor("zcode/index.mjs");
  const seen = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    seen.push([new URL(url).pathname, init.method, new Headers(init.headers).get("authorization")]);
    if (init.method === "GET") return Response.json({ msg: "copy denied" }, { status: 403 });
    return Response.json({
      code: 0,
      data: { enable: true, accessToken: "test-pat", expiresIn: 600 },
    });
  });
  const state = {
    site: "bigmodel",
    token: "test-login",
    loc: {
      origin: "https://open.bigmodel.cn",
      org: "org-A",
      project: "project-A",
      apiKeyId: "key-A",
    },
  };
  assert.equal((await located({ ...state })).key, "test-pat");
  assert.equal((await located({ ...state })).key, "test-pat");
  assert.deepEqual(
    seen.map(([, method]) => method),
    ["GET", "POST"],
  );
  assert.match(seen[1][0], /\/org-A\/projects\/project-A\/api_keys\/key-A\/access_tokens$/);
  assert.equal(seen[1][2], "Bearer test-login");
});

test("ZCode scopes access tokens by caller, project and lifetime; rejects foreign origins before the first fetch", async (t) => {
  const {
    _internal: { located },
  } = await loadPatchedVendor("zcode/index.mjs");
  const a = {
    site: "zai",
    token: "fixture-auth",
    loc: {
      origin: "https://api.z.ai",
      org: "test-org",
      project: "first",
      apiKeyId: "test-key",
      pat: true,
    },
  };
  const now = Date.now();
  const time = t.mock.method(Date, "now", () => now);
  const seen = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    seen.push(new URL(url).pathname);
    assert.deepEqual(JSON.parse(init.body), { clientType: "lcode" });
    return Response.json({
      code: 0,
      data: { enable: true, accessToken: `sample-${seen.length}`, expiresIn: 600 },
    });
  });
  const ask = (change = {}, loc = {}) => located({ ...a, ...change, loc: { ...a.loc, ...loc } });
  assert.equal((await ask()).key, "sample-1");
  assert.equal((await ask({}, { project: "second" })).key, "sample-2");
  assert.equal((await ask({ token: "different-account" })).key, "sample-3");
  await assert.rejects(
    ask({}, { origin: "https://unrelated.invalid", pat: false }),
    /Invalid project access location/,
  );
  time.mock.mockImplementation(() => now + 601000);
  assert.equal((await ask()).key, "sample-4");
  assert.equal(seen.length, 4);
  const url =
    "https://api.z.ai/api/biz/v1/organization/org/projects/project/api_keys/key/access_tokens";
  assert.equal(isPluginAuxiliaryRequest("zai", url, { method: "POST" }), true);
  assert.equal(isPluginAuxiliaryRequest("bigmodel", url, { method: "POST" }), false);
  assert.equal(
    isPluginAuxiliaryRequest("zai", "https://api.z.ai/api/anthropic/v1/messages", {
      method: "POST",
    }),
    false,
  );
});

test("ZCode Worker reports a key-scoped 1113 to Recovery and permits a different key", async (t) => {
  const f = await fixture(t, "zai", ({ path, headers }) => {
    if (path.endsWith("/v1/messages"))
      return headers["x-api-key"] === "fixture-b" || headers.authorization === "Bearer fixture-b"
        ? { json: { type: "message", content: [{ type: "text", text: "ok" }] } }
        : { status: 400, json: { error: { code: "1113", message: "no plan" } } };
    return { json: { code: 0, data: {} } };
  });
  const call = (key) =>
    f.driver.fetch(
      new Request("https://api.z.ai/api/anthropic/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "glm-5.1", messages: [{ role: "user", content: "hi" }] }),
      }),
      account({
        type: "oauth",
        access: key,
        refresh: JSON.stringify({ site: "zai", base: "https://api.z.ai/api/anthropic", key }),
        expires: 0,
      }).context,
    );
  const first = await call("fixture-a");
  assert.equal(first.status, 429);
  assert.equal(first.headers.get("x-lcode-rate-limit-scope"), "key");
  assert.equal(first.headers.get("retry-after"), "600");
  await first.text();
  const next = await call("fixture-b");
  assert.equal(next.status, 200);
  await next.text();
  assert.equal(f.calls.filter((v) => v.path.endsWith("/v1/messages")).length, 2);
});

test("A fresh ZCode Worker exchanges an authorized project token without using the model POST permit or writing temporary credentials", async (t) => {
  const f = await fixture(t, "bigmodel", ({ path }) => {
    if (path.endsWith("/access_tokens"))
      return {
        json: {
          code: 0,
          data: { enable: true, accessToken: "fixture-project-access", expiresIn: 900 },
        },
      };
    if (path.endsWith("/v1/messages"))
      return { json: { type: "message", content: [{ type: "text", text: "ok" }] } };
    return { json: { code: 0, data: {} } };
  });
  for (const team of [false, true]) {
    const project = team ? "team-project" : "own-project";
    const state = {
      key: "",
      base: "https://open.bigmodel.cn/api/anthropic",
      site: "bigmodel",
      token: "fixture-login",
      loc: { pat: true, origin: "https://bigmodel.cn", org: "org", project, apiKeyId: "key" },
      ...(team ? { org: "org", project } : {}),
    };
    const a = account({ type: "oauth", access: "", expires: 0, refresh: JSON.stringify(state) });
    const before = f.calls.length;
    const res = await f.driver.fetch(
      new Request("https://open.bigmodel.cn/api/anthropic/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "glm-5.1", messages: [{ role: "user", content: "hi" }] }),
      }),
      a.context,
    );
    assert.equal(res.status, 200);
    await res.text();
    const calls = f.calls.slice(before),
      control = calls.filter((v) => v.path.endsWith("/access_tokens")),
      models = calls.filter((v) => v.path.endsWith("/v1/messages"));
    assert.equal(control.length, 1);
    assert.ok(control[0].path.includes(`/projects/${project}/`));
    assert.equal(models.length, 1);
    assert.ok(
      Object.values(models[0].headers).some((h) => String(h).includes("fixture-project-access")),
    );
    assert.ok(!JSON.stringify(a.writes).includes("fixture-project-access"));
  }
});

test("Cancelling a project token exchange does not cache a sign-out or a late success", async (t) => {
  const {
    _internal: { located },
  } = await loadPatchedVendor("zcode/index.mjs");
  const state = {
    site: "bigmodel",
    token: "fixture-abort",
    loc: {
      origin: "https://bigmodel.cn",
      org: "org",
      project: "project",
      apiKeyId: "one",
      pat: true,
    },
  };
  const controller = new AbortController();
  let finish, started;
  const ready = new Promise((resolve) => {
    started = resolve;
  });
  const mock = t.mock.method(globalThis, "fetch", async () => {
    started();
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  const exchange = located({ ...state }, controller.signal);
  await ready;
  controller.abort();
  finish(Response.json({ data: { accessToken: "late", expiresIn: 60 } }));
  await assert.rejects(exchange, { name: "AbortError" });
  mock.mock.mockImplementation(async () =>
    Response.json({ data: { accessToken: "next", expiresIn: 60 } }),
  );
  assert.equal((await located({ ...state })).key, "next");
});

test("ZCode preserves a general project denial without a second credential request", async (t) => {
  const {
    _internal: { located },
  } = await loadPatchedVendor("zcode/index.mjs");
  const calls = [];
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    calls.push(init.method);
    return Response.json({ code: 403, msg: "Project access revoked" }, { status: 403 });
  });
  const state = {
    site: "bigmodel",
    token: "revoked-fixture",
    loc: { origin: "https://bigmodel.cn", org: "org", project: "revoked", apiKeyId: "key" },
  };
  await assert.rejects(located(state), /revoked/i);
  assert.deepEqual(calls, ["GET"]);
});
