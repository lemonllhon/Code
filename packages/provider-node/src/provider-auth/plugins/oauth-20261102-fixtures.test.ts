import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import type { AuthGrant } from "../driver.js";
import { account, fixture } from "./backport-test-support.js";
import { completeConnectReply, loadPatchedVendor } from "./vendor-test-support.js";

const qoder: AuthGrant = {
  type: "oauth",
  access: "fixture",
  refresh: "fixture",
  uid: "fixture-user",
  machineId: "fixture-machine",
  expires: Date.now() + 3600000,
};
for (const channel of ["qoder", "qoder-cn"])
  for (const stream of [false, true])
    test(`${channel} unnamed tool failure reaches Runner after one POST (${stream})`, async (t) => {
      const chunk = {
        choices: [
          {
            delta: {
              tool_calls: [{ index: 0, id: "fixture-call", function: { arguments: "{}" } }],
            },
            finish_reason: "tool_calls",
          },
        ],
      };
      const f = await fixture(t, channel, ({ path }) =>
        path.includes("/model/list")
          ? { json: { chat: [{ key: "fixture", enable: true, max_input_tokens: 64000 }] } }
          : {
              headers: { "content-type": "text/event-stream" },
              text: `data: ${JSON.stringify({ statusCodeValue: 200, body: JSON.stringify(chunk) })}\n\ndata: ${JSON.stringify({ statusCodeValue: 200, body: "[DONE]" })}\n\n`,
            },
      );
      const a = account(qoder);
      const [model] = await f.driver.models(a.context);
      const response = await f.driver.fetch(
        new Request(model!.baseURL + "/chat/completions", {
          method: "POST",
          body: JSON.stringify({
            model: model!.id,
            stream,
            messages: [{ role: "user", content: "fixture" }],
            tools: [
              { type: "function", function: { name: "read", parameters: { type: "object" } } },
            ],
          }),
        }),
        a.context,
      );
      assert.equal(response.status, 502, await response.text());
      assert.equal(f.calls.filter((c) => !c.path.includes("/model/list")).length, 1);
      assert.equal(a.writes.length, 0);
    });

for (const stream of [false, true])
  test(`Devin Messages keeps cache boundaries, tool errors and notice order on the real wire (${stream})`, async (t) => {
    const { _internal: m } = await loadPatchedVendor("devin/index.mjs");
    const f = await fixture(t, "devin", ({ path, bytes }) => {
      if (!path.includes("GetChatMessage")) return { status: 500 };
      const data = (bytes[0] ?? 0) & 1 ? gunzipSync(bytes.subarray(5)) : bytes.subarray(5);
      const prompts = m
        .fields(data)
        .filter((f: { num: number }) => f.num === 3)
        .map((f: { data: Uint8Array }) => {
          const fields = m.fields(f.data);
          const text = fields.find((f: { num: number }) => f.num === 3)?.data;
          return {
            text: text ? Buffer.from(text).toString() : "",
            cache: fields.some((f: { num: number }) => f.num === 8),
          };
        });
      assert.deepEqual(
        prompts.filter((p: { text: string }) => p.text).map((p: { text: string }) => p.text),
        ["fixture-system", "fixture-user", "Error: fixture-result", "fixture-notice"],
      );
      assert.equal(prompts.find((p: { text: string }) => p.text === "fixture-system").cache, true);
      assert.equal(prompts.find((p: { text: string }) => p.text === "fixture-notice").cache, true);
      return { status: 500, json: { message: "fixture stop" } };
    });
    const a = account({ type: "api", key: "fixture-key" });
    const models = await f.driver.models(a.context);
    const model = models.find((m) => m.protocol === "anthropic-messages")!;
    assert.ok(model);
    const body = {
      model: model.id,
      stream,
      max_tokens: 16,
      system: [{ type: "text", text: "fixture-system", cache_control: { type: "ephemeral" } }],
      messages: [
        { role: "user", content: "fixture-user" },
        {
          role: "assistant",
          content: [{ type: "tool_use", id: "fixture-call", name: "read", input: {} }],
        },
        {
          role: "system",
          content: [{ type: "text", text: "fixture-notice", cache_control: { type: "ephemeral" } }],
        },
        {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "fixture-call",
              content: "fixture-result",
              is_error: true,
            },
          ],
        },
      ],
    };
    const original = structuredClone(body);
    const response = await f.driver.fetch(
      new Request(model.baseURL.replace(/\/$/, "") + "/messages", {
        method: "POST",
        body: JSON.stringify(body),
      }),
      a.context,
    );
    assert.equal(response.status, 500);
    await response.text();
    assert.deepEqual(body, original);
    assert.equal(f.calls.filter((c) => c.path.includes("GetChatMessage")).length, 1);
    assert.equal(a.writes.length, 0);
  });

for (const stream of [false, true])
  test(`Devin bundled Messages returns text and cache usage (${stream})`, async (t) => {
    const { _internal: m } = await loadPatchedVendor("devin/index.mjs");
    const usage = new m.PB().varint(2, 100).varint(3, 2).varint(4, 30).varint(5, 40);
    const reply = m.frame(new m.PB().str(3, "fixture-answer").varint(5, 1).bytes(7, usage).done());
    const f = await fixture(t, "devin", ({ path }) =>
      path.includes("GetChatMessage")
        ? {
            headers: { "content-type": "application/connect+proto" },
            bytes: completeConnectReply(reply),
          }
        : { status: 500 },
    );
    const a = account({ type: "api", key: "fixture-key" });
    const model = (await f.driver.models(a.context)).find(
      (m) => m.protocol === "anthropic-messages",
    )!;
    const response = await f.driver.fetch(
      new Request(model.baseURL.replace(/\/$/, "") + "/messages", {
        method: "POST",
        body: JSON.stringify({
          model: model.id,
          max_tokens: 16,
          stream,
          messages: [{ role: "user", content: "fixture" }],
        }),
      }),
      a.context,
    );
    const body = await response.text();
    assert.equal(response.status, 200, body);
    assert.match(body, /fixture-answer/);
    const data = stream
      ? body
          .split("\n")
          .filter((line) => line.startsWith("data: "))
          .map((line) => JSON.parse(line.slice(6)))
          .find((e) => e.type === "message_delta")
      : JSON.parse(body);
    assert.equal(data.usage.input_tokens, 100);
    assert.equal(data.usage.output_tokens, 2);
    assert.equal(data.usage.cache_read_input_tokens, 40);
    assert.equal(data.usage.cache_creation_input_tokens, 30);
    assert.equal(f.calls.filter((c) => c.path.includes("GetChatMessage")).length, 1);
  });

test("ZCode empty gifts expose a finite recheck through the original check-in reply", async (t) => {
  const f = await fixture(t, "zai", () => ({ json: { code: 0, data: {} } }));
  const jwt =
    "fixture." +
    Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString(
      "base64url",
    ) +
    ".fixture";
  const a = account({
    type: "oauth",
    access: "fixture.key",
    expires: 0,
    refresh: JSON.stringify({ site: "zai", key: "fixture.key", jwt, device: "fixture-device" }),
  });
  const now = Date.now();
  const reply = await f.driver.checkin!(a.context);
  assert.equal(reply.outcome, "inactive");
  assert.ok(reply.validUntil);
  const recheck = Date.parse(reply.validUntil!);
  assert.ok(recheck >= now + 30 * 60000 && recheck <= Date.now() + 30 * 60000);
  assert.equal(reply.effects, undefined);
  assert.equal(
    f.calls.some((c) => c.path.includes("/billing/claim")),
    false,
  );
  assert.equal(a.writes.length, 0);
});
