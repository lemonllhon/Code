import assert from "node:assert/strict";
import test from "node:test";
import { loadPatchedVendor as load } from "./vendor-test-support.ts";
import { readAuthorizationDiagnostic } from "../authorization-diagnostics.ts";
import { buildWindowsAgyMcp } from "./agy-windows-mcp.mjs";

test("Qoder Kimi call-only history carries text without changing other models or stored history", async () => {
  const { _internal: q } = await load("qoder/index.mjs");
  const history = [
    {
      role: "assistant",
      content: "",
      tool_calls: [
        { id: "fixture-call", type: "function", function: { name: "lookup", arguments: "{}" } },
      ],
    },
    { role: "tool", tool_call_id: "fixture-call", content: "fixture-result" },
  ];
  assert.equal(q.qoderMessages(history, { callText: " " })[0].content, " ");
  assert.equal(q.qoderMessages(history)[0].content, "");
  assert.equal(history[0].content, "");
  assert.equal(q.qoderMessages(history, { callText: " " })[1].tool_call_id, "fixture-call");
});

test("missing local agy is a dependency diagnosis, while a vendor refusal stays rejected", () => {
  assert.equal(
    readAuthorizationDiagnostic(new Error("OAUTH_AGY_CLI_REQUIRED"), "exchange").code,
    "dependency",
  );
  assert.equal(
    readAuthorizationDiagnostic(
      Object.assign(new Error("OAUTH_AGY_CLI_REQUIRED"), { status: 403 }),
      "identity",
    ).code,
    "rejected",
  );
});

test("missing Windows system compiler is a distinct bridge dependency", async () => {
  await assert.rejects(buildWindowsAgyMcp("unused", "missing-fixture-windows"), (error) => {
    assert.equal(error.code, "OAUTH_AGY_BRIDGE_REQUIRED");
    assert.equal(readAuthorizationDiagnostic(error, "preparing").code, "dependency");
    return true;
  });
});

test("Devin a silent stream fails with 504 and cancels its upstream reader", async () => {
  const { _internal: d } = await load("devin/index.mjs");
  let cancelled = false;
  d.quietFor(5);
  const body = new ReadableStream({
    cancel() {
      cancelled = true;
    },
  });
  await assert.rejects(d.frames(body).next(), (error) => error.status === 504);
  assert.equal(cancelled, true);
});

test("Trae enterprise model request keeps tenant metadata and excludes personal custom models", async () => {
  const { _internal: t } = await load("trae/index.mjs");
  const entry = {
    config_name: "AI/fixture",
    config_source: 2,
    usage: "chat_completion",
    is_custom_model: true,
    status: true,
    model_detail_list: [{ model_name: "fixture-model", provider: "fixture-provider" }],
  };
  assert.equal(t.chatModel(entry), true);
  assert.equal(t.chatModel({ ...entry, config_source: 3 }), false);
  const body = t.chatBody(
    { model: "AI/fixture", messages: [{ role: "user", content: "hi" }] },
    "chat_v3",
    "",
    0,
    null,
    "",
    false,
    null,
    entry,
  );
  assert.equal(body.config_source, 2);
  assert.equal(body.is_custom_model, true);
  assert.equal(body.model_name, "fixture-model");
  assert.equal(body.provider, "fixture-provider");
});

test("Trae enterprise refusal never bills the personal gateway or marks the next attempt personal", async () => {
  const { TraeCNAuthPlugin, _internal: t } = await load("trae/index.mjs");
  const site = t.SITES["trae-cn"];
  const priorHost = site.hosts.console;
  const priorFetch = globalThis.fetch;
  const calls = [],
    saved = [];
  site.hosts.console = "https://fixture.invalid/console";
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/llm_utils_chat")) {
      calls.push({ url, body: JSON.parse(init.body) });
      return Response.json({ code: 4245, message: "not allowed" });
    }
    return Response.json({ code: 0, data: {} });
  };
  try {
    const hooks = await TraeCNAuthPlugin({
      client: { auth: { set: async ({ body }) => saved.push(body) } },
    });
    const auth = {
      type: "oauth",
      access: "fixture-jwt",
      refresh: "fixture-refresh",
      expires: Date.now() + 3_600_000,
      accountId: "Fixture",
      uid: "fixture-user",
      api: "https://console.enterprise.trae.cn",
      host: "https://console.enterprise.trae.cn",
    };
    const opts = await hooks.auth.loader(async () => auth);
    for (let attempt = 0; attempt < 2; attempt++) {
      const response = await opts.fetch(opts.baseURL + "/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "glm-5", messages: [{ role: "user", content: "hi" }] }),
      });
      assert.equal(response.status, 502);
      assert.match(await response.text(), /4245/);
      assert.equal(calls.length, attempt + 1);
    }
    assert.deepEqual(
      calls.map((c) => c.url),
      Array(2).fill("https://fixture.invalid/console/api/agent/v3/llm_utils_chat"),
    );
    assert.deepEqual(saved, []);
  } finally {
    site.hosts.console = priorHost;
    globalThis.fetch = priorFetch;
  }
});
