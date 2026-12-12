import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { account, fixture } from "./backport-test-support.js";

const profile = "arn:aws:codewhisperer:us-east-1:123456789012:profile/test";
const key = createHash("sha256")
  .update("kiro-feature-config-key-salt-3e9b1d7a" + "create_response_api")
  .digest("hex");

for (const status of [200, 429])
  test(`Kiro experiment uses CreateResponse and preserves single POST (${status})`, async (t) => {
    const f = await fixture(t, "kiro", ({ path, headers, body }) => {
      if (path.startsWith("/featureConfiguration?"))
        return { json: { configuration: { [key]: "create_response" } } };
      assert.equal(path, "/v1/responses");
      assert.equal(headers["x-amzn-kiro-profile"], profile);
      const sent = JSON.parse(body);
      assert.equal(sent.stream, true);
      assert.ok(JSON.stringify(sent.input).includes("fixture instruction"));
      const replyHeaders: Record<string, string> =
        status === 429 ? { "retry-after": "7" } : { "content-type": "text/event-stream" };
      if (status === 429)
        return {
          status,
          headers: replyHeaders,
          json: { error: { code: "rate_limit_exceeded", message: "fixture busy" } },
        };
      const events = [
        { type: "response.output_text.delta", delta: "fixture answer" },
        {
          type: "response.output_item.added",
          item: { type: "function_call", call_id: "fixture-call", name: "Read", arguments: "" },
        },
        { type: "response.function_call_arguments.delta", delta: '{"path":"fixture"}' },
        { type: "response.function_call_arguments.done" },
        { type: "response.completed", response: { status: "completed" } },
      ];
      return {
        headers: replyHeaders,
        text: events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n",
      };
    });
    const a = account({
      type: "oauth",
      access: "fixture-access",
      refresh: "fixture-refresh",
      expires: Date.now() + 3600_000,
      profileArn: profile,
      method: "social",
    });
    const response = await f.driver.fetch(
      new Request("https://runtime.us-east-1.kiro.dev/messages", {
        method: "POST",
        body: JSON.stringify({
          model: "claude-haiku-5.5",
          system: "fixture instruction",
          stream: true,
          messages: [{ role: "user", content: "fixture" }],
          tools: [
            {
              name: "Read",
              description: "read",
              input_schema: { type: "object", properties: { path: { type: "string" } } },
            },
          ],
        }),
      }),
      a.context,
    );
    assert.equal(response.status, status);
    const wire = await response.text();
    if (status === 200) {
      assert.ok(wire.includes("fixture answer"));
      assert.ok(wire.includes("tool_use"));
      assert.ok(wire.includes("fixture-call"));
      assert.ok(wire.includes("input_json_delta"));
    } else {
      assert.equal(response.headers.get("retry-after"), "7");
      assert.ok(wire.includes("fixture busy"));
    }
    assert.equal(f.calls.filter((c) => c.path === "/v1/responses").length, 1);
    assert.equal(f.calls.filter((c) => c.path === "/generateAssistantResponse").length, 0);
    assert.equal(a.writes.length, 0);
  });

test("Kiro's bundled account catalog marks unreadable records as fallback", async (t) => {
  let empty = false;
  const f = await fixture(t, "kiro", () =>
    empty
      ? { json: {} }
      : { json: { models: [{ modelId: "verified-model", modelName: "Verified" }] } },
  );
  const a = account({
    type: "oauth",
    access: "fixture",
    refresh: "fixture-r",
    expires: Date.now() + 3600000,
    method: "social",
    profileArn: profile,
  });
  const first = await f.driver.modelCatalog!(a.context);
  assert.ok(first.models.some((m) => m.id === "verified-model"));
  assert.ok(!first.fallback);
  empty = true;
  const next = await f.driver.modelCatalog!(a.context);
  assert.equal(next.fallback, true);
});
