import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { fetchPluginModel } from "./worker-fetch.mjs";
import { loadPatchedVendor } from "./vendor-test-support.ts";

test("Cursor session scope uses Host workspace/remote identity and ignores forged caller keys", async () => {
  const sent = [];
  const identities = [
    "workspace-a:local:session",
    "workspace-b:local:session",
    "workspace-a:remote-a:session",
    "workspace-a:remote-b:session",
    undefined,
    undefined,
  ];
  for (const requestSessionKey of identities) {
    await fetchPluginModel({
      channel: "cursor",
      provider: { id: "cursor", api: "https://fixture.test" },
      model: { id: "provider/model" },
      hooks: {
        "chat.headers": async (input, output) => {
          output.headers["x-magpie-cursor-session"] = input.sessionID;
        },
      },
      loader: {
        baseURL: "https://fixture.test",
        fetch: async (request, init) => {
          sent.push({
            session: request.headers.get("x-magpie-cursor-session"),
            body: JSON.parse(init.body),
          });
          return new Response("{}");
        },
      },
      request: {
        url: "https://fixture.test/chat/completions",
        method: "POST",
        headers: {
          "x-lcode-session-id": "forged-caller-session",
          "x-magpie-cursor-session": "forged-private-session",
        },
        body: new TextEncoder().encode(
          JSON.stringify({
            model: "provider/model",
            prompt_cache_key: "forged-body-session",
            messages: [],
          }),
        ),
      },
      requestSessionKey,
      signal: new AbortController().signal,
    });
  }
  assert.equal(new Set(sent.map((s) => s.session)).size, identities.length);
  for (const [index, output] of sent.entries()) {
    assert.match(output.session, /^[0-9a-f]{64}$/);
    assert.equal(output.body.prompt_cache_key, output.session);
    if (identities[index])
      assert.equal(output.session, createHash("sha256").update(identities[index]).digest("hex"));
  }
});

test("Cursor native pool reports only original pending handles and preserves sibling Runs", async () => {
  const vendor = await loadPatchedVendor("cursor/index.mjs", ["nativeSessions"]);
  const reports = [];
  await vendor.CursorAuthPlugin({ reportToolContinuation: (fact) => reports.push(fact) });
  const pool = vendor.nativeSessions;
  const { pb } = vendor._internal;
  const scope = "a".repeat(64);
  const make = (selector, nativeScope = scope) => {
    const chat = { model: "provider/model", messages: [{ role: "user", content: selector }] };
    const prepared = pool.prepare("fixture-token", chat, selector, []);
    const owner = pool.create(
      { ...prepared, lcodeSessionScope: nativeScope, lcodeLeaseModel: chat.model },
      { id: "model" },
      { pb, usageOf: () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 }) },
    );
    owner.state = "running";
    owner.acceptCall({ requestID: 1, nativeID: selector, name: "fixture_tool", args: "{}" });
    owner.listed(1);
    return owner;
  };
  try {
    const a = make("first");
    assert.deepEqual(reports.at(-1), {
      sessionScope: scope,
      model: "provider/model",
      toolIds: [a.segment.calls[0].id],
    });
    const b = make("sibling");
    assert.equal(reports.at(-1).toolIds.length, 2);
    const call = a.segment.calls[0];
    a.transport = { send() {}, close() {} };
    a.resume({
      batch: a.segment,
      digest: "fixture-digest",
      chat: a.chat,
      results: [{ tool_call_id: call.id }],
      encoded: [Buffer.alloc(0)],
    });
    assert.deepEqual(reports.at(-1).toolIds, [b.segment.calls[0].id]);
    a.terminal = true;
    a.complete();
    assert.deepEqual(reports.at(-1).toolIds, [b.segment.calls[0].id]);
    b.expireIn(1);
    await new Promise((resolve) => setTimeout(resolve, 15));
    assert.deepEqual(reports.at(-1).toolIds, []);
    const cancelled = make("cancelled");
    cancelled.fail({ status: 410, message: "fixture cancellation" }, "cancelled");
    assert.deepEqual(reports.at(-1).toolIds, []);
    const count = reports.length;
    const forged = make("foreign", "forged-session");
    forged.fail({ status: 410, message: "fixture stop" }, "cancelled");
    assert.equal(reports.length, count);
  } finally {
    await pool.clear();
  }
});
