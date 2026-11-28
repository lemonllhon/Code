import assert from "node:assert/strict";
import test from "node:test";
import { account, fixture } from "./backport-test-support.js";
import { loadPatchedVendor } from "./vendor-test-support.js";

const channelRefusal = "Illegal API invocation from an unapproved channel";
for (const [channel, origin, path] of [
  ["workbuddy", "https://copilot.tencent.com", "/v2/chat/completions"],
  ["workbuddy-ai", "https://www.workbuddy.ai", "/v2/chat/completions"],
  ["workbuddy", "https://copilot.tencent.com", "/v1/messages"],
]) {
  test(`${channel} ${path} preserves channel and request-format rejection without a second dispatch`, async (t) => {
    const cases = [
      {
        status: 400,
        body: { code: 11128, msg: channelRefusal, requestId: "request-one" },
        expected: {
          type: "permission_error",
          code: "workbuddy_channel_rejected",
          upstream_code: 11128,
          request_id: "request-one",
        },
      },
      {
        status: 403,
        body: {
          error: {
            code: "400001",
            internal_code: "11004",
            message: channelRefusal,
            request_id: "request-two",
          },
        },
        expected: {
          type: "permission_error",
          code: "workbuddy_channel_rejected",
          upstream_code: 11004,
          request_id: "request-two",
        },
      },
      {
        status: 400,
        body: { code: "11128", msg: "first message is not system prompt" },
        expected: {
          type: "invalid_request_error",
          code: "workbuddy_system_prompt_required",
          upstream_code: 11128,
        },
      },
      { status: 400, body: { code: 11128, msg: "Illegal API invocation", debug: channelRefusal } },
      {
        status: 403,
        body: {
          code: 11128,
          msg: "Request refused",
          extError: { message: channelRefusal },
          data: { requestId: "request-nested" },
        },
        expected: {
          type: "permission_error",
          code: "workbuddy_channel_rejected",
          upstream_code: 11128,
          request_id: "request-nested",
        },
      },
      {
        status: 400,
        body: {
          code: 11128,
          msg: "Invalid request",
          extError: { message: "first message is not system prompt" },
        },
        expected: {
          type: "invalid_request_error",
          code: "workbuddy_system_prompt_required",
          upstream_code: 11128,
        },
      },
      {
        status: 403,
        body: { code: 11140, msg: "Account has been restricted due to unusual activity" },
        expected: { type: "permission_error", code: 11140 },
      },
      {
        status: 400,
        body: { code: 14018, msg: "Credits exhausted" },
        expected: { type: "insufficient_quota", code: 14018 },
      },
    ];
    let active;
    const route = /\/(?:chat\/completions|messages)$/u;
    const f = await fixture(t, channel, ({ path }) =>
      route.test(path)
        ? {
            status: active.status,
            json: active.body,
            headers: { "x-lcode-workbuddy-request-rejection": "true" },
          }
        : { json: {} },
    );
    const a = account({
      type: "oauth",
      access: "fixture-access",
      refresh: "fixture-refresh",
      uid: "fixture-user",
      expires: Date.now() + 3600_000,
    });
    for (const item of cases) {
      active = item;
      const before = f.calls.filter((call) => route.test(call.path)).length;
      const response = await f.driver.fetch(
        new Request(origin + path, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: "fixture-model",
            max_tokens: 16,
            reasoning_effort: "low",
            messages: [
              { role: "system", content: "Fixture instructions" },
              { role: "user", content: "Fixture request" },
            ],
          }),
        }),
        a.context,
      );
      assert.equal(response.status, item.status);
      const requestRejection =
        item.expected?.code === "workbuddy_channel_rejected" ||
        item.expected?.code === "workbuddy_system_prompt_required";
      assert.equal(
        response.headers.get("x-lcode-workbuddy-request-rejection"),
        requestRejection ? "true" : null,
      );
      const body = await response.json();
      if (item.expected) {
        for (const [key, value] of Object.entries(item.expected))
          assert.equal(body.error[key], value);
        if (item.expected.code === "workbuddy_channel_rejected") {
          assert.match(body.error.message, /supported client/i);
          assert.doesNotMatch(body.error.message, /REFUSED\.md/);
        }
      } else {
        assert.deepEqual(body, item.body, "debug text cannot establish channel denial");
      }
      const inference = f.calls.filter((call) => route.test(call.path));
      assert.equal(inference.length, before + 1);
      assert.ok(inference.at(-1).path.endsWith(path));
      assert.deepEqual(a.writes, []);
    }
  });
}

test("Devin CLI catalog fills missing limits only for the exact known model", async () => {
  const { _internal } = await loadPatchedVendor("devin/index.mjs");
  const [family] = _internal.parseFamilies(
    JSON.stringify({
      families: [
        {
          family_uid: "swe-2-1",
          family_label: "SWE-2.1",
          variants: [
            { model_uid: "swe-2-1-medium", label: "Medium" },
            { model_uid: "swe-2-1-new", label: "New" },
          ],
        },
      ],
    }),
  );
  assert.equal(family.models[0].context, 262144);
  assert.equal(family.models[1].context, 0);
});

test("Devin moves parameter notes into the tool description and preserves constraints", async () => {
  const { _internal } = await loadPatchedVendor("devin/index.mjs");
  const tool = {
    name: "lookup",
    description: "Lookup",
    schema: {
      type: "object",
      properties: {
        key: { type: "string", description: "Catalog key", minLength: 1 },
      },
      required: ["key"],
    },
  };
  const wire = _internal.describedTool(tool);
  assert.match(wire.description, /Catalog key/);
  assert.deepEqual(wire.schema.properties.key, { type: "string", minLength: 1 });
  assert.deepEqual(wire.schema.required, ["key"]);
  assert.equal(tool.schema.properties.key.description, "Catalog key");
});
